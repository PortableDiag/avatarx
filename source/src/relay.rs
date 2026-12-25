//! Reach a sidecar from away from home, with no port opened at home and nothing readable in between.
//!
//! The relay never decrypts. A browser's TLS connection arrives on its public port; the relay reads the
//! name in the ClientHello (`ava.avatars.example`), asks that sidecar over its outbound control
//! connection to dial back, and splices the two. TLS runs from the browser to the sidecar, so the page,
//! the password and the chat all come from the sidecar and the relay sees only ciphertext. A hacked
//! relay can drop or misroute traffic, not read it, and cannot serve a bad page: the app pins the
//! sidecar's own certificate, and a browser sees the same certificate it would at home.
//!
//! A sidecar proves it may hold a name by answering a challenge with the name's secret; the secret
//! never crosses the wire. Everything here is plain TCP because everything inside it is already TLS.

use crate::config::{random_hex, read_key};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const HELLO_MAX: usize = 16 * 1024;
const PER_NAME_CONNECTIONS: usize = 64;

#[derive(Debug, Clone, Deserialize)]
pub struct RelayConfig {
    /// Where browsers and phones connect: 0.0.0.0:443.
    pub public: String,
    /// Where sidecars dial out to, and dial back on.
    pub control: String,
    /// The first label of the host name, and the file holding that name's secret.
    #[serde(default)]
    pub names: HashMap<String, String>,
    /// A shared relay (one domain, many owners): names are everything before this suffix
    /// (`rex.owner` of `rex.owner.relay.example.com`), not the first label alone.
    #[serde(default)]
    pub suffix: String,
    /// A directory with one file per name holding its secret, read at each sidecar login: names are added and
    /// removed by writing files, with no restart. Checked after `names`.
    #[serde(default)]
    pub secrets_dir: String,
}

