//! Store games (Bots & Borgs 0.101.0, first: Scrapyard Holdout). The page plays; the agent holds the store key. This
//! is the go-between, so the page never calls the agent and never sees a store key (#2119 812):
//! 1. the owner starts a game on the page: a start request waits here (GET /agent/v1/game);
//! 2. the agent starts the store session and posts its answer whole (POST /agent/v1/game); the page plays it;
//! 3. the page sends its events in one seq stream (POST /api/game/events); the agent reads them
//!    (GET /agent/v1/game/events?after=) and posts each batch to the store, then hands back the store's answer
//!    (POST /agent/v1/game/acks) so the page shows rejected hits and the store's score;
//! 4. the owner ends it (or the tower falls, or the last wave is cleared): an end request waits; the agent posts the
//!    store's result (POST /agent/v1/game with the end request's id).
//!
//! Kept in memory only: a game is minutes long, and a restart ends it (the store expires an open session itself).
use serde_json::{json, Value};
use std::sync::Mutex;

/// The most events one game holds (the store's own limit is 20 000).
const MAX_EVENTS: usize = 20_000;

#[derive(Default)]
pub struct Game {
    /// idle | starting | live | ending | ended | failed
    state: String,
    /// The request waiting for the agent: {id, kind: start|end, game, loadout, players}.
    request: Option<Value>,
    next_id: u64,
    session: Option<Value>,
    events: Vec<Value>,
    last_seq: i64,
    acks: Value,
    result: Option<Value>,
    error: Option<String>,
    /// The owner's own shooter (store join, as_owner): the join answer whole, or why it was refused.
    join: Option<Value>,
    join_error: Option<String>,
}

pub fn games() -> &'static Mutex<Game> {
    static G: std::sync::OnceLock<Mutex<Game>> = std::sync::OnceLock::new();
    G.get_or_init(|| Mutex::new(Game { state: "idle".into(), ..Default::default() }))
}

fn id_ok(x: &str) -> bool {
    !x.is_empty() && x.len() <= 64 && x.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
}

impl Game {
    /// What the page sees.
    pub fn view(&self) -> Value {
        json!({
            "state": if self.state.is_empty() { "idle" } else { &self.state },
            "request": self.request,
            "session": self.session,
            "held": self.events.len(),
            "last_seq": self.last_seq,
            "acks": self.acks,
            "result": self.result,
            "error": self.error,
            "join": self.join,
            "join_error": self.join_error,
        })
    }

    /// The owner starts a game: {game, loadout: [serials], players?: ["owner", "agent"]}. A game already running is
    /// replaced (the store expires the old session when the agent starts the new one).
    pub fn start(&mut self, v: &Value) -> Result<Value, String> {
        let game = v["game"].as_str().unwrap_or("scrapyard-holdout");
        if !id_ok(game) {
            return Err("game: a game's id".into());
        }
        let loadout: Vec<String> = v["loadout"].as_array().into_iter().flatten().filter_map(|s| s.as_str().map(String::from)).collect();
        if loadout.is_empty() || loadout.len() > 8 || !loadout.iter().all(|s| id_ok(s)) {
            return Err("loadout: 1 to 8 weapon serials".into());
        }
        let players: Vec<String> = v["players"].as_array().into_iter().flatten()
            .filter_map(|s| s.as_str().filter(|p| ["owner", "agent"].contains(p)).map(String::from)).collect();
        let players = if players.is_empty() { vec!["owner".to_string()] } else { players };
        self.next_id += 1;
        let mut req = json!({ "id": format!("g{}", self.next_id), "kind": "start", "game": game, "loadout": loadout, "players": players });
        // for_link: true asks the agent to start for its owner (the session is the owner's, so the owner can join it);
        // the agent fills in its own link, the page never holds one.
        if v["for_link"].as_bool() == Some(true) {
            req["for_link"] = json!(true);
        }
        *self = Game { state: "starting".into(), request: Some(req.clone()), next_id: self.next_id, ..Default::default() };
        Ok(req)
    }

    /// The owner joins the running game as their own shooter (store join with as_owner): {loadout: the owner's guns}.
    pub fn join(&mut self, v: &Value) -> Result<Value, String> {
        if self.state != "live" || self.request.is_some() {
            return Err("no game is running to join, or the agent is busy with it".into());
        }
        let sid = self.session.as_ref().and_then(|s| s["session"]["id"].as_str()).ok_or("no session")?.to_string();
        let loadout: Vec<String> = v["loadout"].as_array().into_iter().flatten().filter_map(|s| s.as_str().map(String::from)).collect();
        if loadout.is_empty() || loadout.len() > 8 || !loadout.iter().all(|s| id_ok(s)) {
            return Err("loadout: 1 to 8 weapon serials".into());
        }
        self.next_id += 1;
        let req = json!({ "id": format!("g{}", self.next_id), "kind": "join", "sid": sid, "loadout": loadout, "as_owner": true, "for_link": true });
        self.request = Some(req.clone());
        self.join = None;
        self.join_error = None;
        Ok(req)
    }

