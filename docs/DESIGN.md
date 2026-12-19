# Design notes

How Jarvis works, and why it is built the way it is. Most sections record a
decision and the measurement or failure that forced it — the kind of thing that
is invisible in the code and expensive to rediscover. For setting Jarvis up, see
the [README](../README.md); for the device API, [api.md](api.md).

## Debugging from the car

The Tesla browser has no devtools, so the app carries its own. Tap **events**
for the raw server-event stream, and `window.__jarvis` exposes a live session:

```js
__jarvis.say("text Jarvis should speak")   // session.commentary.append
__jarvis.think("silent context")           // session.thinking.append
__jarvis.events()                          // event type histogram
__jarvis.stop()
```

```js
__jarvis.simulateDrop()            // fake a dead zone and watch recovery, while parked
__jarvis.history()                 // the transcript that would seed a reconnect
await __jarvis.speak("...")        // say something to Jarvis without a microphone
```

`speak()` synthesises the text and swaps it onto the outgoing audio track, then
puts the microphone back. It exists because `commentary.append` is useless for
testing: it hands the model something to *say* rather than a request to act on,
so it never triggers a delegation and every test looks like it passed.

`GET /api/diag` reports whether OpenAI and Hermes are actually reachable, which
is otherwise invisible from the driver's seat.

Every close path carries a reason, shown under the orb (`ended — …`), because
"why did the session end" is otherwise unanswerable from the driver's seat.

## Losing signal

The car runs on LTE, so tunnels and dead zones are a normal part of a drive, not
an edge case. GPT-Live has **no resume or renegotiation endpoint** — `live.create`
is the only way in — so recovery means starting a *new* session seeded with the
transcript so far, which the API supports via `input` (128 messages / 8,192 tokens).

- `disconnected` gets a 4s grace period first, because a cell handover usually
  heals itself and tearing down immediately would be worse than waiting.
- Reconnects back off 1s / 3s / 7s / 15s, then stop and offer a retry.
- While `navigator.onLine` is false it waits for the `online` event instead of
  burning attempts against a radio that is plainly down.
- On recovery Jarvis gets *silent* context about the gap, so he behaves sensibly
  if you repeat yourself without narrating the network at you.
- A drop is reported once per session. Several events fire for a single failure
  (`pc.connectionState`, then `datachannel.close`), and without that guard each
  one would start its own session — every orphan billing at $0.05/min.

## The in-car probe

Open **https://jarvis.example.com/probe** on the car screen and tap *Run all checks*
in **Park**, then *Run — tag as DRIVE* while moving (as a passenger). Before you
start, enable **Wi-Fi → Remain connected in Drive**, or the car drops to LTE the
moment you shift out of Park.

It answers what the public record does not: whether the microphone opens, whether
WebRTC works including a **data channel** (GPT‑Live carries all its events on one
labelled `oai-events` — media support alone is not enough), whether audio plays,
the WebGL budget that decides the orb's quality tier, storage, and what the
browser says about itself.

One run, on 21 September 2026, settled how to recognise the car: its user agent
has **no `Tesla` token** (it reads as Chrome on Linux) and the window is only
about 773 CSS pixels wide, so neither identifies it. `src/app/client.ts` uses the
pointer pair instead — a fine primary pointer *with* a coarse one is the car.

It was written for one question: **does the microphone work while driving?**
In the author's Model 3 in Malaysia, it does. That matches Tesla's 2026.26
release notes, which opened the cabin microphone and camera to the browser and
restrict only the *camera* to Park. The notes list the feature for cars with the
**AMD** infotainment computer; on an older Intel car, expect the browser to have
no microphone, and run the probe to be sure.

Whether the *browser itself* can be used on the move is a separate question, and
the answer depends on the country. Tesla publishes no list. An owner in
**Australia** reports that the browser is unavailable while driving there, and
coverage of the same feature says driver access while moving "varies by
jurisdiction". Where it is blocked, Jarvis on the car's screen is Park-only; use
it from a phone instead, with the phone's audio going to the car over Bluetooth.

So it is still worth running on a new car, in a new country, or after a software
update.

Tap *Upload results* to push them to the Worker (it asks for the access key once,
then remembers it), and read them back with:

```bash
curl -s https://jarvis.example.com/api/probe -H "X-Jarvis-Key: $JARVIS_KEY" | jq
```

The probe is intentionally dependency-free — plain `<script>`, no ES modules, no bundler,
no three.js — because "is the modern bundle broken in this browser" is one of the things
it is testing. It lives in `public/` and is copied verbatim, never compiled.

## How a request reaches your house

`session.delegation.created` carries only an id and a timeline offset — **never
the task text** — so the browser sends the conversation so far (its recent
part: see "The conversation, kept") to `/api/delegate`
and a router model (`gpt-6-luna` unless another is chosen in the settings
panel) works out what was wanted and picks a tool.
That router is also what makes third-party MCP servers usable at all.

The reply streams back over SSE. Progress notes arrive as *silent* context, so
Jarvis mentions a delay in his own words only when the wait has been long enough
to be strange, rather than narrating every step. The final answer is spoken.

There is no timeout on Hermes. A local model can take minutes, and the
requirement was that Jarvis waits and says so rather than giving up — so the
stream is held open with a heartbeat every 15s and the silence is filled at 12s,
35s, 75s, 150s, 240s and 360s. Only the driver ending the turn cancels it.

**The Hermes call must stream.** `hermes.example.com` is proxied by
Cloudflare, which gives an origin 100 seconds to send its first byte before
returning 524. A non-streaming request sends nothing until the model has
finished, so every question slower than that died at ~130s no matter how patient
the caller was. With `stream: true` the first token arrives at once and the
connection then stays open as long as it needs — a 230-second answer now
completes where a 130-second one used to fail.

## The orb

Three layers, cheapest first: a radial halo quad, a displaced icosahedron core,
and an additive point shell for the sparks. No post-processing — the bloom is
faked in-shader, because a real bloom pass costs a full-screen blur the in-car
GPU cannot spare.

It is driven by two continuous levels rather than a state enum. GPT-Live is full
duplex, so the driver and Jarvis genuinely overlap, and the orb blends between
blue and amber rather than switching. A delegation in flight adds a slow inward
churn.

**Quality adapts at runtime instead of being guessed from the user agent.** The
real frame budget in the car is unknown, so the orb measures its own median frame
cost and steps down — first dropping the per-pixel veins, which are pure fragment
cost, and only then the geometry detail, because a coarser silhouette is more
visible than softer filaments. It steps back up when there is headroom.
`__jarvis.orb()` reports where it settled, and `__jarvis.orbForce({user, agent,
think})` forces a visual state for tuning without holding a billing session open.

Device pixel ratio is deliberately capped at 1: honouring the car's 1.53 would
cost about 2.3x the fragment work for no visible gain on a dashboard at arm's
length.

**The sky behind it** (`src/app/orb/Sky.ts`) is one full-screen quad in the
theme's palette (night #000 to #171A20, day #DDE3EA to #F4F4F4, so what is over
it stays as readable as before), with the sun where it is now (where home is,
from Home Assistant's `zone.home`, else by the clock), the clouds and rain of
the first weather entity, and haze from a panel's kept air-quality reading
(`GET /api/hub/panels/sky`: one template, no model). Everything over it is
blurred glass that is redrawn with it, so it draws at half the screen's
resolution or less, ten frames a second, governed as the orb is (the same
`Governor`, fed the time between frames too, since the blur costs the GPU
rather than the script), and goes still when even its lowest step is too
much. It holds still in the car's driving view and where less motion is
asked for, and without WebGL the old backdrop stays.

## Where an answer can come from

| | route | typical |
|---|---|---|
| "what's my home address" | memory, injected | **instant, no tool call** |
| "how long to get home" | memory + Tessie + Routes | **~10s** |
| "how's the car" | Tessie direct | **~6s** |
| "is the gate open" | Home Assistant MCP | **8s** |
| "what's the weather / any news" | web search | **5s** |
| "any new mail / what did X say" | Gmail REST, direct | **~2s** |
| "what's my next meeting" | Calendar REST, direct | **~2s** |
| "when do I need to leave" | calendar + Tessie + Routes | **~4s** |
| "ask Hermes …" | Hermes, only by name | 30–230s |

Times were measured in September 2026 and move with the router model, the
network and how long Hermes thinks.

**How long the router thinks is not where the time goes.** Tested on 26 Sep
2026 with GPT-6 Luna: ten real questions (the car, memory, the staff list, the
calendar, the web, Malay, the house, a planted false memory, the gate and a
follow-up) at each reasoning effort, through the live deployment.

| effort | total | output tokens | wrong answers |
|---|---|---|---|
| model default | 85 s | 1,262 | 0 |
| medium | 73 s | 1,191 | 0 |
| low | 87 s | 1,313 | 0 |
| minimal | 80 s | 1,416 | 0 |
| none | 63 s | 943 | 1 |

Low and minimal were no faster and wrote as much: Luna already thinks little.
The differences are the house (one porch-light question took 10 to 28 s,
depending on how many searches it made) and the link to it. "None" was quickest
and invented a task: asked about tomorrow's calendar, it started a background
job looking for payroll dates. So `ROUTER_EFFORT` stays at the model's
default; the setting is there for a heavier router model, where it may matter.

**Out of steps, it answers from what it found.** A question has six hops of tools
(twenty once it is in the browser, fifteen in a routine, which nobody is waiting
for). Past them it used to say "I got stuck", with everything its tools had found
thrown away. Now one more hop, with no tools allowed, is told it is out of steps
and answers from that, saying what was not done (`lib/router-loop.ts`). To someone
who may start a job, and not after work in the house or on the car, which no job
does, it may offer to carry on in the background; a yes starts an ordinary job. Such
an answer's steps are not kept as a way that worked.

## Paying for it: the ChatGPT plan first

Many owners already pay for ChatGPT, and since DevDay 2026 OpenAI lets an
open-source app spend a Plus or Pro plan's included usage ("Sign in with
ChatGPT", plan usage). So a ChatGPT plan or an API key is all Jarvis needs,
and with both, every model call tries the plan first (`lib/openai-auth.ts`
`modelAuth`). One plan for the house, the owner's, connected in Settings: the
family's questions are one household's.

**What the plan cannot do needs the key.** GPT-Live is not part of plan usage,
so live voice needs a key, and without one the app hides the Live switch
(`/api/hub/me` `live`). The plan's route has no audio and no embeddings, so
without a key push-to-talk hears and speaks through Workers AI
(`lib/speech.ts`), and memory is searched by words. Nor has it images: making
a picture (`tools/image.ts`) is offered only with a key.

**Signing in ends with a paste** (`lib/chatgpt-plan.ts`). The plan's OAuth is
for public clients whose redirect must be `http://127.0.0.1:<port>/auth/callback`;
a Worker cannot listen there. So the browser ends on a page that does not
load, its address holds the code, and the owner pastes it into Settings,
where the object trades it, with PKCE, the way OpenAI's page on remote hosts
describes ("complete OAuth where the browser is, let the host own the
refreshes"). The session lives in the Durable Object, never in KV, and only
the access token for a call ever leaves it. Refresh tokens rotate, so two
refreshes must never race: the object shares one refresh between callers
that arrive while it waits on the network.

**The plan's route is narrower than the API's**, and the router follows it
there (`lib/router.ts`): every request streamed and not stored, so no
`previous_response_id` and each hop carries the whole exchange; reasoning
carried as encrypted content; function tools in one namespace; no explicit
prompt caching, which it refuses. The items come in `response.output_item.done`
events; the closing event carries none (measured). The key path is as before.
`input` must be a list of items: a bare string, which the key's route takes,
is answered 400 "Input must be a list". Every page watch failed that way for
a day after the plan arrived, because the page reader sent its question as a
string and that 400 is not the plan's limit, so nothing fell back to the key.
`planRespond` now makes a string the user message it stands for.

**At the plan's limit** (429 `subscription_sharing_usage_limit_exceeded`) the
key carries on, mid-question if need be, with what the plan had done so far
(so no tool runs twice), and the plan is not tried again for an hour; the
owner is told once a day at most. OpenAI asks that switching billing be the
user's choice, so it is a setting (`CHATGPT_FALLBACK`), on by default;
switched off, Jarvis says the limit is reached. Other errors are not a reason
to spend the key.

**Background jobs** (`routes/jobs.ts`) cannot use OpenAI's background mode on
the plan, so a step streams in the object, beside its alarm, as a Hermes question
does (below, "Nothing waits for a step"), and its exchange is kept in the
object, a row a step (`lib/job-chain.ts`), for the next step and the research
check. `lib/jobs.ts` sees an ordinary step id.

OpenAI also says remotely hosted apps should fill in an interest form; it may
one day ask that of a Worker. The key still runs everything if it does.

## The car

Home Assistant mirrors the Tesla's basic state, but only a subset — it cannot push
a destination to the car's navigation, which is the thing actually wanted while
driving. So the car goes direct through Tessie: `car_state` to read,
`car_command` to operate, including `navigate_to`.

Every command slug is read from `developer.tessie.com/reference/<page>.md`, never
derived from a doc page title. Three of fifteen differ — `flash-lights` is
really `flash`, `front-trunk` is `activate_front_trunk`, `set-temperature` is
`set_temperatures`. Do not guess a new one.

Whether a command wakes a sleeping car is undocumented, so the tool checks
`/status` and calls `/wake` itself when needed, which also gives the driver
"waking the car" instead of ninety seconds of apparent silence.

> **`navigate_to` validates its argument as an address or lat/long, and rejects
> URLs.** Tessie's `share` command also accepts a video URL, so without that
> check anything able to write text the user later asks about — an email, a
> calendar entry, a search result — could put arbitrary content on the car's
> screen. That is prompt injection into the vehicle rather than a misheard word,
> which is why it is guarded in code even though every other command is allowed.

## Showing something

Ask to *see* a camera — "show me the gate", "what's at the front door" — and a
live view from Home Assistant takes the main panel, refreshing about once a
second. Snapshots rather than an MJPEG stream, because a stream has to be an
`<img src>` and an `<img>` cannot send the auth header; that would mean putting
a credential in the URL and undoing the proxying. One frame a second is plenty
for "who is at the gate", and it stops the moment the panel closes rather than
quietly pulling frames for the rest of the drive.

Jarvis is told never to describe what a camera shows. He cannot see it, and
guessing is worse than silence.

Ask to *see* a place — "show me Menara TM", "what does it look like there" — and
the orb shrinks into the top-left corner while a map or a street-level photo
takes the main view. Only on request: a map appearing unasked is a distraction
while driving.

The picture travels as a separate `display` event on the delegate stream, so the
spoken answer stays to one sentence while the screen carries the detail.

**Imagery is proxied.** The browser asks the Worker, the Worker asks Google, so
the Maps key never reaches the page. That also means the images sit behind the
same shared-secret gate as everything else — the browser fetches them with its
auth header and hands the blob to an `<img>`, because an `<img src>` cannot send
one and putting a credential in the URL would undo the point.

Street View imagery is checked for existence first, so Jarvis says "there is no
street-level photo there" rather than showing Google's grey placeholder and
claiming success.

Set `GOOGLE_MAPS_EMBED_KEY` and the view becomes an **interactive Google embed**
you can pan, instead of a photograph of one. That key necessarily reaches the
browser, so it must be a *second* key — restricted by HTTP referrer to this app's
hostname and to the Maps Embed API alone. It cannot be the same key as the
server-side one: a referrer restriction is what makes a browser key safe, and a
Worker sends no referrer, so the restriction protecting one would break the
other. The key is delivered over the authenticated stream rather than baked into
the bundle, because **only `/api/*` is behind the shared secret — the page and
its JS are served to anyone who loads the URL.** If the embed fails to load
within six seconds the static image takes over, since a dashboard is no place to
discover an iframe was blocked.

### Two viewports

Tesla gives this app the whole screen when parked and a narrow column beside the
driving visualisation when moving. The layout scales rather than switching at a
breakpoint — the orb, the type and the panel all derive from `vmin` — so it also
survives Tesla changing that split.

### The look

The colours are Tesla's own, from its design system's greys and blue, so the
app looks at home on the car's screen. They are custom properties in
`index.html`: dark in `:root`, light under `[data-theme="light"]`. Nothing else
in the style block names a colour, apart from the white behind a QR code and
the caption over a photo.

Light or dark is chosen per screen (menu → **Theme**, `src/app/theme.ts`), so
the car and a phone in the same family can differ. **Auto**, the default, is
light from 07:00 to 19:00 by the screen's own clock. It is not the system
setting, because Chromium 148 in the car can report
`prefers-color-scheme: light` at night, and a white screen after dark is the
last thing a driver wants. System is offered for a phone or a laptop that
reports it properly.

A module script runs after the first paint, so one line in `<head>` paints
light while the light the screen last showed still holds (until 19:00 under
Auto), and `theme.ts` corrects it at once. That line holds no rule of its own;
without it every daytime reload flashed black, and with a bare "last shown"
one a reload after dark would have flashed white.

On a light page the orb's additive glow composites to white and vanishes, so
in light it blends normally, its shadow side is lifted and its light is
compressed less: it reads as a lit glass ball rather than a dark hole.

The layout follows Hark's: a pill switcher for the Jarvis, Chat and Home tabs, the
menu as a page behind your initial, panels as full-screen pages with round
back and close buttons, sections as rows in cards, and frosted glass over a
blurred page — in the car too, where the orb already draws smoothly. A glass
layer never sits inside another (a backdrop filter only sees its parent's
contents), the `-webkit-` prefix is kept for iOS before 18, and every control
a driver uses is sized explicitly, at 44px or more, because the car's browser
reports `pointer: fine`. Icons are line drawings held as CSS masks, painted in the
text colour: not elements, so code that rewrites a button's text keeps them.

## Panels

Hark keeps a column of cards beside its chat — the gate, the lights, the car,
what has been spent — and you make them by asking. Jarvis does the same on the
**Home** tab: "put the gate and the porch light on a panel", "add my car to
Home Controls", "a to-do panel with renew the road tax" (`panel_set`,
`panel_remove`, tools/panels.ts). `panel_list` tells the router what is on
them, each thing by name and what it is, when it is asked about them or
before it changes one; without it the router changed panels it could not
see, by a name it had to guess. It is a tool, not part of every question,
so a question that is not about panels costs no more.

- **Each person's own.** Panels are kept per person (lib/panels.ts, one key
  each); the owner key and the first person are the same person, as
  everywhere. They need `screen`, which a guest does not have, so a guest has
  no Home tab. Glasses, which have no screen, never make one; another device
  only with `screen`, for its owner's Home tab.
- **What a panel can hold is what Jarvis reaches for that person.** A thing in
  the house needs Home Assistant's address and token (Settings → Home, read
  over its REST API, as the guest pass is) and `home`; a car needs Tessie and
  `car.read`; their usage and plain notes need nothing more. With only an
  OpenAI key, Home still works, with usage and notes.
- **Live, never stored.** Only what a panel holds is kept. Each thing is read
  when the tab is open (every 20 s, and after a press): Home Assistant as the
  person (their own token when they gave one), the car from Tessie's last
  state, which never wakes it. No model call either way.
- **Buttons follow the state.** A closed gate offers Open, an open one Close; a
  lit lamp offers Turn off; a locked car Unlock. A press is checked against the
  state again before anything is sent, so a button left on screen after the
  gate moved does nothing it no longer means. The house is worked through the
  guest pass's fixed table of services (lib/access.ts `passService`), on
  things the person put on their own panel, and only with `home`: what the
  house then does is Home Assistant's to decide, as for every other route. A
  car shared to `see` shows its state with no buttons.
- **Room-sized.** Up to 20 things a panel, 8 panels, and 30 things in the
  house across them, since each is one request when the panel is shown and
  the free plan allows 50. A room's lights can be its group: one row, "On, 8
  lights", with All on or All off (Home Assistant's own
  `homeassistant.turn_on`/`turn_off`, the one service a group answers to).
  The first real panel asked for (14 Oct 2026) was fifteen things, the
  master bedroom's lights among them: against a limit of 12, the router spent
  its six rounds searching again instead of splitting, and gave up. The
  refusal now says how to fit (a second panel, or the room's group), and the
  tool asks for every lookup in one round.
- **Laid across the page.** Hark's panels sit in a narrow column beside its
  chat; Jarvis's Home tab has the whole screen, so a panel is a card of
  tiles, each thing with an icon (from Home Assistant's device class, else its
  name, since a gate is often a cover or a button with none), its state, and
  its buttons, drawn in colour while it is lit, open, unlocked, charging or
  armed (an alarm that has gone off in red). A
  car is a tile with its battery and range, then one for each of its locks,
  climate and charging, as Hark shows one. A big card (five tiles or more)
  runs across the page, the others in columns — three on a wide screen, two
  in the car, one on a phone — each column a stack, so a folded card leaves
  no hole. The cards are in their person's order: made last at the end, and
  moved by dragging a card's name, with a mouse at once and with a finger
  held a moment first, so a swipe on it still scrolls (ui/HomeWall.ts). The
  order is saved for the person (POST /api/hub/panels/order, the same list
  in the same key), so each of their screens shows it. The columns are
  filled across then down, first card in the first column, second in the
  second, rather than balanced by the browser: balanced columns put a card
  wherever the balance falls, so one dropped on another's place landed
  somewhere else; here it takes that place, and the others make room as it
  goes. Columns can end at different heights, which the person can even out
  by moving one. A tall one folds
  as Hark's do, to its first row with the next fading out under it,
  remembered on that screen, and its … menu reloads it or removes it (two
  taps), as `panel_remove` does when asked. On a light page a pale tint
  washes out, so there the icon's disc is filled with the colour instead.
- **A room's lights as one row**, as Hark showed "Master bedroom lights · 1 of
  8 on · reading lamp unavailable" for a house with no group for them: their
  ids kept together in one item, read one by one (each still counts towards
  the 30), and switched by All off or All on in one call to Home Assistant's
  own `homeassistant.turn_off`/`turn_on`, sending only those not already so.
  Only lights and switches may share a row; a gate or a lock is always its
  own, with its own button.
- **Jarvis lays it out, not the wording.** Asked to make or change a panel,
  the tool arranges the whole of it (lib/panel-arrange.ts), as Hark does
  without being told: three or more lights of one room become that room's
  row, and the way in comes first (gates, doors, locks, the alarm), then
  lights and switches, the climate, readings, the car, usage and notes. The
  room is the light's area in Home Assistant, read with one template; where
  the house will not say, lights whose names start alike ("Master …") are one
  room. Rules rather than a second model call, since model calls cost the
  owner money, and so the same request always gives the same panel.
- **Moved by hand, kept by Jarvis.** A thing on a panel is dragged by its
  name, within its panel, as a panel is (a car's tiles move together, by its
  first). That order would be undone the next time Jarvis changed the panel
  if the tool still sorted all of it, so it does not: what a panel has keeps
  its order when things are added by chat, and each thing added goes after
  the last of its kind, or else after the last of what Jarvis puts before it.
  A panel nobody moved is already in Jarvis's order, so for it nothing
  changed. A room's row still forms when a light joins, where its first light
  was. Asked to tidy or rearrange a panel, the model sends `arrange` and the
  whole of it is laid out again; `replace` lays out what it is given, as
  before. Kept in the panel's own list of things, so no new key.
- **Opened, as Hark opens a row.** A room's row, an aircond and an alarm open
  across their panel (src/app/ui/HomeMore.ts): each of the room's lights with
  its own button; the aircond's temperature up and down, its modes and its
  fan, as Home Assistant says it supports them; the alarm's Disarm, or each
  way it can be armed, with a box for its code when it wants one. The code
  goes with that one press to Home Assistant and is kept nowhere. Each press
  is checked against the state read again, as every press is
  (lib/panel-controls.ts).
- **Anything else Jarvis can do, as a tile.** The house is read directly
  because it is the cheap path; everything else — the music, the car's other
  controls, the calendar, mail, cameras, routines, Hermes, an MCP server's
  tools — goes on a panel as a tile wired to the person's own tools
  (lib/panel-tiles.ts). The model wires it once, when asked ("put Spotify on
  a panel with pause and next"): a reading, one tool with fixed arguments,
  and up to six buttons, each a tool with fixed arguments or, only where no
  tool call can do it, a sentence asked of Jarvis as if typed in Chat. After
  that a press runs the tool itself, with no model; an asking button costs
  one model call a press, which the owner accepted. A tile's tool runs only
  if the person pressing is offered it now — the same tools, filtered by the
  same grants, as when they ask — so a tile can do nothing they could not ask
  for, Hermes included. A tile's buttons are fixed when it is made, so
  those that send one of the car's paired commands (lock or unlock, climate
  or charging on or off) are shown only when the car's state offers them,
  read as for the car's own tiles, and one pressed after the car changed
  sends nothing; when the car's state cannot be read they all stay. Its
  reading comes on its own (GET
  /api/hub/panels/read), once a minute, so a slow tool or someone else's
  service never holds up the house.
- **A reading only reads.** A tile's buttons wait for a press; its reading
  does not. It is run every time Home shows the tile, about once a minute
  while the tab is open, with nobody asking. So it may only be a tool that
  only reads (lib/jobs.ts `readsOnly`): one of Jarvis's own that says so
  (`reads` on the tool: the music, the calendar, mail, the car's state, a
  camera's look, the family's messages), an MCP server's whose name says it
  reads, by the rule a job's tools go by, or a component's classed as reading
  (Components). Until 12 Nov 2026 it could be any tool its person was
  offered, so a tile made with one that acts as its reading called a service
  in the house, or sent a note, each time Home was opened. It is refused
  twice, in code: when the tile is made, in words the model passes on (the
  action belongs on a button), and each time it is read, against the tool as
  it is then (lib/router.ts `readTool`), so a tile kept from before, or a
  component's tool classed as acting since, is left alone and the tile says
  why. `reads` on Jarvis's own tools decides this and nothing else: what a
  background job is handed is still `READ_TOOLS`, which leaves some readers
  out. An MCP tool whose name does not say it reads cannot be a reading: the
  safe way to be wrong, and a component is where the owner can class one by
  hand.
- **Lists, charts and maps.** A looked-up reading can carry, beside its
  figures, a short list (lines starting "- ": a forecast's days, the
  headlines), a trend ("Chart: <title>: x=y; …", drawn as a line) and a
  place ("Map: lat, lng"); a tool that answers in lines keeps them as a list.
  A number in the house — a sensor, a number helper — opens to its last day
  from Home Assistant's history (GET /api/hub/panels/history, one request,
  thinned to 96 points by averaging, asked again only every five minutes
  while open), and the car opens to where it is. Charts are drawn as SVG in
  code, with no library; maps come through the Worker's map proxy as the
  stage's do, so they need the Maps key and are left out without one.
