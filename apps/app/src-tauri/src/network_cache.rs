use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Audio,
    Lyrics,
    PsLyrics,
    Cover,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Audio => "audio",
            Self::Lyrics => "lyrics",
            Self::PsLyrics => "psLyrics",
            Self::Cover => "cover",
        }
    }
    pub fn limit(self) -> usize {
        (match self {
            Self::Audio => 50,
            Self::Cover => 10,
            _ => 1,
        }) * 1024
            * 1024
    }
}

#[derive(Clone, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Identity {
    pub connection: String,
    pub folder_id: i64,
    pub audio_id: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    hash: String,
    size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    modified_ns: Option<u64>,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u8,
    #[serde(flatten)]
    identity: Identity,
    #[serde(flatten)]
    records: BTreeMap<Kind, Record>,
}

const MANIFEST_VERSION: u8 = 2;

pub(crate) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn modified(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos()
        .try_into()
        .ok()
}

fn read_bounded(path: &Path, limit: usize) -> Option<Vec<u8>> {
    if !(1..=limit as u64).contains(&file_size(path)?) {
        return None;
    }
    fs::read(path)
        .ok()
        .filter(|bytes| !bytes.is_empty() && bytes.len() <= limit)
}

fn stage(dir: &Path, bytes: &[u8]) -> Result<tempfile::NamedTempFile> {
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    Ok(file)
}

#[derive(Clone)]
pub(crate) struct Location {
    pub identity: Identity,
    root: PathBuf,
    folder: String,
    filename: String,
}

impl Location {
    pub fn new(root: PathBuf, identity: Identity, folder: &str, filename: &str) -> Option<Self> {
        if !valid_hash(&identity.connection)
            || identity.audio_id <= 0
            || identity.folder_id <= 0
            || folder.is_empty()
            || !is_mp3(filename)
        {
            return None;
        }
        Some(Self {
            identity,
            root,
            folder: folder.to_owned(),
            filename: filename.to_owned(),
        })
    }
    pub fn lock_path(&self) -> PathBuf {
        let path = self
            .root
            .join(safe_name(&self.folder))
            .join(safe_name(&self.filename));
        if cfg!(any(
            target_os = "windows",
            target_os = "macos",
            target_os = "ios"
        )) {
            PathBuf::from(path.to_string_lossy().to_lowercase())
        } else {
            path
        }
    }
    fn open(&self, create: bool) -> Result<Files> {
        let dir = entry_directory(&self.root, &self.folder, create)?;
        let filename = safe_name(&self.filename);
        let marker = dir.join(format!("{filename}.json"));
        let file = dir.join(&filename);
        let existing = read_bounded(&marker, 16 * 1024);
        let saved = existing
            .as_deref()
            .and_then(|bytes| serde_json::from_slice::<Manifest>(bytes).ok())
            .filter(|m| m.version == MANIFEST_VERSION && m.identity == self.identity);
        let reset = create && existing.is_some() && saved.is_none();
        let files = Files {
            file,
            marker,
            manifest: saved.unwrap_or_else(|| Manifest {
                version: MANIFEST_VERSION,
                identity: self.identity.clone(),
                records: BTreeMap::new(),
            }),
        };
        // Invalidate a different identity before replacing any of its files.
        if reset {
            files.commit()?;
        }
        Ok(files)
    }
}

struct Files {
    file: PathBuf,
    marker: PathBuf,
    manifest: Manifest,
}

