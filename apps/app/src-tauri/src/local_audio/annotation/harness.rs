use super::{process::run, AnnotationLanguage, Result};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

const PATCH: &str = "annotation.yml";
// Headless JSON publishes text only after a message is committed. Let Harness
// monitor network activity, and bound the entire process separately.
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const JOB_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const INCOMPATIBLE: &str = "DeepSeek Harness 版本不兼容，请更新后重试";
const FAILURE: &str = "DeepSeek Harness 标注失败，请检查账号、模型和网络";

#[derive(serde::Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
enum State {
    Missing,
    Broken,
    Incompatible,
    Installed,
}

#[derive(serde::Serialize)]
pub(crate) struct Status {
    state: State,
    version: Option<String>,
    #[serde(skip)]
    exe: PathBuf,
}

fn workspace() -> Result<tempfile::TempDir> {
    tempfile::Builder::new()
        .prefix("ying-dsh-")
        .tempdir()
        .map_err(|_| "无法创建 DeepSeek Harness 临时目录".into())
}

fn command(exe: &Path, cwd: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.current_dir(cwd)
        .env("DSH_HOME", cwd.join("home"))
        .env("DSH_AGENTS_HOME", cwd.join("agents"))
        .env_remove("DSH_PERMISSION_MODE")
        .env_remove("DEEPSEEK_API_KEY")
        .env_remove("DEEPSEEK_BASE_URL")
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

#[cfg(windows)]
fn shortcut_cli(cwd: &Path) -> Option<PathBuf> {
    // The desktop installer also supports custom install directories outside PATH.
    let shell = PathBuf::from(env::var_os("SystemRoot")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = command(&shell, cwd);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        r#"
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        $shell = New-Object -ComObject WScript.Shell
        foreach ($folder in 'Programs','CommonPrograms') {
            $link = Join-Path ([Environment]::GetFolderPath($folder)) 'DeepSeek Harness.lnk'
            if (Test-Path -LiteralPath $link) { $shell.CreateShortcut($link).TargetPath }
        }"#,
    ]);
    let output = run(cmd, None, Duration::from_secs(8)).ok()?;
    std::str::from_utf8(&output.stdout)
        .ok()?
        .trim_start_matches('\u{feff}')
        .lines()
        .map(Path::new)
        .filter(|path| path.is_absolute() && path.ends_with("DeepSeek Harness.exe"))
        .filter_map(Path::parent)
        .map(|dir| dir.join("resources/runtime/cli/bin/dsh.cmd"))
        .find(|path| path.is_file())
}

fn candidates(_cwd: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    let mut paths = Vec::new();
    for dir in
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute())
    {
        paths.push(dir.join(format!("dsh{}", env::consts::EXE_SUFFIX)));
        #[cfg(windows)]
        paths.push(dir.join("dsh.cmd"));
    }
    #[cfg(windows)]
    for key in ["LOCALAPPDATA", "ProgramFiles"] {
        if let Some(root) = env::var_os(key)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            for dir in [root.join("Programs"), root] {
                paths.push(dir.join("DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd"));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let app = "Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";
        paths.push(Path::new("/").join(app));
        if let Some(home) = env::home_dir() {
            paths.push(home.join(app));
        }
        paths.extend([
            PathBuf::from("/opt/homebrew/bin/dsh"),
            PathBuf::from("/usr/local/bin/dsh"),
        ]);
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = env::home_dir() {
            paths.push(home.join(".local/bin/dsh"));
        }
        paths.push(PathBuf::from(
            "/opt/DeepSeek Harness/resources/runtime/cli/bin/dsh",
        ));
    }
    let paths = paths.into_iter();
    #[cfg(windows)]
    let paths = paths.chain(std::iter::once_with(move || shortcut_cli(_cwd)).flatten());
    paths
}

fn find_cli(cwd: &Path) -> Status {
    let mut status = Status {
        state: State::Missing,
        version: None,
        exe: PathBuf::new(),
    };
    let mut seen = std::collections::HashSet::new();
    for exe in candidates(cwd).filter(|p| p.is_file() && seen.insert(p.clone())) {
        if status.state == State::Missing {
            status.state = State::Broken;
        }
        let query = |args: &[&str]| {
            let mut cmd = command(&exe, cwd);
            cmd.args(args);
            let out = run(cmd, None, Duration::from_secs(10)).ok()?;
            if !out.status.success() {
                return None;
            }
            String::from_utf8(out.stdout).ok()
        };
        let Some(version) =
            query(&["--version"]).and_then(|s| semver::Version::parse(s.trim()).ok())
        else {
            continue;
        };
        status.version = Some(version.to_string());
        status.state = State::Incompatible;
        // Probe the actual profile, without loading the user's credentials or submitting a task.
        let Ok(probe) = overlay(&cwd.join("empty/.credentials.yaml"), "deepseek-flash") else {
            continue;
        };
        if fs::write(cwd.join(PATCH), probe.to_string()).is_err() {
            continue;
        }
        if query(&["--profile", "headless", "--patch", PATCH, "--help"]).is_some_and(|help| {
            ["--json", "--permission-mode", "--approval-policy"]
                .iter()
                .all(|arg| help.contains(arg))
        }) {
            status.exe = exe;
            status.state = State::Installed;
            break;
        }
    }
    status
}

