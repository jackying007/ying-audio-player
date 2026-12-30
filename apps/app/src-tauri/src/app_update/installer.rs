use reqwest::{redirect::Policy, Client, Url};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Seek, Write},
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tempfile::{Builder, TempPath};
use tokio::sync::oneshot;

#[cfg(any(target_os = "macos", test))]
pub(super) mod macos;

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "安装包校验失败，请重新下载";
const PREFIX: &str = "ying-update-";

#[derive(Deserialize)]
pub(super) struct Package {
    version: String,
    size: u64,
    digest: String,
}

fn suffix(os: &str, arch: &str) -> Result<&'static str> {
    match (os, arch) {
        ("windows", "x86_64") => Ok("windows-x64-setup.exe"),
        ("macos", "aarch64") => Ok("macos-aarch64.app.tar.gz"),
        ("macos", "x86_64") => Ok("macos-x64.app.tar.gz"),
        ("android", "aarch64") => Ok("android-aarch64.apk"),
        _ => Err("当前平台没有匹配的安装包".into()),
    }
}

impl Package {
    fn url(&self, current: &Version, suffix: &str) -> Result<String> {
        let v = Version::parse(&self.version).map_err(|_| "无效的版本号")?;
        if !v.pre.is_empty() || !v.build.is_empty() || &v <= current {
            return Err("仅支持更新到更高的正式版本".into());
        }
        if self.size == 0
            || self.size > 512 * 1024 * 1024
            || !self
                .digest
                .strip_prefix("sha256:")
                .is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("安装包大小或摘要无效".into());
        }
        Ok(format!("https://github.com/jackying007/ying-audio-player/releases/download/v{v}/ying-audio-player_{v}_{suffix}"))
    }

    fn verify(&self, size: u64, hash: Sha256) -> Result<()> {
        if self.size != size || format!("sha256:{:x}", hash.finalize()) != self.digest {
            return Err(INVALID.into());
        }
        Ok(())
    }

    fn verify_file(&self, path: &Path) -> Result<File> {
        let mut options = File::options();
        options.read(true);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Allow CreateProcess to read the verified EXE, but prevent writes or replacement.
            options.share_mode(windows::Win32::Storage::FileSystem::FILE_SHARE_READ.0);
        }
        let mut file = options.open(path).map_err(|_| INVALID)?;
        if file.metadata().map_err(|_| INVALID)?.len() != self.size {
            return Err(INVALID.into());
        }
        let mut hash = Sha256::new();
        let size = io::copy(&mut file, &mut hash).map_err(|_| INVALID)?;
        self.verify(size, hash)?;
        file.rewind().map_err(|_| INVALID)?;
        Ok(file)
    }
}

fn allowed_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        )
}

pub(super) fn update_dir(app: &AppHandle) -> tauri::Result<std::path::PathBuf> {
    Ok(app.path().app_cache_dir()?.join("updates"))
}

pub(super) fn cleanup(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with(PREFIX)
            && entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|d| d.as_secs() >= 86400)
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

async fn fetch(app: &AppHandle, package: &Package, progress: Channel<u64>) -> Result<TempPath> {
    let suffix = suffix(std::env::consts::OS, std::env::consts::ARCH)?;
    let url = package.url(&app.package_info().version, suffix)?;
    let dir = update_dir(app).map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    cleanup(&dir);
    let file = Builder::new()
        .prefix(PREFIX)
        .suffix(suffix)
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    let client = Client::builder()
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() <= 4 && allowed_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| "无法创建下载请求")?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "连接 GitHub 失败，请重试")?;
    save_response(response, file, package, |n| {
        progress.send(n).map_err(|_| "下载已取消".into())
    })
    .await
}

async fn save_response(
    mut response: reqwest::Response,
    mut file: tempfile::NamedTempFile,
    package: &Package,
    report: impl Fn(u64) -> Result<()>,
) -> Result<TempPath> {
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!("无法下载安装包 ({})", response.status()));
    }
    if response.content_length().is_some_and(|n| n != package.size) {
        return Err(INVALID.into());
    }
    let mut received = 0;
    let mut hash = Sha256::new();
    let mut last = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| "下载中断，请重试")? {
        received += chunk.len() as u64;
        if received > package.size {
            return Err(INVALID.into());
        }
        file.write_all(&chunk)
            .map_err(|_| "安装包写入失败，请检查剩余空间")?;
        hash.update(&chunk);
        if last.elapsed() >= Duration::from_millis(100) || received == package.size {
            report(received)?;
            last = Instant::now();
        }
    }
    package.verify(received, hash)?;
    Ok(file.into_temp_path())
}

struct Ready {
    id: u32,
    path: TempPath,
    package: Package,
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum InstallStep {
    #[cfg(any(desktop, test))]
    Restarting,
    #[cfg(any(target_os = "android", test))]
    Permission,
    #[cfg(any(target_os = "android", test))]
    Ready,
}

#[derive(Default)]
enum Task {
    #[default]
    Idle,
    Downloading(u32, Option<oneshot::Sender<()>>),
    Ready(Ready),
    Installing,
}

#[derive(Default)]
pub(super) struct Updates(Mutex<Task>);

impl Updates {
    fn begin(&self, id: u32) -> Result<oneshot::Receiver<()>> {
        let mut task = self.0.lock().unwrap();
        if matches!(*task, Task::Downloading(..) | Task::Installing) {
            return Err("已有更新任务进行中".into());
        }
        let (tx, rx) = oneshot::channel();
        *task = Task::Downloading(id, Some(tx));
        Ok(rx)
    }