impl Files {
    fn path(&self, kind: Kind) -> PathBuf {
        match kind {
            Kind::Audio => self.file.clone(),
            Kind::Lyrics => self.file.with_extension("lrc"),
            Kind::PsLyrics => self.file.with_extension("ps.lrc"),
            Kind::Cover => self.marker.with_extension("cover"),
        }
    }
    fn commit(&self) -> Result<()> {
        stage(
            self.marker.parent().ok_or("无效缓存路径")?,
            &serde_json::to_vec(&self.manifest).map_err(|e| e.to_string())?,
        )?
        .persist(&self.marker)
        .map_err(|e| e.to_string())?;
        Ok(())
    }
    fn matches(&self, kind: Kind, hash: &str) -> bool {
        self.manifest.records.get(&kind).is_some_and(|record| {
            record.hash == hash
                && (1..=kind.limit() as u64).contains(&record.size)
                && file_size(&self.path(kind)) == Some(record.size)
        })
    }
    fn forget(&mut self, kind: Kind) -> Result<()> {
        // Publish a partial manifest first. A crash between two renames must
        // never leave a new file paired with the previous version's record.
        if self.manifest.records.remove(&kind).is_some() {
            self.commit()?;
        }
        Ok(())
    }
    fn store(
        &mut self,
        kind: Kind,
        hash: &str,
        file: tempfile::NamedTempFile,
        size: u64,
        mime: Option<String>,
    ) -> Result<()> {
        let path = self.path(kind);
        self.forget(kind)?;
        file.persist(&path).map_err(|e| e.to_string())?;
        self.manifest.records.insert(
            kind,
            Record {
                hash: hash.to_owned(),
                size,
                mime,
                modified_ns: if kind == Kind::Audio {
                    modified(&path)
                } else {
                    None
                },
            },
        );
        self.commit()
    }
}

#[derive(Clone)]
pub(crate) struct Entry {
    pub location: Location,
    pub lock: Arc<Mutex<()>>,
}

impl Entry {
    pub fn copy_audio(&self, hash: &str, destination: &Path) -> Option<()> {
        let _guard = self.lock.lock().ok()?;
        let mut files = self.location.open(false).ok()?;
        if !files.matches(Kind::Audio, hash) {
            return None;
        }
        let record = files.manifest.records.get_mut(&Kind::Audio)?;
        let stamp = modified(&files.file);
        if fs::copy(&files.file, destination).ok()? != record.size {
            return None;
        }
        if stamp.is_none() || stamp != record.modified_ns {
            let mut hasher = Sha256::new();
            io::copy(&mut fs::File::open(destination).ok()?, &mut hasher).ok()?;
            if format!("{:x}", hasher.finalize()) != hash {
                return None;
            }
            record.modified_ns = stamp;
            let _ = files.commit();
        }
        Some(())
    }
    pub fn read(&self, kind: Kind, hash: &str) -> Option<Vec<u8>> {
        let bytes = {
            let _guard = self.lock.lock().ok()?;
            let files = self.location.open(false).ok()?;
            if !files.matches(kind, hash) {
                return None;
            }
            read_bounded(&files.path(kind), kind.limit())?
        };
        if kind == Kind::Cover {
            cover_mime(&bytes).ok()?;
        } else if digest(&bytes) != hash {
            return None;
        }
        Some(bytes)
    }
    pub fn publish(
        &self,
        kind: Kind,
        hash: &str,
        bytes: &[u8],
        mime: Option<String>,
        current: impl Fn() -> bool,
    ) -> Result<()> {
        if !valid_hash(hash) || bytes.is_empty() || bytes.len() > kind.limit() {
            return Err("无效缓存数据".into());
        }
        if !current() {
            return Ok(());
        }
        // Stage large files without blocking other resources. A cancelled write
        // must leave the previous manifest and all published files intact.
        let dir = entry_directory(&self.location.root, &self.location.folder, true)?;
        let file = stage(&dir, bytes)?;
        let _guard = self.lock.lock().map_err(|e| e.to_string())?;
        if !current() {
            return Ok(());
        }
        let mut files = self.location.open(true)?;
        files.store(kind, hash, file, bytes.len() as u64, mime)
    }
    pub fn remove(&self, kind: Kind, current: impl Fn() -> bool) -> Result<()> {
        let _guard = self.lock.lock().map_err(|e| e.to_string())?;
        if !current() {
            return Ok(());
        }
        let mut files = self.location.open(false)?;
        if files.manifest.records.contains_key(&kind) {
            files.forget(kind)?;
            let _ = fs::remove_file(files.path(kind));
        }
        Ok(())
    }
}

