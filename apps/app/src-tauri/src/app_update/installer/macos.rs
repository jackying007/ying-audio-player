use super::Result;
use flate2::read::GzDecoder;
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use tempfile::TempDir;

const INVALID_BUNDLE: &str = "更新包中的应用与当前播放器、版本或架构不匹配";
const INVALID_ARCHIVE: &str = "更新压缩包无效，请重新下载或查看发布页";

fn installed_bundle(exe: &Path) -> Result<&Path> {
    let bundle = exe
        .ancestors()
        .nth(3)
        .filter(|p| {
            p.extension().is_some_and(|s| s == "app")
                && exe
                    .parent()
                    .is_some_and(|dir| dir == p.join("Contents/MacOS"))
                && !p
                    .components()
                    .any(|part| part.as_os_str() == "AppTranslocation")
        })
        .ok_or("请先将播放器安装到可写目录，再从已安装的应用更新")?;
    Ok(bundle)
}

// The release archive contains one complete .app tree. Don't unpack links,
// devices, parent paths, or entries for a second bundle.
fn extract(file: impl Read, dir: &Path) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, INVALID_ARCHIVE);
    let mut archive = tar::Archive::new(GzDecoder::new(file));
    archive.set_overwrite(false);
    archive.set_mask(0o022);
    let mut root = None;
    let mut remaining = 1024u64 * 1024 * 1024;
    for (index, entry) in archive.entries()?.enumerate() {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        if index >= 16384 || !(kind.is_file() || kind.is_dir()) {
            return Err(invalid());
        }
        remaining = remaining.checked_sub(entry.size()).ok_or_else(invalid)?;
        let path = entry.path()?;
        if !path.components().all(|c| matches!(c, Component::Normal(_))) {
            return Err(invalid());
        }
        let name = path.iter().next().ok_or_else(invalid)?;
        let bundle = dir.join(name);
        if !bundle.extension().is_some_and(|ext| ext == "app")
            || root.get_or_insert_with(|| bundle.clone()) != &bundle
        {
            return Err(invalid());
        }
        if !entry.unpack_in(dir)? {
            return Err(invalid());
        }
    }
    // Consume the gzip trailer as well so a truncated stream is rejected.
    let mut gzip = archive.into_inner();
    if io::copy(&mut gzip.by_ref().take(65537), &mut io::sink())? > 65536 {
        return Err(invalid());
    }
    root.ok_or_else(invalid)
}

#[derive(Deserialize)]
struct Info {
    #[serde(rename = "CFBundleIdentifier")]
    id: String,
    #[serde(rename = "CFBundleShortVersionString")]
    version: String,
    #[serde(rename = "CFBundleExecutable")]
    executable: String,
}

