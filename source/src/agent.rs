//! The one seam to the agent behind the page: send what the owner said, get a stream or an answer
//! back. Everything else in AvatarX is the same whichever agent this is.
//!
//! - `hermes`: the agent keeps the conversation, named by a session header. Only the new line goes.
//! - `openai`: any OpenAI-compatible chat endpoint. It remembers nothing, so the recent log goes too.
//!
//! A new kind of agent is one more arm here. Who counts as the owner on the agent's side is that
//! agent's own business: for Hermes, the TrellisBridge guard's API-server setting (DESIGN › Trust).

use crate::config::{read_key, Config};
use crate::store::Line;
use serde_json::{json, Value};
use std::time::Duration;

const HISTORY_LINES: usize = 40;

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Kind {
    Hermes,
    OpenAi,
}

pub fn kind(cfg: &Config) -> Result<Kind, String> {
    match cfg.agent_kind.as_str() {
        "hermes" => Ok(Kind::Hermes),
        "openai" if cfg.agent_model.is_empty() => Err("agent_kind = \"openai\" needs agent_model".into()),
        "openai" => Ok(Kind::OpenAi),
        k => Err(format!("agent_kind {k:?}: use \"hermes\" or \"openai\"")),
    }
}

/// What goes to the agent: pure, so a test can read it. `log` ends with the owner's new line.
pub fn request_body(k: Kind, cfg: &Config, log: &[Line], stream: bool) -> Value {
    match k {
        Kind::Hermes => {
            let text = log.last().map(|l| l.text.as_str()).unwrap_or("");
            json!({ "model": "hermes-agent", "stream": stream, "messages": [{ "role": "user", "content": text }] })
        }
        Kind::OpenAi => {
            let from = log.len().saturating_sub(HISTORY_LINES);
            let messages: Vec<Value> = log[from..].iter().map(|l| json!({ "role": l.role, "content": l.text })).collect();
            json!({ "model": cfg.agent_model, "stream": stream, "messages": messages })
        }
    }
}

pub fn send(cfg: &Config, session: &str, log: &[Line], stream: bool) -> Result<ureq::Response, String> {
    let k = kind(cfg)?;
    let url = format!("{}/v1/chat/completions", cfg.agent_url.trim_end_matches('/'));
    let mut req = ureq::post(&url).timeout(Duration::from_secs(900));
    if cfg.agent_key_file.is_empty() {
        if k == Kind::Hermes {
            return Err("the server has no key for the agent yet".into());
        }
    } else {
        let key = read_key(&cfg.agent_key_file).map_err(|_| "the server cannot read its key for the agent".to_string())?;
        req = req.set("Authorization", &format!("Bearer {key}"));
    }
    if k == Kind::Hermes {
        req = req.set("X-Hermes-Session-Id", session);
    }
    req.send_json(request_body(k, cfg, log, stream)).map_err(|e| match e {
        ureq::Error::Status(c, r) => {
            let b = r.into_string().unwrap_or_default();
            format!("{} answered {c}: {}", cfg.agent_name, b.chars().take(300).collect::<String>())
        }
        ureq::Error::Transport(_) => format!("{} is not reachable", cfg.agent_name),
    })
}

/// Some backends answer a streaming request with plain JSON. The page reads one form only.
pub fn json_as_stream(v: &Value) -> Option<String> {
    let text = v["choices"][0]["message"]["content"].as_str()?;
    let chunk = json!({ "choices": [{ "delta": { "content": text }, "finish_reason": "stop" }] });
    Some(format!("data: {chunk}\n\ndata: [DONE]\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(role: &str, text: &str) -> Line {
        Line { role: role.into(), text: text.into(), at: 0 }
    }

    fn cfg(kind: &str, model: &str) -> Config {
        Config { agent_kind: kind.into(), agent_model: model.into(), ..Config::default() }
    }

    #[test]
    fn hermes_gets_only_the_new_line() {
        let log = [line("user", "one"), line("assistant", "two"), line("user", "three")];
        let b = request_body(Kind::Hermes, &cfg("hermes", ""), &log, true);
        assert_eq!(b["messages"].as_array().unwrap().len(), 1);
        assert_eq!(b["messages"][0]["content"], "three");
    }

    #[test]
    fn openai_gets_the_recent_log_and_its_model() {
        let log = [line("user", "one"), line("assistant", "two"), line("user", "three")];
        let b = request_body(Kind::OpenAi, &cfg("openai", "m1"), &log, false);
        assert_eq!(b["model"], "m1");
        assert_eq!(b["stream"], false);
        let m = b["messages"].as_array().unwrap();
        assert_eq!(m.len(), 3);
        assert_eq!(m[1]["role"], "assistant");
    }

    #[test]
    fn openai_history_is_capped() {
        let log: Vec<Line> = (0..100).map(|i| line("user", &i.to_string())).collect();
        let b = request_body(Kind::OpenAi, &cfg("openai", "m"), &log, true);
        let m = b["messages"].as_array().unwrap();
        assert_eq!(m.len(), HISTORY_LINES);
        assert_eq!(m.last().unwrap()["content"], "99");
    }

    #[test]
    fn a_bad_kind_or_a_missing_model_is_refused() {
        assert!(kind(&cfg("nonesuch", "")).unwrap_err().contains("nonesuch"));
        assert!(kind(&cfg("openai", "")).unwrap_err().contains("agent_model"));
        assert_eq!(kind(&cfg("hermes", "")).unwrap(), Kind::Hermes);
    }

    #[test]
    fn a_plain_json_answer_becomes_a_stream() {
        let s = json_as_stream(&json!({ "choices": [{ "message": { "content": "hi" } }] })).unwrap();
        assert!(s.contains("\"content\":\"hi\"") && s.ends_with("[DONE]\n\n"));
        assert!(json_as_stream(&json!({ "error": "x" })).is_none());
    }
}
