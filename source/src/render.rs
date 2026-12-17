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
/// A weapon video or a sequence (the owner's order, #4784 453): 30 fps, drawn at 1.5 x HD_W x HD_H and scaled down (the
/// software renderer's antialiasing), encoded at high quality.
pub const HD_FPS: u32 = 30;
pub const HD_W: u32 = 1080;
pub const HD_H: u32 = 1350;
pub const HD_SS: f64 = 1.5;

/// Can this machine draw HD videos (software rendering) in time? Two cores or more; a one-core server makes SD.
pub fn hd_ok() -> bool {
    std::thread::available_parallelism().map(|n| n.get() >= 2).unwrap_or(true)
}
/// The most moves one video plays in a row.
pub const MAX_THEN: usize = 32;

/// A weapon video's moves, with reloads where a magazine runs out (the owner, 2026-12-10: "it only needs to reload once the
/// mag has depleted its contained number of rounds"). Each gun starts loaded; a fire move spends its rounds (the clip's
/// fire_at); a reload before the magazine is spent is dropped, and a fire move with the magazine empty gets the gun's
/// reload first (same stance) when that clip exists. `gun` answers (gun, rounds this move fires, magazine) for a weapon
/// move; `has` whether an animation exists.
pub fn magazine_order(moves: &[String], gun: impl Fn(&str) -> Option<(String, u32, Option<u32>)>, has: impl Fn(&str) -> bool) -> Vec<String> {
    let mut fired: std::collections::HashMap<String, u32> = Default::default();
    let mut out = Vec::new();
    for m in moves {
        let Some((g, rounds, mag)) = gun(m) else {
            out.push(m.clone());
            continue;
        };
        let Some(mag) = mag.filter(|&x| x > 0) else {
            out.push(m.clone());
            continue;
        };
        let f = fired.entry(g).or_insert(0);
        if m.ends_with("-reload") {
            if *f >= mag {
                *f = 0;
                out.push(m.clone());
            }
            continue;
        }
        if rounds > 0 && *f >= mag {
            if let Some(stance) = m.rsplit_once('-').map(|(a, _)| a) {
                let r = format!("{stance}-reload");
                if has(&r) {
                    out.push(r);
                    *f = 0;
                }
            }
        }
        *f += rounds;
        out.push(m.clone());
    }
    out
}
pub const WIDTH: u32 = 360;
pub const HEIGHT: u32 = 540;
/// A still is rendered square at the profile picture's own size, not cut from a small video.
pub const STILL: u32 = 1024;
/// Longest video: a lead-in, the move, a short hold. The pole dance is 38 s.
pub const MAX_SECONDS: f64 = 42.0;
pub const TIMEOUT: Duration = Duration::from_secs(900);
pub const MAX_FRAME: u64 = 3 * 1024 * 1024;
/// The most a page-mixed soundtrack may weigh (a WAV: about 60 s of 48 kHz stereo).
pub const MAX_SOUNDTRACK: u64 = 12 * 1024 * 1024;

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
    /// The whole sound of the video as the page mixed it (the line and every shot, casing and reload at its frame),
    /// a WAV from the video's first frame; laid under the video in place of the line alone.
    pub soundtrack: Option<PathBuf>,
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
    /// Made for the owner (role personal, his detail view on, not asked plain): the body shows its detail file.
    pub detail: bool,
    /// A still taken through a held prop's camera (BnB camera phone, #4784 280): the glTF camera node to draw from
    /// (front_lens, rear_lens), empty for the page's own camera; and when, in seconds from the move's start (its
    /// clips.json shutter_at).
    pub lens: String,
    pub shutter: f64,
    /// Frames a second: FPS, or HD_FPS for an HD video.
    pub fps: u32,
    /// HD: drawn at size (1.5 x HD), encoded down to HD_W x HD_H.
    pub hd: bool,
    /// The moves played after `name`, one after another.
    pub then: Vec<String>,
}

pub const FRAMINGS: &[&str] = &["full", "waist", "head", "portrait"];

