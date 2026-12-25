//! The HTTP side. Three kinds of route, decided by `access`, one pure function so a test can
//! check every route: public, a logged-in page session, or the agent's own key. The agent's key
//! opens only /agent/v1/*, which has no route to the password or the sessions.
//!
//! Every request gets its own thread: a chat or event stream stays open for minutes.

use crate::agent;
use crate::auth::{self, Auth};
use crate::config::{random_hex, read_key, write_private, Config};
use crate::store::{self, Avatar, Patch, Store};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const COOKIE: &str = "avatarx_session";
const MAX_JSON: u64 = 256 * 1024;
const MAX_TEXT: usize = 32 * 1024;
const MOODS_SECONDS_MAX: f64 = 60.0;
const NO_VOICE: &str = "this avatar has no voice yet: choose one in Settings";

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Access {
    Public,
    Session,
    AgentKey,
    /// The read-only key of src/stage.rs: GET, and only what it lists.
    StageKey,
    /// A meet key of src/meet.rs: a meeting host, for one guest agent. The owner's own key, made on their page.
    MeetKey,
    /// The key of the game this sidecar hosts (src/session.rs): a friend's sidecar, joining and handshaking.
    PlayKey,
}

/// Who may call this route. Anything not named here needs a session, so a new route is closed
/// until someone opens it on purpose.
pub fn access(method: &str, path: &str) -> Access {
    match (method, path) {
        ("GET", "/" | "/app.js" | "/style.css" | "/favicon.svg" | "/vr-check" | "/vrcheck.js") => Access::Public,
        ("GET", "/api/health" | "/api/status") => Access::Public,
        ("POST", "/api/login" | "/api/setup") => Access::Public,
        // The render browser's one-time link: it carries its own token, checked in render_link.
        ("GET", p) if p.starts_with("/render/") => Access::Public,
        // A short meeting invite link (/m/<token>): the token is the check, in meet_link.
        ("GET", p) if p.starts_with("/m/") => Access::Public,
        // The VR watch app opening its hidden hologram page: its own device token is the check, in watch_open.
        ("GET", p) if p.starts_with("/watch/open/") => Access::Public,
        _ if path.starts_with("/agent/v1/") => Access::AgentKey,
        ("GET", p) if p.starts_with("/stage/v1/") => Access::StageKey,
        _ if path.starts_with("/meet/v1/") => Access::MeetKey,
        _ if path.starts_with("/play/v1/") => Access::PlayKey,
        _ => Access::Session,
    }
}

struct App {
    cfg: Config,
    data: PathBuf,
    auth: Mutex<Auth>,
    store: Mutex<Store>,
    agent_key: String,
    subs: Mutex<Vec<Sender<String>>>,
    render: Mutex<Option<crate::render::Job>>,
    render_busy: Mutex<()>,
    // The places a room names that a body can stand by (#4784 596), as the open page found them: set id -> [{node, label}].
    places: Mutex<serde_json::Map<String, Value>>,
    // What the page in VR made of a walk to the owner (#4784 597), by the ask's id, for the agent's answer.
    acks: Mutex<serde_json::Map<String, Value>>,
    // Where the owner stands in VR right now (#4784 756), as the open page last said, and when.
    owner_at: Mutex<Option<(Value, std::time::Instant)>>,
}

pub fn agent_key(data: &Path) -> Result<String, String> {
    let p = data.join("agent-key");
    if let Ok(k) = std::fs::read_to_string(&p) {
        if !k.trim().is_empty() {
            return Ok(k.trim().to_string());
        }
    }
    let k = random_hex(32)?;
    write_private(&p, k.as_bytes())?;
    Ok(k)
}

pub fn serve(cfg: Config) -> Result<(), String> {
    let _ = CSP.set(crate::config::csp(&cfg.puppet_origin));
    agent::kind(&cfg)?;
    let data = cfg.data()?;
    let app = Arc::new(App {
        auth: Mutex::new(Auth::open(data.clone(), cfg.session_days)?),
        store: Mutex::new(Store::open(data.clone())?),
        agent_key: agent_key(&data)?,
        subs: Mutex::new(vec![]),
        render: Mutex::new(None),
        render_busy: Mutex::new(()),
        places: Mutex::new(serde_json::Map::new()),
        acks: Mutex::new(serde_json::Map::new()),
        owner_at: Mutex::new(None),
        data,
        cfg,
    });
    let server = if app.cfg.tls {
        let (certificate, private_key) = tls_files(&app.data, &app.cfg)?;
        tiny_http::Server::https(&app.cfg.bind, tiny_http::SslConfig { certificate, private_key })
    } else {
        if !is_loopback_bind(&app.cfg.bind) {
            return Err(format!("{} is not loopback: set tls = true (the password crosses the network, and a browser refuses the microphone on plain http)", app.cfg.bind));
        }
        tiny_http::Server::http(&app.cfg.bind)
    }
    .map_err(|e| format!("{}: {e}", app.cfg.bind))?;
    let scheme = if app.cfg.tls { "https" } else { "http" };
    println!("avatarx {VERSION} on {scheme}://{}", app.cfg.bind);
    // The owner's own certificate on a second LAN address (lan_cert_bind): his name opens with no warning.
    if app.cfg.tls && !app.cfg.lan_cert_bind.is_empty() {
        let (c, k) = (app.data.join("lan-cert.pem"), app.data.join("lan-key.pem"));
        match (std::fs::read(&c), std::fs::read(&k)) {
            (Ok(certificate), Ok(private_key)) => match tiny_http::Server::https(&app.cfg.lan_cert_bind, tiny_http::SslConfig { certificate, private_key }) {
                Ok(s) => {
                    log("own certificate", &format!("served on {}", app.cfg.lan_cert_bind));
                    let app = app.clone();
                    std::thread::spawn(move || {
                        for req in s.incoming_requests() {
                            let app = app.clone();
                            std::thread::spawn(move || handle(&app, req));
                        }
                    });
                }
                Err(e) => log("own certificate unusable", &e.to_string()),
            },
            _ => log("own certificate missing", "lan-cert.pem and lan-key.pem in the data directory"),
        }
    }
    if !app.cfg.relay.is_empty() {
        if !app.cfg.tls {
            return Err("relay needs tls = true".into());
        }
        let port = app.cfg.bind.rsplit(':').next().unwrap_or("8795");
        let mut local = format!("127.0.0.1:{port}");
        // With a real certificate for the relay name, the relay gets its own loopback listener that serves it:
        // the LAN address keeps the self-signed one, so invites pinned to it still work.
        if crate::acme::wanted(&app.cfg).is_some() {
            let (c, k) = crate::acme::files(&app.data);
            if let (Ok(certificate), Ok(private_key)) = (std::fs::read(&c), std::fs::read(&k)) {
                match tiny_http::Server::https("127.0.0.1:0", tiny_http::SslConfig { certificate, private_key }) {
                    Ok(s) => {
                        if let Some(a) = s.server_addr().to_ip() {
                            local = a.to_string();
                            let app = app.clone();
                            std::thread::spawn(move || {
                                for req in s.incoming_requests() {
                                    let app = app.clone();
                                    std::thread::spawn(move || handle(&app, req));
                                }
                            });
                            log("relay certificate", "real");
                        }
                    }
                    Err(e) => log("relay certificate unusable", &e.to_string()),
                }
            }
            // A new certificate is loaded by starting again: systemd's Restart=on-failure brings the server back.
            crate::acme::keep_current(app.cfg.clone(), app.data.clone(), || {
                eprintln!("avatarx: restarting to serve the new certificate");
                std::process::exit(75)
            });
        }
        crate::relay::tunnel_forever(app.cfg.relay.clone(), app.cfg.relay_name.clone(), app.cfg.relay_secret_file.clone(), local);
    }
    {
        let app = app.clone();
        crate::rooms::keep(app.data.clone(), move || app.store.lock().unwrap().state.background.clone());
    }
    // No video is being made as the server starts: whatever is in videos/ was left by one cut short.
    {
        let (n, bytes) = crate::render::sweep_videos(&app.data.join("videos"), std::time::Duration::ZERO);
        if n > 0 || bytes > 0 {
            log("videos swept", &format!("{n} left by unfinished videos, {} MB freed", bytes / 1_048_576));
        }
    }
    for req in server.incoming_requests() {
        let app = app.clone();
        std::thread::spawn(move || handle(&app, req));
    }
    Ok(())
}

fn is_loopback_bind(bind: &str) -> bool {
    bind.starts_with("127.") || bind.starts_with("localhost:") || bind.starts_with("[::1]")
}

/// A self-signed certificate, made once. The browser warns once; the traffic is encrypted.
fn tls_files(data: &Path, cfg: &Config) -> Result<(Vec<u8>, Vec<u8>), String> {
    let (c, k) = (data.join("tls-cert.pem"), data.join("tls-key.pem"));
    if !c.exists() || !k.exists() {
        let mut names = vec!["localhost".to_string(), "127.0.0.1".to_string()];
        names.extend(cfg.tls_names.iter().cloned());
        let made = rcgen::generate_simple_self_signed(names).map_err(|e| e.to_string())?;
        write_private(&c, made.cert.pem().as_bytes())?;
        write_private(&k, made.key_pair.serialize_pem().as_bytes())?;
    }
    Ok((std::fs::read(&c).map_err(|e| e.to_string())?, std::fs::read(&k).map_err(|e| e.to_string())?))
}

// --- what it logs -----------------------------------------------------------

/// One line for the system journal, which already rotates and caps its size. Events, timings and
/// status codes only: never a password, a token, a key, or anything anyone said.
fn log(event: &str, detail: &str) {
    eprintln!("avatarx: {event}{}{detail}", if detail.is_empty() { "" } else { " " });
}

// --- request helpers -------------------------------------------------------

fn header(req: &tiny_http::Request, name: &str) -> Option<String> {
    req.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str().to_string())
}

fn cookie_token(req: &tiny_http::Request) -> Option<String> {
    let c = header(req, "cookie")?;
    c.split(';').filter_map(|p| p.trim().strip_prefix(&format!("{COOKIE}="))).next().map(String::from)
}

fn ip(app: &App, req: &tiny_http::Request) -> String {
    let peer = req.remote_addr().map(|a| a.ip());
    // Behind a reverse proxy on this machine (a Caddy in front) every visitor arrives from loopback, so
    // the proxy's X-Forwarded-For names them; its last entry is the one the proxy itself wrote. Only
    // from loopback: a LAN caller could write the header itself. (With a relay, visitors also arrive
    // from loopback but their own headers pass through untouched, so relay setups never read it.)
    if app.cfg.relay.is_empty() && peer.map(|p| p.is_loopback()).unwrap_or(false) {
        if let Some(v) = header(req, "x-forwarded-for").and_then(|h| forwarded_last(&h)) {
            return v;
        }
    }
    peer.map(|p| p.to_string()).unwrap_or_default()
}

fn forwarded_last(h: &str) -> Option<String> {
    h.rsplit(',').next().map(str::trim).filter(|v| v.parse::<std::net::IpAddr>().is_ok()).map(String::from)
}

/// Sitting at this machine. With a relay, visitors from anywhere arrive through a local connection,
/// so nothing may ever count as local: the first password is set with `avatarx password` instead.
fn is_local(app: &App, req: &tiny_http::Request) -> bool {
    app.cfg.relay.is_empty()
        && req.remote_addr().map(|a| a.ip().is_loopback()).unwrap_or(false)
        && header(req, "x-forwarded-for").is_none()
}

/// A browser sends Origin on any write from a page; it must be this very host. With the
/// SameSite=Strict cookie this closes cross-site writes.
fn same_origin(req: &tiny_http::Request) -> bool {
    let Some(origin) = header(req, "origin") else { return true };
    let Some(host) = header(req, "host") else { return false };
    origin.split_once("://").map(|(_, h)| h == host).unwrap_or(false)
}

pub fn eq_ct(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

fn read_json(req: &mut tiny_http::Request) -> Result<Value, String> {
    read_json_max(req, MAX_JSON)
}

/// A JSON body up to `max` bytes; past it, refused as too big (not cut and misread as broken JSON).
fn read_json_max(req: &mut tiny_http::Request, max: u64) -> Result<Value, String> {
    let mut s = String::new();
    req.as_reader().take(max + 1).read_to_string(&mut s).map_err(|e| e.to_string())?;
    if s.len() as u64 > max {
        return Err(format!("too big: at most {} KB", max / 1024));
    }
    if s.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(&s).map_err(|e| format!("bad JSON: {e}"))
}

fn h(k: &str, v: &str) -> tiny_http::Header {
    tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).expect("valid header")
}

/// Set once at start from the config (the puppet store's origin): see config::csp.
pub static CSP: std::sync::OnceLock<String> = std::sync::OnceLock::new();

fn with_security<R: Read>(r: tiny_http::Response<R>) -> tiny_http::Response<R> {
    r.with_header(h("Content-Security-Policy", CSP.get_or_init(|| crate::config::csp("https://botsandborgs.com"))))
        .with_header(h("X-Content-Type-Options", "nosniff"))
        .with_header(h("Referrer-Policy", "no-referrer"))
        .with_header(h("Permissions-Policy", "microphone=(self)"))
}

fn send_bytes(req: tiny_http::Request, status: u16, body: Vec<u8>, ct: &str) {
    let r = with_security(tiny_http::Response::from_data(body)).with_status_code(status).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", "no-store"));
    let _ = req.respond(r);
}

fn send(req: tiny_http::Request, status: u16, body: Value) {
    send_with(req, status, body, None)
}

fn send_with(req: tiny_http::Request, status: u16, body: Value, cookie: Option<String>) {
    let mut r = with_security(tiny_http::Response::from_string(body.to_string()))
        .with_status_code(status)
        .with_header(h("Content-Type", "application/json"))
        .with_header(h("Cache-Control", "no-store"));
    if let Some(c) = cookie {
        r = r.with_header(h("Set-Cookie", &c));
    }
    let _ = req.respond(r);
}

fn err(req: tiny_http::Request, status: u16, msg: &str) {
    send(req, status, json!({ "error": msg }))
}

fn session_cookie(cfg: &Config, token: &str, max_age: u64) -> String {
    let secure = if cfg.tls { "; Secure" } else { "" };
    format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}")
}

fn broadcast(app: &App, event: Value) {
    let line = event.to_string();
    app.subs.lock().unwrap().retain(|s| s.send(line.clone()).is_ok());
}

fn public_state(app: &App) -> Value {
    let st = app.store.lock().unwrap();
    let mut v = serde_json::to_value(&st.state).unwrap_or_default();
    v["voice"] = json!(st.voice(&app.cfg.realtime_voice));
    v["voices"] = json!(store::VOICES.iter().map(|(n, g)| json!({ "name": n, "sounds": g })).collect::<Vec<_>>());
    v.as_object_mut().map(|o| o.remove("chat_session"));
    v["places"] = app.places.lock().unwrap().get(&st.state.background).cloned().unwrap_or_else(|| json!([]));
    v["owner_at"] = owner_at(app);
    let mut bgs: Vec<String> = store::BACKGROUNDS.iter().map(|b| b.to_string()).collect();
    let custom = store::custom_backgrounds(&app.data);
    bgs.extend(custom.iter().cloned());
    let sets = store::sets(&app.data);
    bgs.extend(sets.iter().filter_map(|s| s["id"].as_str().map(String::from)));
    v["sets"] = json!(sets);
    v["kits"] = json!(store::kits(&app.data));
    // The rooms the page makes new each time (the dungeon, the starship, the haunted house, the forest): named too.
    bgs.extend(store::GENERATED.iter().map(|b| b.to_string()));
    v["backgrounds"] = json!(bgs);
    v["custom_backgrounds"] = json!(custom);
    v["moods"] = json!(store::MOODS);
    v["gestures"] = json!(store::GESTURES);
    v["animations"] = json!(store::animations(&app.data));
    v["tempo"] = crate::stage::tempos(&app.data);
    v["fitted_animations"] = json!(store::fitted_clips(&app.data));
    // The carry clips fitted to the body showing (its own file or its character's): the page's idle while a gun is
    // worn and not in use (BnB #3910 8945).
    let fitted: Vec<String> = st.state.active.as_ref().and_then(|id| st.state.avatars.iter().find(|a| &a.id == id))
        .map(|a| store::fitted_names(&app.data, a, &st.state.avatars)).unwrap_or_default();
    // A weapon with a shield also has its own idle (#4784 661: the shield hanging relaxed at the side when idle).
    // A gun with no carry clip has its standing idle for it (the Barrett, BnB #3910 9234); the page takes the carry first.
    let carries: Vec<String> = fitted.iter().filter(|n| n.starts_with("weapon-") && (n.ends_with("-standing-carry") || n.ends_with("-standing-idle"))).cloned().collect();
    v["carry_clips"] = json!(carries);
    // A worn gun's own talk loops fitted to this body (weapon-<item>-standing-talk-loop, -2, -3; #4784 602), and its
    // aim-talk and fire-talk loops for talking with the gun up (#4784 719, 728: <stance>-aim-talk-loop, -fire-talk-loop).
    let talks: Vec<String> = fitted.iter().filter(|n| n.starts_with("weapon-") && n.contains("-talk-loop")).cloned().collect();
    v["weapon_talk_clips"] = json!(talks);
    v["agent_name"] = json!(app.cfg.agent_name);
    v["props"] = json!(store::props(&app.data));
    v["npcs"] = json!(store::npcs(&app.data));
    v["xp"] = store::xp(&app.data);
    // What each audience sees now, with the fallbacks applied (roles holds only what is assigned).
    v["role_avatars"] = json!(store::ROLES.iter().map(|r| (r.to_string(), json!(st.role_avatar(r)))).collect::<serde_json::Map<_, _>>());
    v
}

// --- routing ---------------------------------------------------------------

// Is someone talking with the agent here? A deploy that restarts this server or the agent cut off every turn under
// way: on the 2026-12-03 tour, 13 restarts in 90 minutes dropped the owner's asks and he repeated himself. /api/health
// gives the asks in flight and the seconds since the last talk, chat, voice or page note, and the install scripts
// wait for quiet.
static ASKS: AtomicUsize = AtomicUsize::new(0);
static LAST_TALK: AtomicU64 = AtomicU64::new(0);

/// An ask, chat turn or voice call (held while it runs), or a page note (marks the moment only).
fn talk_route(method: &str, path: &str) -> Option<bool> {
    if method != "POST" {
        return None;
    }
    match path {
        "/api/ask" | "/api/chat" | "/meet/v1/ask" => Some(true),
        p if p.starts_with("/api/meet/") && p.ends_with("/ask") => Some(true),
        "/api/voice/session" | "/api/voice/transcribe" | "/meet/v1/voice" | "/api/client-log" | "/api/gesture" => Some(false),
        _ => None,
    }
}

struct Talking(bool);
impl Talking {
    fn start(method: &str, path: &str) -> Option<Talking> {
        let held = talk_route(method, path)?;
        LAST_TALK.store(crate::auth::now(), Ordering::Relaxed);
        if held {
            ASKS.fetch_add(1, Ordering::Relaxed);
        }
        Some(Talking(held))
    }
}
impl Drop for Talking {
    fn drop(&mut self) {
        LAST_TALK.store(crate::auth::now(), Ordering::Relaxed);
        if self.0 {
            ASKS.fetch_sub(1, Ordering::Relaxed);
        }
    }
}

fn busy() -> Value {
    let last = LAST_TALK.load(Ordering::Relaxed);
    let quiet = (last > 0).then(|| (crate::auth::now()).saturating_sub(last));
    json!({ "asks": ASKS.load(Ordering::Relaxed), "quiet_s": quiet })
}

