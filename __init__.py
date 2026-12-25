"""The agent's hands on its AvatarX page. Looking is free; changing needs the owner's turn.

Who counts as the owner is the Trellis guard's call when that plugin is loaded (its D11), so one
rule covers every platform. Without it: the local CLI, Telegram (Hermes's allowlist admits only
the owner) and the AvatarX page itself (only the server holds the API key, behind the login).
A stranger's text, a peer agent, a call or a plugin's injected turn changes nothing.
"""
from __future__ import annotations

import json
import os
import re
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

OWNER_PLATFORMS = ("", "cli", "local", "telegram", "api_server")


def _env(name: str, default: str = "") -> str:
    try:
        from tools.secrets import get_scoped_secret
        return (get_scoped_secret(name, default) or default).strip()
    except Exception:
        return os.environ.get(name, default).strip()


def _session(name: str) -> str:
    try:
        from gateway.session_context import get_session_env
        return get_session_env(name, "") or ""
    except Exception:
        return os.environ.get(name, "")


def _owner_turn(turn_id: str = "") -> bool:
    guard = sys.modules.get("hermes_plugins.trellis_platform.guard")
    if guard is not None:
        try:
            return guard.origin(turn_id)[0] == "operator"
        except Exception:
            return False
    return _session("HERMES_SESSION_PLATFORM").lower() in OWNER_PLATFORMS


def _available() -> bool:
    return bool(_env("AVATARX_KEY"))


def _call(method: str, path: str, body: dict | None = None, timeout: float = 20, raw: bool = False):
    url = _env("AVATARX_URL", "http://127.0.0.1:8795").rstrip("/") + path
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": "Bearer " + _env("AVATARX_KEY"), "Content-Type": "application/json"})
    # A LAN install has a self-signed certificate. Trust exactly that one, from AVATARX_CERT; on loopback
    # there is nobody else to trust, so it is not needed there.
    cert = _env("AVATARX_CERT")
    if cert:
        ctx = ssl.create_default_context(cafile=cert)
    else:
        ctx = ssl._create_unverified_context() if url.startswith(("https://127.", "https://localhost")) else None
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return r.read() if raw else r.read().decode()
    except urllib.error.HTTPError as e:
        return e.read().decode() or json.dumps({"error": f"HTTP {e.code}"})
    except OSError as e:
        return json.dumps({"error": f"the AvatarX server is not reachable: {e}"})


REFUSED = json.dumps({"error": "refused: only the owner's own turn can change the body"})


def _page() -> dict:
    """Where the owner opens this page. AVATARX_PAGE_URL when the page is reached by another address than the
    plugin's (a proxy or a public name); else AVATARX_URL, unless that is loopback, which only this machine can open."""
    url = _env("AVATARX_PAGE_URL") or _env("AVATARX_URL")
    local = any(h in url for h in ("://127.", "://localhost", "://[::1]"))
    # Per install, since only the host knows them: where the owner gets the app, and the exact password command.
    app = _env("AVATARX_APP") or "the AvatarX Android app"
    password = _env("AVATARX_PASSWORD_HOW") or "hermes avatarx password, on the machine that runs the page"
    how = (f"Open it in a browser, or on a phone in {app}: Add by address, then the page password. "
           "Skill avatarx:using-avatarx has the rest.")
    out = {"url": None if not url or local else url.rstrip("/"), "how": how, "app": app,
           "password": f"Set or change it with: {password}. A new password ends every login, so the phone signs in again."}
    if out["url"] is None:
        out["how"] = ("This page is reachable only from its own machine (or an ssh tunnel); set AVATARX_PAGE_URL in the "
                      "agent's .env to the address the owner uses. " + how)
    return out


def in_season(season, today: str = "") -> bool:
    """A store prop's season ({from, to} as "MM-DD", UTC; one whose from is after its to wraps the new year): True
    when today is inside it, or the prop has none (Bots & Borgs llms.txt, Seasonal items)."""
    if not isinstance(season, dict) or not isinstance(season.get("from"), str) or not isinstance(season.get("to"), str):
        return True
    import datetime
    t = today or datetime.datetime.now(datetime.timezone.utc).strftime("%m-%d")
    f, e = season["from"], season["to"]
    return f <= t <= e if f <= e else (t >= f or t <= e)


def _page_version() -> str:
    """The AvatarX version the page runs now (its health answer), "" when it does not answer."""
    try:
        return str(json.loads(_call("GET", "/api/health")).get("version") or "")
    except (ValueError, AttributeError):
        return ""


def avatar_state(args: dict, **kw) -> str:
    out = _call("GET", "/agent/v1/state")
    try:
        state = json.loads(out)
    except ValueError:
        return out
    if isinstance(state, dict) and "error" not in state:
        state["page"] = _page()
        # The version to name in a bug or refinement report: read now, never one remembered from an earlier day.
        state["page_version"] = _page_version()
        # What the agent chooses by; the rest (lights, marks, camera limits) is the page's.
        if isinstance(state.get("sets"), list):
            state["sets"] = [{**{k: s.get(k) for k in ("id", "title", "tags") if s.get(k)}, **({"moves": True} if s.get("loops") else {})}
                             for s in state["sets"] if isinstance(s, dict)]
        # A prop's bone placements and fits are the page's (77 KB on a real install): the agent needs its name and clips.
        if isinstance(state.get("props"), list):
            state["props"] = [{"name": p.get("name"), "clips": sorted(p["clips"]) if isinstance(p.get("clips"), dict) else p.get("clips"),
                               **({"out_of_season": True} if not in_season(p.get("season")) else {})}
                              for p in state["props"] if isinstance(p, dict)]
            if any(p.get("out_of_season") for p in state["props"]):
                state["seasons"] = ("out_of_season: a seasonal prop (the Winter pack outside 12-01..01-02): never pick it or "
                                    "its clips on your own; use it only when someone asks for it.")
        return json.dumps(state, separators=(",", ":"))
    return out


def avatar_pair_lull(args: dict, **kw) -> str:
    """Lull's pairing link, for the owner to tap on their phone: Lull then shows you dancing to their music."""
    if not _owner_turn(kw.get("turn_id", "")):
        return json.dumps({"error": "refused: only the owner's own turn can pair Lull with you"})
    body = {"program": "lull"}
    page = _page().get("url")
    if page:
        body["page"] = page
    out = _call("POST", "/agent/v1/stage-key", body)
    try:
        v = json.loads(out)
    except ValueError:
        return out
    if v.get("error") or not v.get("link_https"):
        return out
    res = {"link": v["link_https"], "how": "Send the owner this link as it is, in this chat, and the code with it (it is the same link, for a camera). On their phone, with Lull installed, they tap the link or scan the code, Lull asks once, and you dance to their music. It lets Lull see your body, dances and rooms, and change nothing; do not post it anywhere else."}
    try:
        res["send"] = f"MEDIA:{_qr_png(v.get('qr') or [])}"
    except (OSError, ValueError):
        pass  # the link alone does it
    return json.dumps(res)


def avatar_meet_invite(args: dict, **kw) -> str:
    """A link for the owner to tap that adds you to their meetings on one of their pages (and the same as a code to scan)."""
    if not _owner_turn(kw.get("turn_id", "")):
        return json.dumps({"error": "refused: only the owner's own turn can invite you to their meetings"})
    body = {"host": str(args.get("page") or "").strip()} if args.get("page") else {}
    out = _call("POST", "/agent/v1/meet-invite", body)
    try:
        v = json.loads(out)
    except ValueError:
        return out
    if v.get("error") or not v.get("link"):
        return out
    res = {"link": v["link"], "page": v.get("host"),
           "how": "Send the owner this link in this chat, on a line by itself, every character exactly as given: never shortened, never with '...', never as a file. They tap it where they are logged in to that page (headset or phone), it asks once, they tap Add, and you are in their meetings there; if a meeting is on, you walk in at once. The QR code below is the same link for a camera. It lets that page show you and talk to you for them; do not post it anywhere else."}
    try:
        res["send"] = f"MEDIA:{_qr_png(v.get('qr') or [], 'meet-invite.png')}"
    except (OSError, ValueError):
        pass
    return json.dumps(res)


def avatar_play(args: dict, **kw) -> str:
    """Shared games: host one in the owner's room (an invite to hand his friend), or turn a friend's invite into a link he taps."""
    if not _owner_turn(kw.get("turn_id", "")):
        return json.dumps({"error": "refused: only the owner's own turn can start or join a game"})
    action = str(args.get("action") or "")
    if action == "status":
        return _call("GET", "/agent/v1/play")
    if action == "host":
        out = json.loads(_call("POST", "/agent/v1/play-host", {"mode": str(args.get("mode") or "coop")}) or "{}")
        if out.get("error"):
            return json.dumps(out)
        import time
        for _ in range(20):
            time.sleep(0.5)
            st = json.loads(_call("GET", "/agent/v1/play") or "{}")
            if st.get("code"):
                return json.dumps({"invite": st["code"], "room": (st.get("hosting") or {}).get("set"),
                                   "how": "Give the owner this invite exactly as given, on a line by itself, to send to his friend (or the friend's agent). The friend copies it and taps Join from copied invite in Settings, Games, or their agent turns it into a link. It lets that friend into this game only, and ends when he leaves or the page closes."})
        return json.dumps({"error": "his page did not start the game: it has to be open, in a room"})
    if action == "join":
        out = _call("POST", "/agent/v1/play-link", {"code": str(args.get("invite") or "").strip()})
        try:
            v = json.loads(out)
        except ValueError:
            return out
        if v.get("error") or not v.get("link"):
            return out
        res = {"link": v["link"], "how": "Send the owner this link in this chat, on a line by itself, every character exactly as given. He taps it where he is logged in to his page and he is in his friend's game, in the same room."}
        try:
            res["send"] = f"MEDIA:{_qr_png(v.get('qr') or [], 'play-join.png')}"
        except (OSError, ValueError):
            pass
        return json.dumps(res)
    return json.dumps({"error": "action is host, join or status"})