impl Job {
    pub fn max_frames(&self) -> u32 {
        (MAX_SECONDS * self.fps as f64) as u32 + self.fps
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

/// The encoder; `hd`: 30 fps frames drawn large, scaled down to HD_W x HD_H with lanczos, at high quality.
pub fn ffmpeg_at(cfg: &Config, out: &Path, hd: bool) -> Result<Child, String> {
    let fps = if hd { HD_FPS } else { FPS }.to_string();
    let vf = if hd { format!("scale={HD_W}:{HD_H}:flags=lanczos") } else { "scale=trunc(iw/2)*2:trunc(ih/2)*2".into() };
    Command::new("nice")
        .args(["-n", "19", &cfg.ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-framerate", &fps,
            "-c:v", "mjpeg", "-i", "-", "-c:v", "libx264", "-preset", if hd { "medium" } else { "veryfast" }, "-crf", if hd { "17" } else { "24" },
            "-pix_fmt", "yuv420p", "-vf", &vf, "-movflags", "+faststart", "-y"])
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
    mux_at(cfg, video, audio, out, AUDIO_DELAY_MS)
}

/// The same, the sound starting `delay_ms` into the video (0 for the page's own soundtrack, made in video time).
pub fn mux_at(cfg: &Config, video: &Path, audio: &Path, out: &Path, delay_ms: u32) -> Result<(), String> {
    let o = Command::new("nice")
        .args(["-n", "19", &cfg.ffmpeg, "-hide_banner", "-loglevel", "error", "-i"])
        .arg(video)
        .arg("-i")
        .arg(audio)
        .args(["-filter_complex", &format!("[1:a]adelay={delay_ms}:all=1,apad[a]"), "-map", "0:v", "-map", "[a]",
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
        .arg(format!("--window-size={},{}", (HD_W as f64 * HD_SS) as u32, (HD_H as f64 * HD_SS) as u32))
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

/// What a video that never finished left in `videos/`: its browser's profile (about 100 MB of cache each), its
/// frames' file, its line and its sound. A finished video removes its own; one cut short (the server restarted while
/// it was drawn, the browser killed) removed nothing, and six of them held 583 MB of a 25 GB disk (2026-12-17).
/// Everything there older than `older` goes, but the browser's log, which is cut to its last 256 KB over 2 MB.
/// Returns (things removed, bytes freed).
pub fn sweep_videos(dir: &std::path::Path, older: std::time::Duration) -> (usize, u64) {
    fn size(p: &std::path::Path) -> u64 {
        let Ok(m) = std::fs::symlink_metadata(p) else { return 0 };
        if m.is_dir() {
            std::fs::read_dir(p).map(|d| d.flatten().map(|e| size(&e.path())).sum()).unwrap_or(0)
        } else {
            m.len()
        }
    }
    let (mut n, mut bytes) = (0, 0);
    let Ok(list) = std::fs::read_dir(dir) else { return (0, 0) };
    let now = std::time::SystemTime::now();
    for e in list.flatten() {
        let p = e.path();
        let Ok(m) = std::fs::symlink_metadata(&p) else { continue };
        if e.file_name() == "browser.log" {
            if m.len() > 2 * 1024 * 1024 {
                if let Ok(b) = std::fs::read(&p) {
                    let _ = std::fs::write(&p, &b[b.len() - 256 * 1024..]);
                    bytes += m.len() - 256 * 1024;
                }
            }
            continue;
        }
        let age = m.modified().ok().and_then(|t| now.duration_since(t).ok()).unwrap_or_default();
        if age < older {
            continue;
        }
        let sz = size(&p);
        let gone = if m.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
        if gone.is_ok() {
            n += 1;
            bytes += sz;
        }
    }
    (n, bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn what_an_unfinished_video_left_is_swept() {
        let d = std::env::temp_dir().join(format!("avatarx-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("profile-abc/Default/Cache")).unwrap();
        std::fs::write(d.join("profile-abc/Default/Cache/x"), vec![0u8; 5000]).unwrap();
        std::fs::write(d.join("abc.mp4"), vec![0u8; 300]).unwrap();
        std::fs::write(d.join("abc.line.mp3"), vec![0u8; 20]).unwrap();
        std::fs::write(d.join("browser.log"), b"log").unwrap();
        // One being made now is younger than the limit: nothing goes.
        assert_eq!(super::sweep_videos(&d, std::time::Duration::from_secs(7200)), (0, 0));
        assert!(d.join("profile-abc/Default/Cache/x").exists());
        // At the server's start nothing is being made: all of it goes, the log stays.
        assert_eq!(super::sweep_videos(&d, std::time::Duration::ZERO), (3, 5320));
        assert!(!d.join("profile-abc").exists() && !d.join("abc.mp4").exists() && d.join("browser.log").exists());
        // A log grown past 2 MB is cut to its end.
        std::fs::write(d.join("browser.log"), vec![b'a'; 3 * 1024 * 1024]).unwrap();
        assert_eq!(super::sweep_videos(&d, std::time::Duration::ZERO).0, 0);
        assert_eq!(std::fs::metadata(d.join("browser.log")).unwrap().len(), 256 * 1024);
        assert_eq!(super::sweep_videos(&d.join("none"), std::time::Duration::ZERO), (0, 0));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_reload_comes_only_when_the_magazine_is_spent() {
        let g = |m: &str| {
            let rounds = if m.ends_with("-fire") { 1 } else if m.ends_with("-auto") { 6 } else { 0 };
            m.starts_with("weapon-glock-").then(|| ("glock".to_string(), rounds, Some(15)))
        };
        let has = |_: &str| true;
        let v = |x: &[&str]| x.iter().map(|s| format!("weapon-glock-standing-{s}")).collect::<Vec<_>>();
        // three shots and a reload: the reload is dropped
        assert_eq!(super::magazine_order(&v(&["aim", "fire", "fire", "fire", "reload", "fire"]), g, has), v(&["aim", "fire", "fire", "fire", "fire"]));
        // fifteen rounds (two bursts and three shots), then a shot: the reload comes first by itself
        assert_eq!(super::magazine_order(&v(&["auto", "auto", "fire", "fire", "fire", "fire"]), g, has), v(&["auto", "auto", "fire", "fire", "fire", "reload", "fire"]));
        // a reload after the magazine is spent stays
        assert_eq!(super::magazine_order(&v(&["auto", "auto", "fire", "fire", "fire", "reload"]), g, has), v(&["auto", "auto", "fire", "fire", "fire", "reload"]));
        // other moves pass
        assert_eq!(super::magazine_order(&["wave".to_string()], g, has), vec!["wave".to_string()]);
    }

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