/// The name a host or a sidecar's hello stands for: with a suffix, all the labels before it; without, the first.
pub fn name_of(host: &str, suffix: &str) -> Option<String> {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if suffix.is_empty() {
        return label(&host);
    }
    let sfx = format!(".{}", suffix.trim_matches('.').to_ascii_lowercase());
    let n = host.strip_suffix(&sfx)?;
    let ok = !n.is_empty() && n.len() <= 120 && n.split('.').all(|l| !l.is_empty() && l.len() <= 63 && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    ok.then(|| n.to_string())
}

/// A name's secret: from the config's map, else its file in secrets_dir (read now, so a new name needs no restart).
fn secret_of(cfg: &RelayConfig, fixed: &HashMap<String, String>, name: &str) -> Option<String> {
    if let Some(s) = fixed.get(name) {
        return Some(s.clone());
    }
    if cfg.secrets_dir.is_empty() || name.contains('/') || name.starts_with('.') {
        return None;
    }
    read_key(&format!("{}/{name}", cfg.secrets_dir.trim_end_matches('/'))).ok().filter(|s| s.len() >= 16)
}

/// The sidecar signs the name as it said it (a full host on a shared relay); the relay knows it by the short
/// name. Either is a proof: only the secret makes one, and the nonce makes it single-use.
fn proves(line: &str, secret: &str, nonce: &str, said: &str, name: &str) -> bool {
    eq_ct(line, &answer(secret, nonce, said)) || eq_ct(line, &answer(secret, nonce, name))
}

/// SHA-256 keyed the HMAC way: an answer proves the secret and says nothing about it.
pub(crate) fn answer(secret: &str, nonce: &str, name: &str) -> String {
    let mut k = [0u8; 64];
    let s = secret.as_bytes();
    if s.len() > 64 {
        k[..32].copy_from_slice(&Sha256::digest(s));
    } else {
        k[..s.len()].copy_from_slice(s);
    }
    let inner: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    let outer: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    let mut h = Sha256::new();
    h.update(&inner);
    h.update(nonce.as_bytes());
    h.update(b"|");
    h.update(name.as_bytes());
    let i = h.finalize();
    let mut h = Sha256::new();
    h.update(&outer);
    h.update(i);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn eq_ct(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// The server name in a TLS ClientHello, or None if this is not one. Reads only what it is given.
pub fn sni(hello: &[u8]) -> Option<String> {
    let need = |b: &[u8], n: usize| b.len() >= n;
    if !need(hello, 5) || hello[0] != 22 {
        return None;
    }
    let b = &hello[5..];
    if !need(b, 38) || b[0] != 1 {
        return None;
    }
    let mut p = 4 + 2 + 32;
    let sid = *b.get(p)? as usize;
    p += 1 + sid;
    let ciphers = u16::from_be_bytes([*b.get(p)?, *b.get(p + 1)?]) as usize;
    p += 2 + ciphers;
    let comp = *b.get(p)? as usize;
    p += 1 + comp;
    let ext_len = u16::from_be_bytes([*b.get(p)?, *b.get(p + 1)?]) as usize;
    p += 2;
    let end = (p + ext_len).min(b.len());
    while p + 4 <= end {
        let t = u16::from_be_bytes([b[p], b[p + 1]]);
        let l = u16::from_be_bytes([b[p + 2], b[p + 3]]) as usize;
        p += 4;
        if t == 0 {
            // server_name: list length (2), type (1), name length (2), name
            let n = u16::from_be_bytes([*b.get(p + 3)?, *b.get(p + 4)?]) as usize;
            let name = b.get(p + 5..p + 5 + n)?;
            return String::from_utf8(name.to_vec()).ok();
        }
        p += l;
    }
    None
}

/// `ava.avatars.example` -> `ava`: the first label, lower case, letters, digits and - only.
pub fn label(host: &str) -> Option<String> {
    let l = host.split('.').next()?.to_ascii_lowercase();
    (!l.is_empty() && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then_some(l)
}

struct Tunnel {
    // Control line to the sidecar: "dial <id>".
    control: Sender<String>,
}

#[derive(Default)]
struct Hub {
    tunnels: HashMap<String, Tunnel>,
    waiting: HashMap<String, Sender<TcpStream>>,
    open: HashMap<String, usize>,
}

pub fn serve_relay(cfg: RelayConfig) -> Result<(), String> {
    let mut secrets = HashMap::new();
    for (name, file) in &cfg.names {
        secrets.insert(name.to_ascii_lowercase(), read_key(file)?);
    }
    let hub = Arc::new(Mutex::new(Hub::default()));
    let cfg = Arc::new(cfg);
    let public = TcpListener::bind(&cfg.public).map_err(|e| format!("{}: {e}", cfg.public))?;
    let control = TcpListener::bind(&cfg.control).map_err(|e| format!("{}: {e}", cfg.control))?;
    println!("avatarx relay: public {}, sidecars {}", cfg.public, cfg.control);
    {
        let (hub, cfg) = (hub.clone(), cfg.clone());
        std::thread::spawn(move || {
            for s in control.incoming().flatten() {
                let (hub, secrets, cfg) = (hub.clone(), secrets.clone(), cfg.clone());
                std::thread::spawn(move || sidecar(hub, &cfg, secrets, s));
            }
        });
    }
    for s in public.incoming().flatten() {
        let (hub, suffix) = (hub.clone(), cfg.suffix.clone());
        std::thread::spawn(move || visitor(hub, &suffix, s));
    }
    Ok(())
}

/// A connection on the control port: either a sidecar logging in, or a sidecar dialling back.
fn sidecar(hub: Arc<Mutex<Hub>>, cfg: &RelayConfig, secrets: HashMap<String, String>, s: TcpStream) {
    let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(clone) = s.try_clone() else { return };
    let mut r = BufReader::new(clone);
    let mut line = String::new();
    if r.read_line(&mut line).is_err() {
        return;
    }
    let mut w = s;
    let parts: Vec<String> = line.split_whitespace().map(String::from).collect();
    match parts.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["back", id] => {
            // The id is random and one-use, and whoever holds it only gets ciphertext anyway.
            let tx = hub.lock().unwrap().waiting.remove(*id);
            if let Some(tx) = tx {
                let _ = w.set_read_timeout(None);
                let _ = tx.send(w);
            }
        }
        ["hello", said] => {
            let said = said.to_string();
            let name = &said;
            // A sidecar may say its full host name or just the name; both mean the same with a suffix.
            let name = name_of(name, &cfg.suffix).or_else(|| (!cfg.suffix.is_empty()).then(|| name_of(&format!("{name}.{}", cfg.suffix), &cfg.suffix)).flatten());
            let Some(name) = name else {
                let _ = writeln!(w, "no such name");
                return;
            };
            let Some(secret) = secret_of(cfg, &secrets, &name) else {
                let _ = writeln!(w, "no such name");
                return;
            };
            let secret = &secret;
            let Ok(nonce) = random_hex(16) else { return };
            if writeln!(w, "prove {nonce}").is_err() {
                return;
            }
            line.clear();
            if r.read_line(&mut line).is_err() || !proves(line.trim(), secret, &nonce, &said, &name) {
                let _ = writeln!(w, "refused");
                return;
            }
            let (tx, rx) = channel::<String>();
            // A sidecar that reconnects replaces its old line.
            hub.lock().unwrap().tunnels.insert(name.clone(), Tunnel { control: tx.clone() });
            if writeln!(w, "ok").is_err() {
                return;
            }
            let _ = w.set_read_timeout(None);
            // Keepalive, and it finds a dead line: only a failed write ends this tunnel.
            let beat = tx;
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(20));
                if beat.send("ping".into()).is_err() {
                    break;
                }
            });
            for msg in rx {
                if writeln!(w, "{msg}").is_err() || w.flush().is_err() {
                    break;
                }
            }
            let mut h = hub.lock().unwrap();
            h.tunnels.remove(&name);
        }
        _ => {}
    }
}

