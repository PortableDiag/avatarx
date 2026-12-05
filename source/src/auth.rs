//! Login. The password is an argon2 hash on disk, the session is a random token in an
//! HttpOnly cookie with only its sha256 on disk, so a stolen data file logs nobody in and
//! revoking one really ends it. The agent's API key has no route here.

use crate::config::{random_hex, write_private};
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const MIN_PASSWORD: usize = 8;
const FREE_TRIES: u32 = 5;
const GLOBAL_FAILS_PER_HOUR: u32 = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub hash: String,
    pub created: u64,
    pub last_seen: u64,
    pub ip: String,
    pub agent: String,
    /// A phone holds its token in the Keystore and stays logged in for a year from last use.
    #[serde(default)]
    pub device: bool,
}

pub struct Auth {
    dir: PathBuf,
    days: u64,
    hash: Option<String>,
    sessions: Vec<Session>,
    /// When the two files last changed, as far as this process has read them.
    seen: (Option<SystemTime>, Option<SystemTime>),
    tries: HashMap<String, (u32, Instant)>,
    global: (u32, Instant),
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn sha(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn hash_password(pw: &str) -> Result<String, String> {
    if pw.chars().count() < MIN_PASSWORD {
        return Err(format!("the password needs at least {MIN_PASSWORD} characters"));
    }
    let salt = SaltString::encode_b64(random_hex(16)?.as_bytes()).map_err(|e| e.to_string())?;
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| e.to_string())
}

/// Slow by design, and run outside the lock.
pub fn verify_password(pw: &str, hash: &str) -> bool {
    PasswordHash::new(hash).map(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok()).unwrap_or(false)
}

impl Auth {
    pub fn open(dir: PathBuf, days: u64) -> Result<Auth, String> {
        let mut a = Auth { dir, days, hash: None, sessions: Vec::new(), seen: (None, None), tries: HashMap::new(), global: (0, Instant::now()) };
        a.load();
        Ok(a)
    }

    fn stamps(&self) -> (Option<SystemTime>, Option<SystemTime>) {
        let at = |f: &str| std::fs::metadata(self.dir.join(f)).and_then(|m| m.modified()).ok();
        (at("password"), at("sessions.json"))
    }

