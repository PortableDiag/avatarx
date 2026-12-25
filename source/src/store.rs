//! What the page shows: the avatars on disk and the settings. Both the page and the agent's
//! API change it through `Patch`, so the agent has no way to set anything the page cannot.

use crate::config::{random_hex, write_private};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::PathBuf;

pub const MAX_AVATAR: u64 = 200 * 1024 * 1024;
pub const MAX_CLIP: u64 = 64 * 1024 * 1024;
const CHAT_KEEP: usize = 300;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Avatar {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// The voice this body speaks with. Each avatar has its own, so changing body cannot leave a
    /// woman speaking in a man's voice, or the reverse. Nothing picks one silently.
    #[serde(default)]
    pub voice: String,
    /// The file's sha256: a prop's per-body fit (attach.json `fits`) is keyed by it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sha256: String,
    /// Which store body this is ("racer-blue"), set by the store plugin: a prop the store marks
    /// unsupported on that body stays off it. Empty for a model from anywhere else.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub store: String,
    /// The sha256 of this body's adult detail file (`<id>.detail.vrm`, sent by the store plugin), or empty. It is
    /// the owner's private view only: served to the owner's own signed-in page while `adult_view` is on, never to a
    /// video, the stage, a meeting guest or anything public; and every photo and video is taken of the plain body.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
    /// The store link this body came through (an owner's own model lent read-only to this agent).
    /// Only such a body may the agent remove (when the owner unlinks) or show to one contact.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub link: String,
    /// Uploaded by the agent (its key), not the owner. With `store` set (only the store plugin sets it) it counts
    /// as the agent's too. The agent may remove such a body once a newer one of the same name is there (#2119 752).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub by_agent: bool,
    /// A lent body's saved look from the owner's locker ({colors, morphs, pieces}), worn by the page.
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub look: serde_json::Value,
    /// Clips this body must not play, whichever pack they came in ({clips: [...], reason}): the store's
    /// `not_for_this_avatar` (an animal that is not made to dance).
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub blocked: serde_json::Value,
}

impl Avatar {
    /// The agent may remove this body: one lent through a store link, or an older copy of a body the agent uploaded
    /// itself (a newer one of the same name is on the page), never the body showing or one an audience sees, and
    /// never the owner's own upload.
    pub fn agent_may_remove(&self, st: &State) -> bool {
        if !self.link.is_empty() {
            return true;
        }
        let mine = self.by_agent || !self.store.is_empty();
        let in_use = st.active.as_deref() == Some(self.id.as_str()) || st.roles.values().any(|r| r == &self.id);
        let newer = st.avatars.iter().any(|o| o.id != self.id && o.name == self.name);
        mine && !in_use && newer
    }

    /// Why this body does not play a clip, if it is blocked for it. A clip put on under a bnb- name is the same clip.
    pub fn refuses(&self, clip: &str) -> Option<String> {
        let plain = clip.strip_prefix("bnb-").unwrap_or(clip);
        let hit = self.blocked["clips"].as_array()?.iter().filter_map(|c| c.as_str()).any(|c| c == clip || c == plain);
        hit.then(|| match self.blocked["reason"].as_str().unwrap_or("").trim() { "" => "not for this avatar".to_string(), r => r.to_string() })
    }
}

/// A store link id: letters, digits, - and _.
pub fn link_id(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then(|| s.to_string())
}

/// A store body's name as packs list it: "vrm-racer-blue" and "Racer-Blue" are "racer-blue".
pub fn store_body(s: &str) -> Option<String> {
    let s = s.trim().to_ascii_lowercase();
    let s = s.strip_prefix("vrm-").unwrap_or(&s);
    let ok = !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then(|| s.to_string())
}

pub fn file_sha256(path: &std::path::Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h).ok()?;
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// The talking voice's models the owner may pick in Settings (the full one, and the cheaper mini).
pub const VOICE_MODELS: &[&str] = &["gpt-realtime-2.1", "gpt-realtime-2.1-mini"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub active: Option<String>,
    pub background: String,
    /// The generated dungeon's seed (the owner, 2026-12-18): a new one each time the dungeon is put up, so each
    /// playthrough is a new dungeon; the page builds it from the seed.
    pub dungeon_seed: u32,
    pub zoom: f64,
    pub look_at_you: bool,
    /// "Stay by my side" (#4784 755): in VR the agent keeps to the owner's side as he moves, until turned off.
    pub stay_by_side: bool,
    /// Vehicles take damage from their own crashes / from weapons and enemies (the owner, 2026-12-21: "a setting (in
    /// ui and watch) to toggle crash and attack damage on vehicles"). On unless he turns them off.
    pub vehicle_crash_damage: bool,
    pub vehicle_attack_damage: bool,
    /// A gun's parts the owner switched (#3910 9372: the MAC-10's stock out, its suppressor off): prop -> part -> on.
    /// One not here is as its definition's `default` says.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub parts: BTreeMap<String, BTreeMap<String, bool>>,
    pub mood: String,
    pub speak_replies: bool,
    /// The talking voice's model: one of VOICE_MODELS, or empty for the server's realtime_model.
    #[serde(default)]
    pub voice_model: String,
    /// The owner's private adult detail view, switched by the agent on the owner's own turn (or by the owner):
    /// while on, the owner's page shows a body's detail file where it has one. Nothing else ever does.
    #[serde(default)]
    pub adult_view: bool,
    /// The clip that loops while standing; empty is the built-in casual stance.
    pub idle: String,
    pub chat_session: String,
    pub avatars: Vec<Avatar>,
    /// Which avatar each audience sees: `public` (strangers, profile pictures) and `assistant`
    /// (the agent acting for the owner toward others). `personal` is `active`, the page's own.
    /// An unset role falls back to `active`.
    pub roles: BTreeMap<String, String>,
    /// Live puppeting (Bots & Borgs 0.57): per avatar id, the receive-only viewer token the store plugin minted for
    /// it ({ws, token, rig, vrm_sha256, expires, id}). The page shows that avatar moving as the agent streams.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub puppet: BTreeMap<String, serde_json::Value>,
    /// The agent's own profile picture (the one it uses on its chats), a file of src/pictures.rs (sha256.ext): shown
    /// beside its words on the page. Empty: a picture of the body's face is used.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub agent_face: String,
    /// The patch the agent chose for what it wears (#4784 806), a file of src/pictures.rs: drawn on the hook-and-loop
    /// panels of a worn thing (a helmet's). Empty: none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub agent_patch: String,
    /// Pictures put in a room's frames (src/pictures.rs): room id → frame node → picture file (sha256.ext).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub pictures: BTreeMap<String, BTreeMap<String, String>>,
    /// Props worn until taken off (a crown, a mug carried): they stay on through every clip, room and talk
    /// (#4784 96). Prop names, in the order put on.
    #[serde(default)]
    pub worn: Vec<String>,
    /// What the agent holds in its hands now, as the page shows it (#4784 172): things taken from the room and
    /// things the owner handed over in VR. [{hand: "right"|"left", thing, from: "room"|"owner"}]; the page says.
    #[serde(default)]
    pub held: Vec<serde_json::Value>,
    /// What is in the agent's backpack (#4784 695): [{item, point}], kept here so a reload or restart does not empty it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub backpack: Vec<serde_json::Value>,
}

/// The audiences an avatar can be assigned to, as the store names them (Bots & Borgs #2951 250).
pub const ROLES: &[&str] = &["public", "assistant", "personal"];

/// A role's own name; `private` is accepted for `personal`. None for anything else.
pub fn role_name(r: &str) -> Option<&'static str> {
    match r.trim().to_ascii_lowercase().as_str() {
        "public" => Some("public"),
        "assistant" => Some("assistant"),
        "personal" | "private" => Some("personal"),
        _ => None,
    }
}

impl Default for State {
    fn default() -> Self {
        State {
            active: None,
            background: "nebula".into(),
            dungeon_seed: 1,
            zoom: 1.0,
            look_at_you: true,
            stay_by_side: false,
            vehicle_crash_damage: true,
            vehicle_attack_damage: true,
            parts: BTreeMap::new(),
            mood: "neutral".into(),
            speak_replies: true,
            voice_model: String::new(),
            adult_view: false,
            idle: String::new(),
            chat_session: String::new(),
            avatars: vec![],
            roles: BTreeMap::new(),
            puppet: BTreeMap::new(),
            pictures: BTreeMap::new(),
            agent_face: String::new(),
            agent_patch: String::new(),
            worn: vec![],
            held: vec![],
            backpack: vec![],
        }
    }
}

pub const BACKGROUNDS: &[&str] = &["nebula", "dusk", "studio", "black"];
/// OpenAI's speech voices, with how each one sounds, so that a voice can be matched to the body.
pub const VOICES: &[(&str, &str)] = &[
    ("marin", "woman"), ("coral", "woman"), ("sage", "woman"), ("shimmer", "woman"),
    ("cedar", "man"), ("ash", "man"), ("ballad", "man"), ("echo", "man"), ("verse", "man"),
    ("alloy", "neutral"),
];
pub const MOODS: &[&str] = &["neutral", "happy", "angry", "sad", "relaxed", "surprised"];
/// Built into the page, for any humanoid model. Clips in the animations folder add to these.
/// Moves made in code: the head only. Anything with arms or the body is a real clip, played as it
/// was made: posing a rigged model's arms by hand looked like a puppet (a wave with two elbows).
pub const GESTURES: &[&str] = &["nod", "shake_head", "look_around"];

/// What a move name plays: a clip of that name, else a clip named for it ("wave" is bnb-wave,
/// "blow_kiss" any "...-blow-kiss"), else a head move. None when nothing real does it.
pub fn resolve_move(name: &str, clips: &[String]) -> Option<String> {
    // "<move>-front" asks for the front-facing one by name.
    if let Some(front) = name.strip_suffix("-front").filter(|f| clips.iter().any(|c| c == f)) {
        return Some(front.to_string());
    }
    let found = resolve_plain(name, clips)?;
    // A move the store also made facing away (Booty Shake) is only seen from behind: the owner wants
    // that one (2026-11-14).
    let away = format!("{found}-facing-away");
    Some(if clips.contains(&away) { away } else { found })
}

fn resolve_plain(name: &str, clips: &[String]) -> Option<String> {
    if clips.iter().any(|c| c == name) {
        return Some(name.to_string());
    }
    let dashed = name.replace('_', "-").to_lowercase();
    // The store names some moves shorter than the built-in head moves do.
    let short = match dashed.as_str() { "shake-head" => "shake", "thumbs-up" => "thumbsup", other => other }.to_string();
    let hits_for = |d: &str| -> Vec<&String> {
        let tail = format!("-{d}");
        clips.iter().filter(|c| c.to_lowercase().ends_with(&tail) || c.to_lowercase() == d).collect()
    };
    let mut hits = hits_for(&dashed);
    if hits.is_empty() && short != dashed {
        hits = hits_for(&short);
    }
    hits.sort_by_key(|c| (!c.starts_with("bnb-"), c.len()));
    if let Some(c) = hits.first() {
        return Some((*c).clone());
    }
    GESTURES.contains(&name).then(|| name.to_string())
}

/// A partial change. Unknown fields are refused rather than ignored.
/// One part of one gun switched on or off (Patch.part).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartPick {
    pub prop: String,
    pub part: String,
    pub on: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    pub active: Option<String>,
    pub background: Option<String>,
    pub zoom: Option<f64>,
    pub look_at_you: Option<bool>,
    pub stay_by_side: Option<bool>,
    pub vehicle_crash_damage: Option<bool>,
    pub vehicle_attack_damage: Option<bool>,
    /// One part of one gun, on or off: {"prop": "mac-10", "part": "stock", "on": true}.
    pub part: Option<PartPick>,
    pub mood: Option<String>,
    pub speak_replies: Option<bool>,
    pub voice_model: Option<String>,
    pub adult_view: Option<bool>,
    /// For the avatar showing now.
    pub voice: Option<String>,
    pub idle: Option<String>,
    /// Role -> avatar id; an empty id unsets the role (personal cannot be unset: it is the page's).
    pub roles: Option<BTreeMap<String, String>>,
    /// Avatar id -> the store body it is ("racer-blue"); an empty one clears it.
    pub stores: Option<BTreeMap<String, String>>,
    /// Avatar id -> its saved look (null clears it). Only a lent body (one with a link) wears one.
    pub looks: Option<BTreeMap<String, serde_json::Value>>,
    /// Avatar id -> the clips it must not play, {clips, reason} (null clears it).
    pub blocked: Option<BTreeMap<String, serde_json::Value>>,
    /// Avatar id -> its puppet viewer token (null clears it).
    pub puppet: Option<BTreeMap<String, serde_json::Value>>,
    /// The props worn now (names of props there are); [] takes them all off.
    pub worn: Option<Vec<String>>,
    /// What is in the backpack now ([{item, point}]).
    pub backpack: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Line {
    pub role: String,
    pub text: String,
    pub at: u64,
}

pub struct Store {
    dir: PathBuf,
    pub state: State,
    pub chat: Vec<Line>,
}

