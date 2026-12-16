//! Bounded, unauthenticated catalog transfers; verification remains outside transport.
use std::process::Command;

pub(super) fn configure(command: &mut Command, known_dependencies: bool) {
    configure_with_timeout(command, known_dependencies, "8");
}

fn configure_with_timeout(command: &mut Command, known_dependencies: bool, timeout: &str) {
    command.args([
        "--max-time",
        timeout,
        "--retry",
        if known_dependencies { "2" } else { "0" },
    ]);
    if known_dependencies {
        // At most two transient GET retries, exponential 1s/2s backoff,
        // and a total retry window. Curl's per-attempt timeout still applies.
        // Do not use retry-all-errors: HTTP 404 and TLS errors are permanent.
        command.args(["--retry-max-time", "20"]);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::{
        fs,
        io::{self, Read, Write},
        net::{TcpListener, TcpStream},
        path::PathBuf,
        sync::mpsc,
        thread,
        time::{Duration, Instant},
    };

    fn request(profiles: Vec<&'static [u8]>, enabled: bool) -> (bool, usize, Vec<u8>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, stopped) = mpsc::channel();
        let server = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(8);
            let mut answer = profiles.into_iter();
            let mut retained: Vec<TcpStream> = Vec::new();
            let mut calls = 0;
            while Instant::now() < deadline && stopped.try_recv().is_err() {
                match listener.accept() {
                    Ok((mut socket, _)) => {
                        calls += 1;
                        socket
                            .set_read_timeout(Some(Duration::from_secs(1)))
                            .unwrap();
                        let mut input = [0u8; 2048];
                        let _ = socket.read(&mut input);
                        if let Some(reply) = answer.next() {
                            socket.write_all(reply).unwrap();
                            // Keep the first artificially truncated reply open so curl
                            // encounters a true timeout, not an end-of-file.
                            if reply.ends_with(b"stale") {
                                retained.push(socket);
                            }
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10))
                    }
                    Err(e) => panic!("{e}"),
                }
            }
            calls
        });
        let dest: PathBuf = std::env::temp_dir().join(format!(
            "catalog-retry-{}-{}",
            std::process::id(),
            address.port(),
        ));
        let mut cmd = Command::new("/usr/bin/curl");
        cmd.env_clear()
            .args(["-q", "--fail", "--silent", "--max-filesize", "64"]);
        configure_with_timeout(&mut cmd, enabled, "1");
        let ok = cmd
            .arg("-o")
            .arg(&dest)
            .arg(format!("http://{address}/speech.json"))
            .status()
            .unwrap()
            .success();
        stop.send(()).unwrap();
        let calls = server.join().unwrap();
        let bytes = fs::read(&dest).unwrap_or_default();
        let _ = fs::remove_file(dest);
        (ok, calls, bytes)
    }

    #[test]
    fn retries_a_real_short_transfer_timeout_and_replaces_partial_bytes() {
        let partial = b"HTTP/1.1 200 OK\r\nContent-Length: 32\r\n\r\nstale";
        let complete = b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nsigned";
        let (ok, calls, bytes) = request(vec![partial, complete], true);
        assert!(ok);
        assert_eq!(calls, 2);
        assert_eq!(bytes, b"signed");
    }

    #[test]
    fn complete_bytes_and_permanent_errors_are_never_retried() {
        let (ok, calls, bytes) = request(
            vec![b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\nbad-rsa-sig"],
            true,
        );
        assert!(ok);
        assert_eq!(calls, 1);
        assert_eq!(bytes, b"bad-rsa-sig"); // The caller's existing RSA verification rejects this.
        let (ok, calls, _) = request(
            vec![b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"],
            true,
        );
        assert!(!ok);
        assert_eq!(calls, 1);
        let partial = b"HTTP/1.1 200 OK\r\nContent-Length: 32\r\n\r\nstale";
        let (ok, calls, _) = request(vec![partial], false);
        assert!(!ok);
        assert_eq!(calls, 1);
    }
}