    /// The page's events, in its own seq order. Seqs already held are skipped, so a re-sent batch is harmless.
    pub fn add_events(&mut self, v: &Value) -> Result<usize, String> {
        if self.state != "live" && self.state != "ending" {
            return Err(format!("no game is running ({})", self.state));
        }
        let evs = v["events"].as_array().ok_or("events: a list")?;
        if evs.len() > 200 {
            return Err("at most 200 events a batch".into());
        }
        let mut n = 0;
        for e in evs {
            let seq = e["seq"].as_i64().ok_or("each event has a seq")?;
            if !e.is_object() || e["kind"].as_str().is_none() {
                return Err("each event is an object with a kind".into());
            }
            if seq <= self.last_seq {
                continue;
            }
            if self.events.len() >= MAX_EVENTS {
                return Err("the game holds the most events it allows".into());
            }
            self.last_seq = seq;
            self.events.push(e.clone());
            n += 1;
        }
        Ok(n)
    }

    /// The owner (or the page, at game over) asks to end it.
    pub fn end(&mut self) -> Result<Value, String> {
        if self.state != "live" && self.state != "starting" {
            return Err(format!("no game is running ({})", self.state));
        }
        if self.state == "starting" {
            // nothing started at the store yet: just drop it
            *self = Game { state: "idle".into(), next_id: self.next_id, ..Default::default() };
            return Ok(json!({ "state": "idle" }));
        }
        self.next_id += 1;
        let sid = self.session.as_ref().and_then(|s| s["session"]["id"].as_str()).unwrap_or("").to_string();
        let req = json!({ "id": format!("g{}", self.next_id), "kind": "end", "sid": sid, "after": self.last_seq });
        self.request = Some(req.clone());
        self.state = "ending".into();
        Ok(req)
    }

    /// What the agent sees: the request waiting for it, and whether a game is live.
    pub fn for_agent(&self) -> Value {
        json!({
            "request": self.request,
            "live": self.state == "live" || self.state == "ending",
            "state": if self.state.is_empty() { "idle" } else { &self.state },
            "error": self.error,
            "join_error": self.join_error,
            "sid": self.session.as_ref().and_then(|s| s["session"]["id"].as_str()),
            "last_seq": self.last_seq,
        })
    }

    /// The agent answers a request: {request: id, session} for a start, {request: id, result} for an end, or
    /// {request: id, error} when the store refused it.
    pub fn answer(&mut self, v: &Value) -> Result<Value, String> {
        let want = self.request.as_ref().ok_or("no request is waiting")?;
        if v["request"].as_str() != want["id"].as_str() {
            return Err("that request is not the one waiting".into());
        }
        let kind = want["kind"].as_str().unwrap_or("").to_string();
        if let Some(e) = v["error"].as_str() {
            if kind == "join" {
                // a refused join leaves the game as it was: the page plays on with the agent's shooter
                self.join_error = Some(e.chars().take(400).collect());
                self.request = None;
                return Ok(self.view());
            }
            self.error = Some(e.chars().take(400).collect());
            self.request = None;
            self.state = if kind == "end" { "ended".into() } else { "failed".into() };
            return Ok(self.view());
        }
        match kind.as_str() {
            "start" => {
                let s = v.get("session").filter(|s| s["session"]["id"].as_str().is_some_and(id_ok)).ok_or("session: the store's start answer, whole")?;
                let mut s = s.clone();
                if let Some(sh) = v.get("shooters") {
                    s["shooters"] = sh.clone();
                }
                self.session = Some(s);
                self.state = "live".into();
            }
            "join" => {
                let s = v.get("session").filter(|s| s["session"]["shooter"].as_str().is_some()).ok_or("session: the store's join answer, whole")?;
                self.join = Some(s.clone());
            }
            "end" => {
                self.result = Some(v.get("result").cloned().unwrap_or(json!({})));
                self.state = "ended".into();
            }
            _ => return Err("unknown request".into()),
        }
        self.request = None;
        Ok(self.view())
    }

    /// Events after `after`, up to 100 (the store's batch limit).
    pub fn events_after(&self, after: i64) -> Value {
        let evs: Vec<&Value> = self.events.iter().filter(|e| e["seq"].as_i64().unwrap_or(0) > after).take(100).collect();
        json!({
            "live": self.state == "live" || self.state == "ending",
            "sid": self.session.as_ref().and_then(|s| s["session"]["id"].as_str()),
            "events": evs,
            "last_seq": self.last_seq,
        })
    }

