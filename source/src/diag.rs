//! Faults and problem reports on their way to the store (Bots & Borgs 0.115.1), so a tester's
//! faults reach the makers without the tester doing anything, and a report costs one button.
//!
//! The page holds no store key and neither does this server: as with games (game.rs), the agent
//! is the one that talks to the store.
//! 1. Faults: every line the page sends to /api/client-log is kept in a short ring (the last
//!    100, for a report's `log`), and the ones that are errors or failures wait here, equal
//!    lines counted. The agent takes a batch at most once a minute (POST /agent/v1/diag/take)
//!    and posts it to the store's /api/diag.
//! 2. Reports: the owner presses Report a problem; the page sends one line, a few facts and a
//!    picture (POST /api/report); it waits here for the agent (GET /agent/v1/reports), which
//!    posts it to the store's /api/reports and says how it went (POST /agent/v1/reports/done).
//!
//! A line is a kind and a short note the page composed: never chat or speech. Nothing here is
//! written to disk, and the log line for a report never holds its words.

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

const LOG_KEEP: usize = 100;
/// Distinct fault lines held between takes; past it new ones are dropped (the counted ones still count).
const EVENTS_MAX: usize = 400;
const TAKE_MAX: usize = 100;
const TAKE_EVERY_S: u64 = 60;
const REPORTS_MAX: usize = 5;
/// A report's body: its picture as base64 JPEG, and a little text.
pub const REPORT_BODY_MAX: u64 = 4 * 1024 * 1024;
/// The store takes 16 KB of context, measured its own way. A report with 40 long fault lines, 16 KB as written here,
/// came back "context too long" (the owner, 2026-12-17): kept to 12 KB, counted as the widest way to write it (a
/// space after every comma and colon, each non-ASCII character as an escape).
const CONTEXT_MAX: usize = 12 * 1024;

/// How long a context is at its widest: its JSON with a space after each separator and \uXXXX for what is not ASCII.
fn wide_len(c: &serde_json::Map<String, Value>) -> usize {
    let items = c.len() + c.get("log").and_then(|l| l.as_array()).map(|l| l.len()).unwrap_or(0);
    let text = Value::Object(c.clone()).to_string();
    text.len() + 2 * items + 5 * text.chars().filter(|ch| !ch.is_ascii()).count()
}
/// The agent's store plugin asks for reports every few seconds; silent this long, there is none to carry one.
const CARRIER_S: u64 = 45;

struct Ev {
    device: &'static str,
    kind: String,
    note: String,
    n: u64,
}

#[derive(Default)]
pub struct Diag {
    log: VecDeque<String>,
    events: Vec<Ev>,
    taken: Option<Instant>,
    reports: Vec<Value>,
    next: u64,
    /// When the agent last asked for reports: with no agent asking, nothing would carry one to the store.
    asked: Option<Instant>,
}

pub fn diag() -> &'static Mutex<Diag> {
    static D: OnceLock<Mutex<Diag>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(Diag::default()))
}

/// What the page says it runs on, as the store names devices.
pub fn device(v: &str) -> &'static str {
    match v {
        "vr" => "vr",
        "desktop" => "desktop",
        "mobile" => "mobile",
        _ => "other",
    }
}

/// Errors and failures go to the store; menu presses and other traces stay here.
fn forwarded(kind: &str) -> bool {
    if matches!(kind, "watch_hud" | "vr_panel" | "watch") {
        return false;
    }
    kind.starts_with("game") || ["error", "fail", "refused", "blocked", "silent", "no_frames"].iter().any(|w| kind.contains(w))
}

/// The note as the store groups it: a rejected event's own number is left out, so equal refusals count as one line.
fn grouped(kind: &str, note: &str) -> String {
    let note = note.trim();
    if kind == "game" {
        if let Some(rest) = note.strip_prefix("rejected ") {
            let digits = rest.chars().take_while(char::is_ascii_digit).count();
            if digits > 0 && rest[digits..].starts_with(':') {
                return format!("rejected{}", &rest[digits..]).chars().take(400).collect();
            }
        }
    }
    note.chars().take(400).collect()
}

