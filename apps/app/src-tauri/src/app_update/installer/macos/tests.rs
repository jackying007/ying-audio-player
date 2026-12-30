use super::*;
use flate2::{write::GzEncoder, Compression};
use std::cell::Cell;

const ID: &str = "ying.audio.player";
const EXE: &[u8] = &[0xcf, 0xfa, 0xed, 0xfe, 12, 0, 0, 1];

fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    for (path, data) in entries {
        let mut header = tar::Header::new_ustar();
        header.set_size(data.len() as u64);
        header.set_mode(0o755);
        if path.ends_with("symlink") {
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_link_name("../outside").unwrap();
        }
        // Write the raw name field so malformed paths reach the extractor.
        header.as_mut_bytes()[..path.len()].copy_from_slice(path.as_bytes());
        header.set_cksum();
        tar.append(&header, *data).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

#[test]
fn validates_archived_app_metadata_architecture_and_installed_location() {
    let plist = br#"<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>ying.audio.player</string>
    <key>CFBundleShortVersionString</key><string>1.2.3</string>
    <key>CFBundleExecutable</key><string>player</string>
    </dict></plist>"#;
    let bytes = archive(&[
        ("嘤嘤播放器.app/Contents/Info.plist", plist),
        ("嘤嘤播放器.app/Contents/MacOS/player", EXE),
    ]);
    let temp = tempfile::tempdir().unwrap();
    let bundle = extract(bytes.as_slice(), temp.path()).unwrap();
    let exe = validate(&bundle, ID, "1.2.3", "aarch64").unwrap();
    assert_eq!(installed_bundle(&exe).unwrap(), bundle);
    assert!(installed_bundle(Path::new("target/debug/player")).is_err());
    assert!(installed_bundle(Path::new(
        "/private/AppTranslocation/abc/Player.app/Contents/MacOS/player"
    ))
    .is_err());
    assert!(validate(&bundle, ID, "1.2.2", "aarch64").is_err());
    assert!(validate(&bundle, ID, "1.2.3", "x86_64").is_err());
    assert!(validate(&bundle, "other", "1.2.3", "aarch64").is_err());
}

#[test]
fn rejects_corrupt_archives_extra_roots_duplicates_and_links() {
    let mut truncated = archive(&[("Player.app/exe", EXE)]);
    truncated.truncate(truncated.len() - 5);
    for bytes in [
        truncated,
        archive(&[("readme", EXE)]),
        archive(&[("Player.app/../outside", EXE)]),
        archive(&[("/Player.app/exe", EXE)]),
        archive(&[("Player.app/symlink", b"")]),
        archive(&[("A.app/exe", EXE), ("B.app/exe", EXE)]),
        archive(&[("A.app/exe", EXE), ("A.app/exe", EXE)]),
    ] {
        let temp = tempfile::tempdir().unwrap();
        assert!(extract(bytes.as_slice(), temp.path()).is_err());
    }
}

#[cfg(target_os = "macos")]
#[test]
fn exchanges_real_bundle_directories_and_restores_on_launch_error() {
    let parent = tempfile::tempdir().unwrap();
    let staging = tempfile::tempdir_in(parent.path()).unwrap();
    let installed = parent.path().join("嘤嘤播放器.app");
    let staged = staging.path().join("嘤嘤播放器.app");
    for (path, version) in [(&installed, "old"), (&staged, "new")] {
        fs::create_dir(path).unwrap();
        fs::write(path.join("version"), version).unwrap();
    }
    system::swap(&installed, &staged).unwrap();
    assert_eq!(fs::read(installed.join("version")).unwrap(), b"new");
    assert_eq!(fs::read(staged.join("version")).unwrap(), b"old");
    let result = Replacement {
        installed: installed.clone(),
        previous: staged.clone(),
        staging,
    }
    .launch(
        |path| fs::read(path.join("version")).unwrap() == b"old",
        system::swap,
    );
    assert!(result.is_err());
    assert_eq!(fs::read(installed.join("version")).unwrap(), b"old");
    assert!(!staged.exists());
}

#[test]
fn rolls_back_if_launch_fails_and_preserves_backup_when_restore_fails() {
    for restore in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let staging = tempfile::tempdir_in(temp.path()).unwrap();
        let previous = staging.path().join("Player.app");
        let installed = temp.path().join("Player.app");
        fs::write(&installed, b"new").unwrap();
        fs::write(&previous, b"old").unwrap();
        let replaced = Replacement {
            installed: installed.clone(),
            previous: previous.clone(),
            staging,
        };
        let calls = Cell::new(0);
        let result = replaced.launch(
            |p| {
                calls.set(calls.get() + 1);
                fs::read(p).unwrap() == b"old"
            },
            |a, b| {
                if !restore {
                    return Err(io::ErrorKind::PermissionDenied.into());
                }
                fs::write(a, fs::read(b)?)?;
                fs::write(b, b"new")
            },
        );
        assert!(result.is_err());
        if restore {
            assert_eq!(calls.get(), 2);
            assert_eq!(fs::read(installed).unwrap(), b"old");
            assert!(!previous.exists());
        } else {
            assert_eq!(calls.get(), 1);
            assert_eq!(fs::read(previous).unwrap(), b"old");
        }
    }
}

#[test]
fn successful_launch_cleans_backup() {
    let temp = tempfile::tempdir().unwrap();
    let staging = tempfile::tempdir_in(temp.path()).unwrap();
    let previous = staging.path().join("Player.app");
    fs::write(&previous, b"old").unwrap();
    let installed = temp.path().join("Player.app");
    fs::write(&installed, b"new").unwrap();
    Replacement {
        installed: installed.clone(),
        previous: previous.clone(),
        staging,
    }
    .launch(|_| true, |_, _| panic!())
    .unwrap();
    assert!(!previous.exists());
    assert_eq!(fs::read(installed).unwrap(), b"new");
}