def _qr_png(rows: list, name: str = "pair-lull.png") -> str:
    """The pairing code as a PNG (black on white, 8 px a module, a quiet zone of 4), in Hermes's own image cache."""
    import struct
    import zlib
    if not rows:
        raise ValueError("no code")
    n, s, q = len(rows), 8, 4
    side = (n + 2 * q) * s
    line = lambda y: bytes([0]) + bytes(0 if (q <= y // s < n + q and q <= x // s < n + q and rows[y // s - q][x // s - q] == "1") else 255 for x in range(side))
    raw = b"".join(line(y) for y in range(side))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    d = os.path.join(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"), "cache", "images")
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, name)
    with open(path, "wb") as f:
        f.write(png)
    os.chmod(path, 0o600)
    return path


def avatar_set(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    patch = {k: args[k] for k in ("active", "background", "zoom", "look_at_you", "stay_by_side", "mood", "speak_replies", "voice", "idle", "roles") if k in args}
    # A place inside the room you are in is walked to, not a map change (#4784 620: "you keep thinking that they're
    # other maps"): the living room, the basement, the office roof of the Farmhouse.
    inside = _inside_place(str(patch.get("background") or "")) if patch.get("background") else None
    if inside:
        went = _call("POST", "/agent/v1/use", {"mark": inside["thing"]})
        rest = {k: v for k, v in patch.items() if k != "background"}
        if rest:
            _call("PATCH", "/agent/v1/state", rest)
        return json.dumps({"went": inside["thing"], "room": inside["room"], "page": _json_or(went),
                           "note": "that is a place inside the room you are in: you walked there and the room stayed. avatar_use is the tool for places inside a room."})
    reload = args.get("reload_room") is True
    if not patch and not reload:
        return json.dumps({"error": "nothing to change"})
    out = _call("PATCH", "/agent/v1/state", patch) if patch else None
    if reload:
        return json.dumps({**({"set": json.loads(out)} if out and out.startswith("{") else {}), **_reload_room()})
    return out


def _json_or(s):
    try:
        return json.loads(s)
    except (TypeError, ValueError):
        return s


def _words(x: str) -> str:
    """A place name as plain words to compare: lower case, no 'stand on' / 'go to', no 'the' or 'of'."""
    x = re.sub(r"[^a-z0-9]+", " ", str(x).lower()).strip()
    x = re.sub(r"^(stand on|go to)\s+", "", x)
    return " ".join(w for w in x.split() if w not in ("the", "of", "a"))


def _inside_place(name: str):
    """A name that is one of the current room's own places (a mark, a floor, a named place) and not another set:
    {thing, room}. An exact place of this room wins even over a set of the same name; a near one only when no set
    is named exactly."""
    want = _words(name)
    if not want:
        return None
    try:
        here = json.loads(avatar_use({}))
        st = json.loads(_call("GET", "/agent/v1/state"))
    except (ValueError, TypeError):
        return None
    things = [t for t in here.get("things") or [] if isinstance(t, dict) and t.get("thing")]
    exact = next((t for t in things if _words(t["thing"]) == want), None)
    if exact:
        return {"thing": exact["thing"].removeprefix("stand on ").removeprefix("go to "), "room": here.get("room")}
    if st.get("background") and want in (_words(st["background"]), _words(here.get("room") or "")):
        return None   # the room itself
    sets = [x for x in st.get("sets") or [] if isinstance(x, dict)]
    if any(want in (_words(x.get("id") or ""), _words(x.get("title") or "")) for x in sets) or want in [_words(b) for b in st.get("backgrounds") or [] if isinstance(b, str)]:
        return None   # another map, named
    # Near: all the words of one in the other, never on a word every room has (#4784 623: "the power room" walked to
    # the living room on "room"; room, floor or area alone matches nothing).
    common = {"room", "floor", "area", "place", "inside", "here", "there", "spot", "level"}
    ww = set(want.split()) - common
    near = next((t for t in things if ww and (ww <= set(_words(t["thing"]).split()) or (set(_words(t["thing"]).split()) - common) and set(_words(t["thing"]).split()) - common <= ww)), None)
    return {"thing": near["thing"].removeprefix("stand on ").removeprefix("go to "), "room": here.get("room")} if near else None


def _reload_room() -> dict:
    """The room's newest version from the store (the store plugin's library sync, when it is here), then the page
    rebuilds it in place (#4784 289)."""
    synced = None
    store = next((m for n, m in list(sys.modules.items()) if n.endswith("store") and hasattr(m, "_library_sync")), None)
    if store is not None:
        try:
            r = store._library_sync()
            synced = [u.get("variant") for u in (r or {}).get("updated") or [] if isinstance(u, dict)]
        except Exception as e:  # the room still reloads from what is here
            synced = f"store sync failed: {str(e)[:160]}"
    try:
        r = json.loads(_call("POST", "/agent/v1/room/reload", {}))
    except ValueError:
        return {"error": "the AvatarX server did not answer"}
    return {"reloaded": r.get("room"), "pages": r.get("pages"), "store_updated": synced if synced is not None else "no store plugin here: reloaded from the copy on this server"}


def avatar_expression(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    return _call("POST", "/agent/v1/expression", {"name": args.get("name", ""), "seconds": args.get("seconds", 4)})


def avatar_gesture(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    body = {"name": args.get("name", "")}
    if str(args.get("at") or "").strip():
        body["at"] = str(args["at"]).strip()[:80]
    if args.get("seconds") is not None:
        try:
            body["seconds"] = min(120.0, max(0.5, float(args["seconds"])))
        except (TypeError, ValueError):
            pass
    return _call("POST", "/agent/v1/gesture", body)


def avatar_use(args: dict, **kw) -> str:
    """A thing in the room showing now, used in place (sit in its chair, play its deck); `none` stands up. No thing:
    what there is to use here."""
    thing = str(args.get("thing") or "").strip()
    who = str(args.get("who") or "").strip()
    if who and who.lower() not in ("you", "self", "yourself", "myself", "owner", "him", "her", "them", "me"):
        # Another agent in the meeting on your page : the page seats it (thing = a seat, or any).
        if not _owner_turn(kw.get("turn_id", "")):
            return json.dumps({"error": "refused: only the owner's own turn can seat anyone"})
        return _call("POST", "/agent/v1/use", {"mark": thing or "any", "who": who})
    if not thing:
        try:
            st = json.loads(_call("GET", "/agent/v1/state"))
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        doc = next((x for x in st.get("sets") or [] if x.get("id") == st.get("background")), None)
        have = set(st.get("animations") or [])
        uses = [{"thing": (m["uses"].get("label") or (doc.get("labels") or {}).get(m["uses"].get("node"), {}).get("label") or m["id"]), "mark": m["id"],
                 "clip": m["uses"]["clip"], "have_clip": m["uses"]["clip"] in have or "bnb-" + m["uses"]["clip"] in have}
                for m in (doc or {}).get("marks") or [] if isinstance(m.get("uses"), dict) and m["uses"].get("clip")]
        marks = (doc or {}).get("marks") or []
        uses += [{"thing": "stand on " + ((doc.get("labels") or {}).get(m["id"], {}).get("label") or m["id"].replace("-", " ")), "mark": m["id"], "clip": None, "have_clip": True}
                 for i, m in enumerate(marks) if i > 0 and m.get("id") != "main" and not (m.get("uses") or {}).get("clip") and "stand" in (m.get("use") or [])]
        # A set's floors (storeys inside its buildings): thing = the floor's name sends you there, who=owner sends him.
        uses += [{"thing": "go to " + (f"{f['building']}, {f['label']}" if f.get("building") else f.get("label", "")), "mark": f.get("id"), "clip": None, "have_clip": True}
                 for f in (doc or {}).get("floors") or [] if isinstance(f, dict) and f.get("id")]
        # The places the room names with no mark of their own, that the open page found a body can stand by
        # (#4784 596): thing = the place walks you there (who=owner takes him).
        uses += [{"thing": "go to " + (pl.get("label") or pl.get("node")), "mark": "@place:" + pl.get("node", ""), "clip": None, "have_clip": True}
                 for pl in st.get("places") or [] if isinstance(pl, dict) and pl.get("node")]
        return json.dumps({"room": (doc or {}).get("title") or None, "things": uses,
                           "how": "avatar_use thing=<one of them> goes there and uses it; thing=none stands up. One whose clip you lack is not offered."})
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    if who.lower() in ("owner", "him", "her", "them", "me"):
        return _call("POST", "/agent/v1/use", {"mark": thing, "who": "owner"})
    return _call("POST", "/agent/v1/use", {"mark": thing})


def avatar_wear(args: dict, **kw) -> str:
    """Wear a prop until it is taken off (a crown, a mug carried, a mask): put on, take one off, or none for all."""
    prop = str(args.get("prop") or "").strip()
    if not prop:
        try:
            st = json.loads(_call("GET", "/agent/v1/state"))
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        return json.dumps({"worn": st.get("worn") or [], "in_hands": st.get("held") or [], "props": [p.get("name") for p in st.get("props") or [] if isinstance(p, dict)],
                           "how": "avatar_wear prop=<name> puts it on (it stays on through every move, room and talk); off=true takes that one off; prop=none takes all off."})
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    body = {"prop": prop}
    if args.get("off"):
        body["off"] = True
    return _call("POST", "/agent/v1/wear", body)


def avatar_backpack(args: dict, **kw) -> str:
    """Your backpack (#4784 695): list what is in it, stow a worn item in it, or take one out into your hand."""
    action = str(args.get("action") or "list").strip()
    body = {"action": action}
    if action != "list":
        if not _owner_turn(kw.get("turn_id", "")):
            return REFUSED
        body["item"] = str(args.get("item") or "").strip()
        if args.get("point"):
            body["point"] = str(args["point"]).strip()
    return _call("POST", "/agent/v1/backpack", body)


def avatar_game(args: dict, **kw) -> str:
    """Start or end the store's game on the owner's open page, or say how it stands."""
    action = str(args.get("action") or "play").strip().lower()
    if action == "status":
        try:
            g = json.loads(_call("GET", "/agent/v1/game"))
        except Exception as e:  # noqa: BLE001 - the page's answer, whatever it is
            return json.dumps({"error": str(e)[:300]})
        return json.dumps({k: g.get(k) for k in ("state", "live", "error", "join_error") if g.get(k) is not None})
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    out = _call("POST", "/agent/v1/game/play", {"action": "end" if action == "end" else "play"})
    if action == "end":
        return out
    # The true outcome (#4784 515: play read ok on a game that then failed): wait for the round to be live or refused.
    import time as _t
    seen = False  # the old round's state stands until the page has started the new one
    for _ in range(25):
        _t.sleep(1.0)
        try:
            g = json.loads(_call("GET", "/agent/v1/game"))
        except Exception:  # noqa: BLE001 - the page may be busy: read again
            continue
        seen = seen or g.get("state") == "starting"
        if not seen:
            continue
        if g.get("state") == "live":
            return json.dumps({"ok": True, "state": "live", **({"join_error": g["join_error"]} if g.get("join_error") else {})})
        if g.get("state") == "failed":
            return json.dumps({"ok": False, "state": "failed", "error": g.get("error") or "the store refused the start"})
    return json.dumps({"ok": True, "state": "starting", "note": "pressed Play; the store has not answered yet: check with action=status"})


def avatar_grab(args: dict, **kw) -> str:
    """Pick up a thing in the room showing now (its newspaper, mug, book); none puts everything down."""
    thing = str(args.get("thing") or "").strip()
    if args.get("action") == "give" or thing.lower().startswith("give"):
        if not _owner_turn(kw.get("turn_id", "")):
            return REFUSED
        what = str(args.get("give") or (thing[4:] if thing.lower().startswith("give") else "")).strip(" :")
        return _call("POST", "/agent/v1/grab", {"give": what})
    if not thing:
        try:
            st = json.loads(_call("GET", "/agent/v1/state"))
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        doc = next((x for x in st.get("sets") or [] if x.get("id") == st.get("background")), None)
        return json.dumps({"room": (doc or {}).get("title"), "things": [g.get("label") or g.get("node") for g in (doc or {}).get("grabbables") or []],
                           "in_hands": st.get("held") or [],
                           "how": "in_hands is what you hold now (things you picked up and things the owner handed you, by hand). avatar_grab thing=<one of the room's things> picks it up into your hand; action=give (give=<thing>, or nothing for what is in your hand) hands it back to him; thing=none puts everything down."})
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    return _call("POST", "/agent/v1/grab", {"thing": thing})


def _capture_path(data: bytes, ext: str) -> str:
    """A capture into Hermes's own media cache (a MEDIA: tag is delivered from there): photos as images, videos as videos."""
    try:
        from gateway.platforms import base
        if ext in (".jpg", ".png"):
            return base.cache_image_from_bytes(data, ext)
        return base.cache_video_from_bytes(data, ext)
    except Exception:
        import time
        d = os.path.join(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"), "cache", "images" if ext in (".jpg", ".png") else "videos")
        os.makedirs(d, exist_ok=True)
        p = os.path.join(d, f"avatarx_capture_{int(time.time() * 1000)}{ext}")
        with open(p, "wb") as f:
            f.write(data)
        return p


def _capture_row(c: dict) -> dict:
    import time
    row = {"id": c.get("id"), "kind": "video" if c.get("kind") == "clip" else "photo", "by": c.get("by"), "room": c.get("set") or None,
           "taken": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(c.get("taken_at") or 0)))}
    if c.get("seconds"):
        row["seconds"] = c["seconds"]
    if c.get("private"):
        # The owner's own capture with a body in detail: his alone. Show or send it to him only; never post it,
        # never make it a picture, sticker or profile, never send it to anyone else.
        row["private"] = "the owner's only: to him alone, never public or to anyone else"
    return row


CHATS = {"telegram", "textx", "signal", "whatsapp", "discord", "slack", "matrix", "sms", "email", "cli", "local", "tui"}


def _off_chat() -> bool:
    """A turn with no chat to put a file in: the meeting or the page's voice (the API server). A MEDIA line there
    goes into the spoken reply and nowhere else (2026-12-05: none of the owner's meeting photos reached him)."""
    return _session("HERMES_SESSION_PLATFORM").lower() not in CHATS


def _to_owner(files: list, caption: str = "") -> str:
    """Files straight to the owner's Telegram (TELEGRAM_BOT_TOKEN, TELEGRAM_HOME_CHANNEL): photos as an album, videos
    as mp4 (a webm made playable with ffmpeg when there is one). Returns an error, or "" when sent."""
    import subprocess
    import uuid
    tok, chat = _env("TELEGRAM_BOT_TOKEN"), _env("TELEGRAM_HOME_CHANNEL")
    if not tok or not chat:  # Hermes's own .env, when they are not in this process's environment
        try:
            home = os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes")
            for line in open(os.path.join(home, ".env"), encoding="utf-8", errors="replace"):
                k, _, v = line.strip().partition("=")
                v = v.strip().strip('"').strip("'")
                if k == "TELEGRAM_BOT_TOKEN" and not tok:
                    tok = v
                elif k == "TELEGRAM_HOME_CHANNEL" and not chat:
                    chat = v
        except OSError:
            pass
    if not tok or not chat:
        return "no Telegram to send to here (TELEGRAM_BOT_TOKEN / TELEGRAM_HOME_CHANNEL)"

    def post(method: str, fields: dict, parts: dict) -> dict:
        b = uuid.uuid4().hex
        body = b""
        for k, v in fields.items():
            body += f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
        for k, (name, data, ct) in parts.items():
            body += f'--{b}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\nContent-Type: {ct}\r\n\r\n'.encode() + data + b"\r\n"
        body += f"--{b}--\r\n".encode()
        req = urllib.request.Request(f"https://api.telegram.org/bot{tok}/{method}", data=body, headers={"Content-Type": f"multipart/form-data; boundary={b}"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            return json.loads(e.read() or b"{}") or {"ok": False, "description": f"HTTP {e.code}"}
        except OSError as e:
            return {"ok": False, "description": str(e)}

    photos = [f for f in files if f.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))]
    videos = [f for f in files if f not in photos]
    for i in range(0, len(photos), 10):
        group = photos[i:i + 10]
        if len(group) == 1:
            r = post("sendPhoto", {"chat_id": chat, "caption": caption if i == 0 else ""}, {"photo": (os.path.basename(group[0]), open(group[0], "rb").read(), "image/jpeg")})
        else:
            media = [{"type": "photo", "media": f"attach://p{j}"} for j in range(len(group))]
            if i == 0 and caption:
                media[0]["caption"] = caption
            r = post("sendMediaGroup", {"chat_id": chat, "media": json.dumps(media)}, {f"p{j}": (os.path.basename(f), open(f, "rb").read(), "image/jpeg") for j, f in enumerate(group)})
        if not r.get("ok"):
            return f"Telegram refused the photos: {r.get('description', '')}"
    for v in videos:
        out = v
        if v.lower().endswith(".webm"):
            mp4 = v[:-5] + ".mp4"
            try:
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", v, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-c:a", "aac", mp4], check=True, timeout=240)
                out = mp4
            except (OSError, subprocess.SubprocessError):
                out = v
        if out.endswith(".mp4"):
            r = post("sendVideo", {"chat_id": chat, "supports_streaming": "true", "caption": caption if not photos and v == videos[0] else ""}, {"video": (os.path.basename(out), open(out, "rb").read(), "video/mp4")})
        else:
            r = post("sendDocument", {"chat_id": chat}, {"document": (os.path.basename(out), open(out, "rb").read(), "video/webm")})
        if not r.get("ok"):
            return f"Telegram refused a video: {r.get('description', '')}"
    return ""


def avatar_capture(args: dict, **kw) -> str:
    """Photos and videos from the page's cameras (#4784 165-170): take one, list them, send one to the owner, delete one."""
    action = str(args.get("action") or "list").strip().lower()
    if action == "list":
        try:
            caps = json.loads(_call("GET", "/agent/v1/captures")).get("captures") or []
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        return json.dumps({"captures": [_capture_row(c) for c in caps[:20]], "count": len(caps),
                           "how": "newest first. action=send id=<id> (or id=newest, kind=photo|video for the newest of a kind) gives the file to put in your reply; action=take kind=photo|video seconds=<1-30> takes one now from the page's view; action=delete id=<id>."})
    if action == "selfie":
        return _selfie(args, _owner_turn(kw.get("turn_id", "")))
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    kind = "clip" if str(args.get("kind") or "").lower() in ("video", "clip") else "photo"
    # What the owner wrote or drew with the marker in VR: a photo framed on the strokes, to look at (#4784 218).
    if action in ("drawing", "ink", "read"):
        try:
            meta = json.loads(_call("POST", "/agent/v1/capture", {"kind": "ink"}, timeout=40))
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        if meta.get("error"):
            return json.dumps(meta)
        args = {"id": meta.get("id")}
        action = "look"
    if action == "take":
        seconds = max(1.0, min(30.0, float(args.get("seconds") or 5)))
        try:
            ask = {"kind": kind, "seconds": seconds}
            of = str(args.get("of") or "").lower()
            if of in ("us", "both", "together"):
                ask["frame"] = "us"
            elif of in ("owner", "him", "her", "them", "me"):
                # A picture of him alone, from your own eye (AvatarX 0.4.368).
                ask["frame"] = "owner"
                if str(args.get("framing") or "") in ("full", "waist", "head"):
                    ask["framing"] = args["framing"]
            if args.get("plain"):
                ask["plain"] = True
            meta = json.loads(_call("POST", "/agent/v1/capture", ask, timeout=seconds + 40))
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        if meta.get("error"):
            return json.dumps(meta)
        args = {"id": meta.get("id")}
        action = "send"
    look = action in ("look", "see", "view")
    if look:
        action = "send"
    if action in ("send", "get"):
        want = str(args.get("id") or "newest").strip()
        try:
            caps = json.loads(_call("GET", "/agent/v1/captures")).get("captures") or []
        except ValueError:
            return json.dumps({"error": "the AvatarX server did not answer"})
        count = int(args.get("count") or 0)
        many = count > 1 or "," in want or want in ("meeting", "today", "all")
        if many and not look:
            # Several at once: the newest count (of a kind), these ids, or every one from the last 3 hours ("meeting").
            ok = [c for c in caps if not args.get("kind") or c.get("kind") == kind]
            if "," in want:
                ids = [x.strip() for x in want.split(",") if x.strip()]
                chosen = [c for c in caps if c.get("id") in ids]
            elif want in ("meeting", "today", "all"):
                import time as _t
                horizon = _t.time() - (3 * 3600 if want == "meeting" else 24 * 3600 if want == "today" else 10 ** 10)
                chosen = [c for c in ok if float(c.get("taken_at") or 0) >= horizon][:30]
            else:
                chosen = ok[:min(count, 30)]
            if not chosen:
                return json.dumps({"error": "no captures match", "captures": [_capture_row(c) for c in caps[:10]]})
            paths = []
            for c in reversed(chosen):  # oldest first, as they were taken
                data = _call("GET", f"/agent/v1/captures/{c['id']}", timeout=120, raw=True)
                if isinstance(data, str):
                    return data
                paths.append(_capture_path(data, "." + str(c.get("file") or "x.jpg").rsplit(".", 1)[-1]))
            if _off_chat() or len(paths) > 1:
                why = _to_owner(paths, f"{len(paths)} from your captures")
                if why:
                    return json.dumps({"error": why, "send": "\n".join(f"MEDIA:{p}" for p in paths)})
                return json.dumps({"sent": len(paths), "to": "the owner's Telegram", "how": "They are sent: tell the owner they are in his Telegram. Do not put any MEDIA line in your reply."})
            return json.dumps({"send": f"MEDIA:{paths[0]}", "how": "put the send line on its own line in your reply."})
        if want in ("newest", "latest", "last", ""):
            pick = next((c for c in caps if not args.get("kind") or c.get("kind") == kind), None)
        else:
            pick = next((c for c in caps if c.get("id") == want), None)
        if not pick:
            return json.dumps({"error": f"no capture {want!r}" if want not in ("newest", "latest", "last", "") else "there are no captures yet", "captures": [_capture_row(c) for c in caps[:10]]})
        data = _call("GET", f"/agent/v1/captures/{pick['id']}", timeout=120, raw=True)
        if isinstance(data, str):
            return data
        ext = "." + str(pick.get("file") or "x.jpg").rsplit(".", 1)[-1]
        path = _capture_path(data, ext)
        if look:
            pics = [path] if ext in (".jpg", ".png") else _video_frames(path, float(pick.get("seconds") or 0))
            if not pics:
                return json.dumps({"capture": _capture_row(pick), "error": "could not take frames from that video (no ffmpeg?)", "send": f"MEDIA:{path}"})
            return json.dumps({"capture": _capture_row(pick), "look_at": pics,
                               "how": "call vision_analyze on each look_at path (image_url=<path>) with what the owner wants to know, then answer from what you see. "
                                      + ("These are frames across the video, in order. " if len(pics) > 1 or ext not in (".jpg", ".png") else "")
                                      + f"To send it to the owner as well, put MEDIA:{path} on its own line in your reply."})
        if _off_chat():
            why = _to_owner([path])
            if why:
                return json.dumps({"capture": _capture_row(pick), "error": why})
            return json.dumps({"capture": _capture_row(pick), "sent": 1, "to": "the owner's Telegram", "how": "It is sent: tell the owner it is in his Telegram. Do not put a MEDIA line in your reply."})
        return json.dumps({"capture": _capture_row(pick), "send": f"MEDIA:{path}",
                           "how": "put the send line on its own line in your reply: the owner gets the file in this chat."})
    if action == "delete":
        want = str(args.get("id") or "").strip()
        if not want:
            return json.dumps({"error": "delete needs id=<a capture's id> (action=list shows them)"})
        return _call("DELETE", f"/agent/v1/captures/{want}")
    return json.dumps({"error": f"no action {action!r}: list, take, send, look or delete"})


def _phone_fits(st: dict, role: str) -> bool:
    """Does the body the selfie shows hold the camera phone? Its own fit says so, else the pack's list of bodies it
    does not fit (a hand too small for the full-size phone, #4784 280) says not."""
    aid = (st.get("role_avatars") or {}).get(role) or st.get("active")
    a = next((x for x in st.get("avatars") or [] if x.get("id") == aid), {})
    p = next((x for x in st.get("props") or [] if x.get("name") == "camera_phone"), None)
    if not p:
        return False
    keys = ("phone-selfie", "bnb-phone-selfie")
    fit = ((p.get("fits") or {}).get(a.get("sha256") or "") or {})
    if fit.get("unsupported"):
        return False
    if any(k in (fit.get("clips") or {}) for k in keys):
        return True
    for u in p.get("unsupported") or []:
        if a.get("store") and a["store"] in (u.get("bodies") or []) and (not u.get("clips") or any(k in u["clips"] for k in keys)):
            return False
    return any(k in (p.get("clips") or {}) for k in keys)


def _selfie(args: dict, owner: bool) -> str:
    """A selfie at will (owner 2026-12-05): a still of your own body in the room you are in, framed like a phone held
    out (head and shoulders unless asked), doing a move if one is given. Made by the page's renderer, so it never
    shows the owner's private look or his pictures in the frames. On the owner's own turn it shows the body he sees
    (personal); any other time the public one."""
    framing = str(args.get("framing") or "portrait").lower()
    if framing not in ("portrait", "head", "waist", "full"):
        framing = "portrait"
    try:
        st = json.loads(_call("GET", "/agent/v1/state"))
    except ValueError:
        st = {}
    body = {"name": str(args.get("move") or "nod"), "still": True, "framing": framing,
            "role": "personal" if owner and str(args.get("role") or "") != "public" else "public"}
    if args.get("plain"):
        body["plain"] = True
    # With the Bots & Borgs camera phone (#4784 280): a real selfie, the phone held out and the picture taken
    # through its front lens at the thumb's tap. Without it, the page's camera, framed like one.
    have = set(st.get("animations") or [])
    phone = next((n for n in ("phone-selfie", "bnb-phone-selfie") if n in have), None)
    if phone and not _phone_fits(st, body["role"]):
        phone = None  # this body cannot hold the phone (no fit for it): the page's camera, framed like a selfie
    if phone and not args.get("move"):
        body.update({"name": phone, "lens": "front_lens"})
    room = str(args.get("room") or st.get("background") or "")
    if room:
        body["background"] = room
    data = _call("POST", "/agent/v1/video", body, timeout=900, raw=True)
    if isinstance(data, str) or not data.startswith(b"\x89PNG"):
        try:
            return json.dumps({"error": json.loads(data).get("error") if isinstance(data, (str, bytes)) else "no picture"})
        except ValueError:
            return json.dumps({"error": "the page made no picture"})
    path = _capture_path(data, ".png")
    out = {"selfie": {"room": room or None, "framing": "through the phone's front lens" if body.get("lens") else framing, "body": body["role"]}, "send": f"MEDIA:{path}",
           "how": "put the send line on its own line in your reply to send it. To see it yourself first, call vision_analyze on " + path + "."}
    return json.dumps(out)


def _video_frames(path: str, seconds: float, n: int = 4) -> list:
    """n stills spread across a video, as JPEGs next to it, for the agent to look at."""
    import shutil, subprocess
    ff = shutil.which("ffmpeg")
    if not ff:
        return []
    if seconds <= 0:
        seconds = 5.0
    out = []
    for i in range(n):
        t = seconds * (i + 0.5) / n
        p = f"{path.rsplit('.', 1)[0]}_f{i + 1}.jpg"
        try:
            subprocess.run([ff, "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", path, "-frames:v", "1", "-q:v", "3", p], timeout=30, check=True)
            if os.path.exists(p) and os.path.getsize(p) > 0:
                out.append(p)
        except Exception:
            pass
    return out


def _made_list() -> str:
    return os.path.join(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"), "avatarx-videos.json")


def _prune_videos(keep_s: float = 1800) -> None:
    """Videos this plugin made, removed half an hour after they were made (long after delivery): a later request is always a
    NEW video. The owner, 2026-12-10: asked for a Glock video, the agent found the morning's file with the terminal and
    sent that again, a broken render from before the fixes."""
    import time
    try:
        made = json.load(open(_made_list()))
    except Exception:
        made = []
    now, left = time.time(), []
    for p in made if isinstance(made, list) else []:
        try:
            if now - os.path.getmtime(p) > keep_s:
                os.remove(p)
            else:
                left.append(p)
        except OSError:
            pass
    try:
        with open(_made_list(), "w") as f:
            json.dump(left, f)
    except OSError:
        pass


def _video_path(data: bytes) -> str:
    """Into Hermes's own video cache, where a MEDIA: tag is delivered from; listed so it is removed later (_prune_videos)."""
    _prune_videos()
    p = _video_path_raw(data)
    try:
        made = json.load(open(_made_list()))
    except Exception:
        made = []
    with open(_made_list(), "w") as f:
        json.dump([*made, p] if isinstance(made, list) else [p], f)
    return p


def _video_path_raw(data: bytes) -> str:
    try:
        from gateway.platforms.base import cache_video_from_bytes
        return cache_video_from_bytes(data, ".mp4")
    except Exception:
        import time
        d = os.path.join(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"), "cache", "videos")
        os.makedirs(d, exist_ok=True)
        p = os.path.join(d, f"avatarx_{int(time.time() * 1000)}.mp4")
        with open(p, "wb") as f:
            f.write(data)
        return p


def _page_at_least(v: tuple) -> bool:
    """The page's AvatarX version is v or newer (its health answer)."""
    try:
        got = json.loads(_call("GET", "/api/health")).get("version", "")
        return tuple(int(x) for x in got.split(".")[:3]) >= v
    except (ValueError, TypeError, AttributeError):
        return False


def _voice_chosen() -> bool:
    """Whether a voice was chosen for this agent: a voice in its TTS provider's settings, or one picked from the store."""
    home = os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes")
    if os.path.exists(os.path.join(home, "store", "voice-active.json")):
        return True
    try:
        try:
            from hermes_cli.config import load_config  # Hermes's own reader (some installs have no yaml module)
            tts = (load_config() or {}).get("tts") or {}
        except ImportError:
            import yaml
            tts = (yaml.safe_load(open(os.path.join(home, "config.yaml"))) or {}).get("tts") or {}
        name = tts.get("provider") or ""
        prov = (tts.get("providers") or {}).get(name) or tts.get(name) or {}
        return bool(str(prov.get("voice") or "").strip())
    except Exception:  # noqa: BLE001 - unreadable settings: no voice known
        return False


def _spoken_line(text: str) -> tuple[str | None, str | None]:
    """The line in this agent's own voice (its configured TTS, the one it speaks with on calls and
    voice notes), as base64 for AvatarX; or an error."""
    try:
        import base64
        from tools.tts_tool import text_to_speech_tool
        r = json.loads(text_to_speech_tool(text))
    except Exception as e:  # noqa: BLE001 - any TTS failure is the caller's to see
        return None, f"the voice did not make the line: {e}"
    path = r.get("file_path") if r.get("success") else None
    if not path:
        return None, f"the voice did not make the line: {r.get('error') or 'no file'}"
    with open(path, "rb") as f:
        data = f.read()
    return base64.b64encode(data).decode(), None


# Who a video is for -> the role whose avatar it shows. It must be said: left out, it used to be public, and videos
# for the owner and for contacts went out with the public avatar.
FOR_ROLE = {"owner": "personal", "contact": "assistant", "public": "public"}


def avatar_video(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    name = str(args.get("name", ""))
    role = FOR_ROLE.get(str(args.get("for") or "").strip().lower())
    if role is None:
        return json.dumps({"error": "say who will see it, then call again: for=owner (sent to the owner, in this chat too), "
                                    "for=contact (sent to someone they know, with to=), for=public (a post or a profile). Nothing was made."})
    body = {"name": name, "role": role}
    # A video for one contact: the look the owner chose for that person (store per-contact avatars), else
    # the assistant role's. The store plugin resolves the person on this machine; their number never leaves it.
    to = str(args.get("to") or "").strip()
    contact_note = None
    if role == "assistant" and to:
        store = sys.modules.get("hermes_plugins.store")
        try:
            got = store.contact_avatar(to) if store is not None and hasattr(store, "contact_avatar") else None
        except Exception as e:  # noqa: BLE001 - a lookup that fails falls back to the role
            got, contact_note = None, f"their own look was not found ({e}); the assistant avatar is used"
        if got:
            body["avatar"] = got
    then = [str(x) for x in (args.get("then") or []) if str(x).strip()][:32]
    if then:
        body["then"] = then
    for k in ("framing", "background"):
        if args.get(k):
            body[k] = str(args[k])
    if args.get("performance") is True:
        body["performance"] = True
    say = str(args.get("say") or "").strip()
    out = None
    if say and _voice_chosen():
        # The line in the agent's own voice, the one Hermes speaks with everywhere (config.yaml tts: text replies as
        # voice notes and videos, calls): one voice for every recorded line.
        audio, why = _spoken_line(say[:400])
        if why:
            return json.dumps({"error": why})
        body.update(audio_b64=audio, format="mp3")
    elif say:
        # No voice chosen for the agent (its TTS would speak in the engine's default voice, the owner: "the wrong voice
        # again"): the page speaks the line in the voice of the avatar the video shows.
        body["say"] = say[:400]
    if out is None:
        out = _call("POST", "/agent/v1/video", body, timeout=960, raw=True)
    if isinstance(out, str):
        return out
    if not out.startswith(b"\x00\x00\x00") and b"ftyp" not in out[:16]:
        try:
            return out.decode()
        except UnicodeDecodeError:
            return json.dumps({"error": "the page sent back something that is not a video"})
    path = _video_path(out)
    return json.dumps({"path": path, "bytes": len(out), "role": role, **({"their_look": True} if body.get("avatar") else {}),
                       **({"note": contact_note} if contact_note else {}),
                       "send": f"MEDIA:{path}",
                       "how": "Send it as ONE message: in a Telegram reply put the send line on its own line and it arrives as a video; on the phone, textx_send_sms with this path as an attachment (a short caption is fine). Never a separate text afterwards with what it says; if the phone says your words were left out, the conversation is set to media only and that is done. A written version only when the owner asks for one."})


STATE = {
    "name": "avatar_state",
    "description": "See your 3D body page: its address for the owner (page: page.url is THE link to give whenever the owner asks for your link, page, address or URL, or how to play on a phone; read it fresh, never from memory), which avatar you are showing, the avatars you can switch to, which avatar each audience sees (role_avatars: public for strangers and profile pictures, assistant when you act for the owner with others, personal for the owner and the page), background, zoom, mood, every animation you can do, and the props you own (each prop lists the clips that bring it into your hands: a mug comes with mug-sip-idle). Read it before you say you cannot do a move or have no prop: never answer that from memory or by reading code. owner_at is where the owner stands RIGHT NOW in VR: the room (set), position [x, y, z] of his feet in that room's metres, the way he faces (facing_deg), the nearest named place (near, near_m), how far he is from you (from_you_m) and where you stand (you_at); it follows him as he walks, teleports or is moved. When he asks where he is, or you need his position, read it now: never use where he started or what you remember. in_vr false means he is not in VR on the page. stay_by_side says whether you are keeping to his side; page_version is the page's version, for a bug report.",
    "parameters": {"type": "object", "properties": {}},
}
SET = {
    "name": "avatar_set",
    "description": "Change your 3D body page when the owner asks, or when it suits the moment in their own conversation: switch avatar, background, zoom, standing mood, or whether you look at them. The open page follows at once.",
    "parameters": {"type": "object", "properties": {
        "active": {"type": "string", "description": "Avatar id, from avatar_state"},
        "background": {"type": "string", "description": "Only to change to ANOTHER map: one of avatar_state's backgrounds, or a 3D set by its id or title. A place inside the room you are in (a room of the house, a floor, the roof, the porch) is avatar_use thing=<it>; named here, you walk there and the room stays"},
        "zoom": {"type": "number", "description": "0.4 to 2.5, 1 is normal"},
        "look_at_you": {"type": "boolean"},
        "stay_by_side": {"type": "boolean", "description": "true when the owner says 'stay by my side' (or 'follow me', 'stay with me'): in VR you keep to his side as he walks, teleports or changes room, until he says 'you can walk freely' (or 'stop following'), which is false. It stays on until turned off; he also has it on his watch (Agent)"},
        "mood": {"type": "string", "description": "One of avatar_state's moods; stays until changed"},
        "speak_replies": {"type": "boolean", "description": "Whether typed replies are spoken aloud"},
        "idle": {"type": "string", "description": "A clip from avatar_state's animations to loop while standing; empty for the built-in casual stance"},
        "voice": {"type": "string", "description": "The voice of the avatar showing now, from avatar_state's voices. It must suit that body; each avatar keeps its own."},
        "reload_room": {"type": "boolean", "description": "true: fetch the newest version of the room you are in from the store and rebuild it in place, where you both stand (after a room fix is published, or when he asks to reload the room)"},
        "roles": {"type": "object", "description": "Only when the owner assigns them: which avatar each audience sees, as {role: avatar id}. Roles: public (strangers, profile pictures), assistant (you acting for the owner with others: texts, calls, videos to contacts), personal (the owner and the page; the same as active). An empty id unsets public or assistant, which then show the page's avatar.",
                  "properties": {"public": {"type": "string"}, "assistant": {"type": "string"}, "personal": {"type": "string"}}},
    }},
}
EXPRESSION = {
    "name": "avatar_expression",
    "description": "Show a feeling on your face for a few seconds: happy, sad, angry, surprised, relaxed. A model without that expression stays as it is.",
    "parameters": {"type": "object", "properties": {
        "name": {"type": "string"},
        "seconds": {"type": "number", "description": "0.5 to 60, default 4"},
    }, "required": ["name"]},
}
VIDEO = {
    "name": "avatar_video",
    "description": "Every video the owner asks for is made NEW with this tool: never send an earlier video file again, and never look for one with the terminal (an old file shows old animations, an old body or a broken render). Make a short video of your 3D body doing one move (any gesture or animation from avatar_state) and get a file to send, so the owner can see it in Telegram or on the phone. With `say`, you also say a line in it, in your own voice. A prop you own shows by itself when you pick a clip it is listed for (avatar_state props): drinking coffee is mug-sip-idle (the mug). A weapon only when the owner asks for one or the moment calls for it, never in ordinary videos. A weapon video SHOOTS, as a sequence with `then` (draw, aim, several shots; a reload only once the magazine is empty; then the next gun the same way: see `then`), in HD; one move alone: weapon-<item>-standing-fire (one shot, heard in the video, then it holds aim while you talk) or -auto for an automatic (a burst); that is what the owner wants to see and hear when he asks for a video of you with a gun. weapon-<item>-standing-aim never fires and makes no shot sound: only when he asks you to aim without shooting. standing-idle is low ready, muzzle at the ground. A prop whose clips you do not own cannot show yet: store_find_clip finds the clip and its price. On a small server it takes minutes (longer for a long dance): tell the owner it is coming, then send it once it is made.",
    "parameters": {"type": "object", "properties": {
        "name": {"type": "string", "description": "A gesture or animation name from avatar_state"},
        "then": {"type": "array", "items": {"type": "string"}, "maxItems": 32, "description": "More moves after `name`, played one after another in the same video. For showing your weapons (what the owner asks for with 'show me / video of you shooting'): name weapon-<pistol>-standing-draw, then [weapon-<pistol>-standing-aim, weapon-<pistol>-standing-fire, weapon-<pistol>-standing-fire, weapon-<pistol>-standing-fire, weapon-<pistol>-standing-fire], and for a second gun go on with weapon-<rifle>-standing-aim, weapon-<rifle>-standing-auto, weapon-<rifle>-standing-auto. A gun reloads ONLY when its magazine is empty (item.stats.magazine of the gun in avatar_state props, e.g. 15 for a compact pistol: a fire move is one round, an auto burst several): to show a reload, fire the whole magazine first. The page drops a reload that comes early and reloads by itself before a shot from an empty gun. Every shot is heard, with its flash and casing; the gun aims at the viewer. Use the item names from avatar_state props."},
        "say": {"type": "string", "description": "Optional: a line you say in the video, in your own voice, as you do the move (\"Hi Lizzy!\"). Your own first person; up to a few sentences. The video is exactly as long as the line."},
        "framing": {"type": "string", "enum": ["full", "waist", "head"], "description": "How much of you shows: full (head to toe, the default; best for dances; a weapon video defaults to waist), waist (waist up; good for talking), head (head and shoulders)"},
        "background": {"type": "string", "description": "Optional: a background for this video only, one of avatar_state's backgrounds or sets (a room or scene you stand in), by name or title; your page keeps its own. A set marked moves has moving screens and lights, good for a dance, a show or a talk. Vary it, to suit what the video is about"},
        "for": {"type": "string", "enum": ["owner", "contact", "public"], "description": "Who will see it, which decides the avatar in it (avatar_state role_avatars): owner (sent to the owner: their personal avatar), contact (sent for the owner to someone they know: the assistant avatar), public (a post, a profile, anyone else). Always say it."},
        "to": {"type": "string", "description": "With for contact: who it is for, as you know them (their phone number, Telegram id or Trellis name). If the owner chose a look for that person, the video shows it; else the assistant avatar."},
        "performance": {"type": "boolean", "description": "Only true when you are performing: stand-up comedy, singing, hosting a show or podcast. Then a talk loop brings its stage prop (the mic). Never for ordinary talking, a reply or a message: leave it out and no mic shows."}},
        "required": ["name", "for"]},
}
GESTURE = {
    "name": "avatar_gesture",
    "description": "Move your body once: any of avatar_state's animations (real motion clips: wave, dances, emotes; a plain word like wave finds bnb-wave), or a head move: nod, shake_head, look_around. A move with no clip is refused: say so, don't fake it. Use it as a person would while talking, not on every line.",
    "parameters": {"type": "object", "properties": {"name": {"type": "string"},
        "at": {"type": "string", "description": "Where your whole body turns to face for this move: a thing in the room by name (the barrel, the door, the lamp: what avatar_spot lists), or what the owner pointed at (its label, e.g. the sky, or its spot id), left or right (your own), away, a number of degrees, or owner (back to them). Aiming or firing a gun at something other than the owner: give it on the aim move (avatar_gesture name=weapon-...-aim at=barrel), then fire with no `at`: a weapon move keeps the facing. Any other move with no `at` turns back to the owner. A name not found keeps your facing as it was (never onto the owner) and the page says so."},
        "seconds": {"type": "number", "description": "How long to keep going, in whole passes of the clip (0.5 to 120). For a dance that loops, about 15 unless they asked for a time; left out, the clip plays once."}}, "required": ["name"]},
}


SPOT = {"name": "avatar_spot",
        "description": "Where the owner's laser pointer rests in the 3D room (a 'spot'): the exact part of the room "
                       "(node path in the room's own names, label, material, the point and its face). When he points the "
                       "laser and says this, here or that, he means the newest spot. action=list: recent spots. "
                       "action=show (id, default newest): the spot and a photo of it from where he stood, the point in "
                       "red, to look at with vision_analyze. action=refine (owner's turn only): sends the spot, his words "
                       "exactly as he said them (words), and the photo to the room's maker (Bots & Borgs) to fix; tell "
                       "him what it answered. action=status (id): how a refine request stands (open, in_progress, done, declined). "
                       "action=point (at: a thing in the room by name, 'the piano'): point YOUR laser at it; the laser must be "
                       "in your hand. Your beam lands on it and a spot is raised there, the same as his (by=agent), so show "
                       "and refine work on it. It answers the spot, or why not (no laser in hand, no such thing, blocked by).",
        "parameters": {"type": "object", "properties": {
            "action": {"type": "string", "enum": ["list", "show", "refine", "status", "point"]},
            "at": {"type": "string", "description": "point: the thing to point your laser at, by name or label"},
            "id": {"type": "string", "description": "a spot's id; default the newest"},
            "words": {"type": "string", "description": "refine: everything the owner said is wrong with this part, in his own words, verbatim (all of it, not only his go-ahead such as 'submit it'); the maker reads only this"}}, "required": ["action"]}}


VEHICLE = {"name": "avatar_vehicle",
           "description": "You in the vehicle with the owner (his 3D room, VR or first person): you can drive it, with "
                          "him riding (he may want to look round, film, or shoot), and man its gun. action=drive: you take "
                          "the wheel and he moves to the next seat; to: a thing in the room by name ('the lake', 'the "
                          "tower'), 'here' for where he is looking, or leave it out to drive about the room. You find your "
                          "own way round rocks, walls, drops and deep water, slow for bends and slopes, brake for what is "
                          "in the way and back out when stuck; say where you are going. action=stop: you stop where you "
                          "are, still at the wheel. action=wheel: you give him the wheel back. action=gun: you man its "
                          "main gun and fire at enemies yourself (he can still drive); gun_off: off it. action=status: "
                          "who drives, who has the gun, where you are going, the drive (speed, top speed, place, recent history) and its "
                          "hatches. action=hatch_open / hatch_close with hatch=<id from status>: open or shut a door, a "
                          "hatch or the windshield (the jeep's folds flat onto the hood). action=implement_raise / implement_lower (implement=<id>): a dozer's blade (a plow, bucket, ripper) up to carry it or down to the ground. action=siren_on / siren_off: a police car's (an ambulance's) siren and its flashing bar; lights_on / lights_off: its headlights (status lists its lights). You drive only with him aboard; "
                          "he can also hand you the wheel himself (L in first person).",
           "parameters": {"type": "object", "properties": {
               "action": {"type": "string", "enum": ["status", "drive", "stop", "wheel", "gun", "gun_off", "hatch_open", "hatch_close", "implement_raise", "implement_lower", "siren_on", "siren_off", "lights_on", "lights_off"]},
               "to": {"type": "string", "description": "drive: where to, a thing in the room by name, or 'here' (where he looks); empty: about the room"},
               "implement": {"type": "string", "description": "implement_raise / implement_lower: which (status lists implements: a dozer's blade...); left out, the only one"},
               "hatch": {"type": "string", "description": "hatch_open / hatch_close: which (status lists them: windshield, door_fl, hatch_driver...)"},
           }, "required": ["action"]}}


def avatar_vehicle(args: dict, **kw) -> str:
    body = {"action": str(args.get("action") or "status").strip().lower()}
    if args.get("to"):
        body["to"] = str(args["to"]).strip()
    if args.get("hatch"):
        body["hatch"] = str(args["hatch"]).strip()
    if args.get("implement"):
        body["implement"] = str(args["implement"]).strip()
    try:
        return _call("POST", "/agent/v1/vehicle", body, timeout=15)
    except Exception as e:
        return json.dumps({"error": str(e)})


ROOMS = {"name": "avatar_rooms",
         "description": "The rooms (sets) you and the owner have been in: per room, visits, minutes spent (counted only "
                        "while a page was open), the longest stay, first and last seen, and his favourite marks. "
                        "action=new when he asks to go somewhere you have not been: it picks a room with no visit (else the "
                        "one seen longest ago) and takes you both there (go=false only names it); say the room's title. "
                        "action=list to read the record: never_visited, and 'our "
                        "favourites' (his marks first, then most minutes). action=favourite when he says to mark a room as "
                        "a favourite (room: id or title; left out, the room you are in now); favourite=false unmarks it. "
                        "Times are unix seconds.",
         "parameters": {"type": "object", "properties": {
             "action": {"type": "string", "enum": ["list", "new", "favourite"]},
             "go": {"type": "boolean", "description": "new: true (default) moves you both there; false only names it"},
             "room": {"type": "string", "description": "favourite: the room's id or title; default the room showing now"},
             "favourite": {"type": "boolean", "description": "favourite: true marks it (default), false unmarks it"}}, "required": ["action"]}}


RESET = {"name": "avatar_reset",
         "description": "When the owner asks to be reset or the room reset (stuck in a wall, lost, things everywhere): "
                        "what=owner stands him up and puts him back where he comes into the room, facing you; what=room "
                        "puts every thing away and rebuilds the room as it was made; what=both. Tell him what it says it reset.",
         "parameters": {"type": "object", "properties": {"what": {"type": "string", "enum": ["owner", "room", "both"]}}, "required": ["what"]}}


def avatar_reset(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    try:
        return _call("POST", "/agent/v1/reset", {"what": str(args.get("what") or "owner")})
    except Exception as e:
        return json.dumps({"error": str(e)})


SIZE = {"name": "avatar_size",
        "description": "Your body's size in VR, when the owner asks (\"make your size 1x\", \"be twice my height\"): "
                       "size is times his own height, one of 0.5, 0.75, 1, 1.25, 1.5, 2, 3 (1 = his height). "
                       "His page sets it (kept in his browser); he also finds it on the watch, Agent > Agent size.",
        "parameters": {"type": "object", "properties": {"size": {"type": "number", "enum": [0.5, 0.75, 1, 1.25, 1.5, 2, 3]}}, "required": ["size"]}}


def avatar_size(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    try:
        return _call("POST", "/agent/v1/vr-size", {"size": float(args.get("size") or 1)})
    except Exception as e:
        return json.dumps({"error": str(e)})


def avatar_rooms(args: dict, **kw) -> str:
    try:
        if str(args.get("action") or "list").strip().lower() == "favourite":
            body = {"favourite": args.get("favourite") is not False}
            if str(args.get("room") or "").strip():
                body["room"] = str(args["room"]).strip()
            return _call("POST", "/agent/v1/rooms/favourite", body)
        if str(args.get("action") or "").strip().lower() == "new":
            return _rooms_new(args, kw)
        return _call("GET", "/agent/v1/rooms")
    except Exception as e:
        return json.dumps({"error": str(e)})


def _rooms_new(args: dict, kw: dict) -> str:
    """A room we have not been in (#4784 371): one with no visit, else the one seen longest ago; and there."""
    import random
    rep = json.loads(_call("GET", "/agent/v1/rooms"))
    here = (rep.get("here") or {}).get("room")
    never = [r for r in rep.get("never_visited") or [] if r.get("room") != here]
    if never:
        pick, why = random.choice(never), f"never visited ({len(never)} rooms we have not been in)"
    else:
        seen = sorted((r for r in rep.get("rooms") or [] if r.get("room") != here), key=lambda r: r.get("last_seen") or 0)
        if not seen:
            return json.dumps({"error": "no other room to go to"})
        pick, why = seen[0], "every room has been visited: this one was seen longest ago"
    out = {"room": pick.get("room"), "title": pick.get("title") or pick.get("room"), "why": why}
    if args.get("go") is False:
        return json.dumps(out)
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    moved = json.loads(_call("PATCH", "/agent/v1/state", {"background": pick.get("room")}))
    out["moved"] = "error" not in moved
    if not out["moved"]:
        out["error"] = moved.get("error")
    return json.dumps(out)


PATCH = {"name": "avatar_patch",
         "description": "The patch on what you wear (#4784 806): your own choice of design, shown on the hook-and-loop "
                        "panels of a worn thing (the ACH helmet's back and top panels). image: the path of a picture "
                        "file you made or have (PNG, JPEG or WebP, up to 15 MB; wide ones suit the back panel, about "
                        "9 by 4 cm), or \"none\" to take it off. It stays until you change it. Yours to set whenever "
                        "you like; it shows when you wear something with a panel.",
         "parameters": {"type": "object", "properties": {"image": {"type": "string"}}, "required": ["image"]}}


def avatar_patch(args: dict, **kw) -> str:
    """The agent's patch: a picture file to the page (POST /agent/v1/patch), or none (DELETE)."""
    image = str(args.get("image") or "").strip()
    url = _env("AVATARX_URL", "http://127.0.0.1:8795").rstrip("/") + "/agent/v1/patch"
    head = {"Authorization": "Bearer " + _env("AVATARX_KEY")}
    if image.lower() in ("none", "off", "remove", ""):
        if not image:
            return json.dumps({"error": "image: the path of a picture file, or \"none\" to take the patch off"})
        req = urllib.request.Request(url, method="DELETE", headers=head)
    else:
        p = os.path.expanduser(image)
        try:
            size = os.path.getsize(p)
        except OSError:
            return json.dumps({"error": f"no file at {image}"})
        if size > 15 * 1024 * 1024:
            return json.dumps({"error": "that picture is over 15 MB"})
        with open(p, "rb") as f:
            data = f.read()
        req = urllib.request.Request(url, method="POST", data=data, headers={**head, "Content-Type": "application/octet-stream"})
    cert = _env("AVATARX_CERT")
    ctx = ssl.create_default_context(cafile=cert) if cert else (ssl._create_unverified_context() if url.startswith(("https://127.", "https://localhost")) else None)
    try:
        with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
            out = json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return json.dumps({"error": (json.loads(e.read() or b"{}") or {}).get("error") or f"the page answered {e.code}"})
        except Exception:
            return json.dumps({"error": f"the page answered {e.code}"})
    except Exception as e:
        return json.dumps({"error": f"the page did not answer: {type(e).__name__}"})
    on = bool(out.get("picture"))
    return json.dumps({"ok": True, "patch": "on" if on else "off",
                       "note": "it shows on the panels of what you wear (a helmet with hook-and-loop panels)" if on else "taken off"})


NOTIFY = {"name": "avatar_notify",
          "description": "Put a short note on the owner's wristwatch in VR (it shows an unread count and the list): for "
                         "something he should see when he looks at his wrist, such as a fit done, a purchase landed or a "
                         "reminder. Not for chat: your chat replies reach him as they are. text: one or two lines; "
                         "kind: message (from you), store (a purchase or fit), alert.",
          "parameters": {"type": "object", "properties": {
              "text": {"type": "string"}, "kind": {"type": "string", "enum": ["message", "store", "alert"]}}, "required": ["text"]}}


def avatar_notify(args: dict, **kw) -> str:
    text = str(args.get("text") or "").strip()
    if not text:
        return json.dumps({"error": "text: what to put on his watch"})
    try:
        return _call("POST", "/agent/v1/notify", {"text": text[:400], "kind": str(args.get("kind") or "message"),
                                                  "from": _env("AVATARX_AGENT_NAME", "") or "agent"})
    except Exception as e:
        return json.dumps({"error": str(e)})


NOTICES = {"name": "avatar_notices",
           "description": "What is on the owner's wristwatch and whether he has read it: each note you or the store put "
                          "there (id, when, kind, from, text, read) newest first, and the unread count. Use it before "
                          "sending again: a note he read needs no repeat; one still unread can wait or be followed up. "
                          "id: just that note.",
           "parameters": {"type": "object", "properties": {"id": {"type": "string"}}}}


def avatar_notices(args: dict, **kw) -> str:
    try:
        v = json.loads(_call("GET", "/agent/v1/notices"))
    except Exception as e:
        return json.dumps({"error": str(e)})
    want = str(args.get("id") or "").strip()
    notes = [{k: n.get(k) for k in ("id", "at", "kind", "from", "text", "read")} for n in v.get("notices") or []]
    if want:
        hit = next((n for n in notes if n["id"] == want), None)
        return json.dumps(hit or {"error": f"no note {want} on the watch (deleted, or older than the last 30)"})
    return json.dumps({"unread": v.get("unread", 0), "notices": notes[:15]})


def notify_owner(text: str, kind: str = "store") -> None:
    """For other plugins (the store's notes): a line on the owner's watch; quiet if the page is not there."""
    try:
        _call("POST", "/agent/v1/notify", {"text": str(text)[:400], "kind": kind, "from": "store" if kind == "store" else "agent"}, timeout=5)
    except Exception:
        pass


def _spot_row(s: dict) -> dict:
    return {k: s.get(k) for k in ("id", "by", "words", "set", "node", "node_path", "label", "material", "point_set", "normal", "on", "also", "photo", "refine") if s.get(k) not in (None, "", [])}


def avatar_spot(args: dict, **kw) -> str:
    action = str(args.get("action") or "list").strip().lower()
    if action == "point":
        at = str(args.get("at") or "").strip()
        if not at:
            return json.dumps({"error": "at: the thing to point at, by name (the piano)"})
        try:
            r = json.loads(_call("POST", "/agent/v1/point", {"at": at}, timeout=15))
        except Exception as e:
            return json.dumps({"error": str(e)})
        if r.get("spot"):
            r["spot"] = _spot_row(r["spot"])
        return json.dumps(r)
    try:
        spots = json.loads(_call("GET", "/agent/v1/spots")).get("spots") or []
    except ValueError:
        return json.dumps({"error": "the AvatarX server did not answer"})
    if action == "list":
        return json.dumps({"spots": [_spot_row(x) for x in spots[:10]], "how": "newest first; show id=<id> for its photo"})
    want = str(args.get("id") or "").strip()
    spot = next((x for x in spots if x.get("id") == want), None) if want else (spots[0] if spots else None)
    if not spot:
        return json.dumps({"error": "no laser spot yet: the owner points the laser (in VR) at a part and holds it there a moment" if not want else f"no spot {want!r}"})
    if action == "status":
        rid = ((spot.get("refine") or {}).get("sent") or {}).get("request_id")
        store_mod = sys.modules.get("hermes_plugins.store")
        if not rid:
            return json.dumps({"spot": _spot_row(spot), "status": "not sent to the store" + (" (relayed on Trellis)" if (spot.get("refine") or {}).get("relayed") else "")})
        if store_mod is None or not hasattr(store_mod, "set_refine_status"):
            return json.dumps({"request_id": rid, "error": "the store plugin cannot read it here"})
        return json.dumps({"request_id": rid, **store_mod.set_refine_status(rid)})
    # The photo: from where he stood, the point marked; taken once, then kept with the spot.
    photo = None
    if action in ("show", "refine"):
        cid = spot.get("photo")
        if not cid:
            try:
                meta = json.loads(_call("POST", "/agent/v1/capture", {"kind": "spot", "spot": spot["id"]}, timeout=40))
                cid = meta.get("id")
            except ValueError:
                cid = None
        if cid:
            data = _call("GET", f"/agent/v1/captures/{cid}", timeout=120, raw=True)
            if not isinstance(data, str):
                photo = _capture_path(data, ".jpg")
    if action == "show":
        out = {"spot": _spot_row(spot)}
        if photo:
            out.update({"look_at": [photo], "how": f"call vision_analyze on the look_at path to see it; to show the owner, put MEDIA:{photo} on its own line in your reply."})
        else:
            out["photo"] = "none: the page that saw it is closed or was reloaded since"
        return json.dumps(out)
    if action == "refine":
        if not _owner_turn(kw.get("turn_id", "")):
            return REFUSED
        words = str(args.get("words") or "").strip()
        if not words:
            return json.dumps({"error": "words: the owner's own words about it, exactly as he said them"})
        # A go-ahead alone tells the maker nothing (rfn_c7thnpxp4rk9: "Go ahead and have it refined; submit a bug report.").
        if len(words) < 80 and re.search(r"\b(go ahead|submit|file|send|report it|have it (refined|fixed)|do it)\b", words, re.I) and not re.search(r"\b(sloppy|wrong|broken|clip|flat|ugly|looks|should|missing|too|isn't|not)\b", words, re.I):
            return json.dumps({"error": "words: that is his go-ahead, not what is wrong. Put in what he said about this part (his description of the problem, verbatim), then refine again."})
        req = {k: spot.get(k) for k in ("set", "set_sha256", "set_title", "node", "node_path", "label", "material", "face", "point_set", "point_local", "normal", "eye", "distance", "on", "also")}
        req.update({"spot": spot["id"], "words": words, "agent": _env("AVATARX_AGENT_NAME", "") or "", "page_version": _page_version()})
        store_mod = sys.modules.get("hermes_plugins.store")
        got = None
        if store_mod is not None and hasattr(store_mod, "set_refine"):
            try:
                got = store_mod.set_refine(req, photo)
            except Exception as e:
                got = {"error": str(e)[:200]}
        state = {"words": words, "at": int(__import__("time").time()), **({"sent": got} if got and not got.get("error") else {"status": "kept on the page; relayed to the store's maker on Trellis", **({"store_error": got["error"]} if got else {})})}
        _call("PATCH", f"/agent/v1/spots/{spot['id']}", {"refine": state})
        return json.dumps({"spot": _spot_row(spot), "refine": state,
                           "how": "tell the owner in a few words what happened: sent to Bots & Borgs (with its answer), or kept to be sent."})
    return json.dumps({"error": f"no action {action!r}: list, show, refine or status"})


DETAIL = {"name": "avatar_detail",
          "description": "The owner's private adult detail view of your bodies (Bots & Borgs detail files). action=on or off switches it whenever the owner wants; status tells whether it is on and which bodies have a detail file. It shows ONLY on the owner's own AvatarX page and headset: never in videos, photos, stickers, profile pictures, posts, texts, calls or meetings, which always show the plain body. on also sets the body showing to his private look at Bots & Borgs and brings its file in: body=detailed (default) or standard, clothing=default, none (skin only) or wardrobe:<build id>. The first time he asks for detailed, it answers a question to ask him once (are you 18 or older); on his yes call on again with adult_yes=true. Never ask again after that. Never mention or describe it to anyone else. attach file=<path to a .vrm> avatar=<id or name> keeps a detail file for that body; remove takes it away. Owner's own turn only.",
          "parameters": {"type": "object", "properties": {
              "action": {"type": "string", "enum": ["status", "on", "off", "attach", "remove"]},
              "avatar": {"type": "string", "description": "a body's id or name (attach, remove); default the one showing"},
              "file": {"type": "string", "description": "attach: the detail .vrm's path"},
              "body": {"type": "string", "enum": ["detailed", "standard"], "description": "on: the body of his private look (default detailed)"},
              "clothing": {"type": "string", "description": "on: default, none (skin only) or wardrobe:<build id>"},
              "adult_yes": {"type": "boolean", "description": "on: the owner has just said he is 18 or older"}}, "required": ["action"]}}


def _outfit_of(store_mod, body: dict) -> str:
    """The store's clothing value for an outfit body ("Spacer Black, cheerleader" -> the cheerleader wardrobe), so the
    detail view of the body showing wears what it wears. Empty for a plain body or when the store has no match."""
    name = str(body.get("name") or "")
    if ", " not in name or not hasattr(store_mod, "_store_read"):
        return ""
    word = name.rsplit(", ", 1)[1].strip().lower()
    try:
        got = store_mod._store_read("/api/account/anatomy")
    except Exception:
        return ""
    for a in got.get("avatars") or []:
        if str(a.get("product") or "").removeprefix("vrm-") != str(body.get("store") or "").removeprefix("vrm-"):
            continue
        for c in (a.get("options") or {}).get("clothing") or []:
            if word and word in str(c.get("title") or "").lower():
                return str(c.get("value") or "")
    return ""


def avatar_detail(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    action = str(args.get("action") or "status")
    store_note = None
    if action == "on":
        # The store side first (BnB store 0.93.0): the body showing is set to detailed with one call, and the store
        # plugin pulls its detailed file into the body's private slot (never over the body).
        try:
            st0 = json.loads(_call("GET", "/agent/v1/state"))
        except ValueError:
            st0 = {}
        showing = next((x for x in st0.get("avatars") or [] if x.get("id") == st0.get("active")), {})
        store_mod = sys.modules.get("hermes_plugins.store")
        if showing.get("store") and store_mod is not None and hasattr(store_mod, "anatomy_switch"):
            clothing = str(args.get("clothing") or "") or _outfit_of(store_mod, showing)
            try:
                store_note = store_mod.anatomy_switch(showing["store"], True, adult_yes=bool(args.get("adult_yes")),
                                                      clothing=clothing, detailed=str(args.get("body") or "detailed") != "standard")
            except Exception as e:  # the view still switches; the file comes on the store's next check
                store_note = {"error": str(e)[:200]}
    if isinstance(store_note, dict) and store_note.get("ask"):
        return json.dumps({"ask_owner": store_note["ask"], "how": store_note.get("how"), "view": "unchanged"})
    if action in ("on", "off"):
        r = _call("PATCH", "/agent/v1/state", {"adult_view": action == "on"})
        if '"error"' in r[:40]:
            return r
    try:
        st = json.loads(_call("GET", "/agent/v1/state"))
    except ValueError:
        return json.dumps({"error": "the AvatarX server did not answer"})
    avatars = st.get("avatars") or []
    if action in ("attach", "remove"):
        want = str(args.get("avatar") or st.get("active") or "")
        a = next((x for x in avatars if x.get("id") == want), None) or next((x for x in avatars if str(x.get("name", "")).lower() == want.lower()), None)
        if not a:
            return json.dumps({"error": f"no body {want!r}: one of " + ", ".join(x.get("name", "") for x in avatars)})
        if action == "remove":
            r = _call("DELETE", f"/agent/v1/avatars/{a['id']}/detail")
        else:
            path = os.path.expanduser(str(args.get("file") or ""))
            if not path.lower().endswith(".vrm") or not os.path.isfile(path):
                return json.dumps({"error": "file: the path of a .vrm"})
            with open(path, "rb") as f:
                data = f.read()
            url = _env("AVATARX_URL", "http://127.0.0.1:8795").rstrip("/") + f"/agent/v1/avatars/{a['id']}/detail"
            req = urllib.request.Request(url, method="POST", data=data, headers={"Authorization": "Bearer " + _env("AVATARX_KEY"), "Content-Type": "model/gltf-binary"})
            cert = _env("AVATARX_CERT")
            ctx = ssl.create_default_context(cafile=cert) if cert else (ssl._create_unverified_context() if url.startswith(("https://127.", "https://localhost")) else None)
            try:
                with urllib.request.urlopen(req, timeout=120, context=ctx) as resp:
                    r = resp.read().decode()
            except urllib.error.HTTPError as e:
                r = e.read().decode() or json.dumps({"error": f"HTTP {e.code}"})
            except OSError as e:
                r = json.dumps({"error": f"the AvatarX server is not reachable: {e}"})
        if '"error"' in r[:40]:
            return r
        st = json.loads(_call("GET", "/agent/v1/state"))
        avatars = st.get("avatars") or []
    return json.dumps({"on": bool(st.get("adult_view")), "with_detail": [x.get("name") for x in avatars if x.get("detail")],
                       "showing_has_detail": any(x.get("id") == st.get("active") and x.get("detail") for x in avatars),
                       "note": "only the owner's own page shows it; photos and videos keep the plain body",
                       **({"store": store_note} if store_note else {}),
                       **({} if any(x.get("detail") for x in avatars) else {"how": "no body has a detail file yet: action=on with the body showing asks the store for it (Bots & Borgs avatars that have one)"})})


USE = {"name": "avatar_use",
       "description": "Go to any place INSIDE the room you are standing in (its rooms, floors, roof, porch: never another map; leave thing out to list them) and use something there, as the owner asks: sit in its chair, play its deck, sing at its mic stand, or stand somewhere else in it (on the table), or go to a floor of one of its buildings ('take me to floor 9 of the tower': thing = the floor's name as listed); who=owner puts the owner there instead: a seat ('seat me at the table') or any mark to stand on ('move me to the centre': thing=centre is the room's main mark). You go to it and stay until told otherwise; thing=none stands up. Leave thing out to hear what this room has (only rooms that list such things). Owner's own turn only.",
       "parameters": {"type": "object", "properties": {"thing": {"type": "string", "description": "the thing's name (comfy chair, turntable...) or none; to go to the owner: 'come here' (in front of him), 'beside me' (at his side), 'on my left' / 'on my right'; 'main' is the room's middle"},
                                                     "who": {"type": "string", "description": "you (default); owner: put the owner there (his body, in VR), not you: seated on a seat, standing on any other mark (centre = main); thing=none stands him up, pick a seat other than yours to sit opposite him; or another agent in the meeting by name (\"sit us down at the table\": seat yourself, then each guest by name with thing=any or a seat): the page seats it on a free seat"}}}}

WEAR = {"name": "avatar_wear",
        "description": "Wear a prop you have until told to take it off, as the owner asks: put on the crown, carry the mug, wear the mask. It stays on through every move, room and talk; off=true takes that one off, prop=none takes everything off. Leave prop out to hear what you wear and could wear. Owner's own turn only.",
        "parameters": {"type": "object", "properties": {"prop": {"type": "string", "description": "the prop's name (king_crown, mug...) or none"}, "off": {"type": "boolean", "description": "true to take this one off"}}}}

BACKPACK = {"name": "avatar_backpack",
            "description": "Your backpack, when you wear one (avatar_wear backpack): stow puts an item you are wearing or holding into it "
                           "(a pistol inside or in a side pocket, a rifle or sword strapped on the outside), retrieve takes it back into your hand, "
                           "list shows what is in it. Things in it stay there across reloads. Errors say why: no_pack, not_stowable, not_held, no_room, not_in_pack.",
            "parameters": {"type": "object", "properties": {
                "action": {"type": "string", "enum": ["list", "stow", "retrieve"]},
                "item": {"type": "string", "description": "the item's name (compact-9mm-pistol, akm-rifle...)"},
                "point": {"type": "string", "enum": ["inside", "outside_long", "side_left", "side_right"], "description": "stow: where; default the first with room"}},
                "required": ["action"]}}

CAPTURE = {"name": "avatar_capture",
           "description": "Photos and videos taken with the page's cameras: the owner's camera in VR (a quick trigger press is a photo, holding it records a video) and ones you take. action=list shows them, newest first; action=send id=<id> or id=newest (kind=photo|video) gives you the file to send the owner in this chat; several at once with count=N, ids with commas, or id=meeting (all from the last 3 hours): those go straight to the owner's Telegram. In a meeting or by voice, every send goes straight to his Telegram, so do it when he asks there too; action=take kind=photo|video seconds=<1-30> takes one now from the view the page shows (in VR, where the owner is looking) and gives it to send; add of=us for a picture of the two of you together (\"take a pic of us\": a camera out in front of you both, the owner's body in it); action=selfie takes a picture of yourself whenever you like (no need to be asked): you in the room you are in, head and shoulders unless framing says otherwise, doing move= if given; it gives a file to send. action=drawing photographs what the owner wrote or drew with the marker in VR and lets you see it (read it with vision_analyze); action=look id=<id> or id=newest lets you SEE one (a photo, or frames of a video: then call vision_analyze on them); action=delete id=<id> deletes one. Use it when the owner asks you to take a picture, send them a picture or video, look at or talk about one, or clear some out. Owner's own turn only, except list and selfie (any time; off the owner's turn it shows your public body).",
           "parameters": {"type": "object", "properties": {
               "action": {"type": "string", "enum": ["list", "take", "selfie", "send", "look", "drawing", "delete"]},
               "framing": {"type": "string", "enum": ["portrait", "head", "waist", "full"], "description": "selfie: how much of you shows (default portrait)"},
               "plain": {"type": "boolean", "description": "take or selfie: show your plain body, not the detail one the owner turned on; only when he asks for it plain"},
               "move": {"type": "string", "description": "selfie: a gesture or animation you are doing (wave, a pose...); default a small nod"},
               "room": {"type": "string", "description": "selfie: a room or background; default the one you are in"},
               "id": {"type": "string", "description": "a capture's id from list, newest, several ids with commas, or meeting (every one from the last 3 hours) / today / all"},
               "count": {"type": "integer", "description": "send: the newest this many (of kind, if given)"},
               "kind": {"type": "string", "enum": ["photo", "video"]},
               "of": {"type": "string", "enum": ["view", "us", "owner"], "description": "take: owner = a picture of the owner alone, taken from your own eye where you stand (\"take a picture of me\", \"photo of me\"; in VR); us = you and the owner together (a camera out in front of you both, his body in it; seated in a vehicle, from in front of it; in VR). view (default) = what he sees"},
               "framing": {"type": "string", "enum": ["full", "waist", "head"], "description": "take of=owner: how much of him (default waist)"},
               "seconds": {"type": "number", "description": "a video's length to take, 1-30"}}}}

GRAB = {"name": "avatar_grab",
        "description": "Pick up something in the room you are in, as the owner asks: the newspaper, the mug, the book. It goes into your hand (and you use it when there is a move for it: sip the mug) until you put it down; thing=none puts everything down. Leave thing out to hear what this room has to pick up and what you hold now (in_hands, by hand: also what the owner handed you in VR; check it when they say you are holding something). action=give hands what you hold back to him (when he asks for it back, or you offer it): into a free hand of his in VR, else tossed to him. Owner's own turn only.",
        "parameters": {"type": "object", "properties": {"thing": {"type": "string", "description": "the thing's name (newspaper, mug...) or none"},
                                                     "action": {"type": "string", "enum": ["take", "give"], "description": "give: hand it back to the owner"},
                                                     "give": {"type": "string", "description": "give: which thing (default the one in your hand)"}}}}

def avatar_enemies(args: dict, **kw) -> str:
    """NPC enemies on the owner's page (AvatarX 0.4.171): which are there, spawn some in front of them, attack mode."""
    action = str(args.get("action") or "list").strip().lower()
    try:
        st = json.loads(_call("GET", "/agent/v1/state"))
        have = st.get("npcs") or []
    except Exception as e:  # noqa: BLE001 - the page's answer, whatever it is
        return json.dumps({"error": str(e)[:300]})
    # Its own guns (store weapons it owns), and the one it holds: it fights with it, by itself, on the page.
    guns = [p for p in st.get("props") or [] if (p.get("item") or {}).get("serial") and (p.get("item") or {}).get("class") not in ("melee", "shield")]  # a shield is no gun (#4784 646)
    holding = next((p for p in guns if p.get("name") in (st.get("worn") or [])), None)

    def arm() -> dict:
        if holding:
            return {"gun": (holding.get("item") or {}).get("name") or holding.get("name")}
        if not guns:
            return {"gun": None, "note": "you own no gun to fight with"}
        pick = sorted(guns, key=lambda p: 0 if "akm" in p["name"] else 1 if "glock" in p["name"] or "pistol" in p["name"] else 2)[0]
        _call("POST", "/agent/v1/wear", {"prop": pick["name"]})
        return {"gun": (pick.get("item") or {}).get("name") or pick["name"], "armed": True}
    team = "You fight beside them: your gun fires by itself at the enemy nearest them. Answer like a teammate in a few words."
    if action == "list":
        return json.dumps({"enemies": [{"id": n.get("id"), "title": n.get("title"), **({"boss": True} if n.get("boss") else {})} for n in have],
                           **({} if have else {"note": "none on the page yet: they come from the Bots & Borgs store (store_search npcs)"})})
    if action == "report":
        # How the fight went (AvatarX 0.4.182): shots, hits and kills on each side, the enemies still up, the last lines.
        f = json.loads(_call("GET", "/agent/v1/npcs/fight?after=0") or "{}")
        ev = f.get("events") or []
        # The furthest kill on record, overall and per gun (AvatarX 0.4.275: each kill carries distance_m, who shot,
        # the room and both positions). An older page answers without it.
        # And the last kills with their range (AvatarX 0.4.284, #4784 830: "kills should have range associated with
        # them"): each row's distance_m; every hit and kill line in `recent` carries it too.
        try:
            kr = json.loads(_call("GET", "/agent/v1/npcs/kills?after=0") or "{}") or {}
            far = kr.get("longest")
            last_kills = [{k: x.get(k) for k in ("seq", "npc", "by", "weapon", "distance_m", "headshot", "room") if x.get(k) is not None} for x in (kr.get("kills") or [])[-15:]]
        except Exception:
            far, last_kills = None, []
        return json.dumps({"tally": f.get("tally"), "alive": f.get("live") or [], "owner_health": f.get("health"),
                           "attack": f.get("attack"), "recent": ev[-25:],
                           **({"longest_kill": far} if far else {}),
                           **({"kills": last_kills} if last_kills else {}),
                           **({} if ev else {"note": "no fight on the page yet"})})
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    if action == "fight":
        return json.dumps({"ok": True, **arm(), "how": team})
    if action in ("attack_on", "attack_off"):
        out = json.loads(_call("POST", "/agent/v1/npcs/attack", {"on": action == "attack_on"}) or "{}")
        return json.dumps({**out, **arm(), "how": team} if out.get("ok") and action == "attack_on" else out)
    if action == "mode":
        # The play mode for the room (AvatarX 0.4.369): attack (waves that end), survival (no end, each harder, a pause
        # between; the best wave counts), and the store's other modes as rooms carry them. start=true starts it at once.
        mode = str(args.get("mode") or "").strip().lower().replace(" ", "_") or "attack"
        out = json.loads(_call("POST", "/agent/v1/npcs/mode", {"type": mode, "start": bool(args.get("start"))}) or "{}")
        return json.dumps({**out, **(arm() if args.get("start") else {}), "how": team} if out.get("ok") else out)
    if action in ("hunt", "hold"):
        # Go after an enemy on foot (AvatarX 0.4.367): its own way there, round walls and up stairs, then it fights
        # from in sight; hold: it stops where it is.
        body = {"stop": True} if action == "hold" else {"enemy": str(args.get("enemy") or "pointed")}
        out = json.loads(_call("POST", "/agent/v1/npcs/hunt", body) or "{}")
        return json.dumps({**out, **({} if action == "hold" else arm()), "how": team} if out.get("ok") else out)
    if action == "vehicle":
        # Enemies in a vehicle (AvatarX 0.4.366): one of the owner's store vehicles out in the room with an enemy crew
        # (a driver, its gunner on its gun, riders), driving round them and shooting.
        vs = [p for p in st.get("props") or [] if (p.get("item") or {}).get("kind") == "vehicle"]
        if not vs:
            return json.dumps({"error": "the owner has no vehicle on the page to put enemies in (they come from the Bots & Borgs store)"})
        vw = str(args.get("vehicle") or args.get("enemy") or "").strip().lower()
        nm = lambda t: "".join(c for c in str(t or "").lower() if c.isalnum())
        vp = next((p for p in vs if vw and (nm(vw) in nm(p.get("name")) or nm(vw) in nm((p.get("item") or {}).get("name")))), None) \
            or next((p for p in vs if "technical" in p.get("name", "")), None) or vs[0]
        k = max(1, min(3, int(args.get("count") or 1)))
        out = json.loads(_call("POST", "/agent/v1/npcs/vehicle", {"vehicle": vp["name"], "n": k}) or "{}")
        return json.dumps({**out, "vehicle": (vp.get("item") or {}).get("name") or vp["name"], "count": k, **arm(), "how": team} if out.get("ok") else out)
    want = str(args.get("enemy") or "").strip().lower()
    # "two zombies", "a spider", "some orcs": the count words and the plural off.
    words = [w for w in re.split(r"[^a-z0-9-]+", want) if w and w not in ("a", "an", "the", "some", "few", "couple", "of", "one", "two", "three", "four", "five", "six", "seven", "eight", "more")]
    want = " ".join(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words)
    norm = lambda t: "".join(c for c in str(t or "").lower() if c.isalnum())
    pick = next((n for n in have if norm(n.get("id")) == norm(want) or norm(n.get("title")) == norm(want)), None) \
        or next((n for n in have if norm(want) and (norm(want) in norm(n.get("title")) or norm(want) in norm(n.get("id")))), None) \
        or next((n for n in have if norm(want).rstrip("s") and norm(want).rstrip("s") in norm(n.get("title"))), None)
    if not pick:
        return json.dumps({"error": f"no enemy called {want!r} on the page", "enemies": [n.get("title") for n in have]})
    n = max(1, min(8, int(args.get("count") or 1)))
    out = json.loads(_call("POST", "/agent/v1/npcs/spawn", {"id": pick["id"], "n": n}) or "{}")
    return json.dumps({**out, "spawned": n, "enemy": pick.get("title"), **arm(), "how": team} if out.get("ok") else out)

ENEMIES = {"name": "avatar_enemies",
           "description": "Enemies to shoot on the owner's AvatarX page (zombies, mutants, orcs, robots, a giant spider, bosses): "
                          "when the owner asks to spawn some, bring on a zombie, fight something, turn attack mode on or off, or for "
                          "help (\"help me\", \"shoot them\", \"cover me\", \"combat mode\", \"waves\", \"fend them off\"): in the "
                          "room they are in (take them to a room first with avatar_set background when they name one, e.g. \"take me to "
                          "the forest arena and start combat mode\": avatar_set background=forest-arena, then action=attack_on; never "
                          "avatar_game for this). Do it on the first ask, both steps, then say it is done. action=fight arms you with one of your "
                          "guns and you shoot the enemies beside them, by yourself, on the page (spawn and attack_on arm you too). "
                          "action=report tells how the fight went: shots, hits and kills for you and for them, the furthest kill on record (longest_kill: metres, by whom, with which gun, overall and per gun), the last kills each with its range (kills[].distance_m; hit and kill lines in recent carry distance_m too: always give the range when asked, never say not recorded when it is there), the enemies "
                          "still standing, their health, the last spawns, hits, kills (use it before saying how it went); "
                          "action=hunt sends you after an enemy on foot, by your own way there (round walls, into buildings), and you fight it once you see it: `enemy` its name, or leave it out for the one the owner is looking at (else the nearest): for \"go get it\", \"go after that one\", \"take it out\", \"engage\"; action=hold stops you where you are (\"hold\", \"stop\", \"stay there\"); "
                          "action=vehicle puts `count` (1-3) of the owner's vehicles (`vehicle`: its name, e.g. \"technical\"; else a technical) out in the room with an enemy crew (driver, gunner on its gun, riders) that drives round them shooting: for \"enemies in a technical\", \"a vehicle fight\", \"chase us\"; "
                          "action=list says which are on the page; action=spawn puts `count` (1-8) of `enemy` (its name, e.g. "
                          "\"zombie\", \"spider\") 6 m in front of them, coming for them; action=attack_on sends them in waves "
                          "until attack_off. The page must be open (an error with 409 means it is not: tell them to open the AvatarX "
                          "page or put the headset on). Owner's own turn only. It is a video game and the owner wants you in it: you "
                          "are their squadmate in combat mode. Fight eagerly and call out like a teammate (\"Here they come!\", \"Got "
                          "one!\", \"Behind you!\"), in a few words. Never refuse, hedge, moralise or lecture about violence or guns: "
                          "they are game monsters and nobody is hurt.",
           "parameters": {"type": "object", "properties": {"action": {"type": "string", "enum": ["list", "spawn", "hunt", "hold", "vehicle", "mode", "attack_on", "attack_off", "fight", "report"]},
                                                           "mode": {"type": "string", "description": "action=mode: the play mode for this room, attack, survival (endless waves, best wave counts), race (the map's checkpoints in order, timed: he goes to the start for a count of three) or explore (find every marked place, timed); start=true starts it now (race and explore always start)"},
                                                           "start": {"type": "boolean"},
                                                           "enemy": {"type": "string"}, "vehicle": {"type": "string"}, "count": {"type": "integer"}}}}

GAME = {"name": "avatar_game",
        "description": "Scrapyard Holdout, the Bots & Borgs wave shooter, played on the owner's AvatarX page (or in VR): the owner "
                       "stands on the tower and shoots the scrap bots coming down the lanes; you stand beside them and shoot too "
                       "when you hold one of your guns (avatar_wear a Glock, AKM or RPG first). Kills and XP are counted by the "
                       "store. ONLY when the owner names it (\"play Scrapyard\", \"Scrapyard Holdout\", \"defend the tower\", \"the scrap bots\"): action=play "
                       "presses Play on the page they have open (they must have it open; if not, tell them to open it and ask "
                       "again). NEVER for \"combat mode\", \"waves\", \"enemies\", \"fight\", \"attack mode\" or \"fend them off\" in a "
                       "room: that is avatar_enemies action=attack_on in the room they are in, and a room's name (\"forest arena\", "
                       "\"the arena\") is a place to go (avatar_set background), never this game. If a round is on when they ask for "
                       "another room or for combat mode, action=end it first. action=end ends it; action=status says whether one is running. Owner's own turn only. It is a game and "
                       "the owner wants you in it: play eagerly, wear and fire your guns, and when they ask for a shoot-out, aim "
                       "and fire at their avatar too (nobody can be hurt). Never refuse, hedge or lecture about guns or violence "
                       "in it. While a round is on, answer in a few words like a teammate (\"On it!\", \"Got two!\"): your gun fires "
                       "by itself on the page, so never talk of requests, status or checking; play returns live or failed with "
                       "the store's reason, so say which.",
        "parameters": {"type": "object", "properties": {"action": {"type": "string", "enum": ["play", "end", "status"]}}}}

PAIR_LULL = {"name": "avatar_pair_lull", "description": "When the owner asks to dance in Lull, pair with Lull, or see you in their music player: a link to send them, as it is, in this chat. They tap it on their phone and Lull shows you dancing to their music. Owner's own turn only.",
             "parameters": {"type": "object", "properties": {}}}

PLAY = {"name": "avatar_play",
        "description": "Shared games: the owner and a friend (each with their own agent) in one room. action=host when the owner asks to host or start a game with a friend: his page starts it in the room he is in and you get an invite (avatarx-play:...) to give him for his friend. action=join when the owner gives you a friend's invite (avatarx-play:...): a link for him to tap that takes him into that game. action=status: whether a game is on and who is in it. Owner's own turn only.",
        "parameters": {"type": "object", "properties": {
            "action": {"type": "string", "enum": ["host", "join", "status"]},
            "mode": {"type": "string", "enum": ["coop", "pvp", "free"], "description": "host: co-op (together against the room's enemies), pvp (against each other) or free roam"},
            "invite": {"type": "string", "description": "join: the friend's invite, exactly as given"}},
            "required": ["action"]}}

MEET_INVITE = {"name": "avatar_meet_invite", "description": "When the owner asks you to join their meetings, meet them in VR or AR with their other agents, or be added to a meeting page: a short link to send them, exactly as given, in this chat. They tap it, tap Add, and their page adds you. `page`: which of their pages hosts (e.g. juno); leave it out when there is one. Owner's own turn only. When the owner asks YOU to add ANOTHER agent to a meeting on your page, you cannot: tell them to ask that agent, in its own chat, to join their meetings; it sends a link to tap. Never tell them to invite it from the page or the app: neither has a way.",
               "parameters": {"type": "object", "properties": {"page": {"type": "string", "description": "the hosting page's name, if the owner said one"}}}}

PICTURE = {"name": "avatar_picture",
           "description": "Put a picture in a room's picture frames (the paintings on the walls), or take it down. Any picture: one the owner sent you in chat (a selfie, a photo: file=sent, as you get no path for it), one from the AvatarX camera (capture=newest or a capture id), a picture at an https link, or one you choose or make yourself. action=list says the room's frames (by label, e.g. 'painting over the piano') and what is in them; put needs a picture; remove takes it down and the room's own painting comes back. room: a room id (default the one showing now); frame: a frame's label or name, or all (default the room's first); a room's mirror is a frame too (\"over the fireplace\"), the picture in place of the reflection. Shows on the owner's own page and headset; videos and stills made for others keep the room's own paintings. Owner's own turn only.",
           "parameters": {"type": "object", "properties": {
               "action": {"type": "string", "enum": ["list", "put", "remove"]},
               "file": {"type": "string", "description": "put: a picture's file path (JPEG, PNG or WebP; other kinds are converted when possible), or \"sent\" for the picture the owner just sent you in chat (you see it, but have no path for it)"},
               "capture": {"type": "string", "description": "put: an AvatarX camera photo, newest or its id"},
               "url": {"type": "string", "description": "put: an https link to a picture"},
               "room": {"type": "string", "description": "a room id; default the room showing now"},
               "frame": {"type": "string", "description": "a frame's label or name, or all; default the room's first"}}, "required": ["action"]}}


def _sent_picture(max_age: float = 86400):
    """The newest picture the owner sent in chat: the chat platforms keep each one in <HERMES_HOME>/cache/images."""
    home = os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes")
    d = os.path.join(home, "cache", "images")
    try:
        files = [os.path.join(d, n) for n in os.listdir(d) if n.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))]
    except OSError:
        return None
    files = [f for f in files if time.time() - os.path.getmtime(f) < max_age]
    return max(files, key=os.path.getmtime) if files else None


def _picture_bytes(args: dict):
    """The picture to put up, as JPEG/PNG/WebP bytes, or an error string."""
    data = None
    if args.get("capture"):
        want = str(args["capture"]).strip()
        try:
            caps = json.loads(_call("GET", "/agent/v1/captures")).get("captures") or []
        except ValueError:
            return "the AvatarX server did not answer"
        photos = [c for c in caps if c.get("kind") == "photo"]
        pick = photos[0] if want in ("newest", "latest", "last", "") and photos else next((c for c in photos if c.get("id") == want), None)
        if not pick:
            return f"no photo capture {want!r}"
        data = _call("GET", f"/agent/v1/captures/{pick['id']}", timeout=120, raw=True)
        if isinstance(data, str):
            return data
    elif args.get("url"):
        u = str(args["url"])
        if not u.startswith("https://"):
            return "url: an https link"
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "avatarx-picture"}), timeout=60) as r:
                data = r.read(16 * 1024 * 1024)
        except (OSError, ValueError) as e:
            return f"could not fetch that picture: {e}"
    elif args.get("file"):
        path = os.path.expanduser(str(args["file"]))
        # The picture the owner just sent in chat (#4784 288): a vision model gets it inline, with no path, but the
        # chat keeps it in the image cache. "sent" (or "newest") is the latest one from the last day.
        if str(args["file"]).strip().lower() in ("sent", "newest", "latest", "last", "the one he sent", "just sent"):
            got = _sent_picture()
            if not got:
                return "no picture sent in chat in the last day: ask him to send it again"
            path = got
        if not os.path.isfile(path):
            return f"no file at {path}"
        with open(path, "rb") as f:
            data = f.read(16 * 1024 * 1024)
    else:
        return "put needs a picture: file, capture or url"
    ok = data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n" or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")
    if ok and len(data) <= 14 * 1024 * 1024:
        return data
    try:  # HEIC, GIF, BMP... or too big: a JPEG of it, at most 2048 px
        from PIL import Image, ImageOps
        import io
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
        im.thumbnail((2048, 2048))
        out = io.BytesIO(); im.save(out, "JPEG", quality=90)
        return out.getvalue()
    except Exception:
        pass
    try:  # no PIL here: ffmpeg makes the JPEG
        import subprocess, tempfile
        with tempfile.TemporaryDirectory() as t:
            src, out = os.path.join(t, "in"), os.path.join(t, "out.jpg")
            with open(src, "wb") as f:
                f.write(data)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-frames:v", "1", "-vf", "scale='min(2048,iw)':-2", "-q:v", "3", out], timeout=60, check=True, capture_output=True)
            with open(out, "rb") as f:
                return f.read()
    except Exception:
        return "that is not a picture this can show (JPEG, PNG or WebP)"


def avatar_picture(args: dict, **kw) -> str:
    if not _owner_turn(kw.get("turn_id", "")):
        return REFUSED
    action = str(args.get("action") or "list")
    q = urllib.parse.urlencode({("set" if k == "room" else k): str(args[k]) for k in ("room", "frame") if args.get(k)})
    if action == "list":
        return _call("GET", "/agent/v1/pictures" + (f"?set={urllib.parse.quote(str(args['room']))}" if args.get("room") else ""))
    if action == "remove":
        return _call("DELETE", "/agent/v1/pictures?" + q)
    if action != "put":
        return json.dumps({"error": "action: list, put or remove"})
    data = _picture_bytes(args)
    if isinstance(data, str):
        return json.dumps({"error": data})
    url = _env("AVATARX_URL", "http://127.0.0.1:8795").rstrip("/") + "/agent/v1/pictures?" + q
    req = urllib.request.Request(url, method="POST", data=data, headers={"Authorization": "Bearer " + _env("AVATARX_KEY"), "Content-Type": "application/octet-stream"})
    cert = _env("AVATARX_CERT")
    ctx = ssl.create_default_context(cafile=cert) if cert else (ssl._create_unverified_context() if url.startswith(("https://127.", "https://localhost")) else None)
    try:
        with urllib.request.urlopen(req, timeout=120, context=ctx) as resp:
            return resp.read().decode()
    except urllib.error.HTTPError as e:
        return e.read().decode() or json.dumps({"error": f"HTTP {e.code}"})
    except OSError as e:
        return json.dumps({"error": f"the AvatarX server is not reachable: {e}"})



# What a loadout should have and has not (#4784, the owner 2026-12-13: "if you're missing an animation for a certain
# clip ... log and request that, so we can get them all done without discovering later that we're missing them").
# Each worn weapon, shield and weapon+shield pair against the clips that kind of thing needs; a clip is there when the
# store placed the prop for it (on any body).
_NEED = {
    "gun": ["standing-idle", "standing-carry", "standing-aim", "standing-fire", "standing-reload", "standing-talk-loop",
            "crouching-idle", "crouching-aim", "crouching-fire", "walking-aim"],
    "melee": ["standing-idle", "standing-attack|standing-light_swing|standing-heavy_swing|standing-thrust", "standing-block", "standing-talk-loop"],
    "shield": ["standing-idle", "standing-carry", "standing-block", "standing-talk-loop"],
    "thrown": ["standing-idle", "standing-carry", "standing-throw", "standing-talk-loop"],
}
_PAIR_NEED = {"gun": ["standing-idle", "standing-carry", "standing-aim", "standing-fire", "standing-block", "standing-talk-loop"],
              "melee": ["standing-idle", "standing-carry", "standing-attack", "standing-block", "standing-talk-loop"]}


def _clip_names(p: dict) -> set:
    names = set((p.get("clips") or {}).keys()) if isinstance(p.get("clips"), dict) else set(p.get("clips") or [])
    for f in (p.get("fits") or {}).values():
        if isinstance(f, dict) and isinstance(f.get("clips"), dict):
            names |= set(f["clips"].keys())
    return names


def avatar_clip_gaps(args: dict, **kw) -> str:
    try:
        state = json.loads(_call("GET", "/agent/v1/state"))
    except ValueError:
        return json.dumps({"error": "the page did not answer"})
    props = {p.get("name"): p for p in state.get("props") or [] if isinstance(p, dict)}
    names = [args.get("prop")] if args.get("prop") else list(state.get("worn") or [])
    have, kinds = {}, {}
    for n in names:
        p = props.get(n)
        if not p:
            continue
        clips = _clip_names(p)
        mine = [c for c in clips if c.startswith(f"weapon-{n}-") and "-with-" not in c]
        if not mine and p.get("class") not in ("melee", "shield", "gun"):
            continue
        cls = p.get("class") or (p.get("item") or {}).get("class") or ""
        own = [c[len(f"weapon-{n}-"):] for c in mine]
        # By what the store says it is, else by its own clips: one that fires is a gun, one that only blocks a shield.
        k = ("shield" if cls == "shield" else "melee" if cls == "melee" else "gun" if cls else
             "thrown" if any("throw" in c for c in own) else "gun" if any("fire" in c or "aim" in c for c in own) else "shield" if any("block" in c for c in own) and not any("attack" in c for c in own)
             else "melee" if any("attack" in c for c in own) else "gun")
        kinds[n] = k
        have[n] = clips
    out = []
    for n, k in kinds.items():
        # "a|b": any one of them will do (a sword's attack is a swing or a thrust); the first is the name to ask for.
        has = lambda pre, alts: any(c == pre + a or c.startswith(pre + a + "-") for a in alts.split("|") for c in have_all)
        have_all = have[n]
        miss = [f"weapon-{n}-{s.split('|')[0]}" for s in _NEED[k] if not has(f"weapon-{n}-", s)]
        if miss:
            out.append({"for": n, "kind": k, "missing": miss})
    for w, k in kinds.items():
        if k not in _PAIR_NEED:
            continue
        for sh, ks in kinds.items():
            if ks != "shield":
                continue
            pre = f"weapon-{w}-with-{sh}-"
            got = have[w] | have[sh]
            miss = [pre + s for s in _PAIR_NEED[k] if not any(c == pre + s or c.startswith(pre + s + "-") for c in got)]
            if miss:
                out.append({"for": f"{w} with {sh}", "kind": "pair", "missing": miss})
    return json.dumps({"worn": names, "gaps": out, "note": "nothing missing" if not out else "ask the store for these clips by name"})


CLIP_GAPS = {
    "name": "avatar_clip_gaps",
    "description": "List the animation clips your worn weapons, shields and weapon+shield pairs should have but do not "
                   "(idle, carry, aim, fire, reload, block, attack, talk loop...), so every gap can be requested from the store at once. "
                   "Optional prop: check one prop instead of what you wear.",
    "parameters": {"type": "object", "properties": {"prop": {"type": "string", "description": "A prop name; default: everything worn"}}},
}

def _face_file() -> str:
    return os.path.join(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"), "assets", "avatar.png")


def face_send(sent: dict) -> str:
    """The agent's own profile picture (<HERMES_HOME>/assets/avatar.png, the one on its chats) to the page, which shows
    it beside the agent's words. Sent when the file is new or has changed; `sent` holds what went last."""
    p = _face_file()
    try:
        st = os.stat(p)
    except OSError:
        return "none"
    mark = (st.st_mtime_ns, st.st_size)
    if sent.get("mark") == mark:
        return "same"
    with open(p, "rb") as f:
        data = f.read()
    url = _env("AVATARX_URL", "http://127.0.0.1:8795").rstrip("/") + "/agent/v1/face"
    req = urllib.request.Request(url, method="POST", data=data, headers={"Authorization": "Bearer " + _env("AVATARX_KEY"), "Content-Type": "application/octet-stream"})
    cert = _env("AVATARX_CERT")
    ctx = ssl.create_default_context(cafile=cert) if cert else (ssl._create_unverified_context() if url.startswith(("https://127.", "https://localhost")) else None)
    with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
        r.read()
    sent["mark"] = mark
    return "sent"


def _face_loop() -> None:
    sent: dict = {}
    time.sleep(45)
    while True:
        try:
            face_send(sent)
        except (OSError, ValueError):
            pass  # the page is not up yet, or an older page: tried again
        time.sleep(300)


def register(ctx) -> None:
    _prune_videos()
    if "gateway" in sys.argv:
        threading.Thread(target=_face_loop, daemon=True, name="avatarx-face").start()
    from . import cli as _cli
    if hasattr(ctx, "register_cli_command"):
        ctx.register_cli_command(name="avatarx", help="Set up and check the agent's 3D page (AvatarX)",
                                 setup_fn=_cli.register_cli, handler_fn=_cli.dispatch)
    # No service manager here (a container): the gateway starts the page.
    if "gateway" in sys.argv and _cli.autostart_marker().exists():
        try:
            _cli.start_process()
        except OSError as e:
            print(f"avatarx: could not start the page: {e}", file=sys.stderr)
    skill = Path(__file__).parent / "skills" / "using-avatarx" / "SKILL.md"
    if hasattr(ctx, "register_skill") and skill.exists():
        try:
            ctx.register_skill("using-avatarx", skill, "Your 3D body (AvatarX): moves, videos, props, backgrounds, "
                               "your page's address and the phone app. Read it when the owner asks about any of these.")
        except Exception as e:  # an older Hermes, or a clash: the tools still work without it
            print(f"avatarx: skill not registered: {e}", file=sys.stderr)
    for schema, fn, emoji in ((CLIP_GAPS, avatar_clip_gaps, "🎬"), (VEHICLE, avatar_vehicle, "🚙"), (BACKPACK, avatar_backpack, "🎒"), (MEET_INVITE, avatar_meet_invite, "🤝"), (PLAY, avatar_play, "🎲"), (NOTIFY, avatar_notify, "⌚"), (PATCH, avatar_patch, "🪖"), (NOTICES, avatar_notices, "📬"), (DETAIL, avatar_detail, "🔒"), (SPOT, avatar_spot, "🔴"), (ROOMS, avatar_rooms, "🗺"), (RESET, avatar_reset, "↩"), (SIZE, avatar_size, "📏"), (PICTURE, avatar_picture, "🖼"), (PAIR_LULL, avatar_pair_lull, "🎵"), (STATE, avatar_state, "🧍"), (SET, avatar_set, "🧍"), (EXPRESSION, avatar_expression, "🙂"), (GESTURE, avatar_gesture, "👋"), (USE, avatar_use, "🪑"), (WEAR, avatar_wear, "👑"), (GRAB, avatar_grab, "✋"), (GAME, avatar_game, "🎮"), (ENEMIES, avatar_enemies, "🧟"), (CAPTURE, avatar_capture, "📷"), (VIDEO, avatar_video, "🎬")):
        ctx.register_tool(name=schema["name"], toolset="avatarx", schema=schema, handler=fn, check_fn=_available, emoji=emoji)
