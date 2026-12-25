//! AvatarX: a 3D avatar for any agent. A password login, a VRM avatar in a web page, chat and talk
//! with the agent itself, and an API the agent drives the page with. It runs beside its agent.
//!
//! House conventions: flat modules, `Result<T, String>`, a blocking HTTP server, no async runtime.

mod acme;
mod agent;
mod api;
mod auth;
mod captures;
mod card;
mod config;
mod diag;
mod game;
mod meet;
mod notices;
mod pictures;
mod relay;
mod render;
mod rooms;
mod session;
mod spots;
mod stage;
mod store;

fn main() {
    if let Err(e) = run() {
        eprintln!("avatarx: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("serve") | None => {
            let cfg = config::Config::load_or_create()?;
            api::serve(cfg)
        }
        Some("relay") => {
            let path = args.next().ok_or("avatarx relay needs its config file: avatarx relay /etc/avatarx-relay.toml")?;
            let text = std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
            relay::serve_relay(toml::from_str(&text).map_err(|e| format!("{path}: {e}"))?)
        }
        Some("password") => {
            let cfg = config::Config::load_or_create()?;
            let mut a = auth::Auth::open(cfg.data()?, cfg.session_days)?;
            let pw = read_password()?;
            a.set_password(&pw)?;
            println!("password set; every session ended.");
            Ok(())
        }
        Some("logout-all") => {
            let cfg = config::Config::load_or_create()?;
            let n = auth::Auth::open(cfg.data()?, cfg.session_days)?.revoke_all()?;
            println!("{n} sessions ended.");
            Ok(())
        }
        Some("agent-key") => {
            let cfg = config::Config::load_or_create()?;
            println!("{}", api::agent_key(&cfg.data()?)?);
            Ok(())
        }
        Some("stage-key") => {
            let cfg = config::Config::load_or_create()?;
            let data = cfg.data()?;
            // avatarx stage-key [NAME] [off] [--qr] [--url PAGE]: NAME is the program it is for (gapless when left out).
            let rest: Vec<String> = args.collect();
            let flag = |f: &str| rest.iter().any(|a| a == f);
            let url = rest.iter().position(|a| a == "--url").and_then(|i| rest.get(i + 1)).cloned();
            let mut words = rest.iter().filter(|a| !a.starts_with("--") && Some(*a) != url.as_ref());
            let mut name = words.next().cloned().unwrap_or_else(|| "gapless".into());
            let off = name == "off" || words.next().map(String::as_str) == Some("off");
            if name == "off" {
                name = "gapless".into();
            }
            if off {
                stage::drop_key(&data, &name)?;
                println!("{name}'s stage key is gone.");
            } else if flag("--qr") || flag("--link") {
                let key = stage::make_key(&data, &name)?;
                // The page's own address and certificate, unless --url names where people really reach it (a proxy
                // with a public certificate: no pin then).
                let own = || {
                    let port = cfg.bind.rsplit(':').next().unwrap_or("8795");
                    let host = cfg.tls_names.first().cloned().unwrap_or_else(|| cfg.bind.rsplit_once(':').map(|(h, _)| h.to_string()).unwrap_or_default());
                    format!("https://{host}:{port}")
                };
                let (page, pin) = match &url {
                    Some(u) => (u.clone(), None),
                    None => (own(), if cfg.tls { stage::cert_pin(&data) } else { None }),
                };
                let link = stage::pairing_link(&name, &page, &cfg.agent_name, &key, pin.as_deref());
                let https = stage::pairing_link_best(&cfg, &name, &page, &key, pin.as_deref());
                if flag("--qr") {
                    print!("{}", stage::qr_text(&https)?);
                }
                println!("{https}\n{link}");
            } else {
                println!("{}", stage::make_key(&data, &name)?);
            }
            Ok(())
        }
        Some("meet-key") => {
            // avatarx meet-key HOST [off]: an invite for a meeting host (the owner pastes it into the host's page).
            let cfg = config::Config::load_or_create()?;
            let data = cfg.data()?;
            let rest: Vec<String> = args.collect();
            let host = meet::clean_name(rest.first().map(String::as_str).ok_or("avatarx meet-key HOST: which page will host (e.g. juno)")?);
            if rest.get(1).map(String::as_str) == Some("off") {
                meet::drop_key(&data, &host)?;
                println!("{host}'s meet key is gone.");
                return Ok(());
            }
            let out = meet::invitation(&cfg, &data, &host)?;
            // The link when that page is known (the owner taps it, or scans the code); the bare invite always works too.
            if let Some(link) = out["link"].as_str() {
                println!("{link}\n");
                print!("{}", stage::qr_text(link)?);
                println!();
            }
            println!("{}", out["code"].as_str().unwrap_or(""));
            Ok(())
        }
        Some("--version" | "-V") => {
            println!("avatarx {}", api::VERSION);
            Ok(())
        }
        Some("--help" | "-h") => {
            println!("AvatarX: a 3D avatar for any agent\n");
            println!("  avatarx serve       run the page and its API (default)");
            println!("  avatarx password    set the login password (asks; or one line on stdin)");
            println!("  avatarx logout-all  end every login session");
            println!("  avatarx agent-key   print the agent's API key (for its plugin)");
            println!("  avatarx stage-key [NAME] [off] [--qr|--link] [--url PAGE]  a read-only key another program draws this agent with (NAME: whose, default gapless; off removes it; --qr / --link: its pairing link, e.g. for Lull, as a code to scan)");
            println!("  avatarx meet-key HOST [off]  an invite for a meeting hosted on another page (HOST: its name; off removes the key)");
            println!("  avatarx relay FILE    run the relay for use away from home; it reads nothing it forwards");
            println!("  avatarx --version");
            println!("\nConfig: $AVATARX_CONFIG or the platform config dir.");
            Ok(())
        }
        Some(other) => Err(format!("unknown command {other:?}: try --help")),
    }
}

/// From the terminal with echo off, or one line on stdin. Never an argument: those show in `ps`.
fn read_password() -> Result<String, String> {
    use std::io::{BufRead, IsTerminal, Write};
    let stdin = std::io::stdin();
    let tty = stdin.is_terminal();
    let stty = |arg: &str| {
        let _ = std::process::Command::new("stty").arg(arg).stdin(std::process::Stdio::inherit()).status();
    };
    if tty {
        print!("New password: ");
        let _ = std::io::stdout().flush();
        stty("-echo");
    }
    let mut line = String::new();
    let r = stdin.lock().read_line(&mut line);
    if tty {
        stty("echo");
        println!();
    }
    r.map_err(|e| e.to_string())?;
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}