impl Store {
    pub fn open(dir: PathBuf) -> Result<Store, String> {
        let state = std::fs::read_to_string(dir.join("state.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let chat = std::fs::read_to_string(dir.join("chat.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let mut s = Store { dir, state, chat };
        // Avatars from before 0.4.3 have no sha256 yet: read each file once.
        let mut filled = false;
        for i in 0..s.state.avatars.len() {
            if s.state.avatars[i].sha256.is_empty() {
                let path = s.dir.join("avatars").join(format!("{}.vrm", s.state.avatars[i].id));
                if let Some(h) = file_sha256(&path) {
                    s.state.avatars[i].sha256 = h;
                    filled = true;
                }
            }
        }
        if filled {
            s.save()?;
        }
        if s.state.chat_session.is_empty() {
            s.state.chat_session = format!("avatarx-{}", random_hex(8)?);
            s.save()?;
        }
        Ok(s)
    }

    pub fn save(&self) -> Result<(), String> {
        let t = serde_json::to_vec_pretty(&self.state).map_err(|e| e.to_string())?;
        write_private(&self.dir.join("state.json"), &t)
    }

    pub fn apply(&mut self, p: Patch) -> Result<(), String> {
        if let Some(a) = p.active {
            if !self.state.avatars.iter().any(|x| x.id == a) {
                return Err(format!("no avatar {a:?}"));
            }
            self.state.active = Some(a);
        }
        if let Some(roles) = p.roles {
            // Checked whole before any of it applies, so a refused patch changes nothing.
            let mut next = self.state.roles.clone();
            let mut active = self.state.active.clone();
            for (k, id) in roles {
                let Some(role) = role_name(&k) else {
                    return Err(format!("no role {k:?}: one of {ROLES:?} (private means personal)"));
                };
                if !id.is_empty() && !self.state.avatars.iter().any(|x| x.id == id) {
                    return Err(format!("no avatar {id:?} for the {role} role"));
                }
                match (role, id.is_empty()) {
                    ("personal", true) => return Err("personal is the page's own avatar: it can be changed, not unset".into()),
                    ("personal", false) => active = Some(id),
                    (_, true) => {
                        next.remove(role);
                    }
                    (_, false) => {
                        next.insert(role.to_string(), id);
                    }
                }
            }
            self.state.roles = next;
            self.state.active = active;
        }
        if let Some(b) = p.background {
            let Some(b) = background_name(&self.dir, &b) else {
                // Say first which side it failed on (#4784 557: an owned set never put on the page read the same as a
                // wrong name): this page does not hold it; owned in the store or not is the store's to say.
                return Err(format!("{b:?} is not on this page: no set, built-in or uploaded background by that name here. If it is a set the agent owns, the store has not put it on the page yet (store_use on its set.json puts it up). On this page: built-in {BACKGROUNDS:?}, uploaded {:?}, generated {GENERATED:?} (a new one each time), sets {:?}", custom_backgrounds(&self.dir), set_ids(&self.dir)));
            };
            // Into the dungeon from elsewhere, or asked again: a new dungeon.
            if GENERATED.contains(&b.as_str()) {
                self.state.dungeon_seed = new_seed(self.state.dungeon_seed);
            }
            self.state.background = b;
        }
        if let Some(z) = p.zoom {
            if !(0.4..=2.5).contains(&z) {
                return Err("zoom must be 0.4 to 2.5".into());
            }
            self.state.zoom = z;
        }
        if let Some(l) = p.look_at_you {
            self.state.look_at_you = l;
        }
        if let Some(f) = p.stay_by_side {
            self.state.stay_by_side = f;
        }
        if let Some(f) = p.vehicle_crash_damage {
            self.state.vehicle_crash_damage = f;
        }
        if let Some(f) = p.vehicle_attack_damage {
            self.state.vehicle_attack_damage = f;
        }
        if let Some(k) = p.part {
            let name = |s: &str, most: usize| !s.is_empty() && s.len() <= most && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            if !name(&k.prop, 120) || !name(&k.part, 40) {
                return Err("part: prop and part are names (letters, digits, - and _)".into());
            }
            if !self.state.parts.contains_key(&k.prop) && self.state.parts.len() >= 200 {
                return Err("part: too many guns have switched parts".into());
            }
            let of = self.state.parts.entry(k.prop).or_default();
            if !of.contains_key(&k.part) && of.len() >= 16 {
                return Err("part: too many parts on one gun".into());
            }
            of.insert(k.part, k.on);
        }
        if let Some(m) = p.mood {
            if !MOODS.contains(&m.as_str()) {
                return Err(format!("mood must be one of {MOODS:?}"));
            }
            self.state.mood = m;
        }
        if let Some(v) = p.speak_replies {
            self.state.speak_replies = v;
        }
        if let Some(v) = p.adult_view {
            self.state.adult_view = v;
        }
        if let Some(m) = p.voice_model {
            if !m.is_empty() && !VOICE_MODELS.contains(&m.as_str()) {
                return Err(format!("voice_model is one of {}, or empty for the server's own", VOICE_MODELS.join(", ")));
            }
            self.state.voice_model = m;
        }
        if let Some(i) = p.idle {
            if !i.is_empty() && !animations(&self.dir).contains(&i) {
                return Err(format!("no clip {i:?}"));
            }
            self.state.idle = i;
        }
        if let Some(b) = p.backpack {
            self.state.backpack = b.into_iter().take(32).collect();
        }
        if let Some(w) = p.worn {
            let have: Vec<String> = props(&self.dir).iter().filter_map(|x| x["name"].as_str().map(String::from)).collect();
            let mut next: Vec<String> = vec![];
            for n in w {
                if !have.contains(&n) {
                    return Err(format!("worn: no prop {n:?}"));
                }
                if !next.contains(&n) {
                    next.push(n);
                }
            }
            if next.len() > 8 {
                return Err("worn: at most 8 props at once".into());
            }
            self.state.worn = next;
        }
        if let Some(m) = p.puppet {
            for (id, v) in &m {
                if !self.state.avatars.iter().any(|a| &a.id == id) {
                    return Err(format!("puppet: no avatar {id:?}"));
                }
                if !v.is_null() {
                    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("");
                    let ws_ok = s("ws").starts_with("wss://") || s("ws").starts_with("ws://");
                    let rig_ok = s("rig").starts_with("https://") || s("rig").starts_with("http://");
                    if !ws_ok || !rig_ok || s("token").is_empty() || v.to_string().len() > 4096 {
                        return Err("puppet: {ws: wss://..., rig: https://..., token, vrm_sha256, expires, id}".into());
                    }
                }
            }
            for (id, v) in m {
                if v.is_null() {
                    self.state.puppet.remove(&id);
                } else {
                    self.state.puppet.insert(id, v);
                }
            }
        }
        if let Some(m) = p.blocked {
            for (id, v) in &m {
                if !self.state.avatars.iter().any(|a| &a.id == id) {
                    return Err(format!("blocked: no avatar {id:?}"));
                }
                let ok = v.is_null() || (v["clips"].as_array().is_some_and(|c| c.len() <= 2000 && c.iter().all(|x| x.as_str().is_some_and(|s| clean_name(s).as_deref() == Some(s))))
                    && (v["reason"].is_null() || v["reason"].as_str().is_some_and(|r| r.len() <= 500)));
                if !ok {
                    return Err("blocked: {clips: [clip names as they are played], reason: up to 500 characters}, or null".into());
                }
            }
            for (id, v) in m {
                if let Some(a) = self.state.avatars.iter_mut().find(|a| a.id == id) {
                    a.blocked = if v.is_null() { v } else { serde_json::json!({ "clips": v["clips"], "reason": v["reason"].as_str().unwrap_or("") }) };
                }
            }
        }
        if let Some(m) = p.looks {
            for (id, look) in &m {
                let a = self.state.avatars.iter().find(|a| &a.id == id).ok_or(format!("looks: no avatar {id:?}"))?;
                if a.link.is_empty() {
                    return Err(format!("looks: {id:?} is not a lent body (a look comes with the owner's own model)"));
                }
                if !(look.is_null() || look.is_object()) || look.to_string().len() > 16 * 1024 {
                    return Err("looks: a look is an object of colors, morphs and pieces, up to 16 KB".into());
                }
            }
            for (id, look) in m {
                if let Some(a) = self.state.avatars.iter_mut().find(|a| a.id == id) {
                    a.look = look;
                }
            }
        }
        if let Some(m) = p.stores {
            for (id, body) in &m {
                let b = if body.is_empty() { String::new() } else { store_body(body).ok_or(format!("stores: {body:?} is not a store body name"))? };
                let a = self.state.avatars.iter_mut().find(|a| &a.id == id).ok_or(format!("stores: no avatar {id:?}"))?;
                a.store = b;
            }
        }
        if let Some(v) = p.voice {
            if !VOICES.iter().any(|(n, _)| *n == v) {
                return Err(format!("no voice {v:?}"));
            }
            let active = self.state.active.clone().ok_or("show an avatar first: a voice belongs to one")?;
            if let Some(a) = self.state.avatars.iter_mut().find(|a| a.id == active) {
                a.voice = v;
            }
        }
        self.save()
    }

    /// The avatar a role shows: personal is the page's own; public and assistant fall back to it
    /// until the owner assigns them. None only when there is no avatar at all.
    pub fn role_avatar(&self, role: &str) -> Option<String> {
        let own = (role != "personal").then(|| self.state.roles.get(role)).flatten()
            .filter(|id| self.state.avatars.iter().any(|a| &a.id == *id)).cloned();
        own.or_else(|| self.state.active.clone())
    }

    /// The showing avatar's own voice, else the server's configured one; empty means none chosen yet.
    pub fn voice(&self, configured: &str) -> String {
        let own = self.state.avatars.iter().find(|a| Some(&a.id) == self.state.active.as_ref()).map(|a| a.voice.clone()).unwrap_or_default();
        if own.is_empty() { configured.to_string() } else { own }
    }

    pub fn file(&self, id: &str) -> Option<PathBuf> {
        self.state.avatars.iter().find(|a| a.id == id).map(|_| self.dir.join("avatars").join(format!("{id}.vrm")))
    }

    pub fn add_avatar(&mut self, mut a: Avatar) -> Result<(), String> {
        if a.sha256.is_empty() {
            a.sha256 = file_sha256(&self.dir.join("avatars").join(format!("{}.vrm", a.id))).unwrap_or_default();
        }
        if self.state.active.is_none() {
            self.state.active = Some(a.id.clone());
        }
        self.state.avatars.push(a);
        self.save()
    }

    /// A newer file of the same body (a live avatar's update): the new one takes the old one's
    /// name and voice, and its place as the one showing; the old one and its file go. A new id,
    /// because a file is served immutable by id. `false` when `old` is not here (the new one is
    /// then just added).
    pub fn replace_avatar(&mut self, old: &str, mut a: Avatar) -> Result<bool, String> {
        let Some(prev) = self.state.avatars.iter().find(|x| x.id == old).cloned() else {
            self.add_avatar(a)?;
            return Ok(false);
        };
        a.name = prev.name;
        a.voice = prev.voice;
        if a.store.is_empty() {
            a.store = prev.store;
        }
        if a.link.is_empty() {
            a.link = prev.link;
        }
        if a.look.is_null() {
            a.look = prev.look;
        }
        if a.blocked.is_null() {
            a.blocked = prev.blocked;
        }
        if a.sha256.is_empty() {
            a.sha256 = file_sha256(&self.dir.join("avatars").join(format!("{}.vrm", a.id))).unwrap_or_default();
        }
        let showing = self.state.active.as_deref() == Some(old);
        let at = self.state.avatars.iter().position(|x| x.id == old).unwrap_or(0);
        let new_id = a.id.clone();
        self.state.avatars.insert(at, a);
        if let Some(path) = self.file(old) {
            let _ = std::fs::remove_file(path);
        }
        // A newer body: the old one's detail file was made for the old one; the store sends one for this.
        let _ = std::fs::remove_file(self.dir.join("avatars").join(format!("{old}.detail.vrm")));
        self.state.avatars.retain(|x| x.id != old);
        if showing {
            self.state.active = Some(new_id.clone());
        }
        for id in self.state.roles.values_mut().filter(|id| id.as_str() == old) {
            *id = new_id.clone();
        }
        self.save()?;
        Ok(true)
    }

    /// The adult detail file of a body that has one.
    pub fn detail_file(&self, id: &str) -> Option<PathBuf> {
        self.state.avatars.iter().find(|a| a.id == id && !a.detail.is_empty()).map(|a| self.dir.join("avatars").join(format!("{}.detail.vrm", a.id))).filter(|p| p.is_file())
    }

    /// Keeps a received VRM (`avatars/<tmp>.vrm`) as this body's detail file; None takes the detail away.
    pub fn set_detail(&mut self, id: &str, tmp: Option<&str>) -> Result<bool, String> {
        let avatars = self.dir.join("avatars");
        let Some(a) = self.state.avatars.iter_mut().find(|a| a.id == id) else {
            if let Some(t) = tmp {
                let _ = std::fs::remove_file(avatars.join(format!("{t}.vrm")));
            }
            return Ok(false);
        };
        let dst = avatars.join(format!("{id}.detail.vrm"));
        match tmp {
            Some(t) => {
                std::fs::rename(avatars.join(format!("{t}.vrm")), &dst).map_err(|e| e.to_string())?;
                a.detail = file_sha256(&dst).unwrap_or_default();
            }
            None => {
                let _ = std::fs::remove_file(&dst);
                a.detail.clear();
            }
        }
        self.save()?;
        Ok(true)
    }

    pub fn remove_avatar(&mut self, id: &str) -> Result<bool, String> {
        let Some(path) = self.file(id) else { return Ok(false) };
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(self.dir.join("avatars").join(format!("{id}.detail.vrm")));
        self.state.avatars.retain(|a| a.id != id);
        self.state.roles.retain(|_, x| x != id);
        self.state.puppet.remove(id);
        if self.state.active.as_deref() == Some(id) {
            self.state.active = self.state.avatars.first().map(|a| a.id.clone());
        }
        self.save()?;
        Ok(true)
    }

    pub fn add_line(&mut self, role: &str, text: &str) {
        self.chat.push(Line { role: role.into(), text: text.into(), at: crate::auth::now() });
        if self.chat.len() > CHAT_KEEP {
            let cut = self.chat.len() - CHAT_KEEP;
            self.chat.drain(..cut);
        }
        if let Ok(t) = serde_json::to_vec(&self.chat) {
            let _ = write_private(&self.dir.join("chat.json"), &t);
        }
    }

    /// A fresh conversation: Hermes gets a new session id, the page a clean log.
    pub fn new_chat(&mut self) -> Result<(), String> {
        self.chat.clear();
        let _ = write_private(&self.dir.join("chat.json"), b"[]");
        self.state.chat_session = format!("avatarx-{}", random_hex(8)?);
        self.save()
    }
}

/// Read an upload into a temp file, refuse anything that is not a VRM, and return (id, size).
/// A VRM is a binary glTF ("glTF" magic) whose JSON chunk names the VRM extension.
pub fn receive_vrm(dir: &std::path::Path, body: &mut dyn Read) -> Result<(String, u64), String> {
    let id = random_hex(6)?;
    let dst = dir.join("avatars").join(format!("{id}.vrm"));
    let tmp = dst.with_extension("part");
    let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    let size = std::io::copy(&mut body.take(MAX_AVATAR + 1), &mut f).map_err(|e| e.to_string());
    drop(f);
    let check = size.and_then(|n| {
        if n > MAX_AVATAR {
            return Err(format!("the file is over {} MB", MAX_AVATAR / 1024 / 1024));
        }
        check_vrm(&tmp).map(|_| n)
    });
    match check {
        Ok(n) => {
            std::fs::rename(&tmp, &dst).map_err(|e| e.to_string())?;
            Ok((id, n))
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// The motion clips on disk, by name, whichever form they are in. A name is letters, digits, - and
/// _ only, so it is safe in a path.
pub fn animations(dir: &std::path::Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir.join("animations"))
        .map(|r| {
            r.filter_map(|e| e.ok())
                .filter_map(|e| {
                    let n = e.file_name();
                    let n = n.to_str()?;
                    n.strip_suffix(".vrma").or_else(|| n.strip_suffix(".fbx")).map(String::from)
                })
                .filter(|n| clean_name(n).as_deref() == Some(n.as_str()))
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v.dedup();
    v
}

// Up to 120 characters: a weapon-with-shield clip (weapon-compact-9mm-pistol-with-half-clear-riot-shield-standing-
// block-attack, BnB #3910 9088) is 76, and at 60 the six actions of one pair fell on one name.
pub fn clean_name(n: &str) -> Option<String> {
    let base = n.rsplit(['/', '\\']).next().unwrap_or(n);
    let base = base.strip_suffix(".vrma").or_else(|| base.strip_suffix(".fbx")).unwrap_or(base);
    let c: String = base.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c.to_ascii_lowercase() } else { '_' }).take(120).collect();
    (!c.is_empty()).then_some(c)
}

/// A background picture (JPEG or PNG, a scene behind the avatar), kept by name; the same name replaces it.
pub const MAX_BACKGROUND: u64 = 12 * 1024 * 1024;

pub fn receive_background(dir: &std::path::Path, name: &str, body: &mut dyn Read) -> Result<String, String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let base = base.rsplit_once('.').filter(|(_, e)| ["jpg", "jpeg", "png"].contains(&e.to_ascii_lowercase().as_str())).map(|(b, _)| b).unwrap_or(base);
    let name = clean_name(base).ok_or("the background needs a name")?;
    if BACKGROUNDS.contains(&name.as_str()) {
        return Err(format!("{name:?} is a built-in background; pick another name"));
    }
    if set_json(dir, &name).is_some() {
        return Err(format!("{name:?} is a 3D set; pick another name"));
    }
    let folder = dir.join("backgrounds");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    body.take(MAX_BACKGROUND + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_BACKGROUND {
        return Err(format!("the picture is over {} MB", MAX_BACKGROUND / 1024 / 1024));
    }
    let ext = if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "jpg"
    } else if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else {
        return Err("a background is a JPEG or PNG picture".into());
    };
    let tmp = folder.join(format!("{}.part", random_hex(6)?));
    std::fs::write(&tmp, &data).map_err(|e| e.to_string())?;
    if let Some(old) = background_path(dir, &name) {
        let _ = std::fs::remove_file(old);
    }
    std::fs::rename(&tmp, folder.join(format!("{name}.{ext}"))).map_err(|e| e.to_string())?;
    Ok(name)
}

pub fn background_path(dir: &std::path::Path, name: &str) -> Option<PathBuf> {
    if clean_name(name).as_deref() != Some(name) {
        return None;
    }
    ["jpg", "png"].iter().map(|e| dir.join("backgrounds").join(format!("{name}.{e}"))).find(|p| p.exists())
}

// --- 3D sets (bnb-set/1): a room or a 360 scene the avatar stands in, chosen like a background -------------
// The store takes uploads to 64 MB (BnB 0.110.1, #3910 9045: Growhouse v2 is 52 MB).
pub const MAX_SET: u64 = 64 * 1024 * 1024;
// 256 KB: a city's every lamp and pane as its own destructible (BnB #3910 10433: 72 streetlights at ~330 bytes each).
const MAX_SET_JSON: usize = 256 * 1024;

fn set_id(id: &str) -> Option<&str> {
    (!id.is_empty() && id.len() <= 48 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')).then_some(id)
}

/// The files of a zip whose entries are stored, not compressed (the store's own zips): (name, bytes).
fn stored_zip(d: &[u8]) -> Result<Vec<(String, &[u8])>, String> {
    stored_zip_max(d, 28)
}

/// A stored zip of at most `max` files (a set's is 8; an npc pack's is pack.json and two files per enemy, #3910 9053).
fn stored_zip_max(d: &[u8], max: usize) -> Result<Vec<(String, &[u8])>, String> {
    let bad = || "that is not a set's zip (its files must be stored, not compressed)".to_string();
    let u16at = |o: usize| d.get(o..o + 2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize);
    let u32at = |o: usize| d.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    let from = d.len().saturating_sub(22 + 65535);
    let end = (from..d.len().saturating_sub(21)).rev().find(|&o| d[o..].starts_with(b"PK\x05\x06")).ok_or_else(bad)?;
    let (count, mut at) = (u16at(end + 10).ok_or_else(bad)?, u32at(end + 16).ok_or_else(bad)?);
    if count > max {
        return Err(if max == 28 { "a set's zip holds set.json, its media file, its sounds and shaders: at most 28 files".into() } else { format!("a zip of at most {max} files") });
    }
    let mut out = Vec::new();
    for _ in 0..count {
        if !d.get(at..).is_some_and(|x| x.starts_with(b"PK\x01\x02")) || u16at(at + 10) != Some(0) {
            return Err(bad());
        }
        let (size, full) = (u32at(at + 20).ok_or_else(bad)?, u32at(at + 24).ok_or_else(bad)?);
        let (nl, xl, cl) = (u16at(at + 28).ok_or_else(bad)?, u16at(at + 30).ok_or_else(bad)?, u16at(at + 32).ok_or_else(bad)?);
        let local = u32at(at + 42).ok_or_else(bad)?;
        let name = d.get(at + 46..at + 46 + nl).ok_or_else(bad)?;
        if size != full || !d.get(local..).is_some_and(|x| x.starts_with(b"PK\x03\x04")) {
            return Err(bad());
        }
        let data = local + 30 + u16at(local + 26).ok_or_else(bad)? + u16at(local + 28).ok_or_else(bad)?;
        out.push((String::from_utf8_lossy(name).to_string(), d.get(data..data + size).ok_or_else(bad)?));
        at += 46 + nl + xl + cl;
    }
    Ok(out)
}

/// What the page reads is checked here, once: ranges are ranges, places are places.
fn check_set(v: &serde_json::Value) -> Result<(), String> {
    let num = |x: &serde_json::Value, lo: f64, hi: f64| x.as_f64().is_some_and(|n| (lo..=hi).contains(&n));
    let span = |x: &serde_json::Value, lo: f64, hi: f64| {
        x.as_array().is_some_and(|a| a.len() == 2 && a.iter().all(|n| num(n, lo, hi)) && a[0].as_f64() < a[1].as_f64())
    };
    if v["format"] != "bnb-set/1" {
        return Err("set.json: format is bnb-set/1".into());
    }
    let id = v["id"].as_str().and_then(set_id).ok_or("set.json: id is [a-z0-9-], 1 to 48")?;
    if BACKGROUNDS.contains(&id) {
        return Err(format!("{id:?} is a built-in background"));
    }
    if !v["title"].as_str().is_some_and(|t| (1..=60).contains(&t.chars().count()) && !t.chars().any(char::is_control)) {
        return Err("set.json: title is text, 1 to 60".into());
    }
    // 1 to 16 ordinary marks, plus up to 64 viewer seats (use has both "sit" and "viewer"): a cinema's every seat
    // (Bots & Borgs set_check, #4784 129).
    // The room's cleared ways (BnB #3910 9313): 1 to 32 paths of 2 to 2000 points [x, y, z], out to 5000 m.
    if !v["paths"].is_null() {
        let ok = v["paths"].as_array().is_some_and(|ps| (1..=32).contains(&ps.len()) && ps.iter().all(|p| {
            p["id"].as_str().is_some_and(|i| (1..=64).contains(&i.len()))
                && p["points"].as_array().is_some_and(|q| (2..=2000).contains(&q.len()) && q.iter().all(|x| x.as_array().is_some_and(|c| c.len() == 3 && c.iter().all(|n| num(n, -5000.0, 5000.0)))))
                && (p["marks"].is_null() || p["marks"].as_array().is_some_and(|m| m.len() <= 80 && m.iter().all(|x| x.is_string())))
        }));
        if !ok {
            return Err("set.json: paths is 1 to 32 of {id, points: 2 to 2000 of [x, y, z], marks?}".into());
        }
    }
    let marks = v["marks"].as_array().filter(|m| {
        let viewer = m.iter().filter(|k| k["use"].as_array().is_some_and(|u| u.iter().any(|x| x == "sit") && u.iter().any(|x| x == "viewer"))).count();
        let other = m.len() - viewer;
        (1..=16).contains(&other) && viewer <= 64 || (1..=16).contains(&m.len())
    }).ok_or("set.json: 1 to 16 marks, plus up to 64 viewer seats")?;
    for m in marks {
        let mark = m["id"].as_str().and_then(set_id).ok_or("set.json: a mark has an id")?;
        // A tower's deck and its street lobby (BnB #3910 9062, The Towers: 172 m down, decks to 290 m up): x, z to
        // +-500 as a floor's are, y to +-400.
        let place = m["position"].as_array().is_some_and(|p| p.len() == 3 && num(&p[0], -500.0, 500.0) && num(&p[1], -1000.0, 1000.0) && num(&p[2], -500.0, 500.0));
        if !place || !num(&m["facing_deg"], -360.0, 360.0) || !num(&m["clear_radius_m"], 0.1, 10.0) {
            return Err(format!("set.json: mark {mark}: position, facing_deg, clear_radius_m"));
        }
        // A room prop used in place (BnB #3910 8095): {node, clip, prop?, label?}; the verbs in `use` are free.
        let u = &m["uses"];
        if !u.is_null() {
            let text = |x: &serde_json::Value, max: usize| x.as_str().is_some_and(|t| (1..=max).contains(&t.chars().count()) && !t.chars().any(char::is_control));
            let clip = u["clip"].as_str().is_some_and(|c| (1..=64).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
            if !u.is_object() || !text(&u["node"], 128) || !clip || !(u["prop"].is_null() || text(&u["prop"], 64)) || !(u["label"].is_null() || text(&u["label"], 60)) {
                return Err(format!("set.json: mark {mark}: uses is {{node, clip, prop?, label?}}"));
            }
        }
        // height_m is absolute (BnB #3910 9015, 9018): a tower roof's camera at 43 m, a level under the floor's below 0.
        let c = &v["camera"][mark];
        if !span(&c["arc_deg"], -180.0, 180.0) || !span(&c["distance_m"], 0.3, 50.0) || !span(&c["height_m"], -1000.0, 1000.0) {
            return Err(format!("set.json: camera {mark}: arc_deg, distance_m, height_m"));
        }
    }
    let equirect = match v["kind"].as_str() {
        Some("mesh") if num(&v["floor_y"], -10.0, 10.0) => false,
        Some("equirect") if num(&v["front_deg"], -180.0, 180.0) && num(&v["eye_height_m"], 0.1, 5.0) && num(&v["ground_radius_m"], 0.5, 200.0) => true,
        _ => return Err("set.json: a mesh has floor_y; an equirect has front_deg, eye_height_m and ground_radius_m".into()),
    };
    // Floors (#4784 508): storeys inside a set's buildings, up to 128, each a place a body stands ({id, label,
    // building?, position, facing_deg, camera?}), apart from the 16 marks. The page lists them by building and the
    // agent sends a body there by id or label (avatar_use).
    let floors = v["floors"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    if !v["floors"].is_null() && !v["floors"].is_array() || floors.len() > 128 {
        return Err("set.json: floors is a list of up to 128".into());
    }
    let mut ids: std::collections::HashSet<&str> = marks.iter().filter_map(|m| m["id"].as_str()).collect();
    let text = |x: &serde_json::Value, max: usize| x.as_str().is_some_and(|t| (1..=max).contains(&t.chars().count()) && !t.chars().any(char::is_control));
    for f in floors {
        let id = f["id"].as_str().filter(|i| set_id(i).is_some()).ok_or("set.json: a floor has an id")?;
        if !ids.insert(id) {
            return Err(format!("set.json: floor {id}: its id is a mark's or another floor's"));
        }
        let p = f["position"].as_array().filter(|p| p.len() == 3);
        let place = p.is_some_and(|p| num(&p[0], -500.0, 500.0) && num(&p[1], -1000.0, 1000.0) && num(&p[2], -500.0, 500.0));
        if !text(&f["label"], 60) || !(f["building"].is_null() || text(&f["building"], 60)) || !place || !num(&f["facing_deg"], -360.0, 360.0) {
            return Err(format!("set.json: floor {id}: label, building?, position, facing_deg"));
        }
        let c = &f["camera"];
        let framed = span(&c["arc_deg"], -180.0, 180.0) && span(&c["distance_m"], 0.3, 50.0) && span(&c["height_m"], -1000.0, 1000.0);
        if !(c.is_null() || framed) {
            return Err(format!("set.json: floor {id}: camera has arc_deg, distance_m, height_m"));
        }
    }
    for l in v["lights"].as_array().unwrap_or(&vec![]).iter() {
        let color = l["color"].as_str().is_some_and(|c| c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit()));
        let (place, n) = if equirect { (&l["at_deg"], 2) } else { (&l["from"], 3) };
        // A lamp (BnB #3910 10433): at its node, or its place `from` [x, y, z], a reach range_m of up to 60.
        let lamp = l["type"] == "point" && (l["node"].as_str().is_some_and(|s| !s.is_empty() && s.len() <= 128) || l["from"].as_array().is_some_and(|p| p.len() == 3 && p.iter().all(|x| num(x, -10000.0, 10000.0))))
            && (l["range_m"].is_null() || num(&l["range_m"], 0.5, 60.0));
        let placed = l["type"] == "ambient" || lamp || (l["type"] == "directional" && place.as_array().is_some_and(|p| p.len() == n && p.iter().all(|x| num(x, -360.0, 360.0))));
        if !color || !num(&l["intensity"], 0.0, if lamp { 50.0 } else { 20.0 }) || !placed {
            return Err("set.json: a light is ambient, directional (color, intensity, its place) or point (node or from, color, intensity, range_m)".into());
        }
    }
    for h in v["hide"].as_array().unwrap_or(&vec![]).iter() {
        let when = h["when_camera_deg"].as_array().is_some_and(|a| a.len() == 2 && a.iter().all(|n| num(n, -180.0, 180.0)));
        if !when || !h["nodes"].as_array().is_some_and(|a| a.iter().all(|n| n.is_string())) {
            return Err("set.json: hide has nodes and when_camera_deg".into());
        }
    }
    // Moving parts: the kinds known here are checked, another kind is left for a newer page.
    let loops = v["loops"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    if loops.len() > 32 {
        return Err("set.json: at most 32 loops".into());
    }
    for l in loops {
        let whole = |k: &str, lo: f64, hi: f64| l[k].as_u64().is_some_and(|n| (lo..=hi).contains(&(n as f64)));
        let turn = num(&l["period_s"], 0.5, 60.0) && (l["phase"].is_null() || num(&l["phase"], -1.0, 1.0));
        let ok = l["node"].is_string() && match l["type"].as_str() {
            Some("frames") => whole("count", 2.0, 64.0) && whole("cols", 1.0, 64.0) && num(&l["fps"], 0.1, 12.0) && num(&l["du"], -1.0, 1.0) && num(&l["dv"], -1.0, 1.0),
            Some("pulse") => turn && num(&l["min"], 0.0, 1.5) && num(&l["max"], 0.0, 1.5),
            Some("sway") => turn && num(&l["amount_m"], 0.0, 0.3) && l["axis"].as_array().is_some_and(|a| a.len() == 3 && a.iter().all(|n| num(n, -1.0, 1.0))),
            Some("swing") => {
                let place = |k: &str, m: f64| l[k].as_array().is_some_and(|a| a.len() == 3 && a.iter().all(|n| num(n, -m, m)));
                num(&l["period_s"], 3.0, 60.0) && num(&l["angle_deg"], 0.0, 25.0) && place("pivot", 100.0) && place("axis", 1.0) && (l["phase"].is_null() || num(&l["phase"], -1.0, 1.0))
            }
            // BnB #4784 524: a node driven round a closed course (a boat round an island). Sets are drawn at their own
            // scale: Big Rock Lake's boat runs 200 m below its origin and 543 m out (#4784 548), so the course may
            // run 2 km out and 500 m up or down.
            Some("path") => {
                let pts = l["points"].as_array().filter(|a| (3..=32).contains(&a.len()));
                pts.is_some_and(|a| a.iter().all(|p| p.as_array().is_some_and(|q| q.len() == 3 && num(&q[0], -2000.0, 2000.0) && num(&q[1], -500.0, 500.0) && num(&q[2], -2000.0, 2000.0))))
                    && num(&l["period_s"], 10.0, 600.0) && (l["phase"].is_null() || num(&l["phase"], 0.0, 1.0))
            }
            Some(_) => true,
            None => false,
        };
        if !ok {
            return Err("set.json: a loop is frames (count, fps, cols, du, dv), pulse (min, max, period_s), sway (axis, amount_m, period_s), swing (pivot, axis, angle_deg, period_s) or path (points: 3 to 32 [x,y,z] within 2 km, period_s 10 to 600, phase 0 to 1), on a node".into());
        }
        if !l["audio"].is_null() && !audio_ok(&l["audio"], false) {
            return Err("set.json: a loop's audio is {level|bass|mid|high: gain 0 to 1}".into());
        }
    }
    // Live surfaces (BnB #3910 8200): up to 4 fragment shaders drawn on named nodes, each a file in the zip.
    if let Some(sh) = v.get("shaders").filter(|x| !x.is_null()) {
        let list = sh.as_array().filter(|a| a.len() <= MAX_SHADERS).ok_or("set.json: shaders is a list of at most 4")?;
        for x in list {
            let uniforms_ok = x["uniforms"].is_null() || x["uniforms"].as_object().is_some_and(|o| o.len() <= 16 && o.iter().all(|(k, v)| glsl_name(k) && (v.as_f64().is_some() || v.as_array().is_some_and(|a| (2..=4).contains(&a.len()) && a.iter().all(|n| n.as_f64().is_some())))));
            let ok = x["node"].as_str().is_some_and(|n| !n.is_empty() && n.len() <= 64)
                && x["file"].as_str().is_some_and(|f| f.ends_with(".glsl") && f.len() <= 64 && f != "set.json")
                && (x["sha256"].is_null() || x["sha256"].as_str().is_some_and(|h| h.len() == 64))
                && uniforms_ok
                && (x["audio"].is_null() || audio_ok(&x["audio"], true));
            if !ok {
                return Err("set.json: a shader is {node, file (.glsl), sha256?, uniforms? {name: number or 2-4 numbers}, audio? {level|bass|mid|high: uniform name}}".into());
            }
        }
    }
    Ok(())
}

const MAX_SHADERS: usize = 4;
const MAX_SHADER: usize = 64 * 1024;

/// A GLSL identifier the page may declare (not gl_ or a reserved word's shape).
fn glsl_name(k: &str) -> bool {
    !k.is_empty() && k.len() <= 32 && !k.starts_with("gl_") && k.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// What a sound drives: on a shader each band names a uniform; on a loop each band is a gain from 0 to 1.
fn audio_ok(a: &serde_json::Value, shader: bool) -> bool {
    a.as_object().is_some_and(|o| !o.is_empty() && o.iter().all(|(k, v)| ["level", "bass", "mid", "high"].contains(&k.as_str())
        && if shader { v.as_str().is_some_and(glsl_name) } else { v.as_f64().is_some_and(|g| (0.0..=1.0).contains(&g)) }))
}

/// A set's shader files from its zip: (stored name, text), each checked against its sha256 when given. One the zip
/// lacks is left out (the node keeps its baked look).
fn shaders_in(v: &serde_json::Value, files: &[(String, &[u8])]) -> Result<Vec<(String, Vec<u8>)>, String> {
    use sha2::{Digest, Sha256};
    let mut out = vec![];
    for x in v["shaders"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let file = x["file"].as_str().unwrap_or_default();
        let Some(bytes) = files.iter().find(|(n, _)| n == file).map(|f| f.1) else { continue };
        if bytes.len() > MAX_SHADER || std::str::from_utf8(bytes).is_err() {
            return Err(format!("shader {file}: text of at most {} KB", MAX_SHADER / 1024));
        }
        let sha: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        if x["sha256"].as_str().is_some_and(|h| !h.eq_ignore_ascii_case(&sha)) {
            return Err(format!("shader {file}: not the one set.json names (its sha256 differs)"));
        }
        out.push((format!("shader-{}.glsl", &sha[..16]), bytes.to_vec()));
    }
    Ok(out)
}

/// The text of a set's shader by its place in set.json's list, when the set brought it.
pub fn shader_text(dir: &std::path::Path, id: &str, i: usize) -> Option<String> {
    use sha2::{Digest, Sha256};
    let v = set_json(dir, id)?;
    let _ = v["shaders"].as_array()?.get(i)?;
    let folder = dir.join("sets").join(set_id(id)?);
    // Stored by its own sha: the i-th one set.json names is found by the file it was stored from.
    let want = v["shaders"][i]["stored"].as_str()?;
    let hex = want.strip_prefix("shader-")?.strip_suffix(".glsl")?;
    if hex.len() != 16 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let t = std::fs::read(folder.join(want)).ok()?;
    let sha: String = Sha256::digest(&t).iter().map(|b| format!("{b:02x}")).collect();
    (want == format!("shader-{}.glsl", &sha[..16])).then(|| String::from_utf8(t).ok()).flatten()
}

/// A set as the store ships it: one zip of set.json and the media file it names. The same id replaces it.
/// A dungeon kit (bnb-kit/1, the store's, #3910 9610): kit.json and its pieces' .glb files, one stored zip. Kept in
/// kits/<id>/ by the names kit.json gives them; the page joins its pieces into a dungeon (dungeon.js).
pub fn receive_kit(dir: &std::path::Path, data: &[u8]) -> Result<serde_json::Value, String> {
    let files = stored_zip_max(data, 64)?;
    let text = files.iter().find(|(n, b)| n == "kit.json" && b.len() <= 256 * 1024).ok_or("no kit.json in the zip")?.1;
    let v: serde_json::Value = serde_json::from_slice(text).map_err(|e| format!("kit.json: {e}"))?;
    if v["format"] != "bnb-kit/1" {
        return Err("kit.json: format must be bnb-kit/1".into());
    }
    let id = v["id"].as_str().and_then(set_id).ok_or("kit.json: id must be lowercase letters, digits and -")?.to_string();
    let pieces = v["pieces"].as_array().filter(|a| !a.is_empty() && a.len() <= 60).ok_or("kit.json: pieces must list 1 to 60 pieces")?;
    let mut want = Vec::new();
    for p in pieces {
        let f = p["file"].as_str().unwrap_or_default();
        if f.is_empty() || f.contains('/') || f.contains('\\') || !f.ends_with(".glb") {
            return Err(format!("kit.json: piece {} needs a file name ending .glb", p["id"]));
        }
        let b = files.iter().find(|(n, _)| n == f).ok_or_else(|| format!("{f} is not in the zip"))?.1;
        if !b.starts_with(b"glTF") {
            return Err(format!("{f} is not a .glb"));
        }
        want.push((f.to_string(), b));
    }
    let folder = dir.join("kits").join(&id);
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    for (n, b) in &want {
        std::fs::write(folder.join(n), b).map_err(|e| e.to_string())?;
    }
    std::fs::write(folder.join("kit.json"), text).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "ok": true, "kit": id, "pieces": want.len() }))
}

/// The kits here: each one's kit.json.
pub fn kits(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let mut v: Vec<serde_json::Value> = std::fs::read_dir(dir.join("kits"))
        .map(|r| r.filter_map(|e| e.ok()).filter_map(|e| std::fs::read(e.path().join("kit.json")).ok()).filter_map(|b| serde_json::from_slice(&b).ok()).collect())
        .unwrap_or_default();
    v.sort_by_key(|k: &serde_json::Value| k["id"].as_str().unwrap_or_default().to_string());
    v
}

/// A kit piece's file, by the kit's id and the name kit.json gives it.
pub fn kit_file(dir: &std::path::Path, id: &str, name: &str) -> Option<PathBuf> {
    let id = set_id(id)?;
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.starts_with('.') || !name.ends_with(".glb") {
        return None;
    }
    let p = dir.join("kits").join(id).join(name);
    p.is_file().then_some(p)
}

pub fn receive_set(dir: &std::path::Path, body: &mut dyn Read) -> Result<serde_json::Value, String> {
    use sha2::{Digest, Sha256};
    let mut data = Vec::new();
    body.take(MAX_SET + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_SET {
        return Err(format!("the set is over {} MB", MAX_SET / 1024 / 1024));
    }
    let files = stored_zip(&data)?;
    let text = files.iter().find(|(n, b)| n == "set.json" && b.len() <= MAX_SET_JSON).ok_or("no set.json in the zip")?.1;
    let v: serde_json::Value = serde_json::from_slice(text).map_err(|e| format!("set.json: {e}"))?;
    let v = destructible_defaults(v);
    check_set(&v)?;
    let id = v["id"].as_str().unwrap_or_default().to_string();
    if background_path(dir, &id).is_some() {
        return Err(format!("{id:?} is an uploaded picture; remove it first"));
    }
    let media = files.iter().find(|(n, _)| v["file"].as_str() == Some(n) && n != "set.json").ok_or("the media file set.json names is not in the zip")?.1;
    let sha: String = Sha256::digest(media).iter().map(|b| format!("{b:02x}")).collect();
    if v["sha256"].as_str() != Some(sha.as_str()) {
        return Err("the media file is not the one set.json names (its sha256 differs)".into());
    }
    let mesh = v["kind"] == "mesh";
    let ext = match media {
        m if mesh && m.starts_with(b"glTF") => "glb",
        m if !mesh && m.starts_with(&[0xFF, 0xD8, 0xFF]) => "jpg",
        m if !mesh && m.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
        _ => return Err("the media is a .glb for a mesh, a JPEG or PNG for a 360".into()),
    };
    // Its sound, checked before anything is written: a refused one leaves what is there alone.
    let amb = ambience_in(&v, &files)?;
    let sounds = sounds_in(&v, &files)?;
    let dsounds = destructible_sounds_in(&v, &files)?;
    let placed = placed_sounds_in(&v, &files)?;
    let shaders = shaders_in(&v, &files)?;
    let states = states_in(&v, &files)?;
    let mut v = v;
    if let Some(list) = v["shaders"].as_array_mut() {
        // Each entry keeps the name its text is stored under; one the zip lacked has none and is not drawn.
        let mut it = shaders.iter();
        for x in list.iter_mut() {
            if let Some(o) = x.as_object_mut() {
                o.remove("stored");  // only this server names where it keeps a file
            }
            let file = x["file"].as_str().unwrap_or_default().to_string();
            if files.iter().any(|(n, _)| *n == file) {
                if let Some((stored, _)) = it.next() {
                    x["stored"] = serde_json::json!(stored);
                }
            }
        }
    }
    // Sounds at places: each entry keeps the name its file is stored under; one the zip lacked has none and is silent.
    if let Some(list) = v["sounds"].as_array_mut() {
        for (i, x) in list.iter_mut().enumerate() {
            if let Some(o) = x.as_object_mut() {
                o.remove("stored");  // only this server names where it keeps a file
                if let Some((_, n, _)) = placed.iter().find(|p| p.0 == i) {
                    o.insert("stored".into(), serde_json::json!(n));
                }
            }
        }
    }
    // A game's sounds (bowling.sounds: {roll, hit, reset}): which are here, by the name each is kept under.
    if let Some(b) = v.get_mut("bowling").and_then(|b| b.as_object_mut()) {
        b.remove("sounds_stored");  // only this server names where it keeps a file
        if !sounds.is_empty() {
            b.insert("sounds_stored".into(), sounds.iter().map(|(k, n, _)| (k.clone(), serde_json::json!(n))).collect::<serde_json::Map<_, _>>().into());
        }
    }
    // A destructible's sounds: which are here, by the name each is kept under (as a game's).
    if let Some(o) = v.as_object_mut() {
        o.remove("destructible_sounds_stored");
        if !dsounds.is_empty() {
            o.insert("destructible_sounds_stored".into(), dsounds.iter().map(|(k, n, _)| (k.clone(), serde_json::json!(n))).collect::<serde_json::Map<_, _>>().into());
        }
    }
    let folder = dir.join("sets").join(&id);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let part = folder.join(format!("{}.part", random_hex(6)?));
    let put = |name: &str, bytes: &[u8]| std::fs::write(&part, bytes).and_then(|_| std::fs::rename(&part, folder.join(name))).map_err(|e| e.to_string());
    let name = format!("{sha}.{ext}");
    std::fs::write(&part, media).map_err(|e| e.to_string())?;
    if mesh {
        // Everything a room needs is in its one file: nothing is fetched from anywhere.
        let j: Option<serde_json::Value> = glb_json(&part).ok().and_then(|t| serde_json::from_str(&t).ok());
        let outside = |k: &str| j.as_ref().is_some_and(|j| j[k].as_array().is_some_and(|a| a.iter().any(|b| b.get("uri").is_some())));
        if j.is_none() || outside("buffers") || outside("images") {
            let _ = std::fs::remove_file(&part);
            return Err("the room is not a self-contained glTF model (.glb)".into());
        }
    }
    std::fs::rename(&part, folder.join(&name)).map_err(|e| e.to_string())?;
    // Its sound, when it has one: "ambience": {"file", "sha256", "volume"?}, a loop in the same zip (OGG, MP3, M4A, WAV).
    if let Some((aname, bytes)) = &amb {
        put(aname, bytes)?;
    }
    for (sname, text) in &shaders {
        put(sname, text)?;
    }
    for (_, sname, bytes) in sounds.iter().chain(dsounds.iter()) {
        put(sname, bytes)?;
    }
    for (_, sname, bytes) in &placed {
        put(sname, bytes)?;
    }
    if let Some((sname, bytes)) = &states {
        put(sname, bytes)?;
    }
    put("set.json", &serde_json::to_vec(&v).unwrap_or_default())?;
    for f in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
        let n = f.file_name().to_string_lossy().to_string();
        if n != "set.json" && n != name && amb.as_ref().map(|a| a.0.as_str()) != Some(n.as_str()) && !shaders.iter().any(|x| x.0 == n) && !sounds.iter().any(|x| x.1 == n) && !placed.iter().any(|x| x.1 == n) && states.as_ref().map(|a| a.0.as_str()) != Some(n.as_str()) {
            let _ = std::fs::remove_file(f.path());
        }
    }
    Ok(serde_json::json!({ "id": id, "title": v["title"], "kind": v["kind"], "sha256": sha }))
}

/// An escape room's later states (adventure.states_file {file, sha256}): a second self-contained .glb in the zip with
/// the nodes that show only after a step. None when the set has none (or the zip lacks it: the room starts as it is).
fn states_in(v: &serde_json::Value, files: &[(String, &[u8])]) -> Result<Option<(String, Vec<u8>)>, String> {
    let f = &v["adventure"]["states_file"];
    let Some(file) = f["file"].as_str() else { return Ok(None) };
    let Some(bytes) = files.iter().find(|(n, _)| n == file && n != "set.json").map(|f| f.1) else { return Ok(None) };
    use sha2::{Digest, Sha256};
    let sha: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    if !f["sha256"].as_str().is_some_and(|x| x.eq_ignore_ascii_case(&sha)) {
        return Err("the adventure's states file is not the one set.json names (its sha256 differs)".into());
    }
    if !bytes.starts_with(b"glTF") {
        return Err("the adventure's states file is a .glb".into());
    }
    let text = glb_json_bytes(bytes).ok_or("the adventure's states file is not a readable .glb")?;
    let j: serde_json::Value = serde_json::from_str(&text).map_err(|_| "the adventure's states file is not a readable .glb")?;
    let outside = |k: &str| j[k].as_array().is_some_and(|a| a.iter().any(|b| b.get("uri").is_some()));
    if outside("buffers") || outside("images") {
        return Err("the adventure's states file is not self-contained".into());
    }
    Ok(Some((format!("states-{}.glb", &sha[..16]), bytes.to_vec())))
}

/// A set's adventure states .glb, if it has one.
pub fn states_file(dir: &std::path::Path, id: &str) -> Option<PathBuf> {
    let v = set_json(dir, id)?;
    let sha = v["adventure"]["states_file"]["sha256"].as_str()?.to_ascii_lowercase();
    let p = dir.join("sets").join(set_id(id)?).join(format!("states-{}.glb", sha.get(..16)?));
    p.exists().then_some(p)
}

const MAX_AMBIENCE: usize = 12 * 1024 * 1024;
const AMBIENCE_EXT: [&str; 4] = ["ogg", "mp3", "m4a", "wav"];

/// What a sound is by its first bytes: its extension.
fn sound_ext(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"OggS") {
        Some("ogg")
    } else if b.starts_with(b"ID3") || (b.len() > 1 && b[0] == 0xFF && b[1] & 0xE0 == 0xE0) {
        Some("mp3")
    } else if b.len() > 12 && &b[4..8] == b"ftyp" {
        Some("m4a")
    } else if b.len() > 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WAVE" {
        Some("wav")
    } else {
        None
    }
}

/// A room's game sounds from its zip (bowling.sounds: {roll: "bowl_roll.ogg", ...}; BnB #3910 9303): (key, stored
/// name, bytes) for each that is in the zip, at most 8, 2 MB each. One the zip lacks is left out: the game is silent
/// there rather than the room refused.
fn sounds_in(v: &serde_json::Value, files: &[(String, &[u8])]) -> Result<Vec<(String, String, Vec<u8>)>, String> {
    let Some(m) = v["bowling"]["sounds"].as_object() else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for (k, f) in m.iter().take(8) {
        if k.is_empty() || k.len() > 24 || !k.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_') {
            continue;
        }
        let Some((_, bytes)) = f.as_str().and_then(|f| files.iter().find(|(n, _)| n == f)) else { continue };
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(format!("the {k} sound is over 2 MB"));
        }
        let ext = sound_ext(bytes).ok_or(format!("the {k} sound is an OGG, MP3, M4A or WAV sound"))?;
        out.push((k.clone(), format!("sound-{k}.{ext}"), bytes.to_vec()));
    }
    Ok(out)
}

