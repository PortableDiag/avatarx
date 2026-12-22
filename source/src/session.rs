//! Shared worlds (the owner, 2026-12-22: "multiplayer support as in 2 humans and their agents, playing on the same
//! map"): one owner's page hosts a session on a set; another owner's page joins it from an invite. Each page talks
//! only to its own sidecar. The pages then speak WebRTC to each other directly; the sidecars only carry the handshake
//! (offers, answers, candidates) through a mailbox on the host.
//!
//! The **host** keeps the session in memory (it ends with the process): its set, mode and seed, the players, and a
//! mailbox per player. A session key (in the invite) is what a guest sidecar presents on `/play/v1/…`.
//! The **guest** sidecar keeps the invite it joined with and relays its page's handshake to the host, over TLS pinned
//! to the certificate the invite named (the meeting client).
//!
//! What a player may load is not decided here: the set, vehicles, weapons and bodies a guest does not own come from
//! the store's session pass, or the page draws stand-ins.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

const PREFIX: &str = "avatarx-play:";
/// Players in one peer-to-peer session, the host included (a full mesh: each page sends to every other).
pub const MAX_PLAYERS: usize = 4;
/// A mailbox holds this many handshake messages; older ones go first.
const MAILBOX: usize = 200;
/// A player not heard from in this long is gone.
const GONE_SECS: u64 = 45;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Invite {
    pub v: u32,
    /// The host's display name (its owner's choice, else its agent's).
    pub host: String,
    pub session: String,
    pub urls: Vec<String>,
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Player {
    pub id: String,
    pub name: String,
    #[serde(skip)]
    pub seen: u64,
}

#[derive(Debug)]
pub struct Session {
    pub id: String,
    pub key: String,
    pub set: String,
    pub mode: String,
    pub seed: u64,
    pub started: u64,
    /// The invite, for the owner's agent to hand on (never on a guest-facing route).
    pub code: String,
    pub players: Vec<Player>,
    mail: HashMap<String, VecDeque<Value>>,
}

/// The session this sidecar hosts, if any.
static HOSTED: Mutex<Option<Session>> = Mutex::new(None);
/// The invite this sidecar's page joined with, and the player id the host gave it.
static JOINED: Mutex<Option<(Invite, String)>> = Mutex::new(None);

fn now() -> u64 {
    crate::auth::now()
}

/// Equal, in time that does not depend on where they differ.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |x, (p, q)| x | (p ^ q)) == 0
}

pub fn ok_mode(m: &str) -> bool {
    matches!(m, "coop" | "pvp" | "free")
}

fn ok_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn invite_code(i: &Invite) -> String {
    use base64::Engine;
    format!("{PREFIX}{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(i).unwrap_or_default()))
}

pub fn read_invite(code: &str) -> Result<Invite, String> {
    use base64::Engine;
    let body = code.trim().strip_prefix(PREFIX).ok_or("that is not a game invite (it starts with avatarx-play:)")?;
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body.trim_end_matches('=')).map_err(|_| "the invite is cut short or changed")?;
    let i: Invite = serde_json::from_slice(&raw).map_err(|_| "the invite is cut short or changed")?;
    if i.v != 1 || i.key.len() < 32 || i.urls.is_empty() || !ok_id(&i.session) {
        return Err("the invite is incomplete".into());
    }
    if i.urls.iter().any(|u| !u.starts_with("https://")) {
        return Err("an invite names https addresses only".into());
    }
    if let Some(p) = &i.pin {
        if p.len() != 64 || !p.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("the invite's certificate pin is not a sha256".into());
        }
    }
    Ok(i)
}

// --- host side ----------------------------------------------------------------------------------------------------

/// Start hosting on `set` (any session hosted before ends): the invite to hand a friend.
pub fn host(cfg: &crate::config::Config, data: &std::path::Path, set: &str, mode: &str, name: &str) -> Result<Value, String> {
    if !ok_mode(mode) {
        return Err("mode is coop, pvp or free".into());
    }
    if set.trim().is_empty() || set.len() > 80 {
        return Err("which room: a set id".into());
    }
    if !cfg.tls && cfg.meet_url.trim().is_empty() {
        return Err("hosting needs tls = true here, or meet_url (behind a proxy): a friend's sidecar has to reach this one".into());
    }
    let urls = crate::meet::own_urls(cfg);
    if urls.is_empty() {
        return Err("no address to give: set tls_names (the LAN address) or relay_name".into());
    }
    let id = crate::config::random_hex(6)?;
    let key = crate::config::random_hex(24)?;
    let seed = u64::from_str_radix(&crate::config::random_hex(6)?, 16).unwrap_or(1);
    let host_name = if name.trim().is_empty() { cfg.agent_name.clone() } else { name.trim().chars().take(32).collect() };
    let pin = if cfg.tls { crate::stage::cert_pin(data) } else { None };
    let inv = Invite { v: 1, host: host_name.clone(), session: id.clone(), urls, key: key.clone(), pin };
    let s = Session {
        id: id.clone(),
        key,
        set: set.trim().to_string(),
        mode: mode.to_string(),
        seed,
        started: now(),
        code: invite_code(&inv),
        players: vec![Player { id: "host".into(), name: host_name, seen: now() }],
        mail: HashMap::new(),
    };
    *HOSTED.lock().unwrap() = Some(s);
    let code = invite_code(&inv);
    let qr = crate::stage::qr_rows(&code).ok();
    Ok(json!({ "session": id, "code": code, "qr": qr, "set": set.trim(), "mode": mode, "seed": seed }))
}

