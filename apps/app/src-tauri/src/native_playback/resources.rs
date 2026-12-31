use super::{
    http,
    model::{Connection, Song},
};
use crate::network_cache::{self, digest, Entry, Identity, Kind, Location};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
};
use tokio::sync::OnceCell;

type Result<T> = std::result::Result<T, String>;
type Bytes = Arc<Vec<u8>>;

// The registry protects only reservations. Network requests never take a disk lock.
#[derive(Default)]
pub(super) struct Resources {
    songs: Mutex<HashMap<PathBuf, Slot>>,
}
struct Slot {
    identity: Identity,
    lock: Weak<Mutex<()>>,
    current: HashMap<Kind, Weak<Request>>,
}
impl Slot {
    fn cancel(&mut self) {
        for request in self.current.drain().filter_map(|(_, r)| r.upgrade()) {
            request.current.store(false, Ordering::Release);
        }
    }
}

pub(super) struct Request {
    pub(super) entry: Option<Entry>,
    kind: Kind,
    pub(super) hash: String,
    current: AtomicBool,
    result: OnceCell<Result<Bytes>>,
}

pub(super) struct Track {
    location: Option<Location>,
    id: i64,
}
impl Track {
    pub fn new(
        root: Option<PathBuf>,
        connection: &Connection,
        folder_id: i64,
        id: i64,
        folder: Option<&str>,
        filename: Option<&str>,
    ) -> Self {
        let identity = Identity {
            connection: digest(
                &serde_json::to_vec(&[&connection.server_url, &connection.token]).unwrap(),
            ),
            folder_id,
            audio_id: id,
        };
        let location = root.and_then(|root| Location::new(root, identity, folder?, filename?));
        Self { location, id }
    }
    pub fn song(app: &tauri::AppHandle, connection: &Connection, song: &Song) -> Self {
        Self::new(
            network_cache::cache_root(app).ok(),
            connection,
            song.folder_id,
            song.id,
            song.folder_name.as_deref(),
            song.filename.as_deref(),
        )
    }
}

impl Resources {
    pub fn disconnect(&self) {
        for slot in self.songs.lock().unwrap().values_mut() {
            slot.cancel()
        }
    }
    fn reserve(&self, track: &Track, kind: Kind, hash: &str) -> Arc<Request> {
        let new = |entry| {
            Arc::new(Request {
                entry,
                kind,
                hash: hash.to_owned(),
                current: AtomicBool::new(true),
                result: OnceCell::new(),
            })
        };
        let Some(location) = &track.location else {
            return new(None);
        };
        let mut slots = self.songs.lock().unwrap();
        slots.retain(|_, s| s.lock.strong_count() > 0);
        let slot = slots.entry(location.lock_path()).or_insert_with(|| Slot {
            identity: location.identity.clone(),
            lock: Weak::new(),
            current: HashMap::new(),
        });
        if slot.identity != location.identity {
            slot.cancel();
            slot.identity = location.identity.clone();
        }
        if let Some(previous) = slot.current.get(&kind).and_then(Weak::upgrade) {
            if previous.hash == hash {
                return previous;
            }
            previous.current.store(false, Ordering::Release);
        }
        let lock = slot.lock.upgrade().unwrap_or_default();
        slot.lock = Arc::downgrade(&lock);
        let request = new(Some(Entry {
            location: location.clone(),
            lock,
        }));
        slot.current.insert(kind, Arc::downgrade(&request));
        request
    }
    pub fn remove(&self, track: &Track, kind: Kind) {
        let request = self.reserve(track, kind, "");
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(entry) = &request.entry {
                let _ = entry.remove(kind, || request.is_current());
            }
        });
    }
    pub fn resource(
        &self,
        track: &Track,
        connection: &Connection,
        kind: Kind,
        link: &str,
        expected: Option<&str>,
    ) -> Result<Resource> {
        let url = http::media_url(connection, link, track.id, kind.name())?;
        let hash = url
            .query_pairs()
            .filter_map(|(key, value)| (key == "hash").then_some(value.into_owned()))
            .collect::<Vec<_>>();
        let [hash] = hash.as_slice() else {
            return Err("无效的媒体版本".into());
        };
        if track.id <= 0
            || !network_cache::valid_hash(hash)
            || (kind != Kind::Cover && expected.is_none())
            || expected.is_some_and(|value| value != hash)
        {
            return Err("无效的媒体版本".into());
        }
        Ok(Resource {
            url,
            request: self.reserve(track, kind, hash),
        })
    }
}

