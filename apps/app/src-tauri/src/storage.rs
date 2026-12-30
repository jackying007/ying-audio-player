use std::path::PathBuf;

#[cfg(target_os = "macos")]
use tauri::Manager;

// network_cache creates its own leaf directory and checks it for symlinks.
#[cfg(any(target_os = "macos", test))]
fn ensure_app_dir(path: PathBuf) -> Result<PathBuf, String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}

pub fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_files::AndroidFilesExt;
        let path = app.android_files().storage_root()?;
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        Ok(path)
    }
    #[cfg(target_os = "ios")]
    {
        use tauri_plugin_ios_files::IosFilesExt;
        app.ios_files().storage_root()
    }
    #[cfg(target_os = "macos")]
    {
        ensure_app_dir(app.path().app_data_dir().map_err(|e| e.to_string())?)
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_os = "macos")))]
    {
        let _ = app;
        let executable = std::env::current_exe().map_err(|e| e.to_string())?;
        executable
            .parent()
            .map(|p| p.to_owned())
            .ok_or_else(|| "无法获取应用所在目录".into())
    }
}

#[test]
fn index_and_network_cache_share_app_data_without_importing_old_files() {
    let temp = tempfile::tempdir().unwrap();
    let bundle = temp.path().join("Player.app/Contents/MacOS");
    std::fs::create_dir_all(&bundle).unwrap();
    std::fs::write(bundle.join("local-audio.sqlite3"), b"legacy").unwrap();
    let library = temp.path().join("Library");
    let old_cache = library.join("Caches/ying.audio.player/network-cache");
    std::fs::create_dir_all(&old_cache).unwrap();
    std::fs::write(old_cache.join("old.mp3"), b"legacy").unwrap();
    let data = ensure_app_dir(library.join("Application Support/ying.audio.player")).unwrap();
    assert!(!data.join("local-audio.sqlite3").exists());
    std::fs::write(data.join("local-audio.sqlite3"), b"new").unwrap();
    let cache = data.join("network-cache");
    let cover = crate::network_cache::cover_path(&cache, "music", "song.mp3").unwrap();
    std::fs::write(cover, b"cover").unwrap();
    assert!(cache.join("music/song.mp3.cover").is_file());
    assert!(!cache.join("old.mp3").exists());
    assert!(old_cache.join("old.mp3").is_file());
    assert_eq!(
        std::fs::read(bundle.join("local-audio.sqlite3")).unwrap(),
        b"legacy"
    );
}
