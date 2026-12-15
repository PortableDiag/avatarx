//! What another program of the owner's (the music player Gapless) needs to draw this agent dancing: the body it
//! wears, its dances already resolved for that body, and the set it stands in. Read-only, behind a key of its own,
//! and off until the owner makes that key (`avatarx stage-key`). A lent body is left out unless stage_lent = true.
use crate::store;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

/// Which program a key belongs to: `gapless` (the first key, data/stage-key) or a name of its own
/// (data/stage-keys/<name>). Read each time: making or removing one takes effect at once.
fn key_file(data: &Path, name: &str) -> Option<PathBuf> {
    if name == "gapless" {
        return Some(data.join("stage-key"));
    }
    let ok = !name.is_empty() && name.len() <= 32 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    ok.then(|| data.join("stage-keys").join(name))
}

fn read_key(p: &Path) -> Option<String> {
    std::fs::read_to_string(p).ok().map(|k| k.trim().to_string()).filter(|k| k.len() >= 32)
}

/// Every key there is, by its program's name.
pub fn keys(data: &Path) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = read_key(&data.join("stage-key")).map(|k| ("gapless".to_string(), k)).into_iter().collect();
    for e in std::fs::read_dir(data.join("stage-keys")).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().to_string();
        if let (Some(p), Some(k)) = (key_file(data, &n), read_key(&e.path())) {
            if p == e.path() {
                out.push((n, k));
            }
        }
    }
    out
}

/// The program a presented key belongs to.
pub fn who(data: &Path, presented: &str) -> Option<String> {
    keys(data).into_iter().find(|(_, k)| crate::api::eq_ct(presented, k)).map(|(n, _)| n)
}

/// May this program see a body lent through the store link? The owner said so for Gapless only (2026-11-25).
pub fn lent_ok(name: &str, stage_lent: bool) -> bool {
    stage_lent && name == "gapless"
}

pub fn make_key(data: &Path, name: &str) -> Result<String, String> {
    let p = key_file(data, name).ok_or("a key's name is a-z, 0-9 and -, up to 32")?;
    if let Some(k) = read_key(&p) {
        return Ok(k);
    }
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let k = crate::config::random_hex(32)?;
    crate::config::write_private(&p, k.as_bytes())?;
    Ok(k)
}