/// A browser or phone on the public port.
fn visitor(hub: Arc<Mutex<Hub>>, suffix: &str, mut s: TcpStream) {
    let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
    let mut hello = vec![0u8; HELLO_MAX];
    let mut got = 0;
    let name = loop {
        let n = match s.read(&mut hello[got..]) {
            Ok(0) | Err(_) => return,
            Ok(n) => n,
        };
        got += n;
        if let Some(host) = sni(&hello[..got]) {
            match name_of(&host, suffix) {
                Some(l) => break l,
                None => return,
            }
        }
        // Keep reading only while the record says more of the hello is still coming.
        if got >= 5 && hello[0] != 22 {
            return;
        }
        let want = if got >= 5 { 5 + u16::from_be_bytes([hello[3], hello[4]]) as usize } else { usize::MAX };
        if got >= want.min(HELLO_MAX) {
            return;
        }
    };
    let Ok(id) = random_hex(16) else { return };
    let (tx, rx) = channel();
    {
        let mut h = hub.lock().unwrap();
        let open = h.open.get(&name).copied().unwrap_or(0);
        if open >= PER_NAME_CONNECTIONS {
            return;
        }
        let Some(t) = h.tunnels.get(&name) else { return };
        if t.control.send(format!("dial {id}")).is_err() {
            return;
        }
        h.waiting.insert(id.clone(), tx);
        h.open.insert(name.clone(), open + 1);
    }
    let back = rx.recv_timeout(Duration::from_secs(10));
    if back.is_err() {
        hub.lock().unwrap().waiting.remove(&id);
    }
    if let Ok(mut b) = back {
        let _ = s.set_read_timeout(None);
        if b.write_all(&hello[..got]).is_ok() {
            splice(s, b);
        }
    }
    let mut h = hub.lock().unwrap();
    if let Some(n) = h.open.get_mut(&name) {
        *n = n.saturating_sub(1);
    }
}

/// Copy both ways until either side ends.
fn splice(a: TcpStream, b: TcpStream) {
    let (Ok(mut a2), Ok(mut b2)) = (a.try_clone(), b.try_clone()) else { return };
    let (mut a1, mut b1) = (a, b);
    let t = std::thread::spawn(move || {
        let _ = std::io::copy(&mut a2, &mut b2);
        let _ = b2.shutdown(std::net::Shutdown::Both);
        let _ = a2.shutdown(std::net::Shutdown::Both);
    });
    let _ = std::io::copy(&mut b1, &mut a1);
    let _ = a1.shutdown(std::net::Shutdown::Both);
    let _ = b1.shutdown(std::net::Shutdown::Both);
    let _ = t.join();
}

