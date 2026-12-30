use super::*;
use tempfile::NamedTempFile;

fn package() -> Package {
    Package {
        version: "0.2.0".into(),
        size: 4,
        digest: format!("sha256:{:x}", Sha256::digest(b"data")),
    }
}

#[test]
fn only_fixed_repository_and_matching_newer_stable_packages() {
    let current = Version::new(0, 1, 0);
    for (os, arch, expected) in [
        ("windows", "x86_64", "windows-x64-setup.exe"),
        ("macos", "aarch64", "macos-aarch64.app.tar.gz"),
        ("macos", "x86_64", "macos-x64.app.tar.gz"),
        ("android", "aarch64", "android-aarch64.apk"),
    ] {
        let url = package().url(&current, suffix(os, arch).unwrap()).unwrap();
        assert_eq!(url,format!("https://github.com/jackying007/ying-audio-player/releases/download/v0.2.0/ying-audio-player_0.2.0_{expected}"));
    }
    assert!(suffix("ios", "aarch64").is_err());
    assert!(suffix("macos", "other").is_err());
    for version in ["0.1.0", "0.0.9", "0.2.0-alpha", "0.3.0/foo", "1.2.3+x"] {
        let pkg = Package {
            version: version.into(),
            ..package()
        };
        assert!(pkg.url(&current, "windows-x64-setup.exe").is_err());
    }
    assert!(Package {
        digest: String::new(),
        ..package()
    }
    .url(&current, "windows-x64-setup.exe")
    .is_err());
}

#[test]
fn redirects_are_limited_to_https_asset_hosts() {
    assert!(allowed_redirect(
        &Url::parse("https://release-assets.githubusercontent.com/file?signature=abc").unwrap()
    ));
    for url in [
        "http://release-assets.githubusercontent.com/a",
        "https://objects.githubusercontent.com.evil.test/a",
        "https://objects.githubusercontent.com:1234/a",
        "https://foo@objects.githubusercontent.com/a",
    ] {
        assert!(!allowed_redirect(&Url::parse(url).unwrap()));
    }
}

#[tokio::test]
async fn stream_reports_progress_and_removes_invalid_packages() {
    let dir = tempfile::tempdir().unwrap();
    for input in ["dat", "data!", "fake", "data"] {
        let response = tauri::http::Response::new(input);
        let file = NamedTempFile::new_in(dir.path()).unwrap();
        let saved = file.path().to_owned();
        let progress = std::cell::Cell::new(0);
        let result = save_response(response.into(), file, &package(), |n| {
            progress.set(n);
            Ok(())
        })
        .await;
        if input == "data" {
            let path = result.unwrap();
            assert_eq!(progress.get(), 4);
            assert_eq!(fs::read(&path).unwrap(), b"data");
        } else {
            assert!(result.is_err());
        }
        assert!(!saved.exists());
    }
}

#[test]
fn cancel_only_signals_matching_download_and_blocks_overlapping_work() {
    let state = Updates::default();
    let mut signal = state.begin(10).unwrap();
    assert!(state.begin(11).is_err());
    state.stop(9);
    assert!(signal.try_recv().is_err());
    state.stop(10);
    assert_eq!(signal.try_recv(), Ok(()));
}

fn stage(dir: &Path) -> (Updates, std::path::PathBuf) {
    let path = NamedTempFile::new_in(dir).unwrap().into_temp_path();
    fs::write(&path, b"data").unwrap();
    let saved = path.to_owned();
    (
        Updates(Mutex::new(Task::Ready(Ready {
            id: 7,
            path,
            package: package(),
        }))),
        saved,
    )
}

#[test]
fn cleanup_only_deletes_expired_update_files() {
    let dir = tempfile::tempdir().unwrap();
    for name in [
        "ying-update-old.apk",
        "ying-update-old.exe",
        "other.exe",
        "ying-update-new.apk",
    ] {
        let file = File::create(dir.path().join(name)).unwrap();
        if !name.contains("new") {
            file.set_modified(std::time::SystemTime::now() - Duration::from_secs(86401))
                .unwrap();
        }
    }
    cleanup(dir.path());
    assert!(!dir.path().join("ying-update-old.apk").exists());
    assert!(!dir.path().join("ying-update-old.exe").exists());
    assert!(dir.path().join("other.exe").exists());
    assert!(dir.path().join("ying-update-new.apk").exists());
}

#[cfg(all(windows, target_env = "msvc"))]
#[test]
fn windows_checks_embedded_version_even_if_the_exe_is_renamed() {
    let dir = tempfile::tempdir().unwrap();
    let setup = dir
        .path()
        .join("ying-audio-player_99.0.0_windows-x64-setup.exe");
    fs::copy(std::env::current_exe().unwrap(), &setup).unwrap();
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../../tauri.conf.json")).unwrap();
    verify_windows_version(&setup, config["version"].as_str().unwrap()).unwrap();
    assert!(verify_windows_version(&setup, "99.0.0").is_err());
    fs::write(&setup, b"bad").unwrap();
    assert!(verify_windows_version(&setup, "0.0.0").is_err());
}

#[cfg(windows)]
#[test]
fn verified_installer_cannot_be_overwritten_until_spawn_finishes() {
    let dir = tempfile::tempdir().unwrap();
    let (state, path) = stage(dir.path());
    state
        .launch(7, |_, _verified| {
            assert!(fs::write(&path, b"fake").is_err());
            assert!(fs::remove_file(&path).is_err());
            Ok(InstallStep::Restarting)
        })
        .unwrap();
    fs::remove_file(path).unwrap();
}

#[test]
fn installation_rechecks_file_and_permission_retry_retains_original_task() {
    let dir = tempfile::tempdir().unwrap();
    let (state, path) = stage(dir.path());
    assert!(state.launch(8, |_, _| panic!()).is_err());
    for step in [
        InstallStep::Permission,
        InstallStep::Ready,
        InstallStep::Ready,
    ] {
        state.launch(7, |_, _| Ok(step)).unwrap();
        assert!(path.exists());
    }
    fs::write(&path, b"fake").unwrap();
    assert!(state.launch(7, |_, _| panic!()).is_err());
    assert!(!path.exists());

    let (state, path) = stage(dir.path());
    assert!(state.launch(7, |_, _| Err("cannot open".into())).is_err());
    assert!(!path.exists());

    let (state, path) = stage(dir.path());
    state
        .launch(7, |_, mut verified| {
            use std::io::Read;
            let mut contents = Vec::new();
            verified.read_to_end(&mut contents).unwrap();
            assert_eq!(contents, b"data");
            Ok(InstallStep::Restarting)
        })
        .unwrap();
    assert_eq!(path.exists(), cfg!(windows));
    assert!(state.launch(7, |_, _| panic!()).is_err());

    let (state, path) = stage(dir.path());
    state.launch(7, |_, _| Ok(InstallStep::Ready)).unwrap();
    state.stop(7);
    assert!(!path.exists());
}