    fn stop(&self, id: u32) {
        let mut task = self.0.lock().unwrap();
        match &mut *task {
            Task::Downloading(active, tx) if *active == id => {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(());
                }
            }
            Task::Ready(ready) if ready.id == id => *task = Task::Idle,
            _ => {}
        }
    }

    fn launch(
        &self,
        id: u32,
        open: impl FnOnce(&Ready, File) -> Result<InstallStep>,
    ) -> Result<InstallStep> {
        let ready = {
            let mut task = self.0.lock().unwrap();
            if !matches!(&*task, Task::Ready(r) if r.id == id) {
                return Err("请先下载安装包".into());
            }
            let Task::Ready(ready) = std::mem::replace(&mut *task, Task::Installing) else {
                unreachable!()
            };
            ready
        };
        let result = ready
            .package
            .verify_file(&ready.path)
            .and_then(|verified| open(&ready, verified));
        *self.0.lock().unwrap() = match &result {
            // Android can return from either the permission screen or the system installer.
            #[cfg(any(target_os = "android", test))]
            Ok(InstallStep::Permission | InstallStep::Ready) => Task::Ready(ready),
            #[cfg(windows)]
            Ok(InstallStep::Restarting) => {
                let _ = ready.path.keep();
                Task::Idle
            }
            _ => Task::Idle,
        };
        result
    }
}

#[tauri::command]
pub(super) async fn download(
    app: AppHandle,
    state: State<'_, Updates>,
    id: u32,
    package: Package,
    progress: Channel<u64>,
) -> Result<()> {
    let cancel = state.begin(id)?;
    let result = tokio::select! {
        biased;
        _ = cancel => Err("下载已取消".into()),
        result = fetch(&app,&package,progress) => result,
    };
    let mut task = state.0.lock().unwrap();
    let cancelled = matches!(*task, Task::Downloading(_, None));
    *task = Task::Idle;
    if cancelled {
        return Err("下载已取消".into());
    }
    *task = Task::Ready(Ready {
        id,
        path: result?,
        package,
    });
    Ok(())
}

#[tauri::command]
pub(super) fn cancel(state: State<'_, Updates>, id: u32) {
    state.stop(id);
}

#[cfg(target_os = "windows")]
fn verify_windows_version(path: &Path, expected: &str) -> Result<()> {
    use windows::{
        core::{w, HSTRING},
        Win32::Storage::FileSystem::{
            GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FFI_SIGNATURE,
            VS_FIXEDFILEINFO,
        },
    };
    let path = HSTRING::from(path.as_os_str());
    let invalid = "安装包内部版本与发布版本不符，请检查发布页";
    // SAFETY: Windows reports the required buffer size. The root query returns
    // a VS_FIXEDFILEINFO inside that live buffer. Check its size before reading.
    unsafe {
        let size = GetFileVersionInfoSizeW(&path, None);
        if size == 0 {
            return Err(invalid.into());
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(&path, None, size, data.as_mut_ptr().cast()).map_err(|_| invalid)?;
        let mut ptr = std::ptr::null_mut();
        let mut len = 0;
        if !VerQueryValueW(data.as_ptr().cast(), w!("\\"), &mut ptr, &mut len).as_bool()
            || ptr.is_null()
            || (len as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
        {
            return Err(invalid.into());
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        let (ms, ls) = (info.dwFileVersionMS, info.dwFileVersionLS);
        if info.dwSignature != VS_FFI_SIGNATURE as u32
            || format!("{}.{}.{}.{}", ms >> 16, ms & 0xffff, ls >> 16, ls & 0xffff)
                != format!("{expected}.0")
        {
            return Err(invalid.into());
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn open_package(app: &AppHandle, ready: &Ready, _verified: File) -> Result<InstallStep> {
    if cfg!(debug_assertions) {
        return Err("开发版不支持覆盖安装，请使用正式版更新".into());
    }
    verify_windows_version(&ready.path, &ready.package.version)?;
    std::process::Command::new(&ready.path)
        .args(["/S", "/UPDATE", "/R"])
        .arg(format!("/WAITPID={}", std::process::id()))
        .spawn()
        .map_err(|e| format!("启动安装程序失败：{e}"))?;
    app.exit(0);
    Ok(InstallStep::Restarting)
}

#[cfg(target_os = "macos")]
fn open_package(app: &AppHandle, ready: &Ready, verified: File) -> Result<InstallStep> {
    macos::install(app, verified, &ready.package.version)?;
    Ok(InstallStep::Restarting)
}

#[cfg(target_os = "android")]
fn open_package(app: &AppHandle, ready: &Ready, _verified: File) -> Result<InstallStep> {
    use tauri_plugin_android_files::AndroidFilesExt;
    let opened = app
        .android_files()
        .install_update(&ready.path, &ready.package.version)?;
    Ok(if opened {
        InstallStep::Ready
    } else {
        InstallStep::Permission
    })
}

#[tauri::command]
pub(super) async fn install(app: AppHandle, id: u32) -> Result<InstallStep> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Updates>()
            .launch(id, |ready, verified| open_package(&app, ready, verified))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests;
