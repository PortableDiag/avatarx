//! A real certificate for the relay name, so a page reached through a relay opens without a warning.
//!
//! The relay's owner (relay_acme, e.g. https://botsandborgs.com) puts the DNS-01 TXT record up for a
//! name only when the request proves the name's secret: the same secret and HMAC the relay itself
//! checks. Let's Encrypt (acme_directory) then signs a certificate for that one name. Everything here
//! is the ACME protocol (RFC 8555) by hand, on ureq, ring and rcgen, all already in the tree.
//!
//! The certificate is served on a second, loopback-only listener that only the relay tunnel dials, so
//! the LAN address keeps its self-signed certificate and every invite pinned to it keeps working.
//! Files in the data directory: acme-account.pk8 (the ACME account key), acme-cert.pem and
//! acme-key.pem (written together), acme-issued (when, in unix seconds).

use crate::config::{read_key, Config};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const LETS_ENCRYPT: &str = "https://acme-v02.api.letsencrypt.org/directory";
/// Renewed this long after issue: well inside even a 45-day certificate.
const RENEW_AFTER: u64 = 25 * 24 * 3600;

pub fn files(data: &Path) -> (PathBuf, PathBuf) {
    (data.join("acme-cert.pem"), data.join("acme-key.pem"))
}

/// The relay name a certificate can be had for: a full host (dotted) with a helper to ask.
pub fn wanted(cfg: &Config) -> Option<String> {
    let n = cfg.relay_name.trim().trim_end_matches('.').to_ascii_lowercase();
    (!cfg.relay.is_empty() && !cfg.relay_acme.is_empty() && n.contains('.')).then_some(n)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// A certificate is on disk and young enough to keep.
pub fn fresh(data: &Path) -> bool {
    let (c, k) = files(data);
    let issued = std::fs::read_to_string(data.join("acme-issued")).ok().and_then(|s| s.trim().parse::<u64>().ok());
    c.exists() && k.exists() && issued.map(|t| now().saturating_sub(t) < RENEW_AFTER).unwrap_or(false)
}

/// Keep the certificate current. `on_new` runs after a new one is written (the server restarts to load it).
pub fn keep_current(cfg: Config, data: PathBuf, on_new: fn()) {
    let Some(name) = wanted(&cfg) else { return };
    std::thread::spawn(move || loop {
        if !fresh(&data) {
            match obtain(&cfg, &data, &name) {
                Ok(()) => {
                    eprintln!("avatarx: certificate for {name} issued");
                    on_new();
                }
                Err(e) => eprintln!("avatarx: certificate for {name}: {e}"),
            }
        }
        std::thread::sleep(Duration::from_secs(if fresh(&data) { 12 * 3600 } else { 3600 }));
    });
}

// --- the account key and signed requests ---------------------------------------------------------

struct Acme {
    key: EcdsaKeyPair,
    rng: SystemRandom,
    jwk: Value,
    kid: Option<String>,
    nonce: Option<String>,
    new_nonce: String,
}

fn account_key(data: &Path) -> Result<Vec<u8>, String> {
    let p = data.join("acme-account.pk8");
    if let Ok(b) = std::fs::read(&p) {
        return Ok(b);
    }
    let rng = SystemRandom::new();
    let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).map_err(|_| "cannot make an account key")?;
    crate::config::write_private(&p, doc.as_ref())?;
    Ok(doc.as_ref().to_vec())
}

fn jwk_of(public: &[u8]) -> Result<Value, String> {
    // An uncompressed P-256 point: 0x04, then x and y, 32 bytes each.
    if public.len() != 65 || public[0] != 4 {
        return Err("unexpected public key".into());
    }
    Ok(json!({"crv": "P-256", "kty": "EC", "x": B64.encode(&public[1..33]), "y": B64.encode(&public[33..])}))
}

/// RFC 7638: the members in lexical order, no spaces.
fn thumbprint(jwk: &Value) -> String {
    let s = format!(r#"{{"crv":"P-256","kty":"EC","x":"{}","y":"{}"}}"#, jwk["x"].as_str().unwrap_or(""), jwk["y"].as_str().unwrap_or(""));
    B64.encode(Sha256::digest(s.as_bytes()))
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(30)).user_agent(concat!("avatarx/", env!("CARGO_PKG_VERSION"))).build()
}

struct Reply {
    status: u16,
    location: Option<String>,
    body: String,
}

