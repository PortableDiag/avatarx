//! Pictures in a room's frames (the owner's ask, 2026-12-05): any picture, the owner's selfie or a capture, put in a
//! painting's place. A set names its frames: `screens` (films play there too) and `pictures` (frames only), each
//! {node, aspect, label}. Kept as `pictures/<sha256>.<ext>`; the state holds, per room, which picture each frame has.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const MAX_PICTURE: u64 = 15 * 1024 * 1024;

/// The frames of a room: its pictures, then its screens, then its mirrors' glass (a picture there takes the place of
/// the reflection: "the frame over the fireplace", #4784 288), each once.
pub fn frames(set: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    for k in ["pictures", "screens"] {
        for f in set[k].as_array().into_iter().flatten() {
            if f["node"].as_str().is_some_and(|n| !n.is_empty()) && !out.iter().any(|o| o["node"] == f["node"]) {
                out.push(json!({ "node": f["node"], "label": f["label"], "aspect": f["aspect"] }));
            }
        }
    }
    for node in mirror_glass(set) {
        if out.iter().any(|o| o["node"] == node.as_str()) {
            continue;
        }
        let about = set["labels"][&node]["about"].as_str().unwrap_or("");
        let label = if about.is_empty() { "the mirror".to_string() } else { format!("the mirror ({})", about.trim_end_matches('.')) };
        out.push(json!({ "node": node, "label": label, "aspect": null, "mirror": true }));
    }
    out
}

/// The glass of a room's mirrors by node name: mirror_face / mirror_glass (with a number or not), else a plain
/// mirror where the room names no glass. The page draws the reflection on the same nodes.
pub fn mirror_glass(set: &Value) -> Vec<String> {
    let names: Vec<String> = set["labels"].as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    let kind = |n: &str| -> Option<bool> {
        let l = n.to_lowercase();
        let rest = l.strip_prefix("mirror")?.trim_start_matches(['_', '-']);
        let rest = rest.trim_end_matches(|c: char| c.is_ascii_digit()).trim_end_matches(['_', '-']);
        match rest {
            "" => Some(false),
            "face" | "glass" => Some(true),
            _ => None,
        }
    };
    let glass: Vec<String> = names.iter().filter(|n| kind(n) == Some(true)).cloned().collect();
    if !glass.is_empty() { glass } else { names.into_iter().filter(|n| kind(n) == Some(false)).collect() }
}

/// The frames asked for: a node, a label (several frames can share one), "all", or empty for the first.
pub fn pick(frames: &[Value], asked: &str) -> Result<Vec<String>, String> {
    // Words for one place said several ways: over the mantel, the hearth, the fireplace.
    let w = |s: &str| {
        let l = s.to_lowercase().replace(['-', '_'], " ");
        let l = l.replace("mantelpiece", "fireplace").replace("mantle", "fireplace").replace("mantel", "fireplace").replace("hearth", "fireplace").replace("above", "over");
        l.trim_start_matches("the ").trim().to_string()
    };
    let names = |v: &[&Value]| v.iter().filter_map(|f| f["node"].as_str().map(String::from)).collect::<Vec<_>>();
    if frames.is_empty() {
        return Err("this room has no frames named for pictures".into());
    }
    let a = w(asked);
    if a.is_empty() {
        return Ok(names(&[&frames[0]]));
    }
    if a == "all" || a == "every frame" || a == "all frames" {
        return Ok(names(&frames.iter().collect::<Vec<_>>()));
    }
    if let Some(f) = frames.iter().find(|f| f["node"].as_str().is_some_and(|n| n == asked || w(n) == a)) {
        return Ok(names(&[f]));
    }
    let by_label: Vec<&Value> = frames.iter().filter(|f| f["label"].as_str().is_some_and(|l| w(l) == a || w(l).contains(&a))).collect();
    if let Some(first) = by_label.first() {
        return Ok(names(&[*first]));
    }
    // Else by the place word said (fireplace, piano, doors): the first frame whose label or name has it.
    const PLAIN: [&str; 8] = ["painting", "picture", "frame", "over", "the", "wall", "above", "by"];
    for word in a.split_whitespace().filter(|x| x.len() >= 4 && !PLAIN.contains(x)) {
        if let Some(f) = frames.iter().find(|f| [&f["label"], &f["node"]].iter().any(|v| v.as_str().is_some_and(|l| w(l).split_whitespace().any(|lw| lw == word)))) {
            return Ok(names(&[f]));
        }
    }
    let have: Vec<String> = frames.iter().map(|f| format!("{} ({})", f["label"].as_str().unwrap_or(""), f["node"].as_str().unwrap_or(""))).collect();
    Err(format!("no frame {asked:?} here: one of {}", have.join(", ")))
}