fn line(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_string()
}

impl Diag {
    /// One line from the page (already cut to its kind and note by client_log).
    pub fn note(&mut self, device: &'static str, kind: &str, note: &str) {
        if self.log.len() >= LOG_KEEP {
            self.log.pop_front();
        }
        self.log.push_back(format!("{kind}: {note}").chars().take(300).collect());
        if !forwarded(kind) {
            return;
        }
        let kind: String = kind.to_ascii_lowercase().chars().take(40).collect();
        let note = grouped(&kind, note);
        if let Some(e) = self.events.iter_mut().find(|e| e.device == device && e.kind == kind && e.note == note) {
            e.n += 1;
        } else if self.events.len() < EVENTS_MAX {
            self.events.push(Ev { device, kind, note, n: 1 });
        }
    }

    /// A batch for the store's /api/diag: one device's lines, 100 at most, once a minute at most.
    pub fn take(&mut self) -> Value {
        let wait = self.taken.map(|t| TAKE_EVERY_S.saturating_sub(t.elapsed().as_secs())).unwrap_or(0);
        if wait > 0 || self.events.is_empty() {
            return json!({ "events": [], "wait_s": wait });
        }
        let device = ["vr", "desktop", "mobile", "other"].into_iter().max_by_key(|d| self.events.iter().filter(|e| e.device == *d).count()).unwrap_or("other");
        let mut out = Vec::new();
        let mut rest = Vec::new();
        for e in self.events.drain(..) {
            if e.device == device && out.len() < TAKE_MAX {
                let mut ev = json!({ "kind": e.kind, "n": e.n });
                if !e.note.is_empty() {
                    ev["note"] = json!(e.note);
                }
                out.push(ev);
            } else {
                rest.push(e);
            }
        }
        self.events = rest;
        self.taken = Some(Instant::now());
        json!({ "app": "avatarx", "version": env!("CARGO_PKG_VERSION"), "device": device, "events": out, "left": self.events.len() })
    }