impl Acme {
    fn open(data: &Path, new_nonce: String) -> Result<Self, String> {
        let rng = SystemRandom::new();
        let key = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &account_key(data)?, &rng).map_err(|_| "bad account key")?;
        let jwk = jwk_of(key.public_key().as_ref())?;
        Ok(Acme { key, rng, jwk, kid: None, nonce: None, new_nonce })
    }

    fn fresh_nonce(&mut self) -> Result<String, String> {
        if let Some(n) = self.nonce.take() {
            return Ok(n);
        }
        let r = agent().head(&self.new_nonce).call().map_err(|e| format!("nonce: {e}"))?;
        r.header("Replay-Nonce").map(String::from).ok_or_else(|| "no nonce".into())
    }

    /// A signed POST; `payload` None is POST-as-GET. A badNonce is retried once with the new nonce.
    fn post(&mut self, url: &str, payload: Option<&Value>) -> Result<Reply, String> {
        for _ in 0..3 {
            let nonce = self.fresh_nonce()?;
            let mut protected = json!({"alg": "ES256", "nonce": nonce, "url": url});
            match &self.kid {
                Some(k) => protected["kid"] = json!(k),
                None => protected["jwk"] = self.jwk.clone(),
            }
            let p64 = B64.encode(protected.to_string());
            let b64 = payload.map(|v| B64.encode(v.to_string())).unwrap_or_default();
            let sig = self.key.sign(&self.rng, format!("{p64}.{b64}").as_bytes()).map_err(|_| "cannot sign")?;
            let body = json!({"protected": p64, "payload": b64, "signature": B64.encode(sig.as_ref())}).to_string();
            let res = agent().post(url).set("Content-Type", "application/jose+json").send_string(&body);
            let r = match res {
                Ok(r) => r,
                Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(format!("{url}: {e}")),
            };
            self.nonce = r.header("Replay-Nonce").map(String::from);
            let (status, location) = (r.status(), r.header("Location").map(String::from));
            let body = r.into_string().map_err(|e| e.to_string())?;
            if status == 400 && body.contains("badNonce") {
                continue;
            }
            if status >= 400 {
                return Err(format!("{url}: {status} {}", problem(&body)));
            }
            return Ok(Reply { status, location, body });
        }
        Err(format!("{url}: nonces kept failing"))
    }

    fn post_json(&mut self, url: &str, payload: Option<&Value>) -> Result<(Value, Option<String>), String> {
        let r = self.post(url, payload)?;
        let v = serde_json::from_str(&r.body).map_err(|_| format!("{url}: {} not json", r.status))?;
        Ok((v, r.location))
    }
}

/// The CA's problem document, short: its type and detail.
fn problem(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .map(|v| format!("{} {}", v["type"].as_str().unwrap_or(""), v["detail"].as_str().unwrap_or("")))
        .unwrap_or_else(|| body.chars().take(200).collect())
}

// --- the relay owner's DNS helper ------------------------------------------------------------------

fn helper_nonce(cfg: &Config, name: &str) -> Result<String, String> {
    let v: Value = agent()
        .get(&format!("{}/api/relay/nonce", cfg.relay_acme.trim_end_matches('/')))
        .query("name", name)
        .call()
        .map_err(|e| format!("relay nonce: {e}"))?
        .into_json()
        .map_err(|e| e.to_string())?;
    v["nonce"].as_str().map(String::from).ok_or_else(|| "relay nonce: none given".into())
}

fn helper(cfg: &Config, name: &str, method: &str, txt: &str) -> Result<(), String> {
    let secret = read_key(&cfg.relay_secret_file)?;
    let nonce = helper_nonce(cfg, name)?;
    let body = json!({"name": name, "host": name, "txt": txt, "nonce": nonce, "proof": crate::relay::answer(&secret, &nonce, name)});
    let url = format!("{}/api/relay/acme", cfg.relay_acme.trim_end_matches('/'));
    let req = agent().request(method, &url).set("Content-Type", "application/json");
    match req.send_string(&body.to_string()) {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(c, r)) => Err(format!("relay acme {method}: {c} {}", r.into_string().unwrap_or_default().chars().take(200).collect::<String>())),
        Err(e) => Err(format!("relay acme {method}: {e}")),
    }
}

/// The TXT record is visible to the world (Cloudflare's resolver over HTTPS).
fn txt_visible(name: &str, txt: &str) -> bool {
    let q = format!("_acme-challenge.{name}");
    let Ok(r) = agent().get("https://cloudflare-dns.com/dns-query").query("name", &q).query("type", "TXT").set("accept", "application/dns-json").call() else {
        return false;
    };
    let v: Value = r.into_json().unwrap_or_default();
    v["Answer"].as_array().map(|a| a.iter().any(|x| x["data"].as_str().map(|d| d.trim_matches('"') == txt).unwrap_or(false))).unwrap_or(false)
}

// --- the order ----------------------------------------------------------------------------------

fn wait_for(acme: &mut Acme, url: &str, done: &str, what: &str) -> Result<Value, String> {
    for _ in 0..40 {
        let (v, _) = acme.post_json(url, None)?;
        match v["status"].as_str().unwrap_or("") {
            s if s == done => return Ok(v),
            "invalid" => return Err(format!("{what} invalid: {}", v.to_string().chars().take(400).collect::<String>())),
            _ => std::thread::sleep(Duration::from_secs(3)),
        }
    }
    Err(format!("{what} not {done} in two minutes"))
}