pub fn end_hosted() -> bool {
    HOSTED.lock().unwrap().take().is_some()
}

/// Which session a presented key opens (the `/play/v1/…` routes).
pub fn key_ok(presented: &str) -> bool {
    HOSTED.lock().unwrap().as_ref().is_some_and(|s| same(s.key.as_bytes(), presented.as_bytes()))
}

fn prune(s: &mut Session) {
    let t = now();
    let gone: Vec<String> = s.players.iter().filter(|p| p.id != "host" && t.saturating_sub(p.seen) > GONE_SECS).map(|p| p.id.clone()).collect();
    for g in &gone {
        s.mail.remove(g);
        for q in s.mail.values_mut() {
            q.push_back(json!({ "from": g, "type": "left" }));
        }
    }
    s.players.retain(|p| !gone.contains(&p.id));
}

fn info(s: &Session) -> Value {
    json!({ "session": s.id, "set": s.set, "mode": s.mode, "seed": s.seed, "started": s.started, "players": s.players })
}

/// A guest comes in: its player id, and who else is here (each gets told).
pub fn join(name: &str) -> Result<Value, String> {
    let mut g = HOSTED.lock().unwrap();
    let s = g.as_mut().ok_or("no game is hosted here now")?;
    prune(s);
    if s.players.len() >= MAX_PLAYERS {
        return Err(format!("the game is full ({MAX_PLAYERS} players)"));
    }
    let id = format!("p{}", crate::config::random_hex(4)?);
    let nm: String = name.trim().chars().filter(|c| !c.is_control()).take(32).collect();
    let nm = if nm.is_empty() { "a friend".to_string() } else { nm };
    for q in s.mail.values_mut() {
        q.push_back(json!({ "from": id, "type": "joined", "name": nm }));
    }
    s.mail.entry("host".into()).or_default().push_back(json!({ "from": id, "type": "joined", "name": nm }));
    s.players.push(Player { id: id.clone(), name: nm, seen: now() });
    s.mail.entry(id.clone()).or_default();
    Ok(json!({ "you": id, "session": info(s) }))
}

/// A handshake message from `from` to `to` (a player id, or "all").
pub fn post(from: &str, to: &str, data: Value) -> Result<(), String> {
    let mut g = HOSTED.lock().unwrap();
    let s = g.as_mut().ok_or("no game is hosted here now")?;
    if !s.players.iter().any(|p| p.id == from) {
        return Err("not a player in this game".into());
    }
    if serde_json::to_vec(&data).map(|b| b.len()).unwrap_or(usize::MAX) > 64 * 1024 {
        return Err("a handshake message is at most 64 KiB".into());
    }
    let targets: Vec<String> = if to == "all" { s.players.iter().map(|p| p.id.clone()).filter(|p| p != from).collect() } else { vec![to.to_string()] };
    for t in targets {
        if !s.players.iter().any(|p| p.id == t) {
            return Err(format!("no player {t}"));
        }
        let q = s.mail.entry(t).or_default();
        q.push_back(json!({ "from": from, "type": "signal", "data": data }));
        while q.len() > MAILBOX {
            q.pop_front();
        }
    }
    Ok(())
}

/// What is waiting for `who` (it is taken), and the session as it stands. Asking is being here.
pub fn take(who: &str) -> Result<Value, String> {
    let mut g = HOSTED.lock().unwrap();
    let s = g.as_mut().ok_or("no game is hosted here now")?;
    prune(s);
    let p = s.players.iter_mut().find(|p| p.id == who).ok_or("not a player in this game (left, or timed out)")?;
    p.seen = now();
    let msgs: Vec<Value> = s.mail.get_mut(who).map(|q| q.drain(..).collect()).unwrap_or_default();
    Ok(json!({ "messages": msgs, "session": info(s) }))
}

/// A guest leaves.
pub fn leave(who: &str) {
    if let Some(s) = HOSTED.lock().unwrap().as_mut() {
        s.players.retain(|p| p.id != who || p.id == "host");
        s.mail.remove(who);
        for q in s.mail.values_mut() {
            q.push_back(json!({ "from": who, "type": "left" }));
        }
    }
}

/// The hosted session, for the host's own page.
pub fn hosted() -> Option<Value> {
    HOSTED.lock().unwrap().as_mut().map(|s| {
        prune(s);
        info(s)
    })
}

// --- guest side ---------------------------------------------------------------------------------------------------