fn validate(bundle: &Path, identifier: &str, version: &str, arch: &str) -> Result<PathBuf> {
    let info: Info =
        plist::from_file(bundle.join("Contents/Info.plist")).map_err(|_| INVALID_BUNDLE)?;
    let name = Path::new(&info.executable);
    if info.id != identifier
        || info.version != version
        || name.file_name() != Some(name.as_os_str())
    {
        return Err(INVALID_BUNDLE.into());
    }
    let exe = bundle.join("Contents/MacOS").join(name);
    let mut header = [0u8; 8];
    File::open(&exe)
        .and_then(|mut file| file.read_exact(&mut header))
        .map_err(|_| INVALID_BUNDLE)?;
    // Single-architecture little-endian Mach-O 64, as produced by build:mac.
    let cpu = match arch {
        "aarch64" => 12,
        "x86_64" => 7,
        _ => return Err(INVALID_BUNDLE.into()),
    };
    if header != [0xcf, 0xfa, 0xed, 0xfe, cpu, 0, 0, 1] {
        return Err(INVALID_BUNDLE.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(&exe)
            .map_err(|_| INVALID_BUNDLE)?
            .permissions()
            .mode()
            & 0o111
            == 0
        {
            return Err(INVALID_BUNDLE.into());
        }
    }
    Ok(exe)
}

// Keep the old bundle in the private staging directory until Launch Services
// has accepted the new launch. Only the running bundle can be the target.
struct Replacement {
    installed: PathBuf,
    previous: PathBuf,
    staging: TempDir,
}

impl Replacement {
    fn launch(
        self,
        open: impl Fn(&Path) -> bool,
        swap: impl Fn(&Path, &Path) -> io::Result<()>,
    ) -> Result<()> {
        if open(&self.installed) {
            return Ok(());
        }
        if swap(&self.installed, &self.previous).is_err() {
            let backup = self.staging.keep();
            return Err(format!("重启失败，旧版保留在 {}", backup.display()));
        }
        if !open(&self.installed) {
            return Err("已恢复旧版，请手动启动播放器".into());
        }
        Err("新版启动失败，已恢复旧版".into())
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use std::{ffi::CString, os::unix::ffi::OsStrExt, process::Command, sync::Mutex};

    static PENDING: Mutex<Option<Replacement>> = Mutex::new(None);

    pub(super) fn swap(a: &Path, b: &Path) -> io::Result<()> {
        let a = CString::new(a.as_os_str().as_bytes())?;
        let b = CString::new(b.as_os_str().as_bytes())?;
        // SAFETY: both paths are live NUL-terminated strings. RENAME_SWAP
        // leaves the original in place if the filesystem rejects the exchange.
        if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn verify_signature(installed: &Path, staged: &Path) -> Result<()> {
        let signature = "Contents/_CodeSignature";
        if !installed.join(signature).exists() && !staged.join(signature).exists() {
            return Ok(());
        }
        let mut verify = Command::new("/usr/bin/codesign");
        verify.args(["--verify", "--deep", "--strict"]);
        if installed.join(signature).exists() {
            let output = Command::new("/usr/bin/codesign")
                .arg("-dv")
                .arg(installed)
                .output()
                .map_err(|_| "无法检查当前应用签名")?;
            if !output.status.success() {
                return Err("无法读取当前应用签名".into());
            }
            let details = String::from_utf8_lossy(&output.stderr);
            if let Some(team) = details
                .lines()
                .find_map(|l| l.strip_prefix("TeamIdentifier="))
                .filter(|s| *s != "not set")
            {
                if team.is_empty() || !team.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return Err("无法识别当前应用的签名团队".into());
                }
                verify.arg("-R").arg(format!(
                    "anchor apple generic and certificate leaf[subject.OU] = \"{team}\""
                ));
            }
        }
        if !verify.arg(staged).status().is_ok_and(|s| s.success()) {
            return Err("新版应用签名校验失败，已保留当前版本".into());
        }
        Ok(())
    }

    pub(crate) fn install(app: &tauri::AppHandle, archive: File, version: &str) -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        use tauri::Manager;
        let exe = tauri::process::current_binary(&app.env()).map_err(|_| "无法定位当前播放器")?;
        let installed = installed_bundle(&exe)?;
        let identifier = &app.config().identifier;
        let arch = std::env::consts::ARCH;
        if validate(
            installed,
            identifier,
            &app.package_info().version.to_string(),
            arch,
        )? != exe
        {
            return Err(INVALID_BUNDLE.into());
        }
        let parent = installed.parent().ok_or(INVALID_BUNDLE)?;
        let staging = tempfile::Builder::new()
            .prefix(".ying-update-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(parent)
            .map_err(|_| "应用所在目录不可写，请将播放器移到可写目录后重试")?;
        let staged =
            extract(archive, staging.path()).map_err(|e| format!("解压更新包失败：{e}"))?;
        validate(&staged, identifier, version, arch)?;
        verify_signature(installed, &staged)?;
        {
            let mut pending = PENDING.lock().unwrap();
            if pending.is_some() {
                return Err("播放器正在重启".into());
            }
            swap(installed, &staged).map_err(|e| format!("无法替换应用，已保留旧版：{e}"))?;
            *pending = Some(Replacement {
                installed: installed.to_owned(),
                previous: staged,
                staging,
            });
        }
        // Use the normal shutdown path so the player releases its media session first.
        app.exit(0);
        Ok(())
    }

    pub(crate) fn relaunch() {
        let Some(replacement) = PENDING.lock().unwrap().take() else {
            return;
        };
        if let Err(error) = replacement.launch(
            |bundle| {
                Command::new("/usr/bin/open")
                    .arg("-n")
                    .arg(bundle)
                    .status()
                    .is_ok_and(|s| s.success())
            },
            swap,
        ) {
            eprintln!("{error}");
            if let Some(mtm) = objc2::MainThreadMarker::new() {
                use objc2_foundation::NSString;
                let alert = objc2_app_kit::NSAlert::new(mtm);
                alert.setMessageText(&NSString::from_str("播放器更新失败"));
                alert.setInformativeText(&NSString::from_str(&error));
                alert.runModal();
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) use system::{install, relaunch};

#[cfg(test)]
mod tests;
