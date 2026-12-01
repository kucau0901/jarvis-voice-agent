# Jarvis

A hands-free voice assistant for the car, the desk and the phone. You talk; it
answers in a natural voice and gets things done — your car, your house, your
mail and diary, your music, the web, and your own agents.

It runs in any modern browser, including the Tesla's, and was built first for a
Tesla Model 3 Highland. Deploy it to **Cloudflare Workers** (the free plan is
enough) or run it yourself with **Docker**.

> **In a Tesla:** the car's browser lets websites use the microphone from
> software 2026.26, which Tesla lists for cars with the AMD infotainment
> computer. Some countries block the browser while the car is moving
> (Australia, for one); there, Jarvis on the car's screen works only in Park, so
> use it from your phone instead. [docs/DESIGN.md](docs/DESIGN.md#the-in-car-probe)
> has a probe page to check your own car.
>
> Jarvis's voice is quieter than music, so Jarvis makes it louder itself: set
> the car's volume for your music and leave it there, and Spotify will not
> blast when a live conversation ends. To change how loud, per screen:
> **Settings → This screen → Jarvis's voice**.

- **Voice** — OpenAI GPT‑Live, speaking and listening in real time, in whatever
  language you speak (and mixing two in one sentence, which it handles).
- **A router with tools** — each request goes to a fast model that picks the
  right tool: your car (Tessie), your house (Home Assistant, over MCP), Gmail,
  Google Calendar and Contacts, Spotify, Google Maps and Places, web search.
- **Memory** — it remembers what you tell it: people, places, preferences,
  directories. Found again by meaning as well as by words, so "who's the
  pharmacist?" finds the "Assistant Pharmacy Officer", and a Malay question
  finds a fact saved in English. Stored in your own deployment, applied
  atomically, and shown in the app's **memory** panel, where you can add a
  fact or forget one. *Which is true now?* there finds facts that may disagree,
  or whose day has passed, for you to choose between; or ask Jarvis which facts
  disagree, and say which still hold.
- **It learns by itself** — now and then Jarvis looks back over what was said and
  done, and keeps what will help: facts about you, and *specialties*, how you like
  something done, so it is done that way next time; or say "learn this". Nothing
  waits for your OK: each shows as learned by Jarvis, and can be put back. A change
  to one of your own specialties, or one that uses your Mac, is only suggested: you
  read what it changes, with what to watch for, and keep it or not. Write
  one in a form too, share one with the family, or bring in a skill made for another
  agent (`SKILL.md`): from a file, or found among those Hermes uses, skills.sh and ClawHub.
- **It speaks first** — alerts reach an open Jarvis screen and are said aloud
  there without opening a paid voice session, or arrive as a notification on
  your phone. Telegram, ntfy, a signed webhook and Home Assistant are optional
  extra routes. "Send that to my phone" works from the car. Nothing to set up
  beyond the OpenAI key, and the app need not be open:
  [how Jarvis reaches you](docs/notifications.md).
- **Three ways to talk** — *Live* is GPT‑Live, a real conversation at $0.05 a
  minute while it is open. *Push‑to‑talk* is one question at a time:
  transcribed, answered by the same router with the same tools, and spoken
  back, for a fraction of a cent a question. The *Chat* tab is for noisy or
  quiet places: answers are written to be read, with exact figures and links,
  and cost the least of all. Live or push-to-talk is chosen per screen under
  the orb, in the *Jarvis* tab; one conversation
  across all three — and across your devices: ask in the car, and "what was
  that address again?" works on the phone or the glasses for half an hour.
  The chat itself is kept, a month of it on every screen of yours, and a
  year of it for Jarvis and Search to find what was said ("what did you say
  about the insurance in March?"), then deleted.
  Hearing and speaking can use OpenAI, Cloudflare Workers AI, or the device
  itself.
- **Panels, made by asking** — "put the gate and the porch light on a panel":
  the Home tab shows each person's own cards, live, with buttons that follow
  the state (a closed gate offers Open). They hold what Jarvis reaches for that
  person: Home Assistant, their car, what they have used, notes.
- **It can see** — "is there a car in the driveway?", "did the parcel arrive?":
  Jarvis looks at a camera (Home Assistant's, or any camera with a snapshot
  address) and answers from what it sees, showing you the frame. Routines can
  look too: "every evening at seven, tell me if a parcel is at the door".
- **Background jobs** — "look into the best dashcams under RM800 and let me
  know": work that takes minutes runs on its own, even with every screen
  closed, and the result arrives as an alert and waits in the **jobs** panel.
  A job reads your own things (mail, calendar, memory, the house, the car,
  cameras) or the web, never both, so nothing it reads of yours leaves in a search. You
  see its checklist and what it is doing, put it right as it works, and answer what
  it asks; what it could not do, and what it took for granted, comes first in its
  result. It never acts on its own: what it would do (lock the car, add an event,
  archive mail, send an email, a Home Assistant call) it proposes, and only you
  approve it: a tap, or for one that can be undone, your "yes" once Jarvis has read
  it to you. You may also let jobs do one kind that can be undone without asking (Jobs
  lists those, with Stop); anything irreversible, and anything for the house, always
  asks. For hard work, a stronger model; for work that splits, up to three helpers
  at once; for jobs that belong together, a project with its own rules and files.
  A long one carries on past what one conversation holds, and at your ChatGPT
  plan's limit it waits for the plan. Ask for
  research in depth and it runs on a stronger model, searches widely and comes
  back as a report, checked against its sources, for roughly $1–2 (the Jobs panel shows
  what each one cost), or as a team: three teams take different angles and
  share what they find, and one checked report comes back for roughly $4–7.
  A question for Hermes runs the same way, so its answer
  is never lost. [Background jobs guide](docs/jobs.md).
- **It makes and builds things** — with the optional [workshop](#run-with-docker), a
  container with no network, a job makes a spreadsheet, a PDF or a chart for you to
  save, or builds a small site or a change to code. Nothing goes out without your OK: a
  site to a folder on your own machine, by a tap or by saying yes once Jarvis has read
  you its card, where the version before can be put back; or a pull request to a
  repository you listed, by a tap.
- **Routines** — "remind me at five to call Mum", "every weekday at 7:30 tell
  me my first meeting and the traffic", "tell me when to leave for my
  appointments" (from your calendar, the car's position and live traffic), or
  anything set off by an event your home automation or phone sends. And
  **watches**: "tell me if the gate stays open ten minutes", "let me know when
  the car has finished charging" — Home Assistant checked every minute, at no
  AI cost. A routine can also start a background job ("every Friday at six, plan my
  next week"), with a limit on its cost and a last day. Said aloud or set up in the
  **routines** panel; run by the server, so no screen has to be open.
- **Your own agents** — any MCP server, outside services you add in chat as
  skills (a bot, an automation, your own code), and optionally a
  [Hermes](https://github.com/NousResearch/hermes-agent) agent at home, asked only
  when you name it, which can also build what research found and deploy it.
  [Hermes guide](docs/hermes.md).
- **Components** — plug another system into Jarvis: a school's timetable, a
  shop's till. It is an MCP server an admin approves tool by tool and shares
  person by person, and it can report what happened ("a teacher filed
  leave") for Jarvis to tell, or to start a routine. Jarvis asks before
  acting through one when nobody is there, unless you set that one tool to
  run by itself, and then it tells you each time.
  [Building a component](docs/components.md), with a
  [worked example](docs/components/school/).
- **Smart glasses** — on Even Realities G2, say *"Hi Even"* and ask: Jarvis
  takes the place of the glasses' built-in assistant, so there is no app to
  open, hands-free. Unlike an agent such as OpenClaw or Hermes connected
  directly, house commands take about a second, answers are written to fit the
  display, and slow work runs as a background job, with Hermes still a question
  away. [Setup guide](docs/even-g2.md).
- **Other devices** — an ESP32 or anything else can use it through a small
  [device API](docs/api.md) with per-device, revocable, scoped tokens.
- **Your family** — everyone signs in as themselves with a passkey (no
  passwords), the car and other screens pair with a short code, and an admin
  decides what each person reaches. Name the assistant what you like.
  [Sharing Jarvis with your family](docs/family.md).
- **Set up in the browser** — every key and setting is entered, tested and
  changed in the app's settings panel. You need exactly one secret to deploy.

How it works, and why it is built this way: [docs/DESIGN.md](docs/DESIGN.md).

## What you need

- A **ChatGPT Plus or Pro** plan, or an **OpenAI** API key: either is
  enough. Connected in settings, your ChatGPT plan pays for every question,
  chat, job and routine out of the usage it already includes
  ([below](#use-your-chatgpt-plan)). An API key is needed only for live voice
  (GPT‑Live, which the plan does not cover) and, if you allow it, to carry on
  when the plan's limit is reached. Live voice is billed per minute of open
  session, so Jarvis closes a session after 30 seconds in which nobody spoke;
  while it works on a request, it waits up to two minutes after you last spoke.
- Optional, each switching on its own tools: a [Tessie](https://tessie.com)
  account for the car, Home Assistant for the house, a Google Cloud OAuth
  client for mail and calendar, a Spotify app, Google Maps keys, a Hermes agent.

## Deploy to Cloudflare

```bash
git clone https://github.com/kucau0901/jarvis-voice-agent && cd jarvis-voice-agent
npm install
cp wrangler.example.jsonc wrangler.jsonc
npx wrangler login
npx wrangler kv namespace create CONFIG      # put the id it prints into wrangler.jsonc
```

Make an owner key — the one secret that unlocks your Jarvis — and give it to
the Worker:

```bash
LC_ALL=C tr -dc '0-9A-HJKMNP-TV-Z' </dev/urandom | head -c16; echo
npx wrangler secret put JARVIS_SHARED_SECRET
```

Then deploy and open the address it prints:

```bash
npm run deploy
```

Enter the owner key once on the unlock screen, open **settings**, and connect
your ChatGPT plan, or paste an OpenAI key. That's it; add the other services
from the same panel whenever you like.

### Use your ChatGPT plan

Settings → **ChatGPT plan** → *Connect ChatGPT*. Sign in to ChatGPT in the tab
that opens and allow Jarvis. The tab then ends on a page at `127.0.0.1` that
cannot be reached: that is expected, because OpenAI only sends you back to an
address on your own computer. Copy that page's whole address, paste it into
Settings and press **Finish**. One plan serves the whole family.

- With an API key too, the plan is used first. The key runs live voice, and,
  unless you switch it off (*Use the key when the plan is used up*), carries on
  when the plan's weekly limit is reached; Jarvis tells you when it does.
- Without a key: no live voice (push-to-talk and typing work, hearing and
  speaking through Cloudflare's Workers AI), and memory is searched by words
  rather than by meaning.
- Usage shows questions answered on the plan at no cost.
- OpenAI offers this to open-source projects ("Sign in with ChatGPT", plan
  usage). It describes running such an app on your own server; it also says
  remotely hosted apps should fill in an interest form, so it may one day ask
  that of a Worker. If the plan stops working, the API key still runs Jarvis.

> **Error 10063, "You need a workers.dev subdomain"?** Jarvis keeps its memory
> in a Durable Object, and Cloudflare will not create one until your account has
> a workers.dev subdomain. Open **Workers & Pages** in the Cloudflare dashboard
> once — that creates it — and deploy again.

> **Keep the `durable_objects` block in `wrangler.jsonc`.** Memory and the
> settings you save in the panel live in that object. A config without it still
> deploys, but Jarvis quietly keeps memory in KV instead — on a deployment that
> already had the object, an out-of-date copy — and the settings panel cannot
> save. After a deploy, `env.STATE (JarvisState)` should be in the list of
> bindings wrangler prints.

**Your own domain:** uncomment `routes` in `wrangler.jsonc` and set
`workers_dev` to `false`, so Jarvis is served only there, behind your zone's
security rules.

## Run with Docker

The image runs the same code as Cloudflare, in Cloudflare's open-source
runtime, so every feature works the same. Memory and settings live in a volume.

```bash
git clone https://github.com/kucau0901/jarvis-voice-agent && cd jarvis-voice-agent
echo "JARVIS_SHARED_SECRET=$(LC_ALL=C tr -dc '0-9A-HJKMNP-TV-Z' </dev/urandom | head -c16)" > .env
cat .env                                     # this is your owner key
docker compose up -d
```

Open **http://localhost:8787**, enter the key, and configure the rest in
**settings**.

**Using it from a phone or anywhere else:** browsers only allow the microphone
over HTTPS (or on localhost). Point a domain at the machine, then:

```bash
echo "JARVIS_DOMAIN=jarvis.example.com" >> .env
echo "PUBLIC_URL=https://jarvis.example.com" >> .env
docker compose --profile https up -d         # Caddy fetches a certificate
```

Or put Cloudflare Tunnel or Tailscale in front instead. Behind any proxy, set
`PUBLIC_URL` (in `.env` or the settings panel) so Google and Spotify sign-in
return to the right address.

**A browser Jarvis can drive** (optional): a full Chrome beside Jarvis, for
websites that have to be worked like a person does: signed-in pages, forms,
portals.

```bash
echo "BROWSER_URL=http://127.0.0.1:9222" >> .env
docker compose --profile browser up -d
```

It needs about 500 MB of memory idle and is given up to 2 GB. Nobody can use it
until an admin gives them the **browser** reach (Family, or a device's scopes):
it is signed in wherever you signed it in. Jarvis reads pages as text, presses
and fills by number. You sign in yourself in the app's **Browser** panel,
which shows the browser's screen and takes your taps and typing. For a site
that signs you out after a while, save the sign-in there: it is kept sealed,
used only on that site and only for you, and the assistant itself never sees
the password. An "are you human" check is always yours to do. A routine uses
the browser only on the sites you list there for routines, and none until you
do. None of the
browser's ports is published: only Jarvis reaches it. Why it is built this
way: [DESIGN.md](docs/DESIGN.md#the-browser).

**A workshop for background jobs** (optional): a container where a job may run
programs and make files for you to save, a spreadsheet or a PDF.

```bash
echo "WORKSHOP_URL=http://127.0.0.1:9377" >> .env
echo "WORKSHOP_TOKEN=$(openssl rand -hex 24)" >> .env
docker compose --profile workshop up -d --build
```

The first build downloads about 350 MB of programs (Python, pandas, pandoc and
the like) and keeps about 1.3 GB on disk, and takes about half an hour on a NAS with
hard disks; after that it has **no network at all**, no password or key, and
nothing of Jarvis's but what a job was given. It is given 1.2 GB of memory.
Nobody but an admin has the **workshop** reach until you give it (Family, or a
device's scopes), and no routine or Telegram chat ever does. What a job made is
kept for 14 days, or until you remove the job. A container is not a separate
machine: on a kernel with a flaw in it, a program could get out. On an old
kernel, or where that worries you, leave it off, or run Jarvis's containers in a
virtual machine of their own. Why it is built this way:
[DESIGN.md](docs/DESIGN.md#the-workshop).

**A sites folder, for what those jobs build** (optional, with the workshop): a small
server of static files, where **Publish** on a job's card puts a site. Anyone on your
network who knows its address can open it, so publish there what may be read there.

```bash
mkdir -p sites && sudo chown 1000:1000 sites
echo "SITES_DIR=./sites" >> .env
echo "SITES_ADDRESS=http://192.0.2.10:8090" >> .env
docker compose --profile workshop --profile sites up -d --build
```

`SITES_ADDRESS` is where you open it, for Jarvis to say (this machine's address; a
proxy's, if you put one in front), and `SITES_PORT` another port than 8090. Without
`SITES_DIR` they are kept in a Docker volume; a folder of your own must be one that user
1000 may write, as above. A folder in it that Jarvis did not make is left alone.
**Settings → Workshop → Test** says whether it answers.

**Pull requests** (optional, with the workshop): in **Settings → GitHub**, a
[fine-grained token](https://github.com/settings/personal-access-tokens) for the
repositories you choose, with **Contents** and **Pull requests** read and write and
nothing else, and their names as `owner/name`. An admin then says which one as they ask
("change the footer in owner/name"), or chooses it in **Jobs**. Keep your main branch
protected: Jarvis opens pull requests on branches of its own and merges nothing.

**Backups:** everything is in the `jarvis-data` volume.

```bash
docker run --rm -v jarvis-voice-agent_jarvis-data:/data -v "$PWD":/b busybox tar czf /b/jarvis-backup.tgz -C /data .
```

## Moving Jarvis

To take a running Jarvis somewhere else (Cloudflare to Docker, or one server to
another) with everything in it, so nobody signs in again or links an account
twice:

1. **Both on the same version**, the old one and the new one.
2. **Open the old one to the move.** Give it a `MOVE_KEY` of 24 characters or
   more: `npx wrangler secret put MOVE_KEY` on Cloudflare, or `MOVE_KEY=...` in
   `.env` and `docker compose up -d` with Docker. It can only be set this way,
   never in the settings panel, so the owner key alone opens nothing.
3. **On the new one**, signed in with its owner key: **Settings → Move another
   Jarvis here**, the old one's address and its `MOVE_KEY`. A Jarvis that
   already holds something asks you to tick "Erase what this Jarvis holds
   first".
4. **Check it**, if you like: **Check against it**, beside the button that
   moved it, reads the old one again and names anything that is not on the new
   one, or differs, and writes nothing. What the old one has done since the
   move (a conversation, a device last seen) shows as different.
5. **Put the old one on standby** if you are keeping it to go back to: give it
   `JARVIS_STANDBY=1` the same way. It keeps everything and stops acting on its
   own clock (routines, watches, jobs), which taking its address away does not
   do; two Jarvises with the same routines would each run them. Remove it to
   bring the old one back.
6. **Remove `MOVE_KEY`** from the old one (`npx wrangler secret delete
   MOVE_KEY`), then point your address at the new one. Keep the same address
   and passkeys, Google and Spotify sign-in go on working; with the same
   `JARVIS_SHARED_SECRET`, so does Telegram.

What moves is everything the old one keeps, saved keys and tokens included,
from its server to the new one's: none of it passes through your browser.
Settings the old one was given at deploy time (Worker secrets, or its `.env`)
come too, and are saved as settings on the new one, since Cloudflare shows a
secret's value to nobody. Two things do not: the owner key, which the new one
has its own of, and a `ROUTER_MODEL` set at deploy time.
While `MOVE_KEY` is set, whoever holds it can read all of it, so make it long,
tell nobody, and remove it when you are done. The old one is left as it was.

## Updating

Jarvis is released in numbered versions, each with notes in
[CHANGELOG.md](CHANGELOG.md) and on the
[releases page](https://github.com/kucau0901/jarvis-voice-agent/releases).
The number says what an update asks of you:

- **1.0.1** — a fix. Update when convenient.
- **1.1.0** — new features. Nothing to do but update.
- **2.0.0** — updating needs a step from you (a new secret, a changed
  setting), listed under **Action needed** in its notes. Read them first.

The version you are running is at the foot of the menu in **Settings**, which
also says when a newer one is out, with a link to what changed. To be told by
GitHub, choose **Watch → Custom → Releases** on the repository.

To move to the newest release:

```bash
git fetch --tags
git checkout "$(git tag --list 'v*' --sort=-v:refname | head -n 1)"
```

then `npm ci && npm run deploy` on Cloudflare, or `docker compose up -d --build`
with Docker. To pick a particular version, `git checkout v1.1.0` instead.

A release is a version that has been in use before it was numbered. `main`
has everything since, sooner and less tried; a fresh clone starts there, and
the two commands above move it to the newest release. To follow `main`
instead: `git checkout main && git pull`.

Your memory, settings and devices are kept across updates. A fork can point
the check at its own releases with the `UPDATE_REPO` setting (Settings →
Advanced), or turn it off.

## Settings

Everything lives in the settings panel, grouped by service, each with a short
note on where to get the value and a **Test** button that checks it against the
real service — before you save, if you like.

- **Secrets never reach the browser.** The panel shows a fingerprint
  (`••••iZYA · sha256 49598a4b`) so you can tell which key is set, never the key.
- **A value saved in the panel wins** over one set as a Worker secret or
  environment variable, which in turn wins over the default. Clear a saved value
  to fall back.
- **A stored token never follows a changed address.** If a service's URL is
  changed in the panel, its token is withheld until it is entered again — so
  someone holding the owner key cannot redirect your Home Assistant token, or
  your OpenAI key, to a server of their own. A family member's own Home
  Assistant token is likewise used only at the address it was checked with.
- **Where you are** (time zone, country, language, units) drives times,
  directions, address lookups and distances.

The owner key is the one exception: it is what lets you in, so it is set at
deploy time. To change it, run `npx wrangler secret put JARVIS_SHARED_SECRET`
(or change `.env` and restart the container), then enter the new key once on
each screen. Device tokens keep working.

## Other devices

`POST /api/v1/ask` takes text and returns an answer, for anything that can make
an HTTPS request. Mint a token per device in the app's **devices** panel, with
only the scopes it needs, and revoke it there. See [docs/api.md](docs/api.md),
including an ESP32 example. Even Realities G2 glasses have a step-by-step
guide of their own: [docs/even-g2.md](docs/even-g2.md). Grok and other
assistants that connect to MCP servers can ask Jarvis through `/api/v1/mcp`,
signing in with OAuth or a device token, and reach only what you allow:
[docs/api.md](docs/api.md#grok-and-other-mcp-clients).

## Security

- Every `/api/*` route needs the owner key, a family member's session or a
  device token, except signing in itself (rate-limited) and the Google and
  Spotify sign-in callbacks, which carry a single-use code instead. Members
  sign in with passkeys; there are no passwords. Device tokens and members are
  scoped (`car.read`, `home`, `mail`, …), rate-limited and individually
  revocable; administration is for the owner key and family admins.
- Credentials stay on the server. Text written by other people — email bodies,
  calendar invitations, reviews, what a component returns or reports — is
  fenced as data and never followed as an instruction.
- The server-rendered pages send a Content-Security-Policy that allows no
  script.

Found a vulnerability? Please open a private security advisory on GitHub
rather than a public issue.

## Development

```bash
npm install
cp wrangler.example.jsonc wrangler.jsonc && npx wrangler types
npm test            # ~1,200 tests, no framework, Node runs the TypeScript directly
npm run typecheck
npm run dev         # Vite, with the Worker in workerd
```

Every change that someone running a copy would notice gets a line under
**[Unreleased]** in [CHANGELOG.md](CHANGELOG.md). How versions are numbered
and released: [docs/RELEASING.md](docs/RELEASING.md).

## Licence

[MIT](LICENSE)