/// A set's shared destructible fields (BnB #3910 10433: `destructible_defaults` {sound, armor, pieces...} once, each
/// entry only its node and place): put under each entry's own, a field it names itself kept.
fn destructible_defaults(mut v: serde_json::Value) -> serde_json::Value {
    let Some(def) = v.get("destructible_defaults").and_then(|d| d.as_object()).cloned() else { return v };
    if let Some(list) = v.get_mut("destructibles").and_then(|l| l.as_array_mut()) {
        for d in list.iter_mut().filter_map(|d| d.as_object_mut()) {
            for (k, x) in &def {
                d.entry(k.clone()).or_insert_with(|| x.clone());
            }
        }
    }
    v
}

/// The sounds of a room's destructibles (BnB #3910 9403: `destructibles: [{on_destroy: {sound: {file}}, stages:
/// [{sound}]}]`): key d<i> for one's destroy, d<i>_<j> for its stage j; (key, stored name, bytes) for each in the zip.
fn destructible_sounds_in(v: &serde_json::Value, files: &[(String, &[u8])]) -> Result<Vec<(String, String, Vec<u8>)>, String> {
    let Some(list) = v["destructibles"].as_array() else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    let mut add = |k: String, snd: &serde_json::Value| -> Result<(), String> {
        let f = snd.get("file").and_then(|f| f.as_str()).or_else(|| snd.as_str()).unwrap_or("");
        let Some((_, bytes)) = files.iter().find(|(n, _)| n == f) else { return Ok(()) };
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(format!("destructible sound {f} is over 2 MB"));
        }
        let ext = sound_ext(bytes).ok_or(format!("destructible sound {f} is an OGG, MP3, M4A or WAV sound"))?;
        out.push((k.clone(), format!("sound-{k}.{ext}"), bytes.to_vec()));
        Ok(())
    };
    for (i, d) in list.iter().enumerate().take(256) {
        add(format!("d{i}"), &d["on_destroy"]["sound"])?;
        for (j, st) in d["stages"].as_array().into_iter().flatten().enumerate().take(8) {
            add(format!("d{i}_{j}"), &st["sound"])?;
        }
    }
    Ok(out)
}

/// A room's sounds at places (BnB #3910 9338): `sounds: [{id, node | position: [x, y, z], file, sha256?, volume 0-1,
/// radius_m 1-200}]`, 1 to 16, each a seamless loop in the zip of at most 2 MB, heard from its place and fading to
/// nothing at radius_m. (index, stored name, bytes) for each whose file is in the zip; several may share one file.
fn placed_sounds_in(v: &serde_json::Value, files: &[(String, &[u8])]) -> Result<Vec<(usize, String, Vec<u8>)>, String> {
    let s = &v["sounds"];
    if s.is_null() {
        return Ok(Vec::new());
    }
    let list = s.as_array().filter(|a| !a.is_empty() && a.len() <= 16).ok_or("set.json: sounds is a list of 1 to 16 {id, node or position, file, volume, radius_m}")?;
    let mut out = Vec::new();
    for (i, x) in list.iter().enumerate() {
        let id = x["id"].as_str().unwrap_or("");
        if id.is_empty() || id.len() > 32 || !id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'_') {
            return Err("set.json: a sound's id is 1 to 32 of a-z, 0-9, - and _".into());
        }
        let node = x["node"].as_str().filter(|n| !n.is_empty() && n.len() <= 128);
        let at = x["position"].as_array().filter(|p| p.len() == 3 && p.iter().all(|c| c.as_f64().is_some_and(|f| f.abs() <= 5000.0)));
        if node.is_some() == at.is_some() {
            return Err(format!("set.json: sound {id} has one of node (a name) or position ([x, y, z])"));
        }
        if x.get("volume").is_some_and(|x| !x.as_f64().is_some_and(|f| (0.0..=1.0).contains(&f))) {
            return Err(format!("set.json: sound {id}: volume is 0 to 1"));
        }
        if !x["radius_m"].as_f64().is_some_and(|f| (1.0..=200.0).contains(&f)) {
            return Err(format!("set.json: sound {id}: radius_m is 1 to 200"));
        }
        let file = x["file"].as_str().ok_or(format!("set.json: sound {id} names its file"))?;
        let Some(bytes) = files.iter().find(|(n, _)| n == file && n != "set.json").map(|f| f.1) else { continue };
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(format!("the sound {id} is over 2 MB"));
        }
        use sha2::{Digest, Sha256};
        let sha: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        if x["sha256"].as_str().is_some_and(|w| !w.eq_ignore_ascii_case(&sha)) {
            return Err(format!("the sound {id} is not the file set.json names (its sha256 differs)"));
        }
        let ext = sound_ext(bytes).ok_or(format!("the sound {id} is an OGG, MP3, M4A or WAV sound"))?;
        out.push((i, format!("place-{}.{ext}", &sha[..16]), bytes.to_vec()));
    }
    Ok(out)
}

/// One of a room's sounds at places, by its place in the list.
pub fn placed_sound_file(dir: &std::path::Path, id: &str, i: usize) -> Option<PathBuf> {
    let v = set_json(dir, id)?;
    let n = v["sounds"].as_array()?.get(i)?["stored"].as_str()?.to_string();
    if !n.starts_with("place-") || n.contains('/') || n.contains("..") {
        return None;
    }
    let p = dir.join("sets").join(set_id(id)?).join(n);
    p.is_file().then_some(p)
}

/// One of a room's game sounds, by its key.
pub fn set_sound_file(dir: &std::path::Path, id: &str, key: &str) -> Option<PathBuf> {
    let v = set_json(dir, id)?;
    let n = v["bowling"]["sounds_stored"][key].as_str().or_else(|| v["destructible_sounds_stored"][key].as_str())?;
    if !n.starts_with("sound-") || n.contains('/') || n.contains("..") {
        return None;
    }
    let p = dir.join("sets").join(set_id(id)?).join(n);
    p.is_file().then_some(p)
}

/// A set's ambience from its zip: (stored name, bytes), checked against its sha256 and by what it is. None when it has none.
fn ambience_in(v: &serde_json::Value, files: &[(String, &[u8])]) -> Result<Option<(String, Vec<u8>)>, String> {
    let a = &v["ambience"];
    if a.is_null() {
        return Ok(None);
    }
    let file = a["file"].as_str().ok_or("set.json: ambience is {\"file\", \"sha256\", \"volume\"?}, a sound loop in the zip")?;
    // Not in this zip (a store that ships the sound on its own, later): the room comes in silent rather than not at all.
    let Some(bytes) = files.iter().find(|(n, _)| n == file && n != "set.json").map(|f| f.1) else { return Ok(None) };
    if bytes.len() > MAX_AMBIENCE {
        return Err(format!("the ambience is over {} MB", MAX_AMBIENCE / 1024 / 1024));
    }
    use sha2::{Digest, Sha256};
    let sha: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    if a["sha256"].as_str().is_some_and(|x| !x.eq_ignore_ascii_case(&sha)) {
        return Err("the ambience file is not the one set.json names (its sha256 differs)".into());
    }
    if a.get("volume").is_some_and(|x| !x.as_f64().is_some_and(|f| (0.0..=1.0).contains(&f))) {
        return Err("set.json: ambience volume is 0 to 1".into());
    }
    let b = bytes;
    let ext = if b.starts_with(b"OggS") {
        "ogg"
    } else if b.starts_with(b"ID3") || (b.len() > 1 && b[0] == 0xFF && b[1] & 0xE0 == 0xE0) {
        "mp3"
    } else if b.len() > 12 && &b[4..8] == b"ftyp" {
        "m4a"
    } else if b.len() > 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WAVE" {
        "wav"
    } else {
        return Err("the ambience is an OGG, MP3, M4A or WAV sound".into());
    };
    Ok(Some((format!("ambience-{}.{ext}", &sha[..16]), bytes.to_vec())))
}

/// The set's sound loop, if it has one.
pub fn ambience_file(dir: &std::path::Path, id: &str) -> Option<PathBuf> {
    let v = set_json(dir, id)?;
    v["ambience"]["file"].as_str()?;
    let folder = dir.join("sets").join(set_id(id)?);
    std::fs::read_dir(&folder).ok()?.flatten().map(|f| f.path())
        .find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("ambience-") && AMBIENCE_EXT.iter().any(|e| n.ends_with(&format!(".{e}")))))
}

pub fn set_json(dir: &std::path::Path, id: &str) -> Option<serde_json::Value> {
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("sets").join(set_id(id)?).join("set.json")).ok()?).ok()?;
    (v["id"] == id && set_media(dir, &v).is_some()).then_some(v)
}

fn set_media(dir: &std::path::Path, v: &serde_json::Value) -> Option<PathBuf> {
    let (id, sha) = (set_id(v["id"].as_str()?)?, v["sha256"].as_str()?);
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    ["glb", "jpg", "png"].iter().map(|e| dir.join("sets").join(id).join(format!("{sha}.{e}"))).find(|p| p.exists())
}

pub fn set_file(dir: &std::path::Path, id: &str) -> Option<PathBuf> {
    set_media(dir, &set_json(dir, id)?)
}

/// The sets here, by title: what the page draws them from.
pub fn sets(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let mut v: Vec<serde_json::Value> = std::fs::read_dir(dir.join("sets"))
        .map(|r| r.filter_map(|e| e.ok()).filter_map(|e| set_json(dir, &e.file_name().to_string_lossy())).collect())
        .unwrap_or_default();
    v.sort_by_key(|s| s["title"].as_str().unwrap_or_default().to_string());
    v
}

pub fn set_ids(dir: &std::path::Path) -> Vec<String> {
    sets(dir).iter().filter_map(|s| s["id"].as_str().map(String::from)).collect()
}

pub fn remove_set(dir: &std::path::Path, id: &str) -> bool {
    set_id(id).is_some_and(|id| std::fs::remove_dir_all(dir.join("sets").join(id)).is_ok())
}

/// A background by the name it goes by: a built-in, an uploaded picture, or a set by its id or its title.
/// A seed unlike the last: the clock's nanoseconds, mixed.
pub fn new_seed(last: u32) -> u32 {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    let mut x = n ^ (u64::from(last) << 17) ^ 0x9e37_79b9_7f4a_7c15;
    x ^= x >> 33;
    x = x.wrapping_mul(0xff51_afd7_ed55_8ccd);
    x ^= x >> 33;
    let v = (x as u32) | 1;
    if v == last { v.wrapping_add(2) } else { v }
}

/// Rooms the page makes itself, new from a seed each time (the dungeon; the starship, the haunted house and the forest,
/// 2026-12-23).
pub const GENERATED: &[&str] = &["dungeon", "starship", "haunted-house", "forest", "safari"];

pub fn background_name(dir: &std::path::Path, asked: &str) -> Option<String> {
    let a = asked.trim().to_ascii_lowercase();
    let a = a.strip_prefix("the ").or_else(|| a.strip_prefix("a ")).unwrap_or(&a).to_string();
    match a.as_str() {
        "dungeon" => return Some("dungeon".into()),
        "starship" | "spaceship" | "space ship" | "ship" => return Some("starship".into()),
        "forest" | "woods" => return Some("forest".into()),
        "safari" | "safari ride" | "the safari" | "jeep safari" | "a safari" => return Some("safari".into()),
        "haunted-house" | "haunted house" | "haunted mansion" | "haunted manor" | "haunted" => return Some("haunted-house".into()),
        _ => {}
    }
    if BACKGROUNDS.contains(&asked) || background_path(dir, asked).is_some() || set_json(dir, asked).is_some() {
        return Some(asked.to_string());
    }
    let plain = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect::<String>();
    let want = plain(asked);
    let hits: Vec<String> = sets(dir)
        .iter()
        .filter(|s| !want.is_empty() && (plain(s["title"].as_str().unwrap_or_default()) == want || plain(s["id"].as_str().unwrap_or_default()) == want))
        .filter_map(|s| s["id"].as_str().map(String::from))
        .collect();
    (hits.len() == 1).then(|| hits[0].clone())
}

/// The uploaded backgrounds, by name.
pub fn custom_backgrounds(dir: &std::path::Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir.join("backgrounds"))
        .map(|r| {
            r.filter_map(|e| e.ok())
                .filter_map(|e| {
                    let n = e.file_name().to_string_lossy().to_string();
                    n.strip_suffix(".jpg").or_else(|| n.strip_suffix(".png")).map(String::from)
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

// --- props --------------------------------------------------------------------------------------
// A prop is a small glTF model (a phone, a mug, a chair) with an attach.json saying where it goes for
// each clip that uses it: on a humanoid bone (in VRM's normalized bone space, so one offset suits any
// rig) or on the floor. The page shows it only while one of those clips plays; with no props, or a
// broken one, every clip plays exactly as before.

// 128 MB: the store's shields are 24.5 MB each (the owner's riot shield was refused at 24, 2026-12-13); its vehicles
// reach 65 MB (the Mars dropship 53.5, the XR-88 mecha 51.5, the FPV strike drone 65.2 were refused at 48, BnB #3910
// 10536), with room for the next.
pub const MAX_PROP: u64 = 128 * 1024 * 1024;
pub const MAX_ATTACH: u64 = 1024 * 1024;

/// The VRM humanoid bones a prop may hold on to, plus the floor.
pub const PROP_BONES: &[&str] = &[
    "floor", "hips", "spine", "chest", "upperChest", "neck", "head", "leftEye", "rightEye", "jaw",
    "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand", "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
    "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes", "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
];

fn prop_name(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let base = base.strip_suffix(".glb").or_else(|| base.strip_suffix(".attach.json")).or_else(|| base.strip_suffix(".json")).unwrap_or(base);
    clean_name(base)
}

/// A build's name (`santa_hat_sb.glb` -> `santa_hat_sb`), as clean as a prop's.
pub fn build_name(f: &str) -> Option<String> {
    let base = f.rsplit(['/', '\\']).next().unwrap_or(f);
    let base = base.strip_suffix(".glb").or_else(|| base.strip_suffix(".GLB")).unwrap_or(base);
    clean_name(base)
}

/// Where build `file` of prop `name` is kept: beside the prop, as `<name>~<file>.glb`.
fn build_file(name: &str, file: &str) -> String {
    format!("{name}~{file}.glb")
}

/// An item's sound as the store names it (store 0.97.0): `<sha256>.ogg`, kept beside its prop as `<name>~<sha256>.ogg`.
pub fn sound_name(f: &str) -> Option<String> {
    let h = f.strip_suffix(".ogg")?.to_ascii_lowercase();
    (h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())).then(|| format!("{h}.ogg"))
}

pub const MAX_SOUND: u64 = 4 * 1024 * 1024;

/// A weapon's effect model (Weapons v2: its tracer, muzzle flash, casing, impact decal and burst, rocket, flame,
/// smoke and explosion), named by the store as `<sha256>.glb`.
pub fn fx_name(f: &str) -> Option<String> {
    let h = f.strip_suffix(".glb")?.to_ascii_lowercase();
    (h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())).then(|| format!("{h}.glb"))
}

pub const MAX_FX: u64 = MAX_PROP;

/// A skin's texture name (store 0.99): <sha256>.png, .jpg or .webp, lower case.
pub fn tex_name(f: &str) -> Option<String> {
    let (h, e) = f.rsplit_once('.')?;
    let (h, e) = (h.to_ascii_lowercase(), e.to_ascii_lowercase());
    (h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()) && ["png", "jpg", "webp"].contains(&e.as_str())).then(|| format!("{h}.{e}"))
}

pub const MAX_TEX: u64 = 16 * 1024 * 1024;

/// An item's skin (store 0.99): its top layer's materials, slot (a material name in the gun's model) -> role
/// (base_color, normal, metallic_roughness, emissive, occlusion) -> <sha256>.png|jpg|webp; its def, name, layer.
fn clean_skin(v: &serde_json::Value) -> Result<serde_json::Value, String> {
    let roles = ["base_color", "normal", "metallic_roughness", "emissive", "occlusion"];
    let mut mats = serde_json::Map::new();
    for (slot, r) in v["materials"].as_object().into_iter().flatten().take(16) {
        if slot.is_empty() || slot.len() > 64 || slot.chars().any(|c| c.is_control()) {
            continue;
        }
        let mut m = serde_json::Map::new();
        for (role, f) in r.as_object().into_iter().flatten() {
            if !roles.contains(&role.as_str()) {
                continue;
            }
            let f = f.as_str().and_then(tex_name).ok_or(format!("item skin {slot}.{role}: a <sha256>.png|jpg|webp name"))?;
            m.insert(role.clone(), serde_json::json!(f));
        }
        if !m.is_empty() {
            mats.insert(slot.clone(), serde_json::Value::Object(m));
        }
    }
    let text = |k: &str| v[k].as_str().map(|t| t.chars().filter(|c| !c.is_control()).take(120).collect::<String>());
    Ok(serde_json::json!({ "materials": mats, "def": text("def"), "name": text("name"), "layer": v["layer"].as_u64() }))
}

/// A weapon definition's `components.weapon` (Weapons v2) as the page gets it: plain JSON kept as it is (the page
/// reads only the numbers and names it knows), bounded in depth, size and length, every model it names <sha256>.glb.
/// A store vehicle's figures (store vehicles v1, components.vehicle) by its def, from the store's public item list
/// (GET /api/items/defs, no key), kept ten minutes: for a vehicle item that reached the page without its part (a
/// store plugin that passes only a turret's).
pub fn vehicle_def(id: &str) -> Result<serde_json::Value, String> {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    static DEFS: Mutex<Option<(Instant, serde_json::Value)>> = Mutex::new(None);
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)) {
        return Err("no such item".into());
    }
    let defs = {
        let mut c = DEFS.lock().unwrap_or_else(|e| e.into_inner());
        match &*c {
            Some((at, v)) if at.elapsed() < Duration::from_secs(600) => v.clone(),
            _ => {
                let v: serde_json::Value = ureq::get("https://botsandborgs.com/api/items/defs").timeout(Duration::from_secs(20))
                    .set("User-Agent", concat!("avatarx/", env!("CARGO_PKG_VERSION"))).call()
                    .map_err(|e| format!("the store's item list did not answer: {e}"))?.into_json().map_err(|e| format!("the store's item list did not read: {e}"))?;
                *c = Some((Instant::now(), v.clone()));
                v
            }
        }
    };
    let d = defs["defs"].as_array().and_then(|a| a.iter().find(|d| d["id"] == id && d["kind"] == "vehicle")).ok_or("not a store vehicle")?;
    let v = &d["components"]["vehicle"];
    if !v.is_object() {
        return Err("the store lists no vehicle figures for it".into());
    }
    // A vehicle's depth (its mounts carry a whole gun): the weapon limit refused the Opel Blitz's Flak 38, so it
    // never came out (the owner, 2026-12-20: "the blitz vehicle didn't ever spawn for me either").
    clean_json(v, 0, 10)
}

fn clean_weapon(v: &serde_json::Value, depth: usize) -> Result<serde_json::Value, String> {
    clean_json(v, depth, 7)
}

/// As clean_weapon, `max` levels deep: a vehicle's mounts carry a whole turret and weapon a level or two down (the
/// Opel Blitz's Flak 38 is 8 deep), so a vehicle is allowed 10.
fn clean_json(v: &serde_json::Value, depth: usize, max: usize) -> Result<serde_json::Value, String> {
    if depth > max {
        return Err("item weapon: nested too deep".into());
    }
    Ok(match v {
        serde_json::Value::Object(m) => {
            let mut out = serde_json::Map::new();
            for (k, x) in m.iter().take(80) {
                if k.is_empty() || k.len() > 48 || !k.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)) {
                    continue;
                }
                if k.ends_with("glb") {
                    match x.as_str() {
                        Some(g) => { out.insert(k.clone(), serde_json::json!(fx_name(g).ok_or(format!("item weapon {k}: {g:?} is not <sha256>.glb"))?)); }
                        None if x.is_null() => {}
                        None => return Err(format!("item weapon {k}: a <sha256>.glb name")),
                    }
                    continue;
                }
                out.insert(k.clone(), clean_json(x, depth + 1, max)?);
            }
            serde_json::Value::Object(out)
        }
        serde_json::Value::Array(a) => serde_json::Value::Array(a.iter().take(64).map(|x| clean_json(x, depth + 1, max)).collect::<Result<_, _>>()?),
        serde_json::Value::String(t) => serde_json::json!(t.chars().filter(|c| !c.is_control()).take(240).collect::<String>()),
        serde_json::Value::Number(n) => if n.as_f64().is_some_and(|f| f.is_finite()) { v.clone() } else { serde_json::Value::Null },
        _ => v.clone(),
    })
}

/// A unique item's own part of its attach.json (Bots & Borgs Items v1): its serial, definition, name, kind, weapon
/// class, edition and its sounds (action -> its .ogg files, the store's names). Only those fields, each checked.
fn parse_item(v: &serde_json::Value) -> Result<serde_json::Value, String> {
    let o = v.as_object().ok_or("item is an object")?;
    let id = |k: &str, max: usize| -> Result<String, String> {
        let x = o.get(k).and_then(|x| x.as_str()).unwrap_or("");
        if x.is_empty() || x.len() > max || !x.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)) {
            return Err(format!("item {k}: letters, digits, - and _ (1 to {max})"));
        }
        Ok(x.to_string())
    };
    let text = |k: &str, max: usize| -> String { o.get(k).and_then(|x| x.as_str()).unwrap_or("").chars().filter(|c| !c.is_control()).take(max).collect() };
    let class = text("class", 16);
    let mut sounds = serde_json::Map::new();
    if let Some(m) = o.get("sounds").filter(|m| !m.is_null()) {
        for (action, list) in m.as_object().ok_or("item sounds maps an action to its .ogg files")?.iter().take(40) {
            let a = clean_name(action).filter(|a| a.len() <= 32).ok_or("item sounds: an action is a name")?;
            let files: Vec<serde_json::Value> = list.as_array().ok_or("item sounds: each action lists its files")?.iter().take(8)
                .map(|f| {
                    let (file, gain) = match f {
                        serde_json::Value::String(s) => (s.as_str(), 1.0),
                        x => (x.get("ogg").and_then(|g| g.as_str()).unwrap_or(""), x.get("gain").and_then(|g| g.as_f64()).unwrap_or(1.0)),
                    };
                    let n = sound_name(file).ok_or(format!("item sounds {a}: {file:?} is not <sha256>.ogg"))?;
                    Ok(serde_json::json!({ "ogg": n, "gain": if gain.is_finite() { gain.clamp(0.0, 2.0) } else { 1.0 } }))
                })
                .collect::<Result<_, String>>()?;
            if !files.is_empty() {
                sounds.insert(a, serde_json::json!(files));
            }
        }
    }
    let mut out = serde_json::json!({
        "serial": id("serial", 64)?, "def": id("def", 64)?, "name": text("name", 120), "kind": text("kind", 24),
        "class": if ["melee", "ranged", "shield"].contains(&class.as_str()) { class } else { String::new() },
        "edition": text("edition", 40), "credit": text("credit", 400), "sounds": sounds,
    });
    // Weapons v2: the definition's weapon part (fire modes, recoil, its effects) and version, and its sockets.
    if let Some(w) = o.get("weapon").filter(|w| w.is_object()) {
        let w = clean_weapon(w, 0)?;
        if serde_json::to_vec(&w).map(|b| b.len()).unwrap_or(usize::MAX) > 64 * 1024 {
            return Err("item weapon is too big".into());
        }
        out["weapon"] = w;
    }
    // A turret's part (store 0.119, kind turret): deploy, control (auto, manned), nodes, aim, fire, ammo or heat,
    // health, limits; the page puts it down, aims and fires it by these (turrets.js).
    if let Some(t) = o.get("turret").filter(|t| t.is_object()) {
        let t = clean_weapon(t, 0)?;
        if serde_json::to_vec(&t).map(|b| b.len()).unwrap_or(usize::MAX) > 32 * 1024 {
            return Err("item turret is too big".into());
        }
        out["turret"] = t;
    }
    // A vehicle's part (store vehicles v1, kind vehicle): physics, engine, gearbox, suspension, tyres, steering, brakes,
    // wheels and seats by node; the page drives it on its own rigid-body sim (vehicle.js, vehsim.js).
    if let Some(v) = o.get("vehicle").filter(|v| v.is_object()) {
        let v = clean_json(v, 0, 10)?;
        if serde_json::to_vec(&v).map(|b| b.len()).unwrap_or(usize::MAX) > 96 * 1024 {
            return Err("item vehicle is too big".into());
        }
        out["vehicle"] = v;
    }
    // A shield's block (store 0.111): what share of each kind of hit gets through, {retain: {melee, ballistic, blunt}}.
    if let Some(b) = o.get("block").filter(|b| b.is_object()) {
        let b = clean_weapon(b, 0)?;
        if serde_json::to_vec(&b).map(|x| x.len()).unwrap_or(usize::MAX) > 4 * 1024 {
            return Err("item block is too big".into());
        }
        out["block"] = b;
    }
    // Its handling clips (Weapons v2), stance-action -> {clip, loop, duration_s, events}: the agent's body plays them.
    if let Some(h) = o.get("handling").filter(|h| h.is_object()) {
        let h = clean_weapon(h, 0)?;
        if serde_json::to_vec(&h).map(|b| b.len()).unwrap_or(usize::MAX) > 64 * 1024 {
            return Err("item handling is too big".into());
        }
        out["handling"] = h;
    }
    // Its installed parts (store 0.99): each {socket, mount_node, serial, def, name, glb, mods}, the part's model put
    // at the gun's mount_node; and its skin, the textures of its top layer on the gun's materials.
    if let Some(a) = o.get("attachments").filter(|a| a.is_array()) {
        let a = clean_weapon(a, 0)?;
        if serde_json::to_vec(&a).map(|b| b.len()).unwrap_or(usize::MAX) > 16 * 1024 {
            return Err("item attachments is too big".into());
        }
        out["attachments"] = a;
    }
    if let Some(sk) = o.get("skin").filter(|x| x.is_object()) {
        out["skin"] = clean_skin(sk)?;
    }
    // Its worn accessories (a sword's scabbard and belt hanger on the hips): each {id, bone, glb, kind}, kept as sent.
    if let Some(a) = o.get("accessories").filter(|a| a.is_array()) {
        let a = clean_weapon(a, 0)?;
        if serde_json::to_vec(&a).map(|b| b.len()).unwrap_or(usize::MAX) > 16 * 1024 {
            return Err("item accessories is too big".into());
        }
        out["accessories"] = a;
    }
    // The store's effective stats (store 0.99: the weapon with its installed parts): numbers only.
    if let Some(m) = o.get("stats").and_then(|x| x.as_object()) {
        let st: serde_json::Map<String, serde_json::Value> = m.iter().take(32)
            .filter(|(k, _)| clean_name(k).as_deref() == Some(k.as_str()))
            .filter_map(|(k, x)| Some((k.clone(), serde_json::json!(x.as_f64().filter(|f| f.is_finite())?))))
            .collect();
        out["stats"] = serde_json::json!(st);
    }
    if let Some(n) = o.get("version").and_then(|x| x.as_u64()) {
        out["version"] = serde_json::json!(n.min(1_000_000));
    }
    // A gun part's own data (store 0.130.7, #3910 10434: components.attachment): fits [{class, socket}] by the host's
    // weapon.family, effects {laser, light} on its emitter node, ammo {on_hit} for rounds and cores.
    if let Some(a) = o.get("attachment").or_else(|| o.get("components").and_then(|c| c.get("attachment"))).filter(|a| a.is_object()) {
        let a = clean_json(a, 0, 8)?;
        if serde_json::to_vec(&a).map(|b| b.len()).unwrap_or(usize::MAX) > 16 * 1024 {
            return Err("item attachment is too big".into());
        }
        out["attachment"] = a;
    }
    if let Some(m) = o.get("sockets").and_then(|x| x.as_object()) {
        let sk: serde_json::Map<String, serde_json::Value> = m.iter().take(24)
            .filter_map(|(k, x)| Some((clean_name(k)?, serde_json::json!(x.as_str().filter(|t| t.len() <= 64 && t.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)))?))))
            .collect();
        out["sockets"] = serde_json::json!(sk);
        // Its mounts (store weapon mods, #3910 9566): a socket with no node of its own is a place in the gun's glTF
        // frame, {position, rotation (x, y, z, w), mount, length_m, follows, visible_with}: an installed part goes there.
        // Kept as `mounts` once read, so read again from there too (the stored file is read through here).
        let kept = o.get("mounts").and_then(|x| x.as_object()).cloned().unwrap_or_default();
        let mounts: serde_json::Map<String, serde_json::Value> = m.iter().chain(kept.iter()).take(48)
            .filter_map(|(k, x)| {
                let o = x.as_object()?;
                let nums = |key: &str, n: usize, max: f64| -> Option<Vec<f64>> {
                    let a = o.get(key)?.as_array()?;
                    let v: Vec<f64> = a.iter().filter_map(|f| f.as_f64().filter(|f| f.is_finite() && f.abs() <= max)).collect();
                    (a.len() == n && v.len() == n).then_some(v)
                };
                let word = |key: &str| o.get(key).and_then(|t| t.as_str()).filter(|t| t.len() <= 64 && t.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)));
                // rotation: a quaternion (x, y, z, w), or three angles in degrees (the store's docs allow both).
                let rot = nums("rotation", 4, 1.0001).or_else(|| nums("rotation", 3, 360.0)).unwrap_or(vec![0.0, 0.0, 0.0, 1.0]);
                let mut one = serde_json::json!({ "position": nums("position", 3, 10.0)?, "rotation": rot });
                // covers: the gun's own nodes hidden while a part is on (its iron sight under a scope).
                if let Some(c) = o.get("covers").and_then(|c| c.as_array()) {
                    let c: Vec<&str> = c.iter().take(8).filter_map(|t| t.as_str()).filter(|t| t.len() <= 64 && t.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))).collect();
                    if !c.is_empty() { one["covers"] = serde_json::json!(c); }
                }
                for key in ["mount", "follows", "visible_with", "node"] {
                    if let Some(t) = word(key) { one[key] = serde_json::json!(t); }
                }
                if let Some(l) = o.get("length_m").and_then(|f| f.as_f64()).filter(|f| f.is_finite() && (0.0..=2.0).contains(f)) { one["length_m"] = serde_json::json!(l); }
                Some((clean_name(k)?, one))
            })
            .collect();
        if !mounts.is_empty() {
            out["mounts"] = serde_json::json!(mounts);
        }
    }
    Ok(out)
}