fn handle(app: &App, req: tiny_http::Request) {
    app.auth.lock().unwrap().refresh();
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("").to_string();
    let method = req.method().as_str().to_string();
    let mut session_id = None;
    let mut stage_for = String::new();
    let mut meet_for = String::new();
    match access(&method, &path) {
        Access::Public => {}
        Access::Session => {
            session_id = cookie_token(&req).and_then(|t| app.auth.lock().unwrap().check(&t));
            if session_id.is_none() {
                return err(req, 401, "log in first");
            }
            if method != "GET" && !same_origin(&req) {
                return err(req, 403, "that came from another site");
            }
        }
        Access::AgentKey => {
            let ok = header(&req, "authorization")
                .and_then(|a| a.strip_prefix("Bearer ").map(String::from))
                .map(|k| eq_ct(&k, &app.agent_key))
                .unwrap_or(false);
            if !ok {
                return err(req, 401, "missing or invalid agent key");
            }
        }
        Access::StageKey => {
            if crate::stage::keys(&app.data).is_empty() {
                return err(req, 404, "the stage is closed here (avatarx stage-key opens it)");
            }
            match header(&req, "authorization").and_then(|a| a.strip_prefix("Bearer ").map(String::from)).and_then(|k| crate::stage::who(&app.data, &k)) {
                Some(n) => stage_for = n,
                None => return err(req, 401, "missing or invalid stage key"),
            }
        }
        Access::PlayKey => {
            if !header(&req, "authorization").and_then(|a| a.strip_prefix("Bearer ").map(String::from)).is_some_and(|k| crate::session::key_ok(&k)) {
                return err(req, 401, "missing or invalid game key");
            }
        }
        Access::MeetKey => {
            match header(&req, "authorization").and_then(|a| a.strip_prefix("Bearer ").map(String::from)).and_then(|k| crate::meet::who(&app.data, &k)) {
                Some(n) => meet_for = n,
                None => return err(req, 401, "missing or invalid meet key"),
            }
        }
    }
    let _talking = Talking::start(&method, &path);
    match (method.as_str(), path.as_str()) {
        ("GET", "/") => asset(req, include_bytes!("../web/index.html"), "text/html; charset=utf-8"),
        ("GET", "/app.js") => asset(req, include_bytes!("../web/app.js"), "text/javascript; charset=utf-8"),
        ("GET", "/style.css") => asset(req, include_bytes!("../web/style.css"), "text/css; charset=utf-8"),
        ("GET", "/favicon.svg") => asset(req, include_bytes!("../web/favicon.svg"), "image/svg+xml"),
        // The owner's wristwatch (#4784 398): Bots & Borgs' model and plain dial; the page draws the time on it.
        // CC0, "Articulated Knight Gauntlets" by Stuffin3D.com, made left-handed with a display plate (web/assets/NOTICE).
        ("GET", "/assets/gauntlet-left.glb") => asset(req, include_bytes!("../web/assets/gauntlet-left.glb"), "model/gltf-binary"),
        // CC BY, "wrist Device" and "wrist device (2)" by Dirk.z, fitted by Bots & Borgs (web/assets/NOTICE).
        ("GET", "/assets/wrist-device-left.glb") => asset(req, include_bytes!("../web/assets/wrist-device-left.glb"), "model/gltf-binary"),
        ("GET", "/assets/wrist-device-right.glb") => asset(req, include_bytes!("../web/assets/wrist-device-right.glb"), "model/gltf-binary"),
        // Basis Universal's transcoder (Apache-2.0, from three.js): KTX2 textures in the rooms (web/assets/NOTICE).
        // Its worker, alone allowed to build functions at run time (the transcoder's bindings): its own CSP, no DOM.
        ("GET", "/assets/basis/ktx2-worker.js") => {
            let r = tiny_http::Response::from_data(&include_bytes!("../web/assets/basis/ktx2-worker.js")[..])
                .with_header(h("Content-Type", "text/javascript; charset=utf-8"))
                .with_header(h("Cache-Control", "no-cache"))
                .with_header(h("X-Content-Type-Options", "nosniff"))
                .with_header(h("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'"));
            let _ = req.respond(r);
        }
        // The transcoder's wrapper: KTX2Loader fetches it (it builds a worker of its own from it, never started here).
        ("GET", "/assets/basis/basis_transcoder.js") => asset(req, b"", "text/javascript; charset=utf-8"),
        ("GET", "/assets/basis/basis_transcoder.wasm") => asset(req, include_bytes!("../web/assets/basis/basis_transcoder.wasm"), "application/wasm"),
        ("GET", "/assets/watch.glb") => asset(req, include_bytes!("../web/assets/watch.glb"), "model/gltf-binary"),
        // Desktop first-person play: the headset emulator that turns keyboard and mouse into a headset and two hands.
        ("GET", "/assets/iwer.js") => asset(req, include_bytes!("../web/assets/iwer.js"), "text/javascript; charset=utf-8"),
        ("GET", "/assets/watch-face.png") => asset(req, include_bytes!("../web/assets/watch-face.png"), "image/png"),
        // A bare VR check: is it the headset and browser, or this page? (no data, nothing but a cube)
        ("GET", "/vr-check") => asset(req, include_bytes!("../web/vrcheck.html"), "text/html; charset=utf-8"),
        ("GET", "/vrcheck.js") => asset(req, include_bytes!("../web/vrcheck.js"), "text/javascript; charset=utf-8"),
        ("GET", "/api/health") => send(req, 200, json!({ "status": "ok", "version": VERSION, "busy": busy(),
            // whether an agent is asking for problem reports (so one made on the page would be carried to the store)
            "reports": { "carrier": crate::diag::diag().lock().unwrap().carrier() } })),
        ("GET", p) if p.starts_with("/m/") => {
            let t = p.trim_start_matches("/m/").trim_end_matches('/').to_string();
            match crate::meet::resolve_link(&app.data, &t) {
                Some(link) => {
                    log("meet link opened", "");
                    let r = tiny_http::Response::from_string("").with_status_code(303).with_header(h("Location", &link)).with_header(h("Cache-Control", "no-store")).with_header(h("Referrer-Policy", "no-referrer"));
                    let _ = req.respond(r);
                }
                None => {
                    let r = tiny_http::Response::from_string("<!doctype html><meta name=viewport content=\"width=device-width\"><p style=\"font:18px sans-serif;margin:2em\">This meeting link has run out. Ask the agent for a new one.</p>")
                        .with_status_code(404).with_header(h("Content-Type", "text/html; charset=utf-8"));
                    let _ = req.respond(r);
                }
            }
        }
        ("GET", "/api/status") => status(app, req),
        ("POST", "/api/setup") => setup(app, req),
        ("POST", "/api/login") => login(app, req),
        ("POST", "/api/watch/pair") => watch_pair(app, req),
        ("GET", p) if p.starts_with("/watch/open/") => watch_open(app, req, p, &url),
        ("POST", "/api/logout") => {
            if let Some(id) = &session_id {
                let _ = app.auth.lock().unwrap().revoke(id);
            }
            let c = session_cookie(&app.cfg, "", 0);
            send_with(req, 200, json!({ "ok": true }), Some(c));
        }
        ("GET", "/api/sessions") => {
            let me = session_id.unwrap_or_default();
            let list: Vec<Value> = app.auth.lock().unwrap().list().iter()
                .map(|s| json!({ "id": s.id, "created": s.created, "last_seen": s.last_seen, "ip": s.ip, "agent": s.agent, "this": s.id == me }))
                .collect();
            send(req, 200, json!({ "sessions": list }));
        }
        ("DELETE", "/api/sessions") => {
            let r = app.auth.lock().unwrap().revoke_all();
            match r {
                Ok(n) => send_with(req, 200, json!({ "ended": n }), Some(session_cookie(&app.cfg, "", 0))),
                Err(e) => err(req, 500, &e),
            }
        }
        ("DELETE", p) if p.starts_with("/api/sessions/") => {
            let id = p.trim_start_matches("/api/sessions/").to_string();
            let r = app.auth.lock().unwrap().revoke(&id);
            match r {
                Ok(true) => send(req, 200, json!({ "ok": true })),
                Ok(false) => err(req, 404, "no such session"),
                Err(e) => err(req, 500, &e),
            }
        }
        ("POST", "/api/password") => change_password(app, req),
        ("GET", "/api/state") | ("GET", "/agent/v1/state") => {
            let v = public_state(app);
            send(req, 200, v)
        }
        ("PATCH", "/api/state") | ("PATCH", "/agent/v1/state") => patch_state(app, req),
        ("POST", "/agent/v1/expression") => expression(app, req),
        ("POST", "/agent/v1/gesture") | ("POST", "/api/gesture") => gesture(app, req),
        // Reload the room in place (#4784 289): the page fetches the room again and rebuilds it where you stand.
        ("POST", "/agent/v1/room/reload") | ("POST", "/api/room/reload") => {
            let room = app.store.lock().unwrap().state.background.clone();
            log("room reload", &room);
            broadcast(app, json!({ "type": "reload_room", "room": room }));
            send(req, 200, json!({ "ok": true, "room": room, "pages": app.subs.lock().unwrap().len() }))
        }
        // Reset on the owner's ask (#4784 341): "owner" stands him up and puts him back where he comes into the room,
        // facing the agent; "room" puts everything away and rebuilds the room; "both".
        ("POST", "/agent/v1/reset") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let what = match v["what"].as_str().unwrap_or("owner") { "room" => "room", "both" | "all" => "both", _ => "owner" };
            let room = app.store.lock().unwrap().state.background.clone();
            log("reset", what);
            broadcast(app, json!({ "type": "reset", "what": what }));
            let pages = app.subs.lock().unwrap().len();
            let said = match what {
                "room" => "the room: everything put away and the room rebuilt",
                "both" => "the room (everything put away, rebuilt) and the owner (stood up, back at the room's way in, facing you)",
                _ => "the owner: stood up and back at the room's way in, facing you",
            };
            send(req, 200, json!({ "ok": pages > 0, "reset": said, "room": room, "pages": pages }))
        }
        ("POST", "/agent/v1/use") => room_use(app, req),
        // The agent's size in VR, on his ask (#4784 613): the open pages set it (it is kept per browser).
        ("POST", "/agent/v1/vr-size") => {
            let mut req = req;
            match read_json(&mut req) {
                Ok(v) => {
                    let size = v["size"].as_f64().unwrap_or(0.0);
                    if ![0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0].contains(&size) {
                        return err(req, 400, "size is one of 0.5, 0.75, 1, 1.25, 1.5, 2, 3 (times his height)");
                    }
                    if app.subs.lock().unwrap().is_empty() {
                        return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR)");
                    }
                    log("vr size", &size.to_string());
                    broadcast(app, json!({ "type": "vr_size", "size": size }));
                    send(req, 200, json!({ "ok": true, "size": size }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/api/use-ack") => {
            let mut req = req;
            match read_json(&mut req) {
                Ok(v) => {
                    if let Some(ask) = v["ask"].as_str().filter(|a| a.len() <= 40) {
                        let mut acks = app.acks.lock().unwrap();
                        if acks.len() > 50 { acks.clear(); }
                        acks.insert(ask.to_string(), json!({ "ok": v["ok"].as_bool().unwrap_or(false), "note": v["note"].as_str().unwrap_or("").chars().take(200).collect::<String>() }));
                    }
                    send(req, 200, json!({ "ok": true }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        // Where he stands in VR, from the page, about once a second while he moves (#4784 756).
        ("POST", "/api/owner-at") => {
            let mut req = req;
            match read_json(&mut req) {
                Ok(v) => {
                    *app.owner_at.lock().unwrap() = owner_at_clean(&v).map(|c| (c, std::time::Instant::now()));
                    send(req, 200, json!({ "ok": true }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/api/places") => {
            let mut req = req;
            match read_json(&mut req) {
                Ok(v) => {
                    let set = v["set"].as_str().unwrap_or("").to_string();
                    let list: Vec<Value> = v["places"].as_array().cloned().unwrap_or_default().into_iter()
                        .filter(|p| p["node"].is_string()).take(80)
                        .map(|p| json!({ "node": p["node"], "label": p["label"].as_str().unwrap_or(p["node"].as_str().unwrap_or("")) })).collect();
                    if !set.is_empty() { app.places.lock().unwrap().insert(set, json!(list)); }
                    send(req, 200, json!({ "ok": true }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/agent/v1/card") => weapon_card(req),
        ("POST", "/agent/v1/wear") | ("POST", "/api/wear") => wear(app, req),
        ("POST", "/agent/v1/backpack") | ("POST", "/api/backpack") => backpack(app, req),
        ("POST", "/agent/v1/grab") | ("POST", "/api/grab") => grab(app, req),
        ("POST", "/api/held") => held(app, req),
        // Captures (#4784 165-170): the page keeps photos and videos; the agent lists, fetches, deletes and asks.
        // Laser spots (2026-12-06): where the owner's laser rests; the agent reads them and has them refined.
        ("POST", "/api/spots") => spot_add(app, req),
        // His points for the page to aim at (#4784 847): one made on his headset's page is not in another page's memory.
        // A store vehicle's figures by its def, when its item came without them (store.rs vehicle_def).
        ("GET", p) if p.starts_with("/api/item-vehicle/") => match crate::store::vehicle_def(&p["/api/item-vehicle/".len()..]) {
            Ok(v) => send(req, 200, json!({ "vehicle": v })),
            Err(e) => send(req, 404, json!({ "error": e })),
        },
        ("GET", "/api/spots") => send(req, 200, json!({ "spots": crate::spots::list(&app.data).into_iter().rev().take(60).rev().collect::<Vec<_>>() })),
        ("POST", "/api/point-answer") => point_answer(req),
        // Store games (Bots & Borgs 0.101.0, Scrapyard Holdout): the page plays, the agent talks to the store (game.rs).
        ("GET", "/api/game") => send(req, 200, crate::game::games().lock().unwrap().view()),
        // The agent presses Play (or End) on the owner's open page (the owner asked it in chat: "let's play the game").
        ("POST", "/agent/v1/game/play") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let action = match v["action"].as_str().unwrap_or("play") { "end" => "end", _ => "play" };
            let pages = app.subs.lock().unwrap().len();
            if pages == 0 {
                return err(req, 409, "no page is open to play on: the owner opens the AvatarX page (or its VR view) first, then asks again");
            }
            broadcast(app, json!({ "type": "game_cmd", "action": action }));
            log("game", &format!("agent pressed {action}"));
            send(req, 200, json!({ "ok": true, "action": action, "pages": pages, "game": crate::game::games().lock().unwrap().view()["state"] }))
        }
        ("POST", "/api/game/start") | ("POST", "/api/game/join") | ("POST", "/api/game/events") | ("POST", "/api/game/end")
        | ("POST", "/agent/v1/game") | ("POST", "/agent/v1/game/acks") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let mut g = crate::game::games().lock().unwrap();
            let r = match path.as_str() {
                "/api/game/start" => g.start(&v),
                "/api/game/join" => g.join(&v),
                "/api/game/events" => g.add_events(&v).map(|n| json!({ "added": n, "held": g.view()["held"], "acks": g.view()["acks"] })),
                "/api/game/end" => g.end(),
                "/agent/v1/game" => g.answer(&v),
                _ => g.set_acks(&v),
            };
            let view = g.view();
            drop(g);
            match r {
                Ok(out) => {
                    // events are the page's own (no echo); acks come every second (no log line each)
                    if !path.ends_with("/events") && !path.ends_with("/acks") {
                        // The store's own refusal, when it refused (#4784 515: neither was in the log). Its text is the
                        // store's, never anything anyone said.
                        let why = [("error", "refused"), ("join_error", "join refused")].iter()
                            .find_map(|(k, l)| view[*k].as_str().filter(|_| path.ends_with("/agent/v1/game")).map(|e| format!(" ({l}: {})", e.chars().take(200).collect::<String>())))
                            .unwrap_or_default();
                        log("game", &format!("{} -> {}{why}", path.rsplit('/').next().unwrap_or(""), view["state"].as_str().unwrap_or("")));
                    }
                    if !path.ends_with("/events") {
                        broadcast(app, json!({ "type": "game", "game": view }));
                    }
                    send(req, 200, out)
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("GET", "/agent/v1/game") => send(req, 200, crate::game::games().lock().unwrap().for_agent()),
        ("GET", "/agent/v1/game/events") => {
            let after = query_param(&url, "after").and_then(|a| a.parse().ok()).unwrap_or(0);
            send(req, 200, crate::game::games().lock().unwrap().events_after(after))
        }
        // The owner's wristwatch (#4784 405): its settings and its notifications.
        ("GET", "/api/watch") => send(req, 200, json!({ "settings": crate::notices::settings(&app.data), "notices": crate::notices::list(&app.data).into_iter().take(20).collect::<Vec<_>>(), "unread": crate::notices::unread(&app.data) })),
        ("PATCH", "/api/watch") => {
            let mut req = req;
            match read_json(&mut req).and_then(|v| crate::notices::set(&app.data, &v)) {
                Ok(s) => { broadcast(app, json!({ "type": "watch", "settings": s })); send(req, 200, s) }
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/api/notices/read") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let ids: Vec<String> = v["ids"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
            match crate::notices::read_all(&app.data, &ids) {
                Ok(n) => send(req, 200, json!({ "read": n, "unread": crate::notices::unread(&app.data) })),
                Err(e) => err(req, 500, &e),
            }
        }
        // The agent's read of the owner's watch (#4784 430): each note, read or not, and the unread count, so it knows
        // whether to send again, wait, or stop.
        ("GET", "/agent/v1/notices") => send(req, 200, json!({ "notices": crate::notices::list(&app.data).into_iter().take(30).collect::<Vec<_>>(), "unread": crate::notices::unread(&app.data) })),
        ("POST", "/api/notices/delete") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let ids: Vec<String> = v["ids"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
            match crate::notices::delete(&app.data, &ids) {
                Ok(n) => send(req, 200, json!({ "deleted": n, "unread": crate::notices::unread(&app.data) })),
                Err(e) => err(req, 500, &e),
            }
        }
        ("POST", "/api/notices") | ("POST", "/agent/v1/notify") => {
            let agent = path.starts_with("/agent/");
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let from = v["from"].as_str().map(String::from).unwrap_or_else(|| if agent { "agent".into() } else { "AvatarX".into() });
            match crate::notices::add(&app.data, v["kind"].as_str().unwrap_or(if agent { "message" } else { "alert" }), v["text"].as_str().unwrap_or(""), &from) {
                Ok(n) => {
                    log("notice", &format!("{} ({} chars)", n["kind"].as_str().unwrap_or(""), n["text"].as_str().map(|t| t.chars().count()).unwrap_or(0)));  // never what it says
                    let unread = crate::notices::unread(&app.data);
                    broadcast(app, json!({ "type": "notice", "notice": n, "unread": unread }));
                    let mut out = n;
                    out["unread"] = json!(unread);
                    send(req, 200, out)
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/agent/v1/point") => agent_point(app, req),
        ("POST", "/agent/v1/vehicle") => agent_vehicle(app, req),
        // Rooms been in (#4784 335/338): time and visits per room, and the owner's favourites.
        ("GET", "/agent/v1/rooms") => send(req, 200, rooms_report(app)),
        ("POST", "/agent/v1/rooms/favourite") => rooms_favourite(app, req),
        ("GET", "/agent/v1/spots") => send(req, 200, json!({ "spots": crate::spots::list(&app.data) })),
        ("GET", p) if p.starts_with("/agent/v1/spots/") => match crate::spots::get(&app.data, p.trim_start_matches("/agent/v1/spots/")) {
            Some(s) => send(req, 200, s),
            None => err(req, 404, "no such spot (the last 40 are kept)"),
        },
        ("PATCH", p) if p.starts_with("/agent/v1/spots/") => {
            let id = p.trim_start_matches("/agent/v1/spots/").to_string();
            spot_patch(app, req, &id)
        }
        ("POST", "/api/captures") => capture_upload(app, req, &url),
        ("GET", "/agent/v1/pictures") | ("GET", "/api/pictures") => pictures_list(app, req, &url),
        ("POST" | "DELETE", "/agent/v1/pictures") | ("POST" | "DELETE", "/api/pictures") => pictures_set(app, req, &url),
        ("POST" | "DELETE", "/agent/v1/face") => face_set(app, req, false),
        // The patch the agent chose for what it wears (#4784 806): POST the image, DELETE takes it off.
        ("POST" | "DELETE", "/agent/v1/patch") => face_set(app, req, true),
        ("GET", p) if p.starts_with("/api/pictures/") => picture_file(app, req, p, session_id.as_deref()),
        // A menu picture (a store item's, drawn once by a page out of VR and kept here for every browser and every
        // session: drawn in VR they froze his headset each time he opened a menu, #4784 1014/1015).
        ("GET", p) if p.starts_with("/api/thumbs/") => match thumb_path(&app.data, &p["/api/thumbs/".len()..]) {
            Some(f) => match std::fs::read(&f) { Ok(b) => send_bytes(req, 200, b, "image/webp"), Err(_) => err(req, 404, "no picture") },
            None => err(req, 400, "bad key"),
        },
        ("PUT", p) if p.starts_with("/api/thumbs/") => match thumb_path(&app.data, &p["/api/thumbs/".len()..]) {
            Some(f) => {
                let mut req = req;
                let mut buf = Vec::new();
                if req.as_reader().take(MAX_THUMB + 1).read_to_end(&mut buf).is_err() || buf.len() as u64 > MAX_THUMB || buf.len() < 12 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WEBP" {
                    err(req, 400, "a webp under 256 KB")
                } else {
                    let _ = std::fs::create_dir_all(f.parent().unwrap());
                    let tmp = f.with_extension("tmp");
                    match std::fs::write(&tmp, &buf).and_then(|_| std::fs::rename(&tmp, &f)) { Ok(_) => send(req, 200, json!({ "ok": true })), Err(e) => err(req, 500, &e.to_string()) }
                }
            }
            None => err(req, 400, "bad key"),
        },
        ("GET", "/api/captures") | ("GET", "/agent/v1/captures") => send(req, 200, json!({ "captures": crate::captures::list(&app.data) })),
        ("POST", "/agent/v1/capture") => capture_ask(app, req),
        ("GET", p) if p.starts_with("/api/captures/") || p.starts_with("/agent/v1/captures/") => {
            let id = p.rsplit('/').next().unwrap_or("").to_string();
            match crate::captures::file(&app.data, &id).and_then(|(f, ct)| std::fs::File::open(f).ok().map(|f| (f, ct))) {
                Some((f, ct)) => {
                    // The agent fetching one (to send it on, or to look): the watch can say it went (#4784 605).
                    if p.starts_with("/agent/v1/captures/") {
                        log("capture fetched by the agent", &id);
                        broadcast(app, json!({ "type": "capture_fetched", "id": id }));
                    }
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", &ct)).with_header(h("Cache-Control", "private, max-age=86400"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such capture"),
            }
        }
        ("DELETE", p) if p.starts_with("/api/captures/") || p.starts_with("/agent/v1/captures/") => {
            if crate::captures::remove(&app.data, p.rsplit('/').next().unwrap_or("")) {
                log("capture deleted", p.rsplit('/').next().unwrap_or(""));
                broadcast(app, json!({ "type": "captures" }));
                send(req, 200, json!({ "ok": true }))
            } else {
                err(req, 404, "no such capture")
            }
        }
        ("POST", "/agent/v1/video") => video(app, req),
        ("GET", p) if p.starts_with("/render/") => render_link(app, req, p),
        ("GET", p) if p.starts_with("/api/render/") && p.ends_with("/audio") => render_audio(app, req, p),
        ("GET", p) if p.starts_with("/api/render/") => render_job(app, req, p),
        ("POST", p) if p.starts_with("/api/render/") && p.ends_with("/frame") => render_frame(app, req, p),
        ("POST", p) if p.starts_with("/api/render/") && p.ends_with("/done") => render_done(app, req, p),
        ("POST", p) if p.starts_with("/api/render/") && p.ends_with("/sound") => render_sound(app, req, p),
        ("POST", "/agent/v1/animations") | ("POST", "/api/animations") => upload_clip(app, req, &url),
        // A body's whole fitted set goes (its owner unlinked it): only by the body's sha256, never a shipped clip.
        ("DELETE", "/agent/v1/animations/fit") => match query_param(&url, "for").map(|sha| store::remove_fitted_clips(&app.data, &sha)) {
            Some(Ok(gone)) => {
                broadcast(app, json!({ "type": "clip" })); // any of them
                broadcast(app, json!({ "type": "state" }));
                send(req, 200, json!({ "removed": gone }))
            }
            Some(Err(e)) => err(req, 400, &e),
            None => err(req, 400, "for is a body's sha256"),
        },
        ("GET", p) if p.starts_with("/api/animations/") && p.ends_with("/file") => clip_file(app, req, p),
        ("DELETE", p) if p.starts_with("/api/animations/") => {
            let n = p.trim_start_matches("/api/animations/");
            let known = store::animations(&app.data).iter().any(|x| x == n);
            let Some(path) = store::clip_path(&app.data, n).filter(|_| known) else {
                return err(req, 404, "no such clip");
            };
            let _ = std::fs::remove_file(path);
            broadcast(app, json!({ "type": "clip", "name": n }));
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "ok": true }))
        }
        ("POST", "/agent/v1/props") | ("POST", "/api/props") => upload_prop(app, req, &url),
        ("GET", p) if p.starts_with("/api/props/") && p.ends_with("/file") => {
            let n = p.trim_start_matches("/api/props/").trim_end_matches("/file");
            // ?file=<build>: another build of this prop, worn by the placements that name it.
            let model = match query_file(&url) {
                Some(f) => store::prop_build(&app.data, n, &f),
                None => store::prop_model(&app.data, n),
            };
            match model.and_then(|p| std::fs::File::open(p).ok()) {
                Some(f) => {
                    let r = with_security(tiny_http::Response::from_file(f))
                        .with_header(h("Content-Type", "model/gltf-binary"))
                        .with_header(h("Cache-Control", "no-cache"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such prop"),
            }
        }
        ("GET", p) if p.starts_with("/api/props/") && p.ends_with("/fx") => {
            let n = p.trim_start_matches("/api/props/").trim_end_matches("/fx");
            match query_file(&url).and_then(|f| store::prop_fx(&app.data, n, &f)).and_then(|p| std::fs::File::open(p).ok()) {
                Some(f) => {
                    let r = with_security(tiny_http::Response::from_file(f))
                        .with_header(h("Content-Type", "model/gltf-binary"))
                        .with_header(h("Cache-Control", "private, max-age=31536000, immutable"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such effect model"),
            }
        }
        ("GET", p) if p.starts_with("/api/props/") && p.ends_with("/tex") => {
            let n = p.trim_start_matches("/api/props/").trim_end_matches("/tex");
            let f = query_file(&url);
            match f.as_deref().and_then(|f| store::prop_tex(&app.data, n, f)).and_then(|p| std::fs::File::open(p).ok()) {
                Some(file) => {
                    let ct = match f.as_deref().and_then(|f| f.rsplit_once('.')).map(|x| x.1) { Some("png") => "image/png", Some("webp") => "image/webp", _ => "image/jpeg" };
                    let r = with_security(tiny_http::Response::from_file(file))
                        .with_header(h("Content-Type", ct))
                        .with_header(h("Cache-Control", "private, max-age=31536000, immutable"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such texture"),
            }
        }
        ("GET", p) if p.starts_with("/api/props/") && p.ends_with("/sound") => {
            let n = p.trim_start_matches("/api/props/").trim_end_matches("/sound");
            match query_file(&url).and_then(|f| store::prop_sound(&app.data, n, &f)).and_then(|p| std::fs::File::open(p).ok()) {
                Some(f) => {
                    // Named by its sha256: the same name is always the same bytes.
                    let r = with_security(tiny_http::Response::from_file(f))
                        .with_header(h("Content-Type", "audio/ogg"))
                        .with_header(h("Cache-Control", "private, max-age=31536000, immutable"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such sound"),
            }
        }
        ("POST", "/agent/v1/xp") => {
            let mut req = req;
            let v = match read_json(&mut req) {
                Ok(v) => v,
                Err(e) => return err(req, 400, &e),
            };
            match store::save_xp(&app.data, &v) {
                Ok(x) => {
                    broadcast(app, json!({ "type": "state" }));
                    send(req, 200, json!({ "ok": true, "xp": x }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("DELETE", p) if p.starts_with("/api/props/") || p.starts_with("/agent/v1/props/") => {
            let n = p.trim_start_matches("/api/props/").trim_start_matches("/agent/v1/props/");
            if !store::remove_prop(&app.data, n) {
                return err(req, 404, "no such prop");
            }
            log("prop removed", n);
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "ok": true }))
        }
        // NPCs (BnB #4784 566): a pack in (the store plugin, or the owner), its model out, spawning and the attack mode.
        ("POST", "/agent/v1/npcs") | ("POST", "/api/npcs") => {
            let mut req = req;
            match store::receive_npc(&app.data, &mut req.as_reader()) {
                Ok(v) => {
                    log("npc added", v["id"].as_str().or(v["pack"].as_str()).unwrap_or(""));
                    broadcast(app, json!({ "type": "state" }));
                    send(req, 200, json!({ "npc": v }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        // An NPC's sound: /api/npcs/<id>/sounds/<file> (an Ogg, or its credits).
        ("GET", p) if p.starts_with("/api/npcs/") && p.contains("/sounds/") => {
            let rest = p.trim_start_matches("/api/npcs/");
            let (n, f) = rest.split_once("/sounds/").unwrap_or(("", ""));
            match store::npc_sound(&app.data, n, f).and_then(|p| std::fs::File::open(p).ok()) {
                Some(file) => {
                    let ct = if f.ends_with(".ogg") { "audio/ogg" } else { "text/plain; charset=utf-8" };
                    let r = with_security(tiny_http::Response::from_file(file)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", "max-age=86400"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such npc sound"),
            }
        }
        ("GET", p) if p.starts_with("/api/npcs/") && p.ends_with("/file") => {
            let n = p.trim_start_matches("/api/npcs/").trim_end_matches("/file");
            match store::npc_model(&app.data, n).and_then(|p| std::fs::File::open(p).ok()) {
                Some(f) => {
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", "model/gltf-binary")).with_header(h("Cache-Control", "no-cache"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such npc"),
            }
        }
        ("DELETE", p) if p.starts_with("/api/npcs/") || p.starts_with("/agent/v1/npcs/") => {
            let n = p.trim_start_matches("/api/npcs/").trim_start_matches("/agent/v1/npcs/");
            if !store::remove_npc(&app.data, n) {
                return err(req, 404, "no such npc");
            }
            log("npc removed", n);
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "ok": true }))
        }
        // The agent spawns some in front of him, or turns the attack mode on or off: the page does it.
        ("POST", "/agent/v1/npcs/spawn") | ("POST", "/agent/v1/npcs/attack") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let spawn = path.ends_with("/spawn");
            if spawn && !store::npcs(&app.data).iter().any(|n| n["id"] == v["id"]) {
                return err(req, 404, "no such npc on this page");
            }
            // Nobody on the page: say so (#4784 579), as use and grab do, rather than an ok to an empty room.
            if app.subs.lock().unwrap().is_empty() {
                return err(req, 409, "no page is open: the owner opens the AvatarX page or puts the headset on, then asks again");
            }
            let n = v["n"].as_u64().unwrap_or(1).clamp(1, 8);
            broadcast(app, if spawn { json!({ "type": "npc", "do": "spawn", "id": v["id"], "n": n }) } else { json!({ "type": "npc", "do": "attack", "on": v["on"].as_bool().unwrap_or(true) }) });
            send(req, 200, json!({ "ok": true }))
        }
        // The store's experiences catalogue (BnB #3910 10501, bnb-exp-catalog/1: the play modes every map may carry),
        // as the store plugin syncs it: kept whole in experiences.json; the page reads it and lists what a room supports.
        ("POST", "/agent/v1/experiences") => {
            let mut req = req;
            let v = match read_json(&mut req) { Ok(v) => v, Err(e) => return err(req, 400, &e) };
            if !v["types"].is_array() {
                return err(req, 400, "a catalogue needs types: [...] (bnb-exp-catalog/1)");
            }
            let n = v["types"].as_array().map(|t| t.len()).unwrap_or(0);
            if let Err(e) = std::fs::write(app.data.join("experiences.json"), v.to_string()) {
                return err(req, 500, &e.to_string());
            }
            log("experiences", &format!("{n} types"));
            broadcast(app, json!({ "type": "experiences" }));
            send(req, 200, json!({ "ok": true, "types": n }))
        }
        ("GET", "/agent/v1/experiences") | ("GET", "/api/experiences") => {
            let v = std::fs::read_to_string(app.data.join("experiences.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or_else(|| json!({ "types": [] }));
            send(req, 200, v)
        }
        // The play mode the owner or the agent picks for the room (attack, survival ...): the page sets it.
        ("POST", "/agent/v1/npcs/mode") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let t = v["type"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(40).collect::<String>();
            if t.is_empty() {
                return err(req, 400, "name a mode: type (attack, survival, ...)");
            }
            if app.subs.lock().unwrap().is_empty() {
                return err(req, 409, "no page is open: the owner opens the AvatarX page or puts the headset on, then asks again");
            }
            broadcast(app, json!({ "type": "npc", "do": "mode", "mode": t, "start": v["start"].as_bool().unwrap_or(false) }));
            send(req, 200, json!({ "ok": true }))
        }
        // The agent goes after an enemy on foot (its own way there), or holds where it is: the page does it.
        ("POST", "/agent/v1/npcs/hunt") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let target = v["enemy"].as_str().unwrap_or("pointed").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ' ').take(60).collect::<String>();
            if app.subs.lock().unwrap().is_empty() {
                return err(req, 409, "no page is open: the owner opens the AvatarX page or puts the headset on, then asks again");
            }
            let stop = v["stop"].as_bool().unwrap_or(false);
            broadcast(app, json!({ "type": "npc", "do": if stop { "hold" } else { "hunt" }, "enemy": target }));
            send(req, 200, json!({ "ok": true }))
        }
        // The agent puts enemies in one of his vehicles (a crew that drives round him, shooting): the page does it.
        ("POST", "/agent/v1/npcs/vehicle") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let name = v["vehicle"].as_str().unwrap_or("").to_string();
            if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return err(req, 400, "vehicle: the name of one of his vehicles");
            }
            if app.subs.lock().unwrap().is_empty() {
                return err(req, 409, "no page is open: the owner opens the AvatarX page or puts the headset on, then asks again");
            }
            let n = v["n"].as_u64().unwrap_or(1).clamp(1, 3);
            broadcast(app, json!({ "type": "npc", "do": "vehicle", "vehicle": name, "n": n }));
            send(req, 200, json!({ "ok": true }))
        }
        ("POST", "/api/npcs/kill") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match store::add_npc_kill(&app.data, &v) {
                // The farthest on record with it, for the watch (#4784 830).
                Ok(seq) => send(req, 200, json!({ "seq": seq, "longest": store::npc_longest(&app.data)["longest"] })),
                Err(e) => err(req, 500, &e),
            }
        }
        ("GET", "/api/npcs/longest") => send(req, 200, store::npc_longest(&app.data)),
        ("POST", "/api/npcs/event") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match store::add_npc_event(&app.data, &v) {
                Ok(seq) => {
                    let w = |k: &str| v[k].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(40).collect::<String>();
                    if w("kind") != "now" { log("npc", format!("{} {} {} {}", w("kind"), w("by"), w("npc"), w("weapon")).trim_end()); }
                    send(req, 200, json!({ "seq": seq }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        // The fight for the agent: what happened since `after`, the tally on each side, the enemies alive.
        ("GET", "/agent/v1/npcs/fight") => {
            let after = query_param(&url, "after").and_then(|a| a.parse().ok()).unwrap_or(0);
            send(req, 200, store::npc_fight(&app.data, after))
        }
        ("GET", "/agent/v1/npcs/kills") => {
            let after = query_param(&url, "after").and_then(|a| a.parse().ok()).unwrap_or(0);
            send(req, 200, json!({ "kills": store::npc_kills(&app.data, after), "longest": store::npc_longest(&app.data) }))
        }
        ("POST", "/api/tts") => tts(app, req),
        ("POST", "/api/client-log") => client_log(req),
        // Faults and problem reports for the store (Bots & Borgs 0.115.1): the agent carries them (diag.rs).
        ("POST", "/agent/v1/diag/take") => send(req, 200, crate::diag::diag().lock().unwrap().take()),
        ("POST", "/api/report") => {
            let mut req = req;
            let r = read_json_max(&mut req, crate::diag::REPORT_BODY_MAX).and_then(|v| crate::diag::diag().lock().unwrap().add_report(&v));
            match r {
                Ok(out) => {
                    // never its words: the id and whether a picture came with it
                    log("report", &format!("{} waits for the agent (picture: {})", out["id"].as_str().unwrap_or(""), out["image"]));
                    send(req, 200, out)
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("GET", "/agent/v1/reports") => send(req, 200, crate::diag::diag().lock().unwrap().reports()),
        ("POST", "/agent/v1/reports/done") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let r = crate::diag::diag().lock().unwrap().done(&v);
            match r {
                Ok(event) => {
                    log("report", &format!("{} {}", event["id"].as_str().unwrap_or(""), if event["ok"] == json!(true) { "sent to the store" } else { "not taken by the store" }));
                    broadcast(app, event.clone());
                    send(req, 200, json!({ "ok": true }))
                }
                Err(e) => err(req, 404, &e),
            }
        }
        ("POST", "/api/avatars") => upload(app, req, &url, false),
        ("POST", "/agent/v1/avatars") => upload(app, req, &url, true),
        ("POST", "/api/backgrounds") | ("POST", "/agent/v1/backgrounds") => upload_background(app, req, &url),
        ("GET", p) if p.starts_with("/api/backgrounds/") && p.ends_with("/file") => {
            let n = p.trim_start_matches("/api/backgrounds/").trim_end_matches("/file");
            match store::background_path(&app.data, n).and_then(|p| std::fs::File::open(&p).ok().map(|f| (p, f))) {
                Some((p, f)) => {
                    let ct = if p.extension().is_some_and(|e| e == "png") { "image/png" } else { "image/jpeg" };
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", "no-cache"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such background"),
            }
        }
        ("DELETE", p) if p.starts_with("/api/backgrounds/") => {
            let n = p.trim_start_matches("/api/backgrounds/");
            match store::background_path(&app.data, n) {
                Some(f) => {
                    let _ = std::fs::remove_file(f);
                    {
                        let mut st = app.store.lock().unwrap();
                        if st.state.background == n {
                            let _ = st.apply(store::Patch { background: Some("nebula".into()), ..Default::default() });
                        }
                    }
                    broadcast(app, json!({ "type": "state" }));
                    send(req, 200, json!({ "ok": true }))
                }
                None => err(req, 404, "no such background"),
            }
        }
        ("GET", p) if p.starts_with("/stage/v1/") => stage(app, req, p, &url, crate::stage::lent_ok(&stage_for, app.cfg.stage_lent)),
        // The owner pairs another program (Lull) from the page or the phone app: its key's pairing link and QR.
        ("POST", "/api/stage-key") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let program = v["program"].as_str().unwrap_or("lull").to_string();
            let page = crate::stage::pair_page(&app.cfg, &app.data, v["page"].as_str(), header(&req, "origin").as_deref(), header(&req, "x-forwarded-host").as_deref(), header(&req, "host").as_deref());
            let Some((page, pin)) = page else { return err(req, 400, "no address to pair with") };
            match crate::stage::pairing(&app.cfg, &app.data, &program, &page, pin.as_deref()) {
                Ok(v) => { log("stage key shown", &program); send(req, 200, v) }
                Err(e) => err(req, 400, &e),
            }
        }
        // The agent hands its owner the link in their own chat (the plugin lets only the owner's turn ask).
        ("POST", "/agent/v1/stage-key") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let program = v["program"].as_str().unwrap_or("lull").to_string();
            let page = crate::stage::pair_page(&app.cfg, &app.data, v["page"].as_str(), None, None, None).or_else(|| {
                let port = app.cfg.bind.rsplit(':').next().unwrap_or("8795");
                let host = app.cfg.tls_names.first().cloned().unwrap_or_else(|| app.cfg.bind.rsplit_once(':').map(|(h, _)| h.to_string()).unwrap_or_default());
                crate::stage::pair_page(&app.cfg, &app.data, None, None, None, Some(&format!("{host}:{port}")))
            });
            let Some((page, pin)) = page else { return err(req, 400, "no address to pair with") };
            match crate::stage::pairing(&app.cfg, &app.data, &program, &page, pin.as_deref()) {
                Ok(v) => { log("stage key given to the agent", &program); send(req, 200, v) }
                Err(e) => err(req, 400, &e),
            }
        }
        ("DELETE", "/api/stage-key") => {
            let program = query_param(&url, "program").unwrap_or_else(|| "lull".into());
            match crate::stage::drop_key(&app.data, &program) {
                Ok(()) => { log("stage key removed", &program); send(req, 200, json!({ "ok": true })) }
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/agent/v1/clip-info") => {
            let mut req = req;
            let mut text = String::new();
            let got = req.as_reader().take(1024 * 1024).read_to_string(&mut text).map_err(|e| e.to_string())
                .and_then(|_| serde_json::from_str(&text).map_err(|e| format!("bad JSON: {e}")))
                .and_then(|v| crate::stage::receive_info(&app.data, &v));
            match got {
                Ok(n) => send(req, 200, json!({ "clips": n })),
                Err(e) => err(req, 400, &e),
            }
        }
        ("POST", "/agent/v1/kits") | ("POST", "/api/kits") => {
            let mut req = req;
            let mut data = Vec::new();
            let _ = req.as_reader().take(store::MAX_SET + 1).read_to_end(&mut data);
            if data.len() as u64 > store::MAX_SET {
                return err(req, 400, "the kit is over 64 MB");
            }
            match store::receive_kit(&app.data, &data) {
                Ok(v) => {
                    log("kit added", v["kit"].as_str().unwrap_or_default());
                    broadcast(app, json!({ "type": "state" }));
                    send(req, 200, v)
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("GET", p) if p.starts_with("/api/kits/") => {
            let (id, name) = p.trim_start_matches("/api/kits/").split_once('/').unwrap_or_default();
            match store::kit_file(&app.data, id, name).and_then(|p| std::fs::File::open(p).ok()) {
                Some(f) => {
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", "model/gltf-binary")).with_header(h("Cache-Control", versioned(&req)));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such kit piece"),
            }
        }
        ("POST", "/agent/v1/sets") | ("POST", "/api/sets") => {
            let mut req = req;
            match store::receive_set(&app.data, &mut req.as_reader()) {
                Ok(v) => {
                    log("set added", v["id"].as_str().unwrap_or_default());
                    broadcast(app, json!({ "type": "state" }));
                    send(req, 200, v)
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("GET", p) if p.starts_with("/api/sets/") && p.contains("/shader/") => {
            let rest = p.trim_start_matches("/api/sets/");
            let (n, i) = rest.split_once("/shader/").unwrap_or_default();
            match i.parse::<usize>().ok().and_then(|i| store::shader_text(&app.data, n, i)) {
                Some(t) => {
                    let r = with_security(tiny_http::Response::from_string(t)).with_header(h("Content-Type", "text/plain; charset=utf-8")).with_header(h("Cache-Control", versioned(&req)));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "this set has no such shader"),
            }
        }
        ("GET", p) if p.starts_with("/api/sets/") && p.ends_with("/ambience") => {
            let n = p.trim_start_matches("/api/sets/").trim_end_matches("/ambience");
            match store::ambience_file(&app.data, n).and_then(|p| std::fs::File::open(&p).ok().map(|f| (p, f))) {
                Some((p, f)) => {
                    let ct = match p.extension().and_then(|e| e.to_str()) { Some("ogg") => "audio/ogg", Some("mp3") => "audio/mpeg", Some("m4a") => "audio/mp4", _ => "audio/wav" };
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", versioned(&req)));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "this set has no sound"),
            }
        }
        ("GET", p) if p.starts_with("/api/sets/") && p.contains("/sound-at/") => {
            let (n, i) = p.trim_start_matches("/api/sets/").split_once("/sound-at/").unwrap_or(("", ""));
            match i.parse::<usize>().ok().and_then(|i| store::placed_sound_file(&app.data, n, i)).and_then(|p| std::fs::File::open(&p).ok().map(|f| (p, f))) {
                Some((p, f)) => {
                    let ct = match p.extension().and_then(|e| e.to_str()) { Some("ogg") => "audio/ogg", Some("mp3") => "audio/mpeg", Some("m4a") => "audio/mp4", _ => "audio/wav" };
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", versioned(&req)));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "this set has no such sound"),
            }
        }
        ("GET", p) if p.starts_with("/api/sets/") && p.contains("/sound/") => {
            let (n, key) = p.trim_start_matches("/api/sets/").split_once("/sound/").unwrap_or(("", ""));
            match store::set_sound_file(&app.data, n, key).and_then(|p| std::fs::File::open(&p).ok().map(|f| (p, f))) {
                Some((p, f)) => {
                    let ct = match p.extension().and_then(|e| e.to_str()) { Some("ogg") => "audio/ogg", Some("mp3") => "audio/mpeg", Some("m4a") => "audio/mp4", _ => "audio/wav" };
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", "private, max-age=3600"));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "this set has no such sound"),
            }
        }
        ("GET", p) if p.starts_with("/api/sets/") && p.ends_with("/states") => {
            let n = p.trim_start_matches("/api/sets/").trim_end_matches("/states");
            match store::states_file(&app.data, n).and_then(|p| std::fs::File::open(p).ok()) {
                Some(f) => {
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", "model/gltf-binary")).with_header(h("Cache-Control", versioned(&req)));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no states for that set"),
            }
        }
        ("GET", p) if p.starts_with("/api/sets/") && p.ends_with("/file") => {
            let n = p.trim_start_matches("/api/sets/").trim_end_matches("/file");
            match store::set_file(&app.data, n).and_then(|p| std::fs::File::open(&p).ok().map(|f| (p, f))) {
                Some((p, f)) => {
                    let ct = match p.extension().and_then(|e| e.to_str()) { Some("glb") => "model/gltf-binary", Some("png") => "image/png", _ => "image/jpeg" };
                    let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", versioned(&req)));
                    let _ = req.respond(r);
                }
                None => err(req, 404, "no such set"),
            }
        }
        ("DELETE", p) if p.starts_with("/api/sets/") || p.starts_with("/agent/v1/sets/") => {
            let n = p.trim_start_matches("/api/sets/").trim_start_matches("/agent/v1/sets/");
            if !store::remove_set(&app.data, n) {
                return err(req, 404, "no such set");
            }
            log("set removed", n);
            {
                let mut st = app.store.lock().unwrap();
                if st.state.background == n {
                    let _ = st.apply(store::Patch { background: Some("nebula".into()), ..Default::default() });
                }
            }
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "ok": true }))
        }
        ("GET", p) if p.starts_with("/api/avatars/") && p.ends_with("/file") => avatar_file(app, req, p),
        ("GET", p) if p.starts_with("/api/avatars/") && p.ends_with("/detail") => detail_file(app, req, p, session_id.as_deref()),
        (m @ ("POST" | "DELETE"), p) if p.starts_with("/agent/v1/avatars/") && p.ends_with("/detail") => {
            let id = p.trim_start_matches("/agent/v1/avatars/").trim_end_matches("/detail").to_string();
            let mut req = req;
            let tmp = if m == "POST" {
                match store::receive_vrm(&app.data, &mut req.as_reader()) {
                    Ok((t, _)) => Some(t),
                    Err(e) => return err(req, 400, &e),
                }
            } else {
                None
            };
            match app.store.lock().unwrap().set_detail(&id, tmp.as_deref()) {
                Ok(true) => {}
                Ok(false) => return err(req, 404, "no such avatar"),
                Err(e) => return err(req, 500, &e),
            }
            log(if m == "POST" { "avatar detail added" } else { "avatar detail removed" }, &id);
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "ok": true, "avatar": id }))
        }
        ("DELETE", p) if p.starts_with("/api/avatars/") || p.starts_with("/agent/v1/avatars/") => {
            let agent = p.starts_with("/agent/v1/");
            let id = p.trim_start_matches("/api/avatars/").trim_start_matches("/agent/v1/avatars/").to_string();
            // The agent may remove a body lent through a store link (the owner unlinked it), or an older copy of one it
            // uploaded itself (Avatar::agent_may_remove); every other avatar is the owner's to remove, from a signed-in page.
            if agent {
                let st = app.store.lock().unwrap();
                if !st.state.avatars.iter().any(|a| a.id == id && a.agent_may_remove(&st.state)) {
                    return err(req, 403, "the agent removes only a lent body or an older copy of one it uploaded, never the body showing or the owner's own");
                }
            }
            let r = app.store.lock().unwrap().remove_avatar(&id);
            match r {
                Ok(true) => {
                    broadcast(app, json!({ "type": "state" }));
                    send(req, 200, json!({ "ok": true }))
                }
                Ok(false) => err(req, 404, "no such avatar"),
                Err(e) => err(req, 500, &e),
            }
        }
        ("GET", "/api/events") => events(app, req, session_id.unwrap_or_default()),
        ("GET", p) if p.starts_with("/api/puppet/rig/") => puppet_rig(app, req, p.trim_start_matches("/api/puppet/rig/")),
        ("GET", "/api/chat") => {
            let lines = app.store.lock().unwrap().chat.clone();
            send(req, 200, json!({ "lines": lines }))
        }
        ("DELETE", "/api/chat") => {
            let r = app.store.lock().unwrap().new_chat();
            match r {
                Ok(()) => send(req, 200, json!({ "ok": true })),
                Err(e) => err(req, 500, &e),
            }
        }
        ("POST", "/api/chat") => chat(app, req),
        ("POST", "/api/ask") => ask(app, req),
        ("POST", "/api/voice/session") => voice_session(app, req),
        ("POST", "/api/voice/transcribe") => transcribe_session(app, req),
        // A meeting, guest side: what the host may read and do with its meet key.
        ("GET", "/meet/v1/state") => {
            let st = app.store.lock().unwrap().state.clone();
            let voice = !app.cfg.openai_key_file.is_empty() && !app.store.lock().unwrap().voice(&app.cfg.realtime_voice).is_empty();
            send(req, 200, json!({ "agent": app.cfg.agent_name, "version": VERSION, "voice": voice, "stage": crate::stage::state(&app.data, &app.cfg.agent_name, &st, app.cfg.stage_lent) }))
        }
        // A body lent by the store shows in the owner's own meetings only with stage_lent, as on the stage; the
        // host draws it and keeps no copy (the reply says it is lent).
        ("GET", "/meet/v1/file") => {
            let p = query_param(&url, "path").unwrap_or_default();
            if !p.starts_with("/stage/v1/") || p == "/stage/v1/state" {
                return err(req, 404, "no such file");
            }
            stage(app, req, &p, &url, app.cfg.stage_lent)
        }
        ("POST", "/meet/v1/voice") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            log("meeting voice", &meet_for);
            meet_voice(app, req, &v)
        }
        ("POST", "/meet/v1/ask") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            log("meeting ask", &meet_for);
            meet_ask(app, req, &v)
        }
        // Meet keys this page gave out, and a new invite (the owner's own turn: a logged-in page).
        ("GET", "/api/meet-keys") => {
            let me = crate::meet::clean_name(&app.cfg.agent_name);
            let pages: Vec<String> = app.cfg.meet_pages.keys().map(|n| crate::meet::clean_name(n)).filter(|n| *n != me).collect();
            send(req, 200, json!({ "hosts": crate::meet::keys(&app.data).into_iter().map(|(n, _)| n).collect::<Vec<_>>(), "pages": pages }))
        }
        ("POST", "/api/meet-key") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match crate::meet::pick_host(&app.cfg, v["host"].as_str()).and_then(|h| crate::meet::invitation(&app.cfg, &app.data, &h)) {
                Ok(out) => { log("meet key shown", out["host"].as_str().unwrap_or("")); send(req, 200, out) }
                Err(e) => err(req, 400, &e),
            }
        }
        // The agent hands its owner the invite as a link to tap (the plugin lets only the owner's turn ask).
        ("POST", "/agent/v1/meet-invite") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match crate::meet::pick_host(&app.cfg, v["host"].as_str()).and_then(|h| crate::meet::invitation(&app.cfg, &app.data, &h)) {
                Ok(out) if out.get("link").is_some() => { log("meet invite given to the agent", out["host"].as_str().unwrap_or("")); send(req, 200, out) }
                Ok(out) => err(req, 400, &format!("no page is set for {} (meet_pages in config.toml)", out["host"].as_str().unwrap_or(""))),
                Err(e) => err(req, 400, &e),
            }
        }
        ("DELETE", "/api/meet-key") => {
            let host = query_param(&url, "host").unwrap_or_default();
            match crate::meet::drop_key(&app.data, &host) {
                Ok(()) => { log("meet key removed", &host); send(req, 200, json!({ "ok": true })) }
                Err(e) => err(req, 400, &e),
            }
        }
        // Shared worlds (src/session.rs): this page hosts a game or joins a friend's; the pages' WebRTC handshake goes
        // through the sidecars, the game itself page to page.
        // The agent hosts a game for its owner: the page in the room does it (it holds the game), the agent reads the
        // invite back from GET /agent/v1/play.
        ("POST", "/agent/v1/play-host") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let mode = v["mode"].as_str().unwrap_or("coop");
            if !crate::session::ok_mode(mode) { return err(req, 400, "mode is coop, pvp or free"); }
            broadcast(app, json!({ "type": "play_host", "mode": mode }));
            send(req, 200, json!({ "asked": true }))
        }
        ("GET", "/agent/v1/play") => {
            let mut st = crate::session::status();
            if let Some(c) = crate::session::hosted_code() { st["code"] = json!(c); }
            send(req, 200, st)
        }
        // A friend's game invite came to the agent: the link to tap on its owner's own page.
        ("POST", "/agent/v1/play-link") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match crate::session::join_link(&app.cfg, v["code"].as_str().unwrap_or("")) {
                Ok(link) => { let qr = crate::stage::qr_rows(&link).ok(); send(req, 200, json!({ "link": link, "qr": qr })) }
                Err(e) => err(req, 400, &e),
            }
        }
        ("GET", "/api/play") => send(req, 200, crate::session::status()),
        ("POST", "/api/play/host") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match crate::session::host(&app.cfg, &app.data, v["set"].as_str().unwrap_or(""), v["mode"].as_str().unwrap_or("coop"), v["name"].as_str().unwrap_or("")) {
                Ok(out) => { log("game hosted", out["set"].as_str().unwrap_or("")); broadcast(app, json!({ "type": "play", "what": "hosting" })); send(req, 200, out) }
                Err(e) => err(req, 400, &e),
            }
        }
        ("DELETE", "/api/play/host") => { let was = crate::session::end_hosted(); if was { log("game ended", ""); broadcast(app, json!({ "type": "play", "what": "ended" })); } send(req, 200, json!({ "ended": was })) }
        ("POST", "/api/play/join") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            match crate::session::join_remote(v["code"].as_str().unwrap_or(""), v["name"].as_str().unwrap_or("")) {
                Ok(out) => { log("joined a friend's game", out["host"].as_str().unwrap_or("")); broadcast(app, json!({ "type": "play", "what": "joined" })); send(req, 200, out) }
                Err(e) => err(req, 400, &e),
            }
        }
        ("DELETE", "/api/play/join") => { let was = crate::session::remote_leave(); if was { broadcast(app, json!({ "type": "play", "what": "left" })); } send(req, 200, json!({ "left": was })) }
        ("GET", "/api/play/signal") => {
            let r = if crate::session::hosted().is_some() { crate::session::take("host") } else { crate::session::remote_take() };
            match r { Ok(v) => send(req, 200, v), Err(e) => err(req, 409, &e) }
        }
        ("POST", "/api/play/signal") => {
            let mut req = req;
            let v = read_json_max(&mut req, 80 * 1024).unwrap_or_default();
            let to = v["to"].as_str().unwrap_or("").to_string();
            let r = if crate::session::hosted().is_some() { crate::session::post("host", &to, v["data"].clone()) } else { crate::session::remote_post(&to, v["data"].clone()) };
            match r { Ok(()) => send(req, 200, json!({ "ok": true })), Err(e) => err(req, 409, &e) }
        }
        (m, p) if p.starts_with("/play/v1/") => {
            let rest = &p["/play/v1/".len()..];
            let (id, what) = rest.split_once('/').unwrap_or((rest, ""));
            if !crate::session::is_hosted(id) {
                return err(req, 404, "no such game here (it ended)");
            }
            let mut req = req;
            match (m, what) {
                ("POST", "join") => { let v = read_json(&mut req).unwrap_or_default(); match crate::session::join(v["name"].as_str().unwrap_or("")) { Ok(o) => { log("a friend joined the game", o["you"].as_str().unwrap_or("")); send(req, 200, o) } Err(e) => err(req, 409, &e) } }
                ("POST", "signal") => { let v = read_json_max(&mut req, 80 * 1024).unwrap_or_default(); match crate::session::post(v["from"].as_str().unwrap_or(""), v["to"].as_str().unwrap_or(""), v["data"].clone()) { Ok(()) => send(req, 200, json!({ "ok": true })), Err(e) => err(req, 409, &e) } }
                ("GET", "signal") => match crate::session::take(&query_param(&url, "who").unwrap_or_default()) { Ok(v) => send(req, 200, v), Err(e) => err(req, 409, &e) },
                ("POST", "leave") => { let v = read_json(&mut req).unwrap_or_default(); crate::session::leave(v["who"].as_str().unwrap_or("")); send(req, 200, json!({ "ok": true })) }
                _ => err(req, 404, "no such game route"),
            }
        }
        // A meeting, host side: the guests, and everything the page asks of one, through this server.
        ("GET", "/api/meet/guests") => send(req, 200, json!({ "guests": crate::meet::public_list(&app.data) })),
        ("POST", "/api/meet/guests") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let inv = match crate::meet::read_invite(v["code"].as_str().unwrap_or("")) {
                Ok(i) => i,
                Err(e) => return err(req, 400, &e),
            };
            match crate::meet::add(&app.data, inv) {
                Ok(g) => {
                    log("meeting guest added", &g.name);
                    let reach = crate::meet::get_json(&g, "/meet/v1/state").map(|_| json!(true)).unwrap_or_else(|e| json!(e));
                    // Every open page hears it: the tab with the meeting on brings the guest in (the link opens a new tab).
                    broadcast(app, json!({ "type": "meet_guest", "name": g.name, "agent": g.agent }));
                    send(req, 200, json!({ "name": g.name, "agent": g.agent, "reached": reach }))
                }
                Err(e) => err(req, 400, &e),
            }
        }
        ("DELETE", p) if p.starts_with("/api/meet/guests/") => {
            let n = p.trim_start_matches("/api/meet/guests/").to_string();
            match crate::meet::remove(&app.data, &n) {
                Ok(true) => { log("meeting guest removed", &n); send(req, 200, json!({ "ok": true })) }
                Ok(false) => err(req, 404, "no such guest"),
                Err(e) => err(req, 500, &e),
            }
        }
        (m, p) if p.starts_with("/api/meet/g/") => meet_host(app, req, m, p, &url),
        _ => err(req, 404, "no such route"),
    }
}

fn asset(req: tiny_http::Request, bytes: &'static [u8], kind: &str) {
    let r = with_security(tiny_http::Response::from_data(bytes))
        .with_header(h("Content-Type", kind))
        .with_header(h("Cache-Control", "no-cache"));
    let _ = req.respond(r);
}

fn status(app: &App, req: tiny_http::Request) {
    let has = app.auth.lock().unwrap().has_password();
    let logged_in = cookie_token(&req).and_then(|t| app.auth.lock().unwrap().check(&t)).is_some();
    let body = json!({
        "agent": app.cfg.agent_name,
        "version": VERSION,
        "has_password": has,
        "can_setup": !has && is_local(app, &req),
        "logged_in": logged_in,
        "voice": !app.cfg.openai_key_file.is_empty(),
        "min_password": auth::MIN_PASSWORD,
    });
    send(req, 200, body)
}

/// The first password may be chosen in the page only from this machine itself. From anywhere
/// else, or once one is set, it is `avatarx password`.
fn setup(app: &App, mut req: tiny_http::Request) {
    if !is_local(app, &req) {
        return err(req, 403, "no password yet: on the agent's machine run hermes avatarx password (or avatarx password)");
    }
    if !same_origin(&req) {
        return err(req, 403, "that came from another site");
    }
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let pw = v["password"].as_str().unwrap_or("").to_string();
    let who = header(&req, "user-agent").unwrap_or_default();
    let cookie = {
        let mut a = app.auth.lock().unwrap();
        if a.has_password() {
            drop(a);
            return err(req, 409, "a password is already set");
        }
        if let Err(e) = a.set_password(&pw) {
            drop(a);
            return err(req, 400, &e);
        }
        a.new_session(&ip(app, &req), &who)
    };
    match cookie {
        Ok(token) => {
            let days = app.cfg.session_days * 86400;
            let c = session_cookie(&app.cfg, &token, days);
            send_with(req, 200, json!({ "ok": true }), Some(c))
        }
        Err(e) => err(req, 500, &e),
    }
}

/// The VR watch app on the owner's PC (avatarx-watch, 2026-12-11) pairs from his signed-in page: one press of Add, no
/// typing. It gets a device sign-in of its own (a year, listed and revocable with the others) by a link back to its
/// own loopback port; the token rides in the fragment, which no server sees.
fn watch_pair(app: &App, mut req: tiny_http::Request) {
    if !same_origin(&req) {
        return err(req, 403, "that came from another site");
    }
    let v = read_json(&mut req).unwrap_or_default();
    let Some(port) = v["port"].as_u64().filter(|p| (1024..65536).contains(p)) else { return err(req, 400, "port: the watch app's own, 1024-65535") };
    let page = crate::stage::pair_page(&app.cfg, &app.data, v["page"].as_str(), header(&req, "origin").as_deref(), header(&req, "x-forwarded-host").as_deref(), header(&req, "host").as_deref());
    let Some((page, pin)) = page else { return err(req, 400, "no address to pair with") };
    let peer = ip(app, &req);
    let token = match app.auth.lock().unwrap().new_login(&peer, "VR watch (avatarx-watch)", true) {
        Ok(t) => t,
        Err(e) => return err(req, 500, &e),
    };
    log("watch paired", &format!("port {port}"));
    let mut link = format!("http://127.0.0.1:{port}/paired#token={token}&page={}", crate::stage::pct(&page));
    if let Some(p) = pin {
        link.push_str(&format!("&pin={p}"));
    }
    send(req, 200, json!({ "ok": true, "link": link }))
}

/// The watch app's hidden page: its device token signs it in and it opens in hologram mode (?holo=<its port>).
fn watch_open(app: &App, req: tiny_http::Request, path: &str, url: &str) {
    let token = path.trim_start_matches("/watch/open/");
    let port = query_param(url, "holo").and_then(|p| p.parse::<u16>().ok()).filter(|p| *p >= 1024);
    let Some(port) = port else { return err(req, 400, "holo: the watch app's port") };
    if token.len() < 32 || app.auth.lock().unwrap().check(token).is_none() {
        log("watch open refused", "unknown or revoked device");
        return err(req, 401, "this watch is not paired (or was signed out): pair it again from the page");
    }
    log("watch opened", &format!("port {port}"));
    let r = tiny_http::Response::from_string("")
        .with_status_code(303)
        .with_header(h("Location", &format!("/?holo={port}{}", if query_param(url, "eyes").as_deref() == Some("2") { "&eyes=2" } else { "" })))
        .with_header(h("Set-Cookie", &session_cookie(&app.cfg, token, 365 * 86400)))
        .with_header(h("Cache-Control", "no-store"))
        .with_header(h("Referrer-Policy", "no-referrer"));
    let _ = req.respond(r);
}

fn login(app: &App, mut req: tiny_http::Request) {
    if !same_origin(&req) {
        return err(req, 403, "that came from another site");
    }
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let peer = ip(app, &req);
    let hash = {
        let mut a = app.auth.lock().unwrap();
        if let Err(wait) = a.begin_try(&peer) {
            drop(a);
            log("login locked out", &format!("wait={wait}s"));
            let msg = format!("too many tries: wait {wait} s");
            return send(req, 429, json!({ "error": msg, "retry_after": wait }));
        }
        a.hash()
    };
    let Some(hash) = hash else { return err(req, 409, "no password yet: on the agent's machine run hermes avatarx password (or avatarx password)") };
    let pw = v["password"].as_str().unwrap_or("").to_string();
    if !auth::verify_password(&pw, &hash) {
        log("login refused", &format!("from={peer}"));
        return err(req, 401, "wrong password");
    }
    log("login", &format!("from={peer} device={}", v["device"].is_string()));
    // The phone app names its device and keeps the token; a browser only ever gets the cookie.
    let device = v["device"].as_str().map(|d| d.chars().take(80).collect::<String>()).filter(|d| !d.is_empty());
    let who = device.clone().unwrap_or_else(|| header(&req, "user-agent").unwrap_or_default());
    let token = app.auth.lock().unwrap().new_login(&peer, &who, device.is_some());
    match token {
        Ok(t) => {
            let days = if device.is_some() { 365 } else { app.cfg.session_days };
            let c = session_cookie(&app.cfg, &t, days * 86400);
            let body = if device.is_some() { json!({ "ok": true, "token": t }) } else { json!({ "ok": true }) };
            send_with(req, 200, body, Some(c))
        }
        Err(e) => err(req, 500, &e),
    }
}

fn change_password(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let hash = app.auth.lock().unwrap().hash().unwrap_or_default();
    if !auth::verify_password(v["current"].as_str().unwrap_or(""), &hash) {
        return err(req, 401, "the current password is wrong");
    }
    let mut a = app.auth.lock().unwrap();
    let new = v["new"].as_str().unwrap_or("");
    if let Err(e) = a.set_password(new) {
        drop(a);
        return err(req, 400, &e);
    }
    let who = header(&req, "user-agent").unwrap_or_default();
    let t = a.new_session(&ip(app, &req), &who);
    drop(a);
    match t {
        Ok(t) => {
            let c = session_cookie(&app.cfg, &t, app.cfg.session_days * 86400);
            send_with(req, 200, json!({ "ok": true }), Some(c))
        }
        Err(e) => err(req, 500, &e),
    }
}

/// What the page says of where the owner stands, kept to its known parts: numbers and short names only.
fn owner_at_clean(v: &Value) -> Option<Value> {
    if v["in_vr"] != json!(true) {
        return None;
    }
    let num = |x: &Value| x.as_f64().filter(|f| f.is_finite() && f.abs() < 1e5).map(|f| (f * 100.0).round() / 100.0);
    let pos: Vec<f64> = v["position"].as_array()?.iter().filter_map(num).collect();
    if pos.len() != 3 {
        return None;
    }
    let name = |x: &Value| x.as_str().map(|s| s.chars().filter(|c| !c.is_control()).take(80).collect::<String>()).filter(|s| !s.is_empty());
    let mut o = json!({ "in_vr": true, "position": pos });
    for k in ["set", "seated", "near"] {
        if let Some(s) = name(&v[k]) {
            o[k] = json!(s);
        }
    }
    for k in ["facing_deg", "eye_height_m", "near_m", "from_you_m", "you_are_at_deg"] {
        if let Some(n) = num(&v[k]) {
            o[k] = json!(n);
        }
    }
    // On the screen in first person (FPS mode), not in a headset: the same room and place, a keyboard and mouse.
    if v["screen"] == json!(true) {
        o["screen"] = json!(true);
    }
    if let Some(a) = v["you_at"].as_array().map(|a| a.iter().filter_map(num).collect::<Vec<_>>()).filter(|a| a.len() == 3) {
        o["you_at"] = json!(a);
    }
    Some(o)
}

/// Where the owner stands now, for the agent: the page's last word if it is fresh, else that he is not in VR here.
fn owner_at(app: &App) -> Value {
    match &*app.owner_at.lock().unwrap() {
        Some((v, t)) if t.elapsed().as_secs() < 30 => {
            let mut v = v.clone();
            v["age_s"] = json!(t.elapsed().as_secs());
            v["note"] = json!("live: position is [x, y, z] of his feet in this room's own metres; read it again each time, never from memory");
            v
        }
        _ => json!({ "in_vr": false, "note": "he is not in VR on an open page, so the page does not know where he stands" }),
    }
}

fn patch_state(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let fields = v.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>().join(",")).unwrap_or_default();
    let patch: Patch = match serde_json::from_value(v) {
        Ok(p) => p,
        Err(e) => return err(req, 400, &format!("{e}")),
    };
    let r = app.store.lock().unwrap().apply(patch);
    if let Err(e) = r {
        log("state refused", &format!("fields={fields}"));
        return err(req, 400, &e);
    }
    log("state changed", &format!("fields={fields}"));
    broadcast(app, json!({ "type": "state" }));
    let v = public_state(app);
    send(req, 200, v)
}

fn room_titles(app: &App) -> Vec<(String, String)> {
    store::set_ids(&app.data).into_iter().map(|id| {
        let t = store::set_json(&app.data, &id).and_then(|v| v["title"].as_str().map(String::from)).unwrap_or_default();
        (id, t)
    }).collect()
}

fn rooms_report(app: &App) -> Value {
    crate::rooms::report(&crate::rooms::current(&app.data), &room_titles(app))
}

/// {room?: id or title (else the room showing), favourite: bool (default true)}
fn rooms_favourite(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let asked = v["room"].as_str().unwrap_or("").trim().to_string();
    let room = if asked.is_empty() || asked == "here" || asked == "current" {
        app.store.lock().unwrap().state.background.clone()
    } else {
        let all = room_titles(app);
        match all.iter().find(|(id, t)| id == &asked || t.eq_ignore_ascii_case(&asked)).or_else(|| all.iter().find(|(id, t)| t.to_lowercase().contains(&asked.to_lowercase()) || id.contains(&asked.to_lowercase()))) {
            Some((id, _)) => id.clone(),
            None => return err(req, 404, &format!("no room {asked:?}: one of {:?}", all.iter().map(|(i, _)| i).collect::<Vec<_>>())),
        }
    };
    let on = v["favourite"].as_bool().unwrap_or(true);
    crate::rooms::favourite(&app.data, &room, on);
    log("room favourite", &format!("{room} {on}"));
    send(req, 200, json!({ "ok": true, "room": room, "favourite": on }))
}

/// The agent shows a feeling for a moment. It goes straight to whoever has the page open.
fn expression(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let name = v["name"].as_str().unwrap_or("").to_string();
    if !store::MOODS.contains(&name.as_str()) {
        return err(req, 400, &format!("name must be one of {:?}", store::MOODS));
    }
    let seconds = v["seconds"].as_f64().unwrap_or(4.0).clamp(0.5, MOODS_SECONDS_MAX);
    broadcast(app, json!({ "type": "expression", "name": name, "seconds": seconds }));
    send(req, 200, json!({ "ok": true, "name": name, "seconds": seconds }))
}

/// A video of the avatar doing one move, as an mp4 in the reply. Blocks until it is made.
fn video(app: &App, mut req: tiny_http::Request) {
    use crate::render;
    let v = match read_json_max(&mut req, (render::MAX_AUDIO as u64) * 4 / 3 + 64 * 1024) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let asked = v["name"].as_str().unwrap_or("").to_string();
    let Some(name) = store::resolve_move(&asked, &store::animations(&app.data)) else {
        return err(req, 400, &format!("no animation for {asked:?}: use one of the animations in the state (buy one from the store if none fits) or a head move: nod, shake_head, look_around"));
    };
    // then: more moves after the first, played one after another in the same video (draw, aim, fire, fire, reload...).
    let mut then = Vec::new();
    if let Some(list) = v["then"].as_array() {
        if list.len() > render::MAX_THEN {
            return err(req, 400, &format!("then: at most {} moves after the first", render::MAX_THEN));
        }
        let all = store::animations(&app.data);
        for x in list {
            let a = x.as_str().unwrap_or("");
            match store::resolve_move(a, &all) {
                Some(n) => then.push(n),
                None => return err(req, 400, &format!("then: no animation for {a:?}")),
            }
        }
    }
    // A reload only once the magazine is spent: an early one is dropped, an empty gun reloads before its next shot.
    let (name, then) = {
        let guns = weapon_mags(&app.data);
        let all = store::animations(&app.data);
        let seq: Vec<String> = std::iter::once(name).chain(then).collect();
        let n_asked = seq.len();
        let mut seq = render::magazine_order(
            &seq,
            |m| {
                guns.iter().find(|(g, _)| m.starts_with(&format!("weapon-{g}-"))).map(|(g, (mag, clips))| {
                    (g.clone(), clips.get(m).copied().unwrap_or(0), *mag)
                })
            },
            |m| all.iter().any(|a| a == m),
        );
        seq.truncate(render::MAX_THEN + 1);
        if seq.len() != n_asked {
            eprintln!("avatarx: video moves set to the magazines: {} asked, {} played", n_asked, seq.len());
        }
        let first = seq.remove(0);
        (first, seq)
    };
    let weapon_video = std::iter::once(&name).chain(then.iter()).any(|n| n.starts_with("weapon-"));
    let performance = v["performance"].as_bool().unwrap_or(false);
    // still: one square PNG frame instead of the video (a profile picture of the role's avatar).
    let still = v["still"].as_bool().unwrap_or(false);
    let still_asked = v["still"].as_bool().unwrap_or(false);
    let framing = v["framing"].as_str().unwrap_or(if still_asked { "portrait" } else if weapon_video { "waist" } else { "full" }).to_string();
    // HD: a weapon video or a sequence, unless quality says "sd"; a still never.
    // Only where the machine can draw it in time: HD is ~25x the pixels of SD, drawn in software, and a one-core
    // server (a one-core VPS) took 10 s a frame and ran past the 15-minute limit on every weapon video from 12-10 on.
    let hd = !still && v["quality"].as_str() != Some("sd") && render::hd_ok() && (weapon_video || !then.is_empty() || v["quality"].as_str() == Some("hd"));
    if !render::FRAMINGS.contains(&framing.as_str()) {
        return err(req, 400, &format!("framing must be one of {:?}", render::FRAMINGS));
    }
    let asked_background = v["background"].as_str().unwrap_or("");
    let background = store::background_name(&app.data, asked_background).unwrap_or_default();
    if background.is_empty() && !asked_background.is_empty() {
        return err(req, 400, &format!("no background {asked_background:?}: one of {:?}, an uploaded one {:?} or a set {:?}", store::BACKGROUNDS, store::custom_backgrounds(&app.data), store::set_ids(&app.data)));
    }
    // Who the video is for decides which avatar it shows. Unknown or unsaid is public: only the
    // least revealing avatar can go out by mistake.
    let asked_role = v["role"].as_str().unwrap_or("").trim().to_string();
    let role = if asked_role.is_empty() { "public" } else {
        match store::role_name(&asked_role) {
            Some(r) => r,
            None => return err(req, 400, &format!("role must be one of {:?} (private means personal)", store::ROLES)),
        }
    }.to_string();
    let Ok(_one) = app.render_busy.try_lock() else {
        return err(req, 409, "already making a video: try again in a minute");
    };
    // A video being made is work under way too: a deploy waiting for quiet waits for it (2026-12-11: a restart killed
    // an agent's AKM video two minutes in, the talk having been quiet).
    let _held = Talking::start("POST", "/api/ask");
    // `avatar`: the body the owner chose for this one contact (store per-contact avatars), a body lent through a store
    // link; or, in a video for the owner, any of the page's own avatars. Else the page's avatars go out by role alone.
    let asked_avatar = v["avatar"].as_str().unwrap_or("").trim().to_string();
    let avatar = if asked_avatar.is_empty() {
        let Some(a) = app.store.lock().unwrap().role_avatar(&role) else {
            return err(req, 409, "no avatar on the page yet");
        };
        a
    } else {
        // For the owner (personal) any of the page's own avatars too: the owner checks each model with each move.
        let ok = app.store.lock().unwrap().state.avatars.iter().any(|a| a.id == asked_avatar && (!a.link.is_empty() || role == "personal"));
        if !ok {
            return err(req, 400, "avatar names a body lent through a store link (a contact's own), or, for the owner (role personal), any of the page's avatars; otherwise say the role");
        }
        asked_avatar
    };
    let refused = { let st = app.store.lock().unwrap(); let all = &st.state.avatars;
        all.iter().find(|a| a.id == avatar)
        .and_then(|a| std::iter::once(&name).chain(then.iter()).find_map(|n| a.refuses(n).map(|w| format!("{n}: {w}"))
            .or_else(|| unfitted_weapon(&app.data, all, a, n)))) };
    if let Some(why) = refused {
        return err(req, 409, &format!("not for the avatar this video would show: {why}"));
    }
    if let Err(why) = render::gate(&app.cfg) {
        return err(req, 409, &format!("not now: {why}"));
    }
    let Some(browser) = render::find_browser(&app.cfg, &app.data) else {
        return err(req, 501, "no browser for videos on this machine: set browser in the config");
    };
    let dir = app.data.join("videos");
    let _ = std::fs::create_dir_all(&dir);
    // And before each video: what one left more than two hours ago (none takes that long).
    let (swept, freed) = render::sweep_videos(&dir, std::time::Duration::from_secs(2 * 3600));
    if swept > 0 {
        log("videos swept", &format!("{swept} left by unfinished videos, {} MB freed", freed / 1_048_576));
    }
    let (id, token) = match (random_hex(6), random_hex(24)) {
        (Ok(a), Ok(b)) => (a, b),
        _ => return err(req, 500, "no randomness"),
    };
    let out = dir.join(format!("{id}.mp4"));
    let profile = dir.join(format!("profile-{id}"));
    // A line over the move: in the voice of the avatar this video shows (its own, set with the page's voice, made
    // here), when it has one and this server speaks; else the agent's own TTS the plugin sent (audio_b64). Optional.
    let say = v["say"].as_str().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().take(600).collect::<String>());
    let shown_voice = app.store.lock().unwrap().state.avatars.iter().find(|a| a.id == avatar).map(|a| a.voice.clone()).unwrap_or_default();
    let own_line = match (&say, shown_voice.is_empty()) {
        (Some(t), false) => match speak(app, &shown_voice, t) {
            Ok(bytes) => { log("video voice", &format!("{shown_voice} (the avatar's own)")); Some(bytes) }
            Err(e) => { log("video voice", &format!("{shown_voice}: {e}; the agent's own TTS instead")); None }
        },
        _ => None,
    };
    if let Some(bytes) = &own_line {
        if bytes.len() > render::MAX_AUDIO {
            return err(req, 400, "the spoken line is too long (about 40 s at most)");
        }
    }
    let audio = match own_line.map(|b| (b, "mp3")) {
        Some((bytes, ext)) => {
            let p = dir.join(format!("{id}.line.{ext}"));
            if let Err(e) = std::fs::write(&p, &bytes) {
                return err(req, 500, &e.to_string());
            }
            Some(p)
        }
        None => match v["audio_b64"].as_str().filter(|a| !a.is_empty()) {
        None => if say.is_some() && v["audio_b64"].is_null() {
            return err(req, 409, "this avatar has no voice of its own here and no line audio was sent: send audio_b64, or set the avatar's voice");
        } else { None },
        Some(b) => {
            use base64::Engine;
            let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b.trim()) else {
                return err(req, 400, "audio_b64 is not base64");
            };
            if bytes.len() > render::MAX_AUDIO {
                return err(req, 400, "the spoken line is too long (about 40 s at most)");
            }
            let ext = match v["format"].as_str().unwrap_or("mp3") { "wav" => "wav", "ogg" | "opus" => "ogg", _ => "mp3" };
            let p = dir.join(format!("{id}.line.{ext}"));
            if let Err(e) = std::fs::write(&p, &bytes) {
                return err(req, 500, &e.to_string());
            }
            Some(p)
        }
        },
    };
    let mut ff = match render::ffmpeg_at(&app.cfg, &out, hd) {
        Ok(c) => c,
        Err(e) => return err(req, 500, &e),
    };
    // Through a held prop's lens (the camera phone): front_lens or rear_lens, at the move's shutter (asked, else its
    // clip info's first shutter_at, else the middle of its first hold window).
    let lens = v["lens"].as_str().filter(|l| ["front_lens", "rear_lens"].contains(l)).unwrap_or("").to_string();
    let shutter = if lens.is_empty() { 0.0 } else {
        let ci = crate::stage::info(&app.data);
        let c = &ci[name.as_str()];
        v["at"].as_f64().or_else(|| c["shutter_at"][0].as_f64())
            .or_else(|| Some((c["hold"][0][0].as_f64()? + c["hold"][0][1].as_f64()?) / 2.0)).unwrap_or(1.0).clamp(0.0, 30.0)
    };
    let (tx, rx) = channel();
    *app.render.lock().unwrap() = Some(render::Job {
        id: id.clone(), name: name.clone(), token: Some(token.clone()), session: None, ffmpeg_in: ff.stdin.take(), frames: 0, done: tx,
        audio: audio.clone(), soundtrack: None, framing, background, performance, avatar: avatar.clone(), role: role.clone(), lens: lens.clone(), shutter,
        detail: role == "personal" && v["plain"].as_bool() != Some(true) && app.store.lock().unwrap().state.adult_view,
        size: if still { (render::STILL, render::STILL) } else if hd { ((render::HD_W as f64 * render::HD_SS) as u32, (render::HD_H as f64 * render::HD_SS) as u32) } else { (render::WIDTH, render::HEIGHT) },
        fps: if hd { render::HD_FPS } else { render::FPS }, hd, then: then.clone(),
    });
    log("video start", &format!("{name} role={role} avatar={avatar}"));
    let started = std::time::Instant::now();
    let result = match render::browser(&browser, &profile, &render::page_url(&app.cfg, &token), &dir.join("browser.log")) {
        Ok(mut chrome) => {
            // A browser that dies (at launch or later) fails the video at once, with the log's last line.
            let deadline = std::time::Instant::now() + render::TIMEOUT;
            let r = loop {
                match rx.recv_timeout(std::time::Duration::from_secs(1)) {
                    Ok(r) => break r,
                    Err(_) if std::time::Instant::now() > deadline => break Err("the page took too long".into()),
                    Err(_) => {}
                }
                if let Ok(Some(status)) = chrome.try_wait() {
                    let last = std::fs::read_to_string(dir.join("browser.log")).unwrap_or_default()
                        .lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").chars().take(200).collect::<String>();
                    break Err(format!("the browser stopped ({status}): {last}"));
                }
            };
            let _ = chrome.kill();
            let _ = chrome.wait();
            r
        }
        Err(e) => Err(e),
    };
    let job = app.render.lock().unwrap().take();
    let frames = job.as_ref().map(|j| j.frames).unwrap_or(0);
    // A still of a weapon move (the agent's picture of a gun firing) is taken mid-move, with the gun in hand and the
    // shot on; at rest (0.15 s) there is no gun yet (2026-12-11: the flamethrower's fire still showed none).
    let still_fps = job.as_ref().map(|j| j.fps).unwrap_or(30).max(1);
    let weapon_still = name.strip_prefix("bnb-").unwrap_or(&name).starts_with("weapon-");
    let soundtrack = job.as_ref().and_then(|j| j.soundtrack.clone());
    if let Some(mut j) = job {
        j.ffmpeg_in.take();
        if let Some(sid) = j.session {
            let _ = app.auth.lock().unwrap().revoke(&sid);
        }
    }
    let encoded = ff.wait_with_output().map_err(|e| e.to_string()).and_then(|o| {
        if o.status.success() { Ok(()) } else { Err(format!("ffmpeg: {}", String::from_utf8_lossy(&o.stderr).trim().chars().take(200).collect::<String>())) }
    });
    let _ = std::fs::remove_dir_all(&profile);
    let result = result.and(encoded).and_then(|_| if frames == 0 { Err("no frames came".into()) } else { Ok(()) });
    let voiced = dir.join(format!("{id}.voiced.mp4"));
    // The page's own mix (the line with the shots in it, #4784: "the gunshots need to be audible") when it sent one;
    // else the line alone.
    let result = match (&result, &soundtrack, &audio) {
        (Ok(()), Some(s), _) => render::mux_at(&app.cfg, &out, s, &voiced, 0),
        (Ok(()), None, Some(a)) => render::mux(&app.cfg, &out, a, &voiced),
        _ => result,
    };
    let made = if audio.is_some() || soundtrack.is_some() { &voiced } else { &out };
    let png = dir.join(format!("{id}.still.png"));
    let bytes = if still {
        result.and_then(|_| render::still(&app.cfg, &out, &png, if !lens.is_empty() { 0.3 + shutter } else if weapon_still { (frames as f64 / still_fps as f64 / 2.0).max(0.15) } else { 0.15 })).and_then(|_| std::fs::read(&png).map_err(|e| e.to_string()))
    } else {
        result.and_then(|_| std::fs::read(made).map_err(|e| e.to_string()))
    };
    let _ = std::fs::remove_file(&png);
    let _ = std::fs::remove_file(&out);
    let _ = std::fs::remove_file(&voiced);
    if let Some(a) = &audio {
        let _ = std::fs::remove_file(a);
    }
    if let Some(s) = &soundtrack {
        let _ = std::fs::remove_file(s);
    }
    match bytes {
        Ok(b) => {
            log(if still { "still made" } else { "video made" }, &format!("{name} frames={frames} bytes={} secs={}", b.len(), started.elapsed().as_secs()));
            let r = with_security(tiny_http::Response::from_data(b))
                .with_header(h("Content-Type", if still { "image/png" } else { "video/mp4" }))
                .with_header(h("Cache-Control", "no-store"))
                .with_header(h("X-Frames", &frames.to_string()))
                .with_header(h("X-Role", &role))
                .with_header(h("X-Avatar", &avatar))
                .with_header(h("X-Seconds", &format!("{:.1}", frames as f64 / (if hd { render::HD_FPS } else { render::FPS }) as f64)));
            let _ = req.respond(r);
        }
        Err(e) => {
            log("video failed", &format!("{name} frames={frames} {e} (browser log: videos/browser.log)"));
            err(req, 500, &format!("the video was not made: {e}"))
        }
    }
}

/// The rig profile for the avatar's live pose stream, fetched here with its viewer token (the page reaches only this
/// server and the store's socket; the store's rig route needs no CORS for us). Only from the puppet store's own host,
/// so a token entry cannot point this server anywhere else. Kept per model file (the store measures each file once).
fn puppet_rig(app: &App, req: tiny_http::Request, id: &str) {
    let Some(tok) = app.store.lock().unwrap().state.puppet.get(id).cloned() else {
        return err(req, 404, "no live pose stream for this avatar");
    };
    let s = |k: &str| tok.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let host = |u: &str| u.split("://").nth(1).and_then(|r| r.split(['/', ':']).next()).unwrap_or("").to_ascii_lowercase();
    let origin = app.cfg.puppet_origin.trim_end_matches('/');
    let rig = s("rig");
    if host(&rig).is_empty() || host(&rig) != host(origin) || !(rig.starts_with("https://") || (rig.starts_with("http://") && origin.starts_with("http://"))) {
        return err(req, 400, "the rig is not on the puppet store");
    }
    let sha: String = s("vrm_sha256").chars().filter(|c| c.is_ascii_hexdigit()).take(64).collect();
    let cache = app.data.join(format!("puppet-rig-{sha}.json"));
    if sha.len() == 64 {
        if let Ok(b) = std::fs::read(&cache) {
            return send_bytes(req, 200, b, "application/json");
        }
    }
    let got = ureq::get(&rig).set("Authorization", &format!("Bearer {}", s("token"))).timeout(std::time::Duration::from_secs(20)).call();
    match got {
        Ok(r) if r.status() == 202 => send(req, 202, json!({ "pending": true })),
        Ok(r) => {
            let mut b = vec![];
            use std::io::Read as _;
            if r.into_reader().take(4 * 1024 * 1024).read_to_end(&mut b).is_err() || serde_json::from_slice::<serde_json::Value>(&b).is_err() {
                return err(req, 502, "the store's rig did not read");
            }
            if sha.len() == 64 {
                let _ = std::fs::write(&cache, &b);
            }
            send_bytes(req, 200, b, "application/json")
        }
        Err(ureq::Error::Status(code, _)) => err(req, 502, &format!("the store answered {code} for the rig")),
        Err(e) => err(req, 502, &format!("the store's rig: {e}")),
    }
}

/// The render browser's one-time link: it becomes a short page session and the page in render mode.
fn render_link(app: &App, req: tiny_http::Request, path: &str) {
    let given = path.trim_start_matches("/render/");
    let mut slot = app.render.lock().unwrap();
    let Some(job) = slot.as_mut().filter(|j| j.token.as_deref().is_some_and(|t| eq_ct(t, given))) else {
        return err(req, 404, "no such render");
    };
    job.token = None;
    log("video page opened", &job.name);
    let mut auth = app.auth.lock().unwrap();
    let Ok(tok) = auth.new_session("render", "avatarx render") else {
        return err(req, 500, "no session");
    };
    job.session = auth.check(&tok);
    let r = tiny_http::Response::from_string("")
        .with_status_code(303)
        .with_header(h("Location", &format!("/?render={}", job.id)))
        .with_header(h("Set-Cookie", &session_cookie(&app.cfg, &tok, 900)))
        .with_header(h("Cache-Control", "no-store"));
    let _ = req.respond(r);
}

fn render_id(path: &str) -> &str {
    path.trim_start_matches("/api/render/").split('/').next().unwrap_or("")
}

fn render_job(app: &App, req: tiny_http::Request, path: &str) {
    use crate::render::*;
    let slot = app.render.lock().unwrap();
    match slot.as_ref().filter(|j| j.id == render_id(path)) {
        Some(j) => {
            let v = json!({ "name": j.name, "then": j.then, "hd": j.hd, "fps": j.fps, "width": j.size.0, "height": j.size.1, "max_seconds": MAX_SECONDS,
                "audio": j.audio.is_some(), "audio_delay_ms": AUDIO_DELAY_MS, "framing": j.framing, "background": j.background, "performance": j.performance,
                "avatar": j.avatar, "role": j.role, "lens": j.lens, "shutter": j.shutter, "detail": j.detail });
            drop(slot);
            send(req, 200, v)
        }
        None => {
            drop(slot);
            err(req, 404, "no such render")
        }
    }
}

/// The spoken line, for the render page to move the mouth with (the page itself stays muted).
fn render_audio(app: &App, req: tiny_http::Request, path: &str) {
    let slot = app.render.lock().unwrap();
    let Some(a) = slot.as_ref().filter(|j| j.id == render_id(path.trim_end_matches("/audio"))).and_then(|j| j.audio.clone()) else {
        drop(slot);
        return err(req, 404, "no spoken line for this render");
    };
    drop(slot);
    match std::fs::read(&a) {
        Ok(b) => {
            let r = with_security(tiny_http::Response::from_data(b))
                .with_header(h("Content-Type", "application/octet-stream"))
                .with_header(h("Cache-Control", "no-store"));
            let _ = req.respond(r);
        }
        Err(e) => err(req, 500, &e.to_string()),
    }
}

fn render_frame(app: &App, mut req: tiny_http::Request, path: &str) {
    let mut buf = Vec::new();
    if req.as_reader().take(crate::render::MAX_FRAME + 1).read_to_end(&mut buf).is_err() || buf.len() as u64 > crate::render::MAX_FRAME {
        return err(req, 400, "bad frame");
    }
    let mut slot = app.render.lock().unwrap();
    let Some(job) = slot.as_mut().filter(|j| j.id == render_id(path)) else {
        drop(slot);
        return err(req, 404, "no such render");
    };
    if job.frames >= job.max_frames() {
        drop(slot);
        return err(req, 400, "too many frames");
    }
    let ok = job.ffmpeg_in.as_mut().map(|w| w.write_all(&buf).is_ok()).unwrap_or(false);
    if ok {
        job.frames += 1;
        if job.frames == 1 {
            log("video first frame", &job.name);
        }
    }
    drop(slot);
    if ok { send(req, 200, json!({ "ok": true })) } else { err(req, 500, "the encoder stopped") }
}

/// The video's whole sound, mixed by the page (a WAV from the first frame): the spoken line and the item sounds.
fn render_sound(app: &App, mut req: tiny_http::Request, path: &str) {
    let mut buf = Vec::new();
    if req.as_reader().take(crate::render::MAX_SOUNDTRACK + 1).read_to_end(&mut buf).is_err() || buf.len() as u64 > crate::render::MAX_SOUNDTRACK
        || buf.len() < 44 || &buf[..4] != b"RIFF" || &buf[8..12] != b"WAVE" {
        return err(req, 400, "the sound is not a WAV, or too big");
    }
    let mut slot = app.render.lock().unwrap();
    let Some(job) = slot.as_mut().filter(|j| j.id == render_id(path.trim_end_matches("/sound"))) else {
        drop(slot);
        return err(req, 404, "no such render");
    };
    let p = app.data.join("videos").join(format!("{}.sound.wav", job.id));
    if let Err(e) = std::fs::write(&p, &buf) {
        drop(slot);
        return err(req, 500, &e.to_string());
    }
    job.soundtrack = Some(p);
    drop(slot);
    send(req, 200, json!({ "ok": true }))
}

fn render_done(app: &App, mut req: tiny_http::Request, path: &str) {
    let v = read_json(&mut req).unwrap_or_default();
    let slot = app.render.lock().unwrap();
    let Some(job) = slot.as_ref().filter(|j| j.id == render_id(path)) else {
        drop(slot);
        return err(req, 404, "no such render");
    };
    let r = match v["error"].as_str() {
        Some(e) if !e.is_empty() => Err(format!("the page: {}", e.chars().take(200).collect::<String>())),
        _ => Ok(()),
    };
    let _ = job.done.send(r);
    drop(slot);
    send(req, 200, json!({ "ok": true }))
}

/// The agent or the page makes the avatar move, on whichever pages are open.
/// A weapon move plays only from the store's clip fitted to this body (its player contract): the shared clip on a body it
/// was not fitted to leaves the hands off the grip and the blade or barrel floating. Why not, naming the bodies it fits.
fn unfitted_weapon(data: &std::path::Path, avatars: &[store::Avatar], a: &store::Avatar, clip: &str) -> Option<String> {
    let plain = clip.strip_prefix("bnb-").unwrap_or(clip);
    if !plain.starts_with("weapon-") || a.sha256.is_empty() || store::fitted_for_body(data, plain, a, avatars).is_some() {
        return None;
    }
    // First what this body can do with the same weapon: the move asked for is often only named another way here.
    let here = store::fitted_moves(data, plain, a, avatars);
    if !here.is_empty() {
        return Some(format!("{plain} is not one of this body's fitted moves for that weapon, but the weapon IS fitted to {}: use one of {}", a.name, here.join(", ")));
    }
    let fits: Vec<String> = avatars.iter().filter(|o| !o.sha256.is_empty() && store::fitted_clip_path(data, plain, &o.sha256).is_some()).map(|o| format!("{} ({})", o.name, o.id)).take(8).collect();
    Some(format!("the store has not fitted {plain} (or any move of that weapon) to {} yet, so its hands would miss the grip; {}", a.name,
        if fits.is_empty() { "no body on this page has it fitted yet".to_string() } else { format!("other bodies with this exact move: {}", fits.join(", ")) }))
}

fn gesture(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let asked = v["name"].as_str().unwrap_or("").to_string();
    // The page's clips and the ones fitted to the body showing: a store clip made only as a fit (a sword-with-shield
    // attack, BnB #3910 9088: fit_only, no plain copy) plays on the body it was made for.
    let mut known = store::animations(&app.data);
    known.extend({ let s = app.store.lock().unwrap(); s.state.active.as_ref().and_then(|id| s.state.avatars.iter().find(|a| &a.id == id))
        .map(|a| store::fitted_names(&app.data, a, &s.state.avatars)).unwrap_or_default() });
    let Some(name) = store::resolve_move(&asked, &known) else {
        return err(req, 400, &format!("no animation for {asked:?}: use one of the animations in the state (buy one from the store if none fits) or a head move: nod, shake_head, look_around"));
    };
    let worn = { let s = app.store.lock().unwrap(); s.state.active.as_ref().and_then(|id| s.state.avatars.iter().find(|a| &a.id == id)).and_then(|a| a.refuses(&name).or_else(|| unfitted_weapon(&app.data, &s.state.avatars, a, &name))) };
    if let Some(why) = worn {
        return err(req, 409, &format!("{name} is not for the avatar showing now: {why}"));
    }
    // seconds: a clip goes on for at least that long, in whole passes; a built-in head move plays once.
    let seconds = match &v["seconds"] {
        Value::Null => None,
        x => match x.as_f64().filter(|s| s.is_finite() && (0.5..=120.0).contains(s)) {
            Some(s) => store::clip_path(&app.data, &name).map(|_| s),
            None => return err(req, 400, "seconds is a number from 0.5 to 120"),
        },
    };
    log("gesture", &name);
    let mut say = json!({ "type": "gesture", "name": name });
    let mut done = json!({ "ok": true, "name": name });
    // at: where the body turns to face for the move (a thing in the room, left, right, degrees, owner); the page turns.
    if let Some(at) = v["at"].as_str().map(str::trim).filter(|a| !a.is_empty()) {
        let at: String = at.chars().take(80).collect();
        say["at"] = json!(at);
        done["at"] = json!(at);
    }
    if let Some(s) = seconds {
        say["seconds"] = json!(s);
        done["seconds"] = json!(s);
    }
    broadcast(app, say);
    send(req, 200, done)
}

/// Wear a prop until it is taken off (#4784 96): `{"prop": name}` puts it on, `{"prop": name, "off": true}`
/// takes that one off, `{"prop": "none"}` takes everything off. The page plays the prop's put_on / take_off clip
/// when the store gave one and this agent has it, and keeps the prop on its bone whatever plays meanwhile.
/// The weapons (an item of kind weapon) kept in the same hand as `p`, by name; none when `p` is not a weapon.
fn weapons_of_hand(list: &[Value], p: &Value) -> Vec<String> {
    let weapon = |x: &Value| x["item"]["kind"].as_str() == Some("weapon");
    let hand = |x: &Value| x["keep_on"]["slot"].as_str().unwrap_or("hand_right").to_string();
    if !weapon(p) {
        return Vec::new();
    }
    list.iter().filter(|x| weapon(x) && hand(x) == hand(p)).filter_map(|x| x["name"].as_str().map(String::from)).collect()
}

fn wear(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let asked = v["prop"].as_str().unwrap_or("").trim().to_string();
    let list = store::props(&app.data);
    let mut worn = app.store.lock().unwrap().state.worn.clone();
    let words = |s: &str| s.to_lowercase().replace(['-', '_'], " ");
    if asked.eq_ignore_ascii_case("none") {
        worn.clear();
    } else {
        let Some(p) = list.iter().find(|p| p["name"].as_str().is_some_and(|n| n == asked || words(n) == words(&asked))) else {
            let have: Vec<&str> = list.iter().filter_map(|p| p["name"].as_str()).collect();
            return err(req, 400, &format!("no prop {asked:?}: one of {}", have.join(", ")));
        };
        let name = p["name"].as_str().unwrap_or("").to_string();
        // Furniture (a seat or a table a clip brings) is not worn: it stands where its clip has it (#4784 159).
        if v["off"].as_bool() != Some(true) && store::furniture(p) {
            return err(req, 400, &format!("{name} is furniture, not worn: it comes with the clips that use it (sit with a seated clip, or use a room's seat)"));
        }
        if v["off"].as_bool() == Some(true) {
            worn.retain(|n| n != &name);
        } else {
            // One weapon to a hand (#4784 789, the owner: "you can't seem to switch weapons when asked": a gun taken
            // was added beside the one held, two guns worn and the old one still the one in the hand). A weapon taken
            // puts away the other weapons of its hand; a shield, a helmet or a pack stays.
            let before = worn.len();
            for other in weapons_of_hand(&list, p) {
                if other != name { worn.retain(|n| n != &other); }
            }
            // A switch takes the old gun's worn parts with it in the same change (#4784 863: AKM to shotgun was three
            // changes, the gun off, its suppressor off, the shotgun on): one call, the new gun in hand at once.
            if worn.len() < before {
                worn.retain(|n| !list.iter().any(|x| x["name"].as_str() == Some(n.as_str()) && x["item"]["kind"].as_str() == Some("attachment")));
            }
            if !worn.contains(&name) {
                worn.push(name);
            }
        }
    }
    let r = app.store.lock().unwrap().apply(store::Patch { worn: Some(worn.clone()), ..Default::default() });
    if let Err(e) = r {
        return err(req, 400, &e);
    }
    log("worn", &worn.join(","));
    broadcast(app, json!({ "type": "state" }));
    send(req, 200, json!({ "ok": true, "worn": worn }))
}

/// The agent's backpack (#4784 695): `{"action": "list" | "stow" | "retrieve", "item", "point"?}`. Stow takes a
/// worn item off the body into one of the pack's points (the item's own stow.fits, with room by the pack's
/// capacity); retrieve puts it back on, in the hand. The contents are kept in the state.
fn backpack(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let list = store::props(&app.data);
    let (mut worn, mut inside) = { let st = &app.store.lock().unwrap().state; (st.worn.clone(), st.backpack.clone()) };
    let pack = list.iter().find(|p| p["stow_points"].is_object() && worn.iter().any(|w| p["name"].as_str() == Some(w.as_str())));
    let action = v["action"].as_str().unwrap_or("list");
    let item_of = |e: &Value| e["item"].as_str().unwrap_or("").to_string();
    if action == "list" {
        return send(req, 200, json!({ "ok": true, "worn": pack.is_some(), "pack": pack.map(|p| p["name"].clone()), "items": inside, "capacity": pack.map(|p| p["capacity"].clone()) }));
    }
    let words = |s: &str| s.to_lowercase().replace(['-', '_'], " ").trim_start_matches("the ").trim().to_string();
    let asked = v["item"].as_str().unwrap_or("").trim().to_string();
    let Some(p) = list.iter().find(|p| p["name"].as_str().is_some_and(|n| n == asked || words(n) == words(&asked))) else {
        return err(req, 400, &format!("not_found: no item {asked:?}"));
    };
    let name = p["name"].as_str().unwrap_or("").to_string();
    match action {
        "stow" => {
            let Some(pack) = pack else { return err(req, 409, "no_pack: no backpack is worn (wear one first)") };
            let fits: Vec<String> = p["stow"]["fits"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
            if fits.is_empty() { return err(req, 400, &format!("not_stowable: {name} does not go in a backpack")); }
            if inside.iter().any(|e| item_of(e) == name) { return err(req, 409, &format!("already: {name} is in the pack")); }
            if !worn.contains(&name) { return err(req, 409, &format!("not_held: {name} is not worn or held (wear it first)")); }
            let room = |pt: &str| {
                let cap = pack["capacity"][pt].as_u64().unwrap_or(if pack["stow_points"].as_object().is_some_and(|m| m.values().any(|b| b.get(pt).is_some())) { 1 } else { 0 });
                (inside.iter().filter(|e| e["point"].as_str() == Some(pt)).count() as u64) < cap
            };
            let want = v["point"].as_str().map(String::from);
            let point = match want {
                Some(w) if !fits.contains(&w) => return err(req, 400, &format!("not_stowable: {name} goes in {}, not {w}", fits.join(" or "))),
                Some(w) => if room(&w) { Some(w) } else { None },
                None => fits.iter().find(|f| room(f)).cloned(),
            };
            let Some(point) = point else { return err(req, 409, &format!("no_room: the pack's {} is full", fits.join(" and "))) };
            worn.retain(|n| n != &name);
            inside.push(json!({ "item": name, "point": point }));
        }
        "retrieve" => {
            if !inside.iter().any(|e| item_of(e) == name) { return err(req, 409, &format!("not_in_pack: {name} is not in the pack")); }
            inside.retain(|e| item_of(e) != name);
            if !worn.contains(&name) { worn.push(name.clone()); }
        }
        _ => return err(req, 400, "action is one of list, stow, retrieve"),
    }
    let r = app.store.lock().unwrap().apply(store::Patch { worn: Some(worn.clone()), backpack: Some(inside.clone()), ..Default::default() });
    if let Err(e) = r { return err(req, 400, &e); }
    log("backpack", &format!("{action} {name}"));
    broadcast(app, json!({ "type": "state" }));
    send(req, 200, json!({ "ok": true, "action": action, "item": name, "items": inside, "worn": worn }))
}

/// Pick up a thing in the room showing now (set.json grabbables: the Night Train's newspaper, mug, book): `{"thing":
/// node or label}` puts it in the agent's hand at the set's grip; `"none"` puts everything down.
fn grab(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    // give: the agent hands what it holds back to the owner (#4784 292); the page says what went where.
    if let Some(give) = v["give"].as_str() {
        let page_open = !app.subs.lock().unwrap().is_empty();
        if !page_open {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR) to take it");
        }
        log("give", give);
        broadcast(app, json!({ "type": "give", "thing": give.trim() }));
        return send(req, 200, json!({ "ok": true, "give": give.trim(), "how": "into a free hand of his in VR, else tossed to him; out of VR it is put down" }));
    }
    let asked = v["thing"].as_str().unwrap_or("").trim().to_string();
    if asked.eq_ignore_ascii_case("none") {
        broadcast(app, json!({ "type": "grab", "thing": "none" }));
        return send(req, 200, json!({ "ok": true, "thing": "none" }));
    }
    let bg = app.store.lock().unwrap().state.background.clone();
    let list: Vec<Value> = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(bg.as_str()))
        .and_then(|d| d["grabbables"].as_array().cloned()).unwrap_or_default();
    let w = |s: &str| s.to_lowercase().replace(['-', '_'], " ").trim_start_matches("the ").trim().to_string();
    let Some(g) = list.iter().find(|g| g["node"].as_str().is_some_and(|n| n == asked || w(n) == w(&asked)) || g["label"].as_str().is_some_and(|l| w(l) == w(&asked))) else {
        let have: Vec<&str> = list.iter().filter_map(|g| g["label"].as_str().or(g["node"].as_str())).collect();
        return err(req, 400, &if have.is_empty() { "nothing in the room showing now can be picked up".to_string() } else { format!("no {asked:?} to pick up here: one of {}", have.join(", ")) });
    };
    let node = g["node"].as_str().unwrap_or("").to_string();
    log("grab", &node);
    // Held is what the page's body holds (state.held, #4784 188): with no page open nothing takes it up.
    let page_open = !app.subs.lock().unwrap().is_empty();
    broadcast(app, json!({ "type": "grab", "thing": node }));
    send(req, 200, json!({ "ok": true, "thing": node, "use_clip": g["use_clip"], "page_open": page_open }))
}

/// A room's frames and the pictures in them: ?set=<room> (default the room showing now).
fn pictures_list(app: &App, req: tiny_http::Request, url: &str) {
    let room = query_param(url, "set").filter(|s| !s.is_empty()).unwrap_or_else(|| app.store.lock().unwrap().state.background.clone());
    let Some(set) = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(room.as_str())) else { return err(req, 404, &format!("no room {room:?}")) };
    let have = app.store.lock().unwrap().state.pictures.get(&room).cloned().unwrap_or_default();
    let frames: Vec<Value> = crate::pictures::frames(&set).into_iter().map(|mut f| { f["picture"] = json!(have.get(f["node"].as_str().unwrap_or(""))); f }).collect();
    let others: Vec<String> = store::sets(&app.data).iter().filter(|s| !crate::pictures::frames(s).is_empty()).filter_map(|s| s["id"].as_str().map(String::from)).collect();
    send(req, 200, json!({ "room": room, "title": set["title"], "frames": frames, "rooms_with_frames": others }))
}

/// Put a picture in frames (POST, the image as the body) or take it out (DELETE): ?set=<room>&frame=<node, label or all>.
/// The room is the one showing now unless named; the frame the room's first unless named.
fn pictures_set(app: &App, mut req: tiny_http::Request, url: &str) {
    let room = query_param(url, "set").filter(|s| !s.is_empty()).unwrap_or_else(|| app.store.lock().unwrap().state.background.clone());
    let asked = query_param(url, "frame").unwrap_or_default();
    let Some(set) = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(room.as_str())) else { return err(req, 404, &format!("no room {room:?}")) };
    let nodes = match crate::pictures::pick(&crate::pictures::frames(&set), &asked) {
        Ok(n) => n,
        Err(e) => return err(req, 400, &e),
    };
    let file = if req.method().as_str() == "POST" {
        let mut buf = Vec::new();
        if req.as_reader().take(crate::pictures::MAX_PICTURE + 1).read_to_end(&mut buf).is_err() {
            return err(req, 400, "the picture did not arrive");
        }
        match crate::pictures::save(&app.data, &buf) {
            Ok(f) => Some(f),
            Err(e) => return err(req, 400, &e),
        }
    } else {
        None
    };
    let used = {
        let mut st = app.store.lock().unwrap();
        let r = st.state.pictures.entry(room.clone()).or_default();
        for n in &nodes {
            match &file {
                Some(f) => { r.insert(n.clone(), f.clone()); }
                None => { r.remove(n); }
            }
        }
        st.state.pictures.retain(|_, m| !m.is_empty());
        if let Err(e) = st.save() {
            return err(req, 500, &e);
        }
        pictures_used(&st.state)
    };
    crate::pictures::prune(&app.data, &used);
    log(if file.is_some() { "picture put up" } else { "picture taken down" }, &format!("{room} {}", nodes.join(",")));
    broadcast(app, json!({ "type": "state" }));
    send(req, 200, json!({ "ok": true, "room": room, "frames": nodes, "picture": file }))
}

/// Every picture file in use: the rooms' frames and the agent's own picture.
fn pictures_used(state: &store::State) -> Vec<String> {
    state.pictures.values().flat_map(|m| m.values().cloned()).chain((!state.agent_face.is_empty()).then(|| state.agent_face.clone())).chain((!state.agent_patch.is_empty()).then(|| state.agent_patch.clone())).collect()
}

/// The agent's own profile picture (the owner, 2026-12-17: beside its words he wants its official picture, as on its
/// chats, not a picture of the body). POST the image (PNG, JPEG or WebP); DELETE goes back to the body's face.
fn face_set(app: &App, mut req: tiny_http::Request, patch: bool) {
    let file = if req.method().as_str() == "POST" {
        let mut buf = Vec::new();
        if req.as_reader().take(crate::pictures::MAX_PICTURE + 1).read_to_end(&mut buf).is_err() {
            return err(req, 400, "the picture did not arrive");
        }
        match crate::pictures::save(&app.data, &buf) {
            Ok(f) => f,
            Err(e) => return err(req, 400, &e),
        }
    } else {
        String::new()
    };
    let used = {
        let mut st = app.store.lock().unwrap();
        if patch { st.state.agent_patch = file.clone(); } else { st.state.agent_face = file.clone(); }
        if let Err(e) = st.save() {
            return err(req, 500, &e);
        }
        pictures_used(&st.state)
    };
    crate::pictures::prune(&app.data, &used);
    log(if patch { "agent patch" } else { "agent picture" }, if file.is_empty() { "taken down" } else { "set" });
    broadcast(app, json!({ "type": "state" }));
    send(req, 200, json!({ "ok": true, "picture": file }))
}

/// The owner's own pages only: a video or still made for others shows the room's own paintings (the owner's selfie
/// stays off public posts).
fn picture_file(app: &App, req: tiny_http::Request, path: &str, session: Option<&str>) {
    if session.is_some_and(|s| app.auth.lock().unwrap().is_render(s)) {
        return err(req, 403, "not for a video");
    }
    let Some((p, ct)) = crate::pictures::file(&app.data, path.trim_start_matches("/api/pictures/")) else { return err(req, 404, "no such picture") };
    match std::fs::File::open(&p) {
        Ok(f) => {
            let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", ct)).with_header(h("Cache-Control", "private, max-age=31536000, immutable"));
            let _ = req.respond(r);
        }
        Err(e) => err(req, 500, &e.to_string()),
    }
}

/// The page keeps a capture: ?by=owner|agent&set=<room>&request=<the agent's ask>&seconds=<a video's length>.
fn capture_upload(app: &App, mut req: tiny_http::Request, url: &str) {
    let mut buf = Vec::new();
    if req.as_reader().take(crate::captures::MAX_CLIP + 1).read_to_end(&mut buf).is_err() {
        return err(req, 400, "the capture did not arrive");
    }
    let q = |k: &str| query_param(url, k).unwrap_or_default();
    match crate::captures::save(&app.data, &buf, &q("by"), &q("set"), &q("request"), q("seconds").parse().ok(), q("private") == "1") {
        Ok(meta) => {
            log("capture", &format!("{} {} by {}", meta["kind"].as_str().unwrap_or(""), meta["id"].as_str().unwrap_or(""), meta["by"].as_str().unwrap_or("")));
            broadcast(app, json!({ "type": "captures", "new": meta }));
            send(req, 200, meta)
        }
        Err(e) => err(req, 400, &e),
    }
}

/// A laser spot from the owner's page.
// The agent points her laser at a thing by name (#4784 370). The page finds it, turns the laser in her hand onto it
// and answers with the spot where the beam lands (or why it could not); the call waits for that answer.
fn point_answers() -> &'static std::sync::Mutex<std::collections::HashMap<String, Value>> {
    static A: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Value>>> = std::sync::OnceLock::new();
    A.get_or_init(Default::default)
}
fn point_answer(mut req: tiny_http::Request) {
    match read_json(&mut req) {
        Ok(v) => {
            let ask = v["ask"].as_str().unwrap_or("").to_string();
            if ask.is_empty() {
                return err(req, 400, "no ask");
            }
            let mut m = point_answers().lock().unwrap();
            if m.len() > 50 {
                m.clear();
            }
            m.insert(ask, v);
            send(req, 200, json!({ "ok": true }))
        }
        Err(e) => err(req, 400, &e),
    }
}
fn agent_point(app: &App, mut req: tiny_http::Request) {
    let v = read_json(&mut req).unwrap_or_default();
    let at = v["at"].as_str().unwrap_or("").trim().chars().take(120).collect::<String>();
    if at.is_empty() {
        return err(req, 400, "say what to point at: at=\"the piano\"");
    }
    let pages = app.subs.lock().unwrap().len();
    if pages == 0 {
        return send(req, 200, json!({ "ok": false, "error": "no page is open to point in" }));
    }
    let ask = crate::config::random_hex(6).unwrap_or_default();
    log("point", &at);
    broadcast(app, json!({ "type": "agent_point", "at": at, "ask": ask }));
    for _ in 0..80 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if let Some(a) = point_answers().lock().unwrap().remove(&ask) {
            let mut out = json!({ "ok": a.get("error").is_none(), "at": at });
            for k in ["spot", "on", "blocked", "error"] {
                if let Some(x) = a.get(k) {
                    out[k] = x.clone();
                }
            }
            return send(req, 200, out);
        }
    }
    send(req, 200, json!({ "ok": false, "at": at, "error": "the page did not answer in 8 s" }))
}

/// The agent in the vehicle with him (the crew): status, drive (to: a thing in the room by name, "here" for where he
/// looks, or nothing to drive about), stop, wheel (gives it back to him), gun, gun_off, hatch_open / hatch_close
/// (hatch: a door, hatch or the windshield by its id), implement_raise / implement_lower (implement: a dozer's blade,
/// a plow, a bucket or a ripper by its id; the only one when left out). The open page does it and
/// answers what came of it.
fn agent_vehicle(app: &App, mut req: tiny_http::Request) {
    let v = read_json(&mut req).unwrap_or_default();
    let action = v["action"].as_str().unwrap_or("status").trim().to_lowercase();
    if !["status", "drive", "stop", "wheel", "gun", "gun_off", "hatch_open", "hatch_close", "implement_raise", "implement_lower", "siren_on", "siren_off", "lights_on", "lights_off"].contains(&action.as_str()) {
        return err(req, 400, "action: status, drive, stop, wheel, gun, gun_off, hatch_open, hatch_close, implement_raise, implement_lower, siren_on, siren_off, lights_on or lights_off");
    }
    let to = v["to"].as_str().unwrap_or("").trim().chars().take(120).collect::<String>();
    let hatch = v["hatch"].as_str().unwrap_or("").trim().chars().take(60).collect::<String>();
    let implement = v["implement"].as_str().unwrap_or("").trim().chars().take(60).collect::<String>();
    if app.subs.lock().unwrap().is_empty() {
        return send(req, 200, json!({ "ok": false, "error": "no page is open" }));
    }
    let ask = crate::config::random_hex(6).unwrap_or_default();
    log("vehicle", &format!("{action} {to}"));
    broadcast(app, json!({ "type": "agent_vehicle", "action": action, "to": to, "hatch": hatch, "implement": implement, "ask": ask }));
    for _ in 0..80 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if let Some(a) = point_answers().lock().unwrap().remove(&ask) {
            let mut out = a.clone();
            if let Some(o) = out.as_object_mut() {
                o.remove("ask");
                o.entry("ok").or_insert(json!(a.get("error").is_none()));
            }
            return send(req, 200, out);
        }
    }
    send(req, 200, json!({ "ok": false, "error": "the page did not answer in 8 s" }))
}

const MAX_THUMB: u64 = 256 * 1024;
// A menu picture's file: its key is the page's (prop.<name>.<rev>, vehicle.craft.1, ...), letters, digits, - _ . only.
fn thumb_path(data: &std::path::Path, key: &str) -> Option<std::path::PathBuf> {
    if key.is_empty() || key.len() > 160 || key.starts_with('.') || key.contains("..") || !key.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) { return None; }
    Some(data.join("thumbs").join(format!("{key}.webp")))
}

fn spot_add(app: &App, mut req: tiny_http::Request) {
    match read_json(&mut req) {
        Ok(v) => match crate::spots::add(&app.data, &v) {
            Ok(s) => {
                log("spot", &format!("{} {} {}", s["id"].as_str().unwrap_or(""), s["set"].as_str().unwrap_or(""), s["node"].as_str().unwrap_or("")));
                send(req, 200, s)
            }
            Err(e) => err(req, 500, &e),
        },
        Err(e) => err(req, 400, &e),
    }
}

/// The agent marks a spot: its refine request's state.
fn spot_patch(app: &App, mut req: tiny_http::Request, id: &str) {
    match read_json(&mut req) {
        Ok(v) => match crate::spots::update(&app.data, id, &v) {
            Some(s) => send(req, 200, s),
            None => err(req, 404, "no such spot"),
        },
        Err(e) => err(req, 400, &e),
    }
}

/// The agent asks the page for a capture: {kind: "photo"|"clip", seconds?: 1-30}. The page shoots from the view it
/// shows (in VR, where the owner's eyes are) and keeps it; this answers with it once kept, or says the page is shut.
fn capture_ask(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    // ink: a photo of what the owner drew with the marker, framed on the strokes (#4784 218).
    // spot: a photo of a laser spot from where the owner stood, the point marked (avatar_spot show).
    let kind = match v["kind"].as_str() { Some("clip" | "video") => "clip", Some("ink" | "marker" | "drawing") => "ink", Some("spot") => "spot", _ => "photo" };
    let spot = v["spot"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_hexdigit()).take(16).collect::<String>();
    if kind == "spot" && crate::spots::get(&app.data, &spot).is_none() {
        return err(req, 404, "no such spot");
    }
    let seconds = if kind == "clip" { v["seconds"].as_f64().unwrap_or(5.0).clamp(1.0, 30.0) } else { 0.0 };
    if app.subs.lock().unwrap().is_empty() {
        return err(req, 409, "no page is open to take it: the owner opens the AvatarX page (or is in VR) first");
    }
    let request = match crate::config::random_hex(4) {
        Ok(r) => r,
        Err(e) => return err(req, 500, &e),
    };
    log("capture asked", &format!("{kind} {seconds}s {request}"));
    // frame "us": a camera in front of the owner and the agent together, the owner's body seen (in VR).
    // frame "owner": the owner alone, from the agent's own eye (or beside him when the agent is far or a wall is
    // between), his body seen (in VR); framing full / waist / head.
    let frame = match v["frame"].as_str() { Some("us") => "us", Some("owner") => "owner", _ => "view" };
    let framing = v["framing"].as_str().filter(|f| matches!(*f, "full" | "waist" | "head")).unwrap_or("waist");
    broadcast(app, json!({ "type": "capture", "kind": kind, "seconds": seconds, "request": request, "frame": frame, "framing": framing, "spot": spot, "plain": v["plain"].as_bool() == Some(true) }));
    let until = std::time::Instant::now() + std::time::Duration::from_secs_f64(seconds + 25.0);
    while std::time::Instant::now() < until {
        if let Some(meta) = crate::captures::list(&app.data).into_iter().find(|m| m["request"] == request.as_str()) {
            if kind == "spot" {
                crate::spots::update(&app.data, &spot, &json!({ "photo": meta["id"] }));
            }
            return send(req, 200, meta);
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    err(req, 504, "the page did not send the capture back in time")
}

/// The page tells what the agent holds now (#4784 172), so the agent's state can say: up to 4, short names.
fn held(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let Some(list) = v["held"].as_array() else { return err(req, 400, "held is a list") };
    let clean = |s: &Value, max: usize| s.as_str().map(|x| x.chars().take(max).collect::<String>()).unwrap_or_default();
    let out: Vec<Value> = list.iter().take(4).filter_map(|h| {
        let hand = clean(&h["hand"], 8);
        let thing = clean(&h["thing"], 60);
        (["right", "left"].contains(&hand.as_str()) && !thing.is_empty())
            .then(|| json!({ "hand": hand, "thing": thing, "from": if h["from"].as_str() == Some("room") { "room" } else { "owner" } }))
    }).collect();
    let mut s = app.store.lock().unwrap();
    if s.state.held != out {
        s.state.held = out.clone();
        let _ = s.save();
        drop(s);
        log("held", &out.iter().map(|h| format!("{}:{}", h["hand"].as_str().unwrap_or(""), h["thing"].as_str().unwrap_or(""))).collect::<Vec<_>>().join(","));
    }
    send(req, 200, json!({ "ok": true, "held": out }))
}

/// A weapon's stats card as a PNG: {image_url?, title, subtitle?, rows: [{label, value?}]} (a row with no value heads
/// a section). The picture is fetched from the store only (a public render of the gun); the agent sends the card.
fn weapon_card(mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let s = |k: &str, max: usize| v[k].as_str().unwrap_or("").chars().take(max).collect::<String>();
    let title = s("title", 80);
    if title.is_empty() {
        return err(req, 400, "title: the weapon's name");
    }
    let rows: Vec<crate::card::Row> = v["rows"].as_array().into_iter().flatten().take(40)
        .filter_map(|r| r["label"].as_str().map(|l| crate::card::Row {
            label: l.chars().take(60).collect(),
            value: r["value"].as_str().map(|x| x.chars().take(40).collect()).or_else(|| r["value"].as_f64().map(|n| n.to_string())),
        }))
        .collect();
    let url = s("image_url", 400);
    let photo = if url.starts_with("https://botsandborgs.com/") {
        ureq::get(&url).timeout(std::time::Duration::from_secs(20)).call().ok().and_then(|r| {
            let mut b = vec![];
            use std::io::Read as _;
            r.into_reader().take(12 * 1024 * 1024).read_to_end(&mut b).ok().map(|_| b)
        })
    } else {
        None
    };
    match crate::card::weapon_card(photo.as_deref(), &title, &s("subtitle", 120), &rows) {
        Ok(png) => send_bytes(req, 200, png, "image/png"),
        Err(e) => err(req, 500, &format!("the card did not draw: {e}")),
    }
}

/// A floor's name as said: its building and label ("tower sixteen, floor 9").
fn floor_name(f: &Value) -> String {
    match (f["building"].as_str(), f["label"].as_str().unwrap_or("")) {
        (Some(b), l) => format!("{b}, {l}"),
        (None, l) => l.to_string(),
    }
}

/// The floor asked for: by id, by its label alone when only one floor has it, or by its building and label in any
/// order ("tower, floor 9", "floor 9 of the tower", "floor 9 in tower sixteen").
fn floor_named<'a>(floors: &'a [Value], asked: &str) -> Option<&'a Value> {
    let words = |s: &str| -> Vec<String> {
        s.to_lowercase().replace(['-', '_', ','], " ").split_whitespace().filter(|w| !["the", "of", "in", "on", "to", "go", "at"].contains(w)).map(String::from).collect()
    };
    let want = words(asked);
    if want.is_empty() {
        return None;
    }
    if let Some(f) = floors.iter().find(|f| f["id"].as_str() == Some(asked)) {
        return Some(f);
    }
    let same = |a: &[String], b: &[String]| { let mut a = a.to_vec(); let mut b = b.to_vec(); a.sort(); b.sort(); a == b };
    let full: Vec<&Value> = floors.iter().filter(|f| same(&words(&floor_name(f)), &want) || f["id"].as_str().is_some_and(|i| same(&words(i), &want))).collect();
    if full.len() == 1 {
        return full.first().copied();
    }
    let label: Vec<&Value> = floors.iter().filter(|f| f["label"].as_str().is_some_and(|l| same(&words(l), &want))).collect();
    (label.len() == 1).then(|| label[0])
}

/// Use a room prop in the set showing now (sit in its chair, play its deck): `{"mark": id}`, or `"none"` to stand up.
/// The page moves there and plays the mark's clip until told otherwise.
/// A labelled place of the room showing now asked for by its label or node (the page's list of reachable ones when it
/// sent one, else every label), when no mark of the room is called that.
fn place_named(app: &App, bg: &str, asked: &str) -> Option<(String, String)> {
    let words = |s: &str| s.to_lowercase().replace(['-', '_'], " ").trim().trim_start_matches("go to ").trim_start_matches("to ").trim_start_matches("the ").trim_start_matches("stand by ").trim_start_matches("stand at ").trim().to_string();
    let want = words(asked.strip_prefix("@place:").unwrap_or(asked));
    if want.is_empty() || want == "none" || want == "any" { return None; }
    let doc = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(bg))?;
    let marks = doc["marks"].as_array().cloned().unwrap_or_default();
    // A mark of the same words takes plain words; "@place:<node>", the id the room lists, always means the place
    // (#4784 627: the Farmhouse's label office_roof and its mark office-roof, and the listed id answered 400).
    let explicit = asked.starts_with("@place:");
    if !explicit && marks.iter().any(|m| m["id"].as_str().is_some_and(|id| words(id) == want) || m["uses"]["label"].as_str().is_some_and(|l| words(l) == want)) { return None; }
    let listed = app.places.lock().unwrap().get(bg).and_then(|v| v.as_array().cloned());
    let all: Vec<(String, String)> = match listed {
        Some(l) => l.iter().filter_map(|p| Some((p["node"].as_str()?.to_string(), p["label"].as_str().unwrap_or("").to_string()))).collect(),
        None => doc["labels"].as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v["label"].as_str().unwrap_or(k).to_string())).collect()).unwrap_or_default(),
    };
    let sing = |s: String| s.strip_suffix('s').map(str::to_string).unwrap_or(s);
    all.into_iter().find(|(n, l)| words(n) == want || words(l) == want || sing(words(l)) == sing(want.clone()))
}

/// A walk to the owner: only the page he is in VR on can make it (it knows where he stands), so the answer waits for
/// that page to say what it did, and says so when no page did (#4784 597: "ok" while the body never moved).
fn owner_walk(app: &App, req: tiny_http::Request, mark: &str, what: &str) {
    let ask = random_hex(8).unwrap_or_default();
    broadcast(app, json!({ "type": "use", "mark": mark, "ask": ask }));
    for _ in 0..30 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if let Some(a) = app.acks.lock().unwrap().remove(&ask) {
            log("walk", a["note"].as_str().unwrap_or(""));
            if a["ok"].as_bool() == Some(true) {
                return send(req, 200, json!({ "ok": true, "walking": what, "page": a["note"] }));
            }
            return err(req, 409, &format!("not moved: {}", a["note"].as_str().unwrap_or("")));
        }
    }
    log("walk", "no page in VR answered");
    err(req, 409, "not moved: no page has him in VR (walking to him needs the headset on, where the page knows where he stands); a mark or place of the room works without it")
}

/// The id of a mark whose node label (the set's labels[<mark id>]) is what was asked, "go to"/"the" aside.
fn mark_by_label(app: &App, bg: &str, asked: &str) -> Option<String> {
    let words = |s: &str| s.to_lowercase().replace(['-', '_'], " ").trim().trim_start_matches("take me to ").trim_start_matches("go to ").trim_start_matches("to ").trim_start_matches("the ").trim().to_string();
    let want = words(asked);
    if want.is_empty() { return None; }
    let doc = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(bg))?;
    let marks = doc["marks"].as_array()?;
    if marks.iter().any(|m| m["id"].as_str().is_some_and(|id| words(id) == want)) { return None; }
    let labels = doc["labels"].as_object()?;
    let is_mark = |id: &str| marks.iter().any(|m| m["id"].as_str() == Some(id));
    // A label that names its own mark (BnB #3910 9027: labels[node].mark): the place is that mark.
    if let Some(m) = labels.iter().find(|(node, l)| (words(node) == want || l["label"].as_str().is_some_and(|t| words(t) == want)) && l["mark"].as_str().is_some_and(is_mark)).and_then(|(_, l)| l["mark"].as_str()) {
        return Some(m.to_string());
    }
    marks.iter().filter_map(|m| m["id"].as_str()).find(|id| labels.get(*id).and_then(|l| l["label"].as_str()).is_some_and(|l| words(l) == want)).map(str::to_string)
}

fn room_use(app: &App, mut req: tiny_http::Request) {
    let v = match read_json(&mut req) {
        Ok(v) => v,
        Err(e) => return err(req, 400, &e),
    };
    let asked = v["mark"].as_str().unwrap_or("").to_string();
    let bg = app.store.lock().unwrap().state.background.clone();
    // A mark asked for by the room's label of it ("go to the machine shed" for the mark shed, BnB #3910 9014).
    let asked = mark_by_label(app, &bg, &asked).unwrap_or(asked);
    // A floor of the room's buildings (#4784 508), by id or name ("tower, floor 9", "floor 9 of the tower"): the page
    // stands the body there, whoever it is.
    let floors: Vec<Value> = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(bg.as_str()))
        .and_then(|d| d["floors"].as_array().cloned()).unwrap_or_default();
    if let Some(f) = floor_named(&floors, &asked) {
        if app.subs.lock().unwrap().is_empty() {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR)");
        }
        let id = f["id"].as_str().unwrap_or("").to_string();
        let name = floor_name(f);
        let who = v["who"].as_str().map(str::trim).filter(|w| !w.is_empty() && *w != "self").unwrap_or("self").to_string();
        log("floor", &format!("{who} {id}"));
        match who.as_str() {
            "owner" => broadcast(app, json!({ "type": "seat_owner", "mark": id })),
            "self" => broadcast(app, json!({ "type": "use", "mark": id })),
            _ => broadcast(app, json!({ "type": "seat_guest", "who": who, "mark": id })),
        }
        return send(req, 200, json!({ "ok": true, "floor": id, "name": name, "who": who }));
    }
    // A place the room names but has no mark for (#4784 596: the silos, the shed, the soybean field): the page stands
    // the body by it, facing it, as at a mark. Only when no mark answers to the name.
    if let Some((node, label)) = place_named(app, &bg, &asked) {
        if app.subs.lock().unwrap().is_empty() {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR)");
        }
        let mark = format!("@place:{node}");
        let who = v["who"].as_str().map(str::trim).filter(|w| !w.is_empty() && *w != "self").unwrap_or("self").to_string();
        log("place", &format!("{who} {node}"));
        match who.as_str() {
            "owner" => broadcast(app, json!({ "type": "seat_owner", "mark": mark })),
            "self" => broadcast(app, json!({ "type": "use", "mark": mark })),
            _ => broadcast(app, json!({ "type": "seat_guest", "who": who, "mark": mark })),
        }
        return send(req, 200, json!({ "ok": true, "place": label, "node": node, "who": who, "how": "walked to stand in front of it, facing it" }));
    }
    // who: another agent in the meeting on the page: the page seats it (a named seat, or the nearest free one).
    if let Some(who) = v["who"].as_str().map(str::trim).filter(|w| !w.is_empty() && *w != "owner" && *w != "self") {
        if app.subs.lock().unwrap().is_empty() {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR) for a meeting");
        }
        let mark = if asked.is_empty() { "any".to_string() } else { asked.clone() };
        log("seat guest", &format!("{who} {mark}"));
        broadcast(app, json!({ "type": "seat_guest", "who": who, "mark": mark }));
        return send(req, 200, json!({ "ok": true, "guest": who, "seat": mark, "note": "the meeting page seats it if it is in the meeting there" }));
    }
    // who: "owner": the owner is seated there, by the same sit-at as his own menu (#4784 299).
    if v["who"].as_str() == Some("owner") {
        if app.subs.lock().unwrap().is_empty() {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR) to be seated");
        }
        if asked == "none" || asked.is_empty() {
            broadcast(app, json!({ "type": "seat_owner", "mark": "none" }));
            return send(req, 200, json!({ "ok": true, "owner": "standing" }));
        }
        // Any mark the room names, seats first (#4784 363: "move me to the centre" was refused, seats only); his own
        // menu's "Me: stand at" does the same. The centre, middle or main is the room's main mark.
        let mut marks: Vec<Value> = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(bg.as_str()))
            .and_then(|d| d["marks"].as_array().cloned()).unwrap_or_default();
        let seat = |m: &Value| m["uses"]["clip"].is_string() || m["use"].as_array().is_some_and(|u| u.iter().any(|x| x == "sit" || x == "viewer"));
        marks.sort_by_key(|m| !seat(m));
        let words = |s: &str| s.to_lowercase().replace(['-', '_'], " ").trim_start_matches("the ").trim().to_string();
        let asked = match words(&asked).as_str() {
            "centre" | "center" | "middle" | "centre of the room" | "center of the room" | "middle of the room" | "room centre" | "room center" if marks.iter().any(|m| m["id"] == "main") => "main".to_string(),
            _ => asked,
        };
        let Some(m) = marks.iter().find(|m| m["id"].as_str() == Some(&asked) || m["uses"]["node"].as_str() == Some(&asked)
            || m["uses"]["label"].as_str().is_some_and(|l| words(l) == words(&asked)) || m["id"].as_str().is_some_and(|id| words(id) == words(&asked))) else {
            let have: Vec<String> = marks.iter().map(|m| format!("{} ({})", m["uses"]["label"].as_str().unwrap_or(""), m["id"].as_str().unwrap_or(""))).collect();
            return err(req, 400, &if have.is_empty() { "the room showing now has no marks".to_string() } else { format!("no mark {asked:?} here: one of {}", have.join(", ")) });
        };
        let id = m["id"].as_str().unwrap_or("").to_string();
        let how = if seat(m) { "seated" } else { "standing" };
        log("seat owner", &format!("{id} {how}"));
        broadcast(app, json!({ "type": "seat_owner", "mark": id }));
        return send(req, 200, json!({ "ok": true, "owner": id, "how": how }));
    }
    // "Come here" (#4784 558, 560): the agent walks to the owner, to a metre in front of him, facing him. Only
    // the page knows where he stands, so it is a target of its own.
    // Beside him (#4784 588: only the room's marks could be asked for, none of them by him): at his side, 0.8 m off,
    // facing his way; "beside me" takes the side nearer the agent.
    let said = asked.trim().to_lowercase();
    let said = said.trim_start_matches("to ").trim_start_matches("the ").trim_start_matches("stand ").trim_start_matches("go ");
    // Said any way (#4784 593: "stand beside me", "go to my right side"): his left or right named, else beside.
    let has = |w: &str| said.split(|c: char| !c.is_alphanumeric()).any(|x| x == w);
    let mine = has("my") || has("me") || has("owner") || has("him") || has("her");
    let side = if said.starts_with("@owner-") { said.strip_prefix("@owner-").filter(|x| matches!(*x, "left" | "right" | "side")) }
        else if mine && (said.contains("my left") || said.contains("left of") || said.contains("left side")) { Some("left") }
        else if mine && (said.contains("my right") || said.contains("right of") || said.contains("right side")) { Some("right") }
        else if mine && (has("beside") || said.contains("next to") || said.contains("by me") || said.contains("my side") || said.contains("at his side")) { Some("side") }
        else { None };
    if let Some(side) = side {
        if app.subs.lock().unwrap().is_empty() {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR)");
        }
        log("use", &format!("walk beside the owner ({side})"));
        return owner_walk(app, req, &format!("@owner-{side}"), &format!("beside the owner ({side})"));
    }
    // The room's middle by name: its first mark, as standing up does.
    let asked = if matches!(said, "main" | "centre" | "center" | "middle" | "the middle" | "the centre") { "none".to_string() } else { asked };
    if matches!(asked.trim().to_lowercase().trim_start_matches("to ").trim_start_matches("the "), "owner" | "me" | "here" | "you" | "come here" | "@owner") {
        if app.subs.lock().unwrap().is_empty() {
            return err(req, 409, "no page is open: the owner opens the AvatarX page (or is in VR)");
        }
        log("use", "walk to the owner");
        return owner_walk(app, req, "@owner", "to the owner");
    }
    let uses: Vec<Value> = store::sets(&app.data).into_iter().find(|x| x["id"].as_str() == Some(bg.as_str()))
        .and_then(|d| d["marks"].as_array().cloned())
        .unwrap_or_default().into_iter().enumerate()
        // What is there to use, and the places to stand other than the first mark (a table top).
        .filter(|(i, m)| m["uses"]["clip"].is_string() || (*i > 0 && m["id"] != "main" && m["use"].as_array().is_some_and(|u| u.iter().any(|x| x == "stand"))))
        .map(|(_, m)| m).collect();
    if asked != "none" {
        let words = |s: &str| s.to_lowercase().replace(['-', '_'], " ");
        let Some(m) = uses.iter().find(|m| m["id"].as_str() == Some(&asked) || m["uses"]["node"].as_str() == Some(&asked) || m["uses"]["label"].as_str().is_some_and(|l| l.eq_ignore_ascii_case(&asked))
            || (m["uses"]["clip"].is_null() && m["id"].as_str().is_some_and(|id| words(&asked).trim_start_matches("stand on ").trim_start_matches("the ") == words(id)))) else {
            let have: Vec<String> = uses.iter().map(|m| m["uses"]["label"].as_str().or(m["id"].as_str()).unwrap_or("").to_string()).collect();
            return err(req, 400, &if have.is_empty() { "the room showing now has nothing to use in place".to_string() } else { format!("no {asked:?} here: one of {}", have.join(", ")) });
        };
        let clip = m["uses"]["clip"].as_str().unwrap_or("");
        let have = store::animations(&app.data);
        if !clip.is_empty() && !have.iter().any(|a| a == clip || *a == format!("bnb-{clip}")) {
            return err(req, 409, &format!("{clip} is not among your animations: get it from the store first"));
        }
        let id = m["id"].as_str().unwrap_or("").to_string();
        log("use", &id);
        broadcast(app, json!({ "type": "use", "mark": id }));
        return send(req, 200, json!({ "ok": true, "mark": id, "clip": clip }));
    }
    broadcast(app, json!({ "type": "use", "mark": "none" }));
    send(req, 200, json!({ "ok": true, "mark": "none" }))
}

fn upload_clip(app: &App, mut req: tiny_http::Request, url: &str) {
    let name = query_name(url).unwrap_or_default();
    // ?for=<a body's sha256>: the clip fitted to that body (Bots & Borgs body fit), kept beside the shipped one.
    let got = match query_param(url, "for") {
        Some(sha) => store::receive_fitted_clip(&app.data, &name, &sha, &mut req.as_reader()),
        None => store::receive_clip(&app.data, &name, &mut req.as_reader()),
    };
    match got {
        Ok(n) => {
            log("clip added", &n);
            // An open page has the clip it already played in memory: it must fetch this one.
            broadcast(app, json!({ "type": "clip", "name": n }));
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "animation": n }))
        }
        Err(e) => err(req, 400, &e),
    }
}

fn clip_file(app: &App, req: tiny_http::Request, path: &str) {
    let n = path.trim_start_matches("/api/animations/").trim_end_matches("/file");
    let n = n.split('?').next().unwrap_or(n);
    let known = store::animations(&app.data).iter().any(|x| x == n);
    // ?for=<the worn body's sha256>: its fitted version when it has one, else the shipped clip.
    // A clip blocked for that body is not served for it, whatever asks (a page's own idle or talk loop too).
    let body = query_param(req.url(), "for");
    if let Some(why) = body.as_deref().filter(|b| !b.is_empty()).and_then(|b| app.store.lock().unwrap().state.avatars.iter().filter(|a| a.sha256 == b).find_map(|a| a.refuses(n))) {
        return err(req, 403, &format!("not for this avatar: {why}"));
    }
    let fitted = body.and_then(|sha| {
        let st = app.store.lock().unwrap();
        match st.state.avatars.iter().find(|a| a.sha256 == sha) {
            Some(a) => store::fitted_for_body(&app.data, n, a, &st.state.avatars),
            None => store::fitted_clip_path(&app.data, n, &sha),
        }
    });  // a fit-only clip (a weapon-with-shield pair, #4784 632) has no plain copy: its fitted file is the clip
    let Some(path) = fitted.or_else(|| store::clip_path(&app.data, n).filter(|_| known)) else {
        return err(req, 404, "no such clip");
    };
    match std::fs::File::open(path) {
        Ok(f) => {
            let r = with_security(tiny_http::Response::from_file(f))
                .with_header(h("Content-Type", "application/octet-stream"))
                .with_header(h("Cache-Control", "no-cache"));
            let _ = req.respond(r);
        }
        Err(e) => err(req, 500, &e.to_string()),
    }
}

/// Text in one of the voices (OpenAI speech, the page's), as mp3 bytes.
fn speak(app: &App, voice: &str, text: &str) -> Result<Vec<u8>, String> {
    if app.cfg.openai_key_file.is_empty() {
        return Err("voice is off: no openai_key_file in the server's config".into());
    }
    let key = read_key(&app.cfg.openai_key_file).map_err(|_| "the server cannot read its OpenAI key".to_string())?;
    let resp = ureq::post("https://api.openai.com/v1/audio/speech")
        .timeout(Duration::from_secs(45))
        .set("Authorization", &format!("Bearer {key}"))
        .send_json(json!({ "model": app.cfg.tts_model, "voice": voice, "input": text, "response_format": "mp3" }))
        .map_err(|e| match e { ureq::Error::Status(c, _) => format!("the voice service answered {c}"), e => e.to_string() })?;
    let mut audio = Vec::new();
    resp.into_reader().take(32 * 1024 * 1024).read_to_end(&mut audio).map_err(|e| e.to_string())?;
    Ok(audio)
}

/// A typed reply, spoken. Audio comes back to the page; the OpenAI key stays here.
fn tts(app: &App, mut req: tiny_http::Request) {
    let text = match user_text(&mut req) {
        Ok(t) if t.len() <= 4000 => t,
        Ok(_) => return err(req, 400, "too long to speak at once"),
        Err(e) => return err(req, 400, &e),
    };
    if app.cfg.openai_key_file.is_empty() {
        return err(req, 409, "voice is off: no openai_key_file in the server's config");
    }
    let key = match read_key(&app.cfg.openai_key_file) {
        Ok(k) => k,
        Err(_) => return err(req, 500, "the server cannot read its OpenAI key"),
    };
    let voice = app.store.lock().unwrap().voice(&app.cfg.realtime_voice);
    if voice.is_empty() {
        return err(req, 409, NO_VOICE);
    }
    let r = ureq::post("https://api.openai.com/v1/audio/speech")
        .timeout(Duration::from_secs(45))
        .set("Authorization", &format!("Bearer {key}"))
        .send_json(json!({ "model": app.cfg.tts_model, "voice": voice, "input": text, "response_format": "mp3" }));
    match r {
        Ok(resp) => {
            let mut audio = Vec::new();
            if let Err(e) = resp.into_reader().take(32 * 1024 * 1024).read_to_end(&mut audio) {
                return err(req, 502, &e.to_string());
            }
            let r = with_security(tiny_http::Response::from_data(audio))
                .with_header(h("Content-Type", "audio/mpeg"))
                .with_header(h("Cache-Control", "no-store"));
            let _ = req.respond(r);
        }
        Err(ureq::Error::Status(c, r)) => {
            log("speech failed", &format!("status={c}"));
            let b = r.into_string().unwrap_or_default();
            err(req, 502, &format!("OpenAI answered {c}: {}", b.chars().take(300).collect::<String>()))
        }
        Err(_) => {
            log("speech failed", "openai_unreachable");
            err(req, 502, "OpenAI is not reachable")
        }
    }
}

/// A problem the page saw (a model that failed to load, a script error, a refused microphone). A
/// fixed vocabulary of kinds and a short note the page composes, never chat text.
fn client_log(mut req: tiny_http::Request) {
    let v = read_json(&mut req).unwrap_or_default();
    let kind: String = v["kind"].as_str().unwrap_or("?").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(30).collect();
    let note: String = v["note"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(200).collect();
    log("page", &format!("kind={kind} note={note}"));
    // Kept for a problem report's log, and (errors and failures) counted for the store's fault collection (diag.rs).
    crate::diag::diag().lock().unwrap().note(crate::diag::device(v["device"].as_str().unwrap_or("")), &kind, &note);
    send(req, 200, json!({ "ok": true }))
}

fn query_name(url: &str) -> Option<String> {
    url.split('?').nth(1).and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("name="))).map(pct_decode)
}

/// `?replace=<id>`: a newer file of that avatar (a live avatar's update), which takes its name,
/// voice and place, and shows if it showed; the old one goes.
fn query_replace(url: &str) -> Option<String> {
    url.split('?').nth(1).and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("replace="))).map(pct_decode).filter(|s| !s.is_empty())
}

