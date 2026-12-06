//! Laser spots (the owner's ask, 2026-12-06): where the laser in the owner's hand rests on a room, kept so the agent
//! knows exactly what "this" is (which node of which set, the point on it, the face) and can have it refined by the
//! set's maker (Bots & Borgs). The page sends them; the agent reads them; the last 40 are kept in spots.json.
use serde_json::{json, Value};
use std::path::Path;

const KEEP: usize = 40;

fn path(data: &Path) -> std::path::PathBuf {
    data.join("spots.json")
}

pub fn list(data: &Path) -> Vec<Value> {
    std::fs::read(path(data)).ok().and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok()).unwrap_or_default()
}

fn save_all(data: &Path, all: &[Value]) -> Result<(), String> {
    let tmp = data.join("spots.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path(data)).map_err(|e| e.to_string())
}

/// Text fields cut to size, numbers kept, lists of numbers kept (at most 3 long), node paths at most 12 names.
fn clean(v: &Value) -> Value {
    let s = |k: &str, n: usize| v[k].as_str().map(|x| x.chars().take(n).collect::<String>());
    let nums = |k: &str| v[k].as_array().map(|a| a.iter().take(3).filter_map(|x| x.as_f64()).map(|x| (x * 1000.0).round() / 1000.0).collect::<Vec<_>>());
    json!({
        "set": s("set", 80), "set_sha256": s("set_sha256", 64), "set_title": s("set_title", 120),
        "on": s("on", 20),  // set, agent, prop, thing
        "by": s("by", 10),  // owner, agent: whose laser
        "node": s("node", 120), "node_path": v["node_path"].as_array().map(|a| a.iter().take(12).filter_map(|x| x.as_str().map(|t| t.chars().take(120).collect::<String>())).collect::<Vec<_>>()),
        "label": s("label", 160), "about": s("about", 300), "material": s("material", 120), "face": v["face"].as_u64(),
        "point_set": nums("point_set"), "point_local": nums("point_local"), "normal": nums("normal"),
        "eye": nums("eye"), "distance": v["distance"].as_f64().map(|x| (x * 1000.0).round() / 1000.0),
        "words": s("words", 900),
        "also": v["also"].as_array().map(|a| a.iter().take(4).map(|o| json!({ "node": o["node"].as_str().map(|x| x.chars().take(120).collect::<String>()), "label": o["label"].as_str().map(|x| x.chars().take(160).collect::<String>()) })).collect::<Vec<_>>()),
    })
}

/// A new spot from the page; its id.
pub fn add(data: &Path, v: &Value) -> Result<Value, String> {
    let mut spot = clean(v);
    let id = crate::config::random_hex(4)?;
    spot["id"] = json!(id);
    spot["at"] = json!(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0));
    let mut all = list(data);
    all.insert(0, spot.clone());
    all.truncate(KEEP);
    save_all(data, &all)?;
    Ok(spot)
}

pub fn get(data: &Path, id: &str) -> Option<Value> {
    list(data).into_iter().find(|s| s["id"] == id)
}

/// Fields set on a spot (its photo's capture id, a refine request's state).
pub fn update(data: &Path, id: &str, with: &Value) -> Option<Value> {
    let mut all = list(data);
    let s = all.iter_mut().find(|s| s["id"] == id)?;
    for (k, v) in with.as_object()?.iter() {
        if matches!(k.as_str(), "photo" | "refine") {
            s[k] = v.clone();
        }
    }
    let out = s.clone();
    save_all(data, &all).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spots_are_kept_cleaned_newest_first_and_capped() {
        let d = std::env::temp_dir().join(format!("avatarx-spots-{}", crate::config::random_hex(6).unwrap()));
        std::fs::create_dir_all(&d).unwrap();
        let a = add(&d, &json!({"set": "board", "node": "table_top", "node_path": ["table_top", "table"], "point_set": [1.23456, 0.7, -2.0, 9.0], "evil": "x"})).unwrap();
        assert_eq!(a["point_set"], json!([1.235, 0.7, -2.0]));
        assert!(a.get("evil").is_none());
        for _ in 0..45 { add(&d, &json!({"node": "n"})).unwrap(); }
        let all = list(&d);
        assert_eq!(all.len(), KEEP);
        assert!(get(&d, a["id"].as_str().unwrap()).is_none(), "the oldest went");
        let id = all[0]["id"].as_str().unwrap().to_string();
        let u = update(&d, &id, &json!({"photo": "abc", "node": "changed"})).unwrap();
        assert_eq!(u["photo"], "abc");
        assert_eq!(u["node"], "n", "only photo and refine change");
        let _ = std::fs::remove_dir_all(&d);
    }
}