fn vec3(v: &serde_json::Value, what: &str) -> Result<serde_json::Value, String> {
    let a = v.as_array().filter(|a| a.len() == 3).ok_or(format!("{what} is three numbers"))?;
    let mut out = vec![];
    for x in a {
        let f = x.as_f64().filter(|f| f.is_finite() && f.abs() <= 1000.0).ok_or(format!("{what} is three numbers"))?;
        out.push(serde_json::json!(f));
    }
    Ok(serde_json::Value::Array(out))
}

/// One placement: bone, position (metres), rotation (degrees, XYZ), scale. Missing fields take the
/// prop's defaults, so a clip entry may be as small as {}.
fn placement(v: &serde_json::Value, base: Option<&serde_json::Map<String, serde_json::Value>>, what: &str) -> Result<serde_json::Value, String> {
    let o = v.as_object().ok_or(format!("{what} is an object"))?;
    let pick = |k: &str| o.get(k).or_else(|| base.and_then(|b| b.get(k)));
    let bone = pick("bone").map(|b| b.as_str().map(String::from).ok_or(format!("{what}: bone is a name"))).transpose()?.unwrap_or_else(|| "rightHand".into());
    if !PROP_BONES.contains(&bone.as_str()) {
        return Err(format!("{what}: bone {bone:?} is not one of {PROP_BONES:?}"));
    }
    let position = pick("position").map(|p| vec3(p, &format!("{what}: position"))).transpose()?.unwrap_or(serde_json::json!([0.0, 0.0, 0.0]));
    let rotation = pick("rotation").map(|p| vec3(p, &format!("{what}: rotation"))).transpose()?.unwrap_or(serde_json::json!([0.0, 0.0, 0.0]));
    let scale = pick("scale").map(|x| x.as_f64().filter(|f| *f > 0.001 && *f <= 100.0).ok_or(format!("{what}: scale is a number above 0"))).transpose()?.unwrap_or(1.0);
    // scale_with: "body": the placement was made on a body whose hips stand ref_hips metres above the
    // floor (T-pose); on another body, position and size scale by its own hip height over that.
    let with_body = match pick("scale_with").map(|v| v.as_str()) {
        None => false,
        Some(Some("body")) => true,
        Some(_) => return Err(format!("{what}: scale_with is \"body\"")),
    };
    let mut out = serde_json::json!({ "bone": bone, "position": position, "rotation": rotation, "scale": scale });
    if with_body {
        let r = pick("ref_hips").and_then(|x| x.as_f64()).filter(|f| *f > 0.1 && *f < 5.0).ok_or(format!("{what}: scale_with body needs ref_hips, the hip height in metres of the body it was made on"))?;
        out["scale_with"] = serde_json::json!("body");
        out["ref_hips"] = serde_json::json!(r);
    }
    // when: "performance": shown only in a performance video (the mic with a talk loop). Unknown
    // values are refused, so a new condition is never silently ignored.
    match pick("when").map(|v| v.as_str()) {
        None => {}
        Some(Some("performance")) => out["when"] = serde_json::json!("performance"),
        Some(_) => return Err(format!("{what}: when is \"performance\"")),
    }
    // show: [on, off] seconds into the clip; the prop shows only in that window.
    if let Some(v) = pick("show") {
        let a = v.as_array().filter(|a| a.len() == 2).ok_or(format!("{what}: show is [on, off] in seconds"))?;
        let on = a[0].as_f64().filter(|f| f.is_finite() && *f >= 0.0 && *f <= 3600.0).ok_or(format!("{what}: show is [on, off] in seconds"))?;
        let off = a[1].as_f64().filter(|f| f.is_finite() && *f > on && *f <= 3600.0).ok_or(format!("{what}: show is [on, off], off after on"))?;
        out["show"] = serde_json::json!([on, off]);
    }
    // file: this placement wears another build of the prop (a Santa hat made per hair family), a .glb
    // sent beside the prop's own as ?file=. Only the placement's own key: the prop's default `file` in a
    // pack's attach.json names its main .glb, not a build.
    if let Some(v) = o.get("file") {
        let f = v.as_str().and_then(build_name).ok_or(format!("{what}: file names a .glb"))?;
        out["file"] = serde_json::json!(f);
    }
    // The prop's own glTF animation: prop_loop loops while it shows; prop_anim plays once at each `at` time.
    // Bots & Borgs writes a loop as its bare name ("prop_loop": "storm", the thundercloud) or as {name}.
    let anim_name = |v: &serde_json::Value, key: &str| -> Result<String, String> {
        v.as_str().or_else(|| v.get("name").and_then(|n| n.as_str())).filter(|n| !n.is_empty() && n.len() <= 128).map(String::from).ok_or(format!("{what}: {key} needs a name"))
    };
    if let Some(v) = pick("prop_loop") {
        out["prop_loop"] = serde_json::json!({ "name": anim_name(v, "prop_loop")? });
    }
    if let Some(v) = pick("prop_anim") {
        let name = anim_name(v, "prop_anim")?;
        let mut times = vec![];
        for t in v.get("at").and_then(|a| a.as_array()).ok_or(format!("{what}: prop_anim needs at, a list of seconds"))? {
            times.push(t.as_f64().filter(|f| f.is_finite() && *f >= 0.0 && *f <= 3600.0).ok_or(format!("{what}: prop_anim at is seconds"))?);
        }
        if times.is_empty() || times.len() > 64 {
            return Err(format!("{what}: prop_anim at lists 1 to 64 times"));
        }
        out["prop_anim"] = serde_json::json!({ "name": name, "at": times });
    }
    // fire_at: a weapon clip's fire events, seconds into the clip (store handling, an auto clip's each round).
    if let Some(v) = o.get("fire_at") {
        let a = v.as_array().filter(|a| !a.is_empty() && a.len() <= 64).ok_or(format!("{what}: fire_at lists 1 to 64 times"))?;
        let t: Vec<f64> = a.iter().map(|x| x.as_f64().filter(|f| f.is_finite() && *f >= 0.0 && *f <= 3600.0)).collect::<Option<_>>().ok_or(format!("{what}: fire_at is seconds"))?;
        out["fire_at"] = serde_json::json!(t);
    }
    // load_at: a tube-fed gun's shell clips (#3910 9357), when each shell goes in, seconds into the clip. (Left out
    // here until 0.4.260: the page never got the times the plugin sent.)
    if let Some(v) = o.get("load_at") {
        let a = v.as_array().filter(|a| !a.is_empty() && a.len() <= 16).ok_or(format!("{what}: load_at lists 1 to 16 times"))?;
        let t: Vec<f64> = a.iter().map(|x| x.as_f64().filter(|f| f.is_finite() && *f >= 0.0 && *f <= 3600.0)).collect::<Option<_>>().ok_or(format!("{what}: load_at is seconds"))?;
        out["load_at"] = serde_json::json!(t);
    }
    // model: the clip's own fitted gun file, when it is not the body's (#3910 9372: the MAC-10's SMG hold, stock out).
    if let Some(v) = o.get("model") {
        let m = v.as_str().filter(|m| m.len() == 68 && m.ends_with(".glb") && m[..64].chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)))
            .ok_or(format!("{what}: model is <sha256>.glb"))?;
        out["model"] = serde_json::json!(m);
    }
    // mech: a fitted weapon clip's mechanics (store 0.103: its moving nodes, the parts it hides, its magazines on their
    // tracks). The page reads only the numbers and names it knows; kept whole when small.
    if let Some(v) = o.get("mech") {
        out["mech"] = small_object(v, 64 * 1024).ok_or(format!("{what}: mech is an object of at most 64 KB"))?;
    }
    // back_bone (+ back_position): a backpack weapon's tank on the back (Bots & Borgs llms.txt, Playing a weapon >
    // Backpack flamethrower): the tank node goes on that bone (upperChest, else chest), its "back" socket at
    // back_position metres from it. The wand stays under `bone`.
    if let Some(v) = o.get("back_bone") {
        let b = v.as_str().filter(|b| ["upperChest", "chest", "spine"].contains(b)).ok_or(format!("{what}: back_bone is upperChest, chest or spine"))?;
        out["back_bone"] = serde_json::json!(b);
        out["back_position"] = match o.get("back_position") {
            Some(p) => vec3(p, &format!("{what}: back_position"))?,
            None => serde_json::json!([0.0, -0.06, -0.18]),
        };
    }
    Ok(out)
}

/// A JSON object kept as it is, when it is one and its text is at most `max` bytes.
fn small_object(v: &serde_json::Value, max: usize) -> Option<serde_json::Value> {
    (v.is_object() && serde_json::to_string(v).map(|t| t.len() <= max).unwrap_or(false)).then(|| v.clone())
}

/// What a clip's playback_requires may name that the page meets: body_sha256 is the body it was made for, already
/// the fit's own key. bnb_body_joint_deltas is not done yet.
const PLAYBACK_SUPPORTS: &[&str] = &["body_sha256"];

fn placements(v: Option<&serde_json::Value>, base: &serde_json::Map<String, serde_json::Value>, what: &str, skipped: &mut Vec<String>) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let mut out = serde_json::Map::new();
    let Some(v) = v else { return Ok(out) };
    let m = v.as_object().ok_or(format!("{what} maps clip names to placements"))?;
    for (k, p) in m {
        let n = clean_name(k).ok_or(format!("{what}: a clip needs a name"))?;
        // Bots & Borgs props 1 gives a clip a standard and a broad placement: the page plays the
        // standard version of a clip, so that one is used; broad rides along for a broad body later.
        // A placement of its own (bone, position...) wins: that is also how a saved attach reads back.
        let own = ["bone", "position", "rotation", "scale"].iter().any(|k| p.get(*k).is_some());
        let main = if own { p } else { p.get("standard").or_else(|| p.get("broad")).unwrap_or(p) };
        // playback_requires (#4784 946): a clip made for what the page must do to play it right (the store's
        // bnb_body_joint_deltas moves a hood joint clear of the stock). One needing something this page does not
        // do is left out: the body keeps its other clips (the seated talk) rather than one drawn wrong.
        if let Some(r) = [p, main].iter().find_map(|x| x.get("playback_requires")).and_then(|r| r.as_object()) {
            if let Some(need) = r.keys().find(|k| !PLAYBACK_SUPPORTS.contains(&k.as_str())) {
                eprintln!("store: clip {n} left out: it needs {need}, which the page does not do");
                skipped.push(n);
                continue;
            }
        }
        let mut one = placement(main, Some(base), &format!("{what} {n}"))?;
        if let Some(b) = p.get("broad") {
            one["broad"] = placement(b, Some(base), &format!("{what} {n} broad"))?;
        }
        out.insert(n.clone(), one);
    }
    Ok(out)
}

/// attach.json, checked and filled in: {bone, position, rotation, scale, clips: {clip: placement},
/// fits: {vrm sha256: {clips: {...}}}}. At least one clip, or the prop would never show.
pub fn parse_attach(text: &str) -> Result<serde_json::Value, String> {
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("attach.json is not JSON: {e}"))?;
    let o = v.as_object().ok_or("attach.json is an object")?;
    // A backpack's clips are its stow and retrieve moves (#4784 705: clips.stow.<class>.<hand>, clips.retrieve...,
    // clips.unsupported), not placements: they go to pack_moves; the store may also send pack_moves itself.
    let pack_shape = o.get("clips").and_then(|c| c.as_object()).is_some_and(|c| c.contains_key("stow") || c.contains_key("retrieve"));
    let pack_moves = parse_pack_moves(o.get("pack_moves").or(if pack_shape { o.get("clips") } else { None }));
    let clips = placements(if pack_shape { None } else { o.get("clips") }, o, "clips", &mut vec![])?;
    // No clips is allowed only for a prop that is held or worn (keep_on): it shows once given, or in your VR hand;
    // or one that is the owner's own to hold (grabbable, or with optics: the range finder, BnB #3910 9302).
    // A turret (store 0.119) is put down by him, not held, and a vehicle is driven: neither needs a clip.
    let own = o.get("optics").is_some_and(|x| x.is_object()) || o.get("grabbable").and_then(|g| g.as_bool()) == Some(true)
        || matches!(o.get("item").and_then(|i| i.get("kind")).and_then(|k| k.as_str()), Some("turret" | "vehicle"));
    if clips.is_empty() && o.get("keep_on").is_none_or(|k| k.is_null()) && !own {
        return Err("attach.json names no clips and no keep_on: a prop shows only while a clip it lists plays".into());
    }
    let mut fits = serde_json::Map::new();
    if let Some(f) = o.get("fits") {
        for (hash, fit) in f.as_object().ok_or("fits maps a VRM's sha256 to its own clips")? {
            let h = hash.to_ascii_lowercase();
            if h.len() != 64 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(format!("fits: {hash:?} is not a sha256"));
            }
            // A body the store says this prop does not fit: `unsupported` (true, or {clips, reason}), with or
            // without clips of its own. Keyed by the body's sha256, so it holds for a lent model too (no store body).
            let mut skipped = vec![];
            let c = match fit.get("clips") {
                None | Some(serde_json::Value::Null) if fit.get("unsupported").is_some() => serde_json::Map::new(),
                cl => placements(cl, o, &format!("fits {}", &h[..8]), &mut skipped)?,
            };
            let mut entry = serde_json::json!({ "clips": c });
            // weapon: this body's fitted weapon (store 0.103): its model, the mesh parts a clip hides, its mechanisms.
            if let Some(w) = fit.get("weapon").filter(|w| !w.is_null()) {
                entry["weapon"] = small_object(w, 128 * 1024).ok_or(format!("fits {}: weapon is an object of at most 128 KB", &h[..8]))?;
            }
            // models: the same for each other gun file its clips name (`model` on a clip): <sha256>.glb -> {regions, mechanisms}.
            if let Some(m) = fit.get("models").filter(|m| !m.is_null()) {
                entry["models"] = small_object(m, 256 * 1024).ok_or(format!("fits {}: models is an object of at most 256 KB", &h[..8]))?;
            }
            match fit.get("unsupported") {
                None | Some(serde_json::Value::Null) | Some(serde_json::Value::Bool(false)) => {}
                Some(serde_json::Value::Bool(true)) => entry["unsupported"] = serde_json::json!({ "clips": [], "reason": "" }),
                Some(u) => {
                    let clips: Vec<String> = match u.get("clips") {
                        None | Some(serde_json::Value::Null) => vec![],
                        Some(cl) => cl.as_array().ok_or("fits: unsupported clips is a list")?
                            .iter().map(|c| c.as_str().and_then(clean_name).ok_or("fits: an unsupported clip is a name")).collect::<Result<_, _>>()?,
                    };
                    let reason: String = u.get("reason").and_then(|r| r.as_str()).unwrap_or("").chars().take(300).collect();
                    entry["unsupported"] = serde_json::json!({ "clips": clips, "reason": reason });
                }
            }
            // A clip left out for what it needs (#4784 946) is unsupported on this body, so the page never picks it by
            // name (its gun would be hidden): added to the body's own list, unless that list already means every clip.
            if !skipped.is_empty() {
                match entry.get_mut("unsupported").and_then(|u| u.get_mut("clips")).and_then(|c| c.as_array_mut()) {
                    Some(c) if c.is_empty() => {}
                    Some(c) => c.extend(skipped.into_iter().map(serde_json::Value::from)),
                    None => entry["unsupported"] = serde_json::json!({ "clips": skipped, "reason": "needs what the page does not do yet" }),
                }
            }
            fits.insert(h, entry);
        }
    }
    // unsupported_on (Bots & Borgs): [{bodies: [store body], clips: [clip] (none = every clip), reason}]:
    // on those bodies the prop stays off for those clips, since it does not fit them.
    let mut unsupported = vec![];
    // `unsupported` is how a saved attach.json reads back.
    if let Some(u) = o.get("unsupported_on").or_else(|| o.get("unsupported")) {
        for e in u.as_array().ok_or("unsupported_on is a list")? {
            let bodies: Vec<String> = e.get("bodies").and_then(|b| b.as_array()).ok_or("unsupported_on: each entry names its bodies")?
                .iter().map(|b| b.as_str().and_then(store_body).ok_or("unsupported_on: a body is a store body name")).collect::<Result<_, _>>()?;
            if bodies.is_empty() {
                return Err("unsupported_on: each entry names its bodies".into());
            }
            let clips: Vec<String> = match e.get("clips") {
                None | Some(serde_json::Value::Null) => vec![],
                Some(c) => c.as_array().ok_or("unsupported_on: clips is a list")?
                    .iter().map(|c| c.as_str().and_then(clean_name).ok_or("unsupported_on: a clip is a name")).collect::<Result<_, _>>()?,
            };
            let reason: String = e.get("reason").and_then(|r| r.as_str()).unwrap_or("").chars().take(300).collect();
            unsupported.push(serde_json::json!({ "bodies": bodies, "clips": clips, "reason": reason }));
        }
    }
    // families (Bots & Borgs): {name: {bodies: [store body], bone, position, rotation, file}}: where the prop sits on
    // those bodies, and the build of it they wear, whatever the clip.
    let mut families = serde_json::Map::new();
    if let Some(f) = o.get("families").filter(|f| !f.is_null()) {
        for (name, seat) in f.as_object().ok_or("families maps a name to a seat")? {
            let bodies: Vec<String> = seat.get("bodies").and_then(|b| b.as_array()).filter(|b| !b.is_empty()).ok_or(format!("families {name}: names its bodies"))?
                .iter().map(|b| b.as_str().and_then(store_body).ok_or(format!("families {name}: a body is a store body name"))).collect::<Result<_, _>>()?;
            let mut one = placement(seat, None, &format!("families {name}"))?;
            one["bodies"] = serde_json::json!(bodies);
            families.insert(name.chars().take(64).collect(), one);
        }
    }
    // keep_on (Bots & Borgs 0.88): how the prop is worn once put on, whatever plays: {slot, placements: {standard,
    // broad?}, put_on?, take_off?} (put_on/take_off may also sit in the placement, as the store sends them).
    let mut keep_on = serde_json::Value::Null;
    if let Some(k) = o.get("keep_on").filter(|k| !k.is_null()) {
        let pl = k.get("placements").or_else(|| k.get("placement")).ok_or("keep_on needs placements")?;
        let main = pl.get("standard").or_else(|| pl.get("broad")).unwrap_or(pl);
        let mut out = serde_json::json!({ "placement": placement(main, None, "keep_on")? });
        if let Some(b) = pl.get("broad").filter(|_| pl.get("standard").is_some()) {
            out["broad"] = placement(b, None, "keep_on broad")?;
        }
        let slot = k.get("slot").and_then(|x| x.as_str()).unwrap_or("");
        if ["head", "hand_right", "hand_left", "body", "back"].contains(&slot) {
            out["slot"] = serde_json::json!(slot);
        }
        for f in ["put_on", "take_off"] {
            if let Some(c) = k.get(f).or_else(|| main.get(f)).and_then(|x| x.as_str()).and_then(clean_name) {
                out[f] = serde_json::json!(c);
            }
        }
        keep_on = out;
    }
    // stand_in: "seat" | "table": furniture a clip brings for open ground, dropped where a room's own seat is used.
    let stand_in = o.get("stand_in").and_then(|x| x.as_str()).filter(|x| ["seat", "table"].contains(x)).map(|x| serde_json::json!(x)).unwrap_or(serde_json::Value::Null);
    let item = match o.get("item").filter(|i| !i.is_null()) {
        Some(i) => parse_item(i)?,
        None => serde_json::Value::Null,
    };
    let season = parse_season(o.get("season"));
    Ok(serde_json::json!({ "clips": clips, "fits": fits, "unsupported": unsupported, "families": families, "keep_on": keep_on, "stand_in": stand_in, "item": item, "season": season,
        "spring": parse_spring(o.get("spring")), "hit": parse_hit(o.get("hit")), "optics": parse_optics(o.get("optics")),
        "stow_points": by_base(o.get("stow_points")), "hair_collider": by_base(o.get("hair_collider")),
        "capacity": parse_capacity(o.get("capacity")), "stow": parse_stow(o.get("stow")), "pack_moves": pack_moves }))
}

/// A backpack's stow and retrieve moves (#4784 705): {stow|retrieve: {<class>: {<hand>: {clip, duration_s, release|grab}}},
/// unsupported: {<base>: [class]}}. Each move kept with a clean clip name and its times; anything else dropped.
fn parse_pack_moves(v: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(v) = v.and_then(|x| x.as_object()) else { return serde_json::Value::Null };
    let mut out = serde_json::Map::new();
    for (kind, at) in [("stow", "release"), ("retrieve", "grab")] {
        let mut classes = serde_json::Map::new();
        for (cls, hands) in v.get(kind).and_then(|x| x.as_object()).into_iter().flatten().take(16) {
            let Some(cls) = node_name(&serde_json::json!(cls)) else { continue };
            let mut hs = serde_json::Map::new();
            for (hand, m) in hands.as_object().into_iter().flatten() {
                if !["right", "left", "crouch_right", "crouch_left"].contains(&hand.as_str()) { continue; }
                let Some(clip) = m["clip"].as_str().and_then(clean_name) else { continue };
                let d = finite(&m["duration_s"], 0.05, 30.0).unwrap_or(1.2);
                let t = finite(&m[at], 0.0, 30.0).unwrap_or(d / 2.0).min(d);
                hs.insert(hand.clone(), serde_json::json!({ "clip": clip, "duration_s": d, at: t }));
            }
            if !hs.is_empty() { classes.insert(cls, serde_json::Value::Object(hs)); }
        }
        if !classes.is_empty() { out.insert(kind.into(), serde_json::Value::Object(classes)); }
    }
    let uns: serde_json::Map<String, serde_json::Value> = v.get("unsupported").and_then(|x| x.as_object()).into_iter().flatten().take(16)
        .filter_map(|(b, l)| Some((node_name(&serde_json::json!(b))?, serde_json::json!(l.as_array()?.iter().filter_map(node_name).take(16).collect::<Vec<_>>())))).collect();
    if !uns.is_empty() { out.insert("unsupported".into(), serde_json::Value::Object(uns)); }
    if out.is_empty() { serde_json::Value::Null } else { serde_json::Value::Object(out) }
}

/// A backpack's per-base data as the store sends it (#4784 698: stow_points, hair_collider; {<base>: {...}}): kept
/// when it is an object of objects and small, else dropped (never the prop with it).
fn by_base(v: Option<&serde_json::Value>) -> serde_json::Value {
    match v {
        Some(x) if x.as_object().is_some_and(|m| !m.is_empty() && m.len() <= 16 && m.values().all(|b| b.is_object())) && x.to_string().len() <= 32_000 => x.clone(),
        _ => serde_json::Value::Null,
    }
}

/// A backpack's capacity: {point: count}, 0..=16 each.
fn parse_capacity(v: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(m) = v.and_then(|x| x.as_object()) else { return serde_json::Value::Null };
    let out: serde_json::Map<String, serde_json::Value> = m.iter().filter_map(|(k, n)| Some((node_name(&serde_json::json!(k))?, serde_json::json!(n.as_u64()?.min(16))))).take(16).collect();
    if out.is_empty() { serde_json::Value::Null } else { serde_json::Value::Object(out) }
}

/// A stowable item's stow (#4784 698): {fits: [points], offset: {<base>: {position, rotation}}, size_m: {<base>: [x,y,z]}}.
fn parse_stow(v: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(v) = v.filter(|v| v.is_object()) else { return serde_json::Value::Null };
    let fits: Vec<String> = v["fits"].as_array().map(|a| a.iter().filter_map(node_name).take(16).collect()).unwrap_or_default();
    if fits.is_empty() { return serde_json::Value::Null; }
    // clip_class (#4784 703): which of the pack's stow/retrieve move sets this item uses (pistol, longgun, sword, ...).
    let class = v.get("clip_class").and_then(node_name).map(serde_json::Value::String).unwrap_or(serde_json::Value::Null);
    serde_json::json!({ "fits": fits, "clip_class": class, "offset": by_base(v.get("offset")), "size_m": v.get("size_m").filter(|x| x.is_object() && x.to_string().len() <= 4000).cloned().unwrap_or(serde_json::Value::Null) })
}

/// A node name as a prop's spring or break names it (a trailing * matches a prefix).
fn node_name(v: &serde_json::Value) -> Option<String> {
    v.as_str().filter(|n| (1..=64).contains(&n.chars().count()) && !n.chars().any(char::is_control)).map(String::from)
}

fn finite(v: &serde_json::Value, lo: f64, hi: f64) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite() && (lo..=hi).contains(x))
}

/// spring: a chain of joints that swing (a balloon's string, BnB #4784 659): {chain: [joint names, root first],
/// stiffness, drag, gravity: [x, y, z], radius}. Anything else: none.
fn parse_spring(v: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(v) = v.filter(|v| v.is_object()) else { return serde_json::Value::Null };
    let chain: Vec<String> = v["chain"].as_array().map(|a| a.iter().filter_map(node_name).take(64).collect()).unwrap_or_default();
    if chain.len() < 2 { return serde_json::Value::Null; }
    let g: Vec<f64> = v["gravity"].as_array().map(|a| a.iter().filter_map(|x| finite(x, -50.0, 50.0)).collect()).unwrap_or_default();
    serde_json::json!({ "chain": chain, "stiffness": finite(&v["stiffness"], 0.0, 10.0).unwrap_or(0.5), "drag": finite(&v["drag"], 0.0, 1.0).unwrap_or(0.4),
        "gravity": if g.len() == 3 { g } else { vec![0.0, -1.0, 0.0] }, "radius": finite(&v["radius"], 0.0, 1.0).unwrap_or(0.0) })
}

/// optics: a prop looked through (binoculars, a range finder; BnB #3910 9302): {eye_node, ray_node, zoom: [4, 8, 16],
/// range_m}. The nodes are names in its model; zooms 1 to 64, at most 8; the range 10 m to 20 km.
fn parse_optics(v: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(v) = v.filter(|v| v.is_object()) else { return serde_json::Value::Null };
    let zoom: Vec<f64> = v["zoom"].as_array().map(|a| a.iter().filter_map(|z| z.as_f64()).filter(|z| (1.0..=64.0).contains(z)).take(8).collect()).unwrap_or_default();
    let mut out = serde_json::json!({ "zoom": if zoom.is_empty() { vec![4.0, 8.0, 16.0] } else { zoom }, "range_m": v["range_m"].as_f64().unwrap_or(2000.0).clamp(10.0, 20000.0) });
    for f in ["eye_node", "ray_node"] {
        if let Some(n) = node_name(&v[f]) { out[f] = serde_json::json!(n); }
    }
    out
}

/// hit: a prop a shot breaks (a balloon pops, BnB #4784 659): {hp, on_break: {hide: [names], effect, sound, drop}}.
fn parse_hit(v: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(v) = v.filter(|v| v.is_object()) else { return serde_json::Value::Null };
    let b = &v["on_break"];
    let hide: Vec<String> = b["hide"].as_array().map(|a| a.iter().filter_map(node_name).take(32).collect()).unwrap_or_default();
    let word = |x: &serde_json::Value, n: usize| x.as_str().filter(|t| (1..=n).contains(&t.chars().count()) && t.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))).map(String::from);
    serde_json::json!({ "hp": finite(&v["hp"], 0.0, 10000.0).unwrap_or(1.0),
        "on_break": { "hide": hide, "effect": word(&b["effect"], 20), "sound": word(&b["sound"], 120), "drop": node_name(&b["drop"]) } })
}

/// A prop's season (Bots & Borgs llms.txt "Seasonal items": {from, to} as "MM-DD", UTC, a season may wrap the new
/// year), kept as the store gave it: the agent uses such a prop on its own only in season. One that does not read
/// is dropped, never the prop with it.
fn parse_season(v: Option<&serde_json::Value>) -> serde_json::Value {
    let md = |k: &str| {
        let t = v?.get(k)?.as_str()?;
        let b = t.as_bytes();
        let ok = b.len() == 5 && b[2] == b'-' && t[..2].parse::<u8>().is_ok_and(|m| (1..=12).contains(&m)) && t[3..].parse::<u8>().is_ok_and(|d| (1..=31).contains(&d));
        ok.then(|| t.to_string())
    };
    match (md("from"), md("to")) {
        (Some(f), Some(t)) => serde_json::json!({ "from": f, "to": t }),
        _ => serde_json::Value::Null,
    }
}

/// A prop that is furniture (a seat or a table a clip stands on the ground), never worn: its store stand_in,
/// or by name, unless the store gives it a way to be worn (keep_on).
pub fn furniture(p: &serde_json::Value) -> bool {
    p["keep_on"].is_null() && (!p["stand_in"].is_null() || p["name"].as_str().is_some_and(|n| matches!(n, "chair" | "stool" | "seat" | "desk" | "table" | "bench" | "sofa")))
}