pub(super) struct Resource {
    url: reqwest::Url,
    pub request: Arc<Request>,
}
impl Request {
    fn is_current(&self) -> bool {
        self.current.load(Ordering::Acquire)
    }
    pub fn publish(&self, bytes: &[u8], active: impl Fn() -> bool) -> Result<()> {
        if let Some(entry) = &self.entry {
            entry.publish(self.kind, &self.hash, bytes, || {
                self.is_current() && active()
            })?;
        }
        Ok(())
    }
}

impl Resource {
    pub async fn load(&self, client: &reqwest::Client) -> Result<Bytes> {
        let result = self
            .request
            .result
            .get_or_init(|| self.load_once(client))
            .await;
        if !self.request.is_current() {
            return Err("媒体版本已变更".into());
        }
        result.clone()
    }
    async fn load_once(&self, client: &reqwest::Client) -> Result<Bytes> {
        let request = &self.request;
        let kind = request.kind;
        // Audio hits are copied directly to a per-session staging file.
        if kind != Kind::Audio {
            let request = request.clone();
            if let Ok(Some(bytes)) = tauri::async_runtime::spawn_blocking(move || {
                request.entry.as_ref()?.read(kind, &request.hash)
            })
            .await
            {
                return Ok(Arc::new(bytes));
            }
        }
        if !request.is_current() {
            return Err("媒体版本已变更".into());
        }
        let fetch = http::fetch(client, self.url.clone(), kind.limit());
        let bytes = if matches!(kind, Kind::Lyrics | Kind::PsLyrics) {
            tokio::time::timeout(std::time::Duration::from_secs(5), fetch)
                .await
                .map_err(|_| "歌词下载超时")??
        } else {
            fetch.await?
        };
        if bytes.is_empty() {
            return Err("媒体文件为空".into());
        }
        let request = request.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if !request.is_current() {
                return Err("媒体版本已变更".into());
            }
            let bytes = if kind == Kind::Cover {
                bytes
            } else {
                http::verified(bytes, Some(&request.hash))?
            };
            // MP3 publication waits for the playback engine's ready notification.
            if kind != Kind::Audio {
                let _ = request.publish(&bytes, || true);
            }
            Ok(Arc::new(bytes))
        })
        .await
        .map_err(|_| "无法校验媒体文件")?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };
    fn track(tmp: &tempfile::TempDir, conn: &Connection) -> Track {
        Track::new(
            Some(tmp.path().join("network-cache")),
            conn,
            1,
            7,
            Some("音乐"),
            Some("歌曲.MP3"),
        )
    }
    fn serve(bytes: &'static [u8]) -> (Connection, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let conn = Connection {
            server_url: format!("http://{}", listener.local_addr().unwrap()),
            token: "secret".into(),
        };
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&socket);
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert!(first.contains("authToken=secret"));
            for line in reader.lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            )
            .unwrap();
            socket.write_all(bytes).unwrap();
        });
        (conn, server)
    }
    #[tokio::test]
    async fn list_and_player_share_one_download_and_reuse_it_after_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let png = include_bytes!("../../icons/32x32.png");
        let (conn, server) = serve(png);
        let track = track(&tmp, &conn);
        let hash = digest(b"audio");
        let url = format!("{}/api/audio/7?kind=cover&hash={hash}", conn.server_url);
        let cache = Resources::default();
        let client = http::client().unwrap();
        {
            let list = cache
                .resource(&track, &conn, Kind::Cover, &url, None)
                .unwrap();
            let player = cache
                .resource(&track, &conn, Kind::Cover, &url, Some(&hash))
                .unwrap();
            let (a, b) = tokio::join!(list.load(&client), player.load(&client));
            assert!(Arc::ptr_eq(&a.unwrap(), &b.unwrap()));
        }
        server.join().unwrap();
        let dir = tmp.path().join("network-cache/音乐");
        assert_eq!(fs::read(dir.join("歌曲.MP3.cover")).unwrap(), png);
        let marker = fs::read_to_string(dir.join("歌曲.MP3.json")).unwrap();
        assert!(!marker.contains("secret"));
        assert!(!dir.join("歌曲.MP3").exists());
        let restarted = Resources::default();
        let next = restarted
            .resource(&track, &conn, Kind::Cover, &url, None)
            .unwrap();
        assert_eq!(next.load(&client).await.unwrap().as_slice(), png);
        let changed = url.replace(&hash, &digest(b"changed"));
        assert!(cache
            .resource(&track, &conn, Kind::Cover, &changed, None)
            .unwrap()
            .load(&client)
            .await
            .is_err());
    }
    #[tokio::test]
    async fn legacy_cover_is_refetched_without_decoding_or_discarding_other_resources() {
        let tmp = tempfile::tempdir().unwrap();
        let bytes = b"opaque cover bytes";
        let (conn, server) = serve(bytes);
        let track = track(&tmp, &conn);
        let hash = digest(b"audio");
        let url = format!("{}/api/audio/7?kind=cover&hash={hash}", conn.server_url);
        let cache = Resources::default();
        let cover = cache
            .resource(&track, &conn, Kind::Cover, &url, None)
            .unwrap();
        let entry = cover.request.entry.as_ref().unwrap();
        entry
            .publish(Kind::Audio, &hash, b"audio", || true)
            .unwrap();
        let lyrics_hash = digest(b"lyrics");
        entry
            .publish(Kind::Lyrics, &lyrics_hash, b"lyrics", || true)
            .unwrap();

        let dir = tmp.path().join("network-cache/音乐");
        let marker = dir.join("歌曲.MP3.json");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        let png = include_bytes!("../../icons/32x32.png");
        fs::write(dir.join("歌曲.MP3.cover"), png).unwrap();
        manifest["cover"] = serde_json::json!({
            "hash": hash, "size": png.len(), "mime": "image/png"
        });
        fs::write(&marker, manifest.to_string()).unwrap();

        assert!(entry.read(Kind::Cover, &hash).is_none());
        assert_eq!(
            cover
                .load(&http::client().unwrap())
                .await
                .unwrap()
                .as_slice(),
            bytes
        );
        server.join().unwrap();
        let updated: serde_json::Value =
            serde_json::from_slice(&fs::read(marker).unwrap()).unwrap();
        assert_eq!(updated["cover"]["contentHash"], digest(bytes));
        assert_eq!(updated["audio"], manifest["audio"]);
        assert_eq!(updated["lyrics"], manifest["lyrics"]);
        assert_eq!(entry.read(Kind::Cover, &hash).unwrap(), bytes);
        assert_eq!(entry.read(Kind::Lyrics, &lyrics_hash).unwrap(), b"lyrics");
    }
    #[tokio::test]
    async fn unregistered_annotation_is_downloaded_then_reused() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("network-cache/音乐");
        fs::create_dir_all(&dir).unwrap();
        let bytes = b"[00:01]annotation";
        fs::write(dir.join("歌曲.ps.lrc"), bytes).unwrap();
        let (conn, server) = serve(bytes);
        let track = track(&tmp, &conn);
        let hash = digest(bytes);
        let url = format!("{}/api/audio/7?kind=psLyrics&hash={hash}", conn.server_url);
        let client = http::client().unwrap();
        let load = || {
            Resources::default()
                .resource(&track, &conn, Kind::PsLyrics, &url, Some(&hash))
                .unwrap()
        };
        assert_eq!(load().load(&client).await.unwrap().as_slice(), bytes);
        let marker: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("歌曲.MP3.json")).unwrap()).unwrap();
        assert_eq!(marker["psLyrics"]["hash"], hash);
        server.join().unwrap();
        assert_eq!(load().load(&client).await.unwrap().as_slice(), bytes);
    }
    #[tokio::test]
    async fn lyrics_preserve_raw_bytes_and_bad_hash_never_replaces_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let raw = b"\xef\xbb\xbf[00:01]hi\r\n";
        let (conn, server) = serve(raw);
        let track = track(&tmp, &conn);
        let client = http::client().unwrap();
        let cache = Resources::default();
        let hash = digest(raw);
        let url = format!("{}/api/audio/7?kind=lyrics&hash={hash}", conn.server_url);
        assert!(cache
            .resource(&track, &conn, Kind::Lyrics, &url, Some(&digest(b"bad")))
            .is_err());
        let lyric = cache
            .resource(&track, &conn, Kind::Lyrics, &url, Some(&hash))
            .unwrap();
        assert_eq!(lyric.load(&client).await.unwrap().as_slice(), raw);
        server.join().unwrap();
        assert_eq!(
            fs::read(tmp.path().join("network-cache/音乐/歌曲.lrc")).unwrap(),
            raw
        );
        let (other, server) = serve(b"wrong");
        let link = url.replace(&conn.server_url, &other.server_url);
        let other_track = Track::new(
            Some(tmp.path().join("network-cache")),
            &other,
            1,
            7,
            Some("音乐"),
            Some("歌曲.MP3"),
        );
        assert!(cache
            .resource(&other_track, &other, Kind::Lyrics, &link, Some(&hash))
            .unwrap()
            .load(&client)
            .await
            .is_err());
        server.join().unwrap();
        assert_eq!(
            lyric
                .request
                .entry
                .as_ref()
                .unwrap()
                .read(Kind::Lyrics, &hash)
                .unwrap(),
            raw
        )
    }
    #[test]
    fn superseded_versions_cancel_only_their_own_writes() {
        let tmp = tempfile::tempdir().unwrap();
        let t = track(&tmp, &Connection::default());
        let cache = Resources::default();
        let old = cache.reserve(&t, Kind::Lyrics, &digest(b"old"));
        let ann = cache.reserve(&t, Kind::PsLyrics, &digest(b"ann"));
        let new = cache.reserve(&t, Kind::Lyrics, &digest(b"new"));
        let e = new.entry.as_ref().unwrap();
        assert!(Arc::ptr_eq(&e.lock, &ann.entry.as_ref().unwrap().lock));
        let other = Track::new(
            Some(tmp.path().join("network-cache")),
            &Connection::default(),
            1,
            8,
            Some("音乐"),
            Some("other.mp3"),
        );
        let other = cache.reserve(&other, Kind::Lyrics, &digest(b"new"));
        assert!(!Arc::ptr_eq(&e.lock, &other.entry.as_ref().unwrap().lock));
        new.publish(b"new", || true).unwrap();
        old.publish(b"old", || true).unwrap();
        assert_eq!(e.read(Kind::Lyrics, &new.hash).unwrap(), b"new");
        assert!(ann.is_current());
        cache.disconnect();
        ann.publish(b"ann", || true).unwrap();
        assert!(e.read(Kind::PsLyrics, &ann.hash).is_none());
    }
    #[cfg(any(mobile, target_os = "windows", target_os = "macos"))]
    #[tokio::test]
    async fn failed_lyrics_do_not_block_audio_publication_or_next_disk_hit() {
        use super::super::media;
        let tmp = tempfile::tempdir().unwrap();
        let (conn, server) = serve(b"music");
        let t = track(&tmp, &conn);
        let hash = digest(b"music");
        let url = format!("{}/api/audio/7?kind=audio&hash={hash}", conn.server_url);
        let cache = Resources::default();
        let client = http::client().unwrap();
        let prepare = || {
            media::prepare_network(
                client.clone(),
                tmp.path().to_owned(),
                cache
                    .resource(&t, &conn, Kind::Audio, &url, Some(&hash))
                    .unwrap(),
            )
        };
        let first = prepare().await.unwrap();
        server.join().unwrap();
        let bad = url.replace("kind=audio", "kind=lyrics");
        assert!(cache
            .resource(&t, &conn, Kind::Lyrics, &bad, Some(&hash))
            .unwrap()
            .load(&client)
            .await
            .is_err());
        let (request, bytes) = first.cache.unwrap();
        request.publish(&bytes, || true).unwrap();
        drop(request);
        let next = prepare().await.unwrap();
        assert!(next.cache.is_none());
        assert_eq!(fs::read(next.file.path()).unwrap(), b"music");
    }
}