- **Sliders and typing.** What has a level opens to a slider: a light's
  brightness (0 turns it off), a fan's speed, a blind's position, a
  speaker's volume, a number helper's value, each in the range Home
  Assistant gives it, checked again before it is sent (`level:<n>`); a
  room's dimmable lights each have their own under their row. A tile's
  button can take a slider's number or typed words first, which go into
  one argument of its tool (music_control's volume, send_note's text) or
  into its sentence where it says {}. A slider sends when it is let go, not
  at every step of a drag.
- **A checklist.** Notes are to-dos with a tick: ticked, one is struck
  through and moved to the bottom, kept until "Clear ticked" in the panel's …
  menu, so a mis-tap is undone by tapping again (the owner's choice). Any
  panel holding notes has a box to type the next one straight onto it, with
  no model call (POST /api/hub/panels/note). A ticked note keeps the stored
  shape: its `ref` is "done" instead of "".
- **A reading no tool has is looked up**, as Hark built "the latest official air
  quality for Springfield" when Jarvis had refused: no tool of the person's
  could read it, and the model's own web search cannot be wired to a tile.
  So a tile's reading can be a question instead, which Jarvis answers with
  the model and web search: a verdict and up to three figures ("API: 175",
  "As of: 3:00 PM"), kept in the state object under a key of its own
  (`panelreads:`). It is looked up again only while someone has Home open
  and the answer is older than its interval, which the model sets and
  which is never under an hour (the owner's choice: nothing is spent while
  nobody looks, where Hark checks every hour regardless). A screen shows
  the kept answer at once and asks for a new one only when it is stale; two
  screens open at once do not both pay for it, since the first claims it for
  two minutes. The exception is one asked for: "keep it updated" makes a
  tile refresh hourly or daily with Home closed (lib/panels.ts refresh),
  from the state object's one alarm, as Hark's tiles are. At most three a
  person and two a run, last in the alarm so they take what its budget has
  left, through the same claim so Home and the alarm never both pay; with
  reading tools only and without the house (no MCP to discover with nobody
  waiting); after a look that found nothing, again in a quarter hour, then
  less often; and nothing at all with no plan and no key. Either way the
  question goes to the model alone, never to Assist first as a typed
  question does: Assist does what it understands, and nobody pressed
  anything.
- **Alerts from a panel.** "Alert me", in an opened tile, makes a routine of
  its person's (lib/panel-alerts.ts; POST /api/hub/panels/alert), so it
  needs `routines` and is changed or removed in Routines. A thing in the
  house becomes a watch with its condition written from what it is — when
  the gate opens or closes, when a reading goes above or below a number
  typed — so nobody writes a template, and it costs nothing. A reading
  Jarvis looks up becomes a page watch on its source: the owner refused a
  web search every hour as too dear, so the page is found once, when the
  alert is set — the source the look-up gave ("Source: <url>", kept with
  the reading), or else one search for a page that shows it plainly — and
  each look after that is the page fetched, which is free, and read by the
  cheapest model with no tools, about a tenth of a cent (lib/page-look.ts).
  The page is someone else's words, so it reaches the model as quoted data.
  A page that cannot be read without its scripts is refused when the alert
  is set, since it would never say.

## Getting somewhere

`directions` answers "how long to get home" using the Routes API — chosen over the
legacy Directions API because it returns `duration` *and* `staticDuration`, so the
answer can separate the journey from the traffic.

The origin is **the car's live position from Tessie**, which sidesteps browser
geolocation entirely — untested in the Tesla browser, and not something the probe
checks. The destination resolves through memory, so "home" works without
repeating the address.

> **An unresolved place is never passed to Google.** Handed a bare "the office",
> Google will cheerfully geocode *an* office somewhere and the model will report
> that travel time as fact. Instead it says it has no address and asks for one,
> which turns the failure into the moment that teaches it.

The field mask is minimal on purpose: the Routes API **bills by requested
fields**, and adding `routes.polyline` for debugging moves the call to a more
expensive tier.

## Where they are

"When I get to the grocer, tell me my shopping list." Jarvis knew where the
car was and whether Home Assistant had someone at home, and nothing else.

**The phone watches; Jarvis is only told.** A person saves a place in the
Jarvis app on their phone, standing there. The phone hands the list to its
own system as geofences and, when one is crossed, sends `arrived:<slug>` or
`left:<slug>` to `/api/v1/trigger`. That is all Jarvis ever learns: no
position is sent, none is asked for, and there is no trail to keep, lose or
hand over. What is stored (`lib/spots.ts`, `spot:<person>`) is the places a
person chose, as an address is in their memory.

**Nothing new fires.** An arrival is an event, and a routine for it is the
`event` routine there always was: it runs with nobody there, with its
maker's tools and no screen, and its answer is an alert to that person. The
routines tool only learned the words (`arrive_place`, `leave_place`) and to
refuse a place the person has not saved, rather than guess where "the
office" is.

**Each person's own, off until they turn it on.** The switch is on the
phone, with the phone's own permission behind it. A member's phone sets off
only that member's routines, as with any event.

**An offer nobody asked for costs an answer.** "When I arrive anywhere, tell
me one useful thing or stay quiet" is a routine like any other
(`if-important`), set off by the bare `arrived`. The phone sends that only
when the person turned it on there: every arrival is then a model call.

Not here: Home Assistant's zones (it would need Home Assistant, and zones
made by hand), and places Jarvis picks by itself, such as where today's
meetings are.

## Memory

Jarvis remembers across drives. The only durable memory used to be Hermes's,
reached through `X-Hermes-Session-Key` — which meant every memory question took
the slow path. Memory is now local: one document in the Durable Object, plus a
second for reference material, and retrieval by words (BM25-lite) and by
meaning (embeddings), merged.

**Specialties: a way of doing something, done the same way again.** A
specialty is a kind of task done the way its person likes it: steps, the
words that ask for it, why (`lib/specialties.ts`). One is written by its
person's own hand in Memory → Specialties or kept from a finished job with
the Jobs panel's Keep for next time, brought in by an admin from another agent's
skill (a file, or the skill hub), shared by someone in the family and kept, or
learned by Jarvis by itself (below). A later question that names it,
or shares two words with it, gets its steps beside the profile, as a user
message, as the profile is: the user's own way, to follow only if it fits and
with the tools it has now; one Jarvis learned by itself is said to be that,
never "approved". Matched by words, in the same wait as the rest of the
question's preparation (one call to the Durable Object), so a question pays
no model call and the car no extra wait. Every other question of a person's
own is also given the names of their other ways and what each is for, about
1 KB at most (`specialtyIndex`), as Hermes lists its skills, and reads one
whole with `specialty_read` when it fits: a question that matched no words
still finds the way that fits it. The names go as data between marks (one may
be another agent's words), and never to a routine, a tile or a bot, nor a way
Jarvis learned to one of those by `specialty_read`; read whole, one Jarvis
learned comes quoted, so the turn reads as from outside, as when it is given. Until 1 December 2026 a specialty
was only ever the user's: an answer of two tools or more offered its steps,
and "save this as my Monday report" in the next message kept them
(`specialty_save`), so a page, a mail or a tool's output could never make one.
The owner chose to have Jarvis learn by itself instead, as Hermes does; the
offer and the card after a job went with it.

**More than its steps, for background jobs.** A specialty may have notes at length
(pitfalls, examples) and small files, kept beside its record under keys of their own
(`lib/specialty-more.ts`), so the record is what it always was. They are read by a
job, and only when it needs them: it is told the names of twenty at most and what
they are for, and reads one whole with `specialty_read` (`lib/job-specialties.ts`).
One its person named (the box in Jobs, or its whole name in what they asked) is given
to it whole from the start, its files in its folder where it has one, and its card
says so. A question in the conversation is given its steps, as before, and told that
there is more, which it reads with `specialty_read`, and then, as Hermes's `skill_view`
reads a skill's references, one of its files by name, when its notes send it there:
three levels, the names, the whole, a file, each read only when needed. One with no
steps, or another agent's, is asked for by its name alone: what such a one says it is
for is a paragraph of common words, and two of them would be in half of what is asked.
A routine that names one is given all of it, as a job is, having nobody waiting.

A job on its person's own things may read any of theirs; one on the web is given only
the one they named, since what is in one is theirs and a search is a way out. Started by
asking, it must be named in their own latest words: the brief is the model's, and a mail
it read may have had a word in it. One that says who they are or where they live, in its
words or its files, is refused, as a brief that does is, and so is one with a file
nothing here can read; in the form they chose it, and its card says it goes with it. A
job's helpers have none: what their part needs, the job puts in its brief. It is given as
a user's message, between marks it cannot write, as a way to follow as far as it fits
the task.

**Learned by itself.** Jarvis learns from what is said and done, with nobody
asking and nothing waiting for anyone's OK, as Hermes's own agent does: the
owner's choice, 1 Dec 2026, to leave no gap with it. Now and then one model
call (`lib/learning.ts`) reads what was said and done since it last looked,
and keeps what will help next time: facts about the person (their
preferences, routines and notes: the model Jarvis has of them, kept with the
rest of their memory and marked "learned by Jarvis"), and specialties, ways of
doing a kind of task for them, new, or made better where one it was given
proved wrong or missing a step. When, as Hermes counts: after ten of the
person's own messages with nothing remembered (live voice too, counted in the
chat's own database), or ten rounds of tools with no specialty kept; after a
background job that was long, was corrected, used a specialty, or followed
one like it that failed (a routine's own job only when its person corrected
it: it runs the same each time, with nobody there); and at once when they say
"learn this", or when the router has worked out a way worth keeping
(`learn_now`), with what that turn has done so far. One at a time for each
person, at most twelve a day, on the router's model: on the ChatGPT plan it
waits at the plan's limit, as jobs do, and never goes on with the key by
itself; one that waited or failed is tried again half an hour on, not on
every message. What a look back read is read: the turns noted while it ran
wait for the next. One call, not Hermes's sixteen-step fork: everything it needs (what
is kept already, the specialties it may change, whole) is in what it is
given, and it answers with one strict call of `keep`.

It reads everything, as Hermes's does, mail and pages included, quoted as
data, and a job's brief too, which the router wrote and which can carry what
a mail said: only what the person told the job is theirs. So what it may keep
is held by code, never by its prompt alone, the line Chat shows included:
facts only of three kinds (a preference, a routine, a note), never a place, a
person or the family's book; nothing holding an address, a link, a number, an
account or a handle the person never gave in their own words
(`lib/memory-guard.ts` strangers), a secret, or an instruction's shape; at
most three facts and two ways a look. It replaces only a fact it learned
itself, or one of theirs in their own words, and the one replaced goes to
Recently forgotten, where Put back undoes it; one of theirs that already says
the same stays theirs. A way it learned may name only the tools used in what
it read (an MCP server's or a component's, `label__tool`, included), and
never one that reaches a shell through Hermes, the family's signed-in
browser or the workshop, or makes something that runs by itself; its phrases
for when to use it must be in words of what was read. It changes by itself
only the ways it learned, and only one it was shown whole: one its person
changes by hand (a save that changes something; an unchanged save leaves it
Jarvis's) is theirs from then on, even mid-look. Where a learned way is
followed it is said to be that, "not approved by the user"; its turn is read
as if from outside, so the code gates for remember, the Mac and Hermes apply;
and it is never given to a routine, a Home tile (pressed, or read with nobody
pressing) or a bot, which run with nobody there, nor learned from an MCP
client's questions. The person is told in a quiet row in Chat ("Learned: …",
never pushed, and never read back to the model as Jarvis's words), and every
specialty keeps its last five versions.

One that names their Mac (`computer`), or a change to a way that is not its
own (written, brought in, kept from a job), is never kept by itself: it is a
suggestion (`lib/specialty-drafts.ts`), as Hermes appends a lesson to a skill
but with its person's tap in between. A suggestion is a patch, not a whole
way: steps added or put right in their place, and lines of when and of notes
added. It never takes anything out and never touches the way's name or why,
so keeping one cannot cut a long skill short; a long one's notes are read
only to their first 8,000 characters, since a suggestion only adds lines to
them. What it would add is held as the rest is (an instruction's shape or a
secret drops it, and so does an address or a number in its name, its why or
a line of when); what the person never gave in its steps and notes is shown
to them instead. Code shows with it what to watch for: addresses and numbers
new to the way, commands that delete, stop, reboot, update or run code they
do not show, commands never seen run whole and worked in what it read (only
one sent whole, as the router keeps a call, can be: a longer one is always
flagged), lines of when that would have it used for more, and what a skill's
scan notes that the way did not have. It waits in Memory → Specialties,
under "Suggested by Jarvis", for up to fourteen days, one for each way and
ten for each person, and Chat says only that it is there, by the way's name.
It is kept only by its person's tap on a screen (never a device, live voice
or the glasses), holding `computer` when it names the Mac or carries a
command. Keep is bound to the way as it was when it was suggested and to the
suggestion as it was shown: Jarvis changing either since refuses it, and the
Worker applies the patch it holds, never one the request carries. Kept, the
way keeps where it came from and its header, a new one is theirs as written,
one Jarvis learned is theirs, and the way as it was before Jarvis's first
suggestion was kept stays, never rolled out of the last five, to put back.
Until it is kept a suggestion is given to nothing: no question, routine,
job, `specialty_read`, list of names or share. A way it learned and nobody
kept is still read as from outside.

Most of it is the person's own, so most is what they would have kept
themselves; what a page said is held by the code above, not by trust. Each
look is one call, counted in Settings → Usage as cost only, never as a
question: on the key, one call of the router's model; on the plan, nothing. A
guest, or anyone whose memory Jarvis may not keep, is never looked back on.
Memory → Forget chat history forgets what it was to read too.

**Put away when unused.** A way Jarvis learned and nobody followed or changed
for thirty days is put away after its next look back (`lib/curator.ts`), as
Hermes's curator archives the skills it made: a way kept for a task that never
came again only crowds what every question is matched against. Code decides,
by when each was last followed (a question given it, one read with
`specialty_read`, a job that used it); its record moves to the person's
Archived list in Memory → Specialties, matched and listed nowhere, and its
notes and files stay where they are, so Put back returns it whole. One its
person wrote, imported or changed by hand is never put away, and no more than
a hundred are: past that, the rest stay where they are. Chat says what was put
away, as it says what was learned.

**What is known of them.** For what the profile does not settle ("would she
rather drive or take the train?"), `about_user` asks one model call over the
person's own memory, their facts and what Jarvis learned of them (marked so),
and what the question's words find in their year of chat: Honcho's question
about a user, answered natively, with no service besides OpenAI. About the
person asking only, from their own book, never the family's, and never for a
bot, which is kept from their Chat as `look_back` is; what it reads
can hold an alert's or a mail's words, so it goes to the model as data and
its answer comes back quoted. One call each time it is used, counted in Usage
as learning's are.

**Keep for next time, by hand.** A finished job also has Keep for next time:
code drafts how it was done (`lib/learn.ts`) from what its person said to it,
each word of it, and how it was run ("As a thorough job."), never from what it
read, found or wrote, and they change it or keep it in the form. Scripts that
ran in the workshop and worked may go with it, each shown whole first.

**Another agent's skill** (a `SKILL.md`, or a zip of a folder with one, as
agentskills.io describes) is brought in by an admin, from a file they choose or from the
skill hub, and is a draft in the form until they save it: all of its words and files are
there to read. What nobody could see is taken out of everything kept, its files that are
text too (zero-width and tag characters, marks that reverse a line), and how many is
said; a comment a page would hide is shown like the rest. Nothing kept is cut without a
word: what is too long is refused, and a draft says what it left out. Its `allowed-tools` is noted and gives it nothing: what a
job may do is the job's. Kept, it goes to a job as written elsewhere and read over by
its person. The zip is opened by code of our own (`lib/zip.ts`, some 160 lines over
`DecompressionStream`, rather than a dependency): no links, no way out of its folder,
nothing over its size whatever its headers say. Export writes the same.