fn safe_name(value: &str) -> String {
    let name: String = value
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_matches([' ', '.']);
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(*prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
    if name.is_empty() || reserved {
        format!("_{name}")
    } else {
        name.to_owned()
    }
}

pub(crate) fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

fn is_mp3(filename: &str) -> bool {
    Path::new(filename)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("mp3"))
}

pub(crate) fn cache_root(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(crate::storage::root(app)?.join("network-cache"))
}

// Reject links and junctions in cache directories.
fn directory(path: &Path, create: bool) -> Result<PathBuf> {
    if create {
        match fs::create_dir(path) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.to_string()),
        }
    }
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    let canonical = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let parent =
        fs::canonicalize(path.parent().ok_or("无效缓存目录")?).map_err(|e| e.to_string())?;
    if !metadata.is_dir()
        || metadata.file_type().is_symlink()
        || canonical != parent.join(path.file_name().ok_or("无效缓存目录")?)
    {
        return Err("缓存目录不能是链接或重定向目录".into());
    }
    Ok(canonical)
}

fn entry_directory(root: &Path, folder_name: &str, create: bool) -> Result<PathBuf> {
    let root = directory(root, create)?;
    directory(&root.join(safe_name(folder_name)), create)
}

#[cfg(test)]
pub(crate) fn cover_path(root: &Path, folder_name: &str, filename: &str) -> Result<PathBuf> {
    let location = Location::new(
        root.to_owned(),
        Identity {
            connection: "a".repeat(64),
            folder_id: 1,
            audio_id: 1,
        },
        folder_name,
        filename,
    )
    .ok_or("无效缓存标识")?;
    Ok(location.open(true)?.path(Kind::Cover))
}

pub(crate) fn file_size(path: &Path) -> Option<u64> {
    let metadata = fs::symlink_metadata(path).ok()?;
    (metadata.is_file() && !metadata.file_type().is_symlink()).then_some(metadata.len())
}