pub fn obtain(cfg: &Config, data: &Path, name: &str) -> Result<(), String> {
    let dir_url = if cfg.acme_directory.is_empty() { LETS_ENCRYPT } else { &cfg.acme_directory };
    let dir: Value = agent().get(dir_url).call().map_err(|e| format!("directory: {e}"))?.into_json().map_err(|e| e.to_string())?;
    let field = |k: &str| dir[k].as_str().map(String::from).ok_or_else(|| format!("directory has no {k}"));
    let mut acme = Acme::open(data, field("newNonce")?)?;
    let acct = acme.post(&field("newAccount")?, Some(&json!({"termsOfServiceAgreed": true})))?;
    acme.kid = Some(acct.location.ok_or("no account url")?);

    let (order, order_url) = acme.post_json(&field("newOrder")?, Some(&json!({"identifiers": [{"type": "dns", "value": name}]})))?;
    let order_url = order_url.ok_or("no order url")?;
    let thumb = thumbprint(&acme.jwk);
    for authz_url in order["authorizations"].as_array().cloned().unwrap_or_default() {
        let authz_url = authz_url.as_str().unwrap_or_default().to_string();
        let (authz, _) = acme.post_json(&authz_url, None)?;
        if authz["status"] == "valid" {
            continue;
        }
        let ch = authz["challenges"].as_array().and_then(|c| c.iter().find(|c| c["type"] == "dns-01")).cloned().ok_or("no dns-01 challenge offered")?;
        let token = ch["token"].as_str().ok_or("challenge has no token")?;
        let txt = B64.encode(Sha256::digest(format!("{token}.{thumb}").as_bytes()));
        helper(cfg, name, "POST", &txt)?;
        let shown = (0..40).any(|_| txt_visible(name, &txt) || {
            std::thread::sleep(Duration::from_secs(3));
            false
        });
        let result = if shown {
            acme.post(ch["url"].as_str().ok_or("challenge has no url")?, Some(&json!({}))).and_then(|_| wait_for(&mut acme, &authz_url, "valid", "authorization"))
        } else {
            Err("the TXT record did not appear within two minutes".into())
        };
        let _ = helper(cfg, name, "DELETE", &txt);
        result?;
    }

    // The certificate's own key, never the account's.
    let key = rcgen::KeyPair::generate().map_err(|e| e.to_string())?;
    let mut params = rcgen::CertificateParams::new(vec![name.to_string()]).map_err(|e| e.to_string())?;
    // rcgen's default subject ("rcgen self signed cert") is refused by the CA: the name alone, as its CN.
    params.distinguished_name = rcgen::DistinguishedName::new();
    params.distinguished_name.push(rcgen::DnType::CommonName, name);
    let csr = params.serialize_request(&key).map_err(|e| e.to_string())?;
    acme.post_json(order["finalize"].as_str().ok_or("no finalize url")?, Some(&json!({"csr": B64.encode(csr.der())})))?;
    let done = wait_for(&mut acme, &order_url, "valid", "order")?;
    let cert = acme.post(done["certificate"].as_str().ok_or("no certificate url")?, None)?.body;
    if !cert.contains("BEGIN CERTIFICATE") {
        return Err("the CA sent no certificate".into());
    }
    let (c, k) = files(data);
    crate::config::write_private(&k, key.serialize_pem().as_bytes())?;
    crate::config::write_private(&c, cert.as_bytes())?;
    crate::config::write_private(&data.join("acme-issued"), now().to_string().as_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumbprint_matches_rfc_7638_form() {
        let jwk = json!({"crv": "P-256", "kty": "EC", "x": "AAAA", "y": "BBBB"});
        let want = B64.encode(Sha256::digest(br#"{"crv":"P-256","kty":"EC","x":"AAAA","y":"BBBB"}"#));
        assert_eq!(thumbprint(&jwk), want);
    }

    #[test]
    fn only_a_full_relay_host_with_a_helper_gets_one() {
        let mut c = Config { relay: "relay.example.com:7443".into(), relay_name: "juno.o.relay.example.com".into(), relay_acme: "https://h.example".into(), ..Default::default() };
        assert_eq!(wanted(&c).as_deref(), Some("juno.o.relay.example.com"));
        c.relay_name = "juno".into();
        assert!(wanted(&c).is_none(), "a bare name is not a host");
        c.relay_name = "juno.o.relay.example.com".into();
        c.relay_acme.clear();
        assert!(wanted(&c).is_none(), "no helper, no certificate");
    }

    #[test]
    fn a_missing_or_old_certificate_is_not_fresh() {
        let d = std::env::temp_dir().join(format!("avatarx-acme-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(!fresh(&d));
        let (c, k) = files(&d);
        std::fs::write(&c, "c").unwrap();
        std::fs::write(&k, "k").unwrap();
        std::fs::write(d.join("acme-issued"), now().to_string()).unwrap();
        assert!(fresh(&d));
        std::fs::write(d.join("acme-issued"), (now() - RENEW_AFTER - 1).to_string()).unwrap();
        assert!(!fresh(&d));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_account_jwk_is_the_public_point() {
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let kp = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, doc.as_ref(), &rng).unwrap();
        let j = jwk_of(kp.public_key().as_ref()).unwrap();
        assert_eq!(B64.decode(j["x"].as_str().unwrap()).unwrap().len(), 32);
        assert_eq!(B64.decode(j["y"].as_str().unwrap()).unwrap().len(), 32);
    }
}
