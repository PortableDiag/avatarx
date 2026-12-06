//! Rooms been in (#4784 335/338): per room (a set or a background), first and last seen, visits, the time spent
//! (only while a page is open), the longest stay, and the owner's own favourite mark. The agent reads it to answer
//! "somewhere we haven't been" and "our favourites". Kept in rooms.json.
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Pages with the event stream open: time counts only while there is one.
pub static OPEN: AtomicUsize = AtomicUsize::new(0);
pub struct Open;
impl Open {
    pub fn new() -> Open {
        OPEN.fetch_add(1, Ordering::SeqCst);
        Open
    }
}
impl Drop for Open {
    fn drop(&mut self) {
        OPEN.fetch_sub(1, Ordering::SeqCst);
    }
}

pub const TICK: u64 = 10;

fn path(data: &Path) -> std::path::PathBuf {
    data.join("rooms.json")
}

pub fn load(data: &Path) -> Value {
    std::fs::read(path(data)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).filter(|v| v.is_object()).unwrap_or_else(|| json!({ "rooms": {} }))
}

fn save(data: &Path, v: &Value) {
    let tmp = data.join("rooms.json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(v).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, path(data));
    }
}

/// One tick: `room` is showing now, a page `open` or not, `secs` since the last tick. A new room starts a visit.
pub fn tick(v: &mut Value, room: &str, open: bool, secs: u64, now: u64) -> bool {
    if !open || room.is_empty() {
        // No page: the stay ends; the next time a page shows the room it is a new visit.
        let had = !v["here"].is_null();
        v["here"] = Value::Null;
        return had;
    }
    if !v["rooms"].is_object() {
        v["rooms"] = json!({});
    }
    let new = v["here"]["room"].as_str() != Some(room);
    let r = &mut v["rooms"][room];
    if !r.is_object() {
        *r = json!({ "first": now, "visits": 0, "seconds": 0, "longest": 0 });
    }
    if new {
        r["visits"] = json!(r["visits"].as_u64().unwrap_or(0) + 1);
        r["last"] = json!(now);
        v["here"] = json!({ "room": room, "since": now, "seconds": 0 });
        return true;
    }
    let stay = v["here"]["seconds"].as_u64().unwrap_or(0) + secs;
    v["here"]["seconds"] = json!(stay);
    let r = &mut v["rooms"][room];
    r["seconds"] = json!(r["seconds"].as_u64().unwrap_or(0) + secs);
    r["last"] = json!(now);
    if stay > r["longest"].as_u64().unwrap_or(0) {
        r["longest"] = json!(stay);
    }
    true
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The record in memory (the ticker and the favourite mark both change it), loaded once.
static REC: std::sync::OnceLock<std::sync::Mutex<Value>> = std::sync::OnceLock::new();
fn rec(data: &Path) -> &'static std::sync::Mutex<Value> {
    REC.get_or_init(|| {
        let mut v = load(data);
        v["here"] = Value::Null;
        std::sync::Mutex::new(v)
    })
}

/// The ticker: every TICK seconds, the room the state shows.
pub fn keep(data: std::path::PathBuf, room: impl Fn() -> String + Send + 'static) {
    rec(&data);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(TICK));
        let r = room();
        let mut v = rec(&data).lock().unwrap();
        if tick(&mut v, &r, OPEN.load(Ordering::SeqCst) > 0, TICK, now()) {
            save(&data, &v);
        }
    });
}

pub fn current(data: &Path) -> Value {
    rec(data).lock().unwrap().clone()
}

/// The owner's favourite mark on a room, apart from time spent.
pub fn favourite(data: &Path, room: &str, on: bool) {
    let mut v = rec(data).lock().unwrap();
    if !v["rooms"].is_object() {
        v["rooms"] = json!({});
    }
    if !v["rooms"][room].is_object() {
        v["rooms"][room] = json!({ "first": now(), "visits": 0, "seconds": 0, "longest": 0 });
    }
    v["rooms"][room]["favourite"] = json!(on);
    save(data, &v);
}

/// The agent's read: every room with its numbers (most time first), the ones never visited, the favourites.
pub fn report(v: &Value, all: &[(String, String)]) -> Value {
    let title = |id: &str| all.iter().find(|(i, _)| i == id).map(|(_, t)| t.clone()).unwrap_or_default();
    let mut been: Vec<Value> = v["rooms"].as_object().into_iter().flatten().filter(|(_, r)| r["visits"].as_u64().unwrap_or(0) > 0 || r["favourite"] == true).map(|(id, r)| json!({
        "room": id, "title": title(id), "visits": r["visits"], "minutes": (r["seconds"].as_u64().unwrap_or(0) as f64 / 60.0 * 10.0).round() / 10.0,
        "longest_minutes": (r["longest"].as_u64().unwrap_or(0) as f64 / 60.0 * 10.0).round() / 10.0,
        "first_seen": r["first"], "last_seen": r["last"], "favourite": r["favourite"] == true,
    })).collect();
    been.sort_by(|a, b| b["minutes"].as_f64().partial_cmp(&a["minutes"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
    let never: Vec<Value> = all.iter().filter(|(id, _)| v["rooms"][id.as_str()]["visits"].as_u64().unwrap_or(0) == 0).map(|(id, t)| json!({ "room": id, "title": t })).collect();
    let favourites: Vec<Value> = been.iter().filter(|r| r["favourite"] == true).map(|r| r["room"].clone()).collect();
    json!({ "here": v["here"], "rooms": been, "never_visited": never, "favourites": favourites,
        "about": "minutes count only while a page is open; favourites are the owner's own marks, apart from time spent" })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visits_time_and_favourites() {
        let mut v = json!({ "rooms": {} });
        tick(&mut v, "garden", true, 10, 100);
        for i in 0..6 { tick(&mut v, "garden", true, 10, 110 + i * 10); }
        tick(&mut v, "loft", true, 10, 200);
        tick(&mut v, "loft", true, 10, 210);
        tick(&mut v, "garden", false, 10, 220);  // page closed: the stay ends, no time
        tick(&mut v, "garden", false, 10, 230);
        tick(&mut v, "garden", true, 10, 240);   // a new visit
        tick(&mut v, "garden", true, 10, 250);
        assert_eq!(v["rooms"]["garden"]["visits"], 2);
        assert_eq!(v["rooms"]["garden"]["seconds"], 70);
        assert_eq!(v["rooms"]["garden"]["longest"], 60);
        assert_eq!(v["rooms"]["loft"]["seconds"], 10);
        v["rooms"]["loft"]["favourite"] = json!(true);
        let all = vec![("garden".into(), "Garden".into()), ("loft".into(), "Loft".into()), ("lake".into(), "Lake".into())];
        let r = report(&v, &all);
        assert_eq!(r["rooms"][0]["room"], "garden");
        assert_eq!(r["never_visited"][0]["room"], "lake");
        assert_eq!(r["favourites"], json!(["loft"]));
    }
}
