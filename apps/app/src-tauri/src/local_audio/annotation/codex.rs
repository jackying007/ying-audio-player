use super::{AnnotationLanguage, Result};
use std::{
    env, fs,
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

const JAPANESE_PROMPT: &str = include_str!("prompt.txt");
const KOREAN_PROMPT: &str = include_str!("korean-prompt.txt");

fn candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let path = env::var_os("PATH").unwrap_or_default();
    for dir in env::split_paths(&path).filter(|p| p.is_absolute()) {
        paths.push(dir.join(format!("codex{}", env::consts::EXE_SUFFIX)));
        // npm on Windows installs a .cmd wrapper. Prefer the native binary over a shell.
        #[cfg(windows)]
        {
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            let package = dir.join("node_modules/@openai/codex");
            let vendor = format!(
                "vendor/{}-pc-windows-msvc/codex/codex.exe",
                env::consts::ARCH
            );
            let native = format!("@openai/codex-win32-{arch}");
            paths.push(package.join("node_modules").join(&native).join(&vendor));
            paths.push(dir.join("node_modules").join(native).join(&vendor));
            paths.push(package.join(vendor));
        }
    }
    #[cfg(target_os = "macos")]
    paths.extend([
        PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"),
        PathBuf::from("/opt/homebrew/bin/codex"),
        PathBuf::from("/usr/local/bin/codex"),
        PathBuf::from(
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
        ),
    ]);
    paths
}

