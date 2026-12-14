# Jarvis device API

For anything that is not the car: a microcontroller, a pair of smartglasses, a
script. One `POST`, one JSON object back.

Base URL: `https://jarvis.example.com`

## Start here

If this returns `200`, your token works and everything else is detail.

```bash
curl -i https://jarvis.example.com/api/health \
     -H "Authorization: Bearer jdv1_your_token_here"
```

```json
{ "ok": true, "ts": 1789718254426, "version": "1.0.0" }
```

`version` is the Jarvis release the server runs ([CHANGELOG.md](../CHANGELOG.md)).
This API changes only in step with it: a field added is a minor release, and
anything existing devices would break on is a major one.

## Asking it something

```bash
curl -X POST https://jarvis.example.com/api/v1/ask \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"text":"how much charge is left in the car?"}'
```

```json
{
  "ok": true,
  "text": "The car has 64 percent charge left, with about 164 kilometres of range.",
  "tools": ["car_state"],
  "ms": 9592,
  "requestId": "r_4b1e9c02"
}
```

### Request

| Field | Type | Notes |
|---|---|---|
| `text` | string | **Required.** The question, as a person would say it. |
| `context` | array | Optional prior turns, `{"role":"user"\|"assistant","text":"…"}`. Last 100 items, 4 000 chars each, 20 000 total; the excess is dropped silently. |
| `origin` | object | Owner key only, optional: `{"id", "label"}` for which screen is asking, so the conversation is shared across the user's devices (below). A device token is always itself. |
| `timeout` | number | Seconds to wait. Default `60`, maximum `120`. |
| `clientRef` | string | Echoed back untouched, for your own logs. 64 chars. |

Whole body must be under 32 KB.

### Response

`text` is **always present and always speakable, including on every error.** A
device can do `speak(response.text)` unconditionally and never be silent. That is
deliberate — firmware should not have to branch before it has something to say.

| Field | Notes |
|---|---|
| `ok` | Whether the agent answered. |
| `text` | What to say. Always present. |
| `tools` | Which tools actually ran. Empty if none did. |
| `ms` | How long it took. |
| `requestId` | Quote this if you need to ask what happened. |
| `error` | Only when `ok` is false. See below. |

| `error` | Means |
|---|---|
| `timeout` | Still working when your `timeout` expired. The work gets about 20 more seconds to finish on its own, then is stopped; anything it had already learned is saved, but whatever it was still waiting on — typically a slow answer from home — is lost, and nobody will see it. For questions that may take longer than your `timeout`, use `/api/v1/stream`. |
| `failed` | It tried and could not. `detail` carries a truncated reason. |
| `aborted` | The connection dropped, or the turn was cut off partway. |

**One conversation across devices.** A question from a device that may read
memory (`memory.read`, or the owner) carries what the user's other devices
asked and were told in the last half hour, as reference, and adds its own
question and answer to that. So "what was that address again?" asked on the
glasses knows the answer given in the car. Devices without `memory.read`
neither add to it nor see it.

### Status codes

The rule: **HTTP says whether the request was accepted and processed; the body
says what the agent concluded.** So an agent-level failure is still `200` with
`"ok": false`, and `if (status == 200) speak(text)` is correct in every case.

| Code | Means |
|---|---|
| `200` | Processed. Read `ok`. |
| `400` | Malformed body, or no `text`. |
| `401` | Token missing, unknown, revoked or expired. |
| `403` | Your token lacks the scope this needs. The body names which. |
| `413` | Body over 32 KB. |
| `429` | Rate limited or out of daily budget. Honour `Retry-After`. |
| `503` | The Worker is missing a credential it needs. |

### Retrying is not safe by default

`/api/v1/ask` is **not idempotent.** `remember`, `car_command` and `music_play`
all change something, so a blind retry can set a destination twice or save a fact
twice. On `timeout` in particular the original request may *still be running* for
up to about 20 seconds, and an action it had already started may still complete.

Retry on `429` (after `Retry-After`) and on a connection error before any bytes
arrive. Do not retry a `200` you did not like, and do not retry a `timeout`
without deciding whether doing the thing twice matters.

## Authentication

