use std::{
    io::{self, ErrorKind, Read, Write},
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

fn read_pipe(mut pipe: impl Read) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    pipe.read_to_end(&mut data)?;
    Ok(data)
}

// Drain both pipes while writing stdin so large lyrics and CLI diagnostics cannot deadlock.
pub(super) fn run(mut cmd: Command, input: Option<&str>, timeout: Duration) -> io::Result<Output> {
    if input.is_some() {
        cmd.stdin(Stdio::piped());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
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
                // A launcher can leave a child holding the pipes and session files.
                #[cfg(windows)]
                if let Some(root) = std::env::var_os("SystemRoot") {
                    use std::os::windows::process::CommandExt;
                    let _ =
                        Command::new(std::path::PathBuf::from(root).join("System32/taskkill.exe"))
                            .args(["/PID", &child.id().to_string(), "/T", "/F"])
                            .creation_flags(0x08000000)
                            .output();
                }
                #[cfg(unix)]
                // SAFETY: process_group(0) created a new group with this child's PID.
                unsafe {
                    libc::killpg(child.id() as i32, libc::SIGKILL);
                }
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
