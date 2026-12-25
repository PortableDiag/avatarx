//! Config. Secrets live in files named here, mode 600, never in this config:
//! the agent's API key and the OpenAI key stay on the server, the browser never sees them.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const APP: &str = "avatarx";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// 127.0.0.1:8795 for one machine. A LAN address needs tls = true: a browser only
    /// grants the microphone on https or loopback, and the password crosses the network.
    pub bind: String,
    pub tls: bool,
    /// Extra names and IPs for the self-signed certificate.
    pub tls_names: Vec<String>,
    pub agent_name: String,
    /// Where a pairing app's verified https link lives, e.g. "https://updates.example.com" (the app
    /// takes /<program>/pair#…). Empty: the build's AVATARX_PAIR_BASE, else the app's own scheme link.
    pub pair_link_base: String,
    /// "hermes" or "openai" (any OpenAI-compatible endpoint): see agent.rs.
    pub agent_kind: String,
    pub agent_url: String,
    /// A file holding the agent's API key. Hermes needs one; for "openai" it may be empty.
    pub agent_key_file: String,
    /// The model name, for "openai".
    pub agent_model: String,
    /// A second key for the agent, used only for meeting turns, so the agent can tell them apart and give them less
    /// (Iris refuses its wallet on it). Empty: meetings use agent_key_file.
    pub agent_meet_key_file: String,
    /// An agent that makes its own voice key (Iris: same voice and words as on its phone calls): the URL a meeting's
    /// voice key comes from, called with the meeting key. Empty: this server makes one with openai_key_file.
    pub meet_voice_url: String,
    /// The owner's pages that may host a meeting, by name: {juno = "https://192.168.1.50:8795"}. An invite to one of
    /// them is then a link (and a QR) the owner taps: it opens that page, which asks once and adds this agent.
    pub meet_pages: std::collections::BTreeMap<String, String>,
    /// Where a meeting host reaches this server when it sits behind a proxy with a real certificate (Vega:
    /// "https://vega.example.com"). Given in invites after the LAN addresses; tls is then not needed here.
    pub meet_url: String,
    /// Empty: the talk button says voice is off.
    pub openai_key_file: String,
    pub realtime_model: String,
    /// Empty: each avatar's voice is chosen in Settings. Nothing is assumed, since a default voice
    /// would be the wrong gender for half the avatars.
    pub realtime_voice: String,
    pub tts_model: String,
    /// Empty: the platform data directory.
    pub data_dir: String,
    pub session_days: u64,
    /// Away from home: the relay's sidecar address, this agent's name on it, and a file with its secret.
    /// Needs tls = true, since the relay forwards TLS and nothing else.
    pub relay: String,
    pub relay_name: String,
    pub relay_secret_file: String,
    /// A real certificate for relay_name (a full host): the relay owner's DNS helper, e.g.
    /// https://botsandborgs.com. Empty: the relay serves this page's self-signed certificate.
    pub relay_acme: String,
    /// The ACME CA. Empty: Let's Encrypt.
    pub acme_directory: String,
    /// A second address on the LAN that serves a certificate of the owner's own (lan-cert.pem and lan-key.pem in
    /// the data directory: a real one for a name of his, got by DNS-01 elsewhere), so a browser opens the page by
    /// that name with no warning. The main address keeps its self-signed certificate, which the app and invites pin.
    /// Empty: none.
    pub lan_cert_bind: String,
    /// Videos of a move: a headless Chrome or Chromium. Empty: the first one found (render.rs).
    pub browser: String,
    pub ffmpeg: String,
    /// A command that must succeed before a video is made, e.g. the host's "no phone call up" check.
    pub render_gate: String,
    /// Live puppeting (Bots & Borgs 0.57): the store whose pose stream and rig the page may reach (connect-src).
    pub puppet_origin: String,
    /// May the stage key (src/stage.rs) see a body lent through the owner's store link? The owner's yes, per page.
    pub stage_lent: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            bind: "127.0.0.1:8795".into(),
            tls: false,
            tls_names: vec![],
            agent_name: "Agent".into(),
            pair_link_base: String::new(),
            agent_kind: "hermes".into(),
            agent_url: "http://127.0.0.1:8642".into(),
            agent_key_file: String::new(),
            agent_model: String::new(),
            agent_meet_key_file: String::new(),
            meet_voice_url: String::new(),
            meet_pages: Default::default(),
            meet_url: String::new(),
            openai_key_file: String::new(),
            realtime_model: "gpt-realtime-2.1".into(),
            realtime_voice: String::new(),
            tts_model: "gpt-4o-mini-tts".into(),
            data_dir: String::new(),
            session_days: 30,
            relay: String::new(),
            relay_name: String::new(),
            relay_secret_file: String::new(),
            relay_acme: String::new(),
            acme_directory: String::new(),
            lan_cert_bind: String::new(),
            browser: String::new(),
            ffmpeg: "ffmpeg".into(),
            render_gate: String::new(),
            puppet_origin: "https://botsandborgs.com".into(),
            stage_lent: false,
        }
    }
}

