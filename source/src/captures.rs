//! Captures (#4784 85/165-170): photos and short videos taken with a camera on the page, by the owner (the camera in
//! VR) or for the agent (POST /agent/v1/capture). Kept in the data folder's captures/ until deleted, the newest 200;
//! listed newest first, fetched by id, deleted by id. Each is `<id>.<jpg|webm|mp4>` with `<id>.json` beside it.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const MAX_PHOTO: u64 = 15 * 1024 * 1024;
pub const MAX_CLIP: u64 = 300 * 1024 * 1024;
const KEEP: usize = 200;

fn dir(data: &Path) -> PathBuf {
    data.join("captures")
}

/// An id as this module makes them: 8-32 lowercase hex.
pub fn clean_id(id: &str) -> Option<&str> {
    (id.len() >= 8 && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).then_some(id)
}

/// What the bytes are, by their first bytes: a JPEG or PNG photo, a WebM or MP4 video.
pub fn sniff(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("photo", "jpg"))
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("photo", "png"))
    } else if b.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        Some(("clip", "webm"))
    } else if b.len() > 12 && &b[4..8] == b"ftyp" {
        Some(("clip", "mp4"))
    } else {
        None
    }
}

fn content_type(ext: &str) -> &'static str {
    match ext {
        "jpg" => "image/jpeg",
        "png" => "image/png",
        "webm" => "video/webm",
        _ => "video/mp4",
    }
}

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Keep one: `by` owner or agent, the room it was taken in, `request` the agent's ask it answers (if any).
pub fn save(data: &Path, bytes: &[u8], by: &str, set: &str, request: &str, seconds: Option<f64>, private: bool) -> Result<Value, String> {
    let (kind, ext) = sniff(bytes).ok_or("a capture is a JPEG or PNG photo, or a WebM or MP4 video")?;
    let max = if kind == "photo" { MAX_PHOTO } else { MAX_CLIP };
    if bytes.len() as u64 > max {
        return Err(format!("a {kind} is at most {} MB", max / 1024 / 1024));
    }
    let d = dir(data);
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let id = format!("{:x}{}", now_ms(), crate::config::random_hex(2)?);
    let clean = |s: &str, n: usize| s.chars().filter(|c| c.is_ascii_alphanumeric() || "-_ ".contains(*c)).take(n).collect::<String>();
    let meta = json!({
        "id": id, "kind": kind, "type": content_type(ext), "file": format!("{id}.{ext}"), "bytes": bytes.len(),
        "taken_at": (now_ms() / 1000) as u64, "by": if by == "agent" { "agent" } else { "owner" },
        "set": clean(set, 64), "request": clean(request, 32),
        "seconds": seconds.filter(|s| s.is_finite() && *s > 0.0).map(|s| (s * 10.0).round() / 10.0),
        // The owner's own capture with a body shown in detail: his alone, never public or sent to anyone else.
        "private": private && by != "agent",
    });
    std::fs::write(d.join(format!("{id}.{ext}")), bytes).map_err(|e| e.to_string())?;
    std::fs::write(d.join(format!("{id}.json")), meta.to_string()).map_err(|e| e.to_string())?;
    prune(data);
    Ok(meta)
}

/// Newest first.
pub fn list(data: &Path) -> Vec<Value> {
    let mut out: Vec<Value> = std::fs::read_dir(dir(data)).into_iter().flatten().flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()))
        .filter(|v| v["id"].as_str().and_then(clean_id).is_some() && v["file"].as_str().is_some_and(|f| dir(data).join(f).is_file()))
        .collect();
    out.sort_by(|a, b| b["id"].as_str().cmp(&a["id"].as_str()));
    out
}

pub fn get(data: &Path, id: &str) -> Option<Value> {
    let id = clean_id(id)?;
    list(data).into_iter().find(|v| v["id"] == id)
}

/// The file and its content type.
pub fn file(data: &Path, id: &str) -> Option<(PathBuf, String)> {
    let v = get(data, id)?;
    Some((dir(data).join(v["file"].as_str()?), v["type"].as_str()?.to_string()))
}

pub fn remove(data: &Path, id: &str) -> bool {
    let Some(v) = get(data, id) else { return false };
    let _ = std::fs::remove_file(dir(data).join(v["file"].as_str().unwrap_or("")));
    std::fs::remove_file(dir(data).join(format!("{}.json", v["id"].as_str().unwrap_or("")))).is_ok()
}

fn prune(data: &Path) {
    for v in list(data).into_iter().skip(KEEP) {
        if let Some(id) = v["id"].as_str() {
            remove(data, id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("avatarx-captures-{}", crate::config::random_hex(6).unwrap()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn captures_are_kept_listed_fetched_and_deleted() {
        let d = dir();
        let jpg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        let a = save(&d, &jpg, "owner", "board-room", "", None, false).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let mut webm = vec![0x1A, 0x45, 0xDF, 0xA3];
        webm.extend_from_slice(&[0; 40]);
        let b = save(&d, &webm, "agent", "night-train", "r1", Some(4.04), false).unwrap();
        assert_eq!((a["kind"].as_str(), b["kind"].as_str(), b["seconds"].as_f64()), (Some("photo"), Some("clip"), Some(4.0)));
        let l = list(&d);
        assert_eq!(l.iter().map(|v| v["id"].clone()).collect::<Vec<_>>(), vec![b["id"].clone(), a["id"].clone()], "newest first");
        let (p, ct) = file(&d, a["id"].as_str().unwrap()).unwrap();
        assert_eq!((std::fs::read(p).unwrap(), ct.as_str()), (jpg.to_vec(), "image/jpeg"));
        assert!(save(&d, b"<html>", "owner", "", "", None, false).is_err(), "only photos and videos");
        assert!(file(&d, "../../etc").is_none() && !remove(&d, "zz"));
        assert!(remove(&d, a["id"].as_str().unwrap()));
        assert_eq!(list(&d).len(), 1);
    }
}