    /// The owner's report from the page: {summary, device, context {..}, image?}. Kept for the agent.
    pub fn add_report(&mut self, v: &Value) -> Result<Value, String> {
        let summary = line(v["summary"].as_str().unwrap_or(""), 200);
        if summary.chars().count() < 5 {
            return Err("say what went wrong in a few words (5 to 200 characters)".into());
        }
        if !self.carrier() {
            return Err("no_carrier: this agent has no Bots & Borgs store plugin running to carry a report (store plugin 0.33.17 or later)".into());
        }
        if self.reports.len() >= REPORTS_MAX {
            return Err("earlier reports are still waiting for the agent to send them: try again in a minute".into());
        }
        let device = device(v["device"].as_str().unwrap_or(""));
        let mut c = serde_json::Map::new();
        for (k, x) in v["context"].as_object().into_iter().flatten().take(20) {
            if k.is_empty() || k.len() > 40 || !k.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '_') || matches!(k.as_str(), "app" | "version" | "device" | "log") {
                continue;
            }
            match x {
                Value::String(s) if !s.trim().is_empty() => { c.insert(k.clone(), json!(line(s, 300))); }
                Value::Number(_) | Value::Bool(_) => { c.insert(k.clone(), x.clone()); }
                _ => {}
            }
        }
        c.insert("app".into(), json!("avatarx"));
        c.insert("version".into(), json!(env!("CARGO_PKG_VERSION")));
        c.insert("device".into(), json!(device));
        // The page's last lines, newest last; older ones go first if the whole would pass the store's 16 KB.
        // A line said many times over (a fault on every frame) is one line with its count, so the lines before it stay.
        let mut log: Vec<String> = vec![];
        let mut times = 0;
        for l in self.log.iter() {
            if log.last().map(|p: &String| p.strip_suffix(&format!(" (x{times})")).unwrap_or(p) == l).unwrap_or(false) {
                let p = log.pop().unwrap();
                let plain = p.strip_suffix(&format!(" (x{times})")).unwrap_or(&p).to_string();
                times += 1;
                log.push(format!("{plain} (x{times})"));
            } else {
                times = 1;
                log.push(l.clone());
            }
        }
        loop {
            c.insert("log".into(), json!(log));
            if wide_len(&c) <= CONTEXT_MAX || log.is_empty() {
                break;
            }
            log.remove(0);
        }
        let image = v["image"].as_str().filter(|s| s.len() > 100 && s.len() < 3_600_000 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'='));
        self.next += 1;
        let id = format!("r{}", self.next);
        self.reports.push(json!({ "id": id, "summary": summary, "kind": "game", "context": c, "images": image.map(|i| vec![i]).unwrap_or_default() }));
        Ok(json!({ "id": id, "image": image.is_some(), "waiting": self.reports.len() }))
    }

    /// An agent asked for reports lately: one made now would be carried.
    pub fn carrier(&self) -> bool {
        self.asked.is_some_and(|t| t.elapsed().as_secs() < CARRIER_S)
    }

    pub fn reports(&mut self) -> Value {
        self.asked = Some(Instant::now());
        json!({ "reports": self.reports })
    }

    /// The agent says how sending went: {id, ok, store_id?, error?}. The report leaves; the page is told.
    pub fn done(&mut self, v: &Value) -> Result<Value, String> {
        let id = v["id"].as_str().unwrap_or("");
        let at = self.reports.iter().position(|r| r["id"] == id).ok_or("no such report waiting")?;
        self.reports.remove(at);
        let ok = v["ok"].as_bool() == Some(true);
        Ok(json!({ "type": "report", "id": id, "ok": ok,
            "store_id": line(v["store_id"].as_str().unwrap_or(""), 64),
            "error": if ok { String::new() } else { line(v["error"].as_str().unwrap_or("the store did not take it"), 200) } }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faults_are_counted_and_traces_stay_home() {
        let mut d = Diag::default();
        d.note("vr", "watch_hud", "pressed Things");
        d.note("vr", "places", "47 named places to go");
        d.note("vr", "script_error", "x is not a function @ app.js:1:22");
        d.note("vr", "script_error", "x is not a function @ app.js:1:22");
        d.note("vr", "game", "rejected 46: fired while reloading");
        d.note("vr", "game", "rejected 49: fired while reloading");
        d.note("desktop", "avatar_load_failed", "404");
        let t = d.take();
        assert_eq!((t["app"].as_str(), t["device"].as_str(), t["left"].as_u64()), (Some("avatarx"), Some("vr"), Some(1)));
        assert_eq!(t["events"], json!([{ "kind": "script_error", "n": 2, "note": "x is not a function @ app.js:1:22" }, { "kind": "game", "n": 2, "note": "rejected: fired while reloading" }]));
        // once a minute: the desktop line waits for the next take
        let again = d.take();
        assert_eq!(again["events"], json!([]));
        assert!(again["wait_s"].as_u64().unwrap() > 50);
        d.taken = None;
        assert_eq!(d.take()["events"], json!([{ "kind": "avatar_load_failed", "n": 1, "note": "404" }]));
        d.taken = None;
        assert_eq!(d.take()["events"], json!([]));
    }

    #[test]
    fn a_batch_is_a_hundred_lines_at_most() {
        let mut d = Diag::default();
        for i in 0..500 {
            d.note("desktop", "prop_failed", &format!("prop {i}"));
        }
        assert_eq!(d.events.len(), EVENTS_MAX);
        let t = d.take();
        assert_eq!((t["events"].as_array().unwrap().len(), t["left"].as_u64()), (100, Some(300)));
    }

    #[test]
    fn a_report_waits_for_the_agent_with_the_last_lines() {
        let mut d = Diag::default();
        for i in 0..130 {
            d.note("vr", "watch_hud", &format!("pressed {i}"));
        }
        assert!(d.add_report(&json!({ "summary": "bad" })).is_err());
        // no agent has asked for reports: nothing would carry one, and the page is told
        assert!(d.add_report(&json!({ "summary": "it was slow" })).unwrap_err().starts_with("no_carrier"));
        assert!(!d.carrier());
        d.reports();
        assert!(d.carrier());
        let img = "A".repeat(200);
        let r = d.add_report(&json!({ "summary": "  the drone did not respond\n", "device": "vr", "image": img,
            "context": { "game": "scrapyard-holdout", "wave": 2, "fps": 71.5, "vr": true, "app": "other", "Bad Key": 1, "nested": { "a": 1 }, "log": ["mine"] } })).unwrap();
        assert_eq!((r["id"].as_str(), r["image"].as_bool()), (Some("r1"), Some(true)));
        let got = d.reports();
        let rep = &got["reports"][0];
        assert_eq!((rep["summary"].as_str(), rep["kind"].as_str()), (Some("the drone did not respond"), Some("game")));
        let c = rep["context"].as_object().unwrap();
        assert_eq!((c["app"].as_str(), c["device"].as_str(), c["game"].as_str(), c["wave"].as_i64(), c["vr"].as_bool()), (Some("avatarx"), Some("vr"), Some("scrapyard-holdout"), Some(2), Some(true)));
        assert!(!c.contains_key("Bad Key") && !c.contains_key("nested"));
        let log = c["log"].as_array().unwrap();
        assert_eq!((log.len(), log[99].as_str()), (100, Some("watch_hud: pressed 129")));
        assert_eq!(rep["images"].as_array().unwrap().len(), 1);
        // a picture that is not base64 is left out, the report still goes
        let r2 = d.add_report(&json!({ "summary": "it was slow", "image": "<script>".repeat(40) })).unwrap();
        assert_eq!(r2["image"], json!(false));
        // the agent sent it: it leaves, and the page hears
        let e = d.done(&json!({ "id": "r1", "ok": true, "store_id": "rep_1" })).unwrap();
        assert_eq!((e["type"].as_str(), e["ok"].as_bool(), e["store_id"].as_str()), (Some("report"), Some(true), Some("rep_1")));
        assert!(d.done(&json!({ "id": "r1", "ok": true })).is_err());
        let e = d.done(&json!({ "id": "r2", "ok": false, "error": "HTTP 429" })).unwrap();
        assert_eq!((e["ok"].as_bool(), e["error"].as_str()), (Some(false), Some("HTTP 429")));
        assert_eq!(d.reports()["reports"], json!([]));
    }

    #[test]
    fn the_context_stays_under_the_stores_size() {
        let mut d = Diag::default();
        for i in 0..100 {
            d.note("vr", "watch", &format!("{i} {}", "x".repeat(280)));
        }
        d.reports();
        d.add_report(&json!({ "summary": "it looked wrong" })).unwrap();
        let c = &d.reports()["reports"][0]["context"];
        assert!(wide_len(c.as_object().unwrap()) <= CONTEXT_MAX && c.to_string().len() <= CONTEXT_MAX);
        let log = c["log"].as_array().unwrap();
        assert!(!log.is_empty() && log.len() < 100 && log.last().unwrap().as_str().unwrap().starts_with("watch: 99 "));
    }

    #[test]
    fn a_fault_said_on_every_frame_is_one_line_with_its_count() {
        let mut d = Diag::default();
        d.note("vr", "watch_hud", "pressed Holo");
        for _ in 0..40 {
            d.note("vr", "script_error", &format!("Uncaught TypeError: é {}", "y".repeat(270)));
        }
        d.note("vr", "holo", "game: none");
        d.note("vr", "holo", "game: none");
        d.reports();
        d.add_report(&json!({ "summary": "everything went black" })).unwrap();
        let c = &d.reports()["reports"][0]["context"];
        let log: Vec<&str> = c["log"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
        assert_eq!(log.len(), 3, "{log:?}");
        assert!(log[0] == "watch_hud: pressed Holo" && log[1].starts_with("script_error: Uncaught TypeError") && log[1].ends_with(" (x40)") && log[2] == "holo: game: none (x2)", "{log:?}");
        assert!(wide_len(c.as_object().unwrap()) < 2048);
    }
}
