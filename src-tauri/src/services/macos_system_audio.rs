// services/macos_system_audio.rs
//
// Native macOS 13+ desktop ("what you hear") system-audio capture backed by Briefcast's bundled
// ScreenCaptureKit helper (`binaries/audio/briefcast-sck-audio`, compiled from
// `src-tauri/helpers/macos-sck-audio/main.swift`).
//
// Mirrors `services/wayland_portal.rs`: creates a local POSIX named FIFO (`mkfifo`), spawns the
// helper with `--fifo <path> --sample-rate 48000 --exclude-pid <pid>`, waits briefly for its
// `READY` stdout signal (failing cleanly on macOS < 13 or missing Screen Recording permission so
// `recording/macos.rs` can fall back to BlackHole/Loopback virtual devices), and tears down the
// child process + FIFO cleanly on `Drop`.

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::CString;
    use std::io::{BufRead, BufReader};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    use tauri::{AppHandle, Manager};

    static COUNTER: AtomicU64 = AtomicU64::new(1);

    pub const SAMPLE_RATE: u32 = 48_000;

    pub struct MacSystemAudioSession {
        fifo_path: PathBuf,
        child: Child,
    }

    impl MacSystemAudioSession {
        pub fn fifo_path(&self) -> &Path {
            &self.fifo_path
        }

        pub fn pid(&self) -> u32 {
            self.child.id()
        }
    }

    impl Drop for MacSystemAudioSession {
        fn drop(&mut self) {
            unsafe {
                libc::kill(self.child.id() as libc::pid_t, libc::SIGTERM);
            }
            let mut exited = false;
            for _ in 0..10 {
                if matches!(self.child.try_wait(), Ok(Some(_))) {
                    exited = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            if !exited {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
            let _ = std::fs::remove_file(&self.fifo_path);
        }
    }

    fn resolve_helper_path(app_handle: &AppHandle) -> Option<PathBuf> {
        let rel = "binaries/audio/briefcast-sck-audio";
        if let Ok(resource_dir) = app_handle.path().resource_dir() {
            let p = resource_dir.join(rel);
            if p.exists() {
                return Some(p);
            }
        }
        // Dev fallback: `src-tauri/binaries/audio/briefcast-sck-audio`
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(rel);
        if dev.exists() {
            return Some(dev);
        }
        None
    }

    fn create_fifo() -> Result<PathBuf, String> {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "briefcast-sck-audio-{}-{n}.raw",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let c_path = CString::new(path.as_os_str().as_bytes())
            .map_err(|e| format!("Invalid macOS audio FIFO path: {e}"))?;
        let rc = unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) };
        if rc != 0 {
            return Err(format!(
                "Failed to create macOS audio FIFO: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(path)
    }

    /// Starts ScreenCaptureKit system-audio streaming into a local named FIFO (`f32le`, 48 kHz,
    /// stereo). Returns `Err` cleanly when the helper isn't bundled, macOS is < 13, or Screen
    /// Recording permission is denied so callers can fall back to virtual loopback devices.
    pub async fn start_system_audio(
        app_handle: &AppHandle,
    ) -> Result<MacSystemAudioSession, String> {
        let helper = resolve_helper_path(app_handle)
            .ok_or_else(|| "briefcast-sck-audio helper is not bundled in this build".to_string())?;
        let exclude_pid = std::process::id();

        tauri::async_runtime::spawn_blocking(move || {
            let fifo_path = create_fifo()?;
            let mut cmd = Command::new(&helper);
            cmd.args([
                "--fifo",
                &fifo_path.to_string_lossy(),
                "--sample-rate",
                &SAMPLE_RATE.to_string(),
                "--exclude-pid",
                &exclude_pid.to_string(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
            crate::services::orphan_guard::before_spawn(&mut cmd);

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    let _ = std::fs::remove_file(&fifo_path);
                    return Err(format!("Failed to launch briefcast-sck-audio: {e}"));
                }
            };

            let Some(stdout) = child.stdout.take() else {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&fifo_path);
                return Err("briefcast-sck-audio stdout was unavailable".into());
            };

            let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(n) if n > 0 && line.trim() == "READY" => {
                        let _ = tx.send(Ok(()));
                    }
                    Ok(_) => {
                        let _ = tx.send(Err("briefcast-sck-audio exited before READY".into()));
                    }
                    Err(e) => {
                        let _ = tx.send(Err(format!("Failed reading SCK helper stdout: {e}")));
                    }
                }
            });

            match rx.recv_timeout(Duration::from_secs(4)) {
                Ok(Ok(())) => Ok(MacSystemAudioSession { fifo_path, child }),
                Ok(Err(reason)) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&fifo_path);
                    Err(reason)
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&fifo_path);
                    Err("Timed out waiting for ScreenCaptureKit system audio to initialize".into())
                }
            }
        })
        .await
        .map_err(|e| format!("macOS SCK audio task panicked: {e}"))?
    }
}

#[cfg(target_os = "macos")]
pub use macos::*;
