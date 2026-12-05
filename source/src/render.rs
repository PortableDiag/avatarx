//! A short video of the avatar doing one move, made on this machine. A headless browser opens the
//! page in render mode with a one-time link; the page steps the motion at a fixed rate (so a slow
//! software renderer still gives smooth video), sends each frame here, and ffmpeg makes an mp4 that
//! Telegram and phones play inline. One at a time; the browser and ffmpeg run at the lowest priority.

use crate::config::Config;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::Sender;
use std::time::Duration;

pub const FPS: u32 = 20;
pub const WIDTH: u32 = 360;
pub const HEIGHT: u32 = 540;
/// A still is rendered square at the profile picture's own size, not cut from a small video.
pub const STILL: u32 = 1024;
/// Longest video: a lead-in, the move, a short hold. The pole dance is 38 s.
pub const MAX_SECONDS: f64 = 42.0;
pub const TIMEOUT: Duration = Duration::from_secs(900);
pub const MAX_FRAME: u64 = 3 * 1024 * 1024;

pub struct Job {
    pub id: String,
    pub name: String,
    /// The one-time link; taken on first use.
    pub token: Option<String>,
    /// The page's session, ended when the video is done.
    pub session: Option<String>,
    pub ffmpeg_in: Option<ChildStdin>,
    pub frames: u32,
    pub done: Sender<Result<(), String>>,
    /// The agent's spoken line for this video (its own voice), played from the move's start.
    pub audio: Option<PathBuf>,
    /// How much of the body shows: "full" (head to toe), "waist" (waist up) or "head" (head and shoulders).
    pub framing: String,
    /// The frame size: the video's own (WIDTH x HEIGHT), or a square for a still (a profile picture).
    pub size: (u32, u32),
    /// A background for this video only (a built-in or an uploaded one); empty: the page's own.
    pub background: String,
    /// A performance (stand-up, singing, hosting): a talk loop may bring its prop (the mic). Off, a
    /// talk loop never carries one (owner, 2026-11-15: never a mic for normal talking).
    pub performance: bool,
    /// The avatar this video shows: the one assigned to its role (public, assistant or personal),
    /// not necessarily the page's own.
    pub avatar: String,
    pub role: String,
    /// A still taken through a held prop's camera (BnB camera phone, #4784 280): the glTF camera node to draw from
    /// (front_lens, rear_lens), empty for the page's own camera; and when, in seconds from the move's start (its
    /// clips.json shutter_at).
    pub lens: String,
    pub shutter: f64,
}

pub const FRAMINGS: &[&str] = &["full", "waist", "head", "portrait"];

impl Job {
    pub fn max_frames(&self) -> u32 {
        (MAX_SECONDS * FPS as f64) as u32 + FPS
    }
}

/// The browser to render with: the config's, else the first that exists here.
pub fn find_browser(cfg: &Config, data: &Path) -> Option<PathBuf> {
    if !cfg.browser.is_empty() {
        let p = PathBuf::from(&cfg.browser);
        return p.exists().then_some(p);
    }
    let mut c: Vec<PathBuf> = vec![data.join("browser/chrome-headless-shell-linux64/chrome-headless-shell")];
    let home = std::env::var("HOME").unwrap_or_default();
    if let Ok(rd) = std::fs::read_dir(Path::new(&home).join(".cache/ms-playwright")) {
        let mut v: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("chromium_headless_shell-")))
            .flat_map(|p| [p.join("chrome-headless-shell-linux64/chrome-headless-shell"), p.join("chrome-linux/headless_shell")]).collect();
        v.sort();
        c.extend(v.into_iter().rev());
    }
    for p in ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/google-chrome-stable"] {
        c.push(PathBuf::from(p));
    }
    c.into_iter().find(|p| p.exists())
}