fn as_guest(i: &Invite) -> crate::meet::Guest {
    crate::meet::Guest { name: "game-host".into(), agent: i.host.clone(), urls: i.urls.clone(), key: i.key.clone(), pin: i.pin.clone() }
}

fn call(i: &Invite, method: &str, path: &str, body: Option<&Value>) -> Result<Value, String> {
    let r = crate::meet::call(&as_guest(i), method, path, body, Duration::from_secs(10))?;
    r.into_json::<Value>().map_err(|e| e.to_string())
}

/// Join a friend's game from its invite: the host's answer (this page's player id, the set, who is there).
pub fn join_remote(code: &str, name: &str) -> Result<Value, String> {
    let inv = read_invite(code)?;
    let out = call(&inv, "POST", &format!("/play/v1/{}/join", inv.session), Some(&json!({ "name": name })))?;
    let you = out["you"].as_str().ok_or("the host did not give a player id")?.to_string();
    *JOINED.lock().unwrap() = Some((inv.clone(), you));
    let mut out = out;
    out["host"] = json!(inv.host);
    Ok(out)
}

fn joined() -> Result<(Invite, String), String> {
    JOINED.lock().unwrap().clone().ok_or_else(|| "not in a friend's game".to_string())
}

pub fn remote_post(to: &str, data: Value) -> Result<(), String> {
    let (inv, me) = joined()?;
    call(&inv, "POST", &format!("/play/v1/{}/signal", inv.session), Some(&json!({ "from": me, "to": to, "data": data }))).map(|_| ())
}

pub fn remote_take() -> Result<Value, String> {
    let (inv, me) = joined()?;
    call(&inv, "GET", &format!("/play/v1/{}/signal?who={me}", inv.session), None)
}

pub fn remote_leave() -> bool {
    let j = JOINED.lock().unwrap().take();
    if let Some((inv, me)) = j {
        let _ = call(&inv, "POST", &format!("/play/v1/{}/leave", inv.session), Some(&json!({ "who": me })));
        return true;
    }
    false
}

/// The hosted game's invite, for this sidecar's own agent to hand on.
pub fn hosted_code() -> Option<String> {
    HOSTED.lock().unwrap().as_ref().map(|s| s.code.clone())
}

/// The link that joins a game from this sidecar's own page (its agent hands it to its owner to tap): the invite in
/// the fragment, so no server log holds it.
pub fn join_link(cfg: &crate::config::Config, code: &str) -> Result<String, String> {
    read_invite(code)?;
    let me = crate::meet::clean_name(&cfg.agent_name);
    let page = crate::meet::page_of(cfg, &me).or_else(|| crate::meet::public_base(cfg)).ok_or("this agent's own page address is not set (meet_pages or meet_url)")?;
    Ok(format!("{}/#play={code}", page.trim_end_matches('/')))
}

/// Where this page stands: hosting, joined, or neither.
pub fn status() -> Value {
    let j = JOINED.lock().unwrap().clone();
    json!({
        "hosting": hosted(),
        "joined": j.map(|(i, me)| json!({ "host": i.host, "session": i.session, "you": me })),
    })
}

/// The id the session's routes name (`/play/v1/<id>/…`) is this sidecar's hosted session.
pub fn is_hosted(id: &str) -> bool {
    HOSTED.lock().unwrap().as_ref().is_some_and(|s| s.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invite_round_trips_and_refuses_bad_ones() {
        let i = Invite { v: 1, host: "Hostagent".into(), session: "ab12cd34ef56".into(), urls: vec!["https://host.example:8795".into()], key: "k".repeat(48), pin: None };
        assert_eq!(read_invite(&invite_code(&i)).unwrap(), i);
        assert!(read_invite("avatarx-meet:xxx").is_err());
        let mut bad = i.clone();
        bad.urls = vec!["http://host.example".into()];
        assert!(read_invite(&invite_code(&bad)).is_err());
    }

    #[test]
    fn mailbox_carries_signals_and_joins() {
        let mut g = HOSTED.lock().unwrap();
        *g = Some(Session { id: "s1".into(), key: "k".repeat(48), set: "rock-hill".into(), mode: "coop".into(), seed: 7, started: now(), code: String::new(), players: vec![Player { id: "host".into(), name: "H".into(), seen: now() }], mail: HashMap::new() });
        drop(g);
        let j = join("Friend").unwrap();
        let me = j["you"].as_str().unwrap().to_string();
        assert_eq!(j["session"]["players"].as_array().unwrap().len(), 2);
        let h = take("host").unwrap();
        assert_eq!(h["messages"][0]["type"], "joined");
        post(&me, "host", json!({ "sdp": "offer" })).unwrap();
        let h = take("host").unwrap();
        assert_eq!(h["messages"][0]["data"]["sdp"], "offer");
        assert!(post("nobody", "host", json!({})).is_err());
        for _ in 0..(MAX_PLAYERS - 2) {
            join("x").unwrap();
        }
        assert!(join("one too many").is_err());
        leave(&me);
        assert!(take(&me).is_err());
        end_hosted();
    }
}