pub fn dir(data: &Path) -> PathBuf {
    data.join("pictures")
}

/// A picture's bytes kept by their sha256; the file name. JPEG, PNG or WebP only.
pub fn save(data: &Path, bytes: &[u8]) -> Result<String, String> {
    let ext = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "jpg"
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "webp"
    } else {
        return Err("a picture is a JPEG, PNG or WebP".into());
    };
    if bytes.len() as u64 > MAX_PICTURE {
        return Err(format!("a picture is at most {} MB", MAX_PICTURE / 1024 / 1024));
    }
    use sha2::Digest;
    let sha = format!("{:x}", sha2::Sha256::digest(bytes));
    let name = format!("{sha}.{ext}");
    std::fs::create_dir_all(dir(data)).map_err(|e| e.to_string())?;
    let p = dir(data).join(&name);
    if !p.exists() {
        std::fs::write(&p, bytes).map_err(|e| e.to_string())?;
    }
    Ok(name)
}

/// A kept picture by its file name (sha256.ext, nothing else).
pub fn file(data: &Path, name: &str) -> Option<(PathBuf, &'static str)> {
    let (sha, ext) = name.split_once('.')?;
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let ct = match ext {
        "jpg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        _ => return None,
    };
    let p = dir(data).join(name);
    p.is_file().then_some((p, ct))
}

/// Files no room uses any more go.
pub fn prune(data: &Path, used: &[String]) {
    for e in std::fs::read_dir(dir(data)).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().to_string();
        if !used.contains(&n) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_are_picked_by_node_label_or_all() {
        let set = json!({ "pictures": [{"node": "frame_hall", "label": "hall picture", "aspect": 1.0}],
            "screens": [{"node": "picture_left", "label": "painting over the piano", "aspect": 1.3}, {"node": "picture_right_1", "label": "painting over the sideboard"}, {"node": "frame_hall"}] });
        let f = frames(&set);
        assert_eq!(f.len(), 3, "each frame once");
        assert_eq!(pick(&f, "").unwrap(), vec!["frame_hall"]);
        assert_eq!(pick(&f, "picture-left").unwrap(), vec!["picture_left"]);
        assert_eq!(pick(&f, "the painting over the piano").unwrap(), vec!["picture_left"]);
        assert_eq!(pick(&f, "piano").unwrap(), vec!["picture_left"]);
        assert_eq!(pick(&f, "all").unwrap().len(), 3);
        assert!(pick(&f, "ceiling").unwrap_err().contains("painting over the piano"));
        assert!(pick(&[], "").is_err());
        let dining = json!({ "screens": [{"node": "picture_left", "label": "painting over the piano"}],
            "labels": { "mirror": {"label": "gilt mirror"}, "mirror_face": {"label": "mirror", "about": "The silvered glass of the mirror over the mantel."}, "mirror_rug": {} } });
        let f = frames(&dining);
        assert_eq!(f.len(), 2, "the glass is a frame; the gilt frame and other names are not: {f:?}");
        assert_eq!(pick(&f, "mantel").unwrap(), vec!["mirror_face"]);
        let moved = json!({ "screens": [{"node": "picture-hearth", "label": "painting over the fireplace"}], "labels": { "mirror_face": {} } });
        let f = frames(&moved);
        for asked in ["hearth", "over the mantel", "above the fireplace", "picture hearth", "the frame by the fireplace"] {
            assert_eq!(pick(&f, asked).unwrap(), vec!["picture-hearth"], "{asked}");
        }
        assert_eq!(pick(&f, "mirror").unwrap(), vec!["mirror_face"]);
        assert_eq!(mirror_glass(&json!({ "labels": { "mirror_2": {}, "mirrorball": {} } })), vec!["mirror_2"]);
    }

    #[test]
    fn pictures_are_kept_by_sha_and_only_images() {
        let d = std::env::temp_dir().join(format!("avatarx-pictures-{}", crate::config::random_hex(6).unwrap()));
        let jpg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        let n = save(&d, &jpg).unwrap();
        assert!(n.ends_with(".jpg") && file(&d, &n).is_some());
        assert!(save(&d, b"<svg>").is_err());
        assert!(file(&d, "../../etc/passwd").is_none() && file(&d, "x.jpg").is_none());
        prune(&d, &[]);
        assert!(file(&d, &n).is_none());
    }
}