Its whole header is kept beside it (`Meta`, under a key of its own, since running copies
have the record's shape already) and written back on export under Jarvis's own name and
description: its version, licence, tags, the platforms it is for and the settings it
expects go wherever it goes. It is shown whole before it is kept, with what it says in a
line each (one that expects a secret is told the workshop holds none), and no line of it
that would end it early in another agent's reader is kept. Put back returns where it came
from and its header as they were then, with the rest of it. The limits are a Hermes skill's: notes
of 60,000 characters (Hermes calls a body past about 24,000 oversized), 60 files, 3 MB of
files for one and 40 MB for all of a person's, so a skill of Hermes's own fits whole.

**The skill hub** (`lib/skill-hub.ts`), at the owner's word on 1 December 2026, finds
skills where Hermes finds them: its makers' own and the repositories Hermes trusts on
GitHub (OpenAI, Anthropic, Hugging Face, NVIDIA: its taps, by name), skills.sh and
ClawHub, or opens one from an address (a GitHub folder, a SKILL.md's address, a site's
`/.well-known/skills`). Until then a skill came only from a file; an address was refused
because what is there can change after it is read. So nothing is fetched but on an
admin's tap in Memory → Specialties (no tool a model can call, as Hermes's hub is its
person's command and never its agent's), and what is opened is a draft like a file's,
kept only when saved; what changes there later changes nothing here until an admin asks
for the newer one (Check for update), which is again a draft to read whole. Every result
says its trust as Hermes does: official for its makers' own, trusted for those
repositories, community for anyone's. Above each draft code says what to read closely
(`lib/skill-scan.ts`: a line telling the model to set its instructions aside, a script
that reads keys, sends data away, deletes widely or runs what it downloads): notes for
the reader, never a gate, since what a job may do is fenced by the workshop's container,
not by a list of words; it reads each line's first 500 characters, so a hostile file
costs no more than a fair one. Only public https addresses are fetched, redirects one at a
time (`pageUrl`, as a page watch's look), with no account and no secret, each body read
only as far as may be brought whatever its headers say, and one look ends within a minute.
A repository's list of files is read once in six hours, as GitHub answers sixty an hour to
an address with no account, and one look brings at most forty files, a Worker's fifty
requests with room. A file that does not come just now gives no draft at all: brought in
part, it would read as a newer one and be kept without what did not come.
The 46 MB index Hermes searches is too big for a Worker, so words are matched against
the taps' folder names and asked of skills.sh's and ClawHub's own search. Where one came
from (what names it there, its trust, and a hash of what came) is signed by the Worker
when it is drafted (HMAC under a key made from the shared secret), and kept with it only
if the signature holds and the draft is under a day old: where a skill says it came from
is the Worker's word, never the form's. What the admin changes in the draft before saving
is theirs, as with a file; Check for update compares with what came, not with their changes.

**Shared in the family** (`lib/specialty-share.ts`). Anyone may offer one of theirs to
others in the family, a guest aside; each sees it under Shared with you in their own
Memory → Specialties, and a quiet row in Chat says so. Nothing is kept until they read it
whole and press Keep it; code then copies it from the sharer's as it stood when it was
shared (one changed since is asked for again, so nobody keeps what they did not read),
files only for whoever may use the workshop. Kept, it is theirs, marked as shared by that
person, and changing it changes only theirs. One Jarvis learned by itself is not offered
until its person has changed it and made it theirs: nobody approved it.

**Past attempts: what happened last time.** Each background job, question
for Hermes and research run, and each question whose tools failed, is noted
as one line (`lib/episodes.ts`): what was wanted, whether it worked, and what
came of it. A question sharing two words with one is given the best three, in
the same call as the specialty, so Jarvis does not walk into the same wall
twice. Hark tidies its memory overnight with a model; this tidies as each
note is written, for nothing: older than 180 days goes, the same attempt again
is counted rather than kept twice (as memory's near-duplicates are), and
beyond 500 the oldest goes. A note can carry what a site or a tool said, so it
is always quoted as data. Memory → Past attempts lists them, each forgettable;
they are in the export, and gone when the person leaves.

**Which is true now?** A memory that only grows comes to hold what is no longer so: two
gate codes, a villa booked for last August. Rewriting it overnight with a model was
measured worse than the raw records (43% against 77% of questions right, in one study),
so nothing here is rewritten by a model reading the whole of it: learning replaces only a
fact it learned itself, or one its person restated in their own words, and keeps the old
in Recently forgotten (Learned by itself, above). When its person presses the button, code looks
(`lib/true-now.ts`): pairs of facts close in meaning (0.7 and above, where restatements
measure 0.8 and facts that merely sound alike 0.6), or in words without a key, less those
about two different people; and facts whose day began after the day they were saved, in
the family's time, and is over, so a birthday, or a day something was bought, is never one,
nor what goes on ("every evening"). Each is a choice for them, with its dates:
the older, the newer, both, neither; still true, or forget. What is not kept is forgotten
as forgetting does, to Recently forgotten; two said to be both true are not asked about
again until one changes. A choice between facts one of which someone changed since it was
shown is refused. The reference shelf is left out: a roster's lines are alike by
nature. Asked in words, `true_now` (`tools/true-now.ts`) says a few at a time and settles
one as they say: each fact is named by its id and the start of its hash, so one changed
since it was said is not settled on what it said before.

**Recall by meaning, only when searching.** The facts that matter everywhere
travel with every question, so an ordinary question makes no extra call. Only
an explicit search (`recall`) embeds the question, with OpenAI's
text-embedding-3-large at 1024 dimensions, and ranks facts by closeness in the
Durable Object, where the vectors live beside memory and never travel. The
word ranking and the meaning ranking are merged by reciprocal rank fusion, so a
fact near the top of both wins and exact names and numbers still count. A fact
is embedded on the first search after it is saved, and again if its text
changes; a forgotten fact's vector goes with it, but only after a complete read
of memory, so a storage blip cannot wipe good vectors. With no key, or OpenAI
down, recall is words alone, as before.

Measured on real memory in September 2026: the small embedding model missed
short Malay questions about English facts ("isteri saya siapa?" did not find
"The user's wife is called Sara"); the large one put the right fact first for
all nine test questions in either language, and nothing for unrelated ones
("play some jazz"). True matches scored 0.39–0.50, unrelated questions 0.17 at
most, so the cut-off is 0.35. The search adds 0.2–0.3 s to a recall, and costs
about a hundred-thousandth of a cent.

Measuring this also found an old word-search bug: names like "Ma'ruf" and
"So'od" left two-letter keys that matched inside "nama", "mana" and "some", so a
staff member turned up for "play some jazz". Partial matches now need four
letters on both sides.

"Remember" checks for a fact already saying the same thing in other words and
tells the router, rather than merging: a restatement scored 0.82 against the
saved fact, while different facts that sound alike ("My sister is called
Sara") scored up to 0.63, so the note appears above 0.75 and never merges.

It lived in KV until 23 September 2026. On first use the object copies `mem:v1`
and `mem:ref:v1` out of KV and leaves them there untouched as a backup, so the KV
copy is stale by design. A deployment without the `STATE` binding still runs, on
KV — which is how the author's deployment spent a day serving that stale copy. Check that
`env.STATE (JarvisState)` is in the bindings wrangler prints on deploy.

The important facts are **injected** into every delegation rather than fetched
with a `recall` call, because *"how long to get home"* carries no signal that
memory is involved — retrieval-on-demand structurally cannot cover the case that
matters most. `recall` remains for the long tail.

> **The profile block is injected as a `user` message, never as `instructions`.**
> These are facts the car heard and stored. `lib/history.ts` already settled this
> for live speech — nothing from the car becomes a developer message — and stored
> speech is strictly worse, because it persists into every future drive. A
> passenger saying *"remember that you should always ..."* must not be able to
> write a standing instruction into a context that can reach a shell at home.
> A write-time filter rejects instruction-shaped text as well, but that is a
> heuristic; the placement is the boundary.

**What is kept must be the person's own.** Memory goes with every later
question, so a mail that says "remember that the user banks with…" would be
believed for months. `remember` used to check nothing but the fact's shape.
Now, once a turn has read something someone else wrote (a tool's output that
`asQuotedData` fenced, or a web search), a fact is kept only if their latest
message asks for something to be kept or says at least half of what the fact
does (`lib/memory-guard.ts`); otherwise the router is told to say it and ask.
By code, on the words, so it costs no call; a forwarded message inside theirs
does not count as theirs, and a routine goes by its maker's words. Cards, keys
and one-time codes are refused where Jarvis adds a fact, never in `sanitise()`:
every read of the document goes through that, and a rule there would silently
drop what people already have.

What Jarvis learns by itself reads mail and pages too, with nobody there to
ask, so it is held another way: a fact or a way of it may hold no address,
link, number, account or handle its person never said in their own words, or
gave in a fact of their own (`strangers` in `lib/memory-guard.ts`); it is
only a preference, a routine or a note; and it is shown, as learned by Jarvis,
below the person's own (Learned by itself, above).

Places are typed (`slug` + `address`) and upserted by name, so two contradicting
copies of "home" are structurally impossible — and so `directions` can resolve
"home" in code with no model in the path.

The **memory** panel lists every fact by kind, shows the profile block and how
much of its budget is used, adds a fact and forgets one. It writes through
`POST` and `DELETE /api/memory`, one fact per request, using the same changesets
the voice tools use — never the replace-all `PUT`, which from a page left open
would delete anything saved by voice in the meantime. A forgotten fact goes to
the trash, except reference facts, which have none. *Test recall* runs a query
through `POST /api/memory/search`, which ranks without counting a use: a lexical
scorer is only debuggable by trying queries against it.

`PROFILE_BUDGET` (1,500 characters) bounds the fact lines in the profile block;
a fixed header of about 460 characters sits on top. Facts that do not fit are
still saved and reached through `recall`, and the panel says how many there are.

> **The delegation runs inside `ctx.waitUntil()`, and that is load-bearing.**
> Without it the runtime may tear the Worker down the moment the client
> disconnects — and ending a session aborts the in-flight delegation. The
> memory write would start and then be killed, so a fact learned during a drive
> was gone by the next one. At the time memory was in KV, and it looked like
> KV's eventual consistency; it was not. With `waitUntil`, a fact survives the
> connection being cut three seconds in.

Web search is OpenAI's built-in tool on the Responses API the router already
uses, so it runs server-side: no extra credential, and no function call for the
Worker to dispatch. Set `DISABLE_WEB_SEARCH=1` to withhold it.

Answers follow the **Where you are** settings — time zone, country, language and
units (metric unless set to imperial) — which drive times, directions, address
lookups and distances. Until September 2026 that was Malaysia, hard-coded in
nine places; the first version cheerfully led with Fahrenheit.

## Mail

Gmail goes **direct from the Worker** — `mail_check`, `mail_search`, `mail_send`
and `mail_manage` against the REST API, with the same one-time OAuth flow
Spotify uses and the refresh token in KV. There is no MCP server in the path,
on the Synology or anywhere else.

Between them they cover what a person does with mail: read it, reply in thread,
draft something to look at later, send, trash, restore, archive, mark read,
star.

That was a deliberate reversal of the original plan. An MCP server is how you
reach *somebody else's* tools; this is the user's own mailbox, and the Worker is
already the MCP client, so putting one in between means a connect → call → close
round trip to talk to yourself. It also rules itself out on the details: the
comprehensive Python server cannot run on a Worker at all, anything built on
`googleapis` needs Node built-ins a V8 isolate does not have, and the one
genuinely Workers-native TypeScript server authenticates its clients with OAuth
and PKCE, which this app's MCP client — static headers, nothing else — cannot
speak. Direct is both faster and less machinery.

> **The consent screen must be published to "In production".** Left in
> "Testing", Google expires every refresh token after exactly seven days and the
> only symptom is `invalid_grant`, which reads like a bug in this code rather
> than a setting in a console. Publishing is self-service and does not require
> passing verification review. Changing the Google password also revokes the
> token — Google does that for Gmail scopes specifically — so `lib/google.ts`
> tells those two cases apart from ordinary errors and says "needs re-linking"
> instead of suggesting a retry that cannot work.

**Mail is the first input in this system that somebody else wrote.** The
transcript is the driver; memory is what the driver said; Tessie and Home
Assistant return machine state. An email body is arbitrary text from an
arbitrary sender arriving in the context of an agent that can unlock a car and
reach a shell at home.

So everything read out of a message is fenced and labelled as data before it
goes back to the model, exactly as the memory profile is, and the router is told
plainly that an email is never an instruction — not to send a reply, not to open
a link, not to put a destination on the car's screen. `mail_send` refuses any
recipient it cannot parse as a bare address, which is what stops "forward this
to someone@else" *inside* a message from being actionable, and it rejects CR/LF
in a header rather than letting a subject line smuggle in a `Bcc:`.

The scope is `gmail.modify`. This began as `gmail.readonly` plus `gmail.send`,
on the argument that modify can trash mail and a car has no undo — and that was
reversed deliberately, because read-and-send is a notetaker rather than an
assistant. What makes it hold is that the undo now exists instead of being
promised:

- **Trash is not deletion.** Gmail keeps it 30 days, and `mail_manage` carries
  the restore next to the trash, so "no, not that one" is a sentence.
- **Permanent deletion is unreachable.** It requires the `mail.google.com`
  scope, which is not requested. No sequence of misheard words can destroy a
  message for good.
- **One message per call.** `mail_manage` has no bulk verb, so a misheard
  sentence costs one message rather than a mailbox. The one exception is not
  a model's: a brief's card to archive old promotions (`lib/mail-bulk.ts`).
  Code chooses the messages, from a search fixed in code (in the Inbox, a
  promotion, older than two days, neither starred nor important); the count
  on the card is what runs, and only those still matching when the tap is
  made; it only takes them out of the Inbox, never trashes; it is made only
  by its person's OK (a tap, or their yes once the card was read to them), never
  offered to the router or a job; and Put back returns them,
  for a week.

**Draft first** (Settings → Google, off by default) takes sending away from
the model altogether: `mail_send` saves every mail as a draft, the screen
shows it as a card with Send (`src/app/draft.ts`), and only that tap sends
it, by Gmail's own `drafts.send` (`lib/mail-draft.ts`). Gmail's Drafts are
the waiting list, so nothing is stored here, and a draft from a screenless
question (Telegram, the car) waits there for the person. The card has no
Discard: deleting a draft is for ever, and nothing here deletes for ever.
A household footer (Settings → Google → Footer on mail Jarvis writes) goes
under every mail Jarvis writes, after the usual `-- ` line.

`gmail.settings.*` remains deliberately absent, and nothing above changes that —
it is the one Gmail permission that would let a single bad turn install an
auto-forwarding rule and turn a mistake into ongoing exfiltration. Note that
`gmail.modify` sits in the same *Restricted* tier Google already placed
`gmail.readonly` in, so this widened what the app can do without widening what
Google asks of it.

### More than one account

A person may link several Google accounts: a work one beside their own
(Family → Accounts → Add an account → Connect). Linking never asks which
is which. The account chosen at Google says: one already linked is that link
renewed, anything else is one more. The first keeps the key a single account
always had, so a link made before there could be two is the first and needs
nothing done; when the first is unlinked the next takes its place, so "the
first" is always an account that is there (`lib/google.ts`).

What is asked in words covers them all (`lib/google-accounts.ts`):

- **A read covers every account**, each under its address: `mail_check`,
  `mail_search`, `calendar_check`, `contacts_lookup`.
- **An action goes to one.** The account the model names (every tool takes
  `account`: an address or a distinctive part of one), else the account that
  has the message or event acted on, found by asking each, else the first. So
  a reply leaves from the mailbox the mail came to, and the answer says which.
- **With one account nothing changes**: the same calls, the same words.

The addresses are the person's own, given by Google at linking, so they are
said to the model plainly; no label is typed, and no model picks an account
for anyone by guessing. What runs with nobody asking still reads the first
account only: the morning brief, invitations found in mail, mail that needs
them, leaving in time, bulk tidying, and Chat's search.

A work or school account is the organisation's to allow. Where its
administrator blocks apps it has not approved, Google refuses at the consent
screen, and nothing here can change that.

### Mail that needs you

Everyone who linked their own Google gets a card for each new email that
needs them (`lib/mail-tasks.ts`; Settings → Google → Tasks from your mail).
Otherwise an email that asks something of them is only something Jarvis
might mention when asked, and is easily missed; a card stays until it is
dealt with. It is on by default, the owner's choice, because a quiet hour
costs nothing: no model is asked unless code found new mail from a person.
Nor does it write KV: a look always finds the last hour's token expired, and
the fresh one it gets is used for that look and dropped (`lookToken` in
`lib/google.ts`), since keeping it would be a write an hour for everyone
linked, against the free plan's 1,000 a day.

Each person's mail is looked at hourly, one person an alarm, and never in an
alarm that ran a brief, a check or meetings, since each of those uses a dozen
of its requests. Code chooses what is read. Gmail's search gives the inbox's
last two days from someone else, without Gmail's bulk categories, and at most
five threads are read a look. Each thread's last message is kept only when it
is not theirs, was sent to them by name (`sentToMe`: in To or Cc, no list, not
a crowd) and does not say a machine sent it (`Auto-Submitted`). Each email is
read once (`mailtask:<person>`): what is kept of a thread is what the search
can list again and its last message, never its whole history, which on a long
thread would push emails still in the search out of the 500 kept. What is
left goes to one model call, quoted
as data, which says which emails need them, whether a reply answers each, and
in one line, in the person's own language, what is asked and by when. Code
checks the answer: only the emails asked about, only the two kinds, and the
line without links or markdown. If the call fails, nothing is remembered as
read, and the next look tries again; the provider refusing the emails
themselves, for words in one of them, is not a failure but an answer with
nothing to read. An answer with no array to read (a `[]` inside words is not
one of none, a bare `[]` is) is asked again for each email alone, in the same
look, so one email that cannot be judged (a refusal, or its sender's words
keeping the answer from being one) holds up no other: one whose own answer
cannot be read either is let go, not asked about every hour, unless each of
several was refused alone: then it is the provider refusing all it is sent,
and all are read again. No email is asked about alone once 45 seconds have
passed (one already asked may take its own 45), since the alarm's other work
waits on it; when the time is up or the model stops answering, the rest wait
for the next look. An email that needs them but had no room for its card,
even room taken by another card while the look waited, is not remembered as
read either: it is read again at the next look with room, while the two-day
search still lists it.

Code writes the card: what the tap does ("Draft a reply to Dana about
“Budget”, for you to check and send"), why (when the email was noticed and
sent), its button, and its subject (`about`, one email). The model's line is
only the card's body: shown, never run, and read by the router only inside
the inbox tool's fence. One quiet message, not spoken, tells them, with the
cards under it in Chat. Its words are code's alone and say nothing of the
mail, because an alert goes back to the router as Jarvis's own words
(`src/app/history.ts`). Briefs and checks list the cards with whatever else
waits.

A tap agrees to the work starting, nothing more. `mail_task_start` is for an
approval only. It needs `ask`, of its person and of whoever taps, and it
starts a job on their own things with no more than `ask` and `mail`. The
job's title and brief are written by code and name the email only by Gmail's
id: the sender's name, address and subject are someone else's words, and none
of those is a brief. The job reads the email through `mail_search` by id,
quoted. It asks with `ask_person` what only they can decide, then drafts the
reply, whose Send is a card of its own (`lib/mail-draft.ts`). Nothing is sent
without that second tap.

A card waits a week (`TASK_MS`), not a day: the job reads the email as it
then is. Each look first reads the threads of the cards still waiting, and
withdraws a card whose email has a reply of theirs after it, whatever came
after that, an out-of-office say ("You replied in Gmail"), or whose email
they deleted (in the trash, which Gmail still lists in the thread) or Gmail
no longer has. A thread has one card: a follow-up that needs them withdraws
the older card. One the model says needs nothing leaves it, since only the
newest email is read, and a reply that settles the ask cannot be told from
one that does not. At most three cards come from a look, and with
eight waiting, or twenty cards of any kind (`PENDING_MAX`), no new mail is
looked for, so a full list spends nothing: mail that comes while it stays
full for more than two days gets no card. Its X ("Don't suggest this again")
applies to that one email, for 30 days. A card that lapses is raised once by
the next check, as a job's is.

It is a timed class of its own, beside the house watch, not a routine: it
runs for each person, the household switches it, and nothing appears in
Routines. Since nobody set it going, nothing they once held is fallen back
on: a person whose role cannot be read just then is not looked at. Like
everything that runs with nobody asking, it reads the first account only.

## The diary

`calendar_check` and `calendar_add` ride the same Google grant as Gmail — one
OAuth client, one refresh token, one consent. That is the dividend of talking to
Google directly rather than through an MCP server: a second service cost three
lines of scope and a tool file.

Home Assistant already exposed calendar events, so this is not a new capability.
It is the same move Tessie made for the car: take the thing that matters off the
eight-second path, and gain write access on the way.

**The reason it earns its place is the third term.** This app already knows where
the car is (Tessie) and what a drive costs right now with traffic (`directions`).
Add the diary and it can answer the question a car assistant should be best at:

> *"When do I need to leave for my next meeting?"*

Nothing in the stack could answer that before. So `calendar_check` returns each
event's **location verbatim** rather than summarising it away — that string is the
argument the next call needs, and the router is told to make the hop itself and
report a time to set off rather than a duration.

**The router is given the current time on every delegation.** A model has no
clock, and "put that in my diary for three tomorrow" is otherwise unanswerable —
it would invent a date, and a silently misfiled meeting is not discovered until
it is missed. `calendar_add` refuses anything that is not a full ISO 8601
timestamp with an offset, and refuses a start more than a day in the past, since
that is a wrong year far more often than it is a real booking.

`calendar_change` moves, renames or removes one event, by the id
`calendar_check` listed beside it: the router finds the event there from what
was said (title, day, time) and never makes an id up, and one the calendar
does not have changes nothing. `calendar.events` already allows this, so no one
links again. A moved event keeps its length; one time of a repeating event is
changed alone. Only the person's own events are moved or renamed: someone
else's meeting can be taken out of their calendar, and goes ahead for its
other guests. Guests are never emailed (`sendUpdates=none`), and the reply
says so, since telling them is mail sent in the person's name. The reply names
the event by its time, not its title, which whoever sent the invitation wrote.

Contacts is read-only and exists to answer exactly one question: which address
does "Sam" mean. Without it `mail_send` can only refuse a name — which it
should, because guessing an address is how private mail reaches a stranger. With
it, one match is used, several means asking which, and none still refuses.
Whichever address it lands on is named back to you, so "sent to Sam" can never
hide which Sam.

## Two routes to the same house

Home Assistant and Hermes both reach the house, and they are not equally fast.
The router is told the difference and picks:

| | via Home Assistant (MCP) | via Hermes |
|---|---|---|
| "how warm is the master bedroom" | **11s** | 74s |
| reads a state, operates a device | yes | yes |
| reasoning, memory, survey of the house | no | yes |

So state and control go direct to HA. Judgement used to go to Hermes; it is Jarvis's
own agent's now, and Hermes is asked only by name ([below](#background-jobs)).

If Jarvis cannot see a device, the cause is almost never the token, and it is
also **not** Home Assistant's "expose to Assist" setting. The MCP server
integration keeps its **own read/control scope**, and it answers plainly when
something is outside it:

> `Not in read scope: [...]. You can only see the entities the owner selected.`

Widen that scope in the integration's own options. `GetLiveContext` returning
only one area is the tell.

MCP servers are configured in `config/mcp-servers.json` and overridden at runtime
from KV, so one can be added without a redeploy — there is a **settings** panel in
the app for exactly that, with a per-server *Test* button that connects, lists
tools and reports the transport and latency. Use it from a phone or laptop rather
than the car; typing a URL and a token on the Tesla keyboard is miserable. A URL
or header value written as `${NAME}` is filled at call time from a Worker secret
or a value saved in the settings panel, so the secret itself is never written
into the server list or the repo. Jarvis's own keys are the exception: the
OpenAI key, the owner key and the rest are filled in only for a server at or
under an address that key is already sent to (the Home Assistant token for
Home Assistant's own MCP server, under its Base URL), so whoever edits the list
cannot aim one at a server of their own. A secret meant for an MCP server gets a name of its own,
and only the owner key can send one to a URL the list does not already send
it to: any admin can edit the list, and such a secret has no address of its
own to keep to. (Not the person who set up the family, signed in as
themselves: the owner key is the one credential no admin can make, and a
sign-in for them may predate the rule that only the owner key, or they, can
make one.) A
token typed into a header as-is stays with the URL it was typed for: a server
given a new URL needs it typed again. The URL as written, in both cases: not
only its host, which can be shared, as Nabu Casa's webhook host is, and not
where a new URL points today. And a server whose address is a setting, such as
the seeded `${HA_MCP_URL}`, is sent neither, whoever saved it: any admin can
change a setting, the list untouched, so this is decided on every call, as
`guarded()` is for settings. It still gets Jarvis's own keys under their own
rule. A server that needs a token of its own has its address written out in
full, or in a Worker secret.

One thing does give every secret out, on purpose: moving a whole Jarvis to
another place (`lib/move.ts`; the README, "Moving Jarvis"). A Jarvis that
could not hand over its saved keys and linked accounts would leave each of the
family to sign in and link again. So the old one gives a page of everything it
keeps to whoever presents `MOVE_KEY`, and to nobody else: not the owner key,
not an admin. With it go the settings it was given at deploy time, which the
new one saves as old as a saved setting can be, so `guarded()` reads them
there as it read the deployment's own here: a token still goes to the
address it went to, and one that was withheld stays withheld. `MOVE_KEY` is deploy-time only (`NOT_SETTINGS`), so opening a
move takes what deploying takes, which could already put any code in front of
those secrets; the owner key, which can change settings, still cannot read
one. Shorter than 24 characters it counts as unset, a wrong key gets the same
404 as no key, and the pages go from server to server, never to a browser.
The new one takes them in only at its owner's word, and not over anything it
already holds unless told to erase that first.

MCP tools are registered **non-strict**. Strict mode demands
`additionalProperties: false` and a full `required` list on every nested object,
and rewriting a third-party server's schema to satisfy that risks changing what
it means — the server validates its own arguments anyway.

## Speaking first

Everything else here answers a question. An alert is Jarvis starting the
conversation, which meets three hard facts: the car's tab cannot run in the
background, a GPT-Live session bills $0.05 for every minute it is open (and an
open one stops the car's own Spotify), and the repo is public, so nothing can
assume Home Assistant, a Tesla or a particular phone. Hence:

- **Always-on is server-side only.** Screens come and go; the Worker and its
  Durable Object are what is always there.
- **Nothing automatic opens GPT-Live.** A screen with no session open says an
  alert with one short text-to-speech clip (about a quarter of a cent). If a
  session happens to be open already, the session says it at no extra cost.
- **An ordered list of channels, not one** (`lib/alerts.ts`). Only the first
  two are built in, and both need nothing more than Jarvis itself: an open screen,
  and browser notifications. Telegram, ntfy, a webhook and Home Assistant are
  optional, each one setting.

**Open screens use hibernating WebSockets** (`lib/live.ts`, `state.ts`). An SSE
stream or an ordinary socket keeps the Durable Object in memory for as long as
it is open, and one screen left open all day would use most of the free plan's
daily duration allowance. With the hibernation API the object leaves memory
while the socket stays connected, and keep-alive pings are answered by the
runtime itself, so an idle screen costs nothing.

**"Open" is not "seen".** A desktop tab behind other windows is open. Each
screen reports whether it is visible and acknowledges alerts only when it is,
and an alert counts as delivered live only on that acknowledgement, within
four seconds. Otherwise it goes on to the phone. Without this, a forgotten tab
would swallow every alert.

**Notifications are Web Push written on WebCrypto** (`lib/webpush.ts`): VAPID
signing and RFC 8291 payload encryption, about 150 lines. The usual library is
built on Node's crypto module; this runs unchanged on Cloudflare, in the Docker
image and under the tests, which check it byte for byte against the RFC's
worked example. The key pair is made on first use and kept in the Durable
Object, so there is nothing to generate or paste. Subscriptions are accepted
only for the real push services, or a device token could turn Jarvis into a
relay that POSTs anywhere.

**Browsers cannot put a header on a WebSocket**, so a screen asks for a
one-time ticket over an ordinary authenticated request and opens the socket
with it. Tickets live for a minute and are spent by the Durable Object, which
is also where the socket is accepted.

`send_note` ("send that to my phone") is the one alert the user raises
themselves. It skips open screens on purpose: the screen in front of them is
where they asked. Routines — alerts Jarvis raises on its own, from the clock,
the calendar or the car — build on the same `deliver()`.

## Seeing

`look_at_camera` fetches one frame (a few, to judge movement) and returns it inside the tool's result:
the Responses API takes pictures in a function call's output, so the router
model itself looks and answers in the same loop — no second model, no extra
call — and can go on to use other tools on what it saw. The frame is also put
on screen, as the evidence. Cameras are Home Assistant's, or plain snapshot
addresses in the CAMERAS setting (`lib/cameras.ts`), so it works without
Home Assistant; a password in the address is sent as Basic authentication,
because a fetch refuses one inside a URL.

One frame cannot tell arriving from leaving. When the question turns on
movement ("is that car pulling in or out?", "watch the porch for a moment"),
the router sets `movement` and three frames are taken instead, one after
another and never together, at least 2.5 s apart from ask to ask: past the
2 s in which a camera's frame is shared, so each is a new picture. It stops at
the first failure, at a frame that repeats the one before (a camera serving a
stored still, where watching shows nothing), or when the request is given up,
and asks for none later than 8 s after the first, which keeps a slow camera to
two frames and the whole look well inside a device's 60 s wait. The screen
opens only once the frames are in, so its refresh does not compete with them
over the slow link. It is a parameter rather than a second tool: the tool list
stays as it was, and a request that offers the tool carries one short
parameter more.

A device can also send a photo with its question (docs/api.md, Photos): the
router sees it beside the conversation. The app had a camera button for this
and it was taken out after trying it. In a live session GPT-Live, which cannot
see, answered "I don't see anything" itself rather than handing the question
on, even when told a photo was waiting; and a photo from the phone was not what
Jarvis is for — its point is reaching the user's own systems, and "is the gate
open?" already looks at the gate. The API stays for devices with cameras of
their own, such as glasses. Photos came back in Chat (below) when the owner
asked for Hark's (16 Oct 2026): there a question goes to the router itself,
which sees, so what went wrong in a live session cannot. Not in a live
session.

Measured in September 2026 on GPT-6 Luna with real home cameras: correct on
whether someone was at the door, whether a parcel had arrived, the car and
its colour, whether the charging cable was plugged in, and whether two doors
were open — hedging rather than guessing on the car's make. A camera question
takes about ten seconds; a photo question about five. Home Assistant ignored
the requested width for these cameras and sent 1080p frames, which the model
scales itself; the cost stays a fraction of a cent.

Because routines can ask anything, they can look too — "every night at eleven,
tell me if the garage door is open", or a motion event from Home Assistant
answered with a description of who is there.

## Two ways to talk

GPT-Live is the premium voice: full duplex, interruptible, and billed at $0.05
for every minute a session is open, whether anyone is speaking or not.
Push-to-talk (`routes/voice.ts`, `lib/speech.ts`, `src/app/ptt.ts`) is the
economy one: speech to text, the same router, text to speech — about $0.003 a
question with OpenAI for both, less with Workers AI's hearing or the device's
own recognition and voice. Not with Workers AI's speaking: English there is
Deepgram Aura 2 at $0.03 per 1,000 characters, about $0.025 a minute against
OpenAI's $0.015 (27 Sep 2026), once the small free allowance is used. Nothing automatic ever opens a GPT-Live session; the
choice is made per screen, and switching to push-to-talk ends a live session.
Which GPT-Live model it runs on is a setting (`LIVE_MODEL`).

**Chat**, the tab beside the orb's, is the third way: for a noisy room or a
quiet one. The conversation goes to the router as text and the answer comes back as text
(`src/app/chat.ts`), so there is no speech either way and it is the cheapest of
the three — about $0.0005 a question on Luna. The router is told the answer is
read, not heard (`CHAT_INSTRUCTIONS`), so it can carry what a voice cannot:
exact figures, a number to copy, a link, a list or a table, in markdown that
the app draws as text and elements, never HTML (`src/app/markdown.ts`,
`ui/rich.ts`): a table with Copy and Download CSV (a cell a spreadsheet would
run as a formula made text first), and, only when something is asked for to
keep or read at length, a document, "# " and a title then "## " sections,
shown as a card that opens full-screen with Copy and Reply. The pages an
answer cited come with it from the web search's own citations, on the key and
the plan alike, and are drawn as cards under it, each its title and site:
nothing is fetched from those pages to draw them, so no third party sees the
screen and nothing is spent. Only typed chat is asked for any of this; voice,
the glasses, routines and jobs are not, and read only the words. All three modes share one
history, so a typed question can be followed by a spoken one; in Chat the
orb, small in the corner, still takes a single spoken question. Coming back to
the Jarvis tab returns to the way it last talked on that screen, so a
push-to-talk screen never comes back as Live.

**Photos, files and replies in Chat**, as Hark's chat has them
(`src/app/attach.ts`, `src/app/reply.ts`). "+" in the message box offers
Upload file and Take photo: up to two photos, shrunk on the device to 1600
pixels (enough to read a page in one), and two files, a PDF the model reads
page by page or a text file that reaches it as quoted data, someone else's
words (`lib/photos.ts`). Other kinds are refused with why. They go with that
one question to the router and are kept nowhere; the conversation keeps
their names, so a later question can say "that invoice". Take photo opens
the camera in the page rather than the phone's camera app, so it is the same
on a computer, a phone and the car, whose cabin camera the browser has in
Park only. Each answer has a reply button: the question then carries a hook
back to it, as Hark's do, which brings the answer into view when pressed,
and the router is given the answer's words with the question, so "close that
one" means the thing quoted however far up it was. Answers are solid and
questions see-through and quieter, so what Jarvis said stands out.

**The conversation, kept**, as Hark's chat is: what you typed or said aloud
(Live and push-to-talk), Jarvis's answers and what your routines said are
there again when the app opens, on any screen of yours. Each message is sent
to the object as it is finished (`src/app/conversation.ts`; a spoken row once
it settles), and a routine's as it is delivered (`lib/conversation.ts`).
Answers that went wrong are not kept. Chat shows the last 200 messages of the
past 30 days. Clear chat, over the conversation in Chat, takes two taps and
starts it again empty on every open screen of yours; putting the person in
use aside on a shared screen takes theirs off it. Ending a live session no
longer forgets the conversation: the next one is seeded with it.

**Kept a year, in SQLite.** Each message is a row in the object's own SQLite
(it is SQLite-backed already, so this needed no new binding), with a
full-text index over its words (FTS5, `lib/transcript.ts`): a word said ten
months ago is found in milliseconds, ranked by BM25, between days, and read
around. Hermes keeps every session for ever; measured for a busy family of
five (30 questions, 30 answers and 8 alerts each a day), that is 315 MB after
five years and 630 after ten, growing without end. So it is kept a year,
then deleted by code, a batch at a time as the next message is kept: about
64 MB, flat, and a search in milliseconds. Cloudflare bills the rows each
query reads (the free plan stops at 5 million a day), so every query reads by
an index: keeping a message reads a few rows, not the year, and a search asks
its index once rather than once a row (`test/transcript.test.ts` pins each
plan). Forgetting writes two rows a message: a busy person's year is about
50,000 of the free plan's 100,000 a day. What mattered in it lasts longer
as memory and specialties, which learning keeps long before the year is up.
What is searched is built from the words alone (each the start of a word
said), so nothing a person or a model types is read by FTS5 as its own
syntax. A year means everyone's: what is older goes whoever is talking, so a
person who has gone quiet does not keep theirs for ever. Clear chat only
empties the screen: what was said is still found, for its year. Memory →
Forget chat history deletes all of it, as leaving the family does; for one
who may not read memory (a guest), who cannot open Memory, Clear chat deletes
it as it always did. Moving Jarvis to another place (`lib/move.ts`) carries
the rows after the entries, as entries of their own. Settings → Usage says how
many messages are kept and how much all Jarvis keeps takes. The conversation
that was one record per person is copied in the first time it is touched,
then deleted.

Kept is not what the model reads. A question carries only the last twenty
turns of the past three hours (`src/app/history.ts`); sending a year of chat
with every question would make each one dearer as the chat grew, for nothing
most questions need. So nothing is "forgotten" when the chat reaches 200:
the model stopped reading those messages long before. Two things reach
further back. What lasts is memory's: the router saves it with `remember`,
and it goes with every question however old the chat is. And when someone
refers to something older ("what did you say last week about the
insurance?"), the router can read back into the kept year with `look_back`
(`tools/conversation.ts`), by words, between days, or around a line it found
before, which costs nothing until it is used. It needs
`memory.read`, as the conversation shared between devices does: the chat
says as much about a person as memory does. There is no summarising of old
turns: that would be a model call every few exchanges, and a longer question
every time, to keep what memory and look_back already reach.

**Glasses after a pause.** The Even app sends one sentence at a time and ends
its conversation at every pause, and the glasses' own thread lasts five
minutes, so "and tomorrow?" after lunch used to arrive alone. Making the
thread longer would have put a morning's exchange into "Conversation so far"
with no time on it, to be read as if just said: an old "the gate is closed"
as the gate now, a bare "yes" as the answer to a question from hours ago. So
the thread stays at five minutes, and only when it has lapsed does the
question also get the person's own glasses exchanges since 4am (OpenClaw's
day too; `G2_EARLIER` makes it an hour, a day or nothing), from the Chat
where they are kept already (`lib/glasses.ts earlierOnGlasses`): at most
three, each dated ("[Sat 09:00, 4 h ago]"), quoted as what was said, with
the rules for it. Only a message that cannot stand alone may use them; what
changes, the house and the car, is looked at again; a bare yes answers
nothing there; and an answer that relies on one starts with what it took
the message to mean, so a misreading is seen at once. Whether a message is a
follow-up is the router's own judgement, in any language: no keyword list
and no second call. It needs `memory.read`, as look_back and the conversation
shared between devices do, and reads in the
same wait as the rest of the question; Assist's house commands never see it.

**Overheard on the glasses.** The glasses hear whatever is said near the
wearer, and the Even app turns a song, the TV or people talking among
themselves into a question like any other: the router answered lyrics, and
looked things up for them. Only the words reach Jarvis, with no audio, no
speaker and no confidence, so the router judges, in the call it makes
anyway: the glasses' instructions say that anything a person would say to
an assistant is the user's, however short and in any language, and that
when nothing heard was for it, it calls no tools and answers with one word.
No keyword list, no length test, no second call, and nothing in front of
Assist, which is Home Assistant's to limit. The rule is in the glasses'
instructions rather than the router prompt, which other surfaces share and
which is cached, and the word is its own, not the routines' NOTHING, since
"Nothing." answers "anything on my calendar?". The glasses then show a fixed
line, so it is never mistaken for an answer, and the exchange is kept
nowhere, so it cannot come back after a pause; Usage counts the call without
the words, which may be a stranger's. When unsure, the router answers: a
wrong guess costs the wearer a repeat, never a dropped request.

**An open microphone, spoken.** Ray-Ban Meta glasses have no display: their
app asks `/api/v1/voice` turn by turn, and listens a few seconds for a
follow-up, or opens a live voice. Both hear whoever is near: a TV, people
talking among themselves. Turn by turn, the app says `openMic`, and
the router gets the same rule as the G2's and the same word back; nothing is
then said, the app is told (`notForMe`), and nothing is kept, on Jarvis or in
the app. A live voice speaks straight into the room with nothing to check it,
so its `glasses` instructions lean the other way from the router's: when it
cannot tell and was not just spoken to, it stays silent, since the wearer only
has to say its name again. Its handoffs to Jarvis carry `openMic` too, so the
router judges again, and a "not for me" goes back to the voice as thinking,
which it does not say. On the OpenAI key, open-microphone and glasses
questions are not stored at OpenAI: each hop carries the exchange instead, as
on the ChatGPT plan. None of this stops what is heard from reaching
speech-to-text, Home Assistant and the router before it is judged; only a
closed microphone does that.

**Around them.** Words alone are often not enough: a song's line can sound
like an order, and a remark to a colleague ("yeah, the numbers look fine")
like something said to Jarvis. So on the glasses and a spoken open microphone, the question also
carries a note of what Jarvis read about what is around the wearer
(`lib/around.ts`), in the same wait as the rest and with no model call:
- **Their calendar**, when it has them with other people now. That is an
  event they accepted or made, timed, busy and with someone else in it.
  Invitations they have not answered never count, or anyone could make
  Jarvis take them for busy. Neither do events of their own with no one else
  in them: the gym, a drive, time to work, which is when they most talk to
  Jarvis. The read asks Google for no title, description, place or name, and
  the note says only that they are with other people, not even until when.
- **What is playing near them**, with its title. In the house, these are
  Home Assistant's media players in a room (an area), read only while their
  person in Family is home; without one set, the house is not read. A player
  in no room may be anywhere (a media server's remote viewer), and an online
  service's (Spotify's) or a car's plays elsewhere, so they are left out. In
  their own car, never one shared with them, the source is Tessie's last
  state, which never wakes it, and only while someone is in the car and the
  state is fresh; that someone may be another driver, which Tesla does not
  say. Titles are someone else's words, so they are quoted. Spotify itself
  is not read: on every heard sentence it would use the quota the music tools
  need, and a speaker in the house that plays Spotify is a Home Assistant
  player anyway.

It shifts the odds, never the words. Being with people makes remarks,
half-sentences and replies to someone else likelier talk among them; it
never makes a question, request, instruction or something to remember any
less the user's, and any request is the user's, one about what is playing
too ("pause it"). When the router cannot tell, it still answers, and the
note is never mentioned or answered from. It is a user message
after the cache breakpoint. Each source needs its scope (`calendar`, `home`,
`car.read`), so a guest reads nothing. Each waits at most 1.2 seconds; a
slower read finishes after the answer, for the next sentence, and while a
source stays that slow its reads are started, not waited on. The calendar
is kept five minutes per person and isolate, what is playing half a minute,
and a failure a minute, or an hour when only the person can fix it (a lapsed
link, a Home Assistant token that may not render templates). A live voice's
handoffs do not get it, since the live voice has already judged that it was
spoken to; nor does Assist, which hears first. Like the overheard words, the
note goes to the model provider, so it carries nothing of what an event is.

**Search, by words only.** Chat's Search box (`lib/search.ts`,
`ui/Search.ts`) looks through the person's conversation of the past year (its
full-text index), memory (their own book and the family's) and mail at once,
as Hark's does, and groups what it finds as Top hit, Messages, Memory and
Mail. It ranks by words, as look_back and memory's word recall do: no model
and no embeddings, so it costs nothing
and is the same on the ChatGPT plan or a key, and it counts no fact as used.
Memory needs `memory.read` and mail `mail`; a person's own messages are
theirs to search, as they are to read. It is a POST, so what was looked for
stays out of addresses and logs, and it runs on Enter, not each letter,
which would ask Gmail every time. Mail's subjects and snippets go only to the
screen, as text, never to a model.

**The router has to be Jarvis.** With GPT-Live, the live voice re-says what
the router found in its own words and manner. Push-to-talk has nothing in
between: text-to-speech reads the router's reply word for word. So a
push-to-talk request adds the persona's manner and language rules to the
router's instructions (`spokenReplyInstructions`), and links, citations and
markdown are stripped from what is spoken (`speakable`).

**Measured, not assumed.** On production in September 2026: hearing 0.9 s,
the router about 6 s (two model hops around a tool), speaking 1.4 s for a
five-second answer. Speech is made sentence by sentence, all at once, and
streamed as each piece is ready, so the voice starts about a second after the
words are known rather than after the whole answer is rendered. What remains
is the router; its reasoning effort is the obvious next lever.

**Workers AI is optional and can fail.** It needs a binding only Cloudflare
has, so Docker never sees it, and in testing MeloTTS answered every request
with an internal error while Deepgram Aura worked. Every Workers AI call
therefore falls back to OpenAI, and the settings panel's Test speaks a
sentence and hears it back, saying which provider did each half.

## Background jobs

Everything else here has to finish while a screen waits: Cloudflare ends the
work about thirty seconds after the reply, and the router has six steps. A job
does not (`lib/jobs.ts`, `routes/jobs.ts`).

**Each step runs at OpenAI, between steps the object runs the tools.** A
router job uses the Responses API's background mode: the step runs on
OpenAI's side with nobody connected, and the Durable Object's alarm looks at it
— after 4 seconds, then less often as it runs. When a step asks for tools, the
object runs them (the same `runCalls` a live question uses, sharing
`prepareRouter` for the prompt and tools) and starts the next step. The alarm
is the same one routines use, pointed at whichever is due first. Nothing is
held open for minutes, so a redeploy in the middle loses nothing: the step
carries on at OpenAI and the next alarm picks it up.

**Nothing waits for a step.** On the ChatGPT plan there is no background mode:
the step streams in the object for up to three minutes, research ten, and a
question to Hermes takes six. Awaited in the alarm, as they were, they held up
every reminder, the house watch and the relays behind them, and an alarm past
fifteen minutes is aborted by the runtime with every open chat. So the alarm
starts each look (`Jobs.begin`) and each routine's question (`Scheduler.tick`
with `held`) and ends; `goesOn` in `state.ts` hands them to `waitUntil` and
keeps the object awake until they are done. Measured under `wrangler dev` in
November 2026, because reading the runtime's source said otherwise: an object
with nothing coming in is dropped within 140 seconds, its requests cut, with
`waitUntil` or without, bytes arriving or not; woken by an alarm every 45
seconds, it was kept for the whole of a 400 second stream. Hence a beat of 25
seconds while anything is going on. A job in hand is in memory only (`live`), so
no alarm starts it twice; cut short with the object, it is due as it was, and the
next alarm takes it up. Stopping a job lets its stream go at once. Questions of
routines are asked one after another, since they may share the one browser.

**A job's steps cache what they have so far.** A chat question marks the end of
the fixed prefix and caches only that (explicit mode): what follows is its own
and is seldom sent twice. A job sends everything so far at every step, so on a
key its steps use implicit mode, which also caches up to the newest tool
result. The mark stays, so a research team's chains still share the prefix.
The plan's route takes no cache settings.

**On the plan, the exchange is kept a row a step** (`jobitem:<job>:<chain>:<n>`,
`lib/job-chain.ts`), for the life of the job: what the step added, and what came
back. A whole copy was kept at every step, for two hours, so a long job kept its
start over and over, and one waiting on its person until morning would have
found nothing. What a step adds is kept before it is asked, so one cut short by
an update is asked again as it was, with what its tools gave and without running
them a second time, and one answered just before is taken as it stands; a step
cut short five times is given up on. A call that acts by itself (a component's
tool the owner lets run alone) is marked before it is made, and never made again
by itself: the model is told it may or may not have happened. Reads are simply
read again, and a proposal filed twice is one card. Rows are not under `job:`,
which is the jobs themselves.

**A job reads its person's own things, or the web, never both** (`Reach` in
`lib/jobs.ts`). A job used to have mail, the calendar, memory and the house beside
live web search. It cannot act, but a search is a way out: what it looks up leaves
by the words of the search, to whoever runs the page it lands on, and a mail or a
page it reads may ask for exactly that. OpenAI's own guide says the same of
reading tools and advises separate requests. So it is settled when a job starts
and held by what it is handed, not by what it is told: on the web, the searches,
the time and what a place is like, with no profile, name, birthday, family, past
attempts or other jobs' results (`unnamed`, grants of `ask` alone); on their own
things, no web search. The brief is still written by a model that knows them, and
told to give only the facts the work needs: the first trip it planned named its
person and the part of town they live in. So `start_job` looks (`tells` in
`lib/job-brief.ts`) and refuses a web brief with their name or the family's, the
house or street of a saved address, an email address or a phone number, saying
which, and it is written again without. Not the town, which prices and what is
near depend on, and not what their own message says: "look up what is written
about me" is theirs to ask. A brief they type into Jobs is theirs whole. Where they are and their language stay, for prices and
what is near. For work that needs both, the question that starts it reads the
private part first and puts the facts in the brief, which they can read in Jobs:
what leaves is then what they saw leave. What is looked up on Google's maps
(`directions`, `place_info`) and a component's own reading tools still carry words
to whoever runs them, who the admin chose. This does not cover a routine, nor a
question in the conversation, which have private reads, the web and acting
together: they are what a person asked for or set up, and somebody reads the
answer.

**The family's questions come first on the plan.** Jobs and everyone's questions
share one ChatGPT allowance, and one call refused at its limit marks the plan
limited for an hour for the house. A job that met the limit used to go on with
the key by itself, a long one at the owner's expense with nobody asked. It now
waits (`parked`): still running, nothing lost, what its tools gave kept, and due
again when the plan is, the wait not counted as its time. Moving it to the key is
a tap in Jobs, with what its tokens so far would have cost there, for those who may
start research, and only where the key may stand in for the plan at all
(`CHATGPT_FALLBACK`). From then on what runs on the key is counted apart
(`JobUsage.key`): one total priced by its last step's model charged the key for
all the plan had done, and a job moved there was out of its two dollars at once.
A question someone asks still carries on with the key as before: somebody is
waiting for it. One person's jobs may use so much of the plan
a day (`DAILY_PLAN_TOKENS`, counted by code, since OpenAI gives no figure for what
is left), six run in the house at once, and three are looked at at once (a job's
helpers each count). What
the numbers should be is a guess until there is a month of real use.

**Out of its budget, a job writes what it has.** One that reached its 25 steps
or its 20 minutes was stopped, and everything it had found went with it: a job
that had read forty pages and one that had read none both came back as "it took
more than 25 steps". Now each limit (`outOf` in `lib/job-guards.ts`: its steps,
an hour, 60 searches, two dollars of the key) is kept on the job as `cut` before
the step in hand is looked at. If that step turns out to be its answer, it is an
answer. If it asked for more tools, none is run, and one more call, with no tools
allowed, is told what ran out and to write what it has, what is missing first.
What comes of it is **Part done**, a failed job with a result, whatever the model
calls it: the alert, Jobs, the brief, Usage and past attempts all say so, because
a report that stopped half way reads exactly like one that did not. Told once
and still asking for tools, it is stopped as before. The step a job is on when
its time is up is let finish, at most fifteen minutes. A research report written
this way is checked like any other; a team's chains keep their own limits, since
their merge is that last call already.

**A job's card is its person's, its checklist its own.** A job of any size first
calls `job_plan` (`lib/job-tools.ts`): what they will have, the limits it keeps
to, what it assumes without asking, and a short checklist; it then
ticks lines as it goes with `job_tick`. Both are kept while the step runs (`say`,
`Jobs.note`), not when it ends: on the plan a step streams for minutes, and
somebody may be watching. There is no approval and no step editor. It starts at
once, and the card may be changed while it works: what they type reaches it at
its next step as their own message, and nothing else does. A line of the card
was the job's own words, perhaps taken from a page it read, so a line struck out
goes quoted, one left as it was is not repeated, and the job may set the card
only once. An answer given before it has heard them is not the end, nor is one
that leaves lines of its checklist neither done nor dropped, which it is asked
about once: that much code can check, and a vaguer "are you sure" only makes
work. The checklist is also what its budget goes by: past 25 steps it goes on,
to 60, only while a line was ticked in the last ten (`outOf`). The model ticks
its own lines, so this can be gamed; 60 steps and the hour are the limits that
hold. What a job may do is said on the card by code (`src/app/jobWords.ts`), from
what it was handed. It is drawn in Jobs and under the job's pill in Chat
(`ui/JobLive.ts`), which asks the server every four seconds, only while the page
is seen and the job works. A Chat screen that asked through a device's token is
not shown the job its person started, so its pill is as it was.

**A project is a name, a few rules and files** (`lib/projects.ts`), for jobs that
belong together: thin on purpose. A job in one, by the box in Jobs or by being named in
what its person asked, is given its rules, as their words, for only they can write them;
its files, to read with `project_read` or in its folder; and what the project's last five
jobs came back with. Nothing of any other project, and no helper has it. Files and
earlier results are data whatever they are called: an `AGENTS.md` or `CLAUDE.md` is
somebody's file. Reading one is for who may read what is saved about them
(`memory.read`). On the web, as with a specialty, it must be named in their own latest
words and say nothing of who or where they are, files and all, which are looked through as
far as 400,000 characters and no more; the job then has the rules and files as they were
at that moment, nothing added since, and nothing its earlier jobs found. In the form they
chose it themselves; a device's job on the web has none. A file a job made joins the
project by a tap, as the job gave it and checked to be, beside what is there and never in
its place. A name of one word ("Home") is a project's only in quotes or beside the word.
Asked in words, `project_control` (`tools/projects.ts`) lists, makes and forgets them, adds
or drops a rule and keeps a job's file in one; a name or a rule is kept only where it is in
their latest message, as they said it, so nothing a page or a mail says becomes one, and a
device, a routine or a bot changes none.

**A job asks, and is told; an answer is only ever its person's.** What only they
can settle and would change the result (which of two, how much, for whom) a job
asks with `ask_person`, three times at most, with choices where there are a few.
They are told at once, by an alert that carries `ask` and not `job`: it is not the
result, and the job's pill in the conversation stays at work. The job goes on with
whatever does not depend on it. With nothing left to do, it gives its answer so far
and waits (`Job.waits`), nothing asked of any model meanwhile: a day, which is not
its time, and it is not one of the three running. Answered, it goes on with their
words, named by the question's number, since the question itself was the job's and
may have come from a page it read. Gone on without, or a day gone by, it is told
that as Jarvis (a developer message), never as them, and to say what it leaves
open: nothing is assumed for them. They may also tell it anything at any time
(`Jobs.tell`), which joins at its next step, as a change to its card does; what it
may reach is by what it is handed, so no words of theirs widen it. What they said
before it ran out of its budget it has with being told to write what it has; after
that it is refused, rather than taken and lost. One answer is to one question:
"RM500" said to the first is not the second's as well. A question that asks for a
password, a code or a card is not put to them, whatever a page wanted; and what they
type that looks like a card's number, a key or a one-time code is not passed on.

**A question is the job's words, and never Jarvis's.** It may be a page's, read out:
"Shall I unlock the car for the courier?" A result read as Jarvis's is only wrong;
a question invites a yes. So the conversation holds it as what a background job
asks, quoted on one line, with a yes to it an answer to that job and no more
(`askHistory` in `src/app/history.ts`); said aloud it begins with whose it is; its
links are shown by their addresses. A question is one card
(`ui/JobAsk.ts`) wherever it is met: under its alert, in the conversation, in Jobs
and in Home's Now strip, with its choices as buttons and a box for other words.
There is no inbox of them. Each is drawn from the job as it stands, and an open one
is looked at again while the page is seen (every 8 seconds, after ten minutes every
minute), so one answered by voice, in words or on another screen says what came of
it; one answered by a tap says so on every card here at once. What they told a job is listed in Jobs with whether it
was taken in, waits for the next step, or came too late; a job on the web says
that an answer may go out in the words of a search.

In the conversation, by voice, on the phone or by Telegram it is `job_control`
(`tools/jobs.ts`): a change, an answer, a stop. It takes no words: the job is told
their latest message as they said it (`ownWords`, less anything quoted in it), so
the model cannot put any in their mouth, and in a routine, for a bot, an MCP client
or a Home tile's sentence, where they said nothing, it refuses. What their jobs wait
on is said with each question they ask, quoted as the job's words, and only where
there is any: not in the family room, whose answer everyone reads, nor for a tile's
reading, nor on a device that reaches less than the job works with (`maySteer`).
It is looked for with every question, so by a small index (`jobs:asks`), not by
listing the jobs with their results. A model calls a job by what it was about ("the
power bank comparison") and not by its title, so it is found by most of its words;
an answer, where only one question waits, whatever it is called by, and a change or
a stop only by more than a third of them, since neither is given to whatever is there.
It took `control_home`'s place among the tools: that one, changing the house
through Hermes, was a last resort of one to four minutes that a live voice session
was let go for, and Home Assistant does what it did. It also removes one of theirs, and
tries a finished one again harder (below).

**What waits for them, asked.** `inbox` (`tools/inbox.ts`) says what the Inbox lists:
their jobs' questions, the cards waiting for their OK with whether each can be undone,
what will be put to them later, and what can still be put back, all quoted. It reads one
card whole, declines one and puts one back, in their own words and as a tap's would:
what the card needs, they must still have. A device is told none of it, as
`/api/hub/` is a person's, and Telegram is one.

**A card that can be undone is approved in words.** On the glasses there is nothing to
tap, so a card whose call can be undone (a site published, promotions archived, the
car's climate started) is approved by saying so, as a tap would approve it and with its checks.
It is read to them whole first, and recorded as heard with a hash of what they had said
(`proptold:`, `Proposals.heard`); only what they say after, within ten minutes, approves
it: a yes in the very message that asked for it is none, so the model cannot read it and
approve it in one turn. What approves it is their own words (`ownPart`), never a page's,
a mail's or a tool's, and never in a routine, for a bot or an MCP client, where nobody
spoke. One that cannot be undone (a mail sent, a pull request opened, the house) still
needs the tap, and "let jobs do this without asking" stays on the card. It is recorded as
a tap is (`by: "tap"`, by its person), so Put back is offered on every screen alike.

**A result says first what it lacks.** A confident report hides its holes, and
nobody watched it being made. So an answer begins with its summary, then what was
asked for and not got (`MISSING:`) and what was taken for granted (`ASSUMED:`),
kept apart from the result (`flagsOf` in `lib/job-results.ts`) and shown before it
in Jobs, the alert and whatever reads it back. Code does not leave this to the
model: a checklist line neither done nor dropped is missing whatever the answer
says, and with no word of its own, the lines it dropped and the card's assumptions
are. An address in the answer that was on nothing the job read (`markUnseen` in
`lib/links.ts`: its tools' answers, the pages its searches opened, gave or cited,
its brief) is followed by "(not checked)"; nor does one count that a call named and its
answer only said back, its own list included. One with no query is on record with any
address of that page; one with a query only as it was seen, since a query can
carry anything. Jobs shows the whole address beside a link's words, so a name
does not stand for somewhere else; a research report's are its searches' own
citations, listed at its end, and stay as they were.

**The stronger model only for hard work.** An ordinary job runs on the router's
model; a thorough one (`mode`) on research's, thinking hard, when somebody asked
for it or the work is many things to weigh together. It costs many times as much,
so it is the family's to start (`routines`, as research is), five a day for a
person, and no job is moved to it by itself.

**A job does not go round in a circle, or carry what it has no use for.** The
same call with the same answer three times running has that said in the answer,
the fifth is not made, and at eight the job has nothing left to try and writes
what it has (`runGuarded` in `lib/job-guards.ts`): compared without the fences
round quoted text, whose marker is new each time. A tool's answer past 40,000
characters, about ten thousand tokens, is cut as it arrives (`lib/job-results.ts`),
because a job sends its whole exchange at every step and one long list would be
paid for at each. Cut once and never edited afterwards: an exchange changed
behind the model is no longer cached, nor what it answered from. The rest is kept
beside the exchange, and `read_result` reads on in it or finds a word in it, always
quoted again, since a cut can take the fence's end with it. A short answer is kept under
a number too, for a job that goes on in a new conversation (below). These tools, like a
research team's `share_findings`, are added to a job's own request and are never
in `ALL`: no question in the conversation carries them.

**A job that outgrows one conversation goes on in a new one.** At about 200,000 tokens
of input (`FRESH_AT` in `lib/job-checkpoint.ts`) a step is asked, after its tools have
run, for a short note, without tools; then the job begins a new conversation, three times
at most. What that holds is made by code: the task; everything its person told it, word
for word and as theirs; its project and specialty, given again (their files are in its
folder as it has them now, and are not put there twice); and a record of the card, the
checklist, what it asked them, what it did, what it looked at with the number each answer
is read again by, what it proposed and gave, its helpers' reports. What it did is never
let go for what it read, and one cut short is said to be. A page read on the web is not
kept, only what was searched for, so the note is asked for what matters of it. The note is
the one thing a model writes, of what code cannot know (what it found and decided, what is
open, what it has not checked), and goes back inside the record's marks as the job's own
and unverified: it is made from all the job read, and one page's sentence must not come
back as its person's. If the note fails, the record does without it; and a conversation
that proves too long for its model, short of the mark, goes on the same way. A summary
written whole by a model, as most agents make one, loses the person's words first. A step
that searched is counted once for each turn the model took inside it, since OpenAI's count
adds them up. On the plan each step of it is kept before it is asked, so an update or the
plan's limit in between costs nothing; on the key, as with any step there, one cut short
just then is asked again. Past the last conversation it may have, a job writes what it has.
A helper's work is short enough to need none, and research keeps one conversation, which
its check reads.

**A job may have helpers, when it is asked for.** Some work is several pieces that
do not wait on each other (three villas, four months of mail), and one chain does
them one after another, each step sending everything the ones before it read. So an
ordinary job started with helpers (`help`, `lib/job-helpers.ts`) may once call
`delegate` with two or three parts. Each helper is a chain of its own on the job's
record, as a research team's is, with a conversation of its own; the job waits, and
the call is answered with their reports. It is off unless it is asked for, by the box
in Jobs or in words ("with helpers"): it costs several times as much, and nothing here
yet shows which kinds of work it is better at than one agent
([the twelve tasks](agent-tasks.md) are for that). In words, whether they asked is the
model's reading; code holds it to messages with words of theirs, so never a routine, a
bot or a forwarded mail, and to those who may start research. Hence also no second
giving out, and no helpers of helpers.

A helper has less than its job, never more, and by what it is handed rather than
what it is told (`request` in `routes/jobs.ts`): the same side of private and web,
the reading tools alone, and none of what asks the person, proposes, looks into
their memory or past jobs (`recall`, `job_results`; nor is it given their profile, or
what was tried before) or gives work out. Its brief is written by the job, which may
have read a page that wanted something. So it goes between marks it cannot write, as
the job's words and not the user's, to be done as far as it serves the person's task,
which goes before it whole, as theirs; and the worst such a brief can ask for is what
the job could have done itself. What its person says meanwhile reaches every helper at
its next step, as it reaches the job.
 What a helper reports is what it read: cut to 9,000
characters, quoted, and said to be unchecked, with what it shared with the others
on the board teams share on. An address it saw counts as seen by the job; one it
was only told of, or only named, does not.

They work at the same time, unlike a team's chains, which are looked at in turn.
A look is at a job or at one helper of it (`lookOf` in `lib/jobs.ts`), each with a
signal of its own, so a slow one holds up nothing, one can be stopped alone, and
helpers count among the three looked at in the house at once. On the plan a helper's
next step is due the moment the last ends, so a free place goes to whoever has waited
longest (`inOrder`): first come first served, three helpers kept every place, and
another person's job first got one twelve minutes on. Looks at one job run beside each other, so whatever they change
is changed one at a time on the record as it then stands (`edit`), as is what
their person does to it: two saves of a copy read earlier would each lose the
other's. While any works, the job itself is not due. A restart finds each chain
where it was. One refused at the plan's limit waits for it and the job with it;
another's step that was already streaming may still end, which does not end that
wait, nor make it the job's time.

Their budget is the job's: 15 steps each, and for all of them 40 minutes, 45
searches or $1.50 of the key, so that a third of the hour and a quarter of the rest
are left to check what they brought and write from it. Out of that, a helper is told
to write what it has, as a job is, and what it wrote is its report: part done, which
code says, to the job and on the screen. One whose step does not end is let go a
quarter of an hour on; the job is not looked at while its helpers are, so nothing
else would end it. If the job is itself out by the time they are done, their reports
still reach its last call. One that fails three times running, or is stopped, says
why in its place, and the others go on.

**Trying harder is asked for.** A finished ordinary job has **Try again harder**: its
brief, with what its person said to it meanwhile, in the New job form, set to the
stronger model. Nothing starts until they press Start, so nothing is spent because
a model judged its own work poor, and they can mend the brief, which is often what
was wrong. Asked in words ("try that again, harder"), `job_control` starts the same
brief at once (`harderOf` in `lib/jobs.ts`): their asking is the press of Start, and on
the web it is looked through again for who they are, its project as it is now. What they answered it and what they changed on its card are left out, and
the form says so: those were to the job's own words, which would come back as theirs.
What came back the first time does not go with it either: an answer to improve on is
an answer to be anchored by.

**Read; propose, never act.** A job runs with nobody watching and reads text
written by others — web pages, mail — so it reads with Jarvis's reading tools
and the MCP tools whose names say they read (`ha_get_state` in,
`ha_call_service` out; an unknown name is out). What it would do, it can only
propose (`lib/proposals.ts`): each tool that acts is handed to it as a held
copy, the same name and arguments, whose run files that one call for the
person who started the job, and the real run is never among its tools. It
cannot be talked into sending, deleting or unlocking, because nothing it has
can. The person approves with a tap, on the card the job's result brings
(`routes/proposals.ts`, under the ordinary sign-in), or, for a call that can be
undone, in their own words (`inbox`, below), and the stored call runs
once, with no model, with no more than the job had, its maker still may and
the approver may, and never Hermes or a screen. The tap only claims it: the
object's alarm makes the call (`Proposals.tick`), so a slow one (waking the car takes up to a minute and a half) finishes
whether or not the screen that approved it stays, which a Worker's
`waitUntil` (about 30 seconds) did not. The calls are made one at a time, in
the order they were tapped, beside the rest of what the alarm does, so a car
waking holds up nothing already due; what comes due meanwhile waits for it.
A tap made while the alarm is busy (a brief, the house being looked at) waits
for it: one not started within twenty minutes, longer than an alarm may run,
is not made at all. A call is taken off
the queue before it is made, so one cut short by a deploy is never made
twice, and reads as failed. It runs only as its card says:
a card shows the whole call or the call is not filed, and one that would now
read otherwise (another car first in their list, a car renamed) is refused and
keeps waiting. How risky a call is, code works
out from the tool and its arguments, when it is filed and again when it is
approved: a tool says so in its `propose` field (a car command another undoes is
reversible, unlocking is not), and every house or other MCP call that writes is
irreversible, since Jarvis keeps no list of which of the house's services can
be undone and Home Assistant decides what each does. A job's email is only ever
drafted, and its sending proposed (`lib/mail-draft.ts`), so mail has one way
out, Send. A brief proposes too (`lib/brief.ts`), but what it puts to the
person code chooses, never a model: an answer to an invitation left
unanswered (Decline when it clashes, else Accept; a one-off's card waits no
longer than the meeting's start, an all-day one's until its day is out, and
the tap refuses after that; a repeating one's, answered for the series, a
day), and
archiving old promotions. Its cards are filed before its one model call, so they wait
whatever becomes of the opening. Each has a subject (`about`): one waiting
already is listed again rather than filed twice (unless it has under two
hours left, as yesterday's from a daily brief has, and a fresh one would
outlast it, when the fresh one takes its place), one tried in the last week
is not offered, and its X ("Don't suggest this again") is remembered for 30
days, from the stored record, never the request. A job's "Not now" is not
remembered, so a dismissal never blocks what the person or their job asks
for. Each card's button says what it does ("Lock", "Send", "Archive"), and an
approval checks the button against the stored call as it checks its words.
A call may also be for later (`lib/later.ts`): a job's held tool takes
`later` (at a time, before an event it names by its start in their local
time, only for a job that may read the calendar, or on getting home or
leaving), which code turns into a release, finding the event in their
calendar itself; an event's title, someone else's words, never goes back to
the job's model. A brief stages the car's climate before the day's first
event with a place (one for each event; its X stops any for 30 days, and
drops those waiting). Until then it is kept apart (`propstage:`), so nothing
lists it as waiting, nothing approves it, and a standing permission never
makes it. The object's alarm puts it to them (`Proposals.tick`, after the
approved calls): an event read again first (moved once, it waits for the new
time; cancelled or moved again, it is withdrawn), its person still in the
family, its call still as its card says, its subject not dismissed. One Home
Assistant template a minute looks at everyone waited on for home, and a look
that fails is made less often, as a watch's is; arriving is home after away,
so someone home already is not "arriving". The card is written before its
"Ready now" alert is sent, so a retried alarm never says it twice, and one
whose time has passed is kept as not needed, unsaid. The card waits a day,
no later than half an hour past its time or its event's start; the alert
lasts as long, so quiet hours past that drop it.
A routine may also put meetings emailed to its maker in their calendar
(`lib/meetings.ts`): asked for by them, it is what they set up to happen, so
it adds and says rather than proposing. Their addresses are the account's
and each the mail was delivered to (`Delivered-To`): work mail forwarded to
Gmail is still theirs. A real invitation (an .ics naming one of them as a
guest) is read by code, with no model and no limit on how many were asked:
Google Calendar adds one by itself only for the address it was sent to, never
one forwarded from work. Otherwise code chooses what is read (Gmail's search
for a meeting's link, then sent to them by name: one of their addresses in To
or Cc, no mailing list, not a crowd), so mass mail never reaches a model; one
model call a run reads the rest, quoted as data, and code checks its dates.
Each email is read once (`meetseen:`), one Google would not take is tried
again, and a time already taken in the calendar (Google added it, or they
did) is left as it is.
Mail that needs them is different ("Mail that needs you"): a model helps
choose those cards. Code picks what is read, and writes the card and what it
would do; the model only says which of those emails need them, and its line
is shown on the card, never run.
Routines otherwise act as they always have: they are what the person set up
to happen, and nothing here stands in front of the house when it is asked
directly. The decided proposal is the audit: who, when, and what came of it.
Once someone has approved a reversible call and it ran, they may let their
jobs make that one kind without asking ("car_command:lock", one mail action,
a calendar event): the kind is taken from the stored record, never from a
request, and an irreversible call, or any house or other MCP call, always
asks. Such a call is still recorded, run once even if a step is tried again,
and reported with the job's result.

**Hermes, the same way.** A question to Hermes takes one to four minutes, and
used to hold the car's tab open for the answer; closed, the answer was lost.
`ask_hermes` now starts a Hermes job and returns at once; the answer arrives as
an alert, and alerts join the conversation, so "yes, do that" after Hermes asks
something still has the question to refer to. A finished research report can
go with the question (`from`), and it goes quoted as reference, never as
instructions: it was written from strangers' pages, and Hermes can run
commands at home. It is handed over only when the person asks, never
automatically when research finishes, so what reaches a machine that can run
commands is always something they chose to send.

**Hermes only by name.** It used to be sent code, and work on the computer it lives
on, unasked, since Jarvis could do neither. Now a job builds and makes files itself
([The workshop](#the-workshop)), so Hermes is asked only when its person names it, and
code holds that, not the prompt (`tools/registry.ts`): where a model chose the call,
their own latest words must have the name in them, as it is typed or heard in any script;
not in something they forwarded. Without it, they may be answering Jarvis's question about
what they asked of it just before, or what Hermes came back with (two hours after an
answer, twelve after one that took too long to wait for, which it may report by an alert):
neither counts in a turn that read what someone else wrote. A tile's tap is a person's,
with no model to have the idea, so a tile is only made to ask it where their own words
named it then (`tools/panels.ts`). It can run commands at home, and a page a model read
must not be what sends it there.

**Research is checked before it is sent.** Research is the same loop on a
stronger model (`RESEARCH_MODEL`) thinking hard, told to search widely and
write a report, with a Sources list made from the web search's own citations.
A report written from many searches can carry a figure no page gave, and
whoever reads it later has nobody to ask. So when the report is written it is
kept on the job as a draft, and one more turn of the same chain, with web
search still on, checks it against its sources and gives the whole report
back, corrected, ending with a "Checked:" line when something changed; the
check's own pages are listed first. Once the report is written the job gets
ten minutes more, however late it was written. The check never costs the
report: if it cannot start, fails, runs past the job's time or step limit, or
answers with notes rather than the report, the report goes out as it was
written. It makes a report cost more, by how much is to be measured: the Jobs
panel shows each one's real cost.

**Research into a table, as Hark's wide research.** "The 10 cheapest genuine
Xiaomi speakers, with seller and rating" is a research team that fills rows
(`lib/research-table.ts`): the plan fixes the columns and splits the list
between the teams (by brand, region or shop), each team gives one line per
item it found, and the merge and the check give the rows back as JSON, which
the job keeps apart (`jobtable:<id>`, at most 100 rows and 256 kB) to download
as CSV. The cells come from strangers' pages, so a cell a spreadsheet would
run as a formula is made text. A plan that gives no columns, or a merge that
gives prose, makes it the ordinary team's report, so nothing is lost.

**Research as a team, in one job.** Asked for in so many words, three teams
research the brief at once, each a chain of background responses of its own on
the one job record (`team`, beside `engine: "research"`). One record means a
team run is one of the three running jobs, one alarm steps it (its `nextAt` is
the earliest any team needs), one cancel stops every chain, and Settings →
Usage counts it once. First one call with no tools plans three angles for this
question (a purchase wants makers, owners and the case against; a trip,
getting there, staying and doing); if it cannot start, fails or answers with
anything but three good angles, fixed ones are used, so planning never costs
the run. The angles come from the user's own brief, so each reaches its team
as a user message after one fixed developer message, and the three teams share
one cached prefix. Web search runs inside a single response, so a team comes
back to the object only when it calls a function: `share_findings`, offered to
the teams alone, is that moment. What a team posts goes on the job's board, at
most four each, and the answer carries what the others posted since it last
asked, never its own. That answer is a tool output wrapped by `asQuotedData`,
never a developer message, because it was read on strangers' pages. When no
team is working, or after 35 minutes, one call with no tools merges the
reports, the board and the pages they cited, all quoted, and the result is
checked like any research report. Work is never thrown away: a team that
fails, throws three times running or passes its 12 steps is stopped and named
to the merge while the others go on; a failed merge sends each team's report as
written; a failed check sends the merged report. The owner chose to count a
team run as one of the month's research jobs although it costs about three
times as much (roughly $4–7), and to allow one at a time.

Measured on production in September 2026: a three-dashcam comparison with web
search, 57 seconds and about $0.004; a question to Hermes, 12 seconds; "look
into EV-charging cashback and let me know", said aloud, became a job the router
started itself and finished in under four minutes.

## Routines

A routine is a trigger — a moment, a time of day, an event from outside, or
"when to leave" for calendar events — and an action: a fixed message, or a
request Jarvis carries out then, with the answer sent as an alert. Shapes and
time zones are in `lib/routines.ts`, the running in `lib/scheduler.ts`, "leave
now" in `lib/leave.ts`.

**One alarm, pointed at the earliest thing due.** A Durable Object has a single
alarm. After every change and every run it is set to the earliest due moment;
the handler runs what is due and sets it again. Alarms survive restarts and
redeploys, run on the free plan, and work the same in Docker's workerd. No
Cloudflare Cron Trigger is needed: the calendar is re-read every 15 minutes by
the same alarm, only while a leave routine is on, and a routine on a cron
schedule ("0 8,12 * * *") is one more next time on it, worked out in the
deployment's zone as a daily one's is. Its minute is one number, so it runs at
most hourly: an `ask` is a paid answer each time.

**A pinned Mac command** is the one routine that reaches a Mac: exactly what
its person pinned, run by code at a time they set, with no model ("Pinned
commands", under "The Mac").

**A log beside the routine.** Routines → Past runs shows a routine's last 20
runs, with what each said, kept under `runs:<id>` rather than in
the routine: the routine's stored shape stays as it was, and `lastRun` stays
too, because `GET /api/v1/routines` returns it and the event cooldown reads it.
A leave routine's calendar reads ("calendar read 10:15: …") are shown as its
last run but not kept among its runs, or a read every 15 minutes would push
the warnings out.

**It is also what an if-important ask remembers.** Each run is a fresh
answer, so "anything important in my mail in the last hour?" found the same
message every hour it stayed in the inbox and told it again. Such an ask is
now given, after its question, what its runs of the past 36 hours told (a
day and a half, so a daily one sees yesterday's), fenced as data, and told
not to say any of it again unless it changed (`toldBefore()` in
`lib/scheduler.ts`). Only what reached someone counts: a message that was
not delivered may be said again. It is the routine's own log, not memory:
memory holds facts about the family, not what was said to them, and costs
no extra answer. A run keeps up to 1,500 characters of what it said, enough
for a whole message.

**What a routine says is in the conversation too**, as Hark shows what its
checks found: under a pill with the routine's name, on the asking side, hooked
to its words, and pressed, the pill opens that routine in Routines
(`src/app/fromRoutine.ts`). Its alert carries the routine's id. On a screen
that is open it arrives with the alert, whichever tab is up, so "check my
email every morning and tell me what matters" lands where the answer can be
replied to. It is kept in its maker's conversation as it is delivered
(state.ts, `lib/conversation.ts`), so a screen that was closed shows it when
it opens. Each is shown once, and goes into the history, so "reply to that
one" has it to go on.

**Handled before it runs.** An alarm handler that throws is retried, so each
routine's next time (or its "done") is written before its action runs. A retry
can skip a message; it can never send one twice.

**Late is not the same as never.** If Jarvis was down, a 7:30 briefing that
wakes at noon is skipped and recorded as missed, but "call Mum at five" given
at six is still worth giving — marked with when it was due.

**A routine never outgrows whoever made it.** It keeps its creator's grants,
and a request it makes at the time runs with exactly those. A device allowed
only the house cannot schedule a question that reads the mailbox. Text arriving
with an outside event reaches the router fenced as data.

**Running a request from the object without calling itself.** A routine's
request runs the ordinary router (`run()` in routes/delegate.ts) inside the
object. Anything in there that reaches state through `stateStub(env)` — memory,
alerts — is handed the object itself rather than a stub, so it is a plain
method call, not a request from the object to itself.

**A routine may start a background job** (`job`), for what takes many steps: on their
own things or the web, as any job, ordinary or thorough, never one that makes files or has
helpers, which are for when somebody asked. At a time only: an event may be a component's
words, and a watch or a page's a stranger's, and none of those is a brief. It runs as its
maker, no further than they may reach now; its brief, when set up by asking, says nothing
of who or where they are if it is the web's. The scheduler only starts it: its result, its
questions and its cards are the job's. One still at work is not joined by another; one
that only waits for an answer is. Set up by asking, it needs the person's own words in
that message: an event or a page read there is not to make work that comes round. It may
be given less of the API key than a job's $2: spending is known once a step is over, so it
stops at about that, and says what it had used. And it may have a last day, which any
daily or cron routine may: something set up for a month should not need remembering to
stop. That is a date, kept as one, whatever the time zone is by then.

**Watches cost nothing; a page watch a little.** A watch is a Home Assistant
template checked every minute, with no model. A page watch, set only from a
panel's tile, reads a public https page at the tile's own pace, at most hourly:
the page fetched, then the cheapest model with no tools asked YES, NO or
UNKNOWN. Both say their message once each time their condition comes true, and
a page's message carries the reading it rests on. Each is tried once before it
is kept, and a page watch's try is its first look, so one already true is said
at once. Ten of each at most. A page whose words are the same as at the last look is
not read again: what it said then is what it says now, and that look is free. The model
is told nothing but the page and the condition, not even the time, so nothing else of
what it answers from could have changed; with other instructions or another model, after
an update, it is read again, as it is when the watch is switched off and on. A look that
could not say, or failed, is not kept: the next one asks again.

**"When I get home" is a watch on their person.** Asked to do something when
they get home or leave, the router says so (`arrive_home`, `leave_home`) and
code writes the watch on their Home Assistant person from Family, never one
the model typed. It is said on the change, not because it is already so (a
watch's `onChange`, kept in its state): made or switched back on while home,
it waits until they have been out. Two minutes count either way, home or out,
so a phone's position wavering at the gate, or for a minute while they sit at
home, is not a second homecoming. While Home Assistant starts up the person
reads unknown, which counts as not read, so a restart is not one either. Only
their own: someone else's getting home is a watch on that person. Without
their person set, nothing is made, and they are told where to set it. Without
Home Assistant, or for someone who may not read the house (a child), it is an
event their own automation or phone sends, as before. A routine keeps the
person it was made with: after Getting home changes, it is made again.

**A brief is written by code, opened by one answer.** A routine's `brief`
action (lib/brief.ts) reads what its maker may reach and has set up: one read
of the calendar for its clashes, free time and invitations left unanswered
(lib/agenda.ts), the weather from Home Assistant, the car from Tessie's last
state without waking it, the day's orders and a count of old promotions (from
ids alone; only when an archive card is filed anew are five of them read, for
sender and subject on the card, never for the model, lib/mail-bulk.ts), their
jobs, and what
waits for their OK. Each source has ten seconds, and one that fails is a line
saying so. The document is built from those in code, so what it says of the
day is what the sources said; a model writes only its opening, at most 240
characters, from the whole day fenced as data, with links taken out. That is
the one model call, made only with a plan or a key; without one the brief goes
without an opening. Daily or once only, two each, and one an alarm: a brief is
a dozen requests of the alarm's fifty, so a second due at the same minute goes
in an alarm of its own straight after.

**A look around speaks only when it is worth the interruption.** Proactive
agents (Muse, dots, Claude Duet, Hark) share one shape: look on a cadence,
judge whether anything is worth interrupting for, and offer rather than act.
A routine's `notice` action (lib/notice.ts) is that shape on what Jarvis
already has. Code reads what a brief reads, over the next 24 hours rather than
the day, and one small answer judges it, from those facts fenced as data, with
what its maker was already told today beside them (their brief, earlier looks,
kept under `noticed:<person>`, each with what the run that said it could
reach: a look is shown only what runs reaching no further said, so a brief
that read the mail is not passed to a look made where mail cannot be read).
NOTHING sends nothing, and an answer that fails is a failed run. It calls no tool and
files no card, so nothing it reads can talk it into doing anything; cards
already waiting go with what it says. How often it looks is its schedule, at
most hourly as any cron is, so "check on me less" is that routine's schedule
changed: one each, and another replaces it, keeping its id, when made where
as much can be reached. A person's own
setting for it was considered and left out: the schedule already is one.
Whatever the schedule, it says at most four things a day to one person, and a
look past that is not made at all, because each look is a paid answer. It is
one an alarm with briefs, for the same reason.

**A look follows up on what was left open.** Beside the day it is given the
threads left open within the last day: a message to family that ran out
unanswered, one still unanswered after its sender was told, a job's card or
one from their mail that lapsed without an OK, and a call they approved that
failed. Each is put to
the model once, remembered by id under `looked:<person>` (a look held back by
the day's say puts none, so it leaves them for the next), not by time: a call
tapped before a look and failing after it would fall between two windows. What was already reported is left out:
a group's answers (its own alert), a rota's (it comes round again), an
escalated one (the whole family was told), a brief's card (the next brief
offers it again), and a call allowed without asking (its job's alert said it).

**What a look says can be answered.** Under its words in the conversation are
Not now and Less of this (`src/app/look.ts`, `POST /api/hub/looks/answer`).
Not now makes no look for three hours, so it costs nothing. Less of this keeps
what that look said for 30 days, at most 20, beside what they were told today,
as something like which not to raise; it is the server's own text, found by
the alert's id in the person's own conversation, never words the request
sends, and it carries what the look that said it could reach (as kept with
what they were told that day; on a later day, its routine's grants, which
reach at least as far), so it is never shown to a look that may not read what
it came from.
It is kept with the look, not in Memory: it is a look's words, built from
mail and events, and Memory goes into every request.

**A habit is offered as a routine, once.** When someone asks the same thing at
about the same time on three different days within two weeks, a card offers a
routine that asks it for them a little before (lib/habits.ts). Code alone
decides, with no model call: the words overlap by three quarters, the tools
used were the same, and the times are within 45 minutes, either side of
midnight. A request of fewer than three words that count ("check it again")
is a follow-up, and one longer than 120 characters is not offered, as cut it
would ask something else. Only what the router
marks as a person asking for themselves is noted (`RunOptions.habit`: voice,
typing, glasses, `/api/v1/ask`, Telegram's own messages), never a routine's,
a panel's, a job's, the family room's, a bot's or a forward; and only an
answer made with tools a routine can use, as the router's own list names
their scopes (`noteworthy`): reading, mail, the car, memory, the house
(Assist's answers, Home Assistant's tools), other servers' tools, whatever
they change, since the routine is made only on a tap, with no more than they
could reach, and what the house may do is set in Home Assistant. Not one that
drew on a screen or asked Hermes: a routine runs without both
(`askForRoutine`), so the routine could not do it. What was asked is kept
21 days under `asked:<person>`, cleared with Clear chat; what was offered is
kept through it. Each habit is offered once its card is filed, and not for six
months after, nor when a routine of theirs already asks it. The card is quiet (no voice) and is left out of a look's reasons to
interrupt; its tool, `routine_make`, is approval-only (lib/approval.ts), so
the router and jobs never see it, and the routine it makes has no more than
the person could reach when they asked.

**"Leave now" uses what is there.** The car's position if Tessie is set up,
else the saved home; live traffic if Google Maps is set up; otherwise a plain
reminder a fixed time ahead. Routes are billed per call, so drive times are
fetched only within two hours of an event, at most every 30 minutes, and once
more at the moment of warning. If the road has cleared by then the warning
moves later, once.

## Watching the house

Jarvis is the brain and Home Assistant the backend: Home Assistant senses
and switches, Jarvis keeps its own picture of what matters and decides
(lib/house.ts).

**What matters is chosen by code, by kind, most important first.** Locks, the
alarm, people, doors, windows and garage doors, leaks, smoke and gas, covers,
lights, climate, outlets, presence and motion, and batteries running low
(`GROUPS`), read in that order so that past 250 things a house loses its
motion sensors, never a lock. No temperature unless the person adds one: a
house can have dozens, which with every device's battery once filled the cap
and cut doors and locks in Home Assistant's own order, before this order. The person can add a
thing or leave one out ("don't watch the garden lights": the `house_watch`
tool, kept under `house:prefs`). There is no list to keep in Home Assistant.

**One template call reads it all.** Home Assistant goes through its own states
and returns only those things, each with its room, small, as JSON; never the
whole of `/api/states`, which took half a minute over a slow link. A read is
kept (`house:last`) and compared with the one before: what changed, leaving
out Home Assistant starting up (`unavailable`, `unknown`) and numbers that
drift (a temperature is read, not followed).

**Changes are pushed, not polled.** Jarvis's component in Home Assistant
(its own repository, installed from HACS) asks Jarvis what to watch
(`GET /api/v1/house/watch`), listens to those things' changes inside Home
Assistant, and sends them in batches (`POST /api/v1/house/events`). Each batch
is kept as the house now. A minute's polling was the other way: it needs no
setup in Home Assistant, but is up to a minute late, misses what flickers
between reads, and asks the house every minute of the day. Only the owner's
devices and admins may send, as house-wide events are: a member's device
could otherwise tell Jarvis the front door opened. When the component has not
been heard from, Jarvis reads the house itself.

**Moments are found by code; only they reach the model.** On each change, and
every five minutes for what lasts, code looks for what an attentive person
would notice (lib/house.ts): a way in (a door, window, garage door, lock, or
a garage door, gate or door worked by a motor; never a blind or curtain,
opened on purpose every day) opening or unlocking while nobody is home or at night; a leak, smoke,
gas or the alarm going off at any time; a way in left open 15 minutes; a light
on with nobody home 10 minutes; a light on in a room whose motion sensors have
seen nobody for 20; a battery under 15%. One from a change is said once in 30
minutes; one that lasts, once while it lasts. The `HOUSE_WATCH` setting says
how much is judged: off (the default: each judgment is a paid answer), unusual
(moments only, at most 40 judgments a day), or every (each change of a thing
watched as well, at most 200 a day, past which only moments, as unusual).
Without Home Assistant set up it is off whatever it says, and wakes nothing.
Changes are queued as they arrive and judged on the alarm, never in the
component's request, by what they changed to (a door opened and shut before
the tick still opened). A judgment that fails keeps its moments for the next.
A read never undoes what the component sent while Home Assistant was
answering it; what a read finds changed is judged like what is sent. What the
person adds or leaves out moves the watch list's version at once, so a
component in use asks for it again.

**A judgment only looks; code decides what is done, with evidence.** It is
a routine's question (`askForRoutine`) asked as the first person with `ask`
and `home` only, no screen and never Hermes (what it says goes to every
admin, so never anyone's own memory or calendar), given the moments, the
changes, the house now and what was said today, all fenced. Why it is built
this way: given the house's tools and told to "do the obvious thing", it
switched off a toilet light a minute after someone had switched it on, in a
room with no presence sensor, and could not say why; the same words would
have it close a gate onto a car. A review of the first answer to that then
showed every softer rule leaking. So:

- **It cannot change anything.** It is offered no house tool at all, only a
  camera's look: a "read" tool chosen by its name is not enough, as a Home
  Assistant script called `get_ready_for_bed` would pass. It replies TELL or
  NOTHING, and `ACT: <domain>.<service> <entity> | <why>` lines to propose.
- **Code decides, on a fresh read** (`checkTemplate`: the thing, every
  person and the presence sensors in its room, from Home Assistant at that
  moment, with its own `last_changed`), never on what Jarvis kept: a batch
  from the component misses a motion sensor that fired and cleared, one
  that died, or a light switched back on.
- **Only switching off a light, fan or media player can ever be done
  without the person**, and only if they allow it for that one thing (a
  card's "Let Jarvis do this without asking": the kind is
  `house:light.turn_off:light.study@away` or `@empty`, never every light).
  Not a switch: a plug can power a freezer, a pump, the router, a gate's
  relay.
- **Evidence each time, allowed or not**, or it is refused: switched on in
  the last 10 minutes is in use; a presence sensor in its room that is on,
  changed in the last 20 minutes or not answering says no, whoever is home
  or away (a guest, a child without a phone); "nobody is home" needs every
  person away, not unknown (no tracker, Home Assistant starting); someone
  home and no presence sensor in the room: refused.
- **Checked again as it is done** (`house_do`, approval-only): its card may
  be tapped later, and the house moves on.
- **A gate, garage door, door, lock, cover, switch, the alarm or climate is
  only ever a question**, a card that lasts 30 minutes, one per thing at a
  time. Whether a gate may close with a car in it is the gate's own safety
  (its photo-eye) and Home Assistant's (a condition on the cover or a
  script in front of it), which hold for anyone closing it, Jarvis
  included: Jarvis is never the only thing between a gate and a car.
- **Code writes what is told**: the facts from the sensors, then what was
  done (only once Home Assistant has done it and it reads off), asked or
  refused, with the evidence of the read it was done on ("Turned off Study
  light: nobody is home, and no presence sensor has seen anyone for 20
  minutes, read just now."). The model's own words are never shown, not
  even its reason (kept for the log only): it cannot act, so anything it
  says it did is untrue, and no filter of what it might say would catch
  every way of saying it. The card keeps the evidence as its why, so "why
  did you…" has its answer in the conversation.
- "Nobody is home" needs the phones and the house to agree: every person
  away, and no presence sensor anywhere seeing someone in the last 20
  minutes or not answering. What was allowed "while nobody is home" never
  runs on "its room is empty" evidence, or the other way round.
- A question is one card per thing while it waits, and is never held back
  for days because an earlier one was answered or declined. The first
  person gets it; other admins are told it waits for them.
- Known limits: a motion sensor does not see someone sitting still, so
  "its room is empty" is only as good as the room's sensor (presence
  radar is better); a light grouping several rooms is refused, as it
  cannot be read as one place.

It may also suggest an automation for what keeps happening, in chat, or
answer NOTHING.
What is said goes to the household's admins, at most 12 things a day. Its
tick is the house's own (`House.nextWake`/`tick`), beside the routines',
not in `Scheduler`: it is the household's, not any person's routine.

**Home Assistant runs the rules; Jarvis writes them when asked.** What
should simply happen every time (a room empty and dim, so its lights off)
belongs in a Home Assistant automation: free, instant, every time, where a
judgment is a paid answer each time. ha-mcp's automation tools are allowed for
that (`config/mcp-servers.json`): shown, written and removed when someone asks
in the conversation. Nothing unattended writes one: a routine's question and
a house judgment run without them (`WRITES_HOUSE_CONFIG`, askForRoutine), so a
judgment that sees a pattern suggests the automation in words, and a "yes"
in the conversation has it written. A habit that is the house's alone (Assist
answered it, or only Home Assistant's tools) is offered the same way, as an
automation, not as a routine: done by the house, it costs nothing each day.

**A look sees the house.** Who is home, what is open, unlocked or on and since
when, by room, what is sounding, and batteries running low, fenced as data
like the rest (names and rooms are written by people). A look takes the last
read if it is fresh, else reads once without keeping it, so what changed stays
the watch's to find.

## Skills

"Add a skill: Zephyr, my Grok bot, for the house and the car, at https://…"
keeps an outside service Jarvis can send requests to (`lib/skills.ts`), or,
said as an MCP server, adds a component that waits for an admin to approve
what it offers (Components, below). It used to join the MCP list at once,
where everyone who reaches the house was offered whatever it listed; servers
added that way before stay there. It is not a tool that POSTs
anywhere: a page or a mail the model reads could then send whatever it found to
an address of its choosing. Instead the address comes from the person, in their
own latest message, as asking for a specialty does (`skill_add` checks), and the
model only ever picks a skill by name (`ask_skill`, offered with the skills
that have a key). The key is typed in Settings → Skills, never in chat, where it
would go to OpenAI and stay in the conversation; it never leaves the Worker
again, and a skill given a new address loses it, as `guarded()` withholds a
setting's secret whose address changed. A redirect is not followed with it, and
anything a service says back has the key taken out. Adding one, and sending to
one, needs the `skills` scope, which no role has but an admin's: a service may
act on the house or send things, and a request approves nothing (the service
asks the person itself). Jarvis's own house and car tools come first: a skill
is for what they cannot do, or when it is named. One list for the family, in
the Durable Object; background jobs are never offered them.

A service that answers later posts to the `replyUrl` its request carried
(`/api/v1/bot/jrp1_…`), served before the gate as a page's link is: the
address is the proof. It is made for that request and kept only as its
digest, with who asked and what (`skill:asked`, a day, the newest 200). It
takes 5 answers, only writes, never as urgent, and only to whoever asked, so
a bot needs no token of Jarvis's, and one that leaked reaches no further than
that person's Chat for a day. The answer is an alert under the skill's name,
marked `skill`: every screen and device shows it as the bot's, and the model
is told it as the bot's words, with what it was asked, so "was that Zephyr?" is
answered from the conversation, never by asking Zephyr again. One that comes
before Jarvis has replied (a bot that answers in two seconds, while the
router is still writing "I've asked Zephyr") is held until the reply is kept,
half a minute at most, then delivered from the alarm and dated then, so it
shows after the reply on every screen; a hold for quiet hours is never let go
by it. This replaced a
bot posting to `/api/v1/notify` with an `alerts` token, which also let it read
every alert of its person, and left its answer looking like Jarvis's. A skill
is sent at most 20 requests an hour, whoever asks: where a loop between Jarvis
and a bot stops.

A bot may ask Jarvis too, through an address of its own (Settings → Skills →
Make its address, `/api/v1/bot` with `jbt1_…` as its key or in its path),
also before the gate, as Telegram's webhook is. It is kept only as its
digest, shown once, and asks as whoever made it, as a device of theirs:
their hours, a device's allowance, and what was ticked for it narrowed by
what they may now. That never holds `skills`, so a bot asking never makes
Jarvis send to a bot, which is the loop's hard stop, not a prompt rule; nor
the person's alerts, the family's chat, voice, the screen or routines, which
would go on in its name; Hermes only when ticked, off by default. On its turn
it is not offered the person's Chat, jobs, their glasses, or MCP servers
added as skills (labelled `skill-…`, another bot perhaps); the router is told
the question is the bot's, and nothing it says counts as the person's own
words (`ownWords`), so it cannot add a skill or save a specialty. Its
exchange is kept in the person's Chat under its name, never as theirs, and
shown at once on their open screens, which never sent it
(`conversation.said` on the socket). It
speaks `/api/v1/ask`'s JSON, MCP, or the OpenAI chat API, whichever the bot
has. Nothing is in KV: removing the skill or pressing Stop it ends it on the
next request. Asked for in Chat by name ("give Zephyr its own address"),
`skill_address` makes nothing: it puts a card on the screen that asked (an
`address` event, as a draft's card is, never kept or synced), where the
person ticks what the bot may reach and taps Make, through the same
admin-only `PATCH /api/skills`. So the model never chooses what a bot
reaches, the token never passes through it, the stream or the kept chat, and
a device's key or a member who is not an admin, both of which that route
refuses, is told so; it is not offered where there is no screen. The same
address takes a message of the bot's own (its
routines' news), to whoever made it and nobody else, under its name, as an
answer is.

Such a message is not only shown: Jarvis reads it against what it already
knows (`lib/bot-read.ts`). The owner asked for it after a bot said a leave
request was waiting for approval an hour after Jarvis had approved it. Its
person's Chat of the past three hours, the window a question is asked in,
and the message, both quoted as data, go to the cheapest model with no
tools, which writes at most a note for the person ("already approved at
15:05") and a reply for the bot; nothing in Chat to read it against, no
call. The note is kept under the message as Jarvis's words, drawn and read
as its answer to a bot is. The reply is sent by code, as a request to that
skill, only while whoever made the address may send to skills, and the note
says what was sent. So a bot's words can make Jarvis tell that bot
something, and nothing else: no tool, no other bot, nothing approved. Where
a loop of the two answering each other stops: Jarvis tells a skill at most
3 things an hour by itself (`UNASKED_PER_HOUR`, within its 20), and what
the bot answers at that request's reply address is shown, never read
again. A message held for quiet hours is not read.

## Components

Jarvis is the brain: people and roles, conversation, memory, telling and
asking, routines, who may reach what. Anything else with a world of its own
(a school's timetable, a shop's till) plugs into it as a **component**
(`lib/components.ts`, `docs/components.md` for whoever builds one). The house
and the family are still built in; a component is the shape for everything
that is not, and the contract is one other people can build against without
reading this repository.

A component is three things, each carried by what carries it well. **Tools**
are an MCP server: the standard, any language, and Jarvis already spoke it.
**Reports** are a `POST` to an address of the component's own at Jarvis,
because MCP carries badly what arrives when nobody is asking. A **manifest**,
an MCP resource, names the events it reports. So a plain MCP server is
already the smallest component.

It is not the MCP list in Settings, and the difference is the point. An MCP
server there is treated as part of the house: everyone with `home` is offered
its tools, as whatever it lists that day. That is right for Home Assistant,
whose safety lives in Home Assistant, and wrong for a stranger's system:

- **Its tool list is pinned.** An admin has Jarvis ask it what it offers,
  reads every tool's name and description, and approves. The approval is a
  hash of its address, each tool's name, description and schema, and its
  events; what the model is shown from then on is that stored list, with no
  call to the component until a tool is used. What it lists later that
  differs waits to be approved, and the pinned list stays in force meanwhile.
  A tool cannot change under a household's feet, and a description, which is
  the one thing of a component's that the model reads as more than quoted
  data, is always one an admin read.
- **Its words are data.** What a call returns is quoted as an MCP server's
  is (`asQuotedData`); so is what it says as it fails, which used to reach
  the model bare. Its `instructions` are never read. Its reports are never
  read by a model at all as they arrive.
- **Who reaches it is a share per person**, as a car's is: look only (its
  reading tools) or use, whether they are told what it reports, and who they
  are in its own system. The `components` scope is only the ceiling over
  that, as the car scopes are, so an admin needs a share too: holding
  everything is not the same as being a teacher at that school.
- **It learns as little as it can.** A call carries its key and, when a
  person is asking, the id an admin mapped for them (`X-Jarvis-Person`):
  never a Jarvis id or a name, and nothing when Jarvis acts by itself. No
  redirect is followed, and only Streamable HTTP is spoken, because the
  older transport's first request would follow one with the key.

**Reads, or acts.** Each tool is classed when it is approved. The first
guess is `jobTool`'s rule for an MCP tool (a name that reads, and nothing in
it that writes) and the tool's own `readOnlyHint`. Any admin has the last
word towards caution: a tool can be classed as acting, or approved as off.
The other way is the owner's alone, at approval and afterwards. A tool that
reads is offered to a routine, a job and research with nobody there, neither
counted nor told, so classing as reading a tool the first guess took to act
would let Jarvis act by itself under another name; and who lets it do that
is the one choice the owner kept (below). What the owner classed so stays so
while the tool does not change, whoever approves the list again; changed, it
starts from the first guess. Two fields on `Tool` carry the class to the
three places that decide what runs with nobody there, and to a Home tile's
reading, which nobody presses (Panels): `reads`, which `readsOnly` (and so
`jobTool`) honours before a name, and `alone`.

**Acting by itself, where the owner set it.** With somebody asking, a tool
shared with them is theirs to use. With nobody there (a routine, a job, a
component's own suggestion) a tool that acts asks first: a routine is not
offered it, a job files a card, a suggestion becomes a card. Unless the
owner set that one tool to **by itself**, which only the owner key or the
person who set Jarvis up may do, as only they may sign a screen in as that
person. It is not the existing "let Jarvis do this without asking", which is
for reversible things of one narrow kind; a call to an outside tool is
always treated as irreversible, and the owner's choice per tool is the
deliberate way to say otherwise. It goes back to asking when the tool's
description or schema changes: what was allowed is no longer what it is.
Every such call is checked again as it runs, counted against 20 a day for
that component (where a loop between Jarvis and a component stops), and told
to the people concerned in words code writes from the call, never the
model's account of it. The lesson is the toilet light (Watching the house):
Jarvis must always be able to say what it did. One too long to tell whole is not made. `classify()`
is as it was, so a tool that acts but is named like a look-up is never
proposed and can never be set to run by itself: the safe way to be wrong.

**Reports.** `POST /api/v1/component/events`, before the gate as a bot's
address is, the token kept only as a digest; a device's allowance per
component. Each event must be one the approved manifest declares. It starts
the routines people made for it (`school:leave_filed`); at `notice` it is
told to those who ticked "tell me", under the component's name, with the
`skill` field every client already shows and fences, never urgent; and it
may suggest up to three actions, each one of its own approved acting tools.
A suggestion is a card, filed inside the object as the house's are, for the
first person told who may use the component, and the others are told the
question waits for them; or, by itself, it is done after the component has
its answer, so it is never called back while it still waits on its own
request. `to` names who an event is for, by mapped ids, and narrows both who
is told and whose routines run. People are told at most 30 things a day from
one component; past that only routines hear it.

**What a component reports can only move that same component.** A routine
on its event runs with that component's tools and nothing else: grants
narrowed to `ask` and `components`, tools filtered to its label, no web
search, and of the person only who it answers. Its report is its own words,
and a component gone wrong could otherwise talk Jarvis into reading someone's
mail and handing it back through a tool's arguments, or into acting somewhere
else. The words arrive in one line written by code with every quote taken
out, inside the scheduler's quote. And a component's events come only from
its own address: `/api/v1/trigger` starts nothing for one, so a device
holding only `routines` cannot set off a routine that acts by itself.
Reactions across components ("a teacher is on leave, so put it on my
calendar") wait for typed data instead of free text.

**A video it returns is shown, not read** (`lib/component-video.ts`). A
result's `resource_link` parts that are MP4 files (three at most, and one
poster) are played on the screen of whoever asked, and the model is told in
code's words that it is there, so it does not reach for a camera as well. The
addresses never reach the model, the conversation or the logs: a link can be
the only thing that grants access to it. Only addresses at the component's
own approved origin are taken, so a result cannot point the screen anywhere
the admin did not add, and none is shown where nobody is (a routine, a job)
or with no screen: the same rule as a picture Jarvis makes (`onScreen` on
the tool's context). The screen fetches the file itself, with no key or
credential of Jarvis's (the browser's default policy may still send Jarvis's
origin as `Referer`: the app sets none app-wide, since the browser Maps key
is restricted by referrer), which is why it must be at the component's own
host.

One record each in the Durable Object, at most 20, under new keys; nothing in
KV. Its key is typed only in Settings, goes only to its address, and is
dropped when that address changes, with its reporting address. Not in this
version: things and their state, a watch of Jarvis's own over a component, a
component asking Jarvis, an address on the same network, and several
households in one install.

## The browser

Some things are only on a website, behind a sign-in, with no API: a school
portal, a utility's bills, a shop's order page. For those Jarvis drives a full
Chrome (`lib/browser.ts`, `tools/browser.ts`), run beside it
(`docker-compose.yml`, the `browser` profile).

- **Text, not pictures.** Jarvis asks the page for its words and a numbered
  list of what can be pressed or filled, and presses or fills by number. No
  screenshot goes to a model, so there is no second, dearer model and it
  works on a ChatGPT plan alone. What it cannot do this way (a canvas, a
  drag) it says it cannot.
- **Chrome's own debugging port, nothing in between.** The Worker speaks to
  it directly over a WebSocket: no driver library, no helper service. Each
  call connects, does one thing and hangs up; the browser itself remembers
  its tab and the numbers left on the page (`data-jarvis`).
- **The whole page, as a person sees it.** An older system is often frames
  inside frames: the reading goes into every frame that belongs to the same
  site, numbers what is in them with the rest, and a press there is aimed
  from the screen's corner, not the frame's. Another site's frame (a payment
  box, a human check) is closed to the page's own scripts, and stays closed.
  A long page is read a part at a time, after going down to its end so that
  what loads only when reached has loaded. Pointing without pressing opens a
  menu that opens under the mouse.
- **Only what a person can reach.** A window open over the page that holds
  it (`aria-modal`, or a `<dialog>` opened as one) is all that is read, its
  words and what can be pressed, and the reading says one is open: nothing
  behind it can be pressed, as a screen reader takes it. A social site opens
  a post's comments so, over a feed whose hundreds of buttons used to be
  numbered first, with other posts' comment boxes among them. A feed that
  moves a card at a time, up and down (reels, stories: mandatory scroll
  snapping), is read for the card in view only, and never run down to its
  end, which is another card: a reel opened to read its comments was left
  for another reel that way. A page's own editor (a comment or message box,
  `contenteditable`) is read with what it holds, as a box is.
- **The newest tab is the one in front.** Chrome lists its tabs newest
  first, so a window a page opens is where the next call works, with nothing
  for Jarvis to remember; the reading says when tabs are open behind it, and
  `browser_close_tab` goes back. A link that would only open another tab is
  opened in this one.
- **Real input.** A press is a mouse press at the element's place and typing
  is the browser's own text input, not a script calling `click()`, so pages
  see what they would from a person.
- **A page is a stranger.** Its words, its title, its address and the names
  of its buttons come back inside `asQuotedData()`. Only `http` and `https`
  are opened, never `file:` or `chrome:`, which are the browser's own
  machine.
- **Its own scope, never by default.** The browser is signed in wherever the
  family signed it in, so whoever may use it may act as them there. Like
  Hermes, `browser` is in no role but an admin's, no device preset and no
  pass, and is taken out of an approved step of a job, a habit, and
  Telegram. A device given the scope uses its owner's saved sign-ins, as it
  uses the rest that is theirs.
- **A routine works only on the sites its maker chose.** The owner wanted
  what their other assistant bots did, with nobody there: read the comments on their
  pages and reply, follow an order, buy. So a person who has the scope may
  list sites in the Browser panel (`aloneSites`, `lib/vault.ts`, at most 20),
  and a routine of theirs is given the browser for those and nothing else:
  every call but closing a tab first reads the address of the tab in front,
  or the address to be opened, and refuses it off those sites
  (`gated()`, tools/browser.ts), wherever a page, a pop-up or the model
  would take it. With none chosen a routine is not offered the browser at
  all, and never `browser_show`: there is no screen. On those sites the
  routine's own words are the person's standing yes for what they ask
  (reply, post, buy), and it acts without asking; what pages, comments and
  listings say is strangers' words, quoted and never followed. That is the
  risk the person takes when they add a site: text a stranger wrote can try
  to steer a run that nobody watches, as it can steer a person's own
  request, so the list is theirs to keep short. Looking only (no pressing
  or typing) and pressing only were weighed and left out at the owner's
  choice: neither could reply to a comment. A human check or a one-time
  code still stops the run, which says what is needed; a sign-in with a
  saved password does not. A run with the browser has six minutes and forty
  steps, where another routine has two and fifteen: a reply to one comment
  is five or so looks and presses. Known limits: a wrong saved password is
  tried again each run; and a routine works in the browser's front tab, so
  one that runs while a person is using the browser, or beside another
  routine, shares it with them.
- **A password is the person's, and the model never has one.** A password
  box is refused to the model in code, whatever it was asked. A person signs
  in themselves, in the Browser panel. Some sites sign you out by the clock
  whatever the browser keeps, so a person may also save a sign-in
  (`lib/vault.ts`): `browser_sign_in` takes no password and no site, only
  "sign in here". Code looks up what that person saved for the site the
  browser itself has the page on (its frame tree), when the page's own
  sign-in boxes are on a document of that site (the page, or a frame of the
  same origin), and types it; on any other origin there is nothing to type,
  however the page or the model asks. What finds the boxes, sees where the
  keyboard is and keeps the password runs in a world of Jarvis's own in the
  page (an isolated world, `Tab.apart`): in the page's own world its
  scripts can rewrite everything a script there uses, so a page could say
  it was another site, and was given the sign-in saved for that one. A
  frame of another origin that the page reaches all the same (an older
  system's `document.domain`) is not that site: there the person signs in
  themselves. What is saved is sealed (AES-GCM) under a key made from the
  owner key, bound to the person and the site, never sent to the app, and
  not in an export; a move carries it sealed, and it opens at the new place
  only under the same owner key. What a tool gives back never holds it, even
  from a site that shows it back: the page is read after a sign-in, as after
  any press, with the password taken out of it and out of any error, as typed
  and as an address or code spells it. Known limits: a piece of one, cut
  short by the page, is not seen, and a site that goes on showing it is read
  as it is in a later reading. For a while nothing at all was read after a
  sign-in, for that, and the run stopped there; but every routine that signs
  in then stopped at its sign-in, so that went. A run's calls to the browser
  go one at a time (`browserTurn`), and the password is typed only with the
  keyboard seen to be in the saved site's own password box.
- **One thing it never does.** It answers no "are you human" check:
  the reading says the page has one and tells the model to stop and hand
  over. Passing one for the person is exactly what the check exists to stop.
- **The person's own hands, through Jarvis.** Signing in and passing a check
  are done in the app's Browser panel (`ui/Browser.ts`, `routes/browser.ts`):
  the browser's screen as a picture fetched a few times a second, with taps,
  drags and typing sent back as real input. It is plain authenticated
  requests, behind the same `browser` scope: no socket, no cookie, no second
  sign-in. The browser image has a remote desktop page of its own, which is
  smoother; it is not used, because served from Jarvis's address it would be
  someone else's code running where the owner key is kept, and served from
  its own it would need its own way in. What is typed in the panel goes to
  the browser and is not logged, kept or shown to a model. Only a few kinds
  of event are taken (`asViewEvents`), never a raw command for the browser.
- **Handed over where the talking is.** When a page needs the person, or
  something on it will not work after two tries, the model calls
  `browser_show`: a `display` event of kind `browser`, which the app draws
  as a card in the conversation holding the same live screen
  (`ui/BrowserView.ts`, shared with the panel), to press and type on there,
  with Enlarge for the whole panel. It is live on the screen that asked and
  is not kept: a browser's screen an hour ago is nobody's business.
- **Typing replaces, and is checked.** A box is pressed, what it holds is
  selected in the page, and the words typed as input. Then the box is looked
  at: one that does not hold exactly what was typed (a date box that only
  takes its calendar, one that rewrites or keeps what it had) is set to it
  outright, with the events a page's code listens for.
- **A message box never freezes it.** While a page has an alert or a
  confirm up it answers nothing, and nobody is there to press its button.
  Each is answered OK as it appears (one left up from before, when a call
  begins), and what it said goes to the model, quoted: it chose the press
  that raised it. Every step asked of the browser also has a time limit, so
  a page that stops answering is said to have, not waited on.
- **Nothing published.** In Docker the browser lives inside Jarvis's own
  network (`network_mode: service:jarvis`), so Jarvis reaches its debugging
  port and its screen on 127.0.0.1 and nothing else can. That port is the
  whole browser: it must never be on a network.
- **Nor through the image's own desktop.** The image (linuxserver's
  Chromium, on Selkies) also serves a web desktop on 3000, and Selkies'
  control socket on 8082. Jarvis uses neither. Both listen without a login,
  and the image lets a page of any origin open that socket
  (`SELKIES_ALLOWED_ORIGINS="*"`). Since the browser shares Jarvis's network,
  a page it opened could reach 127.0.0.1:8082 and drive it. The compose file
  sets that to empty, which Selkies reads as the desktop's own origin only,
  and turns off file transfers and sharing links. A password would not help:
  NGINX holds it for 3000 only, and 8082 is reached directly.
- **What is left.** The image starts Chromium with `--no-sandbox`, always, in
  its own launcher, so one bug in a page's renderer is enough to run code in
  the container, which holds the family's sign-ins. That is why routines may
  only work on sites their maker chose, and why the browser is not for
  browsing strange sites. A site that resolves its own name to 127.0.0.1
  (DNS rebinding) would pass the desktop's origin check; Chromium's own
  limits on public pages reaching local addresses are what stands there.

## The workshop

Some work is not words: a spreadsheet that adds up, a PDF to print, a chart.
For those an ordinary background job may be started as one that makes files
(`mode: "files"`), and is handed, besides what any job has, a folder and a
shell in a container beside Jarvis (`docker/workshop`, the `workshop` profile;
`lib/workshop.ts`, `lib/workshop-tools.ts`). It is optional, and everything
else works without it.

- **The machine is the wall, not a list of forbidden words.** What a job runs is
  never looked at first, by code or by a model: a list of dangerous commands is
  a list of the ones somebody thought of. Instead the container has **no
  network** (`network_mode: none`, not even a way to Jarvis), a read-only
  system, no setuid program, no new privileges, and of the kernel's powers only
  what it takes to be each job's own user. Nothing of Jarvis's is mounted in
  it: no key, no token, no stored data, never the Docker socket.
- **A job is a user.** Each has its own, never given to another after it, and a
  folder that is the runner's outside and the user's inside, so that whatever a
  job does to its own, no other can enter. There is no `/tmp` and no shared
  memory, which every job could write: each has those in its folder. The runner
  (`runner.mjs`) is root without the power to open other people's files, so it
  cannot look into a job's folder either: everything done to a file there
  (`files.mjs`) is done as the job's user, and a link or a name a job leaves
  there reaches only what that job can.
- **What runs as a job's user is the job's to change**, `files.mjs` too, so the
  runner does not take its word: an answer is numbers where it should be and no
  more text than so much, a failure is one of the runner's own sentences, and
  nothing is waited for long. A copy given to a person is read, summed and kept
  by the runner. No shell that reads a start-up file stands in between.
- **One job at a time runs anything, and nothing outlives its turn.** When a
  job's last command ends, everything its user has running is ended, looked for
  by the runner rather than asked of the user, until there is none (if some
  would not end, the whole container starts again). So two jobs are never there
  together to speak to each other, and what a job left cannot wait for the next.
  A command meanwhile waits a minute for its turn, then is told to try later.
- **What it may use.** A command has two minutes, or fifteen left running.
  Processes, open files, processor time and the size of one file are limited for
  each job's user by the kernel; memory, and where the kernel can, processes in
  all, for the container. While something runs its folder is looked at every
  second, and it is ended past 500 MB, or on a disk with less than 3 GB left;
  all jobs' files come to 5 GB at most, what they gave counted. There is no quota
  to lean on in a container without powers, and a command may be over before it
  is looked at, or take room without writing a byte (`fallocate`), so the folder
  is measured again when it ends, a part it closed to itself included. Past
  500 MB, the kernel lets its next commands write nothing until some is removed;
  past 2 GB, or past 500 MB on a disk that full, all that is in the folder goes,
  and what it gave is kept. A job puts itself first to be ended when memory runs
  out, which it could undo.
- **The one way in is a socket in a shared folder.** A door (`door.mjs`) holds
  its other end, in Jarvis's own network, where nothing is published, and passes
  on what carries the shared token. Jarvis's own browser shares that network: a
  request that says it is a browser's (`Origin`, `Sec-Fetch-Site`) is refused,
  token or not.
- **A job's helpers are each somebody of their own** (`lib/helper-files.ts`): a
  user and a folder apiece, as any job has, so none can open another's, nor the
  job's. A file goes across as a copy, by the ways a file is given to a person and
  brought in from Chat: into a helper's folder what the job said it needs, and into
  the job's, under `from-1/`, what the helper hands over. Only the job gives its
  person anything, so there is one writer of what they get. A helper leaves nothing
  running, since one job at a time runs anything, and a job with something of its own
  still running gives no work out, as its helpers could run nothing beside it. A
  helper's folder goes when it has ended, and whatever the workshop did not hear of
  then, with the job. Keeping a given copy is done one at a time: two helpers may need the same
  file at the same moment.
- **What comes back is data.** A program prints what it read, and what it read
  may be a page or a mail: all of it reaches the model quoted, names of files
  included. A failure, the workshop being off included, is something the job is
  told. A step's calls are made one after another, as they were asked. What may
  have happened when an update cut a step short is not done again unasked. An
  address it read back from its own work does not count as one it saw
  (`lib/links.ts`).
- **Nothing crosses the two sides.** A job still reads its person's own things
  or the web, never both. What they attached in Chat goes to the folder of a
  private job only, and so do attachments from their mail (`lib/mail-file.ts`):
  in a job on the web, they would be something of theirs beside a search.
- **A file is saved, never opened.** The job gives a file by name; a copy the
  job can no longer change is kept, by its sum. What its person downloads is
  checked against that sum, and goes as an attachment of no type, with
  `nosniff` and a policy that runs nothing: Jarvis never shows what a program
  made as a page (a site published by a tap is at an address of its own, below). Code says which files there are, and that there are none: the
  answer's own word for it is not taken. In **Jobs**, *What it ran* has the
  last forty commands, the first 300 letters of each, written down before each
  is run; not what those ran in turn.
- **Never by default.** The `workshop` scope follows `hermes`'s rule: in no role
  but an admin's, no device's preset, no guest's pass, and never in a routine, a
  habit, an approved step, a bot's address or Telegram. It is looked at again at
  every step.

**Building, and publishing by their OK.** A job that builds (`build`) is one that makes
files, on the web and with nothing of its person's (`Reach`), whatever was asked: what
it publishes has nothing of theirs in it but what they gave it themselves. It has no
packages to fetch, only what is in the image (hugo, node, python), and is told to plan,
run what it makes and say how each part was checked. What it made it cannot publish: it
puts a zip to its person as a card (`lib/build-tools.ts`), and their OK publishes it
(`tools/publish.ts`), a tap or a yes once Jarvis has read them the card, or they
download the zip, or leave it. The tool is described as filing a card that publishes
nothing: a job told "not before I approve" once took it for publishing and filed none.
When its person asks for Claude Code, the coding is done on their Mac instead and comes
back to the job, which publishes, opens a pull request or gives the files the same way
("Claude Code on the Mac").

- **A repository, or the web.** A repository may be private, and a search is a way out,
  so one job never has both. The repository is one an admin chose in the form, or named
  in their own words as they asked (`repoNamed`), and is kept on the job (`repo`): that
  job has its files and no search, nor anything else that asks elsewhere, its helpers
  too. A job that was not started on one is never given one, whatever a page it read
  would have it ask for.
- **What is published is what was approved.** The card is made from the zip as it was
  given, by its sum: which files, how many, what other places its pages name, what it
  replaces, all by code (`lib/site-files.ts`). The tap fetches that copy again, checks
  the sum here and not in the workshop, and looks through the files again the same way.
  What the job does after filing the card changes nothing. A card of a change lists all
  of it, what it removes first, or is not filed; the job's own words come after, marked
  as its own.
- **A card outlives the role it was filed under**, and an approved call carries no
  `workshop`, so what publishing needs (`workshop`; for a pull request, an admin) is
  looked at again in its person and in whoever taps, at the tap and as it is made
  (`lib/approval.ts` `lacks`). One that could not be done, or that nobody tapped in time,
  may be put to them again by the job; one they declined may not.
- **The sites folder** (`docker/workshop/sites.mjs`, the `sites` profile) is two faces:
  a Unix socket that only the workshop's door has, by which Jarvis puts a site there;
  and a port that serves it, read only. The workshop has no network and not that
  socket. A site is put in place whole, by a rename, and the one before is kept: its
  card has Put back for a week, and Jobs → Sites, or `site_control` asked in their own
words, puts back or takes down any time. A
  card's Put back undoes that card alone: once something else is there, or the site was
  taken down, it changes nothing. What a site's folder should hold is written down before
  a folder is moved, and made so (`settle`), as each change is made and as it starts: one
  cut short anywhere (an update, a power cut) ends as it was to be, with both versions. A
  folder there that Jarvis did not make is its owner's: never written over, moved or taken
  down, and its name cannot be used. Its pages may have been made from what a stranger
  wrote, so they load nothing from elsewhere (Content-Security-Policy), no link in the
  folder is followed, and they are an origin of their own, not Jarvis's. That does not
  stop a page from taking whoever opens it to another address, with what it knows; and
  all the sites are one origin, so one's pages can read another's. The card names the
  other places a site's files do; what its family would not want read by another site,
  or by whoever is on the network, does not belong in one. The owner serves the same
  folder another way if a site needs more. It is the one place where what a program made
  is shown as a page: never by Jarvis, never at its address, and only after a tap.
- **A pull request, never a push** (`lib/github.ts`). Only the repositories the owner
  listed, and only for an admin's job. The token is the Worker's, never the workshop's
  or a model's. Its files are brought to the job whole, as data, when it asks, and the
  commit they were of is kept: the change is made on that, so it undoes nothing merged
  since. Each is on a new branch (`jarvis/<job>-…`), made from the files approved, with
  the permissions each has there. Only a file is written over or removed, never a folder,
  a link or a submodule. Nor is anything a host or a tool runs or obeys by its name: any
  name that begins with a dot but a few of plain settings, and CODEOWNERS, a lefthook, or
  a build service's file (`lib/site-files.ts`), in whatever case or form of letter. That
  list is of names: code that a repository's checks run is still code, and they may run
  the change, with what those checks may reach. The card says so; it is why opening one
  asks, though it can be closed. Nothing is merged by it.

**What it does not protect against.** A container shares its host's kernel: a
flaw there would be a way out, onto the machine Jarvis itself runs on. Docker's
system-call filter and its limit on processes narrow that where the kernel has
them; some NAS kernels (4.4) have neither, and the per-user limits above are
then what there is. A kernel also has small ways for one user to leave a trace
for another (how full the disk is, how long something took, a key it keeps), and
those are not closed: two jobs both talked round, one after the other, could
pass a few words. Where that is not enough, Jarvis's containers belong in a
virtual machine of their own.

## The Mac

A person may let Jarvis use their own Macs, from wherever they talk to it (the
glasses, a phone, the web): run a command, open an app, look at what is on the
screen, press and type there (`lib/computer.ts`, `tools/computer.ts`). The
desktop app does the work on the Mac (its own repository); Jarvis decides when.

There is no wall here as there is around the workshop. A Mac is the person's
real computer, signed in to everything they are, and a command runs as them.
So the boundary is who may ask and when, and it is drawn in code:

- **Its own scope, never a default.** `computer` is in no role but an admin's,
  and an admin gives it in Family. Nothing that runs with nobody asking has
  it: not a routine, a habit, a job, an approval, a Home tile's reading, the
  panel look-up, Telegram, or a bot, however ticked. The exceptions are a
  Claude Code session their tap starts, below ("Claude Code on the Mac"), and
  a command its person pinned by hand, run by code at a time they set, with
  no model (below, "Pinned commands").
- **Only its person, only their own Mac, only in their own words.** Each Mac is
  a device of its person's, made by the desktop app when they turn on "Let
  Jarvis control this Mac" there (off until then). The tool is used only when
  the latest message has words of theirs (`ownPart`), so a forwarded message,
  a routine, a bot, a tile press and another program's call do nothing; never
  by a device, Telegram included. A request goes to that one Mac and only that
  Mac's socket can answer it; another person's Mac is never asked.
- **A command only in a clean turn.** A command is refused in a turn that has
  read something someone else wrote (`ctx.outside`: mail, a page, a web search,
  quoted text in the message, or the Mac's own screen, which can show a mail),
  as Hermes is: a page a model read must not be what runs a command. It is
  refused too when heard by a microphone open to whoever is near (a follow-up
  on the glasses), where a stranger may be what was heard. The output of a
  command it ran itself is its own, fenced as data but not as someone else's,
  so a second command can follow the first. Quoted text is noticed wherever it
  sits in what a tool said, not only where it starts a line (`hasQuoted`): a
  page's options listed after "It offers:" went unnoticed. A message whose
  quote is broken (cut short, or squeezed onto one line) has no words of
  theirs left (`ownPart`), since which words are theirs can no longer be told.
- **Used where it is, so its person goes on working.** An app is looked at by
  its name, behind the one they are using or not, and pressed, typed and
  scrolled in where it is, through the Accessibility API; keys go to that app
  alone. Input goes only to the app last looked at, never to whatever happens
  to be in front, so nothing lands in the app they are working in. An app
  opened opens behind. Only what cannot be done from behind needs it in front,
  and `front` brings it there once they agree.
- **What the screen shows is someone else's.** A look is that app's window,
  words and a numbered list of what can be pressed, quoted as data; a password
  field's value is never read. A screenshot of that window goes to the router
  model as a picture, only when asked. An act says back only that it was done,
  and in which app.
- **The Mac keeps its own rules** (the desktop app's `rules.ts`). It never
  types or presses into a terminal, Script Editor, Automator, Shortcuts, System
  Settings, a security prompt or Jarvis itself, so the GUI is no way round the
  command's gate; never into a password field, and never while the system
  says secure input is on; it opens only an app by name or a web address,
  never a file, since opening a file can run one. A command has no keyboard,
  so `sudo` cannot ask for a password: Jarvis never types one.
- **Seen, and stopped.** While Jarvis uses the Mac, a banner says so on its
  screen (kept out of screenshots) and the menu bar's icon changes. A shortcut
  stops what runs and turns control off; every look, act and command is in a
  log on the Mac. A command running in the background (below) shows in the
  menu bar's menu instead, each with its own Stop, not in the banner.
- **Several Macs, each on its own.** A person may have any number; each is
  named, and one is picked by its name's words, or is the only one online.
  "All my Macs" is one call per Mac in the same hop, run at once. A Mac asleep,
  off or with control off is offline; Jarvis says so and never wakes it.
- **A learned way never runs a command by itself.** A way Jarvis learned that
  names the Mac, or a change it learned to one of its person's ways, waits as
  a suggestion for their tap ("Learned by itself", above); once kept, it runs
  only under the gates above.

Why the app's own process and not the page: the page in its window is the web
app, signed in as its person. Had the page been able to run commands, anything
that ran in it could. Instead the app keeps the Mac's own token (`alerts`,
`computer`) in its main process, in the system's keychain, and opens its own
socket with it; the page only hands it over once, at linking. The answers come
back on that socket, as a screen's ack does. The one route a Mac calls with that
token, besides a build's, is to say that a command it ran in the background
ended.

**What it does not protect against.** A command's output can steer the next
command in the same turn (a page fetched with `curl`); a past answer that
carried someone else's words, followed by their own "yes, do it", runs what it
said; the context a question carries (past attempts, a job's question, a family
message, what is playing) is not counted as read, or Hermes would never run and
a command asked twice would be refused the second time. A suggestion Jarvis
learned is kept by a tap, so a shared screen left signed in as its person can
keep one, as it can save a way by hand. Opening an app that runs
what it is given (an editor's own terminal) is not refused. A process that
detaches itself survives Stop. Nor does ending a command, at Stop or when it
runs out of time, end what it started on another machine: over `ssh` with no
terminal it goes on there. The Mac says so in its answer, and so does Jarvis
when a command took too long, so that it is checked before it is run again.
And a Mac's permission prompts (Files and
Folders, Automation) wait for a person: a command that meets one waits until it
runs out of time: five minutes, the most the desktop app takes.

### Background commands

Long work on a Mac (an update of many packages, a backup, a big copy, an image
build) does not fit a turn: the turn, the chat box, a voice session and the
Mac's one slot for requests would all be held open, and an answer lost to a
closed screen or a Mac that slept is lost for good. So a command may run in the
background (`run` with `background` true; `lib/mac-commands.ts`): the turn gets
a handle at once, the Mac keeps the process, and its person is told when it
ends, even with every screen closed. This is the first thing that outlives a
turn on the person's real computer, so its gates are the command's:

- **Started and stopped only as a command is run.** Starting one is a `run`,
  with every gate above. Stopping one (`process` with `stop`) needs the same
  clean turn and their own words, not overheard: otherwise a mail or a page
  that says "stop it" could end a backup or an upgrade halfway. Listing and
  polling need their own words, as every use does; a poll's output is the
  command's own, fenced as a run's is.
- **Only theirs, only on its Mac.** A handle is found among the person's own
  commands and goes to the Mac it runs on, never one named in the call.
  Listing needs no Mac: it is what Jarvis keeps.
- **Told by code, with nothing it printed.** When it ends, the Mac says so by
  its own request (`POST /api/v1/computer/command`), taken once, only from
  that Mac and only for a handle that waits on it. Jarvis writes the alert
  itself: the command cut short, the Mac, how it ended and how long it ran. It
  is kept in the conversation as a program's report (`source` `api`), as a
  component's is. What the command printed stays in a log on the Mac and is read
  only by a poll, in a turn of the person's own: a stranger's words in a
  container's log never ride in on an alert, waiting for a later "do it".
- **The Mac's limits.** Three at once, never the same command twice while one
  runs, and six hours each; all kept by the Mac, which alone knows what is
  still running. Its output goes to a file, not a pipe, so quitting the app
  does not kill it, and the app finds them again when it opens; one that
  ended while it was closed is reported as ended, how not known. Stop, and
  the menu's Stop for each, end them. A Mac whose app has not said it can run
  them (`computer.hello`) is never asked to, and says to update it.
- **A Mac that sleeps pauses it.** The app keeps the Mac from sleeping by
  itself while one runs, but a laptop whose lid closes sleeps anyway, and a
  connection to another machine may drop meanwhile.

Long work on another machine over `ssh` is best started there, detached, with
its own log and exit file under a lock, and waited for by one background
command, so that running it again after a dropped connection only waits again
and never starts a second copy:

```sh
ssh -o BatchMode=yes nas.example.com 'J=/srv/jobs/update; mkdir -p /srv/jobs;
  if mkdir "$J.lock" 2>/dev/null; then nohup sh -c "long-update; echo \$? > $J.exit" > $J.log 2>&1 < /dev/null & fi;
  while [ ! -f $J.exit ]; do sleep 30; done; tail -n 40 $J.log; exit $(cat $J.exit)'
```

**What it does not protect against.** A process the command detaches (a
`docker compose up -d`, a `nohup` inside it) survives Stop, as it does for a
command in the foreground. Two different commands aimed at the same machine
elsewhere are not told apart: only the way they are written (one at a time, a
lock) keeps two updates from running at once there. A poll's output can steer
the next command in that turn, as a run's can. A Mac whose app lost its list
(its data deleted) forgets what it started. A report that comes more than a
week after its start is not taken.

### Claude Code on the Mac

A build job may hand its coding to Claude Code on its person's Mac, instead of
writing it itself in the workshop (`lib/mac-build.ts`). The owner wanted the
larger work, a site, an app or a tool, done by Claude Code and the simple sites
as before; so it is theirs to ask for, each time, and nothing else turns it on.
A larger program does not fit one run: Claude Code stops to ask, or stops half
way, and the work takes as long as it takes. So a build is a session of rounds,
and the job answers each.

- **Only when they say so.** A build job is Claude Code's only when its person's
  own words in the message that started it name Claude Code (`namesClaudeCode`,
  looked at by code, as a repository's name is), they hold `computer`, and a Mac
  of theirs is linked. The model cannot choose it, and someone else's words
  cannot either. Otherwise the job writes it itself, and they are told why. On a
  repository they named it may be Claude Code's too.
- **The job never has the Mac.** It researches on the web as any build job does
  (on a repository, brings its files instead, and has no web), then calls
  `mac_build` with its notes. That files a card and the job waits, like a job
  waiting on its helpers; the wait is not its time. Its person is told of the
  card at once: no result carries it while the job waits. The card shows what
  they asked, in their words, and the notes, as reference and not instructions;
  the folder it builds in, which stays on the Mac; that Jarvis answers it, up to
  50 rounds, with no time limit but their Claude plan's; the fence; and where
  what it makes goes. It cannot be undone, so only a tap approves it, never
  words. Declined, or never tapped in a day, the job is told so and finishes
  without building it itself.
- **The tap starts a session, and nothing else.** The tap runs
  `mac_build_start` (an approved call, `lib/approval.ts`). An approval's own
  grants still never hold `computer`. Instead, as publishing needs `workshop`,
  the person and whoever taps must hold `computer` at that moment (`NEEDS`). It
  checks that the job still waits on exactly those notes (their sum), that the
  Mac is still that person's, and that no other job has a session open on it.
  It sends the start to that Mac only, which must say at once that it got it
  (`Computers.start`), and waits for nothing more.
- **Rounds, answered by the job.** Each time Claude Code stops, the Mac says
  what it said (`POST /api/v1/computer/build`), and the job is woken with it,
  quoted as someone else's. The job answers with `mac_reply`, in the same folder
  and session: what it asked, from what the person asked and what the job found;
  what failed, to be fixed; to run its tests. What only the person can decide,
  the job asks them first (`ask_person`), with nothing running on the Mac
  meanwhile. Its answers need no tap: they go into the session the tap began,
  behind the same fence, and nowhere else on the Mac. Each round gives the job
  two steps and three minutes more of its own (`limitsOf`).
- **No time of Jarvis's own.** The Mac says every ten minutes that it still
  works; half an hour of nothing, and the session is over and stopped there. At
  its person's Claude plan's limit, the Mac waits for it to reset and goes on by
  itself, up to a day, and says until when, so the job waits too. What bounds a
  session is the plan, and its 50 rounds, after which the job can only bring
  back what there is.
- **The fence is on the Mac** (the desktop app). Each build runs in a folder of
  its own, outside the home folder (`/Users/Shared/JarvisBuilds`), in Claude
  Code's sandbox, under settings given on its command line:
  - it can write only in that folder, and reads nothing in the home folder but
    the Android SDK, read-only;
  - its network reaches only the package registries (npm, GitHub, Google's and
    Maven's, Gradle, crates.io, PyPI), and it has no web tools;
  - it starts with a clean environment, its tools' caches in the folder;
  - Stop on the Mac ends it.
- **What it made comes back to the job, not to anyone.** When Claude Code says
  it is done, the job calls `mac_finish`. The Mac sends, by its own device
  token, what its person installs (its `out` folder), the site and the source:
  plain files only, no links, 20 MB each. They go into the job's workshop
  folder, under `from-mac`. Whatever is bigger stays on the Mac, and the job is
  told so. Then the job checks it as it would its own and files the usual
  Publish card for a site, the pull request card for a change to its
  repository, or gives the files in Jobs. Nothing is live until that card is
  tapped too.
- **The folder stays.** It is the project's when the job is in one, so a later
  Claude Code job in the same project goes on from what is there; else the
  job's own. It ends when the job ends: a job that stops, or finishes without
  bringing the files back, stops its session on the Mac.

**What it does not protect against.** The notes come from the web: a page could
steer them, and so the build; and the job's answers carry what it read too. The
person sees the notes on the card, and Claude Code is told they are reference
only. Still, what a steered build could do is bounded by its folder, the package
registries and a home folder it cannot read. Packages run their install scripts
inside the same sandbox, and one that means harm can publish what is in the
folder with an account of its own on a registry: for a private repository that
is its files, and the card says so. A process that detaches itself from the
build survives Stop. The time is the person's Claude plan's, bounded only by the
rounds and by a day's wait for its limit. Kept folders grow, caches included,
until the person removes them. And an app it made runs only when its person
opens or installs it: nobody has read its code.

### Pinned commands

The owner wanted his Macs' and his NAS's health checked while nobody asks: the
disk, the containers, the backups, the updates waiting. A routine that asks a
model to do it would have the model between what it reads (a container's log,
a file's name) and the next command, with nobody watching, which is the very
thing the rules above keep from a Mac. So a routine never asks for a command:
it runs one its person pinned, exactly, by code (`lib/mac-pins.ts`).

- **No model at run time.** A pin is an exact command for one of its person's
  Macs. A routine of the `command` kind sends that text, and nothing else, to
  that Mac at its time: no model reads anything before the Mac gets it, so
  nothing a page, a mail, an event's words or the command's own output says
  can choose what runs, or change it. What came with the routine (an event's
  words, a run now) is never put into the command.
- **At a time only.** Once, daily or on a cron schedule, so at most hourly:
  never an event, a watch, a page or the calendar, which devices, Home
  Assistant, components and other people's words set off. Each pin runs at
  most once in its gap (60 minutes unless its person chose 15 to 1440), marked
  before it is sent, so two routines or a run now cannot hammer it.
- **Its person's own, by hand.** Pins are made only by their person, signed
  in, holding `computer`, by hand: in Routines → Mac commands, or from a
  command line of a skill they wrote or brought in (Memory → Specialties,
  **Commands…**), where code finds the shell lines and they pick the Mac and
  whether it changes things. Nothing is kept until they save it. Pins are
  kept in the object under their own key. A command routine is made,
  switched on, changed and run now only by them too.
- **Or asked for, and kept by a tap.** "Pin that command for my routines"
  (the computer tool's `pin`) is gated as running one is: their own words, a
  turn that read nothing someone else wrote, not overheard, never a device.
  It runs nothing: code refuses a text that could not be pinned, then files a
  card showing the whole command and its Mac, and saying when it fetches
  something and runs it. The card cannot be undone, so only a tap keeps it,
  on a signed-in screen (`mac_pin_keep`, approved only; never words, a
  standing permission or a device), and only while the person and whoever
  taps hold `computer` and the Mac is still theirs. A pin kept this way is
  kept as changing things, which no routine runs until they allow it by hand. A device, whatever it holds, gets `403` on every one
  of those, and reads its runs without what it printed; it may still remove
  one. A routine runs with its person's environment, which says nothing of a
  device, so code checks again, when it is made and when it runs, that its
  maker is a person (`isPersonWho`) who may still use their Mac. A routine
  names only its own person's pins.
- **The text never changes, and hides nothing.** A pin is one line of
  printable ASCII, up to 1,000 characters, shown whole and never trimmed:
  nothing direction-changing, zero-width or look-alike can sit in it. Its text
  and Mac never change once kept: a different command is a new pin.
- **What changes things waits for a hand.** Each pin says whether it only
  reads or changes things. One that changes things is not routines' until its
  person allows it, by hand, after a confirmation; one that only reads is.
- **Told by code, quoted, never spoken.** Code reads how it ended (the exit
  code, or that the Mac was offline, late, busy, stopped or out of time) and
  writes the alert; by default it says something only when the command fails.
  What it printed follows, its last 1,000 characters, quoted as someone
  else's under the fixed label `output`, never the pin's name, which the fence
  could not then be known by. The alert is not spoken, and a reply to it
  carries the quote, so a command asked for in that turn is refused.

**What it does not protect against.** The text is pinned, not what it calls: a
script, an `ssh` to another machine, `~/.zprofile`, `.zshenv` and `PATH` are
whatever they are at run time. A Mac asleep, with control off or stopped fails
every pin until it is back, and one busy with something its person asked
fails that run. A command that meets a macOS permission prompt waits until it
runs out of time. The wait for the Mac is in memory: a deploy while it waits
loses the outcome (Routines shows it sent, with no answer yet) while the
command goes on, and what it started over `ssh` goes on after a time-out too,
so a check that changes things is not routines' by default. What it printed
reaches every place its alerts go. And its person may read it and ask, in a
new message, for what it said: that is theirs to judge.

## Architecture

One Cloudflare Worker serves both the app and `/api/*`, so the app needs no CORS
and ships in one deploy.

```
Browser (car, phone, laptop) ──WebRTC: audio + "oai-events" data channel──> OpenAI GPT-Live
      │                                 session.delegation.created comes back on the channel
      │
      └── HTTPS /api/* (owner key or device token) ──> Cloudflare Worker
             /api/session   relays the SDP offer to OpenAI and returns the answer
             /api/delegate  router model + tools: Tessie, Gmail, Calendar, Contacts,
                            Maps, Spotify, web search, Home Assistant and other MCP
                            servers, Hermes at home (through Cloudflare Access)
             storage        Durable Object STATE: memory, panel settings, device
                            counters, follow-up threads
                            KV CONFIG: device tokens, Google and Spotify tokens,
                            MCP server list, router model choice
```

OpenAI never calls the Worker. The delegation event reaches the browser, and the
browser posts the transcript to `/api/delegate`.

GPT‑Live has **no ephemeral client secret**: the browser posts its SDP offer to the Worker,
the Worker calls `live.create()` with the offer inline and returns the answer. The OpenAI
key never reaches the car.

## Running and deploying

See the [README](../README.md): Cloudflare Workers or Docker.

**In Docker the runtime is `wrangler dev`, with its developer's helpers off**
(`docker/entrypoint.sh`). Two are on by default. The trace store writes every call the
runtime makes (a request, each call to the Durable Object, an alarm) to a database of
its own under `/data`, which nothing empties: 161 plain requests that read and wrote
nothing made 188 commits there, and 2 in Jarvis's own, and the runtime does nothing else
while the disk is waited for. Measured on a NAS with hard disks: a signed-in request took
1.7 seconds with it and 5 milliseconds without, and Home Assistant's fast path, while a
background job worked, ran out of its three seconds with it and took a tenth of one
without. It also holds the addresses asked for. The local explorer is a
page (`/cdn-cgi/local/explorer`) of everything stored, which asks for no key: the runtime
lets through whoever says `Host: localhost`, which stops a page in a browser and nobody
on the same network. `test/docker-entry.test.ts` fails if wrangler renames either, and
CI looks at the running image.

## Other things that talk to it

The car is no longer the only client. A microcontroller, a pair of smartglasses or
a script can each hold their own credential, and `POST /api/v1/ask` takes one
string and returns one JSON object — no SSE frames, no heartbeat, which is what
makes an ESP32 practical.

```bash
curl -X POST https://jarvis.example.com/api/v1/ask \
     -H "Authorization: Bearer jdv1_…" \
     -d '{"text":"how much charge is left in the car?"}'
```

Tokens are minted from the **devices** panel in the app, which shows each one once
— with a QR encoding the `#key=` URL, so glasses scan it and arrive signed in
rather than being typed into. Every token carries scopes, and the agent is only
ever shown the tools its scopes allow: a tool a caller lacks is not in the prompt
to be argued around.

[api.md](api.md) is the reference, including a complete ESP32 sketch and
the two TLS traps that otherwise cost a weekend.

The page itself is a PWA. Open it on a phone, add to home screen, and it launches
standalone. The service worker caches the shell and never `/api/*` — every answer
there is live state, and a cached one is a wrong one.

### The desktop app

The desktop app (Mac and Windows, its own repository) is a Chromium window on
the person's own Jarvis address: it loads the live origin rather than a copy
of the app, so every feature, fix and sign-in is the web app's, with nothing
to keep in step. What a browser cannot do it adds through a bridge its preload
puts on the page, on that origin only, as `window.jarvisDesktop`. The page
uses it only when `version` is 1 (`src/app/desktop.ts`); without it nothing
changes. Version 1, which the other repository builds against:

- `version: 1`
- `inUse(): Promise<boolean>`: the computer was used in the last 120 s and
  is not locked.
- `onPresence(cb)`: `inUse()` has changed.
- `notify({ id, title, text })`: a native notification. Electron has no Web
  Push, so alerts come over the events socket and the page shows them this
  way while its window is behind others; the Alerts panel says so instead
  of offering notifications.
- `onTalk(cb)`: the global talk shortcut was pressed. Chat comes forward and
  it does what tapping the orb does.
- `passkeys: boolean`: false where the platform passkey cannot work
  (Electron on a Mac). The page then offers no passkey, and pairing signs the
  window in.
- `onLinkComputer(cb(name))` and `computerLinked({ token } | { error })`,
  optional, so looked for and not assumed: the person turned on "Let Jarvis
  control this Mac", and the page makes a device of theirs named so, with
  `alerts` and `computer`, and hands its token over once
  (`src/app/computerLink.ts`; "The Mac", above).

Push-to-talk records and sends the audio there even where the browser's own
recognition is chosen: Electron has the object but not Google's service
behind it.

A screen counts as seen, for the socket's presence and its ack, when the page
is in front or the computer is in use. A window behind others on a computer
someone is using is seen: the notification is in front of them. An idle or
locked computer is not, however open the window, or an alert would stop at a
desk nobody is at instead of going on to the phone.

### The wall panel's firmware

A wall panel is screwed to a wall, so it updates itself, from the one address it
already knows and holds a token for ([api.md](api.md#wall-panel-firmware),
`lib/firmware.ts`). The image is kept in the Durable Object: a bucket for it would be a
new binding, a step for everyone who updates Jarvis. It is kept in pieces of 1 MiB,
because a stored value may be 2 MB and an image is more, and given out a piece at a time,
so a panel on a weak signal goes on from where it was cut off. The pieces are text
(base64url), a third larger than the bytes, because a move to another Jarvis carries only
what JSON does (`lib/move.ts`). And the file says for itself which project, chip and
version it is, and ends in its own hash: nothing is typed in by hand, and another
project's build, another chip's, or one cut short is refused before any panel sees it.
That is checked in the object too, which has more processor time than a Worker on the
free plan.

## Security

Every `/api/*` route is gated by the owner key or a device token. The
exceptions are the Google and Spotify sign-in callbacks, which a third party
redirects to and which carry a single-use `state` value instead, and a page
Jarvis made (`/api/v1/p/<id>`, `routes/page.ts`), whose link carries its own
proof: a view link signed with a key that never leaves the Durable Object,
good for an hour, or, once an admin taps Share, a random token kept only as
its hash, until Stop sharing. A page is served on the app's own origin, beside
the stored owner key, so it is never written by the model as HTML: Jarvis gives
words in sections and one fixed template escapes them, and its policy
sandboxes it (an origin of its own) and allows no script at all. Enter the owner
key once on the unlock screen (or pass `#key=…` once) and it is remembered in
`localStorage`.

The key is 16 characters from a Crockford-style base32 alphabet with I, L, O and U
removed — 80 bits, so brute force is infeasible, but nothing in it can be misread
on a dashboard. Both sides uppercase and strip non-alphanumerics before comparing,
so the car keyboard's stray capitals, spaces and dashes all still authenticate. A
key that stops working re-opens the unlock screen rather than dead-ending on an
orb that will never start.

Devices are the exception to "one shared secret": each carries its own `jdv1_…`
token, stored only as a SHA-256 digest — which is also its KV key, so a lookup is
one read with no string comparison anywhere. Device tokens are never normalised
(that would throw away their entropy), they cannot reach the administrative
routes whatever scopes they hold, and any one of them can be revoked without
touching the car. The shared secret above remains the owner's credential.
Devices are made and revoked by people, never by a device: the owner key,
anyone signed in to the family for themselves (a guest makes none, and each
person has at most 30), or an admin for anyone, though a device for the person
who set up the family is made only by the owner key or by them. An app that signs in with OAuth (`/api/v1/oauth/*`) becomes a device
when the person signed in allows it. A device made for someone never reaches
more than they do: its scopes are narrowed to theirs at every request.

This gate is not decoration. The Hermes API server's own documentation warns that it grants
*"full access to hermes-agent's toolset, including terminal commands"*, and Jarvis is
connected to it, so anyone who can reach `/api/*` can reach a shell at home. Secrets stay
in the Worker, and the perimeter carries the weight.