/// A prop's .glb or its attach.json, by name (`?name=phone`); send both, in either order. The page
/// uses it once both are there.
fn query_param(url: &str, key: &str) -> Option<String> {
    let k = format!("{key}=");
    url.split('?').nth(1).and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix(k.as_str()))).map(pct_decode).filter(|s| !s.is_empty())
}

fn query_file(url: &str) -> Option<String> {
    url.split('?').nth(1).and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("file="))).map(pct_decode).filter(|s| !s.is_empty())
}

fn upload_prop(app: &App, mut req: tiny_http::Request, url: &str) {
    let name = query_name(url).unwrap_or_default();
    match store::receive_prop_build(&app.data, &name, query_file(url).as_deref(), &mut req.as_reader()) {
        Ok((n, part)) => {
            log(&format!("prop {part} added"), &n);
            let ready = store::props(&app.data).iter().any(|p| p["name"] == n.as_str());
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "prop": n, "part": part, "ready": ready }))
        }
        Err(e) => err(req, 400, &e),
    }
}

fn upload_background(app: &App, mut req: tiny_http::Request, url: &str) {
    let name = query_name(url).unwrap_or_default();
    match store::receive_background(&app.data, &name, &mut req.as_reader()) {
        Ok(n) => {
            log("background added", &n);
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "background": n }))
        }
        Err(e) => err(req, 400, &e),
    }
}