    fn load(&mut self) {
        self.seen = self.stamps();
        self.hash = std::fs::read_to_string(self.dir.join("password")).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        self.sessions = std::fs::read_to_string(self.dir.join("sessions.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
    }

    /// `avatarx password` and `logout-all` are other processes writing these files: a new password
    /// or an ended login takes effect on the running server at once, with no restart.
    pub fn refresh(&mut self) {
        if self.stamps() != self.seen {
            self.load();
        }
    }

    pub fn has_password(&self) -> bool {
        self.hash.is_some()
    }

    pub fn hash(&self) -> Option<String> {
        self.hash.clone()
    }

    /// Changing the password ends every session.
    pub fn set_password(&mut self, pw: &str) -> Result<(), String> {
        let h = hash_password(pw)?;
        write_private(&self.dir.join("password"), h.as_bytes())?;
        self.hash = Some(h);
        self.sessions.clear();
        self.save()
    }

    fn save(&mut self) -> Result<(), String> {
        let t = serde_json::to_vec_pretty(&self.sessions).map_err(|e| e.to_string())?;
        write_private(&self.dir.join("sessions.json"), &t)?;
        self.seen = self.stamps();
        Ok(())
    }

    /// Called before a guess is checked, so parallel guesses all count. Err: seconds to wait.
    pub fn begin_try(&mut self, ip: &str) -> Result<(), u64> {
        let now = Instant::now();
        if now.duration_since(self.global.1) > Duration::from_secs(3600) {
            self.global = (0, now);
        }
        if self.global.0 >= GLOBAL_FAILS_PER_HOUR {
            return Err(3600u64.saturating_sub(now.duration_since(self.global.1).as_secs()).max(1));
        }
        let e = self.tries.entry(ip.to_string()).or_insert((0, now));
        if e.1 > now {
            return Err((e.1 - now).as_secs().max(1));
        }
        e.0 += 1;
        self.global.0 += 1;
        if e.0 >= FREE_TRIES {
            let shift = (e.0 - FREE_TRIES).min(6);
            e.1 = now + Duration::from_secs(60u64 << shift);
        }
        Ok(())
    }

    /// A video's render page (made by the render link, never by a login).
    pub fn is_render(&self, id: &str) -> bool {
        self.sessions.iter().any(|s| s.id == id && s.ip == "render")
    }

    pub fn new_session(&mut self, ip: &str, agent: &str) -> Result<String, String> {
        self.new_login(ip, agent, false)
    }

    pub fn new_login(&mut self, ip: &str, agent: &str, device: bool) -> Result<String, String> {
        self.tries.remove(ip);
        self.global.0 = self.global.0.saturating_sub(1);
        let token = random_hex(32)?;
        let t = now();
        self.sessions.push(Session {
            id: random_hex(6)?,
            hash: sha(&token),
            created: t,
            last_seen: t,
            ip: ip.to_string(),
            agent: agent.chars().take(120).collect(),
            device,
        });
        self.save()?;
        Ok(token)
    }

    /// The session id if this token is live. Touches last_seen; saves at most once a minute.
    pub fn check(&mut self, token: &str) -> Option<String> {
        self.refresh();
        let h = sha(token);
        let t = now();
        let max = self.days * 86400;
        let before = self.sessions.len();
        self.sessions.retain(|s| t.saturating_sub(s.last_seen) < if s.device { 365 * 86400 } else { max });
        let mut dirty = self.sessions.len() != before;
        let mut found = None;
        if let Some(s) = self.sessions.iter_mut().find(|s| s.hash == h) {
            if t - s.last_seen > 60 {
                s.last_seen = t;
                dirty = true;
            }
            found = Some(s.id.clone());
        }
        if dirty {
            let _ = self.save();
        }
        found
    }

    pub fn list(&self) -> Vec<Session> {
        self.sessions.clone()
    }

    pub fn revoke(&mut self, id: &str) -> Result<bool, String> {
        let n = self.sessions.len();
        self.sessions.retain(|s| s.id != id);
        self.save()?;
        Ok(self.sessions.len() != n)
    }

    pub fn revoke_all(&mut self) -> Result<usize, String> {
        let n = self.sessions.len();
        self.sessions.clear();
        self.save()?;
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> Auth {
        let d = std::env::temp_dir().join(format!("avatarx-auth-{}", random_hex(6).unwrap()));
        std::fs::create_dir_all(&d).unwrap();
        Auth::open(d, 30).unwrap()
    }

    #[test]
    fn a_video_render_session_is_told_apart_from_a_login() {
        let mut a = tmp();
        let r = a.new_session("render", "avatarx render").unwrap();
        let o = a.new_login("203.0.113.5", "Brave", false).unwrap();
        let (r, o) = (a.check(&r).unwrap(), a.check(&o).unwrap());
        assert!(a.is_render(&r) && !a.is_render(&o) && !a.is_render("nobody"));
    }

    #[test]
    fn password_is_hashed_and_checked() {
        let mut a = tmp();
        assert!(!a.has_password());
        assert!(a.set_password("short").is_err());
        a.set_password("correct horse").unwrap();
        let on_disk = std::fs::read_to_string(a.dir.join("password")).unwrap();
        assert!(on_disk.starts_with("$argon2") && !on_disk.contains("correct horse"));
        assert!(verify_password("correct horse", &a.hash().unwrap()));
        assert!(!verify_password("wrong horse!", &a.hash().unwrap()));
    }

    #[test]
    fn guesses_lock_out_after_five() {
        let mut a = tmp();
        for _ in 0..5 {
            assert!(a.begin_try("203.0.113.4").is_ok());
        }
        assert!(a.begin_try("203.0.113.4").is_err());
        assert!(a.begin_try("203.0.113.8").is_ok(), "another address is not locked");
    }

    #[test]
    fn a_login_clears_the_count() {
        let mut a = tmp();
        for _ in 0..4 {
            a.begin_try("203.0.113.4").unwrap();
        }
        a.new_session("203.0.113.4", "t").unwrap();
        for _ in 0..4 {
            assert!(a.begin_try("203.0.113.4").is_ok());
        }
    }

    #[test]
    fn sessions_revoke_and_store_no_token() {
        let mut a = tmp();
        let t1 = a.new_session("ip", "x").unwrap();
        let t2 = a.new_session("ip", "y").unwrap();
        let disk = std::fs::read_to_string(a.dir.join("sessions.json")).unwrap();
        assert!(!disk.contains(&t1));
        let id1 = a.check(&t1).unwrap();
        assert!(a.check("nope").is_none());
        assert!(a.revoke(&id1).unwrap());
        assert!(a.check(&t1).is_none());
        assert!(a.check(&t2).is_some());
        assert_eq!(a.revoke_all().unwrap(), 1);
        assert!(a.check(&t2).is_none());
    }

    #[test]
    fn a_device_outlives_a_browser_and_can_still_be_ended() {
        let mut a = tmp();
        let t = a.new_login("ip", "phone", true).unwrap();
        let b = a.new_session("ip", "browser").unwrap();
        for s in a.sessions.iter_mut() {
            s.last_seen = now() - 100 * 86400;
        }
        assert!(a.check(&b).is_none(), "a browser login lapses at 30 days");
        let id = a.check(&t).expect("a device does not");
        assert!(a.revoke(&id).unwrap());
        assert!(a.check(&t).is_none());
    }

    #[test]
    fn another_process_setting_the_password_takes_effect_at_once() {
        let mut server = tmp();
        assert!(!server.has_password());
        let mut cli = Auth::open(server.dir.clone(), 30).unwrap();
        cli.set_password("first password").unwrap();
        server.refresh();
        assert!(server.has_password(), "no restart needed");
        let token = server.new_session("203.0.113.4", "x").unwrap();
        assert!(server.check(&token).is_some());
        let mut cli = Auth::open(server.dir.clone(), 30).unwrap();
        cli.set_password("second password").unwrap();
        assert!(server.check(&token).is_none(), "the old login ended");
        assert!(verify_password("second password", &server.hash().unwrap()));
    }

    #[test]
    fn a_new_password_ends_every_session() {
        let mut a = tmp();
        a.set_password("first password").unwrap();
        let t = a.new_session("ip", "x").unwrap();
        a.set_password("second password").unwrap();
        assert!(a.check(&t).is_none());
    }
}