pub(super) fn status() -> Result<Status> {
    let dir = workspace()?;
    Ok(find_cli(dir.path()))
}

fn credentials_path() -> Result<PathBuf> {
    let home = env::var_os("DSH_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().to_string_lossy().trim().is_empty())
        .or_else(|| env::home_dir().map(|p| p.join(".dsh")))
        .filter(|p| p.is_absolute())
        .ok_or("无法确定 DeepSeek Harness 用户目录")?;
    Ok(home.join(".credentials.yaml"))
}

// JSON is a YAML subset. Only dsh opens the existing credential store. Its profile,
// dotenv files, session logs and caches live under a fresh temporary directory.
fn overlay(credentials: &Path, model: &str) -> Result<Value> {
    let model = match model {
        "deepseek-v4-pro" => "deepseek-v4-pro",
        _ => "deepseek-flash",
    };
    let path = credentials
        .to_str()
        .ok_or("DeepSeek Harness 用户目录不是有效的 UTF-8 路径")?;
    Ok(json!([
        {"id":"credentials","disabled":false,"config":{"path":path}},
        {"id":"authorization","disabled":false},
        {"id":"deepseek-account","disabled":false},
        {"id":"agent-default-model","config":{"provider":"deepseek-account","model":model,"reasoningEffort":"low"}},
        {"id":"llm-deepseek-account","config":{"streamIdleTimeoutMs":STREAM_IDLE_TIMEOUT.as_millis()}},
        {"id":"llm-deepseek","disabled":true},
        {"id":"tool-registry-native","disabled":false,"config":{"allow":[]}},
        {"id":"tool-registry-ptc","disabled":true},
        {"id":"tool-web","disabled":true},
        {"id":"web-search-deepseek","disabled":true},
        {"id":"web-deepseek-api","disabled":true},
        {"id":"agent-instructions","disabled":true},
        {"id":"skill-filesystem","disabled":true},
        {"id":"upstream-skills","disabled":true},
        {"id":"session-title-llm","disabled":true},
        {"id":"session-telemetry-otel","disabled":true},
        {"id":"llm-retry","disabled":true}
    ]))
}

fn failure(code: Option<&str>) -> String {
    match code {
        Some("ACCOUNT_SIGN_IN_REQUIRED" | "INVALID_CREDENTIAL" | "AUTH") => {
            "请在 DeepSeek Harness 桌面版中登录 DeepSeek 账号后重试"
        }
        Some("ACCOUNT_QUOTA" | "QUOTA") => "DeepSeek 账号可用额度不足",
        Some("RATE_LIMIT") => "DeepSeek 请求过于频繁，请稍后重试",
        Some("TIMEOUT" | "MODEL_LISTING_TIMEOUT") => "DeepSeek 网络请求超时，请检查网络后重试",
        Some("MODEL_UNSUPPORTED" | "MODEL_NOT_FOUND" | "INVALID_MODEL") => {
            "DeepSeek 模型不可用，请在 App 设置中更换模型"
        }
        Some("CLIENT_UPGRADE_REQUIRED") => INCOMPATIBLE,
        _ => FAILURE,
    }
    .into()
}

fn final_message(success: bool, stdout: &[u8]) -> Result<String> {
    // Never show raw events or stderr. They may include reasoning, lyrics or account data.
    let mut result = None;
    for line in stdout.split(|b| *b == b'\n').filter(|s| !s.is_empty()) {
        let event: Value = serde_json::from_slice(line).map_err(|_| INCOMPATIBLE)?;
        if result.is_some() {
            return Err(INCOMPATIBLE.into());
        }
        match event["type"].as_str() {
            Some("error") => return Err(failure(event["code"].as_str())),
            Some("tool_call" | "tool_result") => return Err(INCOMPATIBLE.into()),
            Some("final") => {
                let reason = &event["reason"];
                if !success || reason["kind"] != "completed" {
                    return Err(failure(reason["error"]["code"].as_str()));
                }
                result = event["text"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_owned);
                if result.is_none() {
                    return Err("DeepSeek Harness 未返回完整歌词".into());
                }
            }
            _ => {}
        }
    }
    result.ok_or_else(|| {
        if success {
            "DeepSeek Harness 输出中断，未保存标注"
        } else {
            FAILURE
        }
        .into()
    })
}

fn generate(
    exe: &Path,
    cwd: &Path,
    credentials: &Path,
    source: &str,
    model: &str,
    language: AnnotationLanguage,
) -> Result<String> {
    let patch = overlay(credentials, model)?;
    fs::write(cwd.join(PATCH), patch.to_string())
        .map_err(|_| "无法写入 DeepSeek Harness 临时配置")?;
    let mut cmd = command(exe, cwd);
    // The Windows launcher is a .cmd file. Keep every argument constant.
    cmd.args([
        "--profile",
        "headless",
        "--patch",
        PATCH,
        "--permission-mode",
        "read-only",
        "--approval-policy",
        "never",
        "--json",
        "-",
    ]);
    let input = format!(
        "{}\n\n以下为待标注的完整 LRC：\n{source}",
        language.prompt()
    );
    run_annotation(cmd, &input, JOB_TIMEOUT)
}

fn run_annotation(cmd: Command, input: &str, timeout: Duration) -> Result<String> {
    let out = run(cmd, Some(input), timeout).map_err(|err| {
        if err.kind() == ErrorKind::TimedOut {
            "DeepSeek Harness 标注超过 15 分钟，已停止，未保存标注"
        } else {
            "无法运行 DeepSeek Harness"
        }
    })?;
    final_message(out.status.success(), &out.stdout)
}

pub(super) fn annotate(
    source: &str,
    model: Option<&str>,
    language: AnnotationLanguage,
) -> Result<String> {
    let dir = workspace()?;
    let cli = find_cli(dir.path());
    match cli.state {
        State::Missing => Err("未找到 DeepSeek Harness，请在 App 设置中查看安装指南".into()),
        State::Broken => Err("无法运行 DeepSeek Harness，请检查安装".into()),
        State::Incompatible => Err(INCOMPATIBLE.into()),
        State::Installed => generate(
            &cli.exe,
            dir.path(),
            &credentials_path()?,
            source,
            model.unwrap_or("deepseek-flash"),
            language,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_harness_can_finish_after_the_initial_timeout() {
        let dir = workspace().unwrap();
        let mut cmd = command(
            Path::new(if cfg!(windows) {
                "powershell.exe"
            } else {
                "sh"
            }),
            dir.path(),
        );
        #[cfg(windows)]
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            r#"
            $null = [Console]::In.ReadToEnd()
            [Console]::WriteLine('{"type":"status","phase":"step_start"}')
            Start-Sleep -Milliseconds 1500
            [Console]::WriteLine('{"type":"final","reason":{"kind":"completed"},"text":"ok"}')
        "#,
        ]);
        #[cfg(unix)]
        cmd.args([
            "-c",
            r#"
            cat >/dev/null
            echo '{"type":"status","phase":"step_start"}'
            sleep 1.5
            echo '{"type":"final","reason":{"kind":"completed"},"text":"ok"}'
        "#,
        ]);
        // Scale five minutes down to one second, keeping the production time limits proportional.
        let result = run_annotation(cmd, "test", JOB_TIMEOUT / 300);
        assert_eq!(result, Ok("ok".to_string()));
    }

    #[test]
    fn isolated_account_only_profile() {
        let dir = workspace().unwrap();
        let path = dir.path().join("fake home/.credentials.yaml");
        let patch = overlay(&path, "deepseek-v4-pro").unwrap();
        let row = |name: &str| {
            patch
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["id"] == name)
                .unwrap()
        };
        assert_eq!(row("credentials")["config"]["path"], path.to_str().unwrap());
        assert_eq!(
            row("agent-default-model")["config"],
            json!({"provider":"deepseek-account","model":"deepseek-v4-pro","reasoningEffort":"low"})
        );
        assert_eq!(
            row("llm-deepseek-account")["config"]["streamIdleTimeoutMs"],
            300_000
        );
        assert_eq!(row("tool-registry-native")["config"]["allow"], json!([]));
        for id in [
            "llm-deepseek",
            "session-title-llm",
            "web-search-deepseek",
            "tool-registry-ptc",
            "llm-retry",
        ] {
            assert_eq!(row(id)["disabled"], true);
        }
        assert!(!path.exists());
        let fallback = overlay(&path, "unlisted").unwrap();
        let selected = fallback
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["id"] == "agent-default-model")
            .unwrap();
        assert_eq!(selected["config"]["model"], "deepseek-flash");
        let cmd = command(Path::new("dsh"), dir.path());
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "DSH_HOME" && v == Some(dir.path().join("home").as_os_str())));
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "DEEPSEEK_API_KEY" && v.is_none()));
    }

    #[test]
    fn only_successful_final_text_can_be_saved() {
        let events = concat!(
            "{\"type\":\"thinking\",\"text\":\"private\"}\n",
            "{\"type\":\"text\",\"text\":\"draft\"}\n",
            "{\"type\":\"final\",\"reason\":{\"kind\":\"completed\"},\"text\":\"[00:01]は(ha)\\n\"}\n"
        );
        assert_eq!(
            final_message(true, events.as_bytes()).unwrap(),
            "[00:01]は(ha)\n"
        );
        assert!(final_message(false, events.as_bytes()).is_err());
        for bad in [
            r#"{"type":"final","reason":{"kind":"completed"},"text":" "}"#,
            r#"{"type":"final","reason":{"kind":"aborted"},"text":"partial"}"#,
            r#"{"type":"text","text":"partial"}"#,
            r#"{"type":"error","message":"private"}"#,
            "not json",
        ] {
            assert!(!final_message(true, bad.as_bytes())
                .unwrap_err()
                .contains("private"));
        }
        assert!(final_message(
            true,
            format!("{{\"type\":\"tool_call\"}}\n{events}").as_bytes()
        )
        .is_err());
        for (code, hint) in [
            ("ACCOUNT_SIGN_IN_REQUIRED", "登录"),
            ("ACCOUNT_QUOTA", "额度"),
            ("TIMEOUT", "网络请求超时"),
            ("MODEL_UNSUPPORTED", "模型不可用"),
        ] {
            let event = json!({"type":"final","reason":{"kind":"error","error":{"code":code,"message":"private"}}});
            let error = final_message(false, event.to_string().as_bytes()).unwrap_err();
            assert!(error.contains(hint) && !error.contains("private"));
        }
    }

    #[test]
    fn launcher_receives_utf8_on_stdin_and_returns_only_final_lyrics() {
        let dir = workspace().unwrap();
        let cwd = dir.path();
        let exe = cwd.join(if cfg!(windows) { "dsh.cmd" } else { "dsh" });
        #[cfg(windows)]
        fs::write(&exe, concat!(
            "@echo off\r\n",
            "echo %* > args.txt\r\n",
            "powershell.exe -NoProfile -NonInteractive -Command \"[Console]::OpenStandardInput().CopyTo([IO.File]::Create('input.txt'))\"\r\n",
            "type reply.jsonl\r\n"
        )).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::write(
                &exe,
                "#!/bin/sh\necho \"$@\" > args.txt\ncat > input.txt\ncat reply.jsonl\n",
            )
            .unwrap();
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
        }
        for (language, expected_prompt, source, answer) in [
            (
                AnnotationLanguage::Japanese,
                super::super::JAPANESE_PROMPT,
                "[00:01]は",
                "[00:01]は(ha)",
            ),
            (
                AnnotationLanguage::Korean,
                super::super::KOREAN_PROMPT,
                "[00:01]한",
                "[00:01]한(han)",
            ),
        ] {
            let reply = json!({"type":"final","reason":{"kind":"completed"},"text":answer});
            fs::write(
                cwd.join("reply.jsonl"),
                format!("{{\"type\":\"text\",\"text\":\"draft\"}}\n{reply}\n"),
            )
            .unwrap();
            assert_eq!(
                generate(
                    &exe,
                    cwd,
                    &cwd.join("empty/.credentials.yaml"),
                    source,
                    "deepseek-v4-pro",
                    language
                )
                .unwrap(),
                answer
            );
            let input = fs::read_to_string(cwd.join("input.txt")).unwrap();
            assert!(input.starts_with(expected_prompt) && input.ends_with(source));
            let args = fs::read_to_string(cwd.join("args.txt")).unwrap();
            assert_eq!(
                args.replace('"', "").trim(),
                "--profile headless --patch annotation.yml --permission-mode read-only --approval-policy never --json -"
            );
        }
    }

    #[test]
    #[ignore = "requires an installed dsh with a blank temporary home, no real account or inference"]
    fn local_harness_without_credentials() {
        let dir = workspace().unwrap();
        let cwd = dir.path().to_owned();
        let cli = find_cli(&cwd);
        assert_eq!(cli.state, State::Installed);
        println!("dsh {:?}", cli.version);
        let result = generate(
            &cli.exe,
            &cwd,
            &cwd.join("empty/.credentials.yaml"),
            "[00:01]test",
            "deepseek-flash",
            AnnotationLanguage::Japanese,
        );
        let err = result.unwrap_err();
        assert!(err.contains("登录"), "{err}");
        drop(dir);
        assert!(!cwd.exists());
    }
}