fn command(exe: &Path, cwd: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.current_dir(cwd)
        .env_remove("CODEX_API_KEY")
        .env_remove("OPENAI_API_KEY")
        .env_remove("OPENAI_BASE_URL")
        .env_remove("CODEX_THREAD_ID")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

#[cfg(windows)]
fn desktop_cli(cwd: &Path) -> Option<PathBuf> {
    // Explorer does not inherit the PATH entry that the Codex desktop app adds to its children.
    let shell = PathBuf::from(env::var_os("SystemRoot")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = command(&shell, cwd);
    cmd.args(["-NoProfile", "-NonInteractive", "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex).InstallLocation"]);
    let output = run(cmd, None, Duration::from_secs(10)).ok()?;
    let root = PathBuf::from(
        std::str::from_utf8(&output.stdout)
            .ok()?
            .trim()
            .trim_start_matches('\u{feff}'),
    );
    (output.status.success() && root.is_absolute()).then(|| root.join("app/resources/codex.exe"))
}

fn read_pipe(mut pipe: impl Read) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    pipe.read_to_end(&mut data)?;
    Ok(data)
}

// Drain both pipes while writing stdin so large lyrics and CLI diagnostics cannot deadlock.
fn run(mut cmd: Command, input: Option<&str>, timeout: Duration) -> io::Result<Output> {
    if input.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd.spawn()?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let out = thread::spawn(move || read_pipe(stdout));
    let err = thread::spawn(move || read_pipe(stderr));
    let writer = stdin.zip(input).map(|(mut pipe, text)| {
        let text = text.to_owned();
        thread::spawn(move || pipe.write_all(text.as_bytes()))
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(50)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(result.err().unwrap_or_else(|| ErrorKind::TimedOut.into()));
            }
        }
    };
    if let Some(writer) = writer {
        let written = writer.join().map_err(|_| io::Error::other("stdin"))?;
        if status.success() {
            written?;
        }
    }
    Ok(Output {
        status,
        stdout: out.join().map_err(|_| io::Error::other("stdout"))??,
        stderr: err.join().map_err(|_| io::Error::other("stderr"))??,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum State {
    Missing,
    Broken,
    Incompatible,
    SignedOut,
    Ready,
}

#[derive(serde::Serialize)]
pub(crate) struct Status {
    state: State,
    version: Option<String>,
    models: Vec<String>,
    #[serde(skip)]
    exe: PathBuf,
}

impl Status {
    fn executable(&self) -> Result<&Path> {
        match self.state {
            State::Missing => Err("未找到 Codex CLI，请在 App 设置中查看安装指南".into()),
            State::Broken => Err("无法检测 Codex CLI，请在 App 设置中检查安装和登录状态".into()),
            State::Incompatible => Err("Codex CLI 版本不兼容，请更新后重试".into()),
            _ => Ok(&self.exe),
        }
    }
}

fn login_state(success: bool, stdout: &[u8], stderr: &[u8]) -> State {
    for data in [stdout, stderr] {
        for line in String::from_utf8_lossy(data).lines().map(str::trim) {
            if success && line == "Logged in using ChatGPT" {
                return State::Ready;
            }
            if line == "Not logged in" || (success && line.starts_with("Logged in using ")) {
                return State::SignedOut;
            }
        }
    }
    State::Broken
}

fn query(exe: &Path, cwd: &Path, args: &[&str]) -> Option<Output> {
    let mut cmd = command(exe, cwd);
    cmd.args(args);
    run(cmd, None, Duration::from_secs(8)).ok()
}

fn find_cli(cwd: &Path) -> Status {
    let mut best = Status {
        state: State::Missing,
        version: None,
        models: vec![],
        exe: PathBuf::new(),
    };
    let paths = candidates().into_iter();
    #[cfg(windows)]
    let paths = paths.chain(std::iter::once_with(|| desktop_cli(cwd)).flatten());
    let mut seen = std::collections::HashSet::new();
    for exe in paths.filter(|p| p.is_file() && seen.insert(p.clone())) {
        best.state = best.state.max(State::Broken);
        let Some(version) = query(&exe, cwd, &["--version"]).and_then(|out| {
            let data = std::str::from_utf8(&out.stdout).ok()?;
            let version = data.trim().strip_prefix("codex-cli ")?;
            (out.status.success() && version.len() <= 80 && version.split_whitespace().count() == 1)
                .then(|| version.to_owned())
        }) else {
            continue;
        };
        let Some(help) = query(&exe, cwd, &["exec", "--help"]) else {
            continue;
        };
        let help = String::from_utf8_lossy(&help.stdout);
        let state = if [
            "--ignore-user-config",
            "--no-read-memories",
            "--no-subagents",
            "--web-search",
        ]
        .iter()
        .any(|flag| !help.contains(flag))
        {
            State::Incompatible
        } else if let Some(out) = query(&exe, cwd, &["login", "status"]) {
            login_state(out.status.success(), &out.stdout, &out.stderr)
        } else {
            State::Broken
        };
        if state >= best.state {
            best.state = state;
            best.exe = exe;
            best.version = Some(version);
        }
        if state == State::Ready {
            break;
        }
    }
    best
}

fn valid_model(id: &str) -> bool {
    id.len() <= 128
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn model_ids(data: &[u8]) -> Vec<String> {
    let Ok(catalog) = serde_json::from_slice::<serde_json::Value>(data) else {
        return vec![];
    };
    let mut ids = vec![];
    for entry in catalog["models"].as_array().into_iter().flatten() {
        if entry["visibility"] == "list" {
            if let Some(id) = entry["slug"].as_str().filter(|id| valid_model(id)) {
                if !ids.iter().any(|existing| existing == id) {
                    ids.push(id.to_owned());
                }
            }
        }
    }
    ids
}

pub(super) fn status() -> Status {
    let cwd = env::temp_dir();
    let mut status = find_cli(&cwd);
    if status.state == State::Ready {
        // Prefer the last account catalog. Do not trigger a network refresh from Settings.
        let home = env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| env::home_dir().map(|dir| dir.join(".codex")));
        if let Some(data) = home.and_then(|dir| fs::read(dir.join("models_cache.json")).ok()) {
            status.models = model_ids(&data);
        }
        if status.models.is_empty() {
            if let Some(out) = query(&status.exe, &cwd, &["debug", "models", "--bundled"]) {
                if out.status.success() {
                    status.models = model_ids(&out.stdout);
                }
            }
        }
    }
    status
}

pub(super) fn login() -> Result<()> {
    let cwd = env::temp_dir();
    let status = find_cli(&cwd);
    if status.state == State::Ready {
        return Ok(());
    }
    let mut cmd = command(status.executable()?, &cwd);
    cmd.arg("login");
    let out = run(cmd, None, Duration::from_secs(180)).map_err(|e| {
        if e.kind() == ErrorKind::TimedOut {
            "Codex 登录超时，请重试"
        } else {
            "无法启动 Codex 登录"
        }
    })?;
    if !out.status.success() {
        return Err("Codex 登录未完成，请重试或在终端运行 codex login".into());
    }
    Ok(())
}

fn exec_command(
    exe: &Path,
    cwd: &Path,
    model: Option<&str>,
    language: AnnotationLanguage,
) -> Result<Command> {
    let mut cmd = command(exe, cwd);
    cmd.args([
        "exec",
        "--json",
        "--ephemeral",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "--sandbox",
        "read-only",
        "--web-search",
        "disabled",
        "--no-read-memories",
        "--no-subagents",
        "--disable",
        "shell_tool",
        "--disable",
        "apps",
        "--disable",
        "plugins",
        "--disable",
        "computer_use",
        "--disable",
        "hooks",
    ]);
    if let Some(model) = model {
        if !valid_model(model) {
            return Err("Codex 模型 ID 无效，请在 App 设置中重新选择".into());
        }
        cmd.args(["--model", model]);
    }
    cmd.arg(match language {
        AnnotationLanguage::Japanese => JAPANESE_PROMPT,
        AnnotationLanguage::Korean => KOREAN_PROMPT,
    });
    Ok(cmd)
}

fn final_message(output: &[u8]) -> Result<String> {
    let mut last = None;
    for line in output
        .split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
    {
        let event: serde_json::Value =
            serde_json::from_slice(line).map_err(|_| "无法解析 Codex 输出，请更新 Codex CLI")?;
        match event["type"].as_str() {
            Some("item.completed") if event["item"]["type"] == "agent_message" => {
                last = event["item"]["text"].as_str().map(str::to_owned);
            }
            Some("turn.completed") => {
                return last
                    .filter(|text| !text.trim().is_empty())
                    .ok_or_else(|| "Codex 未返回完整歌词".into())
            }
            Some("turn.failed") => return Err("Codex 标注失败，请检查登录状态和可用额度".into()),
            _ => continue,
        }
    }
    Err("Codex 输出中断，未保存标注".into())
}

pub(super) fn annotate(
    source: &str,
    model: Option<&str>,
    language: AnnotationLanguage,
) -> Result<String> {
    let cwd = env::temp_dir().join(format!("ying-codex-{:016x}", fastrand::u64(..)));
    fs::create_dir(&cwd).map_err(|_| "无法创建 Codex 临时工作目录")?;
    let result = (|| {
        let cli = find_cli(&cwd);
        let exe = cli.executable()?;
        if cli.state != State::Ready {
            return Err("请在 App 设置中使用 ChatGPT 登录 Codex".into());
        }
        let output = run(
            exec_command(exe, &cwd, model, language)?,
            Some(source),
            Duration::from_secs(300),
        )
        .map_err(|e| {
            if e.kind() == ErrorKind::TimedOut {
                "Codex 标注超时，请稍后重试"
            } else {
                "无法运行 Codex CLI"
            }
        })?;
        if !output.status.success() {
            // Never surface raw diagnostics: they may contain lyrics or private account data.
            let error = String::from_utf8_lossy(&output.stderr);
            if error.contains("unexpected argument") || error.contains("Unknown feature") {
                return Err("Codex CLI 版本不兼容，请更新后重试".into());
            }
            return Err("Codex 标注失败，请检查模型、登录状态、网络和可用额度".into());
        }
        final_message(&output.stdout)
    })();
    let _ = fs::remove_dir(cwd);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires a local Codex CLI signed in with ChatGPT"]
    fn local_codex_status_without_inference() {
        let cli = status();
        assert_eq!(cli.state, State::Ready);
        assert!(cli.version.is_some());
        println!("Codex CLI {:?}, {} models", cli.version, cli.models.len());
    }

    #[test]
    fn only_chatgpt_auth_is_accepted() {
        assert_eq!(
            login_state(true, b"", b"warning\r\nLogged in using ChatGPT\r\n"),
            State::Ready
        );
        assert_eq!(
            login_state(true, b"Logged in using an API key - secret", b""),
            State::SignedOut
        );
        assert_eq!(login_state(false, b"", b"Not logged in"), State::SignedOut);
        assert_eq!(
            login_state(false, b"Logged in using ChatGPT", b""),
            State::Broken
        );
        assert_eq!(login_state(true, b"unknown", b""), State::Broken);
        let cmd = exec_command(
            Path::new("codex"),
            Path::new("."),
            None,
            AnnotationLanguage::Japanese,
        )
        .unwrap();
        let args: Vec<_> = cmd.get_args().map(|s| s.to_str().unwrap()).collect();
        assert!(!args.contains(&"--model"));
        assert_eq!(args.first(), Some(&"exec"));
        assert!(args.contains(&"--ephemeral"));
        assert!(args.contains(&"--ignore-user-config"));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--sandbox", "read-only"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--disable", "shell_tool"]));
        for key in ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"] {
            assert!(cmd
                .get_envs()
                .any(|(name, value)| name == key && value.is_none()));
        }
    }

    #[test]
    fn selects_only_the_requested_annotation_prompt() {
        for (code, example) in [("ja", "きゃ(kya)"), ("ko", "한(han)국(gu)어(geo)")] {
            let language = serde_json::from_value(serde_json::json!(code)).unwrap();
            let cmd = exec_command(Path::new("codex"), Path::new("."), None, language).unwrap();
            let prompt = cmd.get_args().last().unwrap().to_str().unwrap();
            assert!(prompt.contains(example));
        }
        assert!(serde_json::from_str::<AnnotationLanguage>(r#""other""#).is_err());
    }

    #[test]
    fn offers_only_visible_models_and_passes_selection_as_one_argument() {
        let catalog = br#"{"models":[{"visibility":"list","slug":"gpt-example.1"},
            {"visibility":"hide","slug":"hidden"},{"visibility":"list","slug":"gpt-example.1"},
            {"visibility":"list","slug":"--help"}]}"#;
        assert_eq!(model_ids(catalog), vec!["gpt-example.1"]);
        assert!(model_ids(b"bad cache").is_empty());
        let build = |model: &str| {
            exec_command(
                Path::new("codex"),
                Path::new("."),
                Some(model),
                AnnotationLanguage::Japanese,
            )
        };
        let cmd = build("gpt-example.1").unwrap();
        let args: Vec<_> = cmd.get_args().map(|s| s.to_str().unwrap()).collect();
        assert!(args.ends_with(&["--model", "gpt-example.1", JAPANESE_PROMPT]));
        for invalid in [
            "",
            "--help",
            "x --sandbox",
            "x\ny",
            "x;echo",
            &"a".repeat(129),
        ] {
            assert!(build(invalid).is_err());
        }
    }

    #[test]
    fn requires_a_completed_turn_and_returns_only_the_last_message() {
        let messages = r#"{"type":"thread.started"}
{"type":"item.completed","item":{"type":"agent_message","text":"working"}}
{"type":"item.completed","item":{"type":"agent_message","text":"[00:01]は(ha)\n[00:02]す(su)"}}
"#;
        assert!(final_message(messages.as_bytes()).is_err());
        assert!(final_message(b"not JSON").is_err());
        assert!(final_message(br#"{"type":"turn.completed"}"#).is_err());
        let failure = format!("{messages}{}", r#"{"type":"turn.failed"}"#);
        assert!(final_message(failure.as_bytes()).is_err());
        let success = format!("{messages}{}", r#"{"type":"turn.completed"}"#);
        assert_eq!(
            final_message(success.as_bytes()).unwrap(),
            "[00:01]は(ha)\n[00:02]す(su)"
        );
    }

    #[test]
    fn pipes_large_utf8_input_and_enforces_timeout_without_calling_codex() {
        // Use this test binary as a fixture so no shell or installed CLI is needed.
        let input = "[01:02.30]こんにちは\n".repeat(8192);
        if let Ok(mode) = env::var("YING_ANNOTATION_TEST_CHILD") {
            if mode == "block" {
                thread::sleep(Duration::from_secs(10));
                return;
            }
            print!("{input}");
            let mut actual = String::new();
            io::stdin().read_to_string(&mut actual).unwrap();
            assert_eq!(actual, input);
            return;
        }
        let child = |mode: &str| {
            let mut cmd = command(&env::current_exe().unwrap(), &env::temp_dir());
            cmd.args(["--nocapture", "pipes_large_utf8_input_and_enforces_timeout"])
                .env("YING_ANNOTATION_TEST_CHILD", mode);
            cmd
        };
        let output = run(child("echo"), Some(&input), Duration::from_secs(10)).unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains(&input));
        assert_eq!(
            run(child("block"), None, Duration::from_millis(100))
                .unwrap_err()
                .kind(),
            ErrorKind::TimedOut
        );
    }
}