/// The host's own word on whether now is a good time (e.g. no phone call up). Empty: always.
pub fn gate(cfg: &Config) -> Result<(), String> {
    if cfg.render_gate.is_empty() {
        return Ok(());
    }
    let out = Command::new("sh").arg("-c").arg(&cfg.render_gate).stdin(Stdio::null()).output().map_err(|e| format!("render_gate: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let why = String::from_utf8_lossy(&out.stdout).trim().chars().take(200).collect::<String>();
        Err(if why.is_empty() { "the host says not now".into() } else { why })
    }
}

pub fn ffmpeg(cfg: &Config, out: &Path) -> Result<Child, String> {
    Command::new("nice")
        .args(["-n", "19", &cfg.ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-framerate", &FPS.to_string(),
            "-c:v", "mjpeg", "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
            "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-movflags", "+faststart", "-y"])
        .arg(out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{}: {e}", cfg.ffmpeg))
}

/// When the spoken line starts in the video: with the move, after the page's 0.3 s lead-in.
pub const AUDIO_DELAY_MS: u32 = 300;
/// The most a spoken line may weigh (about 40 s of mp3).
pub const MAX_AUDIO: usize = 2 * 1024 * 1024;

/// The silent video and the spoken line, as one mp4: the line starts with the move and the video
/// keeps its own length (the page made it long enough for the line).
pub fn mux(cfg: &Config, video: &Path, audio: &Path, out: &Path) -> Result<(), String> {
    let o = Command::new("nice")
        .args(["-n", "19", &cfg.ffmpeg, "-hide_banner", "-loglevel", "error", "-i"])
        .arg(video)
        .arg("-i")
        .arg(audio)
        .args(["-filter_complex", &format!("[1:a]adelay={AUDIO_DELAY_MS}:all=1,apad[a]"), "-map", "0:v", "-map", "[a]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart", "-y"])
        .arg(out)
        .output()
        .map_err(|e| format!("{}: {e}", cfg.ffmpeg))?;
    if o.status.success() { Ok(()) } else {
        Err(format!("ffmpeg (sound): {}", String::from_utf8_lossy(&o.stderr).trim().chars().take(200).collect::<String>()))
    }
}

/// One square frame of a finished video, as a PNG (a still for a profile picture): taken early in the move, while
/// the body still stands as it rests, cropped to the middle square and sized to 1024.
/// `at`: the frame's time in the video (a lens shot is taken at its shutter, the move's start being 0.3 s in).
pub fn still(cfg: &Config, video: &Path, out: &Path, at: f64) -> Result<(), String> {
    let at = format!("{at:.3}");
    let o = Command::new("nice")
        .args(["-n", "19", &cfg.ffmpeg, "-hide_banner", "-loglevel", "error", "-ss", &at, "-i"])
        .arg(video)
        .args(["-frames:v", "1", "-vf", "crop='min(iw,ih)':'min(iw,ih)',scale=1024:1024:flags=lanczos", "-y"])
        .arg(out)
        .output()
        .map_err(|e| format!("{}: {e}", cfg.ffmpeg))?;
    if o.status.success() && out.exists() { Ok(()) } else {
        Err(format!("ffmpeg (still): {}", String::from_utf8_lossy(&o.stderr).trim().chars().take(200).collect::<String>()))
    }
}

/// The browser's own output, kept for the last video only: where to look when one fails.
pub fn browser(path: &Path, profile: &Path, url: &str, log: &Path) -> Result<Child, String> {
    let err = std::fs::File::create(log).map(Stdio::from).unwrap_or_else(|_| Stdio::null());
    Command::new("nice")
        .args(["-n", "19"])
        .arg(path)
        .args(["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
            "--ignore-gpu-blocklist", "--ignore-certificate-errors", "--mute-audio", "--no-first-run", "--no-default-browser-check",
            "--disable-extensions", "--hide-scrollbars", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
            // A service user's home may be hidden (ProtectHome): Chrome's crash handler then has no
            // database and the browser dies at launch. No crash reporting, and its home is the scratch profile.
            "--disable-crash-reporter", "--disable-breakpad"])
        .env("HOME", profile)
        .env("XDG_CONFIG_HOME", profile)
        .env("XDG_CACHE_HOME", profile)
        .arg(format!("--window-size={WIDTH},{HEIGHT}"))
        .arg(format!("--user-data-dir={}", profile.display()))
        .args(["--enable-logging=stderr", "--v=0"])
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(err)
        .spawn()
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// Where the browser reaches this server: the bind address, with 0.0.0.0 as loopback.
pub fn page_url(cfg: &Config, token: &str) -> String {
    let scheme = if cfg.tls { "https" } else { "http" };
    let (host, port) = cfg.bind.rsplit_once(':').unwrap_or(("127.0.0.1", "8795"));
    let host = if host == "0.0.0.0" || host == "[::]" { "127.0.0.1" } else { host };
    format!("{scheme}://{host}:{port}/render/{token}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_url_uses_the_bind_and_never_any_address() {
        let mut c = Config::default();
        assert_eq!(page_url(&c, "t"), "http://127.0.0.1:8795/render/t");
        c.bind = "0.0.0.0:9000".into();
        c.tls = true;
        assert_eq!(page_url(&c, "t"), "https://127.0.0.1:9000/render/t");
    }

    #[test]
    fn a_gate_that_fails_says_why() {
        let mut c = Config::default();
        assert!(gate(&c).is_ok());
        c.render_gate = "echo on a call; exit 1".into();
        assert_eq!(gate(&c).unwrap_err(), "on a call");
    }
}