/// The page's Content-Security-Policy: everything from this server, plus OpenAI (the voice) and the puppet store
/// (https for its rig, wss for its pose stream). An origin that is not a plain scheme://host[:port] is left out.
/// The VR watch app's own port on the owner's PC (avatarx-watch): its hidden hologram page sends it frames there.
pub const WATCH_PORT: u16 = 8799;

pub fn csp(puppet_origin: &str) -> String {
    let o = puppet_origin.trim().trim_end_matches('/');
    let ok = (o.starts_with("https://") || o.starts_with("http://"))
        && o.split('/').nth(2).is_some_and(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c)))
        && o.matches('/').count() == 2;
    let extra = if ok { format!(" {o} {}", o.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1)) } else { String::new() };
    format!("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: https:; connect-src 'self' blob: data: https://api.openai.com http://127.0.0.1:{WATCH_PORT}{extra}; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
}

pub fn config_path() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("AVATARX_CONFIG") {
        return Ok(PathBuf::from(p));
    }
    let dirs = directories::ProjectDirs::from("", "", APP)
        .ok_or_else(|| "no config directory on this platform".to_string())?;
    Ok(dirs.config_dir().join("config.toml"))
}

impl Config {
    pub fn load_or_create() -> Result<Config, String> {
        let path = config_path()?;
        match std::fs::read_to_string(&path) {
            Ok(text) => toml::from_str(&text).map_err(|e| format!("{}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let cfg = Config::default();
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
                }
                let text = toml::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
                write_private(&path, text.as_bytes())?;
                Ok(cfg)
            }
            Err(e) => Err(format!("{}: {e}", path.display())),
        }
    }

    pub fn data(&self) -> Result<PathBuf, String> {
        let d = if self.data_dir.is_empty() {
            directories::ProjectDirs::from("", "", APP)
                .ok_or_else(|| "no data directory on this platform".to_string())?
                .data_dir()
                .to_path_buf()
        } else {
            PathBuf::from(&self.data_dir)
        };
        std::fs::create_dir_all(d.join("avatars")).map_err(|e| format!("{}: {e}", d.display()))?;
        set_mode(&d, 0o700)?;
        Ok(d)
    }
}

/// Write through a temp file and a rename, mode 600: a crash leaves the old file whole.
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| format!("{}: {e}", tmp.display()))?;
    set_mode(&tmp, 0o600)?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
}

fn set_mode(path: &Path, mode: u32) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// `bytes` random bytes as hex, from the OS CSPRNG. Fails rather than hand out a weak key.
pub fn random_hex(bytes: usize) -> Result<String, String> {
    use std::io::Read;
    let mut b = vec![0u8; bytes];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut b))
        .map_err(|e| format!("/dev/urandom: {e}"))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Read a key file; empty or missing is an error naming the file, never the content.
pub fn read_key(path: &str) -> Result<String, String> {
    let k = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    let k = k.trim().to_string();
    if k.is_empty() {
        return Err(format!("{path} is empty"));
    }
    Ok(k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_may_reach_only_its_own_server_the_voice_and_the_puppet_store() {
        let c = csp("https://botsandborgs.com");
        assert!(c.contains("connect-src 'self' blob: data: https://api.openai.com http://127.0.0.1:8799 https://botsandborgs.com wss://botsandborgs.com;"), "{c}");
        assert!(c.contains("script-src 'self' 'wasm-unsafe-eval';"), "{c}");
        assert!(csp("http://127.0.0.1:9").contains(" http://127.0.0.1:9 ws://127.0.0.1:9;"));
        for bad in ["", "botsandborgs.com", "https://x.com/path", "https://a.com; script-src *", "javascript:alert(1)"] {
            assert!(csp(bad).contains("https://api.openai.com http://127.0.0.1:8799; worker-src"), "{bad}: {}", csp(bad));
        }
    }
}