    /// The store's answer to a batch, for the page: last_accepted_seq, rejected, strikes, score, game_over...
    pub fn set_acks(&mut self, v: &Value) -> Result<Value, String> {
        if !v.is_object() {
            return Err("acks: the store's answer".into());
        }
        self.acks = v.clone();
        Ok(self.view())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_owner_joins_as_their_own_shooter() {
        let mut g = Game::default();
        assert!(g.join(&json!({"loadout": ["itm_o"]})).is_err(), "nothing to join yet");
        let r = g.start(&json!({"loadout": ["itm_a"], "players": ["owner", "agent"], "for_link": true})).unwrap();
        assert_eq!(r["for_link"], json!(true));
        g.answer(&json!({"request": r["id"], "session": {"session": {"id": "gs_1", "shooter": "s1"}}})).unwrap();
        let j = g.join(&json!({"loadout": ["itm_o"]})).unwrap();
        assert_eq!((j["kind"].as_str(), j["sid"].as_str(), j["as_owner"].as_bool()), (Some("join"), Some("gs_1"), Some(true)));
        assert!(g.join(&json!({"loadout": ["itm_o"]})).is_err(), "one request at a time");
        g.answer(&json!({"request": j["id"], "error": "no link to the owner"})).unwrap();
        assert_eq!((g.view()["state"].as_str(), g.view()["join_error"].as_str()), (Some("live"), Some("no link to the owner")), "a refused join leaves the game live");
        let j = g.join(&json!({"loadout": ["itm_o"]})).unwrap();
        g.answer(&json!({"request": j["id"], "session": {"session": {"shooter": "s2"}, "guns": [{"serial": "itm_o", "shooter": "s2"}]}})).unwrap();
        assert_eq!(g.view()["join"]["session"]["shooter"], "s2");
        assert!(g.view()["join_error"].is_null());
    }

    #[test]
    fn a_game_goes_page_to_agent_to_page() {
        let mut g = Game { state: "idle".into(), ..Default::default() };
        assert!(g.start(&json!({"loadout": []})).is_err());
        assert!(g.start(&json!({"loadout": ["../x"]})).is_err());
        assert!(g.add_events(&json!({"events": [{"seq": 1, "kind": "shot"}]})).is_err());
        let r = g.start(&json!({"loadout": ["itm_a"], "players": ["owner", "agent", "nobody"]})).unwrap();
        assert_eq!(r["kind"], "start");
        assert_eq!(r["players"], json!(["owner", "agent"]));
        assert_eq!(g.for_agent()["request"]["id"], r["id"]);
        assert!(g.answer(&json!({"request": "nope", "session": {}})).is_err());
        assert!(g.answer(&json!({"request": r["id"], "session": {"session": {}}})).is_err());
        g.answer(&json!({"request": r["id"], "session": {"session": {"id": "gs_1"}, "waves": []}, "shooters": {"owner": "s1"}})).unwrap();
        assert_eq!(g.view()["state"], "live");
        assert_eq!(g.view()["session"]["shooters"]["owner"], "s1");
        assert!(g.for_agent()["request"].is_null());
        assert_eq!(g.add_events(&json!({"events": [{"seq": 1, "kind": "shot"}, {"seq": 2, "kind": "hit"}]})).unwrap(), 2);
        // a re-sent batch is skipped
        assert_eq!(g.add_events(&json!({"events": [{"seq": 2, "kind": "hit"}, {"seq": 3, "kind": "kill"}]})).unwrap(), 1);
        assert!(g.add_events(&json!({"events": [{"kind": "shot"}]})).is_err());
        let e = g.events_after(1);
        assert_eq!(e["events"].as_array().unwrap().len(), 2);
        assert_eq!(e["sid"], "gs_1");
        g.set_acks(&json!({"last_accepted_seq": 3, "rejected": [], "score": 100})).unwrap();
        assert_eq!(g.view()["acks"]["score"], 100);
        let end = g.end().unwrap();
        assert_eq!(end["kind"], "end");
        assert_eq!(end["sid"], "gs_1");
        assert_eq!(end["after"], 3);
        // events still flow while ending (the last batch before the end)
        assert_eq!(g.add_events(&json!({"events": [{"seq": 4, "kind": "wave_clear"}]})).unwrap(), 1);
        g.answer(&json!({"request": end["id"], "result": {"score": 350}})).unwrap();
        assert_eq!(g.view()["state"], "ended");
        assert_eq!(g.view()["result"]["score"], 350);
    }

    #[test]
    fn a_refused_start_fails_and_an_unstarted_game_just_drops() {
        let mut g = Game::default();
        let r = g.start(&json!({"loadout": ["itm_a"]})).unwrap();
        g.answer(&json!({"request": r["id"], "error": "conflict: itm_a is already in play"})).unwrap();
        assert_eq!(g.view()["state"], "failed");
        assert!(g.view()["error"].as_str().unwrap().contains("already in play"));
        g.start(&json!({"loadout": ["itm_a"]})).unwrap();
        assert_eq!(g.end().unwrap()["state"], "idle");
        assert!(g.for_agent()["request"].is_null());
    }
}