/// Store a prop's model (a .glb, not an avatar or a clip) or its attach.json, told apart by content.
/// The same name replaces it. Returns the name and which part came.
#[cfg(test)]
pub fn receive_prop(dir: &std::path::Path, name: &str, body: &mut dyn Read) -> Result<(String, &'static str), String> {
    receive_prop_build(dir, name, None, body)
}

/// The same, with `file`: another build of the prop's model (only a .glb), worn by a placement that names it.
pub fn receive_prop_build(dir: &std::path::Path, name: &str, file: Option<&str>, body: &mut dyn Read) -> Result<(String, &'static str), String> {
    let name = prop_name(name).ok_or("the prop needs a name")?;
    // A weapon's effect model (?file=<sha256>.glb): glTF bytes whose sha256 is their name, kept as <name>~<sha>.fx
    // (not a build of the prop: builds are <name>~<file>.glb).
    if let Some(fx) = file.and_then(fx_name) {
        let folder = dir.join("props");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let mut data = Vec::new();
        body.take(MAX_FX + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
        if data.len() as u64 > MAX_FX {
            return Err(format!("an effect model is at most {} MB", MAX_FX / 1024 / 1024));
        }
        if !data.starts_with(b"glTF") {
            return Err("an effect model is a glTF model (.glb)".into());
        }
        use sha2::Digest;
        if format!("{:x}.glb", sha2::Sha256::digest(&data)) != fx {
            return Err("the effect model's sha256 is not its name".into());
        }
        let tmp = folder.join(format!("{}.part", random_hex(6)?));
        std::fs::write(&tmp, &data).map_err(|e| e.to_string())?;
        let text = glb_json(&tmp).map_err(|_| "that is not a glTF model (.glb)".to_string());
        if !matches!(&text, Ok(t) if !t.contains("VRMC_vrm") && !t.contains("\"VRM\"")) {
            let _ = std::fs::remove_file(&tmp);
            return Err("an effect model is a plain glTF model".into());
        }
        let h = fx.trim_end_matches(".glb");
        std::fs::rename(&tmp, folder.join(format!("{name}~{h}.fx"))).map_err(|e| e.to_string())?;
        return Ok((name, "fx"));
    }
    // A skin's texture (?file=<sha256>.png|jpg|webp): image bytes of that kind whose sha256 is their name.
    if let Some(tx) = file.and_then(tex_name) {
        let folder = dir.join("props");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let mut data = Vec::new();
        body.take(MAX_TEX + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
        if data.len() as u64 > MAX_TEX {
            return Err(format!("a skin texture is at most {} MB", MAX_TEX / 1024 / 1024));
        }
        let kind_ok = match tx.rsplit_once('.').map(|x| x.1) {
            Some("png") => data.starts_with(b"\x89PNG\r\n\x1a\n"),
            Some("jpg") => data.starts_with(&[0xFF, 0xD8, 0xFF]),
            Some("webp") => data.len() > 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP",
            _ => false,
        };
        if !kind_ok {
            return Err("a skin texture is a PNG, JPEG or WebP image, as its name says".into());
        }
        use sha2::Digest;
        if format!("{:x}", sha2::Sha256::digest(&data)) != tx.rsplit_once('.').map(|x| x.0).unwrap_or_default() {
            return Err("the texture's sha256 is not its name".into());
        }
        let tmp = folder.join(format!("{}.part", random_hex(6)?));
        std::fs::write(&tmp, &data).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, folder.join(format!("{name}~{tx}.tex"))).map_err(|e| e.to_string())?;
        return Ok((name, "texture"));
    }
    // An item's sound (?file=<sha256>.ogg): Ogg bytes whose sha256 is their name.
    if let Some(snd) = file.and_then(sound_name) {
        let folder = dir.join("props");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let mut data = Vec::new();
        body.take(MAX_SOUND + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
        if data.len() as u64 > MAX_SOUND {
            return Err(format!("a sound is at most {} MB", MAX_SOUND / 1024 / 1024));
        }
        if !data.starts_with(b"OggS") {
            return Err("a sound is an Ogg file (.ogg)".into());
        }
        use sha2::Digest;
        if format!("{:x}.ogg", sha2::Sha256::digest(&data)) != snd {
            return Err("the sound's sha256 is not its name".into());
        }
        let tmp = folder.join(format!("{}.part", random_hex(6)?));
        std::fs::write(&tmp, &data).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, folder.join(format!("{name}~{snd}"))).map_err(|e| e.to_string())?;
        return Ok((name, "sound"));
    }
    let build = file.map(|f| build_name(f).ok_or("file names a .glb, or an item's <sha256>.ogg")).transpose()?;
    let folder = dir.join("props");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    body.take(MAX_PROP + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_PROP {
        return Err(format!("the prop is over {} MB", MAX_PROP / 1024 / 1024));
    }
    let tmp = folder.join(format!("{}.part", random_hex(6)?));
    let (part, file) = if data.starts_with(b"glTF") {
        std::fs::write(&tmp, &data).map_err(|e| e.to_string())?;
        let text = glb_json(&tmp).map_err(|_| "that is not a glTF model (.glb)".to_string());
        let bad = match text {
            Err(e) => Some(e),
            Ok(t) if t.contains("VRMC_vrm_animation") => Some("that is a motion clip: upload it to /agent/v1/animations".into()),
            Ok(t) if t.contains("\"VRMC_vrm\"") || t.contains("\"VRM\"") => Some("that is an avatar: upload it to /agent/v1/avatars".into()),
            Ok(_) => None,
        };
        if let Some(e) = bad {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        match &build {
            Some(b) => ("build", build_file(&name, b)),
            None => ("model", format!("{name}.glb")),
        }
    } else {
        if build.is_some() {
            return Err("a build (?file=) is a .glb model; the attach.json goes without it".into());
        }
        if data.len() as u64 > MAX_ATTACH {
            return Err("attach.json is too big".into());
        }
        let text = String::from_utf8(data).map_err(|_| "a prop is a .glb model or its attach.json".to_string())?;
        if !text.trim_start().starts_with('{') {
            return Err("a prop is a .glb model or its attach.json".into());
        }
        let v = parse_attach(&text)?;
        std::fs::write(&tmp, serde_json::to_vec(&v).unwrap_or_default()).map_err(|e| e.to_string())?;
        ("attach", format!("{name}.json"))
    };
    std::fs::rename(&tmp, folder.join(file)).map_err(|e| e.to_string())?;
    Ok((name, part))
}

pub fn prop_model(dir: &std::path::Path, name: &str) -> Option<PathBuf> {
    (clean_name(name).as_deref() == Some(name)).then(|| dir.join("props").join(format!("{name}.glb"))).filter(|p| p.exists())
}

pub fn prop_build(dir: &std::path::Path, name: &str, file: &str) -> Option<PathBuf> {
    (clean_name(name).as_deref() == Some(name) && build_name(file).as_deref() == Some(file))
        .then(|| dir.join("props").join(build_file(name, file)))
        .filter(|p| p.exists())
}

pub fn prop_fx(dir: &std::path::Path, name: &str, file: &str) -> Option<PathBuf> {
    (clean_name(name).as_deref() == Some(name) && fx_name(file).as_deref() == Some(file))
        .then(|| dir.join("props").join(format!("{name}~{}.fx", file.trim_end_matches(".glb"))))
        .filter(|p| p.exists())
}

pub fn prop_tex(dir: &std::path::Path, name: &str, file: &str) -> Option<PathBuf> {
    (clean_name(name).as_deref() == Some(name) && tex_name(file).as_deref() == Some(file))
        .then(|| dir.join("props").join(format!("{name}~{file}.tex")))
        .filter(|p| p.exists())
}

pub fn prop_sound(dir: &std::path::Path, name: &str, file: &str) -> Option<PathBuf> {
    (clean_name(name).as_deref() == Some(name) && sound_name(file).as_deref() == Some(file))
        .then(|| dir.join("props").join(format!("{name}~{file}")))
        .filter(|p| p.exists())
}

/// The props the page can use: both parts there and the attach still valid. `rev` changes with
/// either file, so the page loads a replaced one again.
pub fn props(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let folder = dir.join("props");
    let mut names: Vec<String> = std::fs::read_dir(&folder)
        .map(|r| r.filter_map(|e| e.ok()).filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".glb").map(String::from)).collect())
        .unwrap_or_default();
    names.sort();
    // Builds (`<name>~<file>.glb`) ride with their prop: {file: rev}.
    let (builds, mut names): (Vec<String>, Vec<String>) = names.into_iter().partition(|n| n.contains('~'));
    names.retain(|n| clean_name(n).as_deref() == Some(n.as_str()));
    names
        .into_iter()
        .filter_map(|n| {
            let model = folder.join(format!("{n}.glb"));
            let attach_path = folder.join(format!("{n}.json"));
            let attach = parse_attach(&std::fs::read_to_string(&attach_path).ok()?).ok()?;
            let stamp = |p: &std::path::Path| std::fs::metadata(p).ok().map(|m| (m.len(), m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0)));
            let (a, b) = (stamp(&model)?, stamp(&attach_path)?);
            let mut files = serde_json::Map::new();
            for full in builds.iter().filter(|x| x.split_once('~').map(|(p, _)| p) == Some(n.as_str())) {
                let f = &full[n.len() + 1..];
                if let Some(s) = stamp(&folder.join(format!("{full}.glb"))).filter(|_| build_name(f).as_deref() == Some(f)) {
                    files.insert(f.to_string(), serde_json::json!(format!("{}-{}", s.0, s.1)));
                }
            }
            Some(serde_json::json!({ "name": n, "rev": format!("{}-{}-{}-{}", a.0, a.1, b.0, b.1), "clips": attach["clips"], "fits": attach["fits"], "files": files, "unsupported": attach["unsupported"], "families": attach["families"], "keep_on": attach["keep_on"], "stand_in": attach["stand_in"], "optics": attach["optics"], "item": item_here(&folder, &n, &attach["item"]), "season": attach["season"], "stow_points": attach["stow_points"], "hair_collider": attach["hair_collider"], "capacity": attach["capacity"], "stow": attach["stow"], "pack_moves": attach["pack_moves"], "spring": attach["spring"], "hit": attach["hit"] }))
        })
        .collect()
}

/// An item's part as the page gets it: only the sounds that are here.
fn item_here(folder: &std::path::Path, name: &str, item: &serde_json::Value) -> serde_json::Value {
    if item.is_null() {
        return serde_json::Value::Null;
    }
    let mut out = item.clone();
    let mut sounds = serde_json::Map::new();
    for (a, files) in item["sounds"].as_object().into_iter().flatten() {
        let here: Vec<serde_json::Value> = files.as_array().into_iter().flatten()
            .filter(|f| f["ogg"].as_str().is_some_and(|o| folder.join(format!("{name}~{o}")).exists())).cloned().collect();
        if !here.is_empty() {
            sounds.insert(a.clone(), serde_json::json!(here));
        }
    }
    out["sounds"] = serde_json::json!(sounds);
    // The effect models that are here (Weapons v2): the page draws a stand-in for one that is not.
    // The skin textures that are here (store 0.99): the page leaves a material as it is until its textures come.
    if !item["skin"].is_null() {
        let pre = format!("{name}~");
        let here: Vec<String> = std::fs::read_dir(folder).map(|r| r.filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().to_string_lossy().strip_prefix(&pre).and_then(|x| x.strip_suffix(".tex")).map(str::to_string)).collect()).unwrap_or_default();
        out["tex_files"] = serde_json::json!(here);
    }
    if !item["weapon"].is_null() || !item["accessories"].is_null() || !item["attachments"].is_null() {
        let pre = format!("{name}~");
        let here: Vec<String> = std::fs::read_dir(folder).map(|r| r.filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().to_string_lossy().strip_prefix(&pre).and_then(|x| x.strip_suffix(".fx")).map(|h| format!("{h}.glb"))).collect()).unwrap_or_default();
        out["fx_files"] = serde_json::json!(here);
    }
    out
}

/// Every prop file of that name, both parts. False when there was none.
pub fn remove_prop(dir: &std::path::Path, name: &str) -> bool {
    if clean_name(name).as_deref() != Some(name) {
        return false;
    }
    let mut any = false;
    for e in ["glb", "json"] {
        any |= std::fs::remove_file(dir.join("props").join(format!("{name}.{e}"))).is_ok();
    }
    let builds: Vec<PathBuf> = std::fs::read_dir(dir.join("props"))
        .map(|r| r.filter_map(|e| e.ok()).map(|e| e.path()).collect())
        .unwrap_or_default();
    for p in builds {
        let n = p.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
        if n.strip_suffix(".glb").or_else(|| n.strip_suffix(".ogg")).or_else(|| n.strip_suffix(".fx")).or_else(|| n.strip_suffix(".tex")).and_then(|x| x.split_once('~')).map(|(a, _)| a) == Some(name) {
            any |= std::fs::remove_file(&p).is_ok();
        }
    }
    any
}

/// Where a clip of this name is on disk.
/// A body's sha256 as a folder name: exactly 64 hex digits, lower case.
pub fn body_sha(s: &str) -> Option<String> {
    let s = s.trim().to_ascii_lowercase();
    (s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())).then_some(s)
}

/// A clip fitted to one body (Bots & Borgs body fit: the same clip, re-aimed for that body's proportions),
/// kept beside the shipped one under animations/fit/<the body's sha256>/.
/// A clip fitted to this body, else to another body on the page built on the same store base (an outfit of
/// Spacer Black plays what was fitted to Spacer Black: the skeleton is the base's, the outfit does not change it).
pub fn fitted_for_body(dir: &std::path::Path, name: &str, a: &Avatar, all: &[Avatar]) -> Option<PathBuf> {
    fitted_clip_path(dir, name, &a.sha256).or_else(|| {
        (!a.store.is_empty()).then(|| all.iter().filter(|o| o.store == a.store && o.sha256 != a.sha256 && !o.sha256.is_empty())
            .find_map(|o| fitted_clip_path(dir, name, &o.sha256))).flatten()
    })
}

/// The weapon moves of one item fitted to this body (its own file, or an outfit of the same store character), by
/// name: `weapon-rpg-7-standing-draw` gives every fitted `weapon-rpg-7-*` (2026-12-11: told only "fitted to Elastigirl",
/// the agent said the RPG did not fit Spacer Black, which has aim, fire, idle, raise and reload).
pub fn fitted_moves(dir: &std::path::Path, clip: &str, a: &Avatar, all: &[Avatar]) -> Vec<String> {
    let cut = ["-standing-", "-crouching-", "-walking-", "-prone-", "-kneeling-"].iter().filter_map(|s| clip.find(s)).min();
    let Some(cut) = cut else { return Vec::new() };
    let prefix = format!("{}-", &clip[..cut]);
    fitted_names(dir, a, all).into_iter().filter(|n| n.starts_with(&prefix)).collect()
}

/// Every clip name fitted to this body: its own file's, or an outfit of the same store character's.
pub fn fitted_names(dir: &std::path::Path, a: &Avatar, all: &[Avatar]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for o in all.iter().filter(|o| o.sha256 == a.sha256 || (!a.store.is_empty() && o.store == a.store)) {
        let Some(sha) = body_sha(&o.sha256) else { continue };
        if let Ok(rd) = std::fs::read_dir(dir.join("animations").join("fit").join(sha)) {
            for e in rd.flatten() {
                let f = e.file_name().to_string_lossy().to_string();
                if let Some(stem) = f.strip_suffix(".vrma").or_else(|| f.strip_suffix(".fbx")) {
                    if !out.iter().any(|x| x == stem) {
                        out.push(stem.to_string());
                    }
                }
            }
        }
    }
    out.sort();
    out
}

pub fn fitted_clip_path(dir: &std::path::Path, name: &str, sha: &str) -> Option<PathBuf> {
    let sha = body_sha(sha)?;
    let name = clean_name(name)?;
    ["vrma", "fbx"].iter().map(|e| dir.join("animations").join("fit").join(&sha).join(format!("{name}.{e}"))).find(|p| p.exists())
}

/// How many fitted clips each body has.
pub fn fitted_clips(dir: &std::path::Path) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    if let Ok(rd) = std::fs::read_dir(dir.join("animations").join("fit")) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if body_sha(&n).is_some() {
                let c = std::fs::read_dir(e.path()).map(|r| r.flatten().filter(|f| f.path().extension().is_some_and(|x| x == "vrma" || x == "fbx")).count()).unwrap_or(0);
                out.insert(n, c);
            }
        }
    }
    out
}

/// Store a clip fitted to one body. The same name for that body replaces it.
pub fn receive_fitted_clip(dir: &std::path::Path, name: &str, sha: &str, body: &mut dyn Read) -> Result<String, String> {
    let sha = body_sha(sha).ok_or("for is a body's sha256")?;
    let sub = dir.join("animations").join("fit").join(&sha);
    std::fs::create_dir_all(&sub).map_err(|e| e.to_string())?;
    // The same checks as any clip, in the body's own folder.
    let tmpdir = dir.join("fit-tmp").join(random_hex(6)?);
    let got = receive_clip(&tmpdir, name, body);
    let out = got.and_then(|n| {
        let src = clip_path(&tmpdir, &n).ok_or("the clip did not land")?;
        if let Some(old) = fitted_clip_path(dir, &n, &sha) {
            let _ = std::fs::remove_file(old);
        }
        let dst = sub.join(src.file_name().unwrap());
        std::fs::rename(&src, &dst).or_else(|_| std::fs::copy(&src, &dst).map(|_| ())).map_err(|e| e.to_string())?;
        Ok(n)
    });
    let _ = std::fs::remove_dir_all(&tmpdir);
    out
}

/// Forget every clip fitted to one body (its owner unlinked it, or it left the page).
pub fn remove_fitted_clips(dir: &std::path::Path, sha: &str) -> Result<bool, String> {
    let sha = body_sha(sha).ok_or("for is a body's sha256")?;
    let sub = dir.join("animations").join("fit").join(sha);
    if !sub.exists() {
        return Ok(false);
    }
    std::fs::remove_dir_all(sub).map_err(|e| e.to_string())?;
    Ok(true)
}

pub fn clip_path(dir: &std::path::Path, name: &str) -> Option<PathBuf> {
    ["vrma", "fbx"].iter().map(|e| dir.join("animations").join(format!("{name}.{e}"))).find(|p| p.exists())
}

/// Store a motion clip: a VRMA, or an FBX such as Mixamo's, told apart by their contents. The page
/// fits an FBX to whichever avatar is showing when it plays.
pub fn receive_clip(dir: &std::path::Path, name: &str, body: &mut dyn Read) -> Result<String, String> {
    let name = clean_name(name).ok_or("the clip needs a name")?;
    let folder = dir.join("animations");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let tmp = folder.join(format!("{}.part", random_hex(6)?));
    let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    let n = std::io::copy(&mut body.take(MAX_CLIP + 1), &mut f).map_err(|e| e.to_string());
    drop(f);
    let kind = n.and_then(|n| if n > MAX_CLIP { Err(format!("the clip is over {} MB", MAX_CLIP / 1024 / 1024)) } else { Ok(()) }).and_then(|_| clip_kind(&tmp));
    match kind {
        Ok(ext) => {
            // A new upload of the same name replaces it, in either form.
            if let Some(old) = clip_path(dir, &name) {
                let _ = std::fs::remove_file(old);
            }
            std::fs::rename(&tmp, folder.join(format!("{name}.{ext}"))).map_err(|e| e.to_string())?;
            Ok(name)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

fn clip_kind(path: &std::path::Path) -> Result<&'static str, String> {
    let mut head = [0u8; 20];
    let n = std::fs::File::open(path).and_then(|mut f| f.read(&mut head)).map_err(|e| e.to_string())?;
    if head[..n].starts_with(b"Kaydara FBX Binary") || head[..n].starts_with(b"; FBX") {
        return Ok("fbx");
    }
    let refuse = "that is not a motion clip: use a .vrma or an .fbx (a Mixamo one, say)";
    let text = glb_json(path).map_err(|_| refuse.to_string())?;
    if text.contains("VRMC_vrm_animation") { Ok("vrma") } else { Err(refuse.into()) }
}

pub fn check_vrm(path: &std::path::Path) -> Result<(), String> {
    let text = glb_json(path).map_err(|e| e.replace("a model file", "a VRM file"))?;
    if text.contains("\"VRMC_vrm\"") || text.contains("\"VRM\"") {
        Ok(())
    } else {
        Err("that is a glTF model but not a VRM (no VRM extension)".into())
    }
}

/// The JSON chunk of a binary glTF, or why this is not one.
fn glb_json(path: &std::path::Path) -> Result<String, String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut head = [0u8; 20];
    f.read_exact(&mut head).map_err(|_| "that is not a VRM file (too short)".to_string())?;
    if &head[0..4] != b"glTF" || &head[16..20] != b"JSON" {
        return Err("that is not a VRM file (no glTF header)".into());
    }
    let n = u32::from_le_bytes([head[12], head[13], head[14], head[15]]) as u64;
    if n > 64 * 1024 * 1024 {
        return Err("that is not a VRM file (bad glTF header)".into());
    }
    let mut json = Vec::new();
    f.take(n).read_to_end(&mut json).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&json).into_owned())
}

/// The JSON chunk of a .glb held in memory, or None.
fn glb_json_bytes(b: &[u8]) -> Option<String> {
    if b.len() < 20 || &b[0..4] != b"glTF" || &b[16..20] != b"JSON" {
        return None;
    }
    let n = u32::from_le_bytes([b[12], b[13], b[14], b[15]]) as usize;
    b.get(20..20usize.checked_add(n)?).map(|j| String::from_utf8_lossy(j).into_owned())
}

/// How long a .vrma plays: the last key of its longest track.
pub fn clip_seconds(path: &std::path::Path) -> Option<f64> {
    let j: serde_json::Value = serde_json::from_str(&glb_json(path).ok()?).ok()?;
    let a = j["animations"].as_array()?.first()?;
    let mut end: f64 = 0.0;
    for s in a["samplers"].as_array()? {
        end = end.max(j["accessors"][s["input"].as_u64()? as usize]["max"][0].as_f64().unwrap_or(0.0));
    }
    (end > 0.0).then_some(end)
}