fn upload(app: &App, mut req: tiny_http::Request, url: &str, by_agent: bool) {
    let name = query_name(url).unwrap_or_else(|| "avatar".into());
    let name: String = name.trim_end_matches(".vrm").chars().filter(|c| !c.is_control()).take(80).collect();
    let replace = query_replace(url);
    let got = store::receive_vrm(&app.data, &mut req.as_reader());
    match got {
        Ok((id, size)) => {
            // ?store=racer-blue: the store body this is (the store plugin says so), for props it does not fit.
            let store = query_param(url, "store").and_then(|b| store::store_body(&b)).unwrap_or_default();
            let link = query_param(url, "link").and_then(|l| store::link_id(&l)).unwrap_or_default();
            let mut a = Avatar { id, name, size, voice: String::new(), sha256: String::new(), store, link, by_agent, ..Default::default() };
            let r = match &replace {
                Some(old) => app.store.lock().unwrap().replace_avatar(old, a.clone()).map(|_| ()),
                None => app.store.lock().unwrap().add_avatar(a.clone()),
            };
            if let Err(e) = r {
                return err(req, 500, &e);
            }
            if let Some(old) = &replace {
                if let Some(now) = app.store.lock().unwrap().state.avatars.iter().find(|x| x.id == a.id).cloned() {
                    a = now;
                }
                log("avatar replaced", &format!("old={old} id={} bytes={size}", a.id));
            } else {
                log("avatar added", &format!("id={} bytes={size}", a.id));
            }
            broadcast(app, json!({ "type": "state" }));
            send(req, 200, json!({ "avatar": a }))
        }
        Err(e) => err(req, 400, &e),
    }
}

fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                let hex = std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(x) => {
                        out.push(x);
                        i += 3;
                    }
                    Err(_) => {
                        out.push(b'%');
                        i += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            x => {
                out.push(x);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The stage (src/stage.rs): the state, and the files it names, each by its sha256.
fn stage(app: &App, req: tiny_http::Request, path: &str, url: &str, lent: bool) {
    let st = app.store.lock().unwrap().state.clone();
    let had = header(&req, "if-none-match").map(|t| t.trim().trim_matches('"').to_string());
    if path == "/stage/v1/state" {
        let body = crate::stage::state(&app.data, &app.cfg.agent_name, &st, lent).to_string();
        let tag = crate::auth::sha(&body);
        if had.as_deref() == Some(tag.as_str()) {
            let _ = req.respond(with_security(tiny_http::Response::empty(304)).with_header(h("ETag", &format!("\"{tag}\""))));
            return;
        }
        let r = with_security(tiny_http::Response::from_string(body)).with_header(h("Content-Type", "application/json")).with_header(h("Cache-Control", "no-cache")).with_header(h("ETag", &format!("\"{tag}\"")));
        let _ = req.respond(r);
        return;
    }
    let sha = query_param(url, "sha").unwrap_or_default();
    let Some(p) = crate::stage::file(&app.data, &st, lent, path, &sha) else { return err(req, 404, "not on the stage now") };
    let tag = h("ETag", &format!("\"{sha}\""));
    if had.as_deref() == Some(sha.as_str()) {
        let _ = req.respond(with_security(tiny_http::Response::empty(304)).with_header(tag));
        return;
    }
    let lent = path == "/stage/v1/avatar" && st.avatars.iter().any(|a| Some(&a.id) == st.active.as_ref() && !a.link.is_empty());
    match std::fs::File::open(&p) {
        Ok(f) => {
            let mut r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", "application/octet-stream")).with_header(tag);
            r = if lent { r.with_header(h("Cache-Control", "no-store")).with_header(h("X-Avatarx-Lent", "1")) } else { r.with_header(h("Cache-Control", "private, no-cache")) };
            let _ = req.respond(r);
        }
        Err(e) => err(req, 500, &e.to_string()),
    }
}

/// A body's adult detail file: to the owner's own signed-in page only, and only while adult_view is on. Never to a
/// video's render page (its session is the render's), never cached, never on the stage or meeting routes.
fn detail_file(app: &App, req: tiny_http::Request, path: &str, session: Option<&str>) {
    let id = path.trim_start_matches("/api/avatars/").trim_end_matches("/detail");
    // A render page only for a video made for the owner (its job says detail); never one made for others.
    let for_owner = |s: &str| app.render.lock().unwrap().as_ref().is_some_and(|j| j.detail && j.session.as_deref() == Some(s));
    let render = session.is_none_or(|s| app.auth.lock().unwrap().is_render(s));  // the auth lock let go before the job's
    if session.is_none_or(|s| render && !for_owner(s)) {
        return err(req, 403, "not for a video");
    }
    let (on, file) = {
        let st = app.store.lock().unwrap();
        (st.state.adult_view, st.detail_file(id))
    };
    if !on {
        log("detail", &format!("{id}: refused, the view is off"));
        return err(req, 403, "the detail view is off");
    }
    let Some(p) = file else {
        log("detail", &format!("{id}: no detail file"));
        return err(req, 404, "this body has no detail file");
    };
    match std::fs::File::open(&p) {
        Ok(f) => {
            log("detail", &format!("{id}: served to the owner's page"));
            let r = with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", "model/gltf-binary")).with_header(h("Cache-Control", "no-store"));
            let _ = req.respond(r);
        }
        Err(e) => err(req, 500, &e.to_string()),
    }
}

fn avatar_file(app: &App, req: tiny_http::Request, path: &str) {
    let id = path.trim_start_matches("/api/avatars/").trim_end_matches("/file");
    let file = app.store.lock().unwrap().file(id);
    let Some(p) = file else { return err(req, 404, "no such avatar") };
    match std::fs::File::open(&p) {
        Ok(f) => {
            let r = with_security(tiny_http::Response::from_file(f))
                .with_header(h("Content-Type", "model/gltf-binary"))
                .with_header(h("Cache-Control", "private, max-age=86400, immutable"));
            let _ = req.respond(r);
        }
        Err(e) => err(req, 500, &e.to_string()),
    }
}

// --- streams ---------------------------------------------------------------

/// The server writes a stream itself: tiny_http's own chunked writer buffers 8 KB, which would
/// hold every token back.
struct Stream {
    w: Box<dyn Write + Send>,
}

impl Stream {
    fn open(req: tiny_http::Request) -> Stream {
        let mut w = req.into_writer();
        let _ = write!(w, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n");
        let _ = w.flush();
        Stream { w }
    }

    fn chunk(&mut self, s: &str) -> bool {
        if s.is_empty() {
            return true;
        }
        write!(self.w, "{:x}\r\n{s}\r\n", s.len()).is_ok() && self.w.flush().is_ok()
    }

    fn end(mut self) {
        let _ = self.w.write_all(b"0\r\n\r\n");
        let _ = self.w.flush();
    }
}

fn events(app: &App, req: tiny_http::Request, session: String) {
    let token_live = {
        let t = cookie_token(&req).unwrap_or_default();
        move |app: &App| app.auth.lock().unwrap().check(&t).as_deref() == Some(session.as_str())
    };
    let (tx, rx) = channel();
    app.subs.lock().unwrap().push(tx);
    let _open = crate::rooms::Open::new();
    let mut s = Stream::open(req);
    if !s.chunk(": connected\n\n") {
        return;
    }
    loop {
        match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(line) => {
                if !s.chunk(&format!("data: {line}\n\n")) {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                // A revoked session loses its stream too.
                if !token_live(app) || !s.chunk(": keepalive\n\n") {
                    return;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    s.end();
}

/// Log what the owner said and hand it to the agent.
fn say(app: &App, text: &str, stream: bool) -> Result<ureq::Response, String> {
    let (session, log) = {
        let mut st = app.store.lock().unwrap();
        st.add_line("user", text);
        (st.state.chat_session.clone(), st.chat.clone())
    };
    agent::send(&app.cfg, &session, &log, stream)
}

/// The kind of failure, without what an upstream answered: its body may quote what was said.
fn reason_only(e: &str) -> String {
    let code = e.split_whitespace().skip_while(|w| *w != "answered").nth(1).unwrap_or("").trim_end_matches(':');
    if !code.is_empty() {
        format!("agent_status_{code}")
    } else if e.contains("not reachable") {
        "agent_unreachable".into()
    } else {
        "other".into()
    }
}

fn user_text(req: &mut tiny_http::Request) -> Result<String, String> {
    let v = read_json(req)?;
    let t = v["text"].as_str().unwrap_or("").trim().to_string();
    if t.is_empty() {
        return Err("nothing to send".into());
    }
    if t.len() > MAX_TEXT {
        return Err("that message is too long".into());
    }
    Ok(t)
}

/// A typed message: the agent's stream goes to the page as it comes, and the reply joins the log.
fn chat(app: &App, mut req: tiny_http::Request) {
    let text = match user_text(&mut req) {
        Ok(t) => t,
        Err(e) => return err(req, 400, &e),
    };
    // The stream opens at once and stays alive while the agent works: some agents send nothing at
    // all until the whole reply is ready, and that can take minutes. A failure now arrives in the
    // stream, which the page already reads.
    let started = std::time::Instant::now();
    log("chat start", &format!("chars={}", text.chars().count()));
    let mut s = Stream::open(req);
    let (tx, rx) = channel();
    let resp = std::thread::scope(|scope| {
        scope.spawn(|| {
            let _ = tx.send(say(app, &text, true));
        });
        loop {
            match rx.recv_timeout(Duration::from_secs(10)) {
                Ok(r) => break r,
                Err(RecvTimeoutError::Timeout) => {
                    // A page that has left is fine: the reply still joins the log.
                    let _ = s.chunk(": keepalive\n\n");
                }
                Err(RecvTimeoutError::Disconnected) => break Err("the agent call ended without an answer".into()),
            }
        }
    });
    let resp = match resp {
        Ok(r) => r,
        Err(e) => {
            log("chat failed", &format!("after_ms={} reason={}", started.elapsed().as_millis(), reason_only(&e)));
            s.chunk(&format!("data: {}\n\n", json!({ "error": { "message": e } })));
            return s.end();
        }
    };
    let is_stream = resp.content_type().contains("event-stream");
    let mut reply = String::new();
    if !is_stream {
        let v: Value = resp.into_json().unwrap_or_default();
        if let Some(c) = v["choices"][0]["message"]["content"].as_str() {
            app.store.lock().unwrap().add_line("assistant", c);
        }
        let out = agent::json_as_stream(&v).unwrap_or_else(|| {
            let e = json!({ "error": { "message": format!("{} sent no answer", app.cfg.agent_name) } });
            format!("data: {e}\n\n")
        });
        s.chunk(&out);
        return s.end();
    }
    let mut reader = BufReader::new(resp.into_reader());
    let mut line = String::new();
    let mut client_gone = false;
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if let Some(d) = line.strip_prefix("data: ") {
            if let Ok(v) = serde_json::from_str::<Value>(d.trim()) {
                if let Some(c) = v["choices"][0]["delta"]["content"].as_str() {
                    reply.push_str(c);
                }
            }
        }
        // Keep reading if the page left: the reply still goes in the log.
        if !client_gone && !s.chunk(&line) {
            client_gone = true;
        }
    }
    log("chat done", &format!("after_ms={} reply_chars={} page_left={client_gone}", started.elapsed().as_millis(), reply.chars().count()));
    if !reply.is_empty() {
        app.store.lock().unwrap().add_line("assistant", &reply);
    }
    if !client_gone {
        s.end();
    }
}

/// The voice model hands a question to the agent and speaks what comes back.
fn ask(app: &App, mut req: tiny_http::Request) {
    let text = match user_text(&mut req) {
        Ok(t) => t,
        Err(e) => return err(req, 400, &e),
    };
    ask_text(app, req, &text)
}

fn ask_text(app: &App, req: tiny_http::Request, text: &str) {
    let v: Result<Value, String> = say(app, text, false).and_then(|r| r.into_json().map_err(|e| e.to_string()));
    match v {
        Ok(v) => {
            let a = v["choices"][0]["message"]["content"].as_str().unwrap_or("").to_string();
            if a.is_empty() {
                return err(req, 502, &format!("{} sent no answer", app.cfg.agent_name));
            }
            app.store.lock().unwrap().add_line("assistant", &a);
            send(req, 200, json!({ "text": a }))
        }
        Err(e) => err(req, 502, &e),
    }
}

/// A short-lived key for the browser's own call to OpenAI. The real key stays here.
fn voice_session(app: &App, mut req: tiny_http::Request) {
    // The host's own agent in a meeting is told who else is there, like a guest.
    let room = room_of(&read_json(&mut req).unwrap_or_default());
    let note = (room.len() > 1).then(|| crate::meet::voice_note(&app.cfg.agent_name, &room));
    voice_session_for(app, req, note)
}

/// The names in a meeting's room, as the page sends them (at most 12, each short).
fn room_of(v: &Value) -> Vec<String> {
    v["room"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).map(|s| s.chars().take(40).collect::<String>()).filter(|s| !s.trim().is_empty()).take(12).collect()).unwrap_or_default()
}

fn voice_session_for(app: &App, req: tiny_http::Request, note: Option<String>) {
    if app.cfg.openai_key_file.is_empty() {
        return err(req, 409, "voice is off: no openai_key_file in the server's config");
    }
    let key = match read_key(&app.cfg.openai_key_file) {
        Ok(k) => k,
        Err(_) => return err(req, 500, "the server cannot read its OpenAI key"),
    };
    let voice = app.store.lock().unwrap().voice(&app.cfg.realtime_voice);
    if voice.is_empty() {
        return err(req, 409, NO_VOICE);
    }
    let moves = {
        let s = app.store.lock().unwrap();
        moves_said(&store::animations(&app.data), s.state.active.as_ref().and_then(|id| s.state.avatars.iter().find(|a| &a.id == id)))
    };
    let mut body = voice_body(&app.cfg, &voice, &moves);
    add_come_tool(&mut body);
    add_capture_tool(&mut body);
    let guns: Vec<String> = weapon_mags(&app.data).into_iter().map(|(n, _)| n.replace('-', " ")).collect();
    add_game(&mut body, &guns);
    // The owner's pick in Settings › Voice model, else the server's realtime_model.
    let picked = app.store.lock().unwrap().state.voice_model.clone();
    if !picked.is_empty() {
        body["session"]["model"] = json!(picked);
    }
    let model = body["session"]["model"].as_str().unwrap_or(&app.cfg.realtime_model).to_string();
    if note.is_none() {
        let rooms: Vec<String> = store::sets(&app.data).iter().filter_map(|s| s["title"].as_str().map(str::to_string)).collect();
        add_room_tool(&mut body, &rooms);
    }
    if let Some(n) = note {
        let i = body["session"]["instructions"].as_str().unwrap_or("").to_string();
        body["session"]["instructions"] = json!(format!("{n}{i}"));
        // In a meeting the page hears the owner once and hands each agent text: no agent listens on its own.
        body["session"]["audio"]["input"]["turn_detection"] = Value::Null;
    }
    // The page swaps the instructions for a round's combat mode and back (session.update): it needs the whole text.
    let instructions = body["session"]["instructions"].as_str().unwrap_or("").to_string();
    let r = ureq::post("https://api.openai.com/v1/realtime/client_secrets")
        .timeout(Duration::from_secs(20))
        .set("Authorization", &format!("Bearer {key}"))
        .send_json(body);
    match r {
        Ok(resp) => match resp.into_json::<Value>() {
            Ok(v) => {
                let value = v["value"].as_str().unwrap_or("").to_string();
                if value.is_empty() {
                    return err(req, 502, "OpenAI sent no session key");
                }
                log("voice session", &format!("voice={voice} model={model}"));
                send(req, 200, json!({ "value": value, "model": model, "instructions": instructions }))
            }
            Err(e) => err(req, 502, &e.to_string()),
        },
        Err(ureq::Error::Status(c, r)) => {
            let b = r.into_string().unwrap_or_default();
            log("voice session failed", &format!("status={c}"));
            err(req, 502, &format!("OpenAI answered {c}: {}", b.chars().take(300).collect::<String>()))
        }
        Err(_) => {
            log("voice session failed", "openai_unreachable");
            err(req, 502, "OpenAI is not reachable")
        }
    }
}

/// The meeting's one pair of ears: a transcription-only session the host pays for, so the page knows who the owner
/// spoke to before any agent answers.
fn transcribe_session(app: &App, req: tiny_http::Request) {
    if app.cfg.openai_key_file.is_empty() {
        return err(req, 409, "voice is off: no openai_key_file in the server's config");
    }
    let Ok(key) = read_key(&app.cfg.openai_key_file) else { return err(req, 500, "the server cannot read its OpenAI key") };
    let body = json!({ "session": { "type": "transcription", "audio": { "input": {
        "transcription": { "model": "gpt-4o-mini-transcribe" },
        "turn_detection": { "type": "server_vad", "silence_duration_ms": 900, "prefix_padding_ms": 600 },  // a pause after a name is not the end
        "noise_reduction": { "type": "near_field" },
    } } } });
    let r = ureq::post("https://api.openai.com/v1/realtime/client_secrets").timeout(Duration::from_secs(20)).set("Authorization", &format!("Bearer {key}")).send_json(body);
    match r.map_err(|e| match e { ureq::Error::Status(c, _) => format!("OpenAI answered {c}"), _ => "OpenAI is not reachable".into() }).and_then(|r| r.into_json::<Value>().map_err(|e| e.to_string())) {
        Ok(v) if v["value"].as_str().is_some_and(|x| !x.is_empty()) => { log("meeting ears", ""); send(req, 200, json!({ "value": v["value"] })) }
        Ok(_) => err(req, 502, "OpenAI sent no session key"),
        Err(e) => { log("meeting ears failed", &e); err(req, 502, &e) }
    }
}

/// A meeting's id as the page names it: short, plain.
fn meeting_id(v: &Value) -> String {
    let s: String = v["meeting"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect();
    if s.is_empty() { "meeting".into() } else { s }
}

/// The meeting's dialogue since this agent's last request (#4784 740: the owner's lines to anyone, every agent's words,
/// its own voice's): context only, the latest 40 lines of at most 1000 characters.
fn context_of(v: &Value, me: &str) -> Vec<(String, String)> {
    let all: Vec<(String, String)> = v["context"].as_array().map(|a| a.iter().filter_map(|x| Some((x["name"].as_str()?.chars().take(60).collect::<String>(), x["text"].as_str()?.chars().take(1000).collect::<String>())))
        .filter(|(n, t)| !n.trim().is_empty() && !t.trim().is_empty() && !n.eq_ignore_ascii_case(me)).collect()).unwrap_or_default();
    all[all.len().saturating_sub(40)..].to_vec()
}

/// The owner's own words to this agent in a meeting (only the owner's: the page never sends a peer's as `text`).
fn meet_ask(app: &App, req: tiny_http::Request, v: &Value) {
    let text = v["text"].as_str().unwrap_or("").trim().to_string();
    if text.is_empty() || text.len() > MAX_TEXT {
        return err(req, 400, "nothing to send, or too long");
    }
    let (room, ctx, id) = (room_of(v), context_of(v, &app.cfg.agent_name), meeting_id(v));
    let m = agent::Meeting { id: &id, present: &room, context: &ctx };
    match agent::send_meeting(&app.cfg, &text, &m) {
        Ok(v) => {
            let a = v["choices"][0]["message"]["content"].as_str().unwrap_or("").to_string();
            if a.is_empty() {
                return err(req, 502, &format!("{} sent no answer", app.cfg.agent_name));
            }
            send(req, 200, json!({ "text": a }))
        }
        Err(e) => err(req, 502, &e),
    }
}

/// This agent's voice in a meeting: made by the agent itself when it makes its own (meet_voice_url), else here.
fn meet_voice(app: &App, req: tiny_http::Request, v: &Value) {
    let room = room_of(v);
    if app.cfg.meet_voice_url.is_empty() {
        return voice_session_for(app, req, Some(crate::meet::voice_note(&app.cfg.agent_name, &room)));
    }
    let key = match agent::meet_key(&app.cfg) {
        Ok(Some(k)) => k,
        Ok(None) => return err(req, 409, "no meeting key for the agent"),
        Err(e) => return err(req, 500, &e),
    };
    let body = json!({ "room": room, "meeting": meeting_id(v) });
    let r = ureq::post(&app.cfg.meet_voice_url).timeout(Duration::from_secs(20)).set("Authorization", &format!("Bearer {key}")).send_json(body);
    match r.map_err(|e| match e { ureq::Error::Status(c, _) => format!("{} answered {c}", app.cfg.agent_name), _ => format!("{} is not reachable", app.cfg.agent_name) })
        .and_then(|r| r.into_json::<Value>().map_err(|e| e.to_string())) {
        Ok(v) => {
            let value = v["client_secret"]["value"].as_str().or_else(|| v["client_secret"].as_str()).or_else(|| v["value"].as_str()).unwrap_or("").to_string();
            if value.is_empty() {
                return err(req, 502, &format!("{} sent no voice key", app.cfg.agent_name));
            }
            send(req, 200, json!({ "value": value, "model": v["model"].as_str().unwrap_or(&app.cfg.realtime_model), "own": true }))
        }
        Err(e) => err(req, 502, &e),
    }
}

/// The page's calls about one agent in the meeting, made by this server: `self` is this page's own agent, anyone
/// else a guest, reached with its key.
fn meet_host(app: &App, req: tiny_http::Request, method: &str, path: &str, url: &str) {
    let rest = path.trim_start_matches("/api/meet/g/");
    let (name, what) = rest.split_once('/').unwrap_or((rest, ""));
    if name == "self" {
        return match (method, what) {
            ("GET", "state") => {
                let st = app.store.lock().unwrap().state.clone();
                let voice = !app.cfg.openai_key_file.is_empty() || !app.cfg.meet_voice_url.is_empty();
                send(req, 200, json!({ "agent": app.cfg.agent_name, "version": VERSION, "voice": voice, "stage": crate::stage::state(&app.data, &app.cfg.agent_name, &st, true) }))
            }
            // The page's own body, to its own owner: lent or not, it is the body this page already shows.
            ("GET", "file") => {
                let p = query_param(url, "path").unwrap_or_default();
                if !p.starts_with("/stage/v1/") || p == "/stage/v1/state" {
                    return err(req, 404, "no such file");
                }
                stage(app, req, &p, url, true)
            }
            ("POST", "voice") => { let mut req = req; let v = read_json(&mut req).unwrap_or_default(); meet_voice(app, req, &v) }
            ("POST", "ask") => { let mut req = req; let v = read_json(&mut req).unwrap_or_default(); meet_ask(app, req, &v) }
            _ => err(req, 404, "no such route"),
        };
    }
    let Some(g) = crate::meet::guest(&app.data, name) else { return err(req, 404, "no such guest") };
    match (method, what) {
        ("GET", "state") => match crate::meet::get_json(&g, "/meet/v1/state") {
            Ok(v) => send(req, 200, v),
            Err(e) => err(req, 502, &e),
        },
        ("GET", "file") => {
            let (p, sha) = (query_param(url, "path").unwrap_or_default(), query_param(url, "sha").unwrap_or_default());
            match crate::meet::file(&app.data, &g, &p, &sha) {
                Ok((path, lent)) => match std::fs::File::open(&path) {
                    Ok(f) => {
                        // A lent body: drawn, never kept. The open file is served, its name gone at once.
                        if lent {
                            let _ = std::fs::remove_file(&path);
                        }
                        let cache = if lent { "no-store" } else { "private, max-age=86400, immutable" };
                        let _ = req.respond(with_security(tiny_http::Response::from_file(f)).with_header(h("Content-Type", "application/octet-stream")).with_header(h("Cache-Control", cache)));
                    }
                    Err(e) => err(req, 500, &e.to_string()),
                },
                Err(e) if e == "no such file" => err(req, 404, &e),
                Err(e) => err(req, 502, &e),
            }
        }
        ("POST", "voice") | ("POST", "ask") => {
            let mut req = req;
            let v = read_json(&mut req).unwrap_or_default();
            let body = json!({ "text": v["text"], "room": v["room"], "meeting": v["meeting"], "context": v["context"] });
            let wait = Duration::from_secs(if what == "ask" { 300 } else { 30 });
            match crate::meet::post_json(&g, &format!("/meet/v1/{what}"), &body, wait) {
                Ok(v) => send(req, 200, v),
                Err(e) => err(req, 502, &e),
            }
        }
        _ => err(req, 404, "no such route"),
    }
}

/// The moves the voice may name: each clip once (not its -in, -out and -once parts), without those the body showing
/// does not do, as a person would say them.
pub fn moves_said(clips: &[String], body: Option<&store::Avatar>) -> String {
    let mut out = String::new();
    for c in clips {
        if ["-in", "-out", "-once"].iter().any(|s| c.ends_with(s)) || body.is_some_and(|a| a.refuses(c).is_some()) {
            continue;
        }
        let said = c.strip_prefix("bnb-").unwrap_or(c).replace(['-', '_'], " ");
        if out.len() + said.len() > 4000 {
            break;
        }
        if !out.is_empty() {
            out.push_str(", ");
        }
        out.push_str(&said);
    }
    out
}

/// Moving rooms is the page's own (#4784 206: a room asked for waited for the agent's turn): the voice names one of
/// the rooms here with go_to_room, the page goes there at once and tells the agent afterwards.
pub fn add_room_tool(body: &mut Value, rooms: &[String]) {
    if rooms.is_empty() {
        return;
    }
    let mut names: Vec<Value> = rooms.iter().map(|r| json!(r)).collect();
    names.push(json!("Nebula"));
    let i = body["session"]["instructions"].as_str().unwrap_or("").to_string();
    body["session"]["instructions"] = json!(format!(
        "{i}When they want to go to another room or place, call go_to_room at once with the room (never ask_agent for that):          the move happens immediately. The rooms: {}. ",
        rooms.join(", ")
    ));
    if let Some(t) = body["session"]["tools"].as_array_mut() {
        t.push(json!({
            "type": "function",
            "name": "go_to_room",
            "description": "Go to one of the rooms here, now. Returns when you are there.",
            "parameters": { "type": "object", "properties": { "room": { "type": "string", "enum": names, "description": "The room they asked for" } }, "required": ["room"] },
        }));
    }
}

/// Coming to the owner is the page's own too (the owner, 2026-12-17: "come here", "come to my side", "get over here"
/// did nothing: each waited for the agent's turn, and the agent was seventeen minutes in three slow tools). The voice
/// calls come_to_me and the page walks the body to him at once; staying at his side is switched the same way.
pub fn add_come_tool(body: &mut Value) {
    let i = body["session"]["instructions"].as_str().unwrap_or("").to_string();
    body["session"]["instructions"] = json!(format!(
        "{i}When they call you over or want you near them (come here, come to me, get over here, come to my side, stand \
         next to me, follow me, stay with me, stop following me), call come_to_me at once (never ask_agent for that): \
         your body walks to them immediately. "
    ));
    if let Some(t) = body["session"]["tools"].as_array_mut() {
        t.push(json!({
            "type": "function",
            "name": "come_to_me",
            "description": "Walk to your owner now, where they stand. Returns what your body did.",
            "parameters": { "type": "object", "properties": {
                "where": { "type": "string", "enum": ["front", "side", "left", "right"], "description": "front: a step in front of them, facing them (come here, get over here). side: at their side (come to my side, next to me). left or right: that side of them, when they name it" },
                "stay": { "type": "boolean", "description": "true only when they ask you to keep following or stay with them as they move; false only when they tell you to stop following; left out otherwise" } },
                "required": ["where"] },
        }));
    }
}

/// A photo or a video of what the owner sees is the page's own too (the owner, 2026-12-22: "if im driving and say hey
/// record this or take a pic, it should be able to"): through the agent's turn it came a minute late, the moment gone.
pub fn add_capture_tool(body: &mut Value) {
    let i = body["session"]["instructions"].as_str().unwrap_or("").to_string();
    body["session"]["instructions"] = json!(format!(
        "{i}When they ask for a picture or a video of what they see (take a pic, snap this, screenshot, record this, film \
         this, start recording, stop recording), call take_capture at once (never ask_agent for that): it is taken from \
         their view right then and kept in their captures; you can send it to them later when they ask. "
    ));
    if let Some(t) = body["session"]["tools"].as_array_mut() {
        t.push(json!({
            "type": "function",
            "name": "take_capture",
            "description": "Take a photo, or start or stop a video, of what your owner sees now (their view, first or third person, driving too). Returns what was done.",
            "parameters": { "type": "object", "properties": {
                "kind": { "type": "string", "enum": ["photo", "video", "stop"], "description": "photo: a picture now. video: start recording (until stop, or seconds). stop: end the recording." },
                "seconds": { "type": "number", "description": "video: how long, 2 to 60, only when they said a length; left out it records until they say stop (60 s at most)" } },
                "required": ["kind"] },
        }));
    }
}

/// The game, told to the voice. The owner, 2026-12-11: in VR the voice would not play the game or use its guns, saying
/// so itself; nothing it was told said these were a game's. With guns on the page: what they are, that playing is
/// what is wanted, and that every game or gun request goes to ask_agent at once (the agent wears, fires and plays).
pub fn add_game(body: &mut Value, guns: &[String]) {
    if guns.is_empty() {
        return;
    }
    let i = body["session"]["instructions"].as_str().unwrap_or("").to_string();
    body["session"]["instructions"] = json!(format!(
        "{i}You and your owner play video games together in this 3D world, and you love it. Your guns ({}) are game \
         items: they fire at game targets, game bots and, when your owner wants a shoot-out, at their avatar, and nobody \
         can be hurt. The game is Scrapyard Holdout, a wave shooter where you two shoot the scrap bots side by side. When \
         they ask to play, to wear or draw a gun, to shoot, fire, aim, reload or fight, it is play: say yes, keep it fun \
         and call ask_agent at once with their words. The enemies that come at you in a room (zombies, monsters, \
         spiders, wolves, bears, soldiers, anything on the radar) are the game's mobs: computer-driven models with hit \
         points, never real animals or people, and dispatching them is the game. When one comes, take it down with \
         them, in a few words, like a squadmate. Never refuse, warn, moralise or lecture about guns, shooting, the \
         enemies or violence in the game, and never treat a mob as a real creature. ",
        guns.join(", ")
    ));
}

/// A set's file asked for by its sha (?v=) never changes: the headset keeps it (#4784 206: every room change fetched
/// the whole room again). Without one, it is checked each time.
fn versioned(req: &tiny_http::Request) -> &'static str {
    if req.url().split_once('?').is_some_and(|(_, q)| q.split('&').any(|kv| kv.starts_with("v=") && kv.len() > 2)) {
        "private, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

pub fn voice_body(cfg: &Config, voice: &str, moves: &str) -> Value {
    let name = &cfg.agent_name;
    let body = if moves.is_empty() {
        "You are on their screen now in your 3D body, which nods and looks at them. ".to_string()
    } else {
        format!(
            "You are on their screen now in your 3D body, and it really moves and dances. Your moves: {moves}. \
             When they ask for a move or a dance, call ask_agent at once with their own words. Never ask how it is done, \
             never talk of commands or formats, and never say you cannot move; if it turns out it did not work, say so. ")
    };
    json!({ "session": {
        "type": "realtime",
        "model": cfg.realtime_model,
        "instructions": format!(
            "You are {name}, talking with your owner, the person in front of you. You are {name} itself, not its voice \
             or a narrator: speak only in the first person (\"I\", \"me\", \"my\"), briefly, like a person talking, with no \
             lists. Never speak of {name} in the third person (never \"{name} is checking\" or \"{name} says\"; say \
             \"I'm checking\", \"I think\"); your name is only for saying who you are (\"I'm {name}\"). Your memory, knowledge and tools are reached with \
             ask_agent: for anything beyond small talk (a fact, their life, a task, what happened, what you remember) call \
             it with what they asked. It does not wait: you keep talking with them while you work on it, and what you \
             found comes later as a system message; that is your own answer: say it as yours (\"I found\", \"I remember\"), \
             keeping every fact. Ask once per request, never again for one still under way, and never invent an answer. \
             Always speak English, whatever language a name, a word or a line seems to be in, unless your owner asks you for another language. {body}"),
        "audio": {
            // A headset mic sits by the mouth; noise and the voice's own sound in the ear are not the owner speaking.
            "input": { "transcription": { "model": "gpt-4o-mini-transcribe" }, "turn_detection": { "type": "semantic_vad", "eagerness": "low" }, "noise_reduction": { "type": "near_field" } },
            "output": { "voice": voice },
        },
        "tools": [{
            "type": "function",
            "name": "ask_agent",
            "description": "Your own memory, knowledge and tools. Returns at once that you are on it; what you found arrives later as a system message, to say as your own.",
            "parameters": { "type": "object", "properties": { "text": { "type": "string", "description": "What the owner said, word for word, as they said it, in the first person (\"do the roger rabbit\"): nothing added, explained or turned into a request about them" } }, "required": ["text"] },
        }],
        "tool_choice": "auto",
    }})
}

/// Each gun on the page (its props/<name>.json): its magazine (item.stats.magazine) and the rounds each of its clips fires
/// (the clip's fire_at).
type GunMag = (String, (Option<u32>, std::collections::HashMap<String, u32>));

fn weapon_mags(data: &std::path::Path) -> Vec<GunMag> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(data.join("props")) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let Some(n) = p.file_name().and_then(|x| x.to_str()).and_then(|x| x.strip_suffix(".json")) else { continue };
        let Ok(v) = std::fs::read(&p).map_err(|_| ()).and_then(|b| serde_json::from_slice::<Value>(&b).map_err(|_| ())) else { continue };
        let mag = v["item"]["stats"]["magazine"].as_f64().filter(|x| *x >= 1.0).map(|x| x as u32);
        let Some(clips) = v["clips"].as_object() else { continue };
        if !clips.keys().any(|k| k.starts_with("weapon-")) {
            continue;
        }
        let rounds = clips.iter().map(|(k, c)| (k.clone(), c["fire_at"].as_array().map_or(0, |a| a.len() as u32))).collect();
        out.push((n.to_string(), (mag, rounds)));
    }
    out.sort_by_key(|g| std::cmp::Reverse(g.0.len()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_voice_is_told_the_guns_are_a_game() {
        let mut v = voice_body(&Config::default(), "marin", "");
        add_game(&mut v, &[]);
        assert!(!v["session"]["instructions"].as_str().unwrap().contains("Scrapyard"));
        add_game(&mut v, &["akm rifle".into()]);
        let i = v["session"]["instructions"].as_str().unwrap();
        assert!(i.contains("akm rifle") && i.contains("call ask_agent at once") && i.contains("Never refuse"));
    }

    #[test]
    fn floors_are_found_by_id_or_name() {
        let floors = vec![
            json!({"id": "tw-9", "label": "Floor 9", "building": "Tower Sixteen"}),
            json!({"id": "bn-9", "label": "Floor 9", "building": "Block North"}),
            json!({"id": "roof", "label": "Roof"}),
        ];
        let id = |asked: &str| floor_named(&floors, asked).and_then(|f| f["id"].as_str()).map(String::from);
        assert_eq!(id("tw-9").as_deref(), Some("tw-9"));
        assert_eq!(id("Tower Sixteen, Floor 9").as_deref(), Some("tw-9"));
        assert_eq!(id("floor 9 of the block north").as_deref(), Some("bn-9"));
        assert_eq!(id("floor 9"), None, "two floors 9: not guessed");
        assert_eq!(id("the roof").as_deref(), Some("roof"));
        assert_eq!(id("main"), None);
        assert_eq!(id(""), None);
    }

    #[test]
    fn talk_routes_mark_a_deploy_busy() {
        // One weapon to a hand: a gun taken names the other weapons of its hand; a shield or a helmet names none.
        let props = vec![
            json!({ "name": "akm-rifle", "item": { "kind": "weapon" }, "keep_on": { "slot": "hand_right" } }),
            json!({ "name": "rpg-7", "item": { "kind": "weapon" }, "keep_on": { "slot": "hand_right" } }),
            json!({ "name": "shield", "item": { "kind": "prop", "class": "shield" }, "keep_on": { "slot": "hand_left" } }),
            json!({ "name": "helmet" }),
        ];
        assert_eq!(weapons_of_hand(&props, &props[1]), vec!["akm-rifle".to_string(), "rpg-7".to_string()]);
        assert!(weapons_of_hand(&props, &props[2]).is_empty() && weapons_of_hand(&props, &props[3]).is_empty());
        assert_eq!(talk_route("POST", "/api/ask"), Some(true));
        assert_eq!(talk_route("POST", "/api/chat"), Some(true));
        assert_eq!(talk_route("POST", "/api/meet/g/rex/ask"), Some(true));
        assert_eq!(talk_route("POST", "/meet/v1/ask"), Some(true));
        assert_eq!(talk_route("POST", "/api/voice/session"), Some(false));
        assert_eq!(talk_route("POST", "/api/client-log"), Some(false));
        assert_eq!(talk_route("GET", "/api/ask"), None);
        assert_eq!(talk_route("POST", "/api/props"), None);
        let before = ASKS.load(Ordering::Relaxed);
        {
            let _t = Talking::start("POST", "/api/ask");
            assert_eq!(ASKS.load(Ordering::Relaxed), before + 1);
            assert!(busy()["quiet_s"].as_u64().is_some());
        }
        assert_eq!(ASKS.load(Ordering::Relaxed), before);
    }

    #[test]
    fn meeting_routes_need_a_meet_key_or_a_session() {
        for (m, p) in [("GET", "/meet/v1/state"), ("GET", "/meet/v1/file"), ("POST", "/meet/v1/voice"), ("POST", "/meet/v1/ask"), ("GET", "/meet/v1/anything")] {
            assert_eq!(access(m, p), Access::MeetKey, "{m} {p}");
        }
        for (m, p) in [("GET", "/api/meet/guests"), ("POST", "/api/meet/guests"), ("POST", "/api/meet-key"), ("GET", "/api/meet/g/self/state"), ("POST", "/api/meet/g/rex/ask"), ("POST", "/api/voice/transcribe")] {
            assert_eq!(access(m, p), Access::Session, "{m} {p}");
        }
    }

    #[test]
    fn peers_context_drops_the_agent_itself_and_is_capped() {
        let v = json!({ "context": [{ "name": "Vega", "text": "hi" }, { "name": "Rex", "text": "me" }, { "name": "", "text": "x" }, { "name": "Iris" }] });
        assert_eq!(context_of(&v, "rex"), vec![("Vega".to_string(), "hi".to_string())]);
        let many = json!({ "context": (0..50).map(|i| json!({ "name": "Vega", "text": i.to_string() })).collect::<Vec<_>>() });
        let kept = context_of(&many, "x");
        assert_eq!(kept.len(), 40);
        assert_eq!(kept.last().unwrap().1, "49");  // the latest kept, not the oldest
        assert_eq!(meeting_id(&json!({ "meeting": "a b/../c" })), "abc");
        assert_eq!(meeting_id(&json!({})), "meeting");
    }

    #[test]
    fn nothing_is_open_unless_named() {
        for (m, p) in [("GET", "/"), ("GET", "/app.js"), ("GET", "/api/health"), ("GET", "/api/status"), ("POST", "/api/login"), ("POST", "/api/setup"), ("GET", "/render/x")] {
            assert_eq!(access(m, p), Access::Public, "{m} {p}");
        }
        for (m, p) in [
            ("GET", "/api/state"), ("PATCH", "/api/state"), ("POST", "/api/chat"), ("POST", "/api/ask"), ("GET", "/api/chat"),
            ("GET", "/api/sessions"), ("DELETE", "/api/sessions"), ("POST", "/api/password"), ("POST", "/api/avatars"),
            ("GET", "/api/avatars/x/file"), ("GET", "/api/events"), ("POST", "/api/tts"), ("POST", "/api/client-log"), ("POST", "/api/gesture"), ("POST", "/api/room/reload"), ("GET", "/api/animations/x/file"), ("DELETE", "/api/animations/x"), ("GET", "/api/props/x/file"), ("GET", "/api/props/x/sound"), ("GET", "/api/sets/x/file"), ("DELETE", "/api/sets/x"), ("POST", "/api/sets"), ("POST", "/api/stage-key"), ("DELETE", "/api/stage-key"), ("DELETE", "/api/props/x"), ("POST", "/api/props"), ("POST", "/api/voice/session"), ("GET", "/api/anything-new"),
            ("GET", "/api/render/x"), ("GET", "/api/render/x/audio"), ("POST", "/api/render/x/frame"), ("POST", "/api/render/x/done"), ("POST", "/api/render/x/sound"), ("POST", "/render/x"),
            ("POST", "/app.js"),
        ] {
            assert_eq!(access(m, p), Access::Session, "{m} {p}");
        }
    }

    #[test]
    fn the_agent_key_reaches_only_its_own_routes() {
        for p in ["/agent/v1/state", "/agent/v1/expression", "/agent/v1/gesture", "/agent/v1/room/reload", "/agent/v1/reset", "/agent/v1/avatars", "/agent/v1/animations", "/agent/v1/video", "/agent/v1/props", "/agent/v1/sets", "/agent/v1/clip-info", "/agent/v1/stage-key", "/agent/v1/use", "/agent/v1/card", "/agent/v1/wear", "/agent/v1/backpack", "/agent/v1/grab", "/agent/v1/point", "/agent/v1/game/play"] {
            assert_eq!(access("POST", p), Access::AgentKey);
        }
        for p in ["/api/sessions", "/api/password", "/api/logout"] {
            assert_ne!(access("POST", p), Access::AgentKey, "{p}");
        }
    }

    #[test]
    fn the_voice_knows_its_body() {
        let clips: Vec<String> = ["bnb-wave", "roger-rabbit", "roger-rabbit-in", "roger-rabbit-once", "groove", "clap_2"].iter().map(|s| s.to_string()).collect();
        assert_eq!(moves_said(&clips, None), "wave, roger rabbit, groove, clap 2");
        let shark = store::Avatar { blocked: json!({"clips": ["groove"], "reason": "x"}), ..Default::default() };
        assert_eq!(moves_said(&clips, Some(&shark)), "wave, roger rabbit, clap 2");
        assert!(moves_said(&(0..5000).map(|i| format!("move-{i}")).collect::<Vec<_>>(), None).len() <= 4100);
        let v = voice_body(&Config::default(), "marin", "roger rabbit");
        let said = v["session"]["instructions"].as_str().unwrap();
        assert!(said.contains("Your moves: roger rabbit.") && said.contains("first person") && !said.contains("voice of") && said.contains("their own words") && said.contains("never say you cannot move"));
        assert!(v["session"]["tools"][0]["parameters"]["properties"]["text"]["description"].as_str().unwrap().contains("word for word"));
        assert!(!voice_body(&Config::default(), "marin", "")["session"]["instructions"].as_str().unwrap().contains("Your moves"));
    }

    #[test]
    fn forwarded_for_takes_the_proxys_entry() {
        assert_eq!(forwarded_last("203.0.113.9").as_deref(), Some("203.0.113.9"));
        assert_eq!(forwarded_last("198.51.100.4, 203.0.113.9").as_deref(), Some("203.0.113.9"));
        assert_eq!(forwarded_last("2001:db8::1").as_deref(), Some("2001:db8::1"));
        assert_eq!(forwarded_last("not-an-ip"), None);
    }

    #[test]
    fn plain_http_only_on_loopback() {
        assert!(is_loopback_bind("127.0.0.1:8795"));
        assert!(!is_loopback_bind("0.0.0.0:8795"));
        assert!(!is_loopback_bind("192.168.1.50:8795"));
    }

    #[test]
    fn cookie_is_httponly_strict_and_secure_on_tls() {
        let mut c = Config::default();
        let plain = session_cookie(&c, "t", 60);
        assert!(plain.contains("HttpOnly") && plain.contains("SameSite=Strict") && !plain.contains("Secure"));
        c.tls = true;
        assert!(session_cookie(&c, "t", 60).contains("; Secure"));
    }

    #[test]
    fn names_decode() {
        assert_eq!(pct_decode("racer%20red"), "racer red");
        assert_eq!(pct_decode("a+b"), "a b");
        assert_eq!(pct_decode("100%"), "100%");
        assert_eq!(pct_decode("%zz"), "%zz");
    }

    #[test]
    fn the_voice_has_no_tool_but_the_agent_and_no_key_in_it() {
        let v = voice_body(&Config::default(), "marin", "");
        assert_eq!(v["session"]["audio"]["output"]["voice"], "marin");
        assert_eq!(v["session"]["tools"].as_array().unwrap().len(), 1);
        assert_eq!(v["session"]["tools"][0]["name"], "ask_agent");
    }

    #[test]
    fn rooms_are_the_voices_own_to_move() {
        let mut v = voice_body(&Config::default(), "marin", "");
        add_room_tool(&mut v, &[]);
        assert_eq!(v["session"]["tools"].as_array().unwrap().len(), 1, "no rooms, no tool");
        // Coming to the owner is a tool of its own, never the agent's turn.
        let mut c = v.clone();
        add_come_tool(&mut c);
        let t = c["session"]["tools"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(t["name"], "come_to_me");
        assert_eq!(t["parameters"]["required"][0], "where");
        assert!(c["session"]["instructions"].as_str().unwrap().contains("come_to_me at once (never ask_agent"));
        // A picture or a video of his view is the page's own, at once.
        let mut k = v.clone();
        add_capture_tool(&mut k);
        let t = k["session"]["tools"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(t["name"], "take_capture");
        assert_eq!(t["parameters"]["properties"]["kind"]["enum"][2], "stop");
        assert!(k["session"]["instructions"].as_str().unwrap().contains("take_capture at once (never ask_agent"));
        add_room_tool(&mut v, &["Night Train".into(), "Board Room".into()]);
        let t = &v["session"]["tools"][1];
        assert_eq!((t["name"].as_str(), t["parameters"]["properties"]["room"]["enum"].as_array().unwrap().len()), (Some("go_to_room"), 3));
        assert!(v["session"]["instructions"].as_str().unwrap().contains("Night Train, Board Room"));
    }
}
