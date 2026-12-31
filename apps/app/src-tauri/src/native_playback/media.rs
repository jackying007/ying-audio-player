use super::{
    model::Song,
    resources::{Request, Resource},
};
use crate::{local_audio, network_cache::Kind};
use reqwest::Client;
use std::sync::Arc;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

type Result<T> = std::result::Result<T, String>;

pub(super) enum File {
    #[cfg(mobile)]
    Local(local_audio::TemporaryFile),
    #[cfg(not(mobile))]
    Original(PathBuf),
    Staged(tempfile::TempPath),
}

impl File {
    fn local(app: &AppHandle, id: i64) -> Result<Self> {
        #[cfg(mobile)]
        return local_audio::materialize_for_playback(app, id).map(Self::Local);
        #[cfg(not(mobile))]
        return local_audio::desktop_playback_path(app, id).map(Self::Original);
    }

    pub(super) fn path(&self) -> &Path {
        match self {
            #[cfg(mobile)]
            Self::Local(file) => &file.0,
            #[cfg(not(mobile))]
            Self::Original(path) => path,
            Self::Staged(file) => file,
        }
    }
}

pub(super) struct Prepared {
    pub(super) file: File,
    pub(super) warning: Option<String>,
    pub(super) cache: Option<(Arc<Request>, Arc<Vec<u8>>)>,
}

pub(super) fn staging(app: &AppHandle) -> Result<tempfile::TempDir> {
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join(if cfg!(mobile) {
            "mobile-playback"
        } else {
            "native-playback"
        });
    // A terminated process cannot release its staging files.
    #[cfg(mobile)]
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    tempfile::tempdir_in(root).map_err(|e| e.to_string())
}

pub(super) async fn prepare_local(app: AppHandle, song: Song) -> Result<Prepared> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(Prepared {
            file: File::local(&app, song.id)?,
            warning: None,
            cache: None,
        })
    })
    .await
    .map_err(|_| "无法读取本地歌曲")?
}

pub(super) async fn prepare_network(
    client: Client,
    directory: PathBuf,
    resource: Resource,
) -> Result<Prepared> {
    let request = resource.request.clone();
    let (mut staged, hit) = tauri::async_runtime::spawn_blocking(move || {
        let staged = tempfile::Builder::new()
            .suffix(".mp3")
            .tempfile_in(directory)
            .map_err(|_| "无法创建播放临时文件")?;
        let hit = request
            .entry
            .as_ref()
            .and_then(|e| e.copy_audio(&request.hash, staged.path()))
            .is_some();
        Ok::<_, String>((staged, hit))
    })
    .await
    .map_err(|_| "无法读取磁盘缓存")??;
    if hit {
        return Ok(Prepared {
            file: File::Staged(staged.into_temp_path()),
            warning: None,
            cache: None,
        });
    }
    let bytes = resource.load(&client).await?;
    tauri::async_runtime::spawn_blocking(move || {
        staged
            .as_file_mut()
            .set_len(0)
            .map_err(|_| "无法写入播放临时文件")?;
        staged
            .write_all(&bytes)
            .map_err(|_| "无法写入播放临时文件")?;
        let cache = resource
            .request
            .entry
            .is_some()
            .then_some((resource.request, bytes));
        Ok(Prepared {
            file: File::Staged(staged.into_temp_path()),
            warning: cache
                .is_none()
                .then(|| "本地缓存不可用，本次仍可播放".to_string()),
            cache,
        })
    })
    .await
    .map_err(|_| "无法准备音频文件")?
}

pub(super) async fn lyrics(
    app: AppHandle,
    client: Result<Client>,
    id: i64,
    kind: Kind,
    resource: Option<Result<Resource>>,
) -> Result<String> {
    let bytes = match resource {
        Some(remote) => remote?.load(&client?).await?,
        None => Arc::new(local_audio::lyrics_bytes(app, id, kind == Kind::PsLyrics).await?),
    };
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

pub(super) async fn artwork(
    app: AppHandle,
    client: Option<Client>,
    directory: PathBuf,
    song: Song,
    resource: Option<Result<Resource>>,
) -> Result<tempfile::TempPath> {
    let bytes: Arc<Vec<u8>> = if let Some(remote) = resource {
        remote?.load(&client.ok_or("无法加载网络封面")?).await?
    } else {
        local_audio::get_cover(app, song.id)
            .await?
            .map(|cover| Arc::new(cover.data))
            .ok_or("封面不存在")?
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut file = tempfile::Builder::new()
            .suffix(".img")
            .tempfile_in(directory)
            .map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        Ok(file.into_temp_path())
    })
    .await
    .map_err(|_| "无法准备歌曲封面")?
}

#[cfg(all(test, not(mobile)))]
mod tests {
    use super::*;

    #[test]
    fn releasing_a_local_source_keeps_the_original_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("原始歌曲.mp3");
        fs::write(&path, b"original audio").unwrap();
        let file = File::Original(path.clone());
        assert_eq!(file.path(), path);
        drop(file);
        assert_eq!(fs::read(path).unwrap(), b"original audio");
    }
}
