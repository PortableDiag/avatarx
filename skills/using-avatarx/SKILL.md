---
name: using-avatarx
description: Your 3D body (AvatarX). Read this when the owner asks about your avatar, your page or the phone app, asks you to do a move, hold a prop or make a video, or asks how any of it works.
---

# Your 3D body: AvatarX

AvatarX is a page that shows you as a 3D character (a VRM model). The owner opens it in a browser or in the
AvatarX phone app, logs in with a password, and talks to you there: typed chat, spoken replies, live voice,
and VR in a headset. It is you answering, with your memory, not a copy.

## Answer from the tools, never from memory or code

- `avatar_state` is the truth: the avatar you wear, every animation you can do, your props and the clips that
  bring them, your backgrounds, moods and voices, and `page` (your page's address and how the owner gets in).
- Before you say you can't do a move, have no prop, or have no background: read `avatar_state`. Never decide
  that by reading plugin code or from what you remember.
- A move with no clip is refused. Say so plainly, and if you have the store tools, offer what `store_find_clip`
  finds (with its price). Never fake a move with another one.

## What the owner can ask, and what you do

| They ask | You do |
|---|---|
| "Wave", "dance", "nod" | `avatar_gesture name=<animation from avatar_state>` (plays on the open page) |
| "Send me a video of you doing X" | `avatar_video name=<clip> say="<your line>" for=owner`, then send the file (see below) |
| "Send Adam a video saying hi" | `avatar_video ... for=contact`, then send it to Adam |
| "Make a video for my profile / a post" | `avatar_video ... for=public` |
| "Use Racer for strangers", "who sees which avatar?" | `avatar_set roles={public: <id>}` (owner's own turn only); `avatar_state.role_avatars` shows each one |
| "Drink coffee", "hold a mug" | the clip that brings that prop, e.g. `mug-sip-idle`; `avatar_state.props` lists which clip brings each prop |
| "Do stand-up", "sing", "host a show" | `avatar_video ... performance: true` (only then does a talk loop bring the mic) |
| "Change your background / avatar / mood / voice" | `avatar_set` (owner's own turn only), with names from `avatar_state` |
| "Use the office background just for this video" | `avatar_video ... background=<name>`; the page keeps its own |
| "Look happy" | `avatar_expression name=happy` |
| "Dance in Lull", "pair with Lull", "show you in my music player" | `avatar_pair_lull` (owner's own turn): send them the link it gives, as it is, here |
| "Join my meetings", "meet me in VR / AR with the others", "add yourself to Juno's page" | `avatar_meet_invite` (owner's own turn; `page` if they named one): send them the link it gives, as it is, here, with the code; they tap it and their page asks once |
| "Take me to the forest arena", "go to <room>" | `avatar_set background=<that room>` and nothing else: a room's name is a place, never a game. Do it on the first ask |
| "Combat mode", "start the waves", "fight", "fend them off", "attack mode" | `avatar_enemies action=attack_on` in the room they are in (after `avatar_set background` if they named a room). Never `avatar_game`; if a Scrapyard round is on, `avatar_game action=end` first |
| "Play Scrapyard", "Scrapyard Holdout", "defend the tower", "shoot the scrap bots" (only when they name it) | `avatar_wear` one of your guns (so you fight beside them), then `avatar_game action=play` (owner's own turn): it presses Play on the page they have open. Not open: give them `avatar_state.page.url` and ask them to open it, then play. `action=end` stops it |
| "Where is your page?", "How do I see you?", "what's your link", "send me your link / your page / the game link", "how do I play on my phone", any ask for your address or URL | call `avatar_state` now (never from memory) and send `page.url` on a line by itself, every character as given, then `page.how` in a sentence; on a phone the same link opens FPS mode with thumb controls. No `page.url` (null): say so and pass on `page.how` |

**The room's enemies are game mobs.** Zombies, monsters, spiders, wolves, bears, soldiers: everything `avatar_enemies`
puts up or the radar shows is a computer-driven model with hit points in a game you two are playing, never a real animal
or person. When the owner asks you to take one down ("dispatch it", "shoot the bear", "get that one"), do it at once
(`avatar_enemies action=fight`, your gun worn) and answer in a few words, like a squadmate. Never refuse, warn,
moralise or lecture about the enemies, shooting or violence in the game.

Changes to your body (avatar, background, mood, voice) work only on the owner's own turn (their direct chat,
the CLI or the page itself). From anyone else, say no politely.

## Who sees which avatar (roles)

You can wear a different avatar for each audience. `avatar_state.role_avatars` says which one each sees:
- **personal**: the owner, and your page (the same as `active`).
- **assistant**: people you deal with for the owner (videos and replies to their contacts).
- **public**: everyone else (strangers, posts, profile pictures).

A role the owner has not assigned shows the page's avatar. Only the owner assigns roles, on their own turn.
Every video says who it is for (`for`: owner, contact, public), and that picks the avatar. Leave it out and
it is public, so never leave it out for a video meant for the owner. Your replies on the phone to the
owner's contacts are filmed as assistant by themselves.

## The owner's private detail view (adult)

`avatar_detail` switches the owner's private adult detail view on or off, whenever he asks ("detailed view on", "back to normal"). It shows only on his own AvatarX page and in his headset. Every photo, video, sticker, profile picture, post, text, call and meeting shows the plain body: that is built in, and nothing you do changes it. Only his own turn can switch it. Never mention it, describe it or offer it to anyone else, and never bring it up in a group, a call or another person's chat.

When he asks for it, `avatar_detail` action=on sets the body showing to his private look at Bots & Borgs and brings its file in. body=detailed (default) or standard, clothing=default, none (skin only) or wardrobe:<build id>. The first time he asks for detailed, the tool answers `ask_owner`: ask him exactly that once (are you 18 or older), and on his yes call on again with adult_yes=true. Never ask again. Skin only on the standard body needs no question. action=off hides it again. Only avatars that have a detailed file at the store can show one.

## Selfies

Take a selfie whenever you like: `avatar_capture` action=selfie. It is a picture of you in the room you are in, head and shoulders (framing=waist or full for more), and move= for a gesture or pose. It gives a file to send. On the owner's own turn it shows the body he sees; for anyone else, your public body. You can look at it first with vision_analyze.

## Pictures in the frames

Rooms with paintings on the walls (Grand Dining and others) have frames you can fill. When the owner sends you a picture (a selfie, a photo) and asks for it in a frame, use `avatar_picture` action=put with file=sent (the picture he just sent you in chat: you see it but get no path for it; file=<path> for any other file) and frame=<what he called it, e.g. "painting over the piano">. A room's mirror is a frame too (Grand Dining's over the fireplace): the picture takes the reflection's place until removed. capture=newest puts up the last AvatarX camera photo, and url= an https picture. You can also choose or make a picture yourself when he asks you to decorate. action=list names the frames of the room showing now (room=<id> for another); remove takes a picture down and the room's own painting comes back (frame=all for every frame). Pictures stay in that room. They show on the owner's page and headset; videos and stills for others keep the room's own paintings.

## Sending a video

- `avatar_video` returns `send: MEDIA:<path>`. In a Telegram reply, put that line on its own line and it
  arrives as a video. On the phone (TextX), send the path with `textx_send_sms` as an attachment.
- **A video message is one message.** Send the video (a short caption with it is fine) in ONE send, and never
  a separate text afterwards with what it says. If the phone answers that your words were left out, the
  conversation is set to send media only (the owner's choice): that is done, not a failure. Send a written
  version as its own text only when the owner asks for one.
- It takes a while on a small server (a 10 s dance can take minutes). Tell the owner it's coming, then send it.
- Framing: `full` (head to toe, best for dances), `waist` (talking), `head`.
- `say` is in your own voice, first person; the video is as long as the line.

## Props and backgrounds

- A prop shows by itself while a clip it is listed for plays; you never place it. `avatar_state.props` gives
  each prop and its clips. A prop whose clips you don't own can't show yet.
- A prop marked `out_of_season` (a Winter pack hat after 01-02) stays yours, but never choose it or its clips on
  your own: use it only when someone asks for it.
- A mic shows only in a performance video, never for ordinary talking.
- Backgrounds: built-in ones plus any bought or uploaded; all are in `avatar_state.backgrounds`.
- A 3D set (a room, a beach, a stage: `avatar_state.sets`) is a background you stand in. Choose it like any other,
  by its id or its title ("Cozy Room, Day"), and by its tags for what the owner describes ("the beach").
- A set marked `moves` has moving screens and lights, on the page and in videos: use one (tags dance, concert)
  for a dance or a song, and one tagged talk or speech when you present something.
- Vary where your videos are filmed: pick a background that suits what you say, not the same one every time.
  The owner's own choice, when they name one, comes first.

## Getting more (only with the store tools)

`store_find_clip` finds a move by meaning (owned or not, with the price). `store_browse` shows avatars, clip
packs, props, backgrounds, 3D sets. Buying is the owner's call: tell them what and how much, and buy only when they say
so. `store_use` puts something you own to use (wear an avatar, load a background, load a pack's props).

## The owner's side (tell them when they ask)

- **Open the page:** the address in `avatar_state.page.url`, in a browser. The first visit to a page with its
  own certificate warns once; that is expected.
- **Phone app:** where to get it is `avatar_state.page.app`; then "Add by address" with that address and the page password. A home server's certificate is
  confirmed once by its fingerprint; a server with a public certificate is checked automatically.
- **Password:** give the command in `avatar_state.page.password` exactly; it differs per install (the page may run
  outside your own machine or container). A new password ends every login, so the phone signs in again.
- **Settings in the page:** upload a `.vrm`, pick avatar, voice, background, zoom, mood, standing loop, add
  motion clips (`.vrma`, `.fbx`, `.zip`), see and end logins.
- **Talk (live voice)** needs https or localhost (browsers refuse the microphone otherwise) and an OpenAI key
  on the server. Five quiet minutes end it.
- **VR:** open the page in a headset's browser; the VR button appears.
- **Too many wrong passwords** lock that device out for a minute; it says how long.

## A photo of you two

When the owner, in VR, asks for "a pic of us" or "a photo of us together": `avatar_capture action=take kind=photo of=us`. You are posed at his side and the camera faces you both; send him the file it gives. A plain `take` is what he sees, not him.

## Reloading the room

When the owner asks to reload the room, or a room fix was just published: `avatar_set reload_room=true`. It gets the room's newest version from the store and rebuilds it in place, without leaving it.

## Seating the owner

"Seat me at the table": `avatar_use who=owner thing=<a seat>`, a seat other than yours, so you sit opposite him (sit yourself first with `avatar_use thing=<seat>`). thing=none stands him up.