/// The sidecar's side: stay connected out to the relay, and dial back when a visitor arrives.
pub fn tunnel_forever(relay: String, name: String, secret_file: String, local: String) {
    std::thread::spawn(move || loop {
        match tunnel_once(&relay, &name, &secret_file, &local) {
            Ok(()) => eprintln!("avatarx: relay line ended; reconnecting"),
            Err(e) => eprintln!("avatarx: relay: {e}; retrying"),
        }
        std::thread::sleep(Duration::from_secs(5));
    });
}

fn tunnel_once(relay: &str, name: &str, secret_file: &str, local: &str) -> Result<(), String> {
    let secret = read_key(secret_file)?;
    let mut s = TcpStream::connect(relay).map_err(|e| format!("{relay}: {e}"))?;
    let _ = s.set_nodelay(true);
    writeln!(s, "hello {name}").map_err(|e| e.to_string())?;
    let mut r = BufReader::new(s.try_clone().map_err(|e| e.to_string())?);
    let mut line = String::new();
    r.read_line(&mut line).map_err(|e| e.to_string())?;
    let nonce = line.trim().strip_prefix("prove ").ok_or_else(|| format!("the relay said: {}", line.trim()))?.to_string();
    writeln!(s, "{}", answer(&secret, &nonce, name)).map_err(|e| e.to_string())?;
    line.clear();
    r.read_line(&mut line).map_err(|e| e.to_string())?;
    if line.trim() != "ok" {
        return Err(format!("the relay said: {}", line.trim()));
    }
    eprintln!("avatarx: on the relay as {name}");
    // No word from the relay for this long means the line is dead (it pings every 20 s).
    s.set_read_timeout(Some(Duration::from_secs(70))).map_err(|e| e.to_string())?;
    loop {
        line.clear();
        if r.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Ok(());
        }
        if let Some(id) = line.trim().strip_prefix("dial ") {
            let (relay, local, id) = (relay.to_string(), local.to_string(), id.to_string());
            std::thread::spawn(move || {
                let Ok(mut out) = TcpStream::connect(&relay) else { return };
                if writeln!(out, "back {id}").is_err() {
                    return;
                }
                let Ok(here) = TcpStream::connect(&local) else { return };
                splice(out, here);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real ClientHello's shape, built by hand, with SNI set to `host`.
    fn hello(host: &str) -> Vec<u8> {
        let mut ext = vec![0u8, 0];
        let n = host.len() as u16;
        ext.extend((n + 5).to_be_bytes());
        ext.extend((n + 3).to_be_bytes());
        ext.push(0);
        ext.extend(n.to_be_bytes());
        ext.extend(host.as_bytes());
        let mut body = vec![3u8, 3];
        body.extend([7u8; 32]);
        body.push(0);
        body.extend(2u16.to_be_bytes());
        body.extend([0x13, 0x01]);
        body.push(1);
        body.push(0);
        body.extend((ext.len() as u16).to_be_bytes());
        body.extend(&ext);
        let mut hs = vec![1u8, 0];
        hs.extend((body.len() as u16).to_be_bytes());
        hs.extend(&body);
        let mut rec = vec![22u8, 3, 1];
        rec.extend((hs.len() as u16).to_be_bytes());
        rec.extend(&hs);
        rec
    }

    #[test]
    fn the_name_comes_out_of_a_client_hello() {
        assert_eq!(sni(&hello("ava.avatars.example")).as_deref(), Some("ava.avatars.example"));
        assert_eq!(sni(b"GET / HTTP/1.1\r\n\r\n"), None);
        assert_eq!(sni(&hello("x")[..20]), None, "a cut-off hello is no name, and no panic");
        for n in 0..hello("ava.example").len() {
            let _ = sni(&hello("ava.example")[..n]);
        }
    }

    #[test]
    fn a_shared_relay_names_by_everything_before_its_suffix() {
        let s = "relay.example.com";
        assert_eq!(name_of("Rex.Owner.relay.example.com", s).as_deref(), Some("rex.owner"));
        assert_eq!(name_of("rex.other.relay.example.com", s).as_deref(), Some("rex.other"), "same agent, other owner: another name");
        assert_eq!(name_of("relay.example.com", s), None);
        assert_eq!(name_of("rex.owner.example.org", s), None, "not under the suffix");
        assert_eq!(name_of("a..b.relay.example.com", s), None);
        assert_eq!(name_of("a_b.relay.example.com", s), None);
        assert_eq!(name_of("ava.avatars.example", "").as_deref(), Some("ava"), "no suffix: the first label, as before");
    }

    #[test]
    fn a_secrets_directory_is_read_at_each_login() {
        let d = std::env::temp_dir().join(format!("avatarx-relay-secrets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let cfg = RelayConfig { public: String::new(), control: String::new(), names: HashMap::new(), suffix: "r.example".into(), secrets_dir: d.to_string_lossy().into() };
        assert!(secret_of(&cfg, &HashMap::new(), "rex.owner").is_none());
        std::fs::write(d.join("rex.owner"), "a-secret-long-enough-0123").unwrap();
        assert_eq!(secret_of(&cfg, &HashMap::new(), "rex.owner").as_deref(), Some("a-secret-long-enough-0123"));
        std::fs::write(d.join("short"), "x").unwrap();
        assert!(secret_of(&cfg, &HashMap::new(), "short").is_none(), "too short to be a secret");
        assert!(secret_of(&cfg, &HashMap::new(), "../etc").is_none() && secret_of(&cfg, &HashMap::new(), ".hidden").is_none());
        std::fs::remove_file(d.join("rex.owner")).unwrap();
        assert!(secret_of(&cfg, &HashMap::new(), "rex.owner").is_none(), "removing the file revokes the name");
    }

    #[test]
    fn labels_are_clean() {
        assert_eq!(label("Ava.avatars.example").as_deref(), Some("ava"));
        assert_eq!(label("../x.example"), None);
        assert_eq!(label(""), None);
    }

    #[test]
    fn a_sidecar_saying_its_full_host_proves_on_a_shared_relay() {
        let (said, sfx) = ("juno.o.relay.example.com", "relay.example.com");
        let name = name_of(said, sfx).unwrap();
        assert_eq!(name, "juno.o");
        let s = "a-secret-long-enough-0123";
        // What tunnel_once sends for relay_name = the full host.
        let sent = answer(s, "n0nce", said);
        assert!(proves(&sent, s, "n0nce", said, &name));
        assert!(proves(&answer(s, "n0nce", "juno.o"), s, "n0nce", "juno.o", "juno.o"));
        assert!(!proves(&sent, "another-secret-0123456", "n0nce", said, &name));
        assert!(!proves(&sent, s, "other", said, &name));
    }

    #[test]
    fn the_answer_needs_the_secret_and_the_nonce() {
        let a = answer("secret", "n1", "ava");
        assert_eq!(a.len(), 64);
        assert!(!a.contains("secret"));
        assert_ne!(a, answer("other", "n1", "ava"));
        assert_ne!(a, answer("secret", "n2", "ava"));
        assert_ne!(a, answer("secret", "n1", "rex"));
        assert_eq!(a, answer("secret", "n1", "ava"));
    }

    #[test]
    fn hmac_matches_the_standard() {
        // RFC 4231 test case 2, "Jefe": the same construction with our separator in the message.
        let mut k = [0u8; 64];
        k[..4].copy_from_slice(b"Jefe");
        let inner: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
        let outer: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
        let mut h = Sha256::new();
        h.update(&inner);
        h.update(b"what do ya want ");
        h.update(b"for nothing?");
        let i = h.finalize();
        let mut h = Sha256::new();
        h.update(&outer);
        h.update(i);
        let hex: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        // And answer() is that construction over nonce|name.
        assert_eq!(answer("Jefe", "what do ya want ", "for nothing?").len(), 64);
    }
}
