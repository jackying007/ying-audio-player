use super::{database_path, indexed_file, open_database, Result};
mod codex;
mod harness;
mod process;
use serde::Serialize;
use std::{
    fs::{self, File},
    hash::{DefaultHasher, Hasher},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

#[tauri::command]
pub(super) async fn harness_status() -> Result<harness::Status> {
    tauri::async_runtime::spawn_blocking(harness::status)
        .await
        .map_err(|_| "无法检测 DeepSeek Harness".to_owned())?
}

#[tauri::command]
pub(super) async fn codex_status() -> Result<codex::Status> {
    tauri::async_runtime::spawn_blocking(codex::status)
        .await
        .map_err(|_| "无法检测 Codex CLI".to_owned())
}

#[tauri::command]
pub(super) async fn codex_login() -> Result<()> {
    tauri::async_runtime::spawn_blocking(codex::login)
        .await
        .map_err(|_| "无法启动 Codex 登录".to_owned())?
}

#[derive(Serialize)]
pub(super) struct AnnotationTarget {
    filename: String,
    version: Option<String>,
}

fn file_error(e: std::io::Error) -> String {
    format!("无法读写标注文件：{e}")
}

fn paths(database: &Path, id: i64) -> Result<(PathBuf, PathBuf)> {
    let db = open_database(database)?;
    let audio = PathBuf::from(indexed_file(&db, id, false)?);
    let source = audio.with_extension("lrc");
    if !audio.is_file() || !source.is_file() || source != Path::new(&indexed_file(&db, id, true)?) {
        return Err("歌曲或歌词不存在，请刷新列表".into());
    }
    let target = audio.with_extension("ps.lrc");
    if target.try_exists().map_err(file_error)?
        && source.canonicalize().map_err(file_error)?
            == target.canonicalize().map_err(file_error)?
    {
        return Err("原歌词与标注文件指向同一文件，无法覆盖".into());
    }
    // The scanner accepts mixed-case MP3 extensions, even on case-sensitive disks.
    for ext in ["mp3", "Mp3", "mP3", "MP3"] {
        if target
            .with_extension(ext)
            .try_exists()
            .map_err(file_error)?
        {
            return Err("标注文件与另一首歌曲的歌词同名，已停止生成".into());
        }
    }
    Ok((source, target))
}

// Detect edits during the request, including same-size edits on coarse-grained filesystems.
fn version(path: &Path) -> Result<Option<String>> {
    let metadata = match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => return Err("标注目标不是普通文件，无法覆盖".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(file_error(e)),
    };
    let mut file = File::open(path).map_err(file_error)?;
    let mut hash = DefaultHasher::new();
    let mut buffer = [0; 8192];
    loop {
        let n = file.read(&mut buffer).map_err(file_error)?;
        if n == 0 {
            break;
        }
        hash.write(&buffer[..n]);
    }
    Ok(Some(format!(
        "{:?}-{:x}",
        metadata.modified().map_err(file_error)?,
        hash.finish()
    )))
}

#[tauri::command]
pub(super) async fn annotation_target(
    app: tauri::AppHandle,
    audio_id: i64,
) -> Result<AnnotationTarget> {
    let database = database_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (_, target) = paths(&database, audio_id)?;
        Ok(AnnotationTarget {
            filename: target
                .file_name()
                .ok_or("无效的歌词路径")?
                .to_string_lossy()
                .into_owned(),
            version: version(&target)?,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub(super) struct GeneratedAnnotation {
    source: String,
    content: String,
}

#[derive(serde::Deserialize)]
pub(super) enum AnnotationLanguage {
    #[serde(rename = "ja")]
    Japanese,
    #[serde(rename = "ko")]
    Korean,
}

const JAPANESE_PROMPT: &str = include_str!("annotation/prompt.txt");
const KOREAN_PROMPT: &str = include_str!("annotation/korean-prompt.txt");

impl AnnotationLanguage {
    fn prompt(self) -> &'static str {
        match self {
            Self::Japanese => JAPANESE_PROMPT,
            Self::Korean => KOREAN_PROMPT,
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum AnnotationProvider {
    Codex,
    Deepseek,
}

#[tauri::command]
pub(super) async fn generate_annotation(
    app: tauri::AppHandle,
    audio_id: i64,
    version: Option<String>,
    provider: AnnotationProvider,
    model: Option<String>,
    language: AnnotationLanguage,
) -> Result<GeneratedAnnotation> {
    let database = database_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, target) = paths(&database, audio_id)?;
        if self::version(&target)? != version {
            return Err("标注文件已变化，请重新生成".into());
        }
        let source = fs::read_to_string(source).map_err(|e| {
            if e.kind() == ErrorKind::InvalidData {
                "无法读取歌词，请先将 LRC 转为 UTF-8".to_owned()
            } else {
                file_error(e)
            }
        })?;
        if source.trim_start_matches('\u{feff}').trim().is_empty() {
            return Err("歌词文件为空".into());
        }
        let content = match provider {
            AnnotationProvider::Codex => codex::annotate(&source, model.as_deref(), language),
            AnnotationProvider::Deepseek => harness::annotate(&source, model.as_deref(), language),
        }?;
        Ok(GeneratedAnnotation { source, content })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn save(
    database: &Path,
    id: i64,
    original: &str,
    content: &str,
    expected: Option<&str>,
) -> Result<()> {
    let (source, target) = paths(database, id)?;
    if content.trim().is_empty() {
        return Err("标注结果为空".into());
    }
    let temp = target.with_file_name(format!(".ying-{:016x}.tmp", fastrand::u64(..)));
    let mut file = File::create_new(&temp).map_err(file_error)?;
    let result = (|| {
        file.write_all(content.as_bytes()).map_err(file_error)?;
        file.sync_all().map_err(file_error)?;
        drop(file);
        if fs::read(&source).map_err(file_error)? != original.as_bytes()
            || version(&target)?.as_deref() != expected
        {
            return Err("原歌词或标注文件已变化，请重新生成".into());
        }
        if expected.is_none() {
            // Reserve the name exclusively, including on drives without hard links.
            File::create_new(&target).map_err(file_error)?;
        }
        fs::rename(&temp, &target).map_err(|error| {
            if expected.is_none()
                && target
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && m.len() == 0)
            {
                let _ = fs::remove_file(&target);
            }
            file_error(error)
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result?;
    let db = open_database(database)?;
    let updated = db
        .execute(
            "UPDATE audios SET ps_lrc_path = ? WHERE id = ? AND lrc_path = ?",
            rusqlite::params![
                super::display_path(&target),
                id,
                super::display_path(&source)
            ],
        )
        .map_err(super::db_error)?;
    if updated == 0 {
        return Err("标注已保存，请刷新文件夹更新索引".into());
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn save_annotation(
    app: tauri::AppHandle,
    audio_id: i64,
    source: String,
    content: String,
    version: Option<String>,
) -> Result<()> {
    let database = database_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        save(&database, audio_id, &source, &content, version.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_audio::{index_folder, query_audios, LocalAudioState};

    #[test]
    fn saves_only_the_indexed_sidecar_and_detects_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let database = root.join("library.db");
        let source = root.join("歌.一.lrc");
        let target = root.join("歌.一.ps.lrc");
        fs::write(root.join("歌.一.MP3"), []).unwrap();
        fs::write(&source, "私").unwrap();
        let mut db = open_database(&database).unwrap();
        let folder = index_folder(&mut db, &LocalAudioState::default(), root)
            .unwrap()
            .folder;
        let id = query_audios(&db, folder.id).unwrap()[0].id;
        let write = |expected| save(&database, id, "私", "私(わ(wa)た(ta)し(si))", expected);
        fs::create_dir(&target).unwrap();
        assert!(write(None).is_err());
        assert!(target.is_dir());
        fs::remove_dir(&target).unwrap();
        write(None).unwrap();
        assert_eq!(
            super::super::indexed_annotation(&db, id).unwrap(),
            super::super::display_path(&target.canonicalize().unwrap())
        );
        assert_eq!(fs::read_to_string(&source).unwrap(), "私");
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            "私(わ(wa)た(ta)し(si))"
        );
        let old = version(&target).unwrap();
        fs::write(&target, "edit").unwrap();
        assert!(write(None).is_err());
        assert!(write(old.as_deref()).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "edit");
        let edited = version(&target).unwrap();
        write(edited.as_deref()).unwrap();
        let latest = version(&target).unwrap();
        fs::write(&source, "新").unwrap();
        assert!(write(latest.as_deref()).is_err());
        fs::write(&source, "私").unwrap();
        let conflict = root.join("歌.一.ps.Mp3");
        fs::write(&conflict, []).unwrap();
        assert!(paths(&database, id).is_err());
        fs::remove_file(conflict).unwrap();
        fs::remove_file(&source).unwrap();
        assert!(paths(&database, id).is_err());
        fs::write(&source, "私").unwrap();
        db.execute("DELETE FROM folders", []).unwrap();
        assert!(write(None).is_err());
        assert!(!root.read_dir().unwrap().any(|f| f
            .unwrap()
            .path()
            .extension()
            .is_some_and(|x| x == "tmp")));
    }
}