#[cfg(test)]
mod tests {
    #[test]
    fn npc_event_carries_range() {
        let d = std::env::temp_dir().join(format!("avx-ev-{}", std::process::id())); std::fs::create_dir_all(&d).unwrap();
        super::add_npc_event(&d, &serde_json::json!({ "kind": "kill", "by": "owner", "npc": "werewolf", "distance_m": 176.74 })).unwrap();
        super::add_npc_event(&d, &serde_json::json!({ "kind": "hit", "by": "agent", "npc": "orc", "distance_m": -4 })).unwrap();
        let ev = super::npc_fight(&d, 0)["events"].clone();
        assert_eq!(ev[0]["distance_m"], 176.7);
        assert!(ev[1]["distance_m"].is_null());
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn a_kill_keeps_its_distance_and_the_longest_is_found() {
        let d = std::env::temp_dir().join(format!("avx-kills-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let _ = std::fs::remove_file(d.join("npc-kills.json"));
        super::add_npc_kill(&d, &serde_json::json!({ "npc": "zombie", "weapon": "akm", "at": 1, "by": "agent", "distance_m": 41.26, "elev_m": 12.34, "rel_elev_m": -8.04, "shooter_pos": [0, 1.4, 0], "target_pos": [41.2, 1.0, 0], "room": "woods" })).unwrap();
        super::add_npc_kill(&d, &serde_json::json!({ "npc": "orc", "weapon": "barrett", "at": 2, "by": "owner", "distance_m": 638.04 })).unwrap();
        super::add_npc_kill(&d, &serde_json::json!({ "npc": "old", "weapon": "akm", "at": 3 })).unwrap();
        super::add_npc_kill(&d, &serde_json::json!({ "npc": "bad", "weapon": "akm", "at": 4, "distance_m": -3.0, "shooter_pos": [1, 2], "by": "npc" })).unwrap();
        let all = super::npc_kills(&d, 0);
        assert_eq!(all[0]["distance_m"], 41.3);
        assert_eq!(all[0]["elev_m"], 12.3);
        assert_eq!(all[0]["rel_elev_m"], -8.0);
        assert_eq!(all[0]["by"], "agent");
        assert_eq!(all[0]["room"], "woods");
        assert_eq!(all[0]["target_pos"][0], 41.2);
        assert!(all[2].get("distance_m").is_none());
        assert!(all[3].get("distance_m").is_none() && all[3].get("shooter_pos").is_none() && all[3].get("by").is_none());
        let far = super::npc_longest(&d);
        assert_eq!(far["longest"]["npc"], "orc");
        assert_eq!(far["longest"]["distance_m"], 638.0);
        assert_eq!(far["by_weapon"]["akm"]["distance_m"], 41.3);
        assert_eq!(far["kills_with_distance"], 2);
        assert_eq!(far["kills"], 4);
        let _ = std::fs::remove_dir_all(&d);
    }
    use super::*;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("avatarx-store-{}", random_hex(6).unwrap()));
        std::fs::create_dir_all(d.join("avatars")).unwrap();
        d
    }

    fn glb(json: &str) -> Vec<u8> {
        let mut v = b"glTF".to_vec();
        v.extend(2u32.to_le_bytes());
        v.extend(((20 + json.len()) as u32).to_le_bytes());
        v.extend((json.len() as u32).to_le_bytes());
        v.extend(b"JSON");
        v.extend(json.as_bytes());
        v
    }

    #[test]
    fn the_agent_removes_only_its_own_older_copies() {
        let av = |id: &str, name: &str, store: &str, by_agent: bool| Avatar { id: id.into(), name: name.into(), store: store.into(), by_agent, ..Default::default() };
        let mut st = State { avatars: vec![av("new", "Racer Blue", "racer-blue", true), av("old", "Racer Blue", "racer-blue", false), av("own", "Mine", "", false),
            av("own2", "Mine", "", false), av("solo", "Packet", "", true)], active: Some("new".into()), ..Default::default() };
        let may = |st: &State, id: &str| st.avatars.iter().find(|a| a.id == id).unwrap().agent_may_remove(st);
        assert!(may(&st, "old"), "an older store copy with a newer one of its name");
        assert!(!may(&st, "new"), "never the body showing");
        assert!(!may(&st, "own2") && !may(&st, "own"), "never the owner's own uploads");
        assert!(!may(&st, "solo"), "never the only one of its name");
        st.roles.insert("public".into(), "old".into());
        assert!(!may(&st, "old"), "never one an audience sees");
        st.roles.clear();
        st.avatars.push(Avatar { id: "lent".into(), name: "L".into(), link: "lnk".into(), ..Default::default() });
        assert!(may(&st, "lent"), "a lent body, as before");
    }

    #[test]
    fn a_weapons_fitted_moves_are_found_across_a_characters_outfits() {
        let d = std::env::temp_dir().join(format!("avatarx-moves-{}", random_hex(6).unwrap()));
        let (base, outfit, other) = ("a".repeat(64), "b".repeat(64), "c".repeat(64));
        for (sha, f) in [(&base, "weapon-rpg-7-standing-aim"), (&base, "weapon-rpg-7-standing-raise"), (&other, "weapon-rpg-7-standing-draw"), (&base, "weapon-akm-rifle-standing-aim")] {
            std::fs::create_dir_all(d.join("animations/fit").join(sha)).unwrap();
            std::fs::write(d.join("animations/fit").join(sha).join(format!("{f}.vrma")), b"x").unwrap();
        }
        let av = |sha: &str, store: &str| Avatar { sha256: sha.into(), store: store.into(), ..Default::default() };
        let all = vec![av(&base, "spacer-black"), av(&outfit, "spacer-black"), av(&other, "")];
        // The outfit has no file of its own: its character's base body's moves are its, and only that weapon's.
        assert_eq!(fitted_moves(&d, "weapon-rpg-7-standing-draw", &all[1], &all), vec!["weapon-rpg-7-standing-aim", "weapon-rpg-7-standing-raise"]);
        assert!(fitted_moves(&d, "weapon-blaster-standing-fire", &all[1], &all).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_detail_file_is_kept_served_only_by_name_and_goes_with_its_body() {
        let d = std::env::temp_dir().join(format!("avatarx-detail-{}", random_hex(6).unwrap()));
        std::fs::create_dir_all(d.join("avatars")).unwrap();
        let mut st = Store::open(d.clone()).unwrap();
        std::fs::write(d.join("avatars/a.vrm"), b"plain").unwrap();
        st.add_avatar(Avatar { id: "a".into(), ..Default::default() }).unwrap();
        std::fs::write(d.join("avatars/t.vrm"), b"detail").unwrap();
        assert!(st.set_detail("a", Some("t")).unwrap());
        let p = st.detail_file("a").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"detail");
        assert!(!st.state.avatars[0].detail.is_empty() && !d.join("avatars/t.vrm").exists());
        assert!(!st.state.adult_view, "off until switched on");
        assert!(!st.set_detail("zz", None).unwrap());
        st.remove_avatar("a").unwrap();
        assert!(!p.exists(), "the detail file goes with its body");
    }

    #[test]
    fn upload_takes_a_vrm_and_refuses_the_rest() {
        let d = dir();
        let good = glb(r#"{"extensions":{"VRMC_vrm":{}}}"#);
        let (id, n) = receive_vrm(&d, &mut good.as_slice()).unwrap();
        assert_eq!(n, good.len() as u64);
        assert!(d.join("avatars").join(format!("{id}.vrm")).exists());
        let plain = glb(r#"{"asset":{}}"#);
        assert!(receive_vrm(&d, &mut plain.as_slice()).unwrap_err().contains("not a VRM"));
        assert!(receive_vrm(&d, &mut &b"<html>hello there, not a model</html>"[..]).is_err());
        assert_eq!(std::fs::read_dir(d.join("avatars")).unwrap().count(), 1, "refused files are gone");
    }

    #[test]
    fn clips_are_told_apart_by_content_and_their_names_are_safe() {
        let d = dir();
        let vrma = glb(r#"{"extensions":{"VRMC_vrm_animation":{}}}"#);
        assert_eq!(receive_clip(&d, "../../Evil Name.vrma", &mut vrma.as_slice()).unwrap(), "evil_name");
        let fbx = b"Kaydara FBX Binary  \0rest of a file".to_vec();
        assert_eq!(receive_clip(&d, "Dancing Twerk.fbx", &mut fbx.as_slice()).unwrap(), "dancing_twerk");
        assert!(d.join("animations/dancing_twerk.fbx").exists());
        let vrm = glb(r#"{"extensions":{"VRMC_vrm":{}}}"#);
        assert!(receive_clip(&d, "x", &mut vrm.as_slice()).unwrap_err().contains("not a motion clip"));
        assert!(receive_clip(&d, "y", &mut &b"<html>nope, not a clip at all</html>"[..]).is_err());
        assert_eq!(animations(&d), ["dancing_twerk", "evil_name"], "refused files are gone");
        // The same name replaces, across forms.
        assert_eq!(receive_clip(&d, "dancing_twerk.vrma", &mut vrma.as_slice()).unwrap(), "dancing_twerk");
        assert_eq!(animations(&d).len(), 2);
        assert!(clip_path(&d, "dancing_twerk").unwrap().to_string_lossy().ends_with(".vrma"));
    }

    #[test]
    fn patch_checks_every_value() {
        let mut s = Store::open(dir()).unwrap();
        assert!(s.apply(Patch { active: Some("nope".into()), ..Default::default() }).is_err());
        assert!(s.apply(Patch { background: Some("nope".into()), ..Default::default() }).is_err());
        assert!(s.apply(Patch { zoom: Some(99.0), ..Default::default() }).is_err());
        assert!(s.apply(Patch { mood: Some("nope".into()), ..Default::default() }).is_err());
        s.apply(Patch { zoom: Some(1.5), mood: Some("happy".into()), ..Default::default() }).unwrap();
        assert_eq!(s.state.zoom, 1.5);
        assert!(serde_json::from_str::<Patch>(r#"{"password":"x"}"#).is_err(), "unknown fields are refused");
    }

    #[test]
    fn a_guns_part_is_switched_by_name() {
        let mut s = Store::open(dir()).unwrap();
        let pick = |prop: &str, part: &str, on: bool| Patch { part: Some(PartPick { prop: prop.into(), part: part.into(), on }), ..Default::default() };
        s.apply(pick("mac-10", "stock", true)).unwrap();
        s.apply(pick("mac-10", "suppressor", false)).unwrap();
        s.apply(pick("mac-10", "stock", false)).unwrap();
        assert_eq!(s.state.parts["mac-10"], BTreeMap::from([("stock".to_string(), false), ("suppressor".to_string(), false)]));
        assert!(s.apply(pick("mac 10", "stock", true)).is_err() && s.apply(pick("mac-10", "", true)).is_err() && s.apply(pick("", "stock", true)).is_err());
        assert!(serde_json::to_string(&State::default()).unwrap().find("\"parts\"").is_none(), "none switched: not in the state");
        let p: Patch = serde_json::from_str(r#"{"part":{"prop":"mac-10","part":"stock","on":true}}"#).unwrap();
        assert!(p.part.unwrap().on);
    }

    #[test]
    fn first_avatar_becomes_active_and_removing_moves_on() {
        let mut s = Store::open(dir()).unwrap();
        for id in ["a", "b"] {
            s.add_avatar(Avatar { id: id.into(), name: id.into(), size: 1, voice: String::new(), ..Default::default() }).unwrap();
        }
        assert_eq!(s.state.active.as_deref(), Some("a"));
        assert!(s.remove_avatar("a").unwrap());
        assert_eq!(s.state.active.as_deref(), Some("b"));
        assert!(!s.remove_avatar("a").unwrap());
    }

    #[test]
    fn each_avatar_keeps_its_own_voice_and_none_is_assumed() {
        let mut s = Store::open(dir()).unwrap();
        assert!(s.apply(Patch { voice: Some("marin".into()), ..Default::default() }).is_err(), "no avatar yet");
        for id in ["her", "him"] {
            s.add_avatar(Avatar { id: id.into(), name: id.into(), size: 1, voice: String::new(), ..Default::default() }).unwrap();
        }
        assert_eq!(s.voice(""), "", "nothing picks one silently");
        assert!(s.apply(Patch { voice: Some("nonesuch".into()), ..Default::default() }).is_err());
        s.apply(Patch { voice: Some("marin".into()), ..Default::default() }).unwrap();
        assert_eq!(s.voice(""), "marin");
        s.apply(Patch { active: Some("him".into()), ..Default::default() }).unwrap();
        assert_eq!(s.voice(""), "", "another body does not inherit it");
        assert_eq!(s.voice("cedar"), "cedar", "the server's setting is the fallback");
        s.apply(Patch { voice: Some("ash".into()), ..Default::default() }).unwrap();
        s.apply(Patch { active: Some("her".into()), ..Default::default() }).unwrap();
        assert_eq!(s.voice("cedar"), "marin", "and each keeps its own");
    }

    #[test]
    fn a_replaced_avatar_keeps_its_name_voice_place_and_showing() {
        let mut s = Store::open(dir()).unwrap();
        for id in ["a", "b"] {
            s.add_avatar(Avatar { id: id.into(), name: format!("{id}-name"), size: 1, voice: String::new(), ..Default::default() }).unwrap();
        }
        s.apply(Patch { active: Some("b".into()), voice: Some("cedar".into()), ..Default::default() }).unwrap();
        let n = Avatar { id: "c".into(), name: "ignored".into(), size: 2, voice: String::new(), ..Default::default() };
        assert!(s.replace_avatar("b", n).unwrap());
        let ids: Vec<&str> = s.state.avatars.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["a", "c"]);
        assert_eq!(s.state.active.as_deref(), Some("c"));
        assert_eq!(s.state.avatars[1].name, "b-name");
        assert_eq!(s.voice(""), "cedar");
        // Replacing one that is not showing leaves the showing one alone.
        assert!(s.replace_avatar("a", Avatar { id: "d".into(), name: String::new(), size: 3, voice: String::new(), ..Default::default() }).unwrap());
        assert_eq!(s.state.active.as_deref(), Some("c"));
        // An unknown old id just adds it.
        assert!(!s.replace_avatar("zz", Avatar { id: "e".into(), name: "e".into(), size: 1, voice: String::new(), ..Default::default() }).unwrap());
        assert_eq!(s.state.avatars.len(), 3);
    }

    fn roles(pairs: &[(&str, &str)]) -> Patch {
        Patch { roles: Some(pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()), ..Default::default() }
    }

    #[test]
    fn roles_fall_back_to_the_page_and_follow_replacement_and_removal() {
        let mut s = Store::open(dir()).unwrap();
        assert_eq!(s.role_avatar("public"), None, "no avatar at all");
        for id in ["a", "b", "c"] {
            s.add_avatar(Avatar { id: id.into(), name: id.into(), size: 1, voice: String::new(), ..Default::default() }).unwrap();
        }
        // Nothing assigned: every role shows the page's own, as before roles existed.
        for r in ROLES {
            assert_eq!(s.role_avatar(r).as_deref(), Some("a"));
        }
        s.apply(roles(&[("public", "b"), ("assistant", "c")])).unwrap();
        assert_eq!(s.role_avatar("public").as_deref(), Some("b"));
        assert_eq!(s.role_avatar("assistant").as_deref(), Some("c"));
        assert_eq!(s.role_avatar("personal").as_deref(), Some("a"));
        // private is personal, and setting it moves the page.
        s.apply(roles(&[("private", "c")])).unwrap();
        assert_eq!(s.state.active.as_deref(), Some("c"));
        // A live update of b keeps its role.
        assert!(s.replace_avatar("b", Avatar { id: "b2".into(), name: String::new(), size: 2, voice: String::new(), ..Default::default() }).unwrap());
        assert_eq!(s.role_avatar("public").as_deref(), Some("b2"));
        // Removing an assigned avatar unsets its role, which falls back to the page's.
        assert!(s.remove_avatar("b2").unwrap());
        assert!(!s.state.roles.contains_key("public"));
        assert_eq!(s.role_avatar("public").as_deref(), Some("c"));
        // Unset by an empty id.
        s.apply(roles(&[("assistant", "")])).unwrap();
        assert_eq!(s.role_avatar("assistant").as_deref(), Some("c"));
        // Saved and read back.
        let again = Store::open(s.dir.clone()).unwrap();
        assert_eq!(again.state.active.as_deref(), Some("c"));
    }

    #[test]
    fn a_bad_role_patch_changes_nothing() {
        let mut s = Store::open(dir()).unwrap();
        for id in ["a", "b"] {
            s.add_avatar(Avatar { id: id.into(), name: id.into(), size: 1, voice: String::new(), ..Default::default() }).unwrap();
        }
        assert!(s.apply(roles(&[("public", "b"), ("vip", "a")])).is_err(), "unknown role");
        assert!(s.apply(roles(&[("public", "b"), ("assistant", "zz")])).is_err(), "unknown avatar");
        assert!(s.apply(roles(&[("public", "b"), ("personal", "")])).is_err(), "personal cannot be unset");
        assert!(s.state.roles.is_empty(), "nothing of a refused patch applied");
        assert_eq!(role_name(" Private "), Some("personal"));
        assert_eq!(role_name("owner"), None);
    }

    /// A whole enemy pack, 49 of them as Ultimate Monsters is (#3910 9053: the set-zip file cap refused it).
    #[test]
    fn a_pack_of_49_enemies_goes_in_whole() {
        let dir = std::env::temp_dir().join(format!("avatarx-npcpack-{}", std::process::id()));
        let ids: Vec<String> = (0..49).map(|i| format!("um-test-{i}")).collect();
        let pack = serde_json::json!({ "format": "bnb-npc-pack/1", "id": "test-monsters", "title": "Test Monsters", "npcs": ids }).to_string();
        let docs: Vec<(String, String)> = ids.iter().map(|i| (format!("{i}/npc.json"), serde_json::json!({ "format": "bnb-npc/1", "id": i }).to_string())).collect();
        let mut files: Vec<(String, Vec<u8>)> = vec![("pack.json".into(), pack.into_bytes())];
        for (i, (n, d)) in ids.iter().zip(&docs) {
            files.push((n.clone(), d.clone().into_bytes()));
            files.push((format!("{i}/npc.glb"), b"glTF fake".to_vec()));
        }
        let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, b)| (n.as_str(), b.as_slice())).collect();
        let got = receive_npc(&dir, &mut zip(&refs).as_slice()).expect("the pack goes in");
        assert_eq!(got["pack"], "test-monsters");
        assert_eq!(got["npcs"].as_array().map(|a| a.len()), Some(49));
        let all = npcs(&dir);
        assert_eq!(all.len(), 49);
        assert!(all.iter().all(|n| n["pack"]["id"] == "test-monsters"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A zip with its files stored, as the store makes them.
    fn zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let (mut out, mut dir) = (Vec::new(), Vec::new());
        for (n, b) in files {
            let at = out.len() as u32;
            let sizes = [(b.len() as u32).to_le_bytes(), (b.len() as u32).to_le_bytes()].concat();
            let nl = (n.len() as u16).to_le_bytes();
            out.extend([&b"PK\x03\x04\x14\0\0\0\0\0\0\0\0\0\0\0\0\0"[..], &sizes, &nl, &[0, 0], n.as_bytes(), b].concat());
            dir.extend([&b"PK\x01\x02\x14\0\x14\0\0\0\0\0\0\0\0\0\0\0\0\0"[..], &sizes, &nl, &[0; 12], &at.to_le_bytes(), n.as_bytes()].concat());
        }
        let (at, len, n) = ((out.len() as u32).to_le_bytes(), (dir.len() as u32).to_le_bytes(), (files.len() as u16).to_le_bytes());
        out.extend(dir);
        out.extend([&b"PK\x05\x06\0\0\0\0"[..], &n, &n, &len, &at, &[0, 0]].concat());
        out
    }

    fn set_doc(id: &str, media: &[u8]) -> serde_json::Value {
        use sha2::{Digest, Sha256};
        let sha: String = Sha256::digest(media).iter().map(|b| format!("{b:02x}")).collect();
        serde_json::json!({ "format": "bnb-set/1", "id": id, "title": "Test Beach, Day", "file": "beach.jpg", "sha256": sha, "kind": "equirect", "size": [4096, 2048],
            "front_deg": -30, "eye_height_m": 1.5, "ground_radius_m": 12, "marks": [{ "id": "main", "use": ["stand"], "position": [0, 0, 0], "facing_deg": 0, "clear_radius_m": 2 }],
            "camera": { "main": { "arc_deg": [-180, 180], "distance_m": [2, 5], "height_m": [0.8, 2] } }, "env_hdr": null,
            "lights": [{ "type": "directional", "color": "#ffeecc", "intensity": 2, "at_deg": [150, 9] }] })
    }

    #[test]
    fn a_cinema_carries_viewer_seats_past_sixteen_marks() {
        let mut doc = set_doc("cinema", b"x");
        let seat = |i: usize, u: &[&str]| serde_json::json!({ "id": format!("seat-{i}"), "use": u, "position": [i as f64 * 0.6, 0, 3], "facing_deg": 180, "clear_radius_m": 0.3 });
        let mut marks = vec![doc["marks"][0].clone()];
        marks.extend((0..36).map(|i| seat(i, &["sit", "viewer"])));
        for i in 0..66 {
            doc["camera"][format!("seat-{i}")] = doc["camera"]["main"].clone();
        }
        doc["marks"] = serde_json::json!(marks);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        marks.extend((36..66).map(|i| seat(i, &["sit", "viewer"])));
        doc["marks"] = serde_json::json!(marks.clone());
        assert!(check_set(&doc).is_err(), "65 viewer seats is over the cap");
        let mut plain = vec![doc["marks"][0].clone()];
        plain.extend((0..16).map(|i| seat(i, &["sit"])));
        doc["marks"] = serde_json::json!(plain);
        assert!(check_set(&doc).is_err(), "17 ordinary marks is over the cap");
    }

    #[test]
    fn a_full_height_tower_keeps_its_ground_at_zero() {
        // BnB #3910 9125: the 828 m tower at 1:1, its decks at 452 m and 556 m, a camera on the top deck.
        let mut doc = set_doc("burj", b"x");
        doc["marks"][0]["position"] = serde_json::json!([0, 555.7, 0]);
        doc["camera"]["main"]["height_m"] = serde_json::json!([556.5, 557.4]);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        doc["marks"][0]["position"] = serde_json::json!([0, 1200.0, 0]);
        assert!(check_set(&doc).is_err(), "past 1000 m is refused");
    }

    #[test]
    fn camera_heights_are_absolute_above_a_roof_and_below_the_floor() {
        // BnB #3910 9015, 9022: a tower roof's camera at 43 m and a level under the floor's at -3 m are taken.
        let mut doc = set_doc("farm", b"x");
        doc["camera"]["main"]["height_m"] = serde_json::json!([-3.0, -2.1]);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        doc["camera"]["main"]["height_m"] = serde_json::json!([42.5, 43.4]);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        doc["marks"][0]["position"] = serde_json::json!([0, -20.5, 0]);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        // #3910 9062, The Towers: a street lobby 172 m down, a deck 290 m up and 180 m across, and its camera.
        doc["marks"][0]["position"] = serde_json::json!([180, -172, -150]);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        doc["marks"][0]["position"] = serde_json::json!([0, 290, 0]);
        doc["camera"]["main"]["height_m"] = serde_json::json!([290.0, 291.6]);
        assert!(check_set(&doc).is_ok(), "{:?}", check_set(&doc));
        doc["marks"][0]["position"] = serde_json::json!([0, 1001, 0]);
        assert!(check_set(&doc).is_err(), "past 1000 m is refused");
    }

    #[test]
    fn a_set_keeps_its_sound_loop() {
        use sha2::{Digest, Sha256};
        let d = dir();
        let jpg = [&[0xFFu8, 0xD8, 0xFF, 0xE0][..], b"a wide picture"].concat();
        let ogg = [&b"OggS"[..], b"rain on the window"].concat();
        let sha: String = Sha256::digest(&ogg).iter().map(|b| format!("{b:02x}")).collect();
        let mut doc = set_doc("rainy", &jpg);
        doc["ambience"] = serde_json::json!({ "file": "rain.ogg", "sha256": sha, "volume": 0.6 });
        let put = |v: &serde_json::Value, snd: &[u8]| receive_set(&d, &mut zip(&[("set.json", v.to_string().as_bytes()), ("beach.jpg", &jpg), ("rain.ogg", snd)]).as_slice());
        put(&doc, &ogg).unwrap();
        let f = ambience_file(&d, "rainy").expect("kept");
        assert_eq!(std::fs::read(&f).unwrap(), ogg);
        assert!(f.to_string_lossy().ends_with(".ogg"));
        assert_eq!(std::fs::read_dir(d.join("sets/rainy")).unwrap().count(), 3, "set.json, picture, sound");
        // Refused: another file than it names, not a sound, a volume past 1, or none in the zip.
        assert!(put(&doc, b"OggSother").unwrap_err().contains("sha256"));
        let mut v = doc.clone(); v["ambience"]["sha256"] = serde_json::Value::Null;
        assert!(put(&v, b"<html>not a sound").unwrap_err().contains("OGG"));
        let mut v = doc.clone(); v["ambience"]["volume"] = serde_json::json!(2);
        assert!(put(&v, &ogg).unwrap_err().contains("volume"));
        assert!(ambience_file(&d, "rainy").is_some(), "what is refused leaves what is there alone");
        // Named but not in the zip: the room is kept, silent.
        let mut v = doc.clone(); v["ambience"]["file"] = serde_json::json!("wind.ogg");
        put(&v, &ogg).unwrap();
        assert!(ambience_file(&d, "rainy").is_none());
        put(&doc, &ogg).unwrap();
        // A new version without a sound: the old loop goes.
        doc["ambience"] = serde_json::Value::Null;
        put(&doc, &ogg).unwrap();
        assert!(ambience_file(&d, "rainy").is_none());
        assert_eq!(std::fs::read_dir(d.join("sets/rainy")).unwrap().count(), 2);
    }

    #[test]
    fn a_set_is_kept_chosen_by_its_title_and_checked() {
        let d = dir();
        let jpg = [&[0xFFu8, 0xD8, 0xFF, 0xE0][..], b"a wide picture"].concat();
        let doc = set_doc("test-beach", &jpg);
        let put = |v: &serde_json::Value, media: &[u8]| receive_set(&d, &mut zip(&[("set.json", v.to_string().as_bytes()), ("beach.jpg", media)]).as_slice());
        assert_eq!(put(&doc, &jpg).unwrap()["id"], "test-beach");
        assert_eq!(set_ids(&d), ["test-beach"]);
        for said in ["test-beach", "Test Beach, Day", "test beach day", "TEST BEACH DAY"] {
            assert_eq!(background_name(&d, said).as_deref(), Some("test-beach"), "{said}");
        }
        assert_eq!(background_name(&d, "beach"), None);
        assert_eq!(background_name(&d, ""), None);
        assert_eq!(background_name(&d, "nebula").as_deref(), Some("nebula"));
        let mut s = Store::open(d.clone()).unwrap();
        s.apply(Patch { background: Some("Test Beach, Day".into()), ..Default::default() }).unwrap();
        assert_eq!(s.state.background, "test-beach", "kept by its id");
        // A new version replaces it, and the old file goes.
        let newer = [&jpg[..], b"er"].concat();
        put(&set_doc("test-beach", &newer), &newer).unwrap();
        assert_eq!(std::fs::read_dir(d.join("sets/test-beach")).unwrap().count(), 2);
        assert!(set_file(&d, "test-beach").is_some());
        // What is refused leaves what is there alone.
        assert!(put(&doc, b"\xFF\xD8\xFFanother").unwrap_err().contains("sha256"));
        for (k, bad) in [("format", serde_json::json!("bnb-set/2")), ("id", "../x".into()), ("id", "nebula".into()), ("title", "".into()), ("marks", serde_json::json!([])),
            ("camera", serde_json::json!({})), ("front_deg", serde_json::json!(null)), ("ground_radius_m", serde_json::json!(0)), ("file", "other.jpg".into()), ("file", "set.json".into()),
            ("kind", "mesh".into()), ("lights", serde_json::json!([{ "type": "directional", "color": "#ffeecc", "intensity": 2 }])), ("lights", serde_json::json!([{ "type": "ambient", "color": "red", "intensity": 2 }])),
            ("hide", serde_json::json!([{ "nodes": [1], "when_camera_deg": [0, 1] }])),
            ("loops", serde_json::json!([{ "node": "a", "type": "pulse", "min": 0, "max": 1, "period_s": 0.1 }])), ("loops", serde_json::json!([{ "node": "a", "type": "frames", "count": 0, "fps": 8, "cols": 4, "du": 0.1, "dv": 0 }])),
            ("loops", serde_json::json!([{ "node": "a", "type": "frames", "count": 8, "fps": 8, "cols": 0, "du": 0.1, "dv": 0 }])), ("loops", serde_json::json!([{ "node": "a", "type": "sway", "axis": [0, 1], "amount_m": 0.1, "period_s": 2 }])),
            ("loops", serde_json::json!([{ "node": "a", "type": "swing", "pivot": [0, 1, 0], "axis": [0, 0, 1], "angle_deg": 90, "period_s": 4 }])),
            ("loops", serde_json::json!([{ "node": "a", "type": "swing", "pivot": [0, 1], "axis": [0, 0, 1], "angle_deg": 9, "period_s": 4 }])),
            ("loops", serde_json::json!([{ "node": "a", "type": "path", "points": [[0, 0, 0], [1, 0, 0]], "period_s": 60 }])),
            ("loops", serde_json::json!([{ "node": "a", "type": "path", "points": [[0, 0, 0], [9, 0, 0], [9, 0, 9]], "period_s": 5 }])),
            ("loops", serde_json::json!([{ "type": "later" }]))] {
            let mut v = doc.clone();
            v[k] = bad.clone();
            assert!(put(&v, &jpg).is_err(), "{k} {bad}");
        }
        let mut moving = doc.clone();
        moving["loops"] = serde_json::json!([{ "node": "bars", "type": "frames", "count": 8, "fps": 8, "cols": 4, "du": 0.1, "dv": 0.1 },
            { "node": "ring", "type": "pulse", "min": 0.4, "max": 1.2, "period_s": 3 }, { "node": "x", "type": "a later kind" },
            { "node": "boat", "type": "path", "points": [[0, 0, 20], [30, 0, 0], [0, 0, -20], [-30, 0, 0]], "period_s": 60, "phase": 0.25 }]);
        assert!(put(&moving, &jpg).is_ok(), "known loops, and kinds a newer page may know");
        assert!(receive_set(&d, &mut &b"not a zip"[..]).is_err());
        let good = zip(&[("set.json", doc.to_string().as_bytes()), ("beach.jpg", &jpg)]);
        for n in 0..good.len() {
            let _ = receive_set(&dir(), &mut &good[..n]); // cut anywhere: an error, never a panic
        }
        // A room must hold all it needs.
        let j = br#"{"asset":{"version":"2.0"},"images":[{"uri":"https://elsewhere/x.png"}]}"#;
        let mut glb = [&b"glTF\x02\0\0\0"[..], &(20 + j.len() as u32).to_le_bytes(), &(j.len() as u32).to_le_bytes(), b"JSON", j].concat();
        let mut room = set_doc("room", &glb);
        room["kind"] = "mesh".into();
        room["floor_y"] = serde_json::json!(0);
        room["lights"] = serde_json::json!([]);
        assert!(put(&room, &glb).unwrap_err().contains("self-contained"));
        glb = String::from_utf8_lossy(&glb).replace("\"uri\"", "\"nam\"").into_bytes();
        let sha = set_doc("room", &glb)["sha256"].clone();
        room["sha256"] = sha;
        assert_eq!(put(&room, &glb).unwrap()["kind"], "mesh");
        assert!(receive_background(&d, "room.jpg", &mut jpg.as_slice()).is_err(), "a set's name stays the set's");
        assert!(!remove_set(&d, "../sets"));
        assert!(remove_set(&d, "room") && set_json(&d, "room").is_none());
    }

    #[test]
    fn a_background_picture_is_kept_by_name_and_can_be_chosen() {
        let d = dir();
        let mut s = Store::open(d.clone()).unwrap();
        let jpg = [&[0xFFu8, 0xD8, 0xFF, 0xE0][..], b"rest"].concat();
        assert_eq!(receive_background(&d, "Cozy Studio.jpg", &mut jpg.as_slice()).unwrap(), "cozy_studio");
        assert!(receive_background(&d, "x", &mut &b"<html>not a picture</html>"[..]).is_err());
        assert!(receive_background(&d, "nebula", &mut jpg.as_slice()).is_err(), "a built-in name stays the built-in");
        let png = b"\x89PNG\r\n\x1a\nrest".to_vec();
        assert_eq!(receive_background(&d, "cozy_studio", &mut png.as_slice()).unwrap(), "cozy_studio");
        assert!(background_path(&d, "cozy_studio").unwrap().to_string_lossy().ends_with(".png"), "the same name replaces it");
        assert_eq!(custom_backgrounds(&d), ["cozy_studio"]);
        assert!(background_path(&d, "../etc/passwd").is_none());
        s.apply(Patch { background: Some("cozy_studio".into()), ..Default::default() }).unwrap();
        assert_eq!(s.state.background, "cozy_studio");
        assert!(s.apply(Patch { background: Some("gone".into()), ..Default::default() }).is_err());
    }

    #[test]
    fn a_move_made_facing_away_plays_facing_away_unless_the_front_is_asked() {
        let clips: Vec<String> = ["booty-shake", "booty-shake-facing-away", "rumba"].iter().map(|s| s.to_string()).collect();
        assert_eq!(resolve_move("booty-shake", &clips).as_deref(), Some("booty-shake-facing-away"));
        assert_eq!(resolve_move("booty_shake", &clips).as_deref(), Some("booty-shake-facing-away"));
        assert_eq!(resolve_move("booty-shake-facing-away", &clips).as_deref(), Some("booty-shake-facing-away"));
        assert_eq!(resolve_move("booty-shake-front", &clips).as_deref(), Some("booty-shake"));
        assert_eq!(resolve_move("rumba", &clips).as_deref(), Some("rumba"));
    }

    #[test]
    fn new_chat_gets_a_new_session() {
        let mut s = Store::open(dir()).unwrap();
        let first = s.state.chat_session.clone();
        s.add_line("user", "hi");
        s.new_chat().unwrap();
        assert!(s.chat.is_empty());
        assert_ne!(first, s.state.chat_session);
    }
    #[test]
    fn a_prop_is_a_model_and_its_attach_and_shows_only_whole() {
        let d = dir();
        let model = glb(r#"{"asset":{"version":"2.0"}}"#);
        let attach = r#"{"bone":"rightHand","position":[0.02,0.05,0],"rotation":[0,90,0],
            "clips":{"phone-call-loop":{},"Seated Idle":{"bone":"floor","position":[0,0,-0.3]}},
            "fits":{"AB000000000000000000000000000000000000000000000000000000000000CD":{"clips":{"phone-call-loop":{"position":[0.03,0.05,0]}}}}}"#;
        assert_eq!(receive_prop(&d, "Phone.glb", &mut model.as_slice()).unwrap(), ("phone".into(), "model"));
        assert!(props(&d).is_empty(), "a model without its attach.json is not usable yet");
        assert_eq!(receive_prop(&d, "phone.attach.json", &mut attach.as_bytes()).unwrap(), ("phone".into(), "attach"));
        let p = props(&d);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0]["clips"]["phone-call-loop"]["bone"], "rightHand", "a clip takes the prop's defaults");
        assert_eq!(p[0]["clips"]["phone-call-loop"]["rotation"][1], 90.0);
        assert_eq!(p[0]["clips"]["seated_idle"]["bone"], "floor", "clip names are the page's clip names");
        assert_eq!(p[0]["fits"]["ab000000000000000000000000000000000000000000000000000000000000cd"]["clips"]["phone-call-loop"]["position"][0], 0.03);
        let rev = p[0]["rev"].clone();
        std::thread::sleep(std::time::Duration::from_millis(5));
        receive_prop(&d, "phone", &mut glb(r#"{"asset":{"version":"2.0"},"x":1}"#).as_slice()).unwrap();
        assert_ne!(props(&d)[0]["rev"], rev, "a replaced model is a new rev");
        assert!(remove_prop(&d, "phone") && props(&d).is_empty() && !remove_prop(&d, "phone"));
        // The store's shape for one prop: a standard and a broad placement per clip.
        let store = r#"{"clips":{"mug-sip-idle":{"standard":{"bone":"leftHand","position":[0,0.04,0.01],"rotation":[0,0,0]},"broad":{"bone":"leftHand","position":[0,0.05,0.02],"rotation":[0,0,0]}}}}"#;
        receive_prop(&d, "mug", &mut model.as_slice()).unwrap();
        receive_prop(&d, "mug", &mut store.as_bytes()).unwrap();
        receive_prop(&d, "chair", &mut model.as_slice()).unwrap();
        let chair = r#"{"bone":"floor","scale_with":"body","ref_hips":0.92,"clips":{"seated-idle-loop":{"position":[0,0,-0.3]}}}"#;
        receive_prop(&d, "chair", &mut chair.as_bytes()).unwrap();
        let p = props(&d);
        let c = &p.iter().find(|x| x["name"] == "chair").unwrap()["clips"]["seated-idle-loop"];
        assert_eq!((c["scale_with"].as_str(), c["ref_hips"].as_f64()), (Some("body"), Some(0.92)), "{c}");
        assert!(receive_prop(&d, "chair", &mut br#"{"scale_with":"body","clips":{"a":{}}}"#.as_slice()).unwrap_err().contains("ref_hips"));
        assert!(receive_prop(&d, "chair", &mut br#"{"scale_with":"height","ref_hips":1,"clips":{"a":{}}}"#.as_slice()).is_err());
        receive_prop(&d, "mic", &mut model.as_slice()).unwrap();
        let mic = r#"{"clips":{"talk-loop":{"standard":{"bone":"floor","when":"performance"},"broad":{"bone":"floor","when":"performance"}}}}"#;
        receive_prop(&d, "mic", &mut mic.as_bytes()).unwrap();
        let m = &props(&d).iter().find(|x| x["name"] == "mic").unwrap()["clips"]["talk-loop"].clone();
        assert_eq!((m["when"].as_str(), m["broad"]["when"].as_str()), (Some("performance"), Some("performance")), "{m}");
        assert!(receive_prop(&d, "mic", &mut br#"{"clips":{"a":{"when":"sometimes"}}}"#.as_slice()).unwrap_err().contains("when"));
        // Pack 2's timing fields: kept, checked.
        let book = r#"{"clips":{"book-read-flip":{"standard":{"bone":"leftHand","show":[0.4,7.5],"prop_anim":{"name":"page-flip","at":[2.5,6.0]}}},"cloud-loop":{"prop_loop":{"name":"rain"}}}}"#;
        receive_prop(&d, "book", &mut model.as_slice()).unwrap();
        receive_prop(&d, "book", &mut book.as_bytes()).unwrap();
        let b = props(&d).iter().find(|x| x["name"] == "book").unwrap()["clips"].clone();
        assert_eq!(b["book-read-flip"]["show"], serde_json::json!([0.4, 7.5]), "{b}");
        assert_eq!(b["book-read-flip"]["prop_anim"], serde_json::json!({"name": "page-flip", "at": [2.5, 6.0]}), "{b}");
        assert_eq!(b["cloud-loop"]["prop_loop"], serde_json::json!({"name": "rain"}), "{b}");
        // The store's thundercloud names its loop bare (vrm-props-pack-2, gloomy-sigh): the same thing.
        let cloud = parse_attach(r#"{"clips":{"gloomy-sigh":{"standard":{"bone":"head","prop_loop":"storm"}}}}"#).unwrap();
        assert_eq!(cloud["clips"]["gloomy-sigh"]["prop_loop"], serde_json::json!({"name": "storm"}), "{cloud}");
        assert!(parse_attach(r#"{"clips":{"g":{"prop_loop":""}}}"#).is_err());
        // A turret's part is kept for the page (store 0.119, kind turret).
        let t = parse_attach(r#"{"clips":{},"item":{"serial":"s1","def":"turret-m2-browning","kind":"turret","turret":{"control":{"manned":{"grip_main":"grip_main","eye_node":"eye"}},"aim":{"yaw_limits_deg":[-180,180]},"ammo":{"capacity":100,"reload_s":8}}}}"#).unwrap();
        assert_eq!(t["item"]["turret"]["control"]["manned"]["grip_main"], "grip_main", "{t}");
        assert_eq!(t["item"]["turret"]["ammo"]["capacity"], 100, "{t}");
        // A vehicle's part too (store vehicles v1, kind vehicle), with no clips.
        let v = parse_attach(r#"{"item":{"serial":"s2","def":"vehicle-quarter-ton-4x4","kind":"vehicle","vehicle":{"physics":{"mass_kg":1113},"wheels":[{"node":"wheel_fl","radius_m":0.3575}]}}}"#).unwrap();
        assert_eq!(v["item"]["vehicle"]["physics"]["mass_kg"], 1113, "{v}");
        assert_eq!(v["item"]["vehicle"]["wheels"][0]["node"], "wheel_fl", "{v}");
        // A mounted gun nests deeper than a hand-held weapon (the Opel Blitz's Flak 38: mounts > weapon > impact >
        // surfaces > dirt > decal > glb is 8 levels): a vehicle keeps it; a weapon that deep is still refused.
        let deep = r#"{"item":{"serial":"s3","def":"vehicle-opel-blitz-flak38","kind":"vehicle","vehicle":{"mounts":[{"weapon":{"impact":{"surfaces":{"dirt":{"decal":{"units":"metres","size_m":0.02}}}}}}]}}}"#;
        let v = parse_attach(deep).unwrap();
        assert_eq!(v["item"]["vehicle"]["mounts"][0]["weapon"]["impact"]["surfaces"]["dirt"]["decal"]["units"], "metres", "{v}");
        assert!(clean_weapon(&serde_json::json!({"a":{"b":{"c":{"d":{"e":{"f":{"g":{"h":{"i":1}}}}}}}}}), 0).is_err());
        for bad in [r#"{"clips":{"a":{"show":[3,1]}}}"#, r#"{"clips":{"a":{"show":[1]}}}"#, r#"{"clips":{"a":{"prop_anim":{"name":"x"}}}}"#, r#"{"clips":{"a":{"prop_loop":{}}}}"#] {
            assert!(receive_prop(&d, "book", &mut bad.as_bytes()).is_err(), "{bad}");
        }
        let c = &props(&d).iter().find(|x| x["name"] == "mug").unwrap()["clips"]["mug-sip-idle"].clone();
        assert_eq!((c["bone"].as_str(), c["position"][1].as_f64(), c["broad"]["position"][1].as_f64()), (Some("leftHand"), Some(0.04), Some(0.05)), "{c}");
    }

    #[test]
    fn a_lent_body_keeps_its_link_through_a_new_version() {
        assert_eq!(link_id(" lnk_a-1 ").as_deref(), Some("lnk_a-1"));
        assert!(link_id("").is_none() && link_id("a/b").is_none() && link_id("a?b").is_none() && link_id(&"x".repeat(65)).is_none());
        let d = dir();
        let mut s = Store::open(d.clone()).unwrap();
        for id in ["a", "b"] {
            std::fs::write(d.join("avatars").join(format!("{id}.vrm")), b"x").unwrap();
        }
        s.add_avatar(Avatar { id: "a".into(), name: "Mine".into(), size: 1, link: "lnk_1".into(), ..Default::default() }).unwrap();
        s.replace_avatar("a", Avatar { id: "b".into(), size: 1, ..Default::default() }).unwrap();
        let b = s.state.avatars.iter().find(|x| x.id == "b").unwrap();
        assert_eq!((b.name.as_str(), b.link.as_str()), ("Mine", "lnk_1"));
    }

    #[test]
    fn an_avatar_holds_its_puppet_viewer_token_until_cleared_or_removed() {
        let d = dir();
        let mut s = Store::open(d.clone()).unwrap();
        std::fs::write(d.join("avatars").join("a.vrm"), b"x").unwrap();
        s.add_avatar(Avatar { id: "a".into(), name: "A".into(), size: 1, ..Default::default() }).unwrap();
        let tok = serde_json::json!({"ws": "wss://botsandborgs.com/api/puppet/ws", "rig": "https://botsandborgs.com/api/puppet/rig", "token": "pv_x", "vrm_sha256": "ab", "expires": 9, "id": "pt_1"});
        let p = |id: &str, v: serde_json::Value| Patch { puppet: Some([(id.to_string(), v)].into()), ..Default::default() };
        assert!(s.apply(p("zz", tok.clone())).is_err(), "unknown avatar");
        assert!(s.apply(p("a", serde_json::json!({"ws": "javascript:x", "rig": "https://r", "token": "t"}))).is_err(), "not a socket");
        assert!(s.apply(p("a", serde_json::json!({"ws": "wss://x", "rig": "https://r"}))).is_err(), "no token");
        s.apply(p("a", tok.clone())).unwrap();
        assert_eq!(s.state.puppet["a"]["token"], "pv_x");
        s.apply(p("a", serde_json::Value::Null)).unwrap();
        assert!(s.state.puppet.is_empty());
        s.apply(p("a", tok)).unwrap();
        s.remove_avatar("a").unwrap();
        assert!(s.state.puppet.is_empty(), "a removed avatar takes its token with it");
    }

    #[test]
    fn a_body_keeps_its_own_fitted_clips_beside_the_shipped_ones() {
        let d = dir();
        let vrma = || {
            let j = br#"{"asset":{"version":"2.0"},"extensionsUsed":["VRMC_vrm_animation"]}"#;
            let mut v = b"glTF".to_vec();
            v.extend_from_slice(&2u32.to_le_bytes());
            let pad = (4 - j.len() % 4) % 4;
            v.extend_from_slice(&((12 + 8 + j.len() + pad) as u32).to_le_bytes());
            v.extend_from_slice(&((j.len() + pad) as u32).to_le_bytes());
            v.extend_from_slice(b"JSON");
            v.extend_from_slice(j);
            v.extend(std::iter::repeat_n(b' ', pad));
            v
        };
        let sha = "ab".repeat(32);
        receive_clip(&d, "cabbage-patch", &mut vrma().as_slice()).unwrap();
        receive_fitted_clip(&d, "cabbage-patch", &sha, &mut vrma().as_slice()).unwrap();
        // An outfit built on the same store base plays the base's fitted clip; a body on another base does not.
        let body = |sha: &str, base: &str| Avatar { id: sha[..6].into(), name: base.into(), size: 1, voice: String::new(), sha256: sha.into(), store: base.into(), detail: String::new(), link: String::new(), by_agent: false, look: serde_json::Value::Null, blocked: serde_json::Value::Null };
        let all = [body(&sha, "spacer-black"), body(&"cd".repeat(32), "spacer-black"), body(&"ef".repeat(32), "spacer-white")];
        assert!(fitted_for_body(&d, "cabbage-patch", &all[1], &all).is_some(), "the outfit plays the base's fit");
        assert!(fitted_for_body(&d, "cabbage-patch", &all[2], &all).is_none(), "another base does not");
        assert!(fitted_clip_path(&d, "cabbage-patch", &sha).is_some() && clip_path(&d, "cabbage-patch").is_some());
        assert!(fitted_clip_path(&d, "cabbage-patch", &"cd".repeat(32)).is_none(), "another body has none");
        assert_eq!(fitted_clips(&d).get(&sha), Some(&1));
        assert!(receive_fitted_clip(&d, "x", "not-a-sha", &mut vrma().as_slice()).is_err());
        assert!(fitted_clip_path(&d, "../x", &sha).is_none());
        assert!(remove_fitted_clips(&d, &sha).unwrap() && fitted_clip_path(&d, "cabbage-patch", &sha).is_none() && clip_path(&d, "cabbage-patch").is_some());
    }

    #[test]
    fn only_a_lent_body_wears_a_look() {
        let d = dir();
        let mut s = Store::open(d.clone()).unwrap();
        for id in ["own", "lent"] {
            std::fs::write(d.join("avatars").join(format!("{id}.vrm")), b"x").unwrap();
        }
        s.add_avatar(Avatar { id: "own".into(), name: "Mine".into(), size: 1, ..Default::default() }).unwrap();
        s.add_avatar(Avatar { id: "lent".into(), name: "His".into(), size: 1, link: "lnk_1".into(), ..Default::default() }).unwrap();
        let look = serde_json::json!({"colors": {"Body": {"hue": 20, "sat": 1.1, "light": 1}}, "morphs": {"Smile": 0.4}, "pieces": null});
        let p = |id: &str, v: serde_json::Value| Patch { looks: Some([(id.to_string(), v)].into()), ..Default::default() };
        assert!(s.apply(p("own", look.clone())).unwrap_err().contains("not a lent body"));
        assert!(s.apply(p("lent", serde_json::json!("red"))).is_err(), "a look is an object");
        s.apply(p("lent", look.clone())).unwrap();
        assert_eq!(s.state.avatars[1].look, look);
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(d.join("state.json")).unwrap()).unwrap();
        assert_eq!(saved["avatars"][1]["look"]["morphs"]["Smile"], 0.4, "kept across a restart");
        assert!(saved["avatars"][0].get("look").is_none(), "the page's own avatar carries none");
        s.apply(p("lent", serde_json::Value::Null)).unwrap();
        assert!(s.state.avatars[1].look.is_null());
    }

    #[test]
    fn a_prop_sits_by_the_family_of_the_body() {
        let v = parse_attach(r#"{"clips":{"toot":{"standard":{"bone":"rightHand","prop_loop":"pulse"}}},
            "families":{"small":{"bone":"rightHand","file":"Mic_Hand_23.glb","bodies":["vrm-racer-blue","swim-blue"],"position":[-0.04,0,0],"rotation":[1,2,3]}}}"#).unwrap();
        assert_eq!(v["families"]["small"]["bodies"], serde_json::json!(["racer-blue", "swim-blue"]));
        assert_eq!(v["families"]["small"]["file"], "mic_hand_23");
        assert_eq!(v["families"]["small"]["position"][0], -0.04);
        assert_eq!(parse_attach(&v.to_string()).unwrap()["families"], v["families"], "a saved attach reads back the same");
        assert_eq!(parse_attach(r#"{"clips":{"a":{}}}"#).unwrap()["families"], serde_json::json!({}));
        for bad in [r#"{"clips":{"a":{}},"families":[]}"#, r#"{"clips":{"a":{}},"families":{"x":{"bone":"rightHand"}}}"#, r#"{"clips":{"a":{}},"families":{"x":{"bodies":["a"],"bone":"tail"}}}"#] {
            assert!(parse_attach(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_body_refuses_the_clips_blocked_for_it() {
        let d = dir();
        let mut s = Store::open(d.clone()).unwrap();
        std::fs::write(d.join("avatars").join("shark.vrm"), b"x").unwrap();
        s.add_avatar(Avatar { id: "shark".into(), name: "Shark".into(), size: 1, ..Default::default() }).unwrap();
        let p = |id: &str, v: serde_json::Value| Patch { blocked: Some([(id.to_string(), v)].into()), ..Default::default() };
        let list = serde_json::json!({"clips": ["cabbage-patch", "wave"], "reason": "not made to dance", "packs": ["x"]});
        for bad in [serde_json::json!("x"), serde_json::json!({}), serde_json::json!({"clips": ["../x"]}), serde_json::json!({"clips": [1]}), serde_json::json!({"clips": [], "reason": 3})] {
            assert!(s.apply(p("shark", bad.clone())).is_err(), "{bad}");
        }
        assert!(s.apply(p("nobody", list.clone())).is_err());
        s.apply(p("shark", list)).unwrap();
        let a = s.state.avatars[0].clone();
        assert_eq!(a.refuses("cabbage-patch").as_deref(), Some("not made to dance"));
        assert!(a.refuses("bnb-wave").is_some(), "the same clip under its bnb- name");
        assert!(a.refuses("hug").is_none() && a.refuses("cabbage-patch-2").is_none());
        let again = Store::open(d.clone()).unwrap();
        assert!(again.state.avatars[0].refuses("cabbage-patch").is_some(), "kept across a restart");
        std::fs::write(d.join("avatars").join("shark2.vrm"), b"y").unwrap();
        assert!(s.replace_avatar("shark", Avatar { id: "shark2".into(), name: String::new(), size: 1, ..Default::default() }).unwrap());
        assert!(s.state.avatars[0].refuses("cabbage-patch").is_some(), "and by a new version of the body");
        s.apply(p("shark2", serde_json::Value::Null)).unwrap();
        assert!(s.state.avatars[0].refuses("cabbage-patch").is_none());
    }

    #[test]
    fn an_avatar_knows_its_file_hash_and_its_store_body() {
        let d = dir();
        std::fs::write(d.join("avatars").join("a.vrm"), b"one").unwrap();
        std::fs::write(d.join("avatars").join("b.vrm"), b"two").unwrap();
        let mut s = Store::open(d.clone()).unwrap();
        s.add_avatar(Avatar { id: "a".into(), name: "A".into(), size: 3, ..Default::default() }).unwrap();
        let one = "7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed";
        assert_eq!(s.state.avatars[0].sha256, one, "the file's sha256");
        let p = Patch { stores: Some([("a".to_string(), "vrm-Racer-Blue".to_string())].into()), ..Default::default() };
        s.apply(p).unwrap();
        assert_eq!(s.state.avatars[0].store, "racer-blue", "a store slug is the body's name");
        assert!(s.replace_avatar("a", Avatar { id: "b".into(), size: 3, ..Default::default() }).unwrap());
        assert_eq!((s.state.avatars[0].store.as_str(), s.state.avatars[0].sha256 != one), ("racer-blue", true), "a newer file keeps its body and gets its own hash");
        let p = Patch { stores: Some([("zz".to_string(), "racer-blue".to_string())].into()), ..Default::default() };
        assert!(s.apply(p).is_err(), "no such avatar");
        let p = Patch { stores: Some([("b".to_string(), "bad body!".to_string())].into()), ..Default::default() };
        assert!(s.apply(p).is_err());
        // An avatar saved before 0.4.3 gets its hash when the store opens.
        let mut st: serde_json::Value = serde_json::from_slice(&std::fs::read(d.join("state.json")).unwrap()).unwrap();
        st["avatars"][0].as_object_mut().unwrap().remove("sha256");
        std::fs::write(d.join("state.json"), serde_json::to_vec(&st).unwrap()).unwrap();
        assert!(!Store::open(d).unwrap().state.avatars[0].sha256.is_empty());
    }

    #[test]
    fn a_body_fit_may_say_the_prop_does_not_fit_it() {
        let h = &"cd".repeat(32);
        let j = format!(r#"{{"clips":{{"mug-sip-idle":{{"bone":"rightHand"}}}},
            "fits":{{"{h}":{{"unsupported":{{"reason":"this head has no mouth to sip from"}}}},
                    "{}":{{"clips":{{"mug-sip-idle":{{"position":[0,0.1,0]}}}},"unsupported":{{"clips":["mug-sip-idle-once"]}}}},
                    "{}":{{"unsupported":true}}}}}}"#, "a".repeat(64), "b".repeat(64));
        let p = parse_attach(&j).unwrap();
        assert_eq!(p["fits"][h]["unsupported"]["reason"], "this head has no mouth to sip from");
        assert_eq!(p["fits"][h]["unsupported"]["clips"].as_array().unwrap().len(), 0, "no clips: every clip");
        assert_eq!(p["fits"]["a".repeat(64)]["unsupported"]["clips"][0], "mug-sip-idle-once");
        assert_eq!(p["fits"]["a".repeat(64)]["clips"]["mug-sip-idle"]["position"][1], 0.1);
        assert!(p["fits"]["b".repeat(64)]["unsupported"].is_object());
        assert!(parse_attach(&format!(r#"{{"clips":{{"a":{{}}}},"fits":{{"{h}":{{"unsupported":{{"clips":"x"}}}}}}}}"#)).is_err());
    }

    #[test]
    fn a_prop_keeps_the_bodies_it_does_not_fit() {
        let v = parse_attach(r#"{"clips":{"guitar-strum":{}},"unsupported_on":[{"bodies":["vrm-swim-blue","athlete-navy"],"clips":["guitar-strum","Guitar Strum In"],"reason":"her arms do not reach it"},{"bodies":["paw-x"]}]}"#).unwrap();
        assert_eq!(v["unsupported"][0]["bodies"], serde_json::json!(["swim-blue", "athlete-navy"]));
        assert_eq!(v["unsupported"][0]["clips"], serde_json::json!(["guitar-strum", "guitar_strum_in"]));
        assert_eq!(v["unsupported"][1]["clips"], serde_json::json!([]), "no clips: every clip");
        assert_eq!(parse_attach(r#"{"clips":{"a":{}}}"#).unwrap()["unsupported"], serde_json::json!([]));
        let again = parse_attach(&v.to_string()).unwrap();
        assert_eq!(again["unsupported"], v["unsupported"], "a saved attach reads back the same");
        for bad in [r#"{"clips":{"a":{}},"unsupported_on":{}}"#, r#"{"clips":{"a":{}},"unsupported_on":[{"clips":["a"]}]}"#, r#"{"clips":{"a":{}},"unsupported_on":[{"bodies":[]}]}"#] {
            assert!(parse_attach(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_placement_may_wear_another_build_of_its_prop() {
        // Bots & Borgs Winter pack: a Santa hat built per hair family; a placement names its build.
        let d = dir();
        let model = glb(r#"{"asset":{"version":"2.0"}}"#);
        let attach = r#"{"bone":"head","clips":{"hat-tip":{"standard":{"bone":"head","position":[0,0.12,0],"file":"santa_hat_sb.glb"},"broad":{"bone":"head"}},"hat-wave":{}},
            "fits":{"ab000000000000000000000000000000000000000000000000000000000000cd":{"clips":{"hat-wave":{"file":"Santa_Hat_LB.glb"}}}}}"#;
        receive_prop(&d, "santa_hat", &mut model.as_slice()).unwrap();
        receive_prop(&d, "santa_hat", &mut attach.as_bytes()).unwrap();
        assert_eq!(receive_prop_build(&d, "santa_hat", Some("santa_hat_sb.glb"), &mut model.as_slice()).unwrap(), ("santa_hat".into(), "build"));
        assert!(receive_prop_build(&d, "santa_hat", Some("x"), &mut attach.as_bytes()).unwrap_err().contains("build"), "a build is only a model");
        let p = props(&d);
        assert_eq!(p.len(), 1, "a build is not a prop of its own: {p:?}");
        let c = &p[0]["clips"]["hat-tip"];
        assert_eq!((c["file"].as_str(), c["broad"].get("file")), (Some("santa_hat_sb"), None), "{c}");
        assert!(p[0]["clips"]["hat-wave"].get("file").is_none(), "the prop's own default is not a build");
        assert_eq!(p[0]["fits"]["ab000000000000000000000000000000000000000000000000000000000000cd"]["clips"]["hat-wave"]["file"], "santa_hat_lb");
        assert!(p[0]["files"]["santa_hat_sb"].is_string() && p[0]["files"].get("santa_hat_lb").is_none(), "{}", p[0]["files"]);
        assert!(prop_build(&d, "santa_hat", "santa_hat_sb").is_some() && prop_build(&d, "santa_hat", "../x").is_none() && prop_build(&d, "santa_hat", "santa_hat_lb").is_none());
        assert!(receive_prop(&d, "x", &mut br#"{"clips":{"a":{"file":7}}}"#.as_slice()).unwrap_err().contains("file"));
        assert!(remove_prop(&d, "santa_hat") && prop_build(&d, "santa_hat", "santa_hat_sb").is_none(), "removing a prop takes its builds");
    }

    #[test]
    fn a_held_prop_needs_no_clips() {
        // A seasonal prop keeps the store's season (llms.txt "Seasonal items"); a bad one is dropped, the prop kept.
        let w = parse_attach(r#"{"clips":{"wave":{"bone":"rightHand","position":[0,0,0],"rotation":[0,0,0]}},"season":{"from":"12-01","to":"01-02","in_season":true}}"#).unwrap();
        assert_eq!(w["season"], serde_json::json!({"from": "12-01", "to": "01-02"}));
        assert!(parse_attach(r#"{"clips":{"wave":{"bone":"rightHand","position":[0,0,0],"rotation":[0,0,0]}},"season":{"from":"13-01","to":"01-02"}}"#).unwrap()["season"].is_null());
        assert!(parse_attach(r#"{"clips":{"wave":{"bone":"rightHand","position":[0,0,0],"rotation":[0,0,0]}}}"#).unwrap()["season"].is_null());
        // Bots & Borgs 0.89.3: a ball has only keep_on (held on the right palm, a grip and a hold clip).
        let ball = r#"{"keep_on":{"slot":"hand_right","hand":"right","held":true,"placements":{"standard":{"bone":"rightHand","position":[0.02,0.05,0.03],"rotation":[0,0,0],"quaternion":[0,0,0,1],"grip":{},"hold_clip":{"clip":"prop-hold-out","file":"prop-hold-out.vrma","pack":"vrm-misc-props"}},"broad":{"bone":"rightHand","position":[0.02,0.06,0.03],"rotation":[0,0,0]}}}}"#;
        let a = parse_attach(ball).unwrap();
        assert_eq!(a["keep_on"]["slot"], "hand_right");
        assert!(a["clips"].as_object().unwrap().is_empty());
    }

    #[test]
    fn a_weapon_with_shield_clip_keeps_its_whole_name() {
        let a = clean_name("weapon-compact-9mm-pistol-with-half-clear-riot-shield-standing-block-attack.vrma").unwrap();
        let b = clean_name("weapon-compact-9mm-pistol-with-half-clear-riot-shield-standing-carry").unwrap();
        assert_eq!(a, "weapon-compact-9mm-pistol-with-half-clear-riot-shield-standing-block-attack");
        assert_ne!(a, b);
    }

    #[test]
    fn a_balloon_keeps_its_spring_and_its_pop() {
        let v = serde_json::json!({ "clips": { "balloon-hold": { "bone": "rightHand", "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": 1 } },
            "spring": { "chain": ["ribbon00", "ribbon01", "ribbon13"], "stiffness": 0.15, "drag": 0.4, "gravity": [0, 0.6, 0], "radius": 0.004 },
            "hit": { "hp": 1, "on_break": { "hide": ["balloon", "ribbon*"], "effect": "pop", "sound": "balloon-pop.ogg", "drop": "ribbon", "x": "y" } } });
        let p = parse_attach(&v.to_string()).unwrap();
        assert_eq!(p["spring"]["chain"].as_array().unwrap().len(), 3);
        assert_eq!(p["spring"]["gravity"], serde_json::json!([0.0, 0.6, 0.0]));
        assert_eq!(p["hit"]["on_break"]["hide"], serde_json::json!(["balloon", "ribbon*"]));
        assert_eq!(p["hit"]["on_break"]["sound"], "balloon-pop.ogg");
        assert!(p["hit"]["on_break"].get("x").is_none());
        let bad = parse_attach(&serde_json::json!({ "clips": v["clips"], "spring": { "chain": ["only"] }, "hit": "no" }).to_string()).unwrap();
        assert!(bad["spring"].is_null() && bad["hit"].is_null());
    }

    #[test]
    fn a_shield_keeps_its_class_and_block() {
        let d = dir();
        let attach = r##"{"keep_on":{"slot":"hand_left","placements":{"standard":{"bone":"leftHand","position":[0,0,0],"rotation":[0,0,0]}}},
            "item":{"serial":"CRS-1","def":"clear-riot-shield","name":"Clear Riot Shield","kind":"prop","class":"shield",
                "block":{"retain":{"melee":0,"ballistic":0.4,"blunt":0.1}}}}"##;
        receive_prop(&d, "clear-riot-shield.glb", &mut glb(r#"{"asset":{"version":"2.0"}}"#).as_slice()).unwrap();
        receive_prop(&d, "clear-riot-shield", &mut attach.as_bytes()).unwrap();
        let p = props(&d);
        assert_eq!(p[0]["item"]["class"], "shield");
        assert_eq!(p[0]["item"]["block"]["retain"]["ballistic"], 0.4);
    }

    #[test]
    fn an_item_is_a_held_prop_with_its_serial_and_its_own_sounds() {
        use sha2::Digest;
        let d = dir();
        let ogg = b"OggS\0\x02fake vorbis page".to_vec();
        let sha = format!("{:x}", sha2::Sha256::digest(&ogg));
        let attach = format!(r##"{{"keep_on":{{"slot":"hand_right","placements":{{"standard":{{"bone":"rightHand","position":[0,0,0],"rotation":[0,0,0]}}}}}},
            "item":{{"serial":"WLS-000007","def":"wayfarer-longsword","name":"Wayfarer Longsword","kind":"weapon","class":"melee","edition":"#7 of ∞",
                "sounds":{{"swing":[{{"ogg":"{sha}.ogg","gain":0.8}}],"draw":["{}.ogg"]}},"secret":"dropped"}}}}"##, "ab".repeat(32));
        receive_prop(&d, "wayfarer-longsword.glb", &mut glb(r#"{"asset":{"version":"2.0"}}"#).as_slice()).unwrap();
        receive_prop(&d, "wayfarer-longsword", &mut attach.as_bytes()).unwrap();
        // The sound comes by its own name; one whose bytes are not that name, or not Ogg, is refused.
        assert_eq!(receive_prop_build(&d, "wayfarer-longsword", Some(&format!("{sha}.ogg")), &mut ogg.as_slice()).unwrap().1, "sound");
        assert!(receive_prop_build(&d, "wayfarer-longsword", Some(&format!("{}.ogg", "cd".repeat(32))), &mut ogg.as_slice()).is_err());
        assert!(receive_prop_build(&d, "wayfarer-longsword", Some(&format!("{}.ogg", "cd".repeat(32))), &mut &b"ID3 mp3"[..]).is_err());
        let p = props(&d);
        let it = &p[0]["item"];
        assert_eq!(it["serial"], "WLS-000007");
        assert_eq!(it["class"], "melee");
        assert!(it.get("secret").is_none(), "only the item fields are kept");
        assert_eq!(it["sounds"]["swing"][0]["gain"], 0.8);
        assert!(it["sounds"].get("draw").is_none(), "a sound not here is not offered to the page");
        assert!(prop_sound(&d, "wayfarer-longsword", &format!("{sha}.ogg")).is_some());
        assert!(prop_sound(&d, "wayfarer-longsword", "../x.ogg").is_none());
        // A bad serial or sound name refuses the attach.
        assert!(parse_attach(r#"{"keep_on":{"placements":{"bone":"rightHand"}},"item":{"serial":"../x","def":"a"}}"#).is_err());
        // #4784 946: a clip needing what the page does not do is left out; its other clips stay.
        let req = parse_attach(r#"{"bone":"rightHand","clips":{"m4-seated-aim":{"standard":{"bone":"rightHand"},"playback_requires":{"bnb_body_joint_deltas":1,"body_sha256":"ab"}},"m4-seated-talk":{"bone":"rightHand"}}}"#).unwrap();
        assert!(req["clips"].get("m4-seated-aim").is_none());
        assert!(req["clips"].get("m4-seated-talk").is_some());
        let h = "a".repeat(64);
        let req = parse_attach(&format!(r#"{{"bone":"rightHand","clips":{{"x":{{"bone":"rightHand"}}}},"fits":{{"{h}":{{"clips":{{"m4-seated-aim":{{"bone":"rightHand","playback_requires":{{"bnb_body_joint_deltas":1}}}},"m4-seated-talk":{{"bone":"rightHand"}}}}}}}}}}"#)).unwrap();
        assert!(req["fits"][&h]["clips"].get("m4-seated-aim").is_none());
        assert!(req["fits"][&h]["clips"].get("m4-seated-talk").is_some());
        assert_eq!(req["fits"][&h]["unsupported"]["clips"], serde_json::json!(["m4-seated-aim"]));
        assert!(parse_attach(r#"{"keep_on":{"placements":{"bone":"rightHand"}},"item":{"serial":"A1","def":"a","sounds":{"fire":["x.mp3"]}}}"#).is_err());
        assert!(remove_prop(&d, "wayfarer-longsword"));
        assert!(prop_sound(&d, "wayfarer-longsword", &format!("{sha}.ogg")).is_none(), "its sounds go with it");
    }

    #[test]
    fn a_sword_keeps_its_worn_accessories_and_a_big_scabbard_goes_up() {
        use sha2::Digest;
        let d = dir();
        let big = glb(&format!(r#"{{"asset":{{"version":"2.0"}},"extras":{{"pad":"{}"}}}}"#, "x".repeat(12 * 1024 * 1024)));
        let sha = format!("{:x}", sha2::Sha256::digest(&big));
        let attach = format!(r##"{{"keep_on":{{"slot":"hand_right","placements":{{"standard":{{"bone":"rightHand"}}}}}},
            "item":{{"serial":"WLS-000007","def":"wayfarer-longsword","kind":"weapon","class":"melee","weapon":{{"class":"melee"}},"stats":{{"recoil_mult":0.8,"magazine":null,"sound_db":-12.5,"../x":1}},
                "accessories":[{{"id":"wayfarer-scabbard","bone":"hips","kind":"worn","glb":"{sha}.glb"}}]}}}}"##);
        receive_prop(&d, "wayfarer-longsword.glb", &mut glb(r#"{"asset":{"version":"2.0"}}"#).as_slice()).unwrap();
        receive_prop(&d, "wayfarer-longsword", &mut attach.as_bytes()).unwrap();
        // 12 MB, as the store's scabbard is (#2119 801): an effect model may be as big as a prop.
        receive_prop_build(&d, "wayfarer-longsword", Some(&format!("{sha}.glb")), &mut big.as_slice()).unwrap();
        let it = &props(&d)[0]["item"];
        assert_eq!(it["accessories"][0]["bone"], "hips");
        assert_eq!(it["stats"], serde_json::json!({"recoil_mult": 0.8, "sound_db": -12.5}), "numbers only, by clean names");
        assert_eq!(it["fx_files"], serde_json::json!([format!("{sha}.glb")]));
        assert!(parse_attach(r#"{"keep_on":{"placements":{"bone":"rightHand"}},"item":{"serial":"A1","def":"a","accessories":[{"glb":"../x.glb"}]}}"#).is_err());
    }

    #[test]
    fn a_gun_carries_its_installed_parts_and_its_skin() {
        use sha2::Digest;
        let d = dir();
        let png = b"\x89PNG\r\n\x1a\nfake png body".to_vec();
        let psha = format!("{:x}", sha2::Sha256::digest(&png));
        let part = glb(r#"{"asset":{"version":"2.0"},"nodes":[{"name":"suppressor"}]}"#);
        let gsha = format!("{:x}", sha2::Sha256::digest(&part));
        let attach = format!(r##"{{"keep_on":{{"slot":"hand_right","placements":{{"standard":{{"bone":"rightHand"}}}}}},
            "item":{{"serial":"AKM-1","def":"akm-rifle","kind":"weapon","class":"ranged","weapon":{{"class":"ranged","magazine":30,"fire_control":{{"default_mode":"auto"}}}},
                "attachments":[{{"socket":"muzzle","mount_node":"muzzle","serial":"SUP-1","def":"suppressor-a","glb":"{gsha}.glb","mods":{{"sound_db":-20}}}}],
                "skin":{{"def":"tiger","layer":2,"materials":{{"Receiver":{{"base_color":"{psha}.png","sparkle":"x.png"}},"Empty":{{}}}}}}}}}}"##);
        receive_prop(&d, "akm-rifle.glb", &mut glb(r#"{"asset":{"version":"2.0"}}"#).as_slice()).unwrap();
        receive_prop(&d, "akm-rifle", &mut attach.as_bytes()).unwrap();
        assert_eq!(receive_prop_build(&d, "akm-rifle", Some(&format!("{gsha}.glb")), &mut part.as_slice()).unwrap().1, "fx");
        assert_eq!(receive_prop_build(&d, "akm-rifle", Some(&format!("{psha}.png")), &mut png.as_slice()).unwrap().1, "texture");
        // Under another name, or not the image its name says, it is refused.
        assert!(receive_prop_build(&d, "akm-rifle", Some(&format!("{}.png", "ab".repeat(32))), &mut png.as_slice()).is_err());
        let jpg_named = format!("{psha}.jpg");
        assert!(receive_prop_build(&d, "akm-rifle", Some(&jpg_named), &mut png.as_slice()).is_err());
        let it = &props(&d)[0]["item"];
        assert_eq!(it["attachments"][0]["mount_node"], "muzzle");
        assert_eq!(it["skin"]["materials"], serde_json::json!({"Receiver": {"base_color": format!("{psha}.png")}}), "only known roles, only slots with one");
        assert_eq!(it["skin"]["layer"], 2);
        assert_eq!(it["tex_files"], serde_json::json!([format!("{psha}.png")]));
        assert_eq!(it["fx_files"], serde_json::json!([format!("{gsha}.glb")]));
        assert!(prop_tex(&d, "akm-rifle", &format!("{psha}.png")).is_some());
        assert!(prop_tex(&d, "akm-rifle", "../x.png").is_none());
        assert!(parse_attach(r#"{"keep_on":{"placements":{"bone":"rightHand"}},"item":{"serial":"A1","def":"a","skin":{"materials":{"S":{"normal":"../n.png"}}}}}"#).is_err());
        assert!(remove_prop(&d, "akm-rifle"));
        assert!(prop_tex(&d, "akm-rifle", &format!("{psha}.png")).is_none(), "its textures go with it");
    }

    #[test]
    fn xp_keeps_only_its_own_fields() {
        let d = dir();
        let x = save_xp(&d, &serde_json::json!({"total": 620, "level": 2, "rank": "Scout", "next_level_xp": 1500, "xp_to_next_level": 880, "recent": [1], "email": "x"})).unwrap();
        assert_eq!(xp(&d)["rank"], "Scout");
        assert!(x.get("recent").is_none() && x.get("email").is_none());
        assert!(save_xp(&d, &serde_json::json!({"level": 2})).is_err(), "a total is needed");
    }

    #[test]
    fn a_prop_refuses_avatars_clips_and_bad_attach() {
        let d = dir();
        assert!(receive_prop(&d, "x", &mut glb(r#"{"extensions":{"VRMC_vrm":{}}}"#).as_slice()).unwrap_err().contains("avatar"));
        assert!(receive_prop(&d, "x", &mut glb(r#"{"extensions":{"VRMC_vrm_animation":{}}}"#).as_slice()).unwrap_err().contains("motion clip"));
        assert!(receive_prop(&d, "x", &mut &b"<html>no</html>"[..]).is_err());
        for (bad, why) in [(r#"{"clips":{}}"#, "names no clips"), (r#"{"clips":{"a":{"bone":"tail"}}}"#, "not one of"),
                           (r#"{"clips":{"a":{"position":[1,2]}}}"#, "three numbers"), (r#"{"clips":{"a":{"scale":0}}}"#, "scale"),
                           (r#"{"clips":{"a":{}},"fits":{"nothex":{}}}"#, "sha256"), ("not json", "a prop is")] {
            let e = receive_prop(&d, "x.attach.json", &mut bad.as_bytes()).unwrap_err();
            assert!(e.contains(why), "{bad}: {e}");
        }
        assert_eq!(std::fs::read_dir(d.join("props")).unwrap().count(), 0, "nothing refused is kept");
        assert!(prop_model(&d, "../x").is_none() && !remove_prop(&d, "../x"));
    }

}

#[cfg(test)]
mod move_tests {
    use super::*;
    #[test]
    fn a_move_name_plays_the_real_clip() {
        let clips: Vec<String> = ["bnb-wave", "groove", "bnb-blow-kiss", "laugh"].iter().map(|s| s.to_string()).collect();
        assert_eq!(resolve_move("wave", &clips).as_deref(), Some("bnb-wave"));
        assert_eq!(resolve_move("groove", &clips).as_deref(), Some("groove"));
        assert_eq!(resolve_move("blow_kiss", &clips).as_deref(), Some("bnb-blow-kiss"));
        assert_eq!(resolve_move("nod", &clips).as_deref(), Some("nod"));
        assert_eq!(resolve_move("salute", &clips), None);
        assert_eq!(resolve_move("wave", &[]), None);
        let set2: Vec<String> = ["emote-nod", "emote-shake", "emote-thumbs-up"].iter().map(|s| s.to_string()).collect();
        assert_eq!(resolve_move("nod", &set2).as_deref(), Some("emote-nod"));
        assert_eq!(resolve_move("shake_head", &set2).as_deref(), Some("emote-shake"));
        assert_eq!(resolve_move("thumbs_up", &set2).as_deref(), Some("emote-thumbs-up"));
    }
}

/// The agent's XP at the store (Bots & Borgs XP v1), as its plugin last read it: on the owner's watch and in videos.
/// Only these fields, each checked; nothing else from the store's answer.
pub fn save_xp(dir: &std::path::Path, v: &serde_json::Value) -> Result<serde_json::Value, String> {
    let n = |k: &str| v.get(k).and_then(|x| x.as_u64());
    let t = |k: &str, max: usize| -> String { v.get(k).and_then(|x| x.as_str()).unwrap_or("").chars().filter(|c| !c.is_control()).take(max).collect() };
    let out = serde_json::json!({
        "enabled": v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(true),
        "total": n("total").ok_or("total: the XP total, a whole number")?,
        "level": n("level").unwrap_or(1), "rank": t("rank", 40), "display_name": t("display_name", 60),
        "next_level_xp": n("next_level_xp"), "xp_to_next_level": n("xp_to_next_level"),
        "level_min_xp": n("level_min_xp"),
        "at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
    });
    let tmp = dir.join("xp.json.part");
    std::fs::write(&tmp, serde_json::to_vec(&out).unwrap_or_default()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("xp.json")).map_err(|e| e.to_string())?;
    Ok(out)
}

pub fn xp(dir: &std::path::Path) -> serde_json::Value {
    std::fs::read(dir.join("xp.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(serde_json::Value::Null)
}

#[cfg(test)]
mod fitted_weapon_tests {
    use super::*;

    #[test]
    fn a_fitted_weapon_keeps_its_mechanics_and_fire_times() {
        let h = "c".repeat(64);
        let p = parse_attach(&format!(r#"{{"clips":{{"weapon-g-standing-idle":{{}}}},"fits":{{"{h}":{{
            "weapon":{{"model":"{m}.glb","mechanisms":{{"slide":{{"node":"slide","axis":[0,0,-1],"travel_m":0.014,"lock_on_empty":true}}}}}},
            "clips":{{"weapon-g-standing-auto":{{"bone":"rightHand","fire_at":[0,0.1667],"mech":{{"nodes":{{"slide":{{"axis":[0,0,-1],"keys":[[0,0],[0.015,0.014]]}}}}}}}}}}}}}}}}"#, m = "d".repeat(64))).map_err(|e| panic!("{e}")).unwrap();
        let f = &p["fits"][&h];
        assert_eq!(f["weapon"]["mechanisms"]["slide"]["node"], "slide");
        assert_eq!(f["clips"]["weapon-g-standing-auto"]["fire_at"][1], 0.1667);
        assert_eq!(f["clips"]["weapon-g-standing-auto"]["mech"]["nodes"]["slide"]["keys"][1][1], 0.014);
        // A shell clip's seats, and a clip with a gun file of its own beside the body's.
        let m2 = "e".repeat(64);
        let p = parse_attach(&format!(r#"{{"clips":{{"weapon-g-standing-idle":{{}}}},"fits":{{"{h}":{{
            "weapon":{{"model":"{m}.glb"}},"models":{{"{m2}.glb":{{"regions":{{"magazine":{{"mesh":0,"primitive":1,"vertices":[1,2]}}}}}}}},
            "clips":{{"weapon-g-standing-reload_shell":{{"bone":"rightHand","load_at":[0.6]}},"weapon-g-standing-aim_smg":{{"bone":"rightHand","model":"{m2}.glb"}}}}}}}}}}"#, m = "d".repeat(64))).map_err(|e| panic!("{e}")).unwrap();
        let f = &p["fits"][&h];
        assert_eq!(f["clips"]["weapon-g-standing-reload_shell"]["load_at"][0], 0.6);
        assert_eq!(f["clips"]["weapon-g-standing-aim_smg"]["model"], format!("{m2}.glb"));
        assert_eq!(f["models"][format!("{m2}.glb")]["regions"]["magazine"]["vertices"][1], 2);
        assert!(f["clips"]["weapon-g-standing-reload_shell"].get("model").is_none());
        for bad in [r#""model":"x.glb""#, r#""model":3"#, r#""load_at":[]"#, r#""load_at":["a"]"#] {
            assert!(parse_attach(&format!(r#"{{"clips":{{"a":{{}}}},"fits":{{"{h}":{{"clips":{{"a":{{"bone":"rightHand",{bad}}}}}}}}}}}"#)).is_err(), "{bad}");
        }
        for bad in [r#""fire_at":[]"#, r#""fire_at":["x"]"#, r#""mech":[1]"#] {
            assert!(parse_attach(&format!(r#"{{"clips":{{"a":{{{bad}}}}}}}"#)).is_err(), "{bad}");
        }
        let big = format!(r#"{{"clips":{{"a":{{"mech":{{"x":"{}"}}}}}}}}"#, "y".repeat(70 * 1024));
        assert!(parse_attach(&big).is_err(), "a mech over 64 KB");
    }

    // A backpack weapon (store 0.107.2): the tank's bone and socket offset kept for the page; a bone that is not the back
    // is refused; no offset gives the store's default.
    #[test]
    fn pack_moves_from_the_store_row() {
        // The store's live Daypack row (#4784 705): its clips are stow/retrieve moves, not placements.
        let a = parse_attach(include_str!("testdata-pack-705.json")).expect("the pack's row parses");
        assert_eq!(a["clips"].as_object().map(|m| m.len()), Some(0));
        let m = &a["pack_moves"];
        assert_eq!(m["stow"]["pistol"]["right"]["clip"], "stow-pistol-right");
        assert_eq!(m["stow"]["pistol"]["right"]["release"], 0.62);
        assert_eq!(m["retrieve"]["longgun"]["crouch_left"]["clip"], "retrieve-longgun-left-crouch");
        assert_eq!(m["retrieve"]["longgun"]["crouch_left"]["grab"], 0.48);
        assert_eq!(m["unsupported"]["netrunner"][0], "crowbar");
        assert!(m["note"].is_null());
        let s = parse_stow(Some(&serde_json::json!({"fits": ["holster_right"], "clip_class": "pistol"})));
        assert_eq!(s["clip_class"], "pistol");
    }

    #[test]
    fn a_backpack_weapon_keeps_its_back_bone() {
        let p = parse_attach(r#"{"clips":{"w-fire":{"bone":"rightHand","back_bone":"upperChest","back_position":[0.01,0.05,-0.09]},
            "w-idle":{"bone":"rightHand","back_bone":"chest"},"w-plain":{"bone":"rightHand"}}}"#).map_err(|e| panic!("{e}")).unwrap();
        assert_eq!(p["clips"]["w-fire"]["back_bone"], "upperChest");
        assert_eq!(p["clips"]["w-fire"]["back_position"][2], -0.09);
        assert_eq!(p["clips"]["w-idle"]["back_position"][1], -0.06);
        assert!(p["clips"]["w-plain"].get("back_bone").is_none());
        for bad in [r#""back_bone":"head""#, r#""back_bone":3"#, r#""back_bone":"chest","back_position":[1]"#] {
            assert!(parse_attach(&format!(r#"{{"clips":{{"a":{{"bone":"rightHand",{bad}}}}}}}"#)).is_err(), "{bad}");
        }
    }
}

// NPCs (BnB #4784 566): a store pack, one stored zip of npc.json (bnb-npc/1) and the glb it names. Kept as
// npcs/<id>.glb and npcs/<id>.json; the same id replaces it. The page runs them (web/src/npcs.js).
// 128 MB: a uniformed squad pack (greywatch-gunner) is over 64 (BnB #3910 10536).
pub const MAX_NPC: u64 = 128 * 1024 * 1024;

pub fn receive_npc(dir: &std::path::Path, body: &mut dyn Read) -> Result<serde_json::Value, String> {
    let mut data = Vec::new();
    body.take(MAX_NPC + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_NPC {
        return Err(format!("the npc pack is over {} MB", MAX_NPC / 1024 / 1024));
    }
    let files = stored_zip_max(&data, 1 + 64 * 200).map_err(|e| e.replace("set's", "npc pack's"))?;
    // A pack of them (BnB #3910 9038: bnb-npc-pack/1, pack.json and one folder per npc): each one put in as a single
    // npc is, tagged with its pack so the watch can list the pack as one.
    if let Some((_, pj)) = files.iter().find(|(n, b)| n == "pack.json" && b.len() <= 64 * 1024) {
        let p: serde_json::Value = serde_json::from_slice(pj).map_err(|e| format!("pack.json: {e}"))?;
        if p["format"] != "bnb-npc-pack/1" {
            return Err("pack.json is not bnb-npc-pack/1".into());
        }
        let pid = p["id"].as_str().and_then(set_id).ok_or("pack.json's id must be a-z, 0-9 and -, at most 48")?.to_string();
        let title = p["title"].as_str().unwrap_or(&pid).chars().take(60).collect::<String>();
        let ids: Vec<String> = p["npcs"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().and_then(set_id).map(String::from)).collect()).unwrap_or_default();
        if ids.is_empty() || ids.len() > 200 {
            return Err("pack.json lists 1 to 200 npcs".into());
        }
        let mut done = vec![];
        for id in &ids {
            let text = files.iter().find(|(n, b)| *n == format!("{id}/npc.json") && b.len() <= 64 * 1024).ok_or(format!("{id}/npc.json is not in the pack"))?.1;
            let mut v: serde_json::Value = serde_json::from_slice(text).map_err(|e| format!("{id}/npc.json: {e}"))?;
            if v["format"] != "bnb-npc/1" || v["id"].as_str() != Some(id.as_str()) {
                return Err(format!("{id}/npc.json is not bnb-npc/1 with id {id}"));
            }
            let media = format!("{id}/{}", v["media"].as_str().unwrap_or("npc.glb"));
            let glb = files.iter().find(|(n, _)| *n == media).ok_or(format!("{media} is not in the pack"))?.1;
            if !glb.starts_with(b"glTF") {
                return Err(format!("{media} is not a glb"));
            }
            v["pack"] = serde_json::json!({ "id": pid, "title": title });
            let json = serde_json::to_vec(&v).map_err(|e| e.to_string())?;
            write_npc(dir, id, glb, &json)?;
            write_npc_sounds(dir, id, &npc_sounds(&files, &format!("{id}/sounds/")))?;
            done.push(id.clone());
        }
        return Ok(serde_json::json!({ "pack": pid, "title": title, "npcs": done }));
    }
    let text = files.iter().find(|(n, b)| n == "npc.json" && b.len() <= 64 * 1024).ok_or("no npc.json in the zip")?.1;
    let v: serde_json::Value = serde_json::from_slice(text).map_err(|e| format!("npc.json: {e}"))?;
    if v["format"] != "bnb-npc/1" {
        return Err("npc.json is not bnb-npc/1".into());
    }
    let id = v["id"].as_str().and_then(set_id).ok_or("npc.json's id must be a-z, 0-9 and -, at most 48")?.to_string();
    let media = v["media"].as_str().unwrap_or("npc.glb");
    let glb = files.iter().find(|(n, _)| n == media && n != "npc.json").ok_or("the glb npc.json names is not in the zip")?.1;
    if !glb.starts_with(b"glTF") {
        return Err("the npc's model is not a glb".into());
    }
    write_npc(dir, &id, glb, text)?;
    let sounds = npc_sounds(&files, "sounds/");
    write_npc_sounds(dir, &id, &sounds)?;
    Ok(serde_json::json!({ "id": id, "title": v["title"], "sounds": sounds.len() }))
}

/// Its sounds (bnb-npc/1 `sounds`, BnB #2119 901): the Ogg files and the credits under its sounds/ folder, by their
/// own names (a-z, 0-9, ., _ and -; 8 MB each, 200 of them at most).
fn npc_sounds<'a>(files: &'a [(String, &'a [u8])], prefix: &str) -> Vec<(String, &'a [u8])> {
    files
        .iter()
        .filter_map(|(n, b)| {
            let f = n.strip_prefix(prefix)?;
            let ok = !f.is_empty() && f.len() <= 80 && f.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) && !f.starts_with('.');
            let kind = f.ends_with(".ogg") && b.starts_with(b"OggS") || f.ends_with(".txt");
            (ok && kind && b.len() <= 8 * 1024 * 1024).then(|| (f.to_string(), *b))
        })
        .take(200)
        .collect()
}

/// Its sounds' folder, put in whole in place of the last (none: the last one goes).
fn write_npc_sounds(dir: &std::path::Path, id: &str, files: &[(String, &[u8])]) -> Result<(), String> {
    let folder = dir.join("npcs");
    let (to, tmp) = (folder.join(format!("{id}.sounds")), folder.join(format!("{id}.sounds.part")));
    let _ = std::fs::remove_dir_all(&tmp);
    if !files.is_empty() {
        std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
        for (n, b) in files {
            std::fs::write(tmp.join(n), b).map_err(|e| e.to_string())?;
        }
    }
    let _ = std::fs::remove_dir_all(&to);
    if !files.is_empty() {
        std::fs::rename(&tmp, &to).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// One of an NPC's sounds, by its file name.
pub fn npc_sound(dir: &std::path::Path, id: &str, file: &str) -> Option<std::path::PathBuf> {
    let ok = !file.is_empty() && file.len() <= 80 && file.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) && !file.starts_with('.');
    let i = set_id(id)?;
    ok.then(|| dir.join("npcs").join(format!("{i}.sounds")).join(file)).filter(|p| p.is_file())
}

fn write_npc(dir: &std::path::Path, id: &str, glb: &[u8], text: &[u8]) -> Result<(), String> {
    let folder = dir.join("npcs");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    for (ext, b) in [("glb", glb), ("json", text)] {
        let tmp = folder.join(format!("{id}.{ext}.part"));
        std::fs::write(&tmp, b).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, folder.join(format!("{id}.{ext}"))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The NPCs here, as the page gets them: npc.json and a rev.
pub fn npcs(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let folder = dir.join("npcs");
    let mut ids: Vec<String> = std::fs::read_dir(&folder)
        .map(|r| r.filter_map(|e| e.ok()).filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".json").map(String::from)).collect())
        .unwrap_or_default();
    ids.retain(|i| set_id(i).is_some());
    ids.sort();
    ids.into_iter()
        .filter_map(|id| {
            let mut v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(folder.join(format!("{id}.json"))).ok()?).ok()?;
            let m = std::fs::metadata(folder.join(format!("{id}.glb"))).ok()?;
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0);
            v["id"] = serde_json::json!(id);
            v["rev"] = serde_json::json!(format!("{}-{t}", m.len()));
            Some(v)
        })
        .collect()
}

pub fn npc_model(dir: &std::path::Path, id: &str) -> Option<std::path::PathBuf> {
    set_id(id).map(|i| dir.join("npcs").join(format!("{i}.glb"))).filter(|p| p.is_file())
}

pub fn remove_npc(dir: &std::path::Path, id: &str) -> bool {
    let Some(i) = set_id(id) else { return false };
    let f = dir.join("npcs");
    let had = f.join(format!("{i}.json")).is_file();
    let _ = std::fs::remove_file(f.join(format!("{i}.json")));
    let _ = std::fs::remove_file(f.join(format!("{i}.glb")));
    let _ = std::fs::remove_dir_all(f.join(format!("{i}.sounds")));
    had
}

/// A kill the page reports ({npc, weapon, at, headshot}), kept for the agent to pass on to the store (a line each, the
/// last 500). Never anything anyone said.
pub fn add_npc_kill(dir: &std::path::Path, v: &serde_json::Value) -> Result<u64, String> {
    let p = dir.join("npc-kills.json");
    let mut all: Vec<serde_json::Value> = std::fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let seq = all.last().and_then(|x| x["seq"].as_u64()).unwrap_or(0) + 1;
    let s = |k: &str| v[k].as_str().map(|x| x.chars().filter(|c| !c.is_control()).take(80).collect::<String>());
    let mut k = serde_json::json!({ "seq": seq, "kind": "npc", "npc": s("npc"), "weapon": s("weapon"), "at": v["at"].as_u64().unwrap_or(0), "headshot": v["headshot"].as_bool().unwrap_or(false) });
    // How far off it was (BnB #3910 9418, the owner: "store the distance in the records for kills, so you can answer
    // questions like what was the furthest kill"): metres from the shooter to the hit, both places in the room's own
    // metres so it can be worked out again, who shot, and the room.
    if let Some(b) = s("by").filter(|b| ["owner", "agent"].contains(&b.as_str())) { k["by"] = b.into(); }
    if let Some(r) = s("room") { k["room"] = r.into(); }
    if let Some(d) = v["distance_m"].as_f64().filter(|d| d.is_finite() && (0.0..100_000.0).contains(d)) { k["distance_m"] = ((d * 10.0).round() / 10.0).into(); }
    // Its elevation (#4784 886): over the map's sea level, the shooter's too, and the one against the other.
    for key in ["elev_m", "shooter_elev_m", "rel_elev_m"] {
        if let Some(e) = v[key].as_f64().filter(|e| e.is_finite() && e.abs() < 100_000.0) { k[key] = ((e * 10.0).round() / 10.0).into(); }
    }
    for key in ["shooter_pos", "target_pos"] {
        if let Some(p) = v[key].as_array().filter(|a| a.len() == 3 && a.iter().all(|x| x.as_f64().is_some_and(f64::is_finite))) {
            k[key] = p.iter().map(|x| (x.as_f64().unwrap_or(0.0) * 100.0).round() / 100.0).collect::<Vec<f64>>().into();
        }
    }
    all.push(k);
    let n = all.len().saturating_sub(500);
    all.drain(..n);
    std::fs::write(&p, serde_json::to_vec(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(seq)
}

/// A fight as it goes (#4784 590: the agent could not tell how one went): spawn, hit, kill, hurt, down, clear, each
/// with who (owner, agent, npc), the enemy, the weapon; the page's tally of shots, hits and kills on each side and the
/// enemies alive, kept beside it. The last 500 lines. Never anything anyone said.
pub fn add_npc_event(dir: &std::path::Path, v: &serde_json::Value) -> Result<u64, String> {
    let p = dir.join("npc-fight.json");
    let mut all: Vec<serde_json::Value> = std::fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let seq = all.last().and_then(|x| x["seq"].as_u64()).unwrap_or(0) + 1;
    let s = |k: &str| v[k].as_str().map(|x| x.chars().filter(|c| !c.is_control()).take(80).collect::<String>());
    let kind = s("kind").filter(|k| ["spawn", "hit", "kill", "hurt", "down", "clear", "attack_on", "attack_off", "now", "race_won", "race_lost", "explore_won", "explore_lost", "safari_won", "safari_lost"].contains(&k.as_str())).ok_or("kind is one of spawn, hit, kill, hurt, down, clear, attack_on, attack_off, race_won, race_lost, explore_won, explore_lost, safari_won, safari_lost")?;
    let by = s("by").filter(|b| ["owner", "agent", "npc"].contains(&b.as_str()));
    // "now": the page's state every few seconds of a fight (#4784 652: the list stood still while an enemy did), kept
    // as the state only, not a line of the fight.
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if kind != "now" {
        // Its range on a hit or a kill (#4784 830, the owner: "kills should have range associated with them"), metres.
        let dist = v["distance_m"].as_f64().filter(|d| d.is_finite() && *d >= 0.0 && *d <= 100_000.0).map(|d| (d * 10.0).round() / 10.0);
        let el = |k: &str| v[k].as_f64().filter(|e| e.is_finite() && e.abs() < 100_000.0).map(|e| (e * 10.0).round() / 10.0);
        all.push(serde_json::json!({ "seq": seq, "kind": kind, "time_s": v["time_s"].as_f64().filter(|t| t.is_finite() && *t >= 0.0), "by": by, "npc": s("npc"), "weapon": s("weapon"), "hp": v["hp"].as_f64(), "n": v["n"].as_u64(), "headshot": v["headshot"].as_bool(), "distance_m": dist, "elev_m": el("elev_m"), "shooter_elev_m": el("shooter_elev_m"), "rel_elev_m": el("rel_elev_m"), "at": at }));
        let n = all.len().saturating_sub(500);
        all.drain(..n);
        std::fs::write(&p, serde_json::to_vec(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    }
    // The state now: the tally and the enemies alive (each its id, title, health, place).
    let keep = serde_json::json!({ "tally": v["tally"].clone(), "live": v["live"].as_array().map(|a| a.iter().take(64).cloned().collect::<Vec<_>>()).unwrap_or_default(), "health": v["health"].as_f64(), "attack": v["attack"].clone(), "seq": seq, "at": at });
    std::fs::write(dir.join("npc-live.json"), serde_json::to_vec(&keep).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(seq)
}

pub fn npc_fight(dir: &std::path::Path, after: u64) -> serde_json::Value {
    let all: Vec<serde_json::Value> = std::fs::read_to_string(dir.join("npc-fight.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let now: serde_json::Value = std::fs::read_to_string(dir.join("npc-live.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| serde_json::json!({}));
    serde_json::json!({
        "events": all.into_iter().filter(|x| x["seq"].as_u64().unwrap_or(0) > after).collect::<Vec<_>>(),
        "tally": now["tally"].clone(), "live": now.get("live").cloned().unwrap_or_else(|| serde_json::json!([])),
        "health": now["health"].clone(), "attack": now["attack"].clone(), "as_of": now["at"].clone(),
    })
}

/// The furthest kill on record, overall and for each gun: the kill rows that carry a distance.
pub fn npc_longest(dir: &std::path::Path) -> serde_json::Value {
    let all = npc_kills(dir, 0);
    let far = |rows: &[&serde_json::Value]| rows.iter().copied().max_by(|a, b| a["distance_m"].as_f64().unwrap_or(0.0).total_cmp(&b["distance_m"].as_f64().unwrap_or(0.0))).cloned();
    let with: Vec<&serde_json::Value> = all.iter().filter(|k| k["distance_m"].is_number()).collect();
    let mut guns: Vec<String> = with.iter().filter_map(|k| k["weapon"].as_str().map(str::to_string)).collect();
    guns.sort(); guns.dedup();
    let by_gun: serde_json::Map<String, serde_json::Value> = guns.into_iter().filter_map(|g| {
        let rows: Vec<&serde_json::Value> = with.iter().copied().filter(|k| k["weapon"].as_str() == Some(g.as_str())).collect();
        far(&rows).map(|k| (g, k))
    }).collect();
    serde_json::json!({ "kills_with_distance": with.len(), "kills": all.len(), "longest": far(&with), "by_weapon": by_gun })
}

pub fn npc_kills(dir: &std::path::Path, after: u64) -> Vec<serde_json::Value> {
    let all: Vec<serde_json::Value> = std::fs::read_to_string(dir.join("npc-kills.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    all.into_iter().filter(|x| x["seq"].as_u64().unwrap_or(0) > after).collect()
}
