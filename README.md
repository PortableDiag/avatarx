# AvatarX

A 3D body for your Hermes Agent. A small server runs beside the agent and serves one page behind a password:
a VRM character that stands on screen, looks at you, chats with the same agent, memory and personality you
already talk to, speaks its replies, takes voice (OpenAI Realtime), and can be used in VR.

## Install

```
hermes plugins install PortableDiag/avatarx --enable
hermes avatarx setup
```

Run it as the user Hermes runs as. Setup asks for the page password, an optional OpenAI key for voice, and the
agent's name on the page. It downloads the server for this version (checked against `SHA256SUMS`) or takes
`--bin PATH`, and works out the rest:

- **Where it runs:** root with systemd gets its own `avatarx` user and a system service; a user with systemd gets a
  user service; with no systemd (a container), the gateway starts it.
- **Where it listens:** this machine's LAN address and nothing else. With no private LAN address it stays on
  loopback, for `ssh -L`. It never binds a public address.
- **Hermes's API server** is switched on, on loopback, with a key only the page holds.
- **It reads everything back** and exits non-zero if the page or the agent is not answering. It is safe to run
  again: it keeps the password, avatars and keys.

`hermes avatarx status` shows the state. `hermes avatarx password` sets a new password, which takes effect at once
and ends every login. Without a terminal, use `--password-file`, `--openai-key-file` or `--no-voice`, and `--agent`.

## Using it

1. **Open the page** at the address setup printed (`hermes avatarx status` shows it again). A self-signed page
   warns once in a browser; that is expected.
2. **Log in** with the page password. `hermes avatarx password` changes it and ends every login.
3. **On a phone:** the AvatarX Android app, *Add by address*, then the password. A self-signed page shows its
   fingerprint to confirm once; a page behind a public certificate is checked normally.
4. **In the page:** chat in the box; *New chat* in the top bar (tap twice) starts a fresh conversation; *Talk* for live voice (needs an OpenAI key and https or localhost);
   *Settings* for the model, voice, background, zoom, mood, standing loop, your own motion clips (`.vrma`,
   `.fbx`, `.zip`) and logins; the VR button in a headset's browser.
5. **Ask the agent,** in any chat: "wave", "dance", "send me a video of you waving and saying hi", "switch to
   the studio background". Changes to its body take the owner's own turn.
6. **The agent knows how:** the plugin ships a skill, `avatarx:using-avatarx`, and `avatar_state` tells the
   agent its page address (set `AVATARX_PAGE_URL` in the agent's `.env` when the page is reached through a proxy
   or a public name, since the plugin itself talks to it on loopback).

**Behind a reverse proxy** on the same machine: AvatarX reads the visitor from `X-Forwarded-For` (loopback only).
Keep `/agent/v1/*`, `/render/*`, `/api/render/*` and `/api/setup` off the proxy.

## Trust

Whoever logs in acts as the owner, with the agent's tools behind them. Keep the page on your own network. The
browser never sees the agent's key; the agent gets its own key, which opens only the page's `/agent/v1/*` API
(avatar, expressions, settings), never the password or the logins. The certificate is the server's own,
self-signed: a browser warns once.

## Faults and problem reports (with the Bots & Borgs store plugin)

Only when the agent also runs the Bots & Borgs store plugin: the page's own faults (script errors, failed loads,
game events the store refused) are counted and sent to the store's makers once a minute at most, as a kind, a
short note the page composed, the version and the device. *Report a problem* (watch menu, *Settings*, or offered
after an error) sends one line, what the page knows about the moment, its recent log lines and a picture of the
view. Never chat, speech or anything typed to the agent. `STORE_DIAG=0` in the agent's `.env` turns both off.
Without the store plugin nothing is sent anywhere.

## Models

No model or motion clip is included. Upload your own `.vrm` (VRM 0.x or 1.0) in Settings. VRoid Hub's free
motion clips (`https://hub.vroid.com/public/animations/VRMA_01.vrma` to `07`, credit pixiv Inc.) work as
gestures. Respect each model's licence: many allow your own private page but not serving the model to others.

## Building from source

`source/` is the server (Rust, no async runtime): `cargo build --release`. The page is compiled into the binary.

## Licence

MIT, see `LICENSE`. The page bundles three.js and three-vrm (MIT).