pub fn drop_key(data: &Path, name: &str) -> Result<(), String> {
    let p = key_file(data, name).ok_or("no such key")?;
    match std::fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// The sha256 of this page's own TLS certificate (lower hex, no colons): what a program pins for a self-signed page.
pub fn cert_pin(data: &Path) -> Option<String> {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    let pem = std::fs::read_to_string(data.join("tls-cert.pem")).ok()?;
    let body: String = pem.lines().skip_while(|l| !l.starts_with("-----BEGIN CERTIFICATE")).skip(1).take_while(|l| !l.starts_with("-----END")).collect();
    let der = base64::engine::general_purpose::STANDARD.decode(body).ok()?;
    Some(Sha256::digest(der).iter().map(|b| format!("{b:02x}")).collect())
}

pub fn pct(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The link a program pairs with (Lull's shape, 5180 #19): `<name>-stage:<page>#name=<agent>&key=<key>[&pin=<sha256>]`.
/// The secret is in the fragment. No pin for a page with a public certificate.
pub fn pairing_link(program: &str, page: &str, agent: &str, key: &str, pin: Option<&str>) -> String {
    let mut l = format!("{program}-stage:{}#name={}&key={}", page.trim_end_matches('/'), pct(agent), pct(key));
    if let Some(p) = pin {
        l.push_str(&format!("&pin={p}"));
    }
    l
}

/// The QR code's modules, one string of 0 and 1 per row (the page draws it).
pub fn qr_rows(link: &str) -> Result<Vec<String>, String> {
    let code = qrcode::QrCode::new(link.as_bytes()).map_err(|e| e.to_string())?;
    let w = code.width();
    Ok((0..w).map(|y| (0..w).map(|x| if code[(x, y)] == qrcode::Color::Dark { '1' } else { '0' }).collect()).collect())
}

/// The page address a pairing link names: `page` if the owner's app says where it reaches the page, else the
/// address the request came to (Origin, then the proxy's X-Forwarded-Host, then Host). A self-signed page is pinned;
/// a name this server does not answer as itself (a proxy with a public certificate) is not.
pub fn pair_page(cfg: &crate::config::Config, data: &Path, page: Option<&str>, origin: Option<&str>, fwd: Option<&str>, host: Option<&str>) -> Option<(String, Option<String>)> {
    let base = match (page, origin, fwd, host) {
        (Some(p), ..) if p.starts_with("https://") => p.trim_end_matches('/').to_string(),
        (_, Some(o), ..) if o.starts_with("https://") => o.trim_end_matches('/').to_string(),
        (_, _, Some(f), _) => format!("https://{}", f.split(',').next()?.trim()),
        (_, _, _, Some(h)) => format!("https://{h}"),
        _ => return None,
    };
    let name = base.trim_start_matches("https://").split('/').next()?.to_string();
    let hostname = name.rsplit_once(':').map(|(h, _)| h).unwrap_or(&name).trim_matches(['[', ']']).to_string();
    let bind_host = cfg.bind.rsplit_once(':').map(|(h, _)| h).unwrap_or("").to_string();
    let own = ["localhost", "127.0.0.1", bind_host.as_str()].contains(&hostname.as_str()) || cfg.tls_names.iter().any(|n| n == &hostname);
    Some((base, if own && cfg.tls { cert_pin(data) } else { None }))
}

/// The same pairing as a link any app makes tappable (Lull 1.21, 5180 #22): Lull's verified page, the page moved into
/// the fragment, so the secret never reaches a server.
pub fn pairing_link_https(base: &str, program: &str, page: &str, agent: &str, key: &str, pin: Option<&str>) -> String {
    let mut l = format!("{}/{program}/pair#name={}&key={}&url={}", base.trim_end_matches('/'), pct(agent), pct(key), pct(page.trim_end_matches('/')));
    if let Some(p) = pin {
        l.push_str(&format!("&pin={p}"));
    }
    l
}

/// The https link when this install knows where the app's verified page is (config, else the build's
/// AVATARX_PAIR_BASE); otherwise the app's own scheme link, which a camera or a tap in a browser still opens.
pub fn pairing_link_best(cfg: &crate::config::Config, program: &str, page: &str, key: &str, pin: Option<&str>) -> String {
    let base = if cfg.pair_link_base.trim().is_empty() { option_env!("AVATARX_PAIR_BASE").unwrap_or("") } else { cfg.pair_link_base.trim() };
    if base.starts_with("https://") {
        pairing_link_https(base, program, page, &cfg.agent_name, key, pin)
    } else {
        pairing_link(program, page, &cfg.agent_name, key, pin)
    }
}

/// Both links and the code (of the https one, which any camera opens) for a program's key.
pub fn pairing(cfg: &crate::config::Config, data: &Path, program: &str, page: &str, pin: Option<&str>) -> Result<serde_json::Value, String> {
    let key = make_key(data, program)?;
    let https = pairing_link_best(cfg, program, page, &key, pin);
    Ok(json!({ "program": program, "link": pairing_link(program, page, &cfg.agent_name, &key, pin), "link_https": https,
        "qr": qr_rows(&https)?, "pinned": pin.is_some() }))
}

/// The link as a QR code for a terminal: two rows of modules per line, with a quiet zone.
pub fn qr_text(link: &str) -> Result<String, String> {
    let code = qrcode::QrCode::new(link.as_bytes()).map_err(|e| e.to_string())?;
    let w = code.width();
    let dark = |x: i64, y: i64| x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < w && code[(x as usize, y as usize)] == qrcode::Color::Dark;
    let mut out = String::new();
    for y in (-2..w as i64 + 2).step_by(2) {
        for x in -2..w as i64 + 2 {
            // Light on dark terminals: a dark module is drawn as a space.
            out.push(match (dark(x, y), dark(x, y + 1)) { (false, false) => '\u{2588}', (true, false) => '\u{2584}', (false, true) => '\u{2580}', (true, true) => ' ' });
        }
        out.push('\n');
    }
    Ok(out)
}

/// What the store says of each clip ({clip: {dance, loop, faces, energy, bodies}}), sent by the store plugin.
pub fn receive_info(data: &Path, v: &Value) -> Result<usize, String> {
    let m = v.as_object().ok_or("clip info is {clip: {...}}")?;
    if m.len() > 4000 || m.iter().any(|(k, x)| store::clean_name(k).as_deref() != Some(k) || !x.is_object()) {
        return Err("clip info is {clip: {dance, loop, faces, energy, bodies}} by the clips' own names".into());
    }
    let tmp = data.join("clip-info.part");
    std::fs::write(&tmp, v.to_string()).and_then(|_| std::fs::rename(&tmp, data.join("clip-info.json"))).map_err(|e| e.to_string())?;
    Ok(m.len())
}

pub fn info(data: &Path) -> Value {
    std::fs::read(data.join("clip-info.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| json!({}))
}

#[derive(Clone)]
struct Seen {
    at: Option<SystemTime>,
    size: u64,
    sha: String,
    seconds: f64,
}
static SEEN: Mutex<Option<HashMap<PathBuf, Seen>>> = Mutex::new(None);

/// A file's sha256 and, for a clip, its length; read again only when the file changed.
fn look(p: &Path) -> Option<(String, f64)> {
    let m = std::fs::metadata(p).ok()?;
    let (at, size) = (m.modified().ok(), m.len());
    if let Some(s) = SEEN.lock().unwrap().as_ref().and_then(|s| s.get(p)).filter(|s| s.at == at && s.size == size) {
        return Some((s.sha.clone(), s.seconds));
    }
    let s = Seen { at, size, sha: store::file_sha256(p)?, seconds: store::clip_seconds(p).unwrap_or(0.0) };
    SEEN.lock().unwrap().get_or_insert_with(HashMap::new).insert(p.to_path_buf(), s.clone());
    Some((s.sha, s.seconds))
}

/// The body this key may see: the one on the page, unless it is lent and the owner has not allowed that.
fn body(st: &store::State, lent_ok: bool) -> Option<&store::Avatar> {
    let a = st.avatars.iter().find(|a| Some(&a.id) == st.active.as_ref())?;
    (a.link.is_empty() || lent_ok).then_some(a)
}

fn clip_for(data: &Path, name: &str, sha: &str) -> Option<(PathBuf, bool)> {
    let fitted = (!sha.is_empty()).then(|| store::fitted_clip_path(data, name, sha)).flatten();
    let is = fitted.is_some();
    fitted.or_else(|| store::clip_path(data, name)).filter(|p| p.extension().is_some_and(|e| e == "vrma")).map(|p| (p, is))
}

fn dances(data: &Path, a: &store::Avatar) -> Vec<Value> {
    let info = info(data);
    // A clip that brings a prop, or needs the pole, is no plain dance.
    let props: Vec<String> = store::props(data).iter().filter_map(|p| p["clips"].as_object().map(|m| m.keys().cloned().collect::<Vec<_>>())).flatten().collect();
    store::animations(data)
        .iter()
        .filter(|n| {
            let i = &info[n.as_str()];
            i["dance"] == true && !n.contains("pole") && !["-in", "-out", "-once"].iter().any(|e| n.ends_with(e))
                && !props.contains(n) && a.refuses(n).is_none()
        })
        .filter_map(|n| {
            let i = &info[n.as_str()];
            let (p, fitted) = clip_for(data, n, &a.sha256)?;
            let (sha, seconds) = look(&p)?;
            let energy = match i["energy"].as_str() { Some("low") => 0.25, Some("high") => 0.9, _ => 0.55 };
            (seconds > 0.0).then(|| json!({
                "clip": n, "sha256": sha, "url": format!("/stage/v1/clips/{n}?sha={sha}"), "seconds": (seconds * 1000.0).round() / 1000.0,
                "loop": i["loop"] == true, "faces": i["faces"].as_str().unwrap_or("front"), "energy": energy, "fitted": fitted,
                "bodies": i["bodies"].as_str().unwrap_or("any"), "lent": fitted && !a.link.is_empty(),
                "tempo": tempo_of(i),
            }))
        })
        .collect()
}

/// Every looping clip this body may play, for a meeting's guests placed on a room's marks (0.4.57): a seat's seated
/// loop, a pole routine, a dance. Unlike `dances`, clips that need a pole or a seat are in: the room has them.
fn loops(data: &Path, a: &store::Avatar) -> Vec<Value> {
    let info = info(data);
    store::animations(data)
        .iter()
        .filter(|n| info[n.as_str()]["loop"] == true && !["-in", "-out", "-once"].iter().any(|e| n.ends_with(e)) && a.refuses(n).is_none())
        .filter_map(|n| {
            let (p, fitted) = clip_for(data, n, &a.sha256)?;
            let (sha, seconds) = look(&p)?;
            (seconds > 0.0).then(|| json!({
                "clip": n, "sha256": sha, "url": format!("/stage/v1/clips/{n}?sha={sha}"), "seconds": (seconds * 1000.0).round() / 1000.0,
                "dance": info[n.as_str()]["dance"] == true, "fitted": fitted, "tempo": tempo_of(&info[n.as_str()]),
            }))
        })
        .collect()
}

/// A number from the store's clip info, inside a sane range.
fn num(v: &Value, lo: f64, hi: f64) -> Option<f64> {
    v.as_f64().filter(|f| f.is_finite() && *f >= lo && *f <= hi)
}

/// A clip's tempo from the store's clip info (BnB #3910 8212): bpm, beats in one pass, beat0 (the first beat, s), and
/// for a pole routine where the pole stands from the mark. Only sane numbers; a clip with no bpm has no tempo.
fn tempo_of(i: &Value) -> Option<Value> {
    let bpm = num(&i["bpm"], 40.0, 240.0)?;
    let mut t = json!({ "bpm": bpm, "beat0": num(&i["beat0"], 0.0, 60.0).unwrap_or(0.0) });
    if let Some(b) = num(&i["beats"], 1.0, 4096.0) {
        t["beats"] = json!(b.round());
    }
    let p = &i["pole"]["position"];
    if let Some(at) = p.as_array().filter(|a| a.len() == 3).and_then(|a| a.iter().map(|x| num(x, -3.0, 3.0)).collect::<Option<Vec<f64>>>()) {
        t["pole"] = json!({ "position": at });
    }
    Some(t)
}

/// Every clip's tempo, by name, for the page: it plays a dance in time with the music (0.4.55).
pub fn tempos(data: &Path) -> Value {
    let info = info(data);
    let m: serde_json::Map<String, Value> = info.as_object().map(|o| o.iter().filter_map(|(k, i)| Some((k.clone(), tempo_of(i)?))).collect()).unwrap_or_default();
    Value::Object(m)
}

/// Clips that move the whole body, for meetings: a turn (root_motion.turn_deg, added to the yaw when it ends)
/// and a two-person clip (pair: where the partner stands in this body's frame, which way it faces, when hands meet).
fn moves(data: &Path, a: &store::Avatar) -> Vec<Value> {
    let info = info(data);
    store::animations(data)
        .iter()
        .filter_map(|n| {
            let i = &info[n.as_str()];
            let turn = num(&i["root_motion"]["turn_deg"], -360.0, 360.0);
            let pair = i["pair"].as_object().and_then(|p| {
                let at = p.get("partner_at")?.as_array().filter(|a| a.len() == 3)?;
                let at: Vec<f64> = at.iter().map(|x| num(x, -3.0, 3.0)).collect::<Option<_>>()?;
                let facing = p.get("partner_facing").and_then(|f| num(f, -360.0, 360.0)).unwrap_or(180.0);
                let mut out = json!({ "partner_at": at, "partner_facing": facing });
                // When the hands meet, in seconds into the clip: for a page that wants to check or show it.
                if let Some(c) = p.get("contact") {
                    if let (Some(f), Some(t)) = (num(&c["from"], 0.0, 60.0), num(&c["to"], 0.0, 60.0)) {
                        out["contact"] = json!({ "from": f, "to": t, "hand": if c["hand"] == "left" { "left" } else { "right" } });
                    }
                }
                Some(out)
            });
            if turn.is_none() && pair.is_none() {
                return None;
            }
            let (p, fitted) = clip_for(data, n, &a.sha256)?;
            let (sha, seconds) = look(&p)?;
            let mut m = json!({ "clip": n, "sha256": sha, "url": format!("/stage/v1/clips/{n}?sha={sha}"), "seconds": (seconds * 1000.0).round() / 1000.0, "fitted": fitted });
            if let Some(t) = turn {
                m["turn_deg"] = json!(t);
            }
            if let Some(p) = pair {
                m["pair"] = p;
            }
            Some(m)
        })
        .collect()
}

/// A place this agent has, as the stage gives it: a 3D set (its set.json as `spec`) or an uploaded picture.
fn place(data: &Path, id: &str) -> Option<Value> {
    if let Some(d) = store::set_json(data, id) {
        let p = store::set_file(data, id)?;
        let sha = d["sha256"].as_str().unwrap_or_default().to_string();
        return Some(json!({ "id": d["id"], "title": d["title"], "sha256": sha, "url": format!("/stage/v1/scene?sha={sha}"),
            "kind": if d["kind"] == "mesh" { "glb" } else { "panorama" }, "bytes": std::fs::metadata(p).ok()?.len(), "lent": false, "expires": null, "spec": d }));
    }
    let p = store::background_path(data, id)?;
    let (sha, _) = look(&p)?;
    Some(json!({ "id": id, "title": id.replace('_', " "), "sha256": sha, "url": format!("/stage/v1/scene?sha={sha}"), "kind": "picture",
        "bytes": std::fs::metadata(&p).ok()?.len(), "lent": false, "expires": null }))
}

/// Every place: the sets, then the pictures.
fn places(data: &Path) -> Vec<Value> {
    store::set_ids(data).iter().chain(store::custom_backgrounds(data).iter()).filter_map(|id| place(data, id)).collect()
}

pub fn state(data: &Path, agent: &str, st: &store::State, lent_ok: bool) -> Value {
    let a = body(st, lent_ok);
    let set = place(data, &st.background);
    json!({
        "v": 1, "agent": agent,
        "avatar": a.map(|a| json!({ "sha256": a.sha256, "url": format!("/stage/v1/avatar?sha={}", a.sha256), "name": a.name, "lent": !a.link.is_empty(), "expires": null })),
        "look": a.map(|a| a.look.clone()).unwrap_or(Value::Null),
        "dances": a.map(|a| dances(data, a)).unwrap_or_default(),
        "moves": a.map(|a| moves(data, a)).unwrap_or_default(),
        "loops": a.map(|a| loops(data, a)).unwrap_or_default(),
        "set": set, "sets": places(data), "choreography": null,
    })
}

/// One of the files the state names now, and nothing else.
pub fn file(data: &Path, st: &store::State, lent_ok: bool, path: &str, sha: &str) -> Option<PathBuf> {
    let same = |p: PathBuf| look(&p).filter(|(s, _)| s == sha).map(|_| p);
    match path {
        "/stage/v1/avatar" => body(st, lent_ok).filter(|a| a.sha256 == sha).map(|a| data.join("avatars").join(format!("{}.vrm", a.id))).filter(|p| p.exists()),
        // Any place the state lists, by its sha256: the one shown, or another the program would rather use.
        "/stage/v1/scene" => {
            let _ = st;
            places(data).iter().find(|p| p["sha256"] == sha)?;
            store::set_ids(data).iter().filter_map(|id| store::set_file(data, id)).chain(store::custom_backgrounds(data).iter().filter_map(|b| store::background_path(data, b))).find_map(same)
        }
        _ => {
            let n = path.strip_prefix("/stage/v1/clips/")?;
            let a = body(st, lent_ok)?;
            let d = dances(data, a);
            let m = moves(data, a);
            let l = loops(data, a);
            d.iter().chain(m.iter()).chain(l.iter()).find(|d| d["clip"] == n && d["sha256"] == sha)?;
            clip_for(data, n, &a.sha256).map(|(p, _)| p)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clip of `secs`, as a .vrma holds its length.
    fn vrma(secs: f64) -> Vec<u8> {
        let mut j = json!({ "animations": [{ "samplers": [{ "input": 0, "output": 1 }, { "input": 2, "output": 1 }] }], "accessors": [{ "max": [secs / 2.0] }, {}, { "max": [secs] }] }).to_string().into_bytes();
        while !j.len().is_multiple_of(4) {
            j.push(b' ');
        }
        [&b"glTF\x02\0\0\0"[..], &(20 + j.len() as u32).to_le_bytes(), &(j.len() as u32).to_le_bytes(), b"JSON", &j].concat()
    }

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("avatarx-stage-{}", crate::config::random_hex(6).unwrap()));
        for f in ["avatars", "animations", "backgrounds"] {
            std::fs::create_dir_all(d.join(f)).unwrap();
        }
        d
    }

    #[test]
    fn loops_carry_seats_and_poles_for_guests_and_are_served() {
        let d = dir();
        std::fs::write(d.join("avatars/a.vrm"), b"the body").unwrap();
        let a = store::Avatar { id: "a".into(), sha256: store::file_sha256(&d.join("avatars/a.vrm")).unwrap(), blocked: json!({ "clips": ["rude-loop"], "reason": "no" }), ..Default::default() };
        let st = store::State { active: Some("a".into()), avatars: vec![a], ..Default::default() };
        for n in ["pole-dance", "seated-idle-loop", "seated-idle-loop-in", "wave", "rude-loop", "groove"] {
            std::fs::write(d.join(format!("animations/{n}.vrma")), vrma(3.2)).unwrap();
        }
        receive_info(&d, &json!({
            "pole-dance": { "dance": true, "loop": true, "bpm": 100 }, "seated-idle-loop": { "dance": false, "loop": true },
            "seated-idle-loop-in": { "dance": false, "loop": false }, "wave": { "dance": false, "loop": false },
            "rude-loop": { "dance": false, "loop": true }, "groove": { "dance": true, "loop": true },
        })).unwrap();
        let s = state(&d, "X", &st, false);
        let names: Vec<_> = s["loops"].as_array().unwrap().iter().map(|x| x["clip"].as_str().unwrap().to_string()).collect();
        assert_eq!(names.len(), 3, "looping clips only, none the body refuses, no -in: {names:?}");
        for n in ["pole-dance", "seated-idle-loop", "groove"] { assert!(names.iter().any(|x| x == n), "{n}"); }
        assert!(s["dances"].as_array().unwrap().iter().all(|x| x["clip"] != "pole-dance"), "the pole stays out of the dances a music player picks");
        let pole = s["loops"].as_array().unwrap().iter().find(|x| x["clip"] == "pole-dance").unwrap();
        assert_eq!(pole["tempo"]["bpm"], json!(100.0));
        let sha = pole["sha256"].as_str().unwrap();
        assert!(file(&d, &st, false, "/stage/v1/clips/pole-dance", sha).is_some(), "a loop's file is served");
        assert!(file(&d, &st, false, "/stage/v1/clips/rude-loop", sha).is_none(), "one the body refuses is not");
    }

    #[test]
    fn clip_tempo_is_kept_only_when_sane() {
        let d = dir();
        receive_info(&d, &json!({
            "pole-dance": { "dance": true, "bpm": 100, "beats": 64, "beat0": 0.12, "pole": { "position": [-0.4, 0, 0], "axis": [0, 1, 0] } },
            "gogo": { "dance": true, "bpm": 125.0, "beats": 48 },
            "nod": { "dance": false, "bpm": 900 },
            "wave": { "dance": false },
            "odd": { "dance": true, "bpm": "fast", "beat0": -3 },
            "far-pole": { "dance": true, "bpm": 90, "beat0": -1, "pole": { "position": [40, 0, 0] } },
        })).unwrap();
        let t = tempos(&d);
        assert_eq!(t["pole-dance"], json!({ "bpm": 100.0, "beat0": 0.12, "beats": 64.0, "pole": { "position": [-0.4, 0.0, 0.0] } }));
        assert_eq!(t["gogo"]["bpm"], json!(125.0));
        assert_eq!(t["gogo"]["beat0"], json!(0.0), "no beat0: the clip starts on a beat");
        assert_eq!(t["far-pole"], json!({ "bpm": 90.0, "beat0": 0.0 }), "a beat0 or pole out of range is dropped, the bpm kept");
        for n in ["nod", "wave", "odd"] {
            assert!(t.get(n).is_none(), "{n}: no sane bpm, no tempo");
        }
    }

    #[test]
    fn moves_carry_turns_and_pairs_and_their_files_are_served() {
        let d = dir();
        std::fs::write(d.join("avatars/a.vrm"), b"the body").unwrap();
        let a = store::Avatar { id: "a".into(), sha256: store::file_sha256(&d.join("avatars/a.vrm")).unwrap(), ..Default::default() };
        let st = store::State { active: Some("a".into()), avatars: vec![a], ..Default::default() };
        for n in ["turn-left-90", "handshake", "wave", "bad-turn"] {
            std::fs::write(d.join(format!("animations/{n}.vrma")), vrma(1.6)).unwrap();
        }
        receive_info(&d, &json!({
            "turn-left-90": { "dance": false, "root_motion": { "turn_deg": 90 } },
            "handshake": { "dance": false, "pair": { "partner_at": [-0.16, 0, 0.95], "partner_facing": 180, "contact": { "at": [-0.08, 1.07, 0.48], "from": 0.7, "to": 1.9, "hand": "right" } } },
            "wave": { "dance": false },
            "bad-turn": { "dance": false, "root_motion": { "turn_deg": "lots" }, "pair": { "partner_at": [9, 0, 0] } },
        })).unwrap();
        let s = state(&d, "X", &st, false);
        let m = s["moves"].as_array().unwrap();
        let names: Vec<_> = m.iter().map(|x| x["clip"].as_str().unwrap()).collect();
        assert_eq!(names.len(), 2, "only clips that turn or pair, with sane numbers: {names:?}");
        let turn = m.iter().find(|x| x["clip"] == "turn-left-90").unwrap();
        assert_eq!(turn["turn_deg"], json!(90.0));
        let hs = m.iter().find(|x| x["clip"] == "handshake").unwrap();
        assert_eq!((hs["pair"]["partner_at"][2].as_f64(), hs["pair"]["partner_facing"].as_f64(), hs["pair"]["contact"]["from"].as_f64()), (Some(0.95), Some(180.0), Some(0.7)));
        let sha = hs["sha256"].as_str().unwrap().to_string();
        assert!(file(&d, &st, false, "/stage/v1/clips/handshake", &sha).is_some(), "a move's file is served like a dance's");
        assert!(file(&d, &st, false, "/stage/v1/clips/wave", &sha).is_none(), "a clip that is neither is not");
    }

    #[test]
    fn the_stage_shows_the_worn_body_and_its_own_dances_only() {
        let d = dir();
        std::fs::write(d.join("avatars/a.vrm"), b"the body").unwrap();
        std::fs::write(d.join("avatars/b.vrm"), b"another").unwrap();
        let sha = |p: &str| store::file_sha256(&d.join(p)).unwrap();
        let a = store::Avatar { id: "a".into(), name: "A".into(), sha256: sha("avatars/a.vrm"), blocked: json!({ "clips": ["rumba"], "reason": "no" }), ..Default::default() };
        let b = store::Avatar { id: "b".into(), sha256: sha("avatars/b.vrm"), ..Default::default() };
        let mut st = store::State { active: Some("a".into()), avatars: vec![a, b], ..Default::default() };
        for n in ["groove", "rumba", "groove-in", "sit", "maracas", "pole-spin", "untold"] {
            std::fs::write(d.join(format!("animations/{n}.vrma")), vrma(4.8)).unwrap();
        }
        assert_eq!(state(&d, "X", &st, false)["dances"], json!([]), "nothing is said of any clip yet");
        let dance = |e: &str| json!({ "dance": true, "loop": true, "energy": e, "faces": "away", "bodies": "any" });
        receive_info(&d, &json!({ "groove": dance("high"), "rumba": dance("low"), "groove-in": dance("low"), "sit": { "dance": false }, "maracas": dance("high"), "pole-spin": dance("high") })).unwrap();
        assert!(receive_info(&d, &json!({ "../x": {} })).is_err() && receive_info(&d, &json!([])).is_err());
        std::fs::create_dir_all(d.join("props")).unwrap();
        store::receive_prop(&d, "maraca", &mut &[&b"glTF\x02\0\0\0"[..], &22u32.to_le_bytes(), &2u32.to_le_bytes(), b"JSON{}"].concat()[..]).unwrap();
        store::receive_prop(&d, "maraca", &mut &br#"{"clips":{"maracas":{"bone":"rightHand"}}}"#[..]).unwrap();
        let s = state(&d, "X", &st, false);
        let names: Vec<_> = s["dances"].as_array().unwrap().iter().map(|x| x["clip"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["groove"], "not the blocked one, the way in, a seat, one with a prop, the pole, or one nothing is said of");
        let g = &s["dances"][0];
        assert_eq!((g["seconds"].as_f64(), g["loop"].as_bool(), g["energy"].as_f64(), g["fitted"].as_bool()), (Some(4.8), Some(true), Some(0.9), Some(false)));
        let get = |st: &store::State, lent: bool, p: &str, sha: &str| file(&d, st, lent, p, sha).is_some();
        let (body_sha, clip_sha) = (sha("avatars/a.vrm"), sha("animations/groove.vrma"));
        assert!(get(&st, false, "/stage/v1/avatar", &body_sha) && get(&st, false, "/stage/v1/clips/groove", &clip_sha));
        assert!(!get(&st, false, "/stage/v1/avatar", &sha("avatars/b.vrm")), "only the body that is worn");
        // (all these clips are the same bytes: the name must be one the state lists too)
        for p in ["/stage/v1/clips/rumba", "/stage/v1/clips/sit", "/stage/v1/clips/../agent-key", "/stage/v1/agent-key", "/stage/v1/clips/"] {
            assert!(!get(&st, false, p, &clip_sha), "{p}");
        }
        assert!(!get(&st, false, "/stage/v1/clips/groove", &body_sha) && !get(&st, false, "/stage/v1/avatar", ""));
        // A clip fitted to this body is the one given.
        std::fs::create_dir_all(d.join("animations/fit").join(&body_sha)).unwrap();
        std::fs::write(d.join("animations/fit").join(&body_sha).join("groove.vrma"), vrma(5.0)).unwrap();
        let s = state(&d, "X", &st, false);
        assert_eq!((s["dances"][0]["fitted"].as_bool(), s["dances"][0]["seconds"].as_f64()), (Some(true), Some(5.0)));
        assert!(!get(&st, false, "/stage/v1/clips/groove", &clip_sha), "the standard one no longer");
        // Every place, not only the one shown; each one's file by its sha256 alone.
        std::fs::write(d.join("backgrounds/loft.jpg"), [&[0xFFu8, 0xD8, 0xFF, 0xE0][..], b"loft"].concat()).unwrap();
        std::fs::write(d.join("backgrounds/cafe.png"), [&b"\x89PNG\r\n\x1a\n"[..], b"cafe"].concat()).unwrap();
        st.background = "loft".into();
        let s = state(&d, "X", &st, false);
        let all = s["sets"].as_array().unwrap();
        assert_eq!((s["set"]["id"].as_str(), all.len()), (Some("loft"), 2));
        assert!(all.iter().all(|p| p["kind"] == "picture" && p["bytes"].as_u64() > Some(0)));
        let cafe = all.iter().find(|p| p["id"] == "cafe").unwrap()["sha256"].as_str().unwrap().to_string();
        assert!(get(&st, false, "/stage/v1/scene", &cafe), "a place not shown now");
        assert!(!get(&st, false, "/stage/v1/scene", &clip_sha) && !get(&st, false, "/stage/v1/scene", ""), "nothing but a listed place");
        // Lent: nothing of it until the owner says so.
        st.avatars[0].link = "lnk_x".into();
        st.avatars[0].look = json!({ "colors": {} });
        let s = state(&d, "X", &st, false);
        assert!(s["avatar"].is_null() && s["look"].is_null() && s["dances"] == json!([]) && !get(&st, false, "/stage/v1/avatar", &body_sha));
        let s = state(&d, "X", &st, true);
        assert!(s["avatar"]["lent"] == true && s["dances"][0]["lent"] == true && get(&st, true, "/stage/v1/avatar", &body_sha));
    }

    #[test]
    fn a_pairing_link_carries_the_key_in_its_fragment() {
        let l = pairing_link("lull", "https://192.168.1.50:8795/", "Home Agent", "ab+c", Some(&"0f".repeat(32)));
        assert_eq!(l, format!("lull-stage:https://192.168.1.50:8795#name=Home%20Agent&key=ab%2Bc&pin={}", "0f".repeat(32)));
        assert_eq!(pairing_link("lull", "https://agent.example", "Helper", "k", None), "lull-stage:https://agent.example#name=Helper&key=k");
        let q = qr_text(&l).unwrap();
        assert!(q.lines().count() > 10 && q.lines().all(|r| r.chars().count() == q.lines().next().unwrap().chars().count()));
        let d = dir();
        assert!(cert_pin(&d).is_none());
        std::fs::write(d.join("tls-cert.pem"), "-----BEGIN CERTIFICATE-----\nAAEC\n-----END CERTIFICATE-----\n").unwrap();
        assert_eq!(cert_pin(&d).as_deref(), Some("ae4b3280e56e2faf83f414a6e3dabe9d5fbe18976544c05fed121accb85b53fc"), "sha256 of the DER, bytes 00 01 02");
    }

    #[test]
    fn a_pairing_names_the_address_the_owner_used() {
        let d = dir();
        std::fs::write(d.join("tls-cert.pem"), "-----BEGIN CERTIFICATE-----\nAAEC\n-----END CERTIFICATE-----\n").unwrap();
        let cfg = crate::config::Config { tls: true, bind: "192.168.1.50:8795".into(), tls_names: vec!["studio".into()], ..Default::default() };
        let pin = cert_pin(&d);
        assert_eq!(pair_page(&cfg, &d, None, Some("https://192.168.1.50:8795"), None, Some("x")), Some(("https://192.168.1.50:8795".into(), pin.clone())), "its own address: pinned");
        assert_eq!(pair_page(&cfg, &d, None, None, None, Some("studio:8795")).unwrap().1, pin, "a name it answers as itself");
        assert_eq!(pair_page(&cfg, &d, None, None, Some("agent.example.com"), Some("127.0.0.1:8797")), Some(("https://agent.example.com".into(), None)), "behind a proxy with a public name: no pin");
        assert_eq!(pair_page(&cfg, &d, Some("https://agent.example.com/"), None, None, None).unwrap().0, "https://agent.example.com", "the app says where it reaches the page");
        assert!(pair_page(&cfg, &d, None, None, None, None).is_none());
        let h = pairing_link_https("https://updates.example.com/", "lull", "https://192.168.1.50:8795/", "Home", "k+1", Some("ab"));
        assert_eq!(h, "https://updates.example.com/lull/pair#name=Home&key=k%2B1&url=https%3A%2F%2F192.168.1.50%3A8795&pin=ab");
        let p = pairing(&cfg, &d, "lull", "https://192.168.1.50:8795", pin.as_deref()).unwrap();
        assert!(p["link"].as_str().unwrap().starts_with("lull-stage:"));
        let set = crate::config::Config { pair_link_base: "https://updates.example.com".into(), ..cfg.clone() };
        let p = pairing(&set, &d, "lull", "https://192.168.1.50:8795", pin.as_deref()).unwrap();
        assert!(p["link_https"].as_str().unwrap().starts_with("https://updates.example.com/lull/pair#"), "the configured base");
        let none = crate::config::Config { pair_link_base: "-".into(), ..cfg.clone() };
        assert_eq!(pairing_link_best(&none, "lull", "https://h", "k", None), "lull-stage:https://h#name=Agent&key=k", "no https base: the scheme link");
        let q = qr_rows("lull-stage:https://x#name=a&key=b").unwrap();
        assert!(q.len() > 20 && q.iter().all(|r| r.len() == q.len() && r.chars().all(|c| c == '0' || c == '1')));
    }

    #[test]
    fn each_program_has_a_key_of_its_own() {
        let d = dir();
        assert!(keys(&d).is_empty(), "closed until one is made");
        let g = make_key(&d, "gapless").unwrap();
        let l = make_key(&d, "lull").unwrap();
        assert!(g.len() == 64 && g != l && make_key(&d, "lull").unwrap() == l);
        assert!(d.join("stage-key").exists(), "Gapless's stays where it was");
        assert_eq!((who(&d, &g).as_deref(), who(&d, &l).as_deref(), who(&d, "x")), (Some("gapless"), Some("lull"), None));
        for bad in ["", "../x", "Lull", "a/b", &"x".repeat(33)] {
            assert!(make_key(&d, bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(d.join("stage-keys/lull")).unwrap().permissions()) & 0o777, 0o600);
        assert!(lent_ok("gapless", true) && !lent_ok("lull", true) && !lent_ok("gapless", false));
        drop_key(&d, "lull").unwrap();
        assert!(who(&d, &l).is_none() && who(&d, &g).is_some() && drop_key(&d, "lull").is_ok());
    }
}