pub(crate) fn cover_mime(bytes: &[u8]) -> Result<String> {
    let invalid = || "封面格式无效或无法解码".to_string();
    let format = image::guess_format(bytes).map_err(|_| invalid())?;
    let mut reader = image::ImageReader::with_format(io::Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(128 * 1024 * 1024);
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    reader.limits(limits);
    reader.decode().map_err(|_| invalid())?;
    Ok(format.to_mime_type().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn entry(root: &Path) -> Entry {
        Entry {
            location: Location::new(
                root.join("network-cache"),
                Identity {
                    connection: "a".repeat(64),
                    audio_id: 7,
                    folder_id: 2,
                },
                "我的 音乐",
                "原版.live.MP3",
            )
            .unwrap(),
            lock: Arc::default(),
        }
    }
    fn save(e: &Entry, k: Kind, data: &[u8]) {
        e.publish(k, &digest(data), data, None, || true).unwrap()
    }
    fn copy(e: &Entry, root: &Path) -> Option<Vec<u8>> {
        let dest = root.join("stage.mp3");
        e.copy_audio(&digest(b"audio"), &dest)?;
        fs::read(dest).ok()
    }
    #[test]
    fn independent_versions_and_missing_files() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        save(&e, Kind::Audio, b"audio");
        save(&e, Kind::Lyrics, b"old");
        save(&e, Kind::PsLyrics, b"annotation");
        let files = e.location.open(false).unwrap();
        assert_eq!(files.manifest.records.len(), 3);
        assert_eq!(
            files.path(Kind::PsLyrics).file_name().unwrap(),
            "原版.live.ps.lrc"
        );
        assert_eq!(files.marker.file_name().unwrap(), "原版.live.MP3.json");
        assert!(!e.location.root.join("annotations").exists());
        assert!(e.read(Kind::Lyrics, &digest(b"new")).is_none());
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
        fs::remove_file(files.path(Kind::Lyrics)).unwrap();
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
        save(&e, Kind::Lyrics, b"new");
        assert_eq!(e.read(Kind::Lyrics, &digest(b"new")).unwrap(), b"new");
        assert_eq!(
            e.read(Kind::PsLyrics, &digest(b"annotation")).unwrap(),
            b"annotation"
        );
        assert!(e
            .copy_audio(&digest(b"new mp3"), &tmp.path().join("stage"))
            .is_none());
        fs::remove_file(&files.file).unwrap();
        assert_eq!(e.read(Kind::Lyrics, &digest(b"new")).unwrap(), b"new");
        e.remove(Kind::Lyrics, || true).unwrap();
        assert!(!files.path(Kind::Lyrics).exists());
        assert!(files.path(Kind::PsLyrics).exists());
    }
    #[test]
    fn each_resource_detects_corruption_without_invalidating_others() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        save(&e, Kind::Audio, b"audio");
        let files = e.location.open(false).unwrap();
        for kind in [Kind::Lyrics, Kind::PsLyrics] {
            save(&e, kind, b"lrc");
            fs::write(files.path(kind), b"bad").unwrap();
            assert!(e.read(kind, &digest(b"lrc")).is_none());
        }
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
        fs::write(&files.file, b"x").unwrap();
        assert!(copy(&e, tmp.path()).is_none());
        fs::write(&files.file, b"other").unwrap();
        fs::File::options()
            .write(true)
            .open(&files.file)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1700000000))
            .unwrap();
        assert!(copy(&e, tmp.path()).is_none());
        save(&e, Kind::Audio, b"audio");
        fs::write(&files.marker, b"not json").unwrap();
        assert!(copy(&e, tmp.path()).is_none());
    }
    #[test]
    fn files_without_a_current_manifest_are_ignored_until_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        let files = e.location.open(true).unwrap();
        let png = include_bytes!("../icons/32x32.png");
        fs::write(&files.file, b"audio").unwrap();
        fs::write(files.path(Kind::Lyrics), b"lrc").unwrap();
        fs::write(files.path(Kind::PsLyrics), b"ps").unwrap();
        fs::write(files.path(Kind::Cover), png).unwrap();
        for marker in [
            None,
            Some(
                json!({
                    "version": 1, "connection": "a".repeat(64), "audioId": 7, "folderId": 2,
                    "audio": { "hash": digest(b"audio"), "size": 5 }
                })
                .to_string(),
            ),
        ] {
            if let Some(text) = &marker {
                fs::write(&files.marker, text).unwrap();
            }
            assert!(copy(&e, tmp.path()).is_none());
            assert!(e.read(Kind::Lyrics, &digest(b"lrc")).is_none());
            assert!(e.read(Kind::PsLyrics, &digest(b"ps")).is_none());
            assert!(e.read(Kind::Cover, &digest(b"audio")).is_none());
            assert_eq!(fs::read_to_string(&files.marker).ok(), marker);
        }
        save(&e, Kind::Audio, b"audio");
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
        assert_eq!(e.location.open(false).unwrap().manifest.records.len(), 1);
        assert!(e.read(Kind::PsLyrics, &digest(b"ps")).is_none());
    }

    #[test]
    fn raw_cover_can_be_cached_before_audio() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        let png = include_bytes!("../icons/32x32.png");
        let hash = digest(b"audio");
        e.publish(
            Kind::Cover,
            &hash,
            png,
            Some(cover_mime(png).unwrap()),
            || true,
        )
        .unwrap();
        let path = e.location.open(false).unwrap().path(Kind::Cover);
        assert_eq!(fs::read(&path).unwrap(), png);
        assert_eq!(
            e.location.open(false).unwrap().manifest.records[&Kind::Cover]
                .mime
                .as_deref(),
            Some("image/png")
        );
        save(&e, Kind::Audio, b"audio");
        assert_eq!(e.read(Kind::Cover, &hash).unwrap(), png);
        assert!(e.read(Kind::Cover, &digest(b"changed")).is_none());
        fs::write(&path, vec![0; png.len()]).unwrap();
        assert!(e.read(Kind::Cover, &hash).is_none());
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
    }
    #[test]
    fn cancelled_publication_keeps_the_previous_manifest_and_files() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        save(&e, Kind::Audio, b"audio");
        save(&e, Kind::Lyrics, b"lyrics");
        let files = e.location.open(false).unwrap();
        let before = fs::read(&files.marker).unwrap();
        let active = std::cell::Cell::new(true);
        e.publish(Kind::Audio, &digest(b"changed"), b"changed", None, || {
            active.replace(false)
        })
        .unwrap();
        assert_eq!(fs::read(&files.marker).unwrap(), before);
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
        assert_eq!(e.read(Kind::Lyrics, &digest(b"lyrics")).unwrap(), b"lyrics");
        assert_eq!(
            fs::read_dir(files.file.parent().unwrap()).unwrap().count(),
            3
        );
    }
    #[test]
    fn concurrent_publications_merge_and_failed_updates_leave_audio_intact() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        std::thread::scope(|scope| {
            for kind in [Kind::Audio, Kind::Lyrics, Kind::PsLyrics] {
                let e = &e;
                scope.spawn(move || save(e, kind, kind.name().as_bytes()));
            }
        });
        let files = e.location.open(false).unwrap();
        assert_eq!(files.manifest.records.len(), 3);
        fs::remove_file(files.path(Kind::Lyrics)).unwrap();
        fs::create_dir(files.path(Kind::Lyrics)).unwrap();
        assert!(e
            .publish(Kind::Lyrics, &digest(b"new"), b"new", None, || true)
            .is_err());
        assert_eq!(copy(&e, tmp.path()).unwrap(), b"audio");
        assert_eq!(e.location.open(false).unwrap().manifest.records.len(), 2);
    }
    #[test]
    fn identity_is_checked_even_for_equal_content() {
        let tmp = tempfile::tempdir().unwrap();
        let e = entry(tmp.path());
        save(&e, Kind::Audio, b"audio");
        save(&e, Kind::PsLyrics, b"ann");
        let mut other = e.clone();
        other.location.identity.connection = "b".repeat(64);
        assert!(copy(&other, tmp.path()).is_none());
        assert!(other.read(Kind::PsLyrics, &digest(b"ann")).is_none());
        save(&other, Kind::Lyrics, b"lrc");
        assert!(copy(&e, tmp.path()).is_none());
        assert!(other.read(Kind::PsLyrics, &digest(b"ann")).is_none());
        other.location.identity.audio_id += 1;
        assert!(other.read(Kind::Lyrics, &digest(b"lrc")).is_none());
    }
    #[test]
    fn paths_and_versions_are_confined_to_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let mut e = entry(tmp.path());
        e.location.folder = "../../CON:<>".into();
        e.location.filename = "../../NUL.mp3".into();
        save(&e, Kind::Audio, b"audio");
        assert!(e
            .location
            .open(false)
            .unwrap()
            .file
            .starts_with(fs::canonicalize(&e.location.root).unwrap()));
        for name in ["CON.mp3", "LPT1.mp3", "COM¹.mp3"] {
            assert!(safe_name(name).starts_with('_'))
        }
        assert!(e
            .publish(Kind::Audio, "../bad", b"audio", None, || true)
            .is_err());
        assert!(Location::new(
            tmp.path().into(),
            e.location.identity.clone(),
            "a",
            "song.txt"
        )
        .is_none());
    }
}
