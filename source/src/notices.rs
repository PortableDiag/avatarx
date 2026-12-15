//! The owner's wristwatch (#4784 405): its settings and its notifications. Settings are the owner's, kept as one small
//! object; notifications (an agent's message, a purchase or fit done, an AvatarX alert) are kept newest first, the last
//! 60, each read or not, so the watch shows an unread count and a list.
use serde_json::{json, Value};
use std::path::Path;

const KEEP: usize = 60;

fn file(data: &Path, name: &str) -> std::path::PathBuf {
    data.join(name)
}
fn read(data: &Path, name: &str) -> Option<Value> {
    std::fs::read(file(data, name)).ok().and_then(|b| serde_json::from_slice(&b).ok())
}
fn write(data: &Path, name: &str, v: &Value) -> Result<(), String> {
    let tmp = file(data, &format!("{name}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file(data, name)).map_err(|e| e.to_string())
}

/// The watch's settings, with every default filled in.
pub fn settings(data: &Path) -> Value {
    clean(&read(data, "watch.json").unwrap_or(json!({})))
}

fn clean(v: &Value) -> Value {
    let pick = |k: &str, ok: &[&str], d: &str| v[k].as_str().filter(|x| ok.contains(x)).unwrap_or(d).to_string();
    let num = |k: &str, lo: f64, hi: f64, d: f64| v[k].as_f64().map(|x| x.clamp(lo, hi)).unwrap_or(d);
    let color = v["color"].as_str().filter(|c| c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())).unwrap_or("#7fe3ff");
    json!({
        "hours": pick("hours", &["24", "12"], "24"),
        "seconds": v["seconds"].as_bool().unwrap_or(false),
        "wrist": pick("wrist", &["left", "right"], "left"),
        "wake": pick("wake", &["look", "always"], "look"),
        "brightness": num("brightness", 0.2, 1.0, 1.0),
        "size": num("size", 0.7, 1.6, 1.0),
        // The menu and its panels, both watches: dragged by the menu's bottom-right corner, kept (the owner, 2026-12-12).
        "ui": num("ui", 0.5, 1.7, 1.0),
        "color": color,
        // What it is worn as: the armband, or the knight's gauntlet (parked by the owner 2026-12-12: "the square on
        // the gauntlet looks very janky"; kept as a setting, not offered).
        // The wrist devices he picked (2026-12-12): the screen cuff on the watch's wrist, its partner on the other.
        "body": pick("body", &["device", "band", "gauntlet"], "device"),
        // The devices' strips (the owner: not the yellow; "lime green or black or something ... or chrome").
        "trim": pick("trim", &["chrome", "black", "lime", "color"], "chrome"),
        // The watch menu's look (the owner picks one of the four, 2026-12-11): a dial, tiles, the agent's card, a fan.
        "style": pick("style", &["tiles", "ring", "card", "fan"], "card"),
        // A style kept per game (the SteamVR watch knows which is running): its SteamVR key to the style.
        "games": v["games"].as_object().map(|m| m.iter().filter(|(k, s)| !k.is_empty() && k.len() <= 120 && matches!(s.as_str(), Some("tiles" | "ring" | "card" | "fan")))
            .take(60).map(|(k, s)| (k.clone(), s.clone())).collect::<serde_json::Map<_, _>>()).unwrap_or_default(),
    })
}

/// Settings changed: the fields given, the rest kept.
pub fn set(data: &Path, with: &Value) -> Result<Value, String> {
    let mut cur = settings(data);
    for (k, x) in with.as_object().ok_or("settings are an object")? {
        cur[k] = x.clone();
    }
    let out = clean(&cur);
    write(data, "watch.json", &out)?;
    Ok(out)
}

pub fn list(data: &Path) -> Vec<Value> {
    read(data, "notices.json").and_then(|v| v.as_array().cloned()).unwrap_or_default()
}

/// A new notification: kind (message, store, alert), its text, who it is from. Its id.
pub fn add(data: &Path, kind: &str, text: &str, from: &str) -> Result<Value, String> {
    let text: String = text.trim().chars().take(400).collect();
    if text.is_empty() {
        return Err("a notification has text".into());
    }
    let kind = match kind { "message" | "store" | "alert" => kind, _ => "alert" };
    let n = json!({
        "id": crate::config::random_hex(5)?, "kind": kind, "text": text, "from": from.chars().take(60).collect::<String>(),
        "at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0), "read": false,
    });
    let mut all = list(data);
    all.insert(0, n.clone());
    all.truncate(KEEP);
    write(data, "notices.json", &Value::Array(all))?;
    Ok(n)
}

/// Marked read: these ids, or all of them when none are given.
pub fn read_all(data: &Path, ids: &[String]) -> Result<usize, String> {
    let mut all = list(data);
    let mut n = 0;
    for x in all.iter_mut() {
        if (ids.is_empty() || ids.iter().any(|i| x["id"] == i.as_str())) && x["read"] != true {
            x["read"] = json!(true);
            n += 1;
        }
    }
    write(data, "notices.json", &Value::Array(all))?;
    Ok(n)
}

/// Deleted: these ids, or every one already read when none are given. How many went.
pub fn delete(data: &Path, ids: &[String]) -> Result<usize, String> {
    let all = list(data);
    let n = all.len();
    let keep: Vec<Value> = all.into_iter().filter(|x| if ids.is_empty() { x["read"] != true } else { !ids.iter().any(|i| x["id"] == i.as_str()) }).collect();
    let gone = n - keep.len();
    write(data, "notices.json", &Value::Array(keep))?;
    Ok(gone)
}

pub fn unread(data: &Path) -> usize {
    list(data).iter().filter(|x| x["read"] != true).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deleted_by_id_or_every_read_one() {
        let d = std::env::temp_dir().join(format!("avatarx-notices-del-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let a = add(&d, "message", "one", "x").unwrap();
        let b = add(&d, "message", "two", "x").unwrap();
        add(&d, "message", "three", "x").unwrap();
        assert_eq!(delete(&d, &[a["id"].as_str().unwrap().to_string()]).unwrap(), 1);
        assert_eq!(list(&d).len(), 2);
        read_all(&d, &[b["id"].as_str().unwrap().to_string()]).unwrap();
        assert_eq!(delete(&d, &[]).unwrap(), 1);
        assert_eq!(list(&d).iter().map(|x| x["text"].as_str().unwrap()).collect::<Vec<_>>(), vec!["three"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn watch_settings_and_notices() {
        let d = std::env::temp_dir().join(format!("avatarx-notices-{}", crate::config::random_hex(6).unwrap()));
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(settings(&d)["hours"], "24");
        let s = set(&d, &json!({"hours": "12", "size": 9.0, "color": "red", "evil": 1})).unwrap();
        assert_eq!(s["hours"], "12");
        assert_eq!(s["size"], 1.6);
        assert_eq!(s["color"], "#7fe3ff");
        assert!(s.get("evil").is_none());
        assert_eq!(settings(&d)["hours"], "12");
        let a = add(&d, "message", "  hi  ", "an agent").unwrap();
        add(&d, "weird", "x", "").unwrap();
        assert!(add(&d, "alert", "   ", "").is_err());
        assert_eq!(unread(&d), 2);
        assert_eq!(list(&d)[1]["text"], "hi");
        assert_eq!(list(&d)[0]["kind"], "alert");
        read_all(&d, &[a["id"].as_str().unwrap().to_string()]).unwrap();
        assert_eq!(unread(&d), 1);
        read_all(&d, &[]).unwrap();
        assert_eq!(unread(&d), 0);
    }
}