Three kinds of credential: the owner key, a device token (below), and a
family member's session, `jss1_…`, which the app gets by signing in with a
passkey or pairing a screen ([families](#families-and-signing-in)). A session
is sent the same way as a device token, and is bounded by the member's role.

Two headers work. Both carry the same value.

```
Authorization: Bearer jdv1_…       ← use this one
X-Jarvis-Key: jdv1_…
```

Prefer `Authorization: Bearer`, because the Worker's log redaction strips that
form and does not strip `X-Jarvis-Key`.

A device token looks like `jdv1_` followed by 32 characters from
`abcdefghijkmnpqrstuvwxyz23456789` — lowercase, no `l`/`o`/`0`/`1`, so it
survives being read off a screen. 160 bits.

**Send it exactly as issued.** The owner's own key is normalised (uppercased,
punctuation stripped) because it gets typed on a car touchscreen; device tokens
are not, and never should be.

**This is a bearer credential: whoever holds it is the device.** It is stored
only as a SHA-256 digest, so a lost token cannot be recovered — mint a new one
and revoke the old.

## Scopes

Every token carries what it may reach. The agent is only ever *shown* the tools
your scopes allow, so a tool you were not granted cannot be invoked, talked into
existence, or argued around.

| Scope | Unlocks |
|---|---|
| `*` | Everything, **including capabilities added in future**. |
| `ask` | The baseline. Needed to call the agent at all. Web search, `place_info` (ratings, opening hours, reviews, what is at coordinates), `recall`-free questions. |
| `memory.read` | `recall`; `GET /api/memory`, `POST /api/memory/search`, `GET /api/memory/specialties`, `GET /api/v1/projects`. |
| `memory.write` | `remember`, `forget`. |
| `car.read` | `car_state`, `directions`. |
| `car.control` | `car_command` — including unlock and sending a destination. |
| `home` | Home Assistant, `show_camera`, `look_at_camera`, `/api/camera`, [`/api/v1/speakers`](#speakers). |
| `hermes` | `ask_hermes`: Hermes can run commands on its machine, so sharing the house never shares it. A device made before 2.0 with `home` keeps it. |
| `browser` | `browser_open`, `browser_read`, `browser_press`, `browser_fill`, `browser_close_tab`, `browser_sign_in`, `browser_show`, and the app's Browser panel (`/api/browser/screen`, `/api/browser/input`, and `/api/browser/logins` for a person's saved sign-ins and `/api/browser/alone` for the sites their routines may use it on, both never a device's): a full browser Jarvis drives, signed in wherever the family signed it in ([DESIGN.md](DESIGN.md#the-browser)). No role has it but an admin's and no device has it unless ticked (a `*` device has every scope, this one too); in a routine only on the sites its maker chose; never in an approved step of a job, or over Telegram. |
| `computer` | `computer`: the token's person's own Macs, through the Jarvis desktop app, where they turned control on: a command run as them, an app opened, the screen looked at, a press or typing, or a command put to them as a card to pin for their routines (`pin`) ([DESIGN.md](DESIGN.md#the-mac)). No role has it but an admin's; never in a routine's question (a routine runs only a command its person pinned, by code, at a time: [Routines](#routines)), a job, an approved step, a Home tile, over Telegram or for a bot; never used by a device, whatever it holds. On a device it marks one of its person's Macs (the desktop app makes it, with `alerts`), which uses it only to send what came of a build their tap started (`POST /api/v1/computer/build`), and to say that a command it ran in the background ended (`POST /api/v1/computer/command`); a `*` device is not one. The approved steps that reach a Mac are that build, and keeping a pinned command from its card (`mac_pin_keep`, which runs nothing), each of which needs `computer` at the tap. |
| `media` | Spotify. |
| `mail` | Gmail: `mail_check`, `mail_search`, `mail_send`, `mail_manage`, `contacts_lookup`. Reads, sends, replies, drafts, trashes and archives — there is no read-only half. Also reads Google Contacts to turn a name into an address. |
| `calendar` | Google Calendar: `calendar_check`, `calendar_add`, `calendar_change`. Reads the diary **and creates, moves, renames and removes events**. |
| `screen` | `show_place`, `hide_display`, `/api/map`, `make_image` and `/api/image` (pictures Jarvis makes), `make_page` and `/api/page` (pages Jarvis makes), and a person's panels (`panel_set`, `panel_remove`, `/api/hub/panels`). |
| `voice` | `/api/session`, `/api/tts`, `/api/voices`, and push-to-talk `/api/v1/voice` (which also needs `ask`). |
| `workshop` | A background job that makes files (`"mode": "files"`) or builds (`"build"`), and the sites published (`/api/v1/sites`, read only for a device): it runs programs in the workshop, a container with no network ([DESIGN.md](DESIGN.md#the-workshop)). No role has it but an admin's and no device has it unless ticked (a `*` device has every scope, this one too); never in a routine, an approved step of a job, or over Telegram. |
| `ask` (jobs) | `/api/v1/jobs`, `/api/v1/jobs/cancel`, `/api/v1/jobs/tell`, `/api/v1/jobs/file`, `start_job`, `job_control`. A job for Hermes also needs `hermes`, one that makes files `workshop`. Each job runs with its creator's grants, no more than they hold now; it reads with their reading tools, and what it would do is proposed for their tap (or done at once, for a reversible kind they allowed). |
| `routines` | `/api/v1/routines`, `/api/v1/routines/run`, `/api/v1/routines/runs`, `/api/v1/trigger`; `routine_add`, `routine_list`, `routine_remove`. A routine's question runs with **its creator's** grants, never more. A device sees, runs and changes only the routines it made, or ones no stronger than itself; revoking or deleting it stops the routines it made, and narrowing it narrows them. A pinned Mac command's routine is the exception: only its person, signed in with `computer`, makes, changes or runs one. |
| `alerts` | Receiving alerts (`/api/v1/events`, `/api/v1/push`, `/api/v1/alerts`), raising one (`/api/v1/notify`), and `send_note`. The same scope both ways: a device that may be told things may ask to be told something. |
| `skills` | `skill_add`, `skill_remove` (outside services added in chat; an MCP server asked for there is added as a [component](components.md), which offers nothing until an admin approves it), `skill_address` (a card for a bot's own address, on an admin's screen) and `ask_skill` (sending a request to a service). A service may act on the house or send things, so no role has it but an admin's. Each service's key is set in Settings → Skills, never by a device. A bot's own address never holds it, nor `alerts`, `chat`, `voice`, `screen` or `routines` ([Bots](#bots-skills-both-ways)). |

| `components` | The tools of components an admin plugged in (Settings → Components) and shared with the token's person ([components.md](components.md)). Only the ceiling: with it and no share, nothing is offered; adults and children hold it, a guest does not, and a bot's own address never can. A device needs it ticked (a `*` device has it). |

Ask for something out of reach and you get a normal answer explaining it is not
available — not an error. `tools` will be empty.

> **`*` keeps widening.** A device holding it picks up new capabilities the
> moment they are added to Jarvis, with no re-issue and no reflashing. That is
> the point of it, and also its sharpest edge: if a future MCP server can send
> mail or reach a shell, that device can too, from the day it is added. Grant
> named scopes to anything you would not want to widen silently.

Everything to do with administration — `/api/v1/devices`, `/api/alerts`, `/api/mcp/*`,
`/api/spotify/*`, `/api/google/*`, `/api/chatgpt/*`, `/api/firmware` (uploading [a wall panel's firmware](#wall-panel-firmware)),
`/api/diag`, `/api/probe`, `/api/export`, and adding, editing
or forgetting through `/api/memory` (`POST`, `PUT`, `DELETE`) —
is reachable **only with the owner's key**, whatever scopes a device holds. A
device can never mint its own successor. The one exception is
`POST /api/google/drafts/send`, a draft card's Send, which `mail` reaches: it
sends no more than `mail_send` could.

> **`mail` is the widest scope here after `*`.** It can read every message in
> the account, send as the account holder, and move messages to the trash.
> There is no read-only variant: a token either has mail or it does not. Do
> not grant it to anything you would not hand the mailbox to.
>
> It cannot delete anything permanently. That needs the `mail.google.com`
> OAuth scope, which the Worker does not request — trashed mail sits in Trash
> for 30 days and `mail_manage` can restore it.

## Limits

| | |
|---|---|
| Body | 32 KB |
| Conversation | 100 turns, 4 000 chars each, 20 000 total |
| Burst | 20 requests / 60s per device |
| Daily | 500 requests per device (`DEVICE_DAILY_LIMIT`) |
| Tool hops | 6 per question |
| Wait | 60s default, 120s maximum |

Burst limiting is enforced per Cloudflare location rather than globally, so it
bounds a runaway loop rather than acting as a hard global cap. The daily budget
is the one that protects the bill. The owner's key is never limited.

## Managing devices

The owner key, or a person signed in to the family: each for their own devices
(a guest makes none), an admin for anyone's, though a device for the person who
set up the family is made only by the owner key or by them. A device token
cannot manage devices, and a device never reaches more than its person does.

```bash
# Mint. The token is shown ONCE and cannot be recovered.
curl -X POST .../api/v1/devices -H "X-Jarvis-Key: $OWNER" \
     -H 'Content-Type: application/json' \
     -d '{"name":"garage esp32","scopes":["ask","car.read"]}'

curl .../api/v1/devices -H "X-Jarvis-Key: $OWNER"          # list

curl -X PATCH .../api/v1/devices -H "X-Jarvis-Key: $OWNER" \
     -d '{"id":"d_85cca711","revoked":true}'               # revoke

curl -X PATCH .../api/v1/devices -H "X-Jarvis-Key: $OWNER" \
     -d '{"id":"d_85cca711","scopes":["ask"]}'             # narrow it, same token

curl -X PATCH .../api/v1/devices -H "X-Jarvis-Key: $OWNER" \
     -d '{"id":"d_85cca711","name":"office mac"}'          # rename it, same token
```

Re-scoping or renaming keeps the token, so a device can be reined in without being
reflashed. A name cannot be empty, and is kept on one line. A Mac (a device holding
`computer`) cannot be renamed, nor a device be given `computer`, with a name another of
its person's Macs has as it is said (`409`), or one with no letter or digit (`400`):
Jarvis picks a Mac by its whole name, in words, and two of one name could not be told apart.
A person may have 30 devices that are not revoked; a guest may make none.
Revoking is permanent — a token nobody should trust is not worth resurrecting.

**Revocation takes up to 60 seconds** to be felt everywhere, because credential
reads are edge-cached for that long. That is a property, not a fault; if you need
it instant, rotate the owner key too.

## Writing ESP32 firmware

Two things cost people a weekend, and neither is about this API:

1. **Set the clock before TLS.** A fresh ESP32 believes it is 1970, so every
   certificate looks not-yet-valid and TLS fails with nothing useful in the log.
   Call `configTime()` and wait for it *before* the first HTTPS request.
2. **Do not use `setInsecure()`.** It disables certificate validation entirely,
   which on a token that can operate your car is not a shortcut worth taking.

```cpp
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>

const char* SSID  = "...";
const char* PASS  = "...";
const char* TOKEN = "jdv1_................................";
const char* URL   = "https://jarvis.example.com/api/v1/ask";

// ISRG Root X1, which is what Let's Encrypt issues from. Replace if that changes.
const char* ROOT_CA = "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n";

void setup() {
  Serial.begin(115200);
  WiFi.begin(SSID, PASS);
  while (WiFi.status() != WL_CONNECTED) delay(250);

  // Before any TLS: an unset clock makes every certificate look invalid.
  configTime(0, 0, "pool.ntp.org");
  while (time(nullptr) < 1700000000) delay(200);
}

String ask(const String& question) {
  WiFiClientSecure tls;
  tls.setCACert(ROOT_CA);

  HTTPClient http;
  http.begin(tls, URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", String("Bearer ") + TOKEN);
  // A slow question can take the better part of a minute.
  http.setTimeout(70000);

  JsonDocument req;
  req["text"] = question;
  req["clientRef"] = "garage-esp32";
  String body;
  serializeJson(req, body);

  int code = http.POST(body);
  String out = "I could not reach Jarvis.";

  if (code == 200) {
    JsonDocument res;
    if (!deserializeJson(res, http.getString())) {
      // `text` is present whether or not `ok` is true, so this is always safe.
      out = res["text"].as<String>();
    }
  } else if (code == 429) {
    out = "Too many requests. Try again shortly.";
  } else if (code == 401 || code == 403) {
    out = "This device is not allowed to do that.";
  }

  http.end();
  return out;
}

void loop() {
  Serial.println(ask("how much charge is left in the car?"));
  delay(60000);   // never hammer it: 20 requests a minute is the ceiling
}
```

## Wall panel firmware

A wall panel, an ESP32-P4 screen with firmware of its own, fetches new
versions of it from Jarvis. An admin uploads a build in Settings → Wall panel
firmware, and it is the latest at once. Any credential may read it, whatever
its scopes: nothing in it is anyone's, and a panel with few of them still gets
its fixes.

```http
GET /api/v1/firmware
```

```json
{ "firmware": { "id": "9f2c…e1", "version": "v1.2.0", "size": 4200000 } }
```

`firmware` is `null` while there is none. `id` is the app's ELF SHA-256, 64
lower-case hex digits, as `esp_app_get_description()->app_elf_sha256` has it: a
panel running that one has nothing to do. `size` is in bytes.

```http
GET /api/v1/firmware/image?id=<id>&from=<byte>
```

The image's bytes from that one on, as `application/octet-stream` with a
`Content-Length`: 1 MiB at most, never the rest of it in one go, and never a
redirect. Fetch it a piece at a time:

1. ask for `from=0`, and write what comes;
2. ask again with `from` the number of bytes written, until that is `size`;
3. a connection lost on the way loses only what had not arrived: ask again
   from where it stopped.

A version uploaded meanwhile changes nothing: the three newest are kept, and
the pieces of each go together by its `id`. Check the whole image before
starting it (`esp_ota_end()` does).

What else comes back, as JSON with an `error`:

| Status | What it means to a panel |
|---|---|
| `401` | The token is unknown, revoked or expired. |
| `403` | Its person's hours are over ([families](#families-and-signing-in)), with `"outside": true`. Ask again later. |
| `404` | That version is no longer kept, or `from` is not a byte of it. Start over from `GET /api/v1/firmware`. |
| `423` | The sign-in used is locked on a shared screen: a panel's own token never is. |
| `429` | Over the device's [limits](#limits), which these requests count towards. Wait `Retry-After`. |

## Speakers

A wall panel's own speaker is small. With `home`, it can have what Jarvis says
come out of one of Home Assistant's speakers: the panel keeps the sound and
serves it on the home network, and Jarvis asks Home Assistant to have the
speaker fetch it there.

```http
GET /api/v1/speakers
```

```json
{ "speakers": [{ "id": "media_player.study", "name": "Study", "available": true }] }
```

Every media player that can play what it is sent, by name.

```http
POST /api/v1/speakers
Content-Type: application/json

{ "id": "media_player.study", "action": "play", "url": "http://192.168.1.20:8081/4be1…07.wav" }
```

`url` is a WAV file, plain `http` at a private IPv4 address. Add `"live": true`
for one with no end, such as a conversation as it happens; it plays until
`{"id", "action": "stop"}`. A clip is played as an announcement where the
speaker can do that, so music goes on after it.

`{"ok": true}` means Home Assistant took the request, not that the speaker is
playing: a speaker that is to play it fetches `url` within a few seconds. Not
fetched in ten, play it yourself.

| Status | What it means to a panel |
|---|---|
| `400` | `url` is not at home, or there is no speaker by that `id`. |
| `403` | The token has no `home`, with `"need": "home"`. |
| `409` | That speaker is not available now. |
| `502` | Home Assistant could not be reached, or refused. |
| `503` | Home Assistant is not set up. |

## Photos

A question from a device can carry a photo to ask about — glasses with a
camera, say. On `/api/v1/voice`, add up to two
as `image` files in the form, or as `images` (data: URLs) in JSON; on
`/api/v1/stream` (and the app's `/api/delegate`), as `images`. JPEG, PNG or
WebP, up to about 2 MB each — shrink them to about 1024 pixels first; the
model sees no more in a larger one. They go to the router beside the
question and are never stored. The app's own chat may also send `files` to
`/api/delegate` (a PDF or a text file, two at most), which is internal.

```
POST /api/v1/voice
{"text": "What am I looking at?", "images": ["data:image/jpeg;base64,…"], "reply": "text"}
```

## Push-to-talk voice

`POST /api/v1/voice` takes one spoken question and gives back a spoken answer —
no live session, paid per question. It is what a $10 microphone-and-speaker
board should use.

```
POST /api/v1/voice?format=wav&thread=kitchen
Content-Type: audio/wav            (or audio/webm, audio/ogg, audio/mpeg, audio/mp4…)
Accept: audio/wav
Authorization: Bearer <device token with voice and ask>

<the recording, up to 3 MB>
```

With `Accept: audio/*` the body is just the answer's audio — `format=wav` is
24 kHz, 16-bit mono; `pcm` is the same without a header; `mp3` and `opus`
too — and the words come in headers, URI-encoded: `X-Jarvis-Transcript` (what
was heard), `X-Jarvis-Text` (what was said), `X-Jarvis-Ok`. `thread` is any
short id: questions on the same thread within five minutes are understood as
a conversation, so "and tomorrow?" works.

Without that `Accept`, the answer is JSON:
`{ok, transcript, text, tools, heardBy, audio: {format, mime, by, data}}`,
`data` being base64. `{"text": "…"}` as JSON instead of a recording skips the
hearing, for a device that recognised the speech itself; `reply=text` skips
the speaking. `chars=350` is for a device that shows the answer on a small
display, such as glasses: the answer is written for it as for the
[G2 route](#even-realities-g2-glasses) (the point first, plain text) and cut
at a sentence to that many characters (80 to 2 000); what was heard but not
said to Jarvis gets the G2 route's fixed line, the reply carries
`"notForMe": true`, and no turn is kept for it. The app sends `multipart/form-data` — an `audio` file and an
`options` JSON field — with `Accept: text/event-stream`, and gets `transcript`,
`progress`, `display`, `result`, then the answer's speech sentence by sentence
as `audio` events, so it starts talking about a second after the words are
ready.

`transcribe=1` (or `"transcribe": true` in the app's `options`) only hears
the recording: `{ok, transcript, heardBy}`, nothing answered or spoken. The
chat box's mic uses it to dictate. The same `voice` and `ask` grants apply.

`openMic=1` (or `"openMic": true`) is for a microphone that hears whoever is
near, not only its wearer: glasses with no display, listening hands-free. The
router is told so, as the [G2 route](#even-realities-g2-glasses) is, and when
nothing heard was said to Jarvis the answer is empty, nothing is spoken, and
the reply carries `"notForMe": true`: `text` is `""` in the JSON, one `result`
event with `notForMe` and no `audio` events when streamed, and the JSON rather
than audio for `Accept: audio/*`. Nothing of it is kept: not the thread, not
the conversation shared between devices, and Usage counts it as
"(not for me)". With `chars`, the display gets the fixed line instead, as
above. If a tool did run, the exchange is kept, `text` is `""` without
`notForMe`, and the router's word is never said. Absent, `notForMe` is false.

How it hears and speaks is set in Settings → Voice, which also sets the voice
of alerts said aloud: OpenAI (default; any language, mixed ones too; hearing
about $0.003 a minute, speaking about $0.015), Cloudflare Workers AI (needs
`"ai": {"binding": "AI"}` in wrangler.jsonc; hearing with Whisper at about
$0.0005 a minute, the cheapest; speaking English with Deepgram Aura 2 at
$0.03 per 1,000 characters, about $0.025 a minute, which is dearer than OpenAI
past Cloudflare's small free allowance), or the device itself, free. Anything
unavailable falls back to OpenAI. Prices as of 27 Sep 2026. People and places saved in memory are passed to the recogniser as
hints, so names are heard right.

When the device has `home` and Home Assistant is set up, what was heard goes
to Home Assistant's Assist first, as for the glasses: "open the gate" is done
in under a second with no model call, and anything Assist does not understand
goes on to the router. The answer then says `"model": "home-assistant"`.
Switch this off with `HA_ASSIST=0`.

## Alerts

Jarvis can speak first. An alert walks an ordered list of channels and stops
at the first that reaches you: an **open Jarvis screen that someone is looking
at**, then **notifications** on each browser where they were turned on, then
the optional channels set in Settings → Alerts (Telegram, ntfy, a webhook,
Home Assistant). An urgent alert goes to all of them. The order is the
`ALERT_ORDER` setting.

### Raising one

```
POST /api/v1/notify
{"text": "Leave in ten minutes.", "title": "Office", "urgent": false, "speak": true}
```

`text` is required (up to 1,500 characters); `title` defaults to "Jarvis";
`speak: false` shows it without saying it. The answer says where it went:

```json
{"id": "k3v…", "deliveredBy": "push",
 "attempts": [{"channel": "live", "ok": false, "detail": "1 screen open, none in front of anyone"},
              {"channel": "push", "ok": true, "detail": "1 of 1 device accepted"}]}
```

`502` means no channel took it — the body still lists what was tried. Home
Assistant, Node-RED or IFTTT can raise alerts this way with a device token
holding only `alerts`.

### A home agent reporting back

An agent at home that carries on after it has answered (Hermes building
something in the background, say) says when it is done the same way. Mint it a
device token holding only `alerts` ([Managing devices](#managing-devices)),
keep it on that machine, and when the work ends:

```bash
curl -X POST https://jarvis.example.com/api/v1/notify \
     -H "Authorization: Bearer $JARVIS_ALERTS_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"title": "Build done", "text": "The home-chargers site is in ~/projects/home-chargers-site. Open index.html to see it."}'
```

An alert goes to the person the token belongs to, and a token made with the
owner key belongs to the first person. The ready-made Hermes skills
([hermes.md](hermes.md)) keep one token, so their reports all go to its
person. A Hermes that chose the token of whoever asked would need one per
person, each made in Devices (or by an admin, with `"owner": "<their id>"` in
the same `POST`), and could tell them apart by the session key:
`X-Hermes-Session-Key` is `jarvis:tesla` for the first person and
`jarvis:tesla:<their id>` for anyone else.

A service added as a skill answers on the `replyUrl` in each request instead;
it needs no token ([Bots](#bots-skills-both-ways)).

`alerts` works both ways ([Scopes](#scopes)): besides raising alerts, the
token can receive every alert meant for the person it belongs to (the socket
below, notifications, `GET /api/v1/alerts`). It cannot ask Jarvis anything or
reach the house. Keep it with Hermes, where its reporting step reads it, not
in the environment Claude Code builds in (don't export it to the build), and
revoke it in Devices if that machine is ever in doubt.

### Receiving them on a socket

`GET /api/v1/events` is a WebSocket. A client that can send a header connects
with its token as usual. A browser cannot, so it first asks
`POST /api/v1/events/ticket` (`{"label": "phone"}` → `{"ticket", "expiresIn": 60}`)
and connects to `/api/v1/events?ticket=…`. A ticket works once.

| Direction | Message |
|---|---|
| ← | `{"type":"hello","label":…}` on connecting |
| ← | `{"type":"alert","alert":{id, at, title, text, speak, talk, urgent, source, for?, expiresAt?, routine?, look?, job?, ask?, relay?, convo?, proposals?, skill?}}`; `ask: {job, id}` when a background job puts a question, its choices as a list after the question in `text`; `skill: {id, name, about?}` when a bot said it ([Bots](#bots-skills-both-ways)): show it as `name`'s |
| ← | `{"type":"glasses.open"}` when the person asks to open Jarvis on their display glasses (the `open_on_glasses` tool): an app holding G2 glasses shows Jarvis's own screen on them. Sent to each of the person's screens and devices; one with no such glasses ignores it |
| ← | `{"type":"conversation.said","said":[…]}` when a bot's exchange with Jarvis is kept in the person's conversation ([Bots](#bots-skills-both-ways)), rows as `GET /api/hub/conversation` gives them: sent to the person's own screens, signed in, never to a device |
| → | `{"type":"presence","visible":true}` whenever the screen is shown or hidden |
| → | `{"type":"ack","id":…,"visible":true}` on each alert, if someone can see it |
| ← | `{"type":"computer.do","id","op","act","element","text","picture","ms"}` to one of a person's Macs (a device holding `computer`, the desktop app): `op` is `look` (`text`: an app's name, or null for the one in front), `do` (`act`: `press`, `type`, `key`, `scroll`, `open` or `front`, in the app last looked at) or `run`; `ms`, how long it has |
| → | From that Mac: `{"type":"computer.got","id"}` at once, then `{"type":"computer.answer","id","ok","text","image"}` (`image` a `data:image/jpeg;base64,` screenshot or null; at most 512 KB in all). Sent with `type` first. Not answered within 5 s it counts as offline; only the Mac it went to can answer it |
| → | From a Mac, on connecting: `{"type":"computer.hello","can":["process"]}`, what its app can do. A Mac that never says it is never sent `process` |
| ← | `{"type":"computer.do","id","op":"process","act","handle","text","ms"}`: a command it runs in the background ([DESIGN.md](DESIGN.md#background-commands)), by `handle` (`c` and 12 hex digits). `act` is `start`, with `text` the command, answered once it has started it or refused to; `poll`, answered when it ends or after `ms` less 15 s, with its state and the end of its log; or `stop`, answered once it has ended. `text` is null but for `start`. Answered with `computer.got` and then `computer.answer`, as above; how it ended comes later, by its request to `POST /api/v1/computer/command` |
| ← | `{"type":"computer.do","id","op":"build","folder","session","name", …}`: a Claude Code session on that Mac for a build job, begun by its person's tap ([DESIGN.md](DESIGN.md#claude-code-on-the-mac)). `id` is the build's, `folder` its folder's name (letters, digits and dashes), `session` Claude Code's session id (a UUID), `name` the job's title; and one of: `start: {task, notes, repo}` to begin (`task` what they asked, 4,000 characters at most; `notes` what the job found, as reference, 3,500 at most; `repo` whether it starts from a repository's files, from `GET /api/v1/computer/build/source`); `round, reply` to go on with the job's answer (4,000 at most); `finish: true` to send back what it made; `stop: true` to stop. The Mac says `computer.got` at once and nothing more on the socket: the rest is by its requests to `/api/v1/computer/build` |
| → / ← | `ping` / `pong`, every 25 seconds or so, to keep proxies from closing it |

An alert counts as delivered live only when a **visible** screen acknowledges
it within four seconds; otherwise the next channel is tried. A device that
always shows what it receives (a display, a speaker) can simply report itself
visible. Close code `4001` means the token was revoked: stop reconnecting.

The socket costs nothing while quiet. The Durable Object holding it hibernates,
and the runtime answers the pings itself.

### Talking about them

Every alert Jarvis raises for a person (a routine, a reminder, a finished job,
a message passed on, the house through `/api/v1/notify`) is also kept in that
person's conversation with Jarvis (`GET /api/hub/conversation`), and only
theirs, as it is delivered: one held for their quiet hours or that no channel
took is there too, and so is a family message (`source: "chat"`, with
`convo`), so it can be answered aloud ("tell her yes": a direct message by
`pass_on`, a family-room one by `reply_family_room`). Settings → Test is not.
Its row has the alert's `id`, and says where it came from: `routine: {id, name}`, `job: {id, name}`, or for any
other `alert: {source, title}`, which a screen shows and tells the model as
`"Title: text"` (just `text` when the title is "Jarvis"). The same words under
the same title again within 15 minutes, with nothing from the person in
between (a door reported unlocked twice), are not kept again.

`talk` on each alert says whether a screen that can speak should **say it and
listen for a reply**, starting a conversation: true when the alert is meant to
be heard (`speak`), its person has *Talk to me about alerts* on (and, for a
family-room message, *Say family-room messages too*), and it does not repeat
what was just kept. False means show it (and notify) but do not say
it. A screen may still choose not to speak at all (the web app's per-screen
switch). An alert fetched from before `talk` existed has none: use `speak`.

*Talk to me about alerts* is the person's `alertTalk` choice: `"on"` or
`"off"`, on when never chosen. `GET /api/hub/me` returns it in `prefs` (always
said for a person), `PATCH /api/hub/me {prefs: {alertTalk: "off"}}` changes it,
and so does asking Jarvis ("stop talking to me about alerts"), by the
`alert_talk` tool, which only a person signed in can use, only in their own
words, and never a routine or a job. It is in Family → You → Alerts.

Two more choices there, for people who take part in the family's messages,
read and changed the same way in `prefs`:

| `prefs` | Values | |
|---|---|---|
| `roomTalk` | `"on"` (when never chosen), `"off"` | *Say family-room messages too*: off, a family-room message gets `talk: false`; it is still in Chat and still a notification. Direct messages and other alerts are not affected. |
| `roomReply` | `"sender"` (when never chosen), `"room"` | *Answer a family-room message*: where answering one aloud sends it, by the `reply_family_room` tool: passed on to whoever wrote it, or said in the family room as the person, every other member told of it. A direct message is always answered to its sender. Only a person signed in can answer this way. |

What a phone does with `talk: true` depends on the person's Live voice choice
on it: with Live, open a session with the alert as its
[`opening`](#live-voice), so Jarvis says it and hears the answer; without,
say it (`/api/tts`) and send the reply to `/api/v1/voice` with the alert in
`context`, as any other turn. With a Live session already open, send the alert
into it on `oai-events` as `{"type":"session.commentary.append","content":"Title: text","delegation_id":null}`,
as the web app does: Jarvis says it, and it is in that session's conversation.

### Notifications

`GET /api/v1/push` returns the VAPID `publicKey` to subscribe with;
`POST /api/v1/push` with `{"subscription": PushSubscription.toJSON(), "label"}`
registers the browser, `DELETE` with `{"endpoint"}` removes it. Only the push
services browsers use (Google, Apple, Mozilla, Microsoft) are accepted as
endpoints. A tapped notification carries only the alert's id; the text is
`GET /api/v1/alerts?id=…` for about the last thirty alerts, each only to the
person it was for (admins included). The notification itself carries
`{id, title, at, speak, talk, text}`, the text cut to fit. An alert a routine raised carries
`routine`, the routine's id, wherever it goes, and one a look around said
carries `look: true` too, for a device to offer Not now and Less of this
(answered by the person, signed in, in the web app). On iPhone and
iPad, notifications need the app added to the Home Screen first.

Every push is sent with `Urgency: high`, so Android delivers it to an idle
phone at once rather than at its next battery-saving window, and with a `TTL`
of a day for a phone that is off or out of signal. An alert that stops being
useful carries `expiresAt`, and its TTL ends there instead: a "time to leave"
alert expires when the appointment starts. For how this looks to someone
using it: [notifications.md](notifications.md).

### The webhook

Each alert is POSTed as JSON: `{"event":"alert", id, at, title, text, speak,
talk, urgent, source, routine?, skill?}`. With a signing secret set, `X-Jarvis-Signature` is
`sha256=` and the hex HMAC-SHA256 of the raw body:

```js
const expected = "sha256=" + crypto.createHmac("sha256", SECRET).update(rawBody).digest("hex");
if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers["x-jarvis-signature"] ?? ""))) reject();
```

`at` is in the signed body, so a receiver can refuse old replays.

## Background jobs

Work that takes minutes — research, comparisons, going through mail, a
question for Hermes — started now and answered later, whatever screens are
open. The result arrives as an alert (a summary, or all of it when it is short)
and stays readable in full.

```
POST /api/v1/jobs
{"title": "Dashcams", "task": "Compare three dashcams under RM800 …", "engine": "jarvis", "reach": "web"}
```

`reach` is what an ordinary job may look at, settled when it starts: `private`
(the default: its person's own mail, calendar, memory, house, car and cameras,
without the web) or `web` (web search, the time and what a place is like, with
nothing of its person's: not their name, nor what is saved about them). Never
both. Research is always the web's. A job that needs some of each is given the
facts it needs in `task`.

`"mode": "thorough"` (needs `routines`; at most five a day for a person) gives an
ordinary job research's stronger model (`RESEARCH_MODEL`), thinking hard, for
work with many things to weigh together. It costs many times an ordinary one.

`"mode": "files"` (needs `workshop`, and the workshop set up) has an ordinary
job make files: its view carries `files: [{n, name, size, at}]` as it gives
them, and `ran: [{at, cmd, p?, by?, code?, ms?, late?, full?}]`, what it ran (the last
three while it works, the last forty with the whole job; no `code` while it
runs; `p` for one left running, `late` out of time, `full` ended for filling its
folder). `GET /api/v1/jobs/file?id=&n=` (needs `ask`) is one of its files, as
bytes to save (`application/octet-stream`, `Content-Disposition: attachment`):
404 when the workshop no longer keeps it (14 days, or the job removed), 503 when
the workshop does not answer, 409 when the file is not as the job gave it. The
alert of its result carries `made: [{n, name, size}]`, and its text ends with a
line naming them.

`"mode": "build"` (needs `workshop` too) is one that makes files in order to build
something, and is always on the web: its view carries `build: true`, and what it built
waits as a card for a tap. With `"repo": "owner/name"`, one of those listed in Settings →
GitHub, it works on that repository and searches nothing (`repo` in its view): only an
admin, signed in, may give it ([DESIGN.md](DESIGN.md#the-workshop)). `GET /api/v1/sites`
(needs `workshop`) lists the sites published, `{address, sites: [{name, at, files,
bytes, down?, before?}]}`, `sites` null where there is no sites folder.

A build job its person asked, in their own words, to have Claude Code write is handed
to one of their Macs with their tap on a card ([DESIGN.md](DESIGN.md#claude-code-on-the-mac));
it is not asked for here. That Mac takes part in it with these (each needs `computer`; a
person's own session gets 403; 404 when no job waits on that from this Mac):

- `POST /api/v1/computer/build` `{id, state, …}`, what it says of it: `working` (every ten
  minutes while it works; half an hour of nothing and the job stops waiting), `paused`
  with `until` (ms, when its person's Claude plan resets), `said` with `round`, `said`
  (Claude Code's last words, 6,000 characters are kept) and `how` (`turn`, `error`,
  `stuck`, `limit` or `busy`), `done` with `files` (the names it sent), `left`
  (`[{name, why}]`, what stayed on the Mac) and `path` (its folder there), or `stopped`
  (by its person on the Mac). `{ok: true}`.
- `POST /api/v1/computer/build/file?id=&name=`, the file's bytes as the body (20 MB at
  most, 413 past it), only between `finish` and `done`: `name` is `site.zip`,
  `source.zip` or `out/<name>`. It goes to the job's folder under `from-mac/`.
- `GET /api/v1/computer/build/source?id=`, for a job on a repository, before its first
  round is over: the repository's files (`.tar.gz`) at the commit the job was given them.

A command its person asked to run in the background on a Mac (`computer.do` with
`op: "process"`) is said to have ended by that Mac, by its own token (needs `computer`;
a person's own session gets 403):

- `POST /api/v1/computer/command` `{id, how, code, ms}`: `id` its handle, `how` one of
  `exit`, `stopped` (on the Mac), `asked` (stopped as its person asked), `cap` (ran out of
  its time) or `lost` (ended while the app was closed, how not known), `code` its exit
  code (0 to 255) or null, `ms` how long it ran. Taken once per handle, only from the Mac
  it went to: `{ok: true}`, and its person is told by an alert Jarvis writes (`source`
  `api`), with nothing it printed; 404 otherwise.

`"helpers": true` (needs `routines`: it costs several times as much) lets an
ordinary job of any mode give its work out once, in two or three parts, to helpers
that work at the same time and report back to it. Its view carries `helpers`: empty
until it has, then `[{n, name, state, doing?, todo?, why?}]`, with `state`
`working`, `reported` or `stopped`, its own checklist in `todo` while the job runs or
with the whole of it, in `doing` the tools it is running, and in `why` the reason it
has no report, or, with one, what it ran out of (what it had by then is its report). In
`told`, `helped` is on what every helper still at work has had. A command a helper ran carries `by`, its `n`, in `ran`.
`POST /api/v1/jobs/cancel {id, helper}` stops one by its `n`: the others go on, and
the job is told (404 when it is not at work, or there is none of that number). A helper
may read what the job may, and nothing more.

`"specialty": id` (needs `memory.read`) has an ordinary job follow one of its person's
specialties (`GET /api/memory/specialties`), given to it whole; its view then carries
`using: {id, name}`. 400 when it is not kept any more.

`"project": id` (needs `memory.read`) puts an ordinary job in one of its person's
projects: its view then carries `project: {id, name}`. A device's job on the web takes
neither a specialty nor a project (403). `GET /api/v1/projects` (`memory.read`) is
`{projects: [{id, name, rules, files: [{n, name, size, at}]}]}`, and
`GET /api/v1/projects/file?id=&n=` one of its files, as bytes to save; changing them
(`memory.write`) is for people, never a device. `carried`, on a job's view, is how often
a long one has gone on in a new conversation, from its notes.

`engine` is `jarvis` (default: the router, many steps, in OpenAI's background
mode), `research` (needs `routines`: it spends the family's monthly
allowance), or `hermes` (one question to the Hermes agent; needs `hermes`).
`research` is the same loop on a stronger model (`RESEARCH_MODEL`,
GPT-6 Sol by default) thinking hard, told to search widely and write a report,
with a Sources list made from the web search's own citations; before it is
sent, one more turn checks the report against its sources and corrects or
removes what they do not support (a report whose check cannot finish is sent
as written). It may take 40 steps and 45 minutes, and up to ten more minutes to
check the report, costs roughly $1–2 depending on how far it searches,
and is capped at `RESEARCH_MONTHLY_LIMIT` a month (default 10; 0 switches it
off). With `"team": true` beside `"engine": "research"`, it is research as a
team: one call plans three angles suited to the question (fixed ones if that
fails), three teams research them at once, sharing findings as they go, and one
call merges their reports into the one that is checked and sent (unmerged,
each team's report is sent as written). It counts as one running job, one of
the day's and one of `RESEARCH_MONTHLY_LIMIT`, though it costs about three
times as much (roughly $4–7); one runs at a time; the teams have 35 minutes,
and the whole run takes 20–55 minutes. Its view carries
`team: {of, reported, phase}`, where `phase` is `planning`, `teams`, `merging`
or `checking` while it runs. Without `engine: "research"`, `team` is ignored.
With `"table": true` as well (or instead of `team`), the same team fills a
table rather than writing a report: the plan fixes two to seven columns, the
last `Source`, and splits the list between the teams, and the merge and the
check give rows. Its view then carries `table: {columns, rows}`, its result
is the summary and the first 20 rows as a markdown table, and
`GET /api/v1/jobs/csv?id=` (needs `ask`) is all of them as CSV, at most 100
rows, a cell a spreadsheet would run as a formula made text. A plan that gives
no columns makes it ordinary team research.
`engine: "research"` beside `mode: "files"` or `"build"` is refused (400), not
started as one or the other; so is `coder`, which only a request in Chat sets.
Each job's `cost` so far, at OpenAI's prices, comes with it: the dollars of what
ran on the API key, nothing for what ran on the ChatGPT plan. `usage` has the
tokens of both and, on a job that ran on both, the key's part of them in
`usage.key`. `task` must be complete on its own: a job never sees a
conversation. `GET /api/v1/jobs` lists them (a device sees its own); `GET ?id=`
returns one with its whole result; `POST /api/v1/jobs/cancel {id}` stops one;
`DELETE ?id=` removes it.

An ordinary job of any size sets itself a card, `card: {outcome, limits,
assumptions}`, and a checklist, `todo: [{text, state, why?}]` with `state`
`open`, `doing`, `done` or `dropped`. While it runs its view also carries
`doing`, the tools its step is running (empty or absent while it thinks),
`limits: {steps, going, minutes}`, what it may take, and, once it is out of
that, `wrapping`, what of. `POST /api/v1/jobs/card {id, outcome?, limits?,
assumptions?}` changes the card of one still working (each list is given whole);
what was changed reaches the job at its next step, and `told: [{at, text,
taken?, card?, to?}]` says what it was told and which of it it has had: a change to
its card (`card`), an answer (`to`, "question 1"), or their words.

`POST /api/v1/jobs/tell {id, text}` tells one still working anything, in its
person's own words, up to 1,000 characters: it takes it in at its next step. A
job may also ask its person something, three times at most: its view carries
`asks: [{id, at, text, choices}]` (what it has not been answered), and an alert
says so at once, with `ask: {job, id}` and no `job`, since it is not the result.
`POST /api/v1/jobs/tell {id, question, text}` answers one (`question` is its id),
and `{id, question, skip: true}` goes on without. With
nothing else to do, a job waits for the answer a day, its status still `running`
and `waiting: {for: "you", until}` in its view; it is not one of the three running.
One job's whole view also carries `asked`, every question it put with its `answer`
(`{at, text}`) or `over` ("skipped" or "late").

Its answer carries `missing`, what was asked for and not got, and `assumed`,
what was taken for granted: a list each, absent when there is nothing. They are
not in `result`, and come before it in the alert. An address in the answer that
it never read is followed by "(not checked)".

At most three run at once for a person and six in the house, besides questions
for Hermes. On the owner's ChatGPT plan, one person's jobs may use five million
tokens of it a day. At the plan's limit a job waits and goes on by itself when the
plan is back: its status stays `running` and it carries
`waiting: {for: "plan", until}`. Where the owner lets an OpenAI key stand in for
the plan, `waiting.key` is there too, with `soFar`, the dollars its tokens so far
would have cost on the key (null when unknown), and
`POST /api/v1/jobs/key {id}` (needs `routines`) moves it there at once.

A job may READ: on the web, its searches; on its person's own things, mail,
calendar, memory, contacts, the car,
cameras, and the reading tools of MCP servers (judged by name: `get`, `list`,
`search`… in, `set`, `call`, `control`… out). It cannot send, book, delete,
unlock or switch anything itself: a call it would make (a car command, a
calendar event, tidying mail, a Home Assistant call, sending an email it wrote
as a draft) is proposed instead, and its result alert carries them as
`proposals: [{id, risk, says, verb?}]`, `verb` being the card's button
("Lock", "Send"; absent, Approve). Only the person who started it can approve
one, signed in, with `POST /api/hub/proposals/answer {id, answer: "approve" |
"decline" | "undo"}`, or, for one that can be undone, in their own words to Jarvis
once it has read the card to them; an approved one comes back `running`, and Jarvis makes the call
in the background. `GET /api/hub/proposals` is `{open, recent, allowed, later, asking}`,
and says what came of it. `asking` is what their jobs ask them, `[{job, title, reach?,
id, at, text, choices}]`. `later` is what waits to be put to them: `[{id, says,
why, risk, when, verb?, about?, body?}]`, `when` in words ("When you get home", "30
min before “Dentist”, Thu 23 Oct, 10:00"); it cannot be approved before
then, and `answer: "decline"` with its id drops it (one with `about`, a
brief's, is remembered as its card's decline is, and drops the others
waiting with it). Each proposal may carry
`release` (what it waited for, once it was put to them), `verb`, `about` (a brief's card,
or one from their mail as `mail:<message id>`, whose decline is remembered:
that subject is not offered again for 30 days), `undoes` and `undone` (Put back). `"undo"` is Put back on archived
promotions, done by a tap within the week: what undoes it comes back
`running`, once (again only if that did not work). After
approving a reversible one, `POST /api/hub/proposals/allow {id}` lets jobs make
that one kind of call without asking (a car command another undoes, a calendar
event, one way of tidying mail; never anything irreversible or for the house),
and `DELETE /api/hub/proposals/allow?category=` asks again. A device never can:
everything under `/api/hub/` is a person's. A proposal waits a day (a
one-off invitation's, no later than its start; an all-day one's, until its
day is out; one put to them later, no later than half an hour past its
time, or its event's start; one for an email that needs them, a week, with
`message_id` and `account` in its `action.args` for opening it in Gmail).
At most 3 run at once and 30 are started a
day. One that reaches 25 steps (60 while its checklist moves), an hour, 60 web
searches or two dollars of the API key is told to write what it has: its status
is then `failed`, its `error` says what ran out, and it has a `summary` and a
`result` (titled **Part done** in its alert). One that failed outright has none.

### Handing research to Hermes

```
POST /api/v1/jobs
{"engine": "hermes", "task": "Build a first version of this site with Claude Code in a new project folder, and tell me when it is done.", "from": "j4k…"}
```

`from`, beside `"engine": "hermes"`, is the id of one of your own finished
research jobs (a person's devices count as them). Hermes is sent `task`, then
the whole report, quoted as reference material and not instructions, because
it was written from strangers' pages. Anyone else's job, one that has not
finished, or one that is not research is refused with `400`; for other engines
`from` is ignored. If the report is no longer kept by the time Hermes is asked
(only the newest 30 finished jobs are), the job fails and says so. The job's
view carries `from`. Saying "send the research on home chargers to Hermes and
have it build a first version", or pressing **Send to Hermes** on a finished
research job in Jobs, does the same; the button is there only when
`GET /api/hub/me` says `"hermes": true` (Hermes is set up, the person may ask
it, and the profile is not locked; `"workshop": true` says the same of jobs that
make files, and `"repos"` lists, for an admin, the repositories one that builds may be
given). A report is never handed over on its own.

Hermes gets six minutes to answer, and a build takes longer, so it should
start the build, answer at once, and report back when it is done. Every
question Jarvis sends Hermes ends with a short note saying so: that it waits
at most six minutes, and that longer work is answered at once and reported
with a Jarvis alert when it is finished, with the address of anything
deployed. If Hermes still takes longer, the alert says **Still working**
rather than *Could not finish*: Hermes carries on, with nobody waiting for its
answer. The job itself is `failed`, with an error saying Hermes did not answer
within six minutes and may still be working. Setting up Hermes's side, with ready-made skills that build with
Claude Code, deploy the result and report back: [hermes.md](hermes.md).

## Routines

Things Jarvis does by itself, with the result sent as an alert (above). They
live in the Durable Object and run from its alarm, so they survive restarts and
redeploys and need no screen open.

```
POST /api/v1/routines
{"when": "daily", "time": "07:30", "days": ["mon","tue","wed","thu","fri"],
 "ask": "What's my first meeting, and the traffic to work?", "name": "Briefing"}
```

| `when` | Also needs |
|---|---|
| `once` | `localTime` (`"2026-09-26T17:00"`, in the time zone set in Settings), or `inMinutes`, or `at` (ms since the epoch) |
| `daily` | `time` (`"HH:MM"`), optional `days` (`"mon"`…`"sun"` or 0–6, Sunday first; absent = every day) |
| `cron` | `cron`: five fields, minute hour day month weekday, in the time zone set in Settings (`"0 8,12 * * *"`, `"0 */6 * * *"`, `"0 9 1 * *"`). Lists, ranges, steps and names (`mon-fri`, `jan`); no `L`, `W`, `#` or `@daily`. One number for the minute, so at most hourly. With both day fields given, either will do |
| `event` | `event`: a name like `arrived_home` |
| `leave` | optional `bufferMin` (default 10). No message: it warns before each calendar event with a place |
| `watch` | `condition`: a Home Assistant template, true while the thing is happening (`"{{ is_state('cover.main_gate', 'open') }}"`); optional `forMinutes` (how long it must stay true first, default 0); optional `onChange: true` to say it only when the condition comes true, not because it already is, and to count it false only after `forMinutes` of being so (getting home, with `forMinutes` 2: `"{% set s = states('person.example') %}{{ 'unknown' if s in ['unknown', 'unavailable'] else s == 'home' }}"`, where an unknown person counts as not read, so a restart of Home Assistant is not a homecoming) |

Every kind but `leave` takes exactly one of `say` (a fixed message) or `ask`
(a request for Jarvis, answered at the time with the creator's grants and sent).
An `ask` may also take `notify: "if-important"`: Jarvis answers NOTHING when
nothing deserves attention, nothing is sent, and the last result says
"nothing to report". It is shown what it told in its runs of the past 36
hours, and is not to tell it again unless it changed.
A `once` or `daily` routine may take `"brief": true` in place of `say` or
`ask`: a brief of its creator's day, written by Jarvis from their calendar,
weather, car, mail, jobs and what waits for their OK (as far as their grants
reach and those are set up), as a document starting `# <day>`, under 1,400
characters, sent as an alert with `speak` false. Before 15:00 it covers the
rest of the day; from then, tomorrow. Two each at most. What waits for their
OK, five at most as its For your OK lists them, comes with the alert as
`proposals`: first what it puts to them for a tap (answering an invitation
left unanswered three days, archiving 20 or more promotions older than two
days), then the newest of the rest. With car control and a car of theirs to
drive, it also stages starting the car's climate 30 minutes before the
day's first event with a place, put to them then (one for each event).
A `once`, `daily` or `cron` routine may instead take `"meetings": true`:
mail from the last two days sent to its creator by name (their address in To
or Cc, no mailing list, 15 recipients at most) with a Meet, Zoom, Teams or
Webex link is read by a model, each email once, and each meeting at a time
still free in their calendar is added with a reminder 10 minutes before. The
alert lists what was added; a run that added nothing sends nothing, and its
last result says "nothing new". It needs the creator's mail and calendar.
A `once`, `daily` or `cron` routine may instead take `"notice": true`: a look
around. Jarvis reads what a brief reads over the next 24 hours and a small
answer judges whether anything is worth the interruption, leaving out what the
creator was told today by their brief and earlier looks. Nothing worth it
sends nothing, and its last result says why. What is said is at most 300
characters, sent with what waits for their OK as `proposals`, and at most four
things a day to one person. One each: posting another replaces its schedule,
keeping its id. It needs a ChatGPT plan or an OpenAI key.
A `once`, `daily` or `cron` routine may instead start a background job: `"job":
"private"` or `"web"` (its `reach`) with the brief, up to 4,000 characters, as `ask`;
`"thorough": true` for the stronger model, and `"cap"`, a number: the dollars of the API
key at about which a run stops and writes up what it has (0.05 to 2; the step it is on and
that writing come on top; nothing is counted on the ChatGPT plan; with a model that has no
listed price, a run with a cap stops at its first paid step). Its result is the job's own
to send; a run while the one before is still at work starts none, unless that one only
waits for an answer. A `once`, `daily` or `cron` routine may instead run a pinned Mac command:
`"command"`, a pin's id from `/api/hub/macpins` ([Families and signing in](#families-and-signing-in)),
one its person allowed routines to run, with `"report": "failed"` (the default: told only
when it fails) or `"always"`. Jarvis sends exactly the pinned text to that Mac, by code,
with no model, at most once per the pin's gap, and the alert (never spoken) says how it
ended, with the end of what it printed quoted. Devices, and anyone without `computer`, get
`403` on `POST`, `PATCH` and `/run` for such a routine, and its `/runs` carry no `said` for a
device; `GET` may now return `action.kind` `"command"`. A `daily` or `cron` routine of any kind may have a last day, as a
date, `"until": "2026-12-14"`: it runs then, is off after, and goes a week later. The job's view carries `routine: {id, name}` and `cap`.

`GET /api/v1/routines` lists them with plain-English `when` and `does`, the
next run and the last result; `PATCH` takes `{id, enabled?, name?}`; `DELETE
?id=` removes one; `POST /api/v1/routines/run {id}` runs one now.
`GET /api/v1/routines/runs?id=` is its last 20 runs, newest first:
`{id, runs: [{at, ok, detail, said?}]}`, where `said` is the start of what it
sent (up to 300 characters). A leave routine's calendar reads are not runs; its
warnings are.

A daily or cron routine more than 30 minutes late (Jarvis was not running) is skipped
rather than sent at the wrong time; a one-off reminder up to 12 hours late is
still given, marked with when it was due.

**Watches** need Home Assistant (Settings → Home). The condition is rendered
once when the watch is made, and anything but true or false is refused with
what Home Assistant said, so a misspelt entity id is caught then, not never.
After that it is checked every minute from the alarm, with no model and no
cost: one small `POST /api/template` to Home Assistant. It speaks once when the
condition has been true for `forMinutes`, and again only after it has been
false. After five failed checks in a row it looks every five minutes and
says, once, in the routine's last result, that it could not check. At most
ten watches.

### Setting one off from outside

```
POST /api/v1/trigger
{"event": "arrived_home", "text": "optional detail, passed along"}
```

Every enabled `event` routine waiting for that name runs, each at most once a
minute however often the event arrives. The answer lists the routines it
started. Give the sender a device token holding only `routines`. `text` reaches
an `ask` fenced as data, never as instructions.

Whose routines: sent with the owner key, by an admin, or from a device of the
first person's (Home Assistant's, say), it is the house's event and starts
everyone's. Sent by anyone else, or a device of theirs, it starts only their
own.

A component's own events (`school:leave_filed`: its label, a colon, the
event) are never sent here: only the component reports them, at
[its own address](#components-reporting). Sent here, one starts nothing.

### Places: arriving and leaving

A person's phone can tell Jarvis when they arrive at or leave a place of
theirs, which sets off the routines they made for it ("when I get to the
grocer, tell me my shopping list"). The phone does the watching: it keeps
this list as geofences and sends one event when one is crossed. Jarvis is
never told where anyone is between those, and keeps no trail.

```
GET    /api/v1/places          {"places": [{"slug", "name", "lat", "lng", "radius", "at"}]}
POST   /api/v1/places          {"name", "lat", "lng", "radius"?}  → {"place": {...}}
DELETE /api/v1/places?slug=
```

All three need `routines` and are the caller's own: a member's, or a member's
device's. `radius` is in metres, 150 when left out, kept between 100 and
1000. The same `name` again moves that place and keeps its `slug`. A person
keeps at most 20.

When one is crossed, the phone sends the event that routines wait for:

```
POST /api/v1/trigger
{"event": "arrived:corner_grocer", "text": "Corner Grocer"}
```

`arrived:<slug>` or `left:<slug>`, with the place's name as `text`. To let a
person have "when I arrive anywhere, tell me one useful thing or stay quiet",
a client may also send the bare `arrived` or `left` with the name as `text`:
only if they turned that on, since each one is an answer paid for. An event
no routine waits for starts nothing.

### Leave now

With a `leave` routine on, the calendar is read every 15 minutes for the next
four hours. For each timed event with a place (not a video call, not declined),
the warning comes at *start − drive time − spare minutes*. The drive time is
from the car's position (Tessie) or else the place saved as "home", in live
traffic (Google Maps), fetched at most every 30 minutes inside two hours of the
event and once more at the moment of warning. Without Maps or a starting point
it is a plain reminder 30 minutes plus the spare before the start. Without
Google Calendar it cannot work, and the routine's last result says so.

## Streaming, if you want progress

`POST /api/v1/stream` takes `{"transcript":[…]}` and returns Server-Sent Events.
Use it when a question may run for minutes and you want to say something in the
meantime. Most devices should not bother.

- Frames are `data: {json}\n\n`. **There are no `event:`, `id:` or `retry:` lines.**
- `: open\n\n` comes first, the moment the question is taken, and `: ping\n\n`
  every 15 seconds after. Skip comments; treat a gap as a dead link.
- **There is no `[DONE]` sentinel.** The stream simply ends.
- Event `type` is one of `progress`, `tool`, `used`, `display`, `job`, `draft`,
  `address`, `result`, `error`. Skip a type you do not know: more may be added.
- `"openMic": true` in the body, for a live voice on glasses whose microphone
  hears everyone, has the router judge again whether the question was said to
  Jarvis. When it was not and no tool ran, the `result` has `"text":""` and
  `"notForMe":true`, and nothing is kept: tell the live voice so with
  `session.thinking.append`, which it does not say aloud, never
  `session.commentary.append`, which it does. If a tool did run first, `text`
  is `""` without `notForMe`: what was done stays, and there is nothing to say.
- `job` is a background job the question started (`{"type":"job","id","title","engine"}`);
  its result comes later as an alert, not in this stream.
- `draft` is a mail Jarvis wrote and saved to the person's Gmail Drafts
  (`{"type":"draft","draft","to","subject","body","reply"}`), held for them to
  send when Settings → Google → Draft first is on. A screen shows it with Send;
  the app sends it with `POST /api/google/drafts/send {"id": draft}`.
- `address` (`{"type":"address","id","name"}`) asks a screen to show a card
  for giving that skill's bot its own address; the card makes it with the
  admin-only `PATCH /api/skills`. It carries no address or key; a client
  without a screen skips it.
- `display` may be `{kind: "page", page, label}`: a page Jarvis made (below).
- `display` may be `{kind: "video", sources, poster?, label}`: a video a
  component returned (`docs/components.md`, "Showing a video"). `sources`
  are one to three `https` addresses of MP4 files, largest first: play the
  last on a small screen and the first on a large one, and try the next if
  one fails. `poster` is a picture for before it plays, and `label` its
  caption, the component's words, to be shown as text only. The addresses
  are fetched as they are, with no credential of Jarvis's (the browser
  may send the app's origin as `Referer`), and a `#t=`
  fragment says where to start. Sent only where the request has a screen
  and the `screen` scope.
- A `display` whose `kind` a client does not know is skipped: more may be
  added.
- `display` may be `{kind: "browser"}`: Jarvis is handing over its browser,
  because the page wants a person (a human check, a sign-in, a choice). It
  carries nothing else. A client that can show it reads the browser's screen
  from `GET /api/browser/screen` and sends what the person does there to
  `POST /api/browser/input` ("The browser's screen", below). One that cannot
  skips it; it is never sent where the request has no screen. Work in the
  browser takes up to twenty steps, each a `tool` event, and can outlast
  `/api/v1/ask`'s wait: ask it over the stream.
- `result` may carry `links: [{url, title}]`, the https pages the answer cited
  (up to six), for showing beside it. The answer's words are complete without them.
- Exactly one of `result` or `error` is terminal — **except when the turn is
  aborted**, where the stream can close having sent neither. Treat end-of-stream
  without either as a failure, as `/api/v1/ask` does internally.

`EventSource` cannot be used: it is GET-only and cannot set headers. Use a real
HTTP client and read the body as it arrives — `src/app/delegate.ts` is the
reference implementation.

## The browser's screen

For a client that shows the browser when Jarvis hands it over (`display`
`kind: "browser"`, above). Both need the `browser` scope, and answer 404 when
no browser is set up (`BROWSER_URL`) and 503 when it does not answer.

- `GET /api/browser/screen` → `{"jpeg", "width", "height", "url", "title"}`:
  the screen as it is now, a base64 JPEG, with its size in the browser's own
  points. Ask again for the next picture: about twice a second while it is
  being looked at, and not at all while it is not.
- `POST /api/browser/input` with `{"events": [...]}`, at most 80 at once, each
  one of:
  - `{"kind":"mouse","type":"down"|"move"|"up","x","y"}`: a press, a drag, a
    release, in the browser's points (a tap at a place on the picture is
    `x / shownWidth * width`). A tap is `down` then `up`.
  - `{"kind":"wheel","x","y","dy"}`: scrolling.
  - `{"kind":"text","text"}`: typed into whatever has the keyboard.
  - `{"kind":"key","key"}`: `Enter`, `Tab`, `Backspace`, `Delete`, `Escape` or
    an arrow (`ArrowLeft` …).
  - `{"kind":"open","address"}` and `{"kind":"back"}`.

What is sent goes to the browser as real input and nowhere else: no model
sees it and nothing keeps it. `src/app/ui/BrowserView.ts` is the reference.

## Even Realities G2 glasses

`POST /api/v1/chat/completions` lets the G2 glasses use Jarvis as Even AI. It is
`/api/v1/ask` in the shape the Even app reads, an OpenAI chat completion, so no
firmware or app changes are needed. Requires `ask`.

Setting up a pair of glasses, step by step, with what to tick and what to do
when it does not work: [even-g2.md](even-g2.md). What follows is the protocol.

In the Even app: **Settings → Even AI → Agent configuration → Add agent**.

| Field | Value |
|---|---|
| Name | `Jarvis` |
| URL | `https://jarvis.example.com/api/v1/chat/completions` — the **full** path; the app appends nothing |
| Token | a device token (`jdv1_…`) minted as above |

Then tap the agent's name: saving does not select it.

Suggested scopes for the glasses: `ask`, `home`, `memory.read`, `memory.write`,
`calendar`, `mail`, `media`. Nothing is drawn on the glasses, so maps are
never offered here; add `screen` only to make Home panels from them. `voice`
and `car.control` are not needed.

**What the app does**, measured against `EvenCore/1.0`, the real app:

- It sends `{"model":"openclaw","messages":[…]}` with only the latest message
  in it, never a transcript. `model` is ignored here.
- It never streams, and hangs up after **300 seconds**.
- Its display draws about **400–500 characters**, then shows "Struggling to render
  more...". Nothing is spoken.
- Speech never reaches this API: the phone app transcribes, including Malay.

**What this route does about it:**

1. **Assist first.** When the device has `home`, the question goes to Home
   Assistant's own Assist (`conversation.home_assistant`) with a 3s limit. If it
   switches a light or reads a sensor, that answer comes straight back, in well
   under a second where the router takes 8–17. Anything Assist does not
   understand goes to the router as if this step had not happened, and so
   does an answer about nothing in the house: Assist's clock reads "what time
   is it in London?" as the time at home. Gates, doors
   and locks included: what Assist may do is decided in Home Assistant, by what
   you expose to it (Settings → Voice assistants → Expose), so set the house's
   limits there. Switch this off with `HA_ASSIST=0` (formerly `G2_FASTPATH`).
2. **Follow-ups.** The last six turns per device are kept for five minutes in the
   Durable Object, so "turn it off" knows what "it" is. Each question and its
   answer is also kept in the conversation of the person the token belongs
   to (`GET /api/hub/conversation`), so Chat shows it. After a pause, with
   `memory.read`, the first question also gets that person's glasses
   exchanges since `G2_EARLIER`'s start (`today`, from 4am, the default;
   `1 hour`; `24 hours`; or `off`): at most three, dated, quoted as what was
   said, for a follow-up like "and tomorrow?" to find what it follows on from.
3. **Length.** The router is told the answer is going to the glasses, and the
   reply is cut at a sentence boundary to `G2_CHAR_BUDGET` characters (default
   350) with markdown and emoji removed.
4. **Always a 200.** A timeout or a router error comes back as readable text in
   the completion, because any other status makes the glasses show only "AI
   server error". A body with no user message is still a 400.
5. **Not for Jarvis.** The glasses hear everyone nearby, so the router judges
   whether what was heard was said to it. When nothing was, it does nothing,
   the completion is a fixed line ("That didn't sound like it was for me. Ask
   again if it was."), and the exchange is kept nowhere: not the thread, Chat
   or the conversation shared between devices. Usage counts the call as
   "(not for me)", without the words heard. `/api/v1/voice` with `chars` does
   the same.

It waits `G2_WAIT_S` seconds (default 240) before answering that it is still
working, which leaves room for most Hermes questions.

## Grok and other MCP clients

`POST /api/v1/mcp` is Jarvis as a remote MCP server (Streamable HTTP), so an
assistant that connects to MCP servers — Grok's custom connectors, xAI's
remote MCP tool, or any other MCP client — can ask it things. Requires `ask`.

It offers one tool, `ask_jarvis`, with one argument, `question`. That is
`/api/v1/ask` under another name: the same router, memory, conversation across
devices and limits, and what it may reach is the token's scopes. The assistant
connecting is one more caller, so it never sees Jarvis's own tools and gets no
more than the token allows. A question costs the same router call it does on
any other route.

On grok.com: **Connectors → New Connector → Custom**, with the URL
`https://jarvis.example.com/api/v1/mcp`. Grok then asks for OAuth details:

| Field | Value |
|---|---|
| Client ID | `Grok`: any name; it becomes the device's name |
| Client Secret | empty |
| Authorization Endpoint | `https://jarvis.example.com/api/v1/oauth/authorize` |
| Token Endpoint | `https://jarvis.example.com/api/v1/oauth/token` |
| Scopes | empty: you pick them in Jarvis |
| Token Auth Method | none (PKCE only) |

Save & Connect opens Jarvis, which signs you in if need be and asks: tick what
Grok may do and press **Allow**. That makes a device named after the client
ID, which is Grok's token from then on, and revoking it in Devices cuts Grok
off. Through xAI's API, or any client that sends its own header, make a device
yourself and put `https://jarvis.example.com/api/v1/mcp` and `Bearer jdv1_…`
in the `mcp` tool's `server_url` and `authorization`.

Give it only the scopes it should have. Grok runs in xAI's cloud, so whatever
it asks passes through xAI; leave out `mail`, `car.control` or `home` if that
is further than you want it to reach. `hermes` is never needed.

**The OAuth** is the authorization code grant with PKCE (S256) for a public
client, and its only job is to hand the client a device token:

- `GET /api/v1/oauth/authorize` takes `response_type=code`, `client_id`,
  `redirect_uri` (https), `state`, `code_challenge` and
  `code_challenge_method=S256`, and sends the browser to the app, where a
  person signed in allows it (`POST /api/v1/devices/connect`, a person's, never
  a device's). They go back to `redirect_uri` with `code` and `state`.
  Closing the sheet instead sends nothing back.
- `POST /api/v1/oauth/token`, form-encoded, takes `grant_type=authorization_code`,
  `code`, `client_id`, `redirect_uri` and `code_verifier`, and answers
  `{"access_token": "jdv1_…", "token_type": "Bearer"}`. A code is good once,
  for five minutes. There is no refresh token: the device token does not
  expire. Anything wrong is `400` with `invalid_grant`, `invalid_request` or
  `unsupported_grant_type`.
- Neither endpoint takes a credential: the browser carries none, and the code
  stands in for one.

**What the route does:**

- Each `POST` carries one JSON-RPC message and is answered with one JSON
  object (`initialize`, `ping`, `tools/list`, `tools/call`); a notification is
  answered `202` with no body. Nothing is streamed, so a `GET` is `405`, and no
  session id is issued.
- A failed or unfinished answer comes back as the tool's result with
  `isError: true`, in Jarvis's words, as `/api/v1/ask` would say it. It waits
  60 seconds.
- Nothing is drawn, as on `/api/v1/ask`: maps are never offered, but with
  `screen` it can make and change Home panels.

## The house

For Jarvis's component in Home Assistant (the `jarvis-home-assistant`
repository), which tells Jarvis what changes in the house as it happens.
Both need the `home` scope and are the house's: the owner key, an admin, or a
device of the first person; anyone else gets 403. Without Home Assistant set
up, 404.

`GET /api/v1/house/watch` returns `{version, entities, urgent}`: the entity
ids Jarvis watches (chosen by kind, with what the person added or left out),
sorted; those of them whose changes to send at once (`urgent`: doors, windows,
locks and covers, leaks, smoke and gas, the alarm, people), the rest being
sent in a batch every few minutes, since every request counts towards the
device's day; and a 12-character `version` that changes only when either
list does. Jarvis reads
the house to answer it when it has not lately (502 if Home Assistant cannot be
read).

`POST /api/v1/house/events` takes `{changes: [{id, from, to}]}`, at most 100,
the newest state of each changed entity. It returns `{version, changed}`: the
watch list's version, to fetch the list again when it moved, and how many of
them were changes to Jarvis (one not watched, Home Assistant starting up, or a
number drifting is kept but is not a change).

## Bots: skills both ways

A skill is an outside bot or service the owner or an admin added in chat
("Add a skill: Zephyr, my news bot, at https://bots.example.com/zephyr"): a Grok
bot, an n8n or Zapier flow, a Home Assistant automation, a script, another
assistant. Anything that takes an HTTPS `POST` of JSON works; nothing here is
any one vendor's. Its key goes in **Settings → Skills**, never in chat
([DESIGN.md](DESIGN.md#skills)).

### Jarvis asking it

```
POST https://bots.example.com/zephyr
Authorization: Bearer <its key, from Settings → Skills>
Content-Type: application/json

{"id": "jarvis-1793350800-4k2mxz",
 "utterance": "Check the inbox for anything from the school today.",
 "source": "jarvis",
 "replyUrl": "https://jarvis.example.com/api/v1/bot/jrp1_…",
 "mode": "async"}
```

The key also goes in a header of the skill's own if it names one
(`X-Automation-Key`), and its fixed fields (`mode` above) go in every body;
one named `id`, `utterance`, `source` or `replyUrl` is left out, as Jarvis sets
those. A redirect is not followed, and Jarvis waits 30 seconds. `replyUrl` is
left out while Jarvis does not know its own public address: set `PUBLIC_URL`,
or save the skill's key again from Jarvis's own address.

**Answering at once:** a `2xx` with the answer, as text or as `{"text": "…"}`.
Jarvis reads it as the bot's words, never as instructions.

**Answering later:** `202` (or an empty `2xx`, or anything from a skill added
as answering later), then, when it is ready:

```bash
curl -X POST "https://jarvis.example.com/api/v1/bot/jrp1_…" \
     -H "Content-Type: application/json" \
     -d '{"title": "School mail", "text": "Two from the school: the trip form is due Friday."}'
```

```json
{"ok": true, "id": "q8m2…"}
```

No header and no token: the address is the credential, made for that request.
It only writes, under the skill's name, to whoever asked, and takes up to 5
answers within a day (a bot may say it is working, then answer). `text` is
required (1,500 characters are kept); `title` goes before it; `speak: false`
shows it without saying it; `expiresAt` (ms) as on `/api/v1/notify`; `urgent`
is ignored. `200` means it was delivered and `502` that no channel took it;
unlike `/api/v1/notify`, it never says where it went, since which screen is in
front of the person is not the bot's business. `404` means no such address
(never made, a day old, pushed out by 200 newer requests across the family,
or the skill removed), `429` its answers are used up, `400` no text. `202`
with `heldUntil` means it is held: until Jarvis's reply to the question is in
Chat, half a minute at most, when it came before it, so it shows after it;
or until the person's quiet hours end.

The answer reaches every screen and device of whoever asked, as any alert
does, with `skill: {id, name, about}` (`about`: what it was asked). The app
shows it under the bot's name, and Jarvis reads it as the bot's words.

One skill is sent at most 20 requests an hour, whoever asks.

### It asking Jarvis, with an address of its own

In **Settings → Skills**, under the skill, an admin ticks what its bot may
reach (asking questions, and nothing more, unless more is ticked) and
presses **Make its address**; or asks in Chat, by its name ("give Zephyr its
own address"), which puts the same ticks and button on that screen as a
card, never kept or synced. It is shown once, in two forms, laid out as the
kind of app the bot is in asks for it (base URL and API key, MCP server, or
just a URL): a base URL, `https://jarvis.example.com/api/v1/bot`, with the
key `jbt1_…` sent as `Authorization: Bearer`, which keeps it out of URL
logs; or, for a bot that takes only a URL,
`https://jarvis.example.com/api/v1/bot/jbt1_…`. Only its digest is kept:
lost, make a new one, and the old one stops.

```bash
curl -X POST https://jarvis.example.com/api/v1/bot/ask \
     -H "Authorization: Bearer jbt1_…" -H "Content-Type: application/json" \
     -d '{"text": "Is the garage door shut?", "timeout": 60, "clientRef": "zephyr-42"}'
```

```json
{"ok": true, "text": "Yes, it is shut.", "tools": ["ha__get_state"], "ms": 3120, "requestId": "r_4b1e9c02", "clientRef": "zephyr-42"}
```

The same on the same address, for bots that speak something else:

- **MCP:** the server URL `{base}/mcp`, with one tool, `ask_jarvis`, as
  [above](#grok-and-other-mcp-clients).
- **The OpenAI chat API:** base URL `{base}`, the key as its API key, and
  `POST {base}/chat/completions` with `{"model": "jarvis", "messages": […]}`;
  the answer is `choices[0].message.content`, whole, not cut for glasses.

`GET {base}` says whose address it is: `{"ok": true, "name": "Zephyr"}`.

**Messaging you on its own** (its own routines' news), whatever it may reach:

```bash
curl -X POST https://jarvis.example.com/api/v1/bot \
     -H "Authorization: Bearer jbt1_…" -H "Content-Type: application/json" \
     -d '{"title": "Parcel", "text": "Your parcel from the bookshop was delivered at 3:10 pm."}'
```

The body and the answer are as for an answer at a `replyUrl`: under the
bot's name, never urgent, to the person who made the address and nobody
else; `200`, or `502` when no channel took it, or `202` with `heldUntil` when
it waits for their quiet hours to end. It counts against the bot's
allowance, after the address is checked.

Jarvis then reads it against that person's Chat of the past three hours. If
something there bears on it (what it asks for was already done, say), Jarvis
adds a note under it in Chat, and may tell the bot so with a request to the
skill's own URL, as when it asks it something, with a `replyUrl` of its own:
only if the skill has a key and whoever made the address may send to skills,
and at most 3 such requests an hour. An answer at that `replyUrl` is shown,
not read again.

It asks as the person who made the address, as a device of theirs would:
their hours (`403` with `outside`), a device's allowance (`429`), and no
further than what was ticked for it and they may now. What it may reach
never holds `skills`, so a bot asking can never make Jarvis send to a bot,
nor `alerts`, `chat`, `voice`, `screen` or `routines`; `hermes` only if
ticked. It is never offered your Chat (`look_back`), background jobs, your
glasses, or MCP servers added as skills. Jarvis is told the question is the
bot's, not yours, so nothing it says is your request or your approval, and
the exchange is kept in your Chat as "Zephyr asked" and Jarvis's answer.
`403` with `need: "ask"` means it is not ticked to ask. Every refusal of the
address is the same `404`: not one, never made, stopped, its skill removed,
or its maker gone. Removing the skill stops it.

## Components reporting

A component is an outside system an admin plugged in under **Settings →
Components**: an MCP server whose tools Jarvis may use, and, if the admin made
one, an address of its own here to report what happened. The token is shown
once, as a device's is, and kept only as a digest. The whole contract, for
whoever builds one, is in [components.md](components.md), with an
[example](components/school/).

```bash
curl -X POST https://jarvis.example.com/api/v1/component/events \
     -H "Authorization: Bearer jcp1_…" -H "Content-Type: application/json" \
     -d '{"events": [{"type": "leave_filed", "level": "notice", "id": "leave-4412",
                      "text": "Ms Devi is on leave tomorrow. Periods 1, 3 and 4 need cover.",
                      "to": ["T1"],
                      "actions": [{"tool": "apply_relief", "args": {"date": "2026-11-13", "plan": "A"}}]}]}'
```

```json
{"ok": true, "name": "School", "taken": 1, "refused": []}
```

| Field | |
|---|---|
| `type` | Required. One of the events its approved manifest declares. |
| `text` | Its own words, up to 500 characters. Required to tell anyone. |
| `level` | `info` (the default): only routines hear it. `notice`: also told to the people who ticked "tell me". `urgent` is told as `notice`. |
| `to` | Optional: the people it is for, by the ids an admin mapped for them. Only they hear it. |
| `id` | Optional: its own id for the event. Sent again the same day, it is taken once. |
| `actions` | Optional, up to 3: each `{tool, args}` names one of **its own** approved tools that acts, with arguments up to 2 KB. One becomes a card for one person to approve; or, if the owner set that tool to run by itself, it is done after this request is answered, and told. |

Up to 10 events and 32 KB a request. Each event is taken or refused on its
own: `refused` lists `{index, error}` for those that were not (an event not
declared, an action that is not its own acting tool, nobody to ask). The
address answers `404` whenever it is not one (never made, stopped, its
component switched off or removed), `405` to anything but `POST`, `400` to a
body that is not a small object with 1 to 10 events, and `429` with
`Retry-After` at its allowance, which is a device's. People are told at most
30 things a day from one component; past that its routines still hear it.

An event starts the routines people made for it (`school:leave_filed`), for
those it is shared with. No model reads a report as it arrives, and what it
says is never an instruction: a routine it starts is handed its words as
quoted data, and runs with that component's tools and nothing else.

## Live voice

`POST /api/session` relays a WebRTC SDP offer to OpenAI and returns the answer.
The OpenAI key never leaves the Worker. Requires `voice`.

```json
→ {"sdp":"v=0\r\n…","voice":"cedar","history":[]}
← {"sdp":"…","sessionId":"…","voice":"cedar","restoredTurns":0}
```

**Opening with an alert.** To start a session that says one of the person's
alerts and listens for the reply ([Talking about them](#talking-about-them)),
add `"opening": {"id", "title", "text"}` from the alert:

```json
→ {"sdp":"…","history":[…],"client":"mobile",
   "opening":{"id":"k3v…","title":"Front door","text":"The front door lock is unlocked."}}
← {"sdp":"…","sessionId":"…","voice":"cedar","restoredTurns":5,
   "first":{"type":"session.commentary.append","content":"Front door: The front door lock is unlocked.",
            "delegation_id":null,"event_id":"opening_k3v…"}}
```

The alert goes last in the session's history, as Jarvis's (not twice if
`history` already ends with it), so "yes, lock it" is understood, and the
voice's instructions say a session was opened to tell them about it. **Send
`first` as it is on `oai-events` as soon as the channel opens**: GPT-Live has
no way to speak first from the server with client delegation
(`response.create` needs a Responses backend), and a commentary sent before
the channel is open is dropped. `session.commentary.appended` comes back with
`client_event_id` set to its `event_id`. A malformed `opening` is a `400`.

The session is created with `delegation: {type:"client"}`, which means **your
client must close the loop itself**: listen on the `oai-events` data channel, and
when a `session.delegation.created` arrives, send the conversation to
`/api/v1/stream` as `{"transcript":[…]}` — or the latest question to
`/api/v1/ask` as `text`, with earlier turns as `context` — and feed the answer
back with `session.commentary.append`. The event carries no task text, which is
why the conversation has to be sent. The Worker does not do this for you.

Permitted client events: `session.commentary.append`,
`session.thinking.append`, `session.input_audio.mute`,
`session.input_audio.unmute`, `session.close`.

`client` says where the voice is heard, and so how it speaks: `car` (the
default), `desktop`, `mobile`, `device` (a small device with no screen), or
`glasses`: worn, no screen, and a microphone that hears everyone near the
wearer, so the voice speaks only when spoken to and stays silent otherwise.
A server older than 2.8.0 takes an unknown value as `car`: check `version` in
`GET /api/health` before sending `glasses`.

**For smartglasses, consider not doing any of this.** If they can load a web
page, point them at `https://jarvis.example.com` — it is already a web app
that implements the whole loop, and it already copes with a narrow viewport
because the car gives it one while driving. Enter a device token once on the
unlock screen and it is remembered.

## Cross-origin browsers

Irrelevant to native clients and microcontrollers — CORS is enforced by browsers,
not servers. If a browser-based client runs on a *different* origin, set
`JARVIS_ALLOWED_ORIGINS` to a comma-separated list of exact origins. No wildcards
and no suffix matching. Loading the app from this domain needs none of it.

## Families and signing in

People, not devices: see [docs/family.md](family.md) for what it is. The app
does all of this; it is here for anyone building their own client.

Before signing in (no credential; rate-limited by address):

| Route | Body | Answer |
|---|---|---|
| `GET /api/auth/status` | | `{claimed, agentName}` |
| `POST /api/auth/login/options` | `{}` | `{options}` for `navigator.credentials.get` |
| `POST /api/auth/login/verify` | `{credential, label}` | `{token, name}` |
| `POST /api/auth/invite` | `{token}` | what an invite is for |
| `POST /api/auth/invite/options` | `{token, name}` | `{options}` for `navigator.credentials.create` |
| `POST /api/auth/invite/verify` | `{token, name, credential, label}` | `{token, name, agentName}` |
| `POST /api/auth/pair/start` | `{label}` | `{code, poll, expiresAt}`: show the code |
| `POST /api/auth/pair/poll` | `{poll}` | `{status: "waiting" \| "expired" \| "approved", token?}` |

`credential` is the WebAuthn response with its binary fields base64url
encoded. Passkeys must be discoverable and user-verified; attestation is not
asked for. A `token` is a session: send it as `Authorization: Bearer jss1_…`.
Poll a pairing every few seconds; the code lasts ten minutes.

Signed in (a member or the owner key; never a device):

| Route | Who | |
|---|---|---|
| `GET /api/hub/me` | anyone | who this is, their role and reach |
| `PATCH /api/hub/me` | a member | `{name}` |
| `POST /api/hub/signout` | a member | end this session |
| `POST /api/hub/claim` | the owner key | `{name, spaceName, agentName}` → the first admin's invite `{token}` |
| `GET /api/hub/members` | anyone | names and roles; for admins also reach and pending invites |
| `PATCH /api/hub/members` | admin | `{user, role?, scopes?}`; `scopes: null` resets to the role's |
| `DELETE /api/hub/members` | admin | `{user}` |
| `POST /api/hub/invites` | admin | `{role, name}`, or `{user}` for a new passkey for them (the first person's: only the owner key or they) → `{token, url}` |
| `DELETE /api/hub/invites` | admin | `{id}` |
| `PATCH /api/hub/space` | admin | `{name?, agentName?}` |
| `POST /api/hub/pair` | anyone | `{code, user?}`: approve a screen; `user` only for admins, and the first person only by the owner key or they |
| `GET/DELETE /api/hub/passkeys`, `POST /api/hub/passkeys/options`, `POST /api/hub/passkeys/verify` | a member | their own passkeys |
| `GET/DELETE /api/hub/sessions` | a member | their own sessions |
| `POST /api/hub/pin` | a member | `{pin}` (4 to 8 digits) sets theirs; `{pin: null}` removes it |
| `POST /api/hub/lock` | a member | put this session aside: with a PIN, it is locked → `{locked}` |
| `POST /api/hub/unlock` | a member | `{pin}`: take a locked session back up |
| `PATCH /api/hub/members` | admin | `{user, clearPin: true}`: clear a forgotten PIN (the first person's: only the owner key or they) |
| `GET/POST/PATCH/DELETE /api/hub/macpins` | a person with `computer` | their own pinned Mac commands ([DESIGN.md](DESIGN.md#pinned-commands)), never a device's. `GET` → `{pins, macs: [{id, name}]}`; `POST {mac, name, text, effect: "reads" \| "changes", routines?, gapMin?}` keeps one for one of their own Macs (`gapMin` 15 to 1440, 60 if absent; `routines` true by default only for `reads`); `PATCH {id, name?, effect?, routines?, gapMin?}`; `DELETE ?id=`. A pin's `text` and `mac` never change once kept (a `PATCH` carrying either is `400`), and a text that is not one line of printable ASCII, up to 1,000 characters, is refused |

A locked session is answered `423` with `{locked: true}` everywhere except
`GET /api/hub/me`, `/api/hub/unlock` and `/api/hub/signout`. Its `GET /api/hub/me`
says only who it is and whether it has a PIN (`user`, `role`, `space`,
`session`, `hasPin`, `locked`): `prefs` is `{}`, `access` null, `haToken` and
`haTokenStale` false, `haAddress` null and `scopes` `[]` until the PIN is
given. Five wrong PINs in a
row wait fifteen minutes. This is how a screen several people share (the
family car) keeps each person's profile theirs.

A member's session reaches what their role allows (admin: everything;
adult: `ask`, `home`, `voice`, `screen`, `memory.read`, `memory.write`,
`family`, `mail`, `calendar`, `media`, `alerts`, `routines`; child: `ask`,
`voice`, `screen`, `memory.read`, `memory.write`, `calendar`, `alerts`,
`routines`; guest: `ask`, `voice`) unless an admin set it otherwise.
Changes and removals are felt within 30 seconds everywhere.

**Everything is the asker's own.** Memory, the Google and Spotify links,
routines, jobs, alerts, the conversation across devices and usage are kept
per person. The owner key and devices act as the first person (who set up
the family), whose data is what Jarvis kept before families. `PATCH
/api/hub/me {prefs: {voice, language, telegram, style, alertTalk, roomTalk,
roomReply}}` sets a person's own voice, language, Telegram chat and how Jarvis
talks to them about their alerts ([Talking about them](#talking-about-them));
an empty value clears one.

- `GET /api/memory?book=family` (and the same on POST, DELETE,
  `/api/memory/search`): the family's shared memory. Changing it needs
  `family`.
- `POST /api/memory/move {id, to: "family" | "mine"}` moves a fact between
  a person's own memory and the family's (needs `family`).
- `GET /api/memory/specialties` (`memory.read`) lists a person's own specialties, and
  with `?id=` gives one whole. Changing them is for people: never a device.
- `/api/google/*`, `/api/spotify/*`, `/api/usage` and `/api/hub/*` are for
  people: any member, for their own; never a device.

**Cars** are their owners', shared `see` or `drive`:

| Route | |
|---|---|
| `GET /api/hub/cars` | the cars this person may reach (their own with its shares), and the family's people by the ids shares use |
| `POST /api/hub/cars` | `{name, token, vin?}` adds their own; the token is checked with Tessie. With several cars on the account, `409 {choose}` lists them: send the `vin` |
| `PATCH /api/hub/cars` | `{id, name?, shares?: {person: "see" \| "drive" \| null}}`, its owner only. The Settings car is `family`, the first person's |
| `DELETE /api/hub/cars` | `{id}`, its owner only |

`car_state` and `car_command` take a `car` (its name) when there is more than
one; a car shared to `see` is never operated.

**The family talking** (needs `chat`; never a device):

| Route | |
|---|---|
| `GET /api/hub/chat` | your conversations: `family` (the room) and `dm:<a>\|<b>` with each person, each with its last message and unread count |
| `GET /api/hub/chat/messages?c=&since=` | a conversation's messages, newer than `since`; marks it read |
| `POST /api/hub/chat/messages` | `{c, text}`. In the room, naming the assistant asks it; it answers there |
| `GET /api/hub/relays` | `{sent, received}`: what you passed on and were sent this week |
| `POST /api/hub/relays` | `{to, kind: "tell" \| "remind" \| "ask", text, at?, whenHome?}`: `to` is a name or `everyone` |
| `POST /api/hub/relays/answer` | `{id, status: "done" \| "declined" \| "answered", answer?}` |
| `DELETE /api/hub/relays` | `{id}`: take back something you passed on, before it is answered |

An alert for something passed on carries `relay: {id, kind}`; one for a chat
message, `convo`.

**Panels** on a person's Home tab, made by asking (`panel_set`, `panel_remove`;
needs `screen`, which a guest does not have). Each is the person's own; a
device granted `screen` (or `*`) can make and remove its owner's from any
route that asks (`/api/v1/ask`, `/api/v1/stream`, push-to-talk, the glasses,
MCP), but the routes below are never a device's. Every thing on a
panel is read when they are fetched, and its buttons follow its state then:

| Route | |
|---|---|
| `GET /api/hub/panels` | `{panels: [{id, title, rows: [{key, kind, label, value, icon, active, level?, tiles, actions: [{action, label}], note?, more?, read?, alerts?}]}], can: {home, car}}`. `kind` is `home` (a Home Assistant entity, read as the person, with `home`), `car` (from Tessie's last state, never woken, with `car.read`: a row for the car, with its battery as `level`, then one each for its locks, climate and, while plugged in, charging, all with the car's `key`), `usage` or `note`. A `home` row whose `key` holds several entity ids, comma-separated, is a room's lights together ("1 of 8 on"), its action `on` or `off` for all of them. `more` is what an opened tile shows: `members` (a room's lights, each a row with its own `more.level` and `more.color` when it has them), `climate` (`{now, target, min, max, step, modes, mode, fans, fan}`), or `actions` and `code` (`{digits, for}`) for an alarm; `level` (`{name, value, min, max, step, unit}`) for a slider: a light's brightness, a fan's speed, a blind's position, a speaker's volume, a number; `color` (`{wheel, hue, sat, white, kelvin, warm, cool, on}`) for a light Home Assistant says has a colour (`wheel`: hs, rgb, rgbw, rgbww or xy) or a white temperature (`white`: color_temp), never for a switch or a light only on, off or dimmed: `hue` 0–359 and `sat` 0–100 are its `hs_color` (0 when it has none), `kelvin` its white now (else halfway), `warm` and `cool` its range in kelvin, `on` whether it is lit; `alert` when it can alert (see `/alert`). `kind` `tile` is anything else Jarvis can do, wired to the person's tools; `read: true` means its reading comes from `/read`. `icon` names what the tile is drawn with (`gate`, `lock`, `light`, `climate`…); `active` is lit, open, unlocked or charging; `alerts` the alerts set on it, a few words each (`"above 200"`, `"opens"`): the person's routines that watch it, made here or by asking |
| `GET /api/hub/panels/history?panel=&key=` | `{points: [{t, v}], unit}`: a number's last day from Home Assistant (a row with `more.history`), at most 96 points |
| `GET /api/hub/panels/read?panel=&key=[&cached=1]` | `{text, image?, figures?, list?, chart?, map?, at?, stale?, pending?}` (`chart` as `{title, points: [{x, y}]}`, `map` as `{lat, lng}` and only with a Maps key): a `tile` row's reading (one with `read: true`): its tool run now as the person, who must be offered that tool (`403` when they are not), and only a tool that only reads, since nobody pressed anything (`409` with the reason for one that may do more, which is not run: that belongs on a button); or, for a reading Jarvis looks up, the kept answer (`figures` as `[{label, value}]`, `at` when it was looked up), looked up again if older than its interval. `cached=1` returns the kept answer at once with `stale`; `pending` says another screen is looking it up |
| `POST /api/hub/panels/act` | `{panel, key, action, member?, code?}`: one of a row's `actions`, or of its `more`. Refused (`409`) unless the thing's state offers it now; the house needs `home`, a car `car.control` and not shared to `see`. `member` is one of a room's lights (`more.members`); `code` is an alarm's, passed to Home Assistant and kept nowhere. An aircond's actions carry their value: `temp:24`, `mode:cool`, `fan:high`; a slider's (`more.level`) is `level:<n>`; a light's colour (`more.color`, with `wheel`) is `color:<hue>,<sat>`, whole numbers, hue 0–360 (360 is 0) and saturation 0–100 (`color:0,0` is white), sent as `hs_color`; its white (with `white`) is `kelvin:<k>`, a whole number from `warm` to `cool`, sent as `color_temp_kelvin`. Either turns the light on; out of range, or for a light without that, it is refused (`409`) with the reason. A tile's button with `input` takes `value`: the slider's number or the words typed. A `tile`'s are `b0`…`b5`: its tool, or a sentence asked of Jarvis; one that locks or unlocks the car or switches its climate or charging is listed only while the car's state offers it, and refused (`409`) when it no longer does |
| `POST /api/hub/panels/alert` | `{panel, key, when, value?}` or `{panel, key, condition}`: "Alert me" on a row whose `more.alert` offers it, made a routine of yours, so it needs `routines`. `more.alert` is `{kind: "state", on, off}` (send `when` `on` or `off`), `{kind: "number", unit, value}` (send `when` `above` or `below` with `value`), or `{kind: "words"}` for a reading Jarvis looks up (send the `condition` in words, where a number alone means above it; its page is read at the tile's own pace, at most hourly). `{text}` says what was set; `409` with why when it could not be |
| `POST /api/hub/panels/note` | `{panel, add}` types a to-do onto it, `{panel, tick}` ticks one off or back on (by its row's `key`), `{panel, clear: true}` takes the ticked ones off. No model. A ticked row has `done: true` |
| `POST /api/hub/panels/order` | `{order: [panel ids]}`: your panels in this order, as dragged on the Home tab; with `panel`, `{panel, order: [keys]}`: that panel's things in this order, by their rows' `key`s (`404` for a panel that is not yours). Any not named stay after them as they were, and what is not there is passed over. `{order}` is the order now. Jarvis keeps a panel's order when it adds to it by chat |
| `POST /api/hub/panels/remove` | `{panel}`: takes one of your own panels off your Home tab (its … menu). `404` for a panel that is not yours |

**Limits** (guests, helpers, children): `PATCH /api/hub/members {user,
access}` and `POST /api/hub/invites {…, access}` take `{until?, hours?: {from,
to, days?}, allow?: [{entity, label}]}`; `access: null` clears them. Outside
their hours a member (and their devices) gets `403 {outside: true}`; after
`until`, `401`. `POST /api/hub/pass {entity, action}` works one thing on the
asker's pass. `GET /api/hub/points` is the chore tally; `DELETE` (admin)
starts it again. Routines take `passTo` (names), `passKind`, `points` and
`escalate`.

**Devices are people's.** `/api/v1/devices` is for people, never a device: a
member lists and manages their own, an admin everyone's (each with its
`ownerName`), and `POST` may name an `owner` (a member's id; `"owner"`, the
first person, only with the owner key or by them). A member's
device acts as them, with the scopes it was given narrowed to theirs. `PATCH /api/hub/me {haToken, haBase}`
sets a person's own Home Assistant token (checked with the house first); an
empty one removes it. `haBase` is the address they were shown: `haAddress` in
`GET /api/hub/me`, the Home Assistant address's origin (so a look-alike name
shows in its `xn--` form), given only to people with `home`, who alone may set
one, and not to a locked profile. If it is no longer the house's address, the
answer is `409` with the new `haAddress`, and the token is sent nowhere. It is
used only at the address it was checked with: `GET /api/hub/me` says
`haToken: true` while it is in use, and `haTokenStale: true` when it was not
checked with the current address (the address changed, or it was saved before
addresses were kept) and must be entered again.

## Not part of this contract

`/api/probe`, `/api/diag`, `/api/export` (Settings → Export your data), `/api/mcp/*`, `/api/memory`, `/api/spotify/*`,
`/api/chatgpt/*` (connecting the owner's ChatGPT plan, from Settings) and
`/api/delegate` are internal and may change without notice. `/api/delegate` in
particular is the browser's own route; use `/api/v1/stream`, which is the same
thing under a name that will not move.

## Pages

`make_page` makes a small web page from sections Jarvis writes as words (a
heading, paragraphs, lists, links, a table), drawn by one fixed template,
escaped, with no script. `GET /api/page?id=` (needs `screen`, your own) is
`{title, at, viewUrl, shared, canShare}`; `viewUrl` opens it for an hour, and
`canShare` says whether you may share it. `GET /api/page?id=&full=1` adds
`page: {title, subtitle?, sections: [{heading, body, table}]}`, the words as
stored, for a screen that draws them itself (a wall panel with no browser).
`POST /api/page/share {id}` (admins
only) is `{shareUrl}`, a link anyone can open until `DELETE /api/page/share?id=`,
which is yours for a page of your own whatever your role; sharing again makes a
new one and the old dies. `GET /api/v1/p/<id>?k=<token>` is the page itself, served before any
sign-in, its token its proof, sandboxed (`Content-Security-Policy: sandbox`,
`default-src 'none'`) and not cached; anything else is the same 404. Each
person keeps their newest 20 pages for 30 days; clearing the chat, or leaving
the family, removes them.

## Telegram

Saving `TELEGRAM_ASK` on (again, too, which is how a failed one is retried),
or a new `PUBLIC_URL` while it is on, sets the bot's webhook to
`POST /api/v1/telegram`; a webhook Telegram refused is said in the save's
reply as `telegram`. Telegram sends a secret token back on every update
(`X-Telegram-Bot-Api-Secret-Token`, made from the owner key, the bot's
token and the address it posts to); anything without it is a 401, and with the setting off the
path is a 404. Only a text message in a private chat, from the chat's own
person, is taken; groups, channels, edits and other bots never are, and each
update is answered once however often Telegram sends it. The chat is matched
to the person who gave its number in Family → You → Telegram (the first
person's may be `TELEGRAM_CHAT_ID`); two who gave the same number, or none,
and it is told its number instead. The answer is as that person's device
would get it: their scopes less `hermes` and `screen`, their hours, a device's
limits, and the chat's recent turns. A forwarded message is quoted as someone
else's words: it never goes to Home Assistant's Assist, nor saves a
specialty. It comes within about 20 seconds, or says to ask for a background
job.

## Moving to another Jarvis

```http
GET /api/v1/move/export?after=<next>
Authorization: Bearer <MOVE_KEY>
```

What a new Jarvis calls on the one it is taking over from (the README,
"Moving Jarvis"); nothing else should. It answers only while `MOVE_KEY` is set
on this deployment (24 characters or more, deploy-time only) and only to that
key, never to the owner key or a device token: anything else is a 404, as it
is with no move key set. Each answer is one page of everything this Jarvis
keeps, saved keys and tokens among them, as
`{ version, state: [[key, value], …], kv: [{ key, value, expiration?, metadata? }, …], next }`;
`next` goes back as `after` until it is `null`. The last page also has
`settings`: the settings this deployment was given at deploy time and never
saved in the panel, by name.
