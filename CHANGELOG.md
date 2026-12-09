# Changelog

What changed in each version of Jarvis, newest first.

Versions follow [semantic versioning](https://semver.org), read from the side
of someone running their own copy:

- **Major** (2.0.0) — updating needs you to do something: a new secret, a
  changed setting, a step to run. It is listed under **Action needed**.
- **Minor** (1.1.0) — new features. Update and carry on.
- **Patch** (1.0.1) — fixes only.

The version you are running is at the foot of the menu in **Settings**, which
also says when a newer one is out. To hear from GitHub instead, choose
**Watch → Custom → Releases** on the repository. How to update is at the foot
of every release, and in the [README](README.md#updating).

## [Unreleased]

### Added

- **A one-shot, no-send Facebook observation for the owner.** `POST /api/facebook/replies`
  `{"action": "observe", "postId": "…"}` reads the front tab (which must be on that post's exact thread, with the
  notifications panel open) and records what is visible as a baseline. Ten minutes later the object's alarm reads
  the tab once more. If exactly one new comment notice on that thread shows up, it finds that comment's
  structured row, following the notice's own link in the same tab if needed (one `Page.navigate`, nothing pressed
  or typed). The result appears under `observe` in the status, with counts and fixed words only: the facts it
  checked are listed apart from what it never reads (the post's owner, the comment's author, time and words).
  `{"action": "observe-cancel"}` stops it. It drafts, claims, enables and sends nothing, and never armed it does
  nothing at all (`lib/facebook-observe.ts`).
- **Facebook replies for the owner, wired but held off.** `/api/facebook/replies` and
  `lib/facebook-replies-runtime.ts` connect the scheduler, the read-only source and the exact sender
  below to the state object: its alarm, `rearm()` and five owner methods. The route is the owner's
  alone (the owner key, or the first person signed in), checked in the route, in `scopes.ts` and
  again by the object; never another admin's, a member's or a device's. Nothing goes in the
  address, and it takes exactly these requests, nothing else:
  - `GET` — status: the saved page and posts, the schedule, whether it is on, the baseline, the
    first and last runs, open claims, what is missing, and how to stop it. IDs, counts and fixed
    words only.
  - `POST {"action": "preflight"}` — no-send and read-only: one probe and one listing of the
    source, nothing else. It builds no scheduler or sender, takes no lease, baseline or claim,
    writes no schedule and asks no model. It does read the live browser's front tab when the owner
    calls it.
  - `POST {"action": "profile-card", "pageId": "<numeric>", "postId": "<one post key>"}` — the
    owner's one-post profile-card diagnostic (`profileCardDiagnostic` in
    `lib/facebook-profile-card.ts`). It needs no saved config, so it works before `enable` (which
    still answers 409). It makes one read-only reading of the front tab (one `Runtime.evaluate`,
    the tab listed before and after) and nothing else: no enable, no config read or written, no
    schedule, claim, draft, sender or browser input. `pageId` and `postId` are lookups only. They
    are compared with the tab's own profile route and the cards' own links, and are never taken as
    who is signed in or as permission for anything. `postId` is exactly one numeric ID or one
    `pfbid:<owner>:<pfbid>` key, never a list or an address. Exactly these three fields are
    accepted; any other field (a URL, an account) is a 400. While `PROFILE_CARD_CONTRACTS` is
    `null` the reading is **structure only**: it never runs an account, insights or owner selector,
    and the owner binding is always `"profile-card-unverified"`, never corroborated. The answer
    always has every field below. It is 400 when the reason is `bad-page-id` or `bad-post-id`, and
    200 otherwise (read or refused):

    ```json
    {
      "noSend": true,
      "evidenceOnly": true,
      "mode": "structure",
      "outcome": "read",
      "reason": "read",
      "postId": "200000000001",
      "view": "numeric",
      "counts": { "cards": 1, "holders": 1, "ownKeys": 1, "otherKeys": 0 },
      "binding": "bound",
      "owner": { "outcome": "refused", "reason": "profile-card-unverified" }
    }
    ```

    - `mode`: `"structure"` (no contracts) or `"owner"` (contracts present, which happens in tests
      only).
    - `outcome`/`reason`: `"read"`/`"read"`, or `"refused"` with one of `bad-page-id`,
      `bad-post-id`, `no-browser`, `browser-unreachable`, `no-tab`, `no-answer`, `tab-changed`,
      `unreadable`, `not-top-frame`, `off-origin`, `auth-or-checkpoint`, `page-loading`,
      `navigated`, `page-error`, `surface-covered`, `account-unreadable`, `account-off-bar`,
      `insights-unreadable`, `page-too-large`, `address-changed`, `not-profile-view` or
      `not-own-profile`. When refused, `view`, `counts`, `binding` and `owner` are all `null`.
    - `postId`: the requested key, echoed only once it has passed validation; otherwise `null`.
    - `view`: `"numeric"` (profile.php, whose id must equal `pageId`) or `"vanity"`. Either one is
      a precondition only.
    - `counts.cards`: the number of top-level articles. `counts.holders`: how many of them link the
      key through their own links or their comment links. `ownKeys` and `otherKeys` are reported
      for a single holder only (otherwise `null`): `ownKeys` is the number of distinct posts the
      card's own links name (an unkeyable link counts as one), and `otherKeys` is the number of
      distinct posts other than the key that its comment links name.
    - `binding`: `no-card`, `many-cards`, `card-key-unclear`, `card-mixed` or `bound`, decided from
      links alone.
    - `owner`: `{"outcome": "refused", "reason": "profile-card-unverified"}` in structure mode.
      In owner mode it is `account-not-numeric` or `account-not-page`, or else the proof's own
      per-post answer (`no-insights` … `not-owner`, or `corroborated`). Even `corroborated` is
      evidence only: no readiness, enable, scheduler or send reads it.
  - `POST {"action": "disable"}` — always allowed. Replies go off and the alarm is pointed again,
    so there is no wake after. This is how to stop it, and every status says so.
  - `POST {"action": "enable", "pageId": "…", "postIds": ["…"]}` — refused with 409, and nothing
    written, unless every part is there (all six source contracts, the exact sender's contracts,
    the browser and the drafter), a model can answer now, and the source proves in this same
    request that the browser is acting as exactly that page and that the listing reads cleanly.
  The scheduler joins the object's one alarm only through its own next wake, and that wake is
  null whenever replies are off, were never set up, or any part is missing. A failure in the wake
  or the run never breaks the alarm, and the alarm does not wait for a run. The drafter is the
  tool-less one-shot model call; runs are told to the owner as an alert in fixed words.

  **Production cannot turn this on or schedule any post.** Every contract it needs is `null` in
  the code: the six source contracts (`SOURCE_CONTRACTS`), the exact sender's (`EXACT_CONTRACTS`),
  the owner proof's (`OWNER_CONTRACTS`) and the comment time zone (`COMMENT_TIME_ZONE`). With
  them null there is no sender, so there is never a wake and no run; `enable` answers 409 listing
  `source.*` and `exact.contracts` as missing; status shows them missing. There is no flag,
  setting or stored value that stands in for a contract: turning this on needs a later, reviewed
  code change that adds each contract with a cleaned sample of the real page beside its test.
  There is no tool, routine or job for it.
- **Two guarded browser helpers in `lib/browser.ts`.** Both connect only to the tab already in
  front, only on `https://www.facebook.com` exactly over https, ask `Page.enable` so a message box
  is heard of (dismissed, never accepted, and the tab treated as broken after), and never retry.
  Neither can open, navigate, bring forward or close a tab, or press a key.
  - `browserExact()` is the exact sender's only way in. Beyond reading a script's answer it can
    press the mouse at one place (move, press, release), insert text where the keyboard is
    (`Input.insertText`), and reload the page. These are the first calls in the app that press
    and type on Facebook. It is reached only through the exact sender, which does not exist while
    `EXACT_CONTRACTS` is null.
  - `browserHoverTab()` can only move the pointer once with no button held, read, and list the
    tabs again to check the same tab is still in front. It is used only by the hover proof below.
- **The exact sender.** `lib/facebook-exact-sender.ts` posts one reply under one exact comment by
  typing the words into that comment's own reply box and pressing the box's own Send control
  (never Enter), then reloads and calls it "verified" only when one new reply by the page under
  that exact comment shows the posted words. Its steps are fixed: request, tab, row, before,
  composer, typed, submit, receipt. It takes no claim of its own; the coordinator's is the only
  one. It is built only when `EXACT_CONTRACTS` is set, and it is `null`, so there is no sender in
  the app.
- **Three read-only proofs, evidence only and wired to nothing.** None has a route, tool, routine,
  job or alarm, none reads or writes storage, and nothing decides a send from them.
  `lib/facebook-hover-proof.ts` hovers one comment's canonical timestamp link once (one pointer
  move, no button) and checks exactly one tooltip belongs to it. `lib/facebook-owner-proof.ts`
  checks that the post's author and the signed-in identity, read from the same surface, match
  exactly; it reads only, sends no input, and with `OWNER_CONTRACTS` null it refuses
  "owner-unverified" before asking the browser anything. `lib/facebook-comment-time.ts` reads a
  tooltip's date and time and decides whether the comment is late enough to reply to; it touches
  no browser, and with `COMMENT_TIME_ZONE` null every reading is refused "time-zone-unverified".
- **A read-only Facebook source for scheduled replies.** It reads the tab already
  open in Jarvis Chrome, through the same browser connection as the Facebook diagnostics, and
  checks that the same tab is still in front afterwards. It reads the open Notifications panel's
  links and the thread's structured comment rows, and pairs each comment notice with exactly one
  row on that thread. It presses, types, navigates and stores nothing. It cannot yet tell which
  page the browser is acting as, who owns the post, who wrote a comment or when, which words are
  the comment, or whether the panel shows every notification. Each of those needs a check against
  a cleaned sample of the real page, and none has one yet, so every reading ends in a named refusal
  such as `acting-page-unverified` or `ownership-unverified`. The scheduler records that word.
  It is the adapter the replies runtime above gives the scheduler, and the owner's preflight and
  enable read it. Nothing is claimed, drafted or sent through it, and posting stays off.

- **A handled ledger for Facebook comments, kept by hand.** The owner can mark a comment as dealt
  with at `/api/facebook/handled`, by its numeric ID or its facebook.com link, list what is
  marked, ask about one, and take a mark back. It is the owner's alone (the owner key, or the
  first person signed in): never another admin's, a member's or a device's, and there is no tool
  for it, so nothing is marked by a model. A mark says only that the owner marked it: Jarvis does
  not read Facebook for it, and it never says a reply was posted or verified. The ledger holds
  1,000 marks and refuses more when full, rather than dropping an old one. Asking about a mark or
  taking one back takes one `target` and nothing else in the address, so a link pasted without
  URL-encoding is refused rather than read as a different comment. A stored ledger that is not
  what Jarvis wrote is an error and is left untouched, never read as empty or written over, and
  a removal that did not take is an error, not "was not marked". Nothing uses it yet: no routine
  or job reads it.
- **A read-only look at comment-row structure on the Facebook page already open.** The owner can ask `/api/facebook/targets` how many rows on the front tab have the shape a reply would need, and why the others do not. It reads once, only on `https://www.facebook.com` exactly, and gives back counts and fixed reasons: never a link, a comment's number, its words or its author. Nothing is opened, pressed, typed, posted or stored, there is no tool for it, and `eligibleForPosting` is always 0: a structured row is not a target.
- **A no-send routing preview for Facebook comments.** The owner can ask `/api/facebook/routing`
  (`POST {"diagnose": "routing"}`, nothing else) how many of the structured rows on the front tab
  they have already marked handled, and how many they have not. A row counts as handled only when
  its comment's number is exactly one in the ledger. Only the two counts come back, never a
  comment's number from the page or the ledger. The ledger is read before the page, and a damaged
  ledger is an error with the browser never asked. Freshness, ownership and timestamps are always
  "unverified" and `eligibleForPosting` is always 0, so an unhandled row is still not a target.
  It is the owner's alone. There is no tool for it and no routine or job uses it. Nothing is
  opened, pressed, typed, posted or stored. `/api/facebook/targets` answers exactly as before.
- **A Facebook auto-reply coordinator.** `lib/facebook-autoreply.ts`
  decides whether one new comment may be replied to, claims it at most once (kept in the state
  object's SQLite; the only claim there is), and right before the one Send press checks again
  that replies are still on, under the same turning-on, the comment not marked handled and still
  freshly read. Its sender is the exact sender (`lib/facebook-exact-sender.ts`), which takes no
  claim of its own and calls a reply "verified" only when, after reloading the page, it shows one
  new reply by the page under that exact comment with the posted words (identical copies of one
  reply count once). That sender exists only once its page contracts are checked against the real
  page; they are not, so there is no sender in the app.
  It is off unless the owner turns it on for named posts of a named page. Turning it on never
  answers comments already there. A comment the owner marked handled is never claimed. A
  comment that changed before the send is abandoned unsent. Anything uncertain after a send is
  kept as "unresolved" and is never sent again, and it holds back every later reply until the
  owner settles it. Comment and draft words are passed along as data and never choose what is
  done. Only the scheduler below runs it, and so only through the owner's replies runtime and
  the state object's alarm above; there is no tool, routine or job for it. With the contracts
  null it never runs.
- **A scheduler for that coordinator, gated.** `lib/facebook-replies.ts`
  decides when the coordinator would run and whether it may: only for the owner, never while
  replies are off, the settings cannot be read, or there is no adapter, exact sender or drafter
  (with no exact sender it does not wake and touches nothing), and only once
  per period even with overlapping runs. The first run after replies are turned on only records
  the comments already there, from a listing that is complete and freshly read, and none of them
  is ever replied to. That record belongs to one turning-on: each time replies are turned on (even
  at the same cutoff, after the clock went back, or only to change the posts) it gets a new number
  that never goes back, and a record counts only for that number and the exact cutoff, page and
  posts it was taken for. If that number cannot be read or would overflow, replies stay off;
  settings saved before these numbers existed read as off until turned on again. A run that sees
  replies turned off and on, or changed, while it waits stops before claiming or before sending.
  Every run needs a fresh check that the adapter acts as the configured page.
  A draft is asked for with one fixed instruction and the comment's words as data, with no tools.
  What it keeps and reports is an outcome, a fixed reason, IDs and counts, never a comment's or a
  draft's words. It is wired to the state object's alarm and the owner's `/api/facebook/replies`
  through the replies runtime above, which gives it the read-only source as its adapter, the
  exact sender and the tool-less drafter. It wakes only when its own next wake is set, and that is
  never while the exact sender is missing, which it is: so in production it does not wake, read,
  draft, post or reply. Turn it off with `POST /api/facebook/replies {"action": "disable"}`.
- **A no-send proof that a followed Facebook notification landed on its own comment, not connected
  to anything.** `lib/facebook-notification-proof.ts` is given a notifications list as observed, the
  one the owner followed, and the routing diagnostic's reading of the page it landed on. It binds
  only when the followed notice names exactly one comment on `https://www.facebook.com`, and the
  landed page is the notice's own thread and shows that exact comment as a structured row. A
  thread is known only from `/<page>/posts/<post>` (no thread selector in the query) or from
  `/permalink.php` and `/story.php` with exactly one canonical `story_fbid` and one `id`; the
  landing must have the same exact thread. It refuses, in a fixed order, on a sign-in or
  checkpoint, an unsafe or off-origin link, a notice naming no comment or a reply, any other link
  shape or a missing, repeated or competing thread selector (on the notice or the landing), a
  comment named by two notices, a missing time or ownership, a
  stale time, an older related notice that is unread or not known to be read, a wrong thread on the
  same origin, and a landed reading it cannot use. Unread comes only from the caller and is
  "unknown" when not given. Time and ownership are reported as the caller's, apart from the
  evidence. Comment time stays "unverified", `eligibleForPosting` is always 0, and no comment
  number appears in what it returns. The proof itself is called by nothing: no route, tool,
  routine or job, and it never asks a browser anything; it is exercised only by synthetic tests.
  Its link helpers (`linkOf`, `postKeyOfThread`) are shared with the source, the exact sender and
  the hover proof. `AUTH_PATHS` in
  `lib/facebook-targets.ts` is now exported for it; the diagnostics' scripts are unchanged.

### Changed

- **Web icon matches Android.** The browser tab, installed web app and push notifications use the Android launcher's white and green dot meter.
- **Buttons that read alike are told apart in the browser.** When a page lists several links or
  buttons of one name (a "Reply" under each comment), each is listed with the first words of the
  article it sits in, when it is the only one of that name in that article. Where that is not so
  or cannot be counted (several of the name in one article, a form's own submit button among
  them, on this part of a long page or another; a page with too many things to count; an
  article that is a form or can be typed in), the button is listed as before, with nothing
  added. Only words are given, never a link's address.
  These words are a hint of what surrounds a button, not which comment it belongs to: on a page
  whose comments are not marked up as articles of their own, they are the opening words of the
  whole post. Jarvis is told this ahead of every such reading, where a long page cannot push it
  out of what a job keeps, and told not to press or submit when it is unclear which button is
  meant. A button with a made-up kind is listed as a button and counted as one. The hint does
  not check that the page is up to date, that every word given is in sight, or that anything
  was posted.
- **A page cannot dress up a line of its browser list.** Whatever a page calls a link, button
  or box, and whatever a box holds, is listed on one line between quote marks it cannot close,
  and a made-up kind of thing is listed as a button. A link's name can no longer pass itself
  off as the hint above, as a ticked box, or as another numbered line. Names, hints and what a
  box holds now show a quote mark or backslash of their own with a backslash before it, and a
  curly or other look-alike quote mark as a plain one. The page's own running words above the
  list are still the page's to lay out.
- **Signing in with a saved password no longer reads the page afterwards.** A site can show
  back what was typed, whole or in part, cut short or spelt another way, and taking a password
  out of a page's words cannot be made sure. So once a saved password may have been typed,
  Jarvis is given one fixed note and nothing from the page or the browser: not the page, its
  address, a message box, or an error, and the same note if typing or Enter failed. The note
  says sign-in was *tried*, not that it worked: Jarvis will ask you to look in the **Browser**
  panel and say whether you are signed in. Before typing, Jarvis now also checks again that
  the password box is still there, still on the site the sign-in was saved for, and is what
  the keyboard is in; otherwise no password is typed and it says so. The same holds for the
  rest of that answer: the browser's steps now go one at a time, and anything else Jarvis
  asked of the browser beside the sign-in or after it (a reading, a press, a closed tab) is
  not carried out and gets a fixed note too. It ends when that answer does: if the page is
  read later, because you ask or say you are signed in, that is an ordinary reading, and a
  site that still shows your password then would be read as it is.
  A routine has nobody to ask, so one that signs in by itself now stops there: it does nothing
  more in the browser on that run, and sends you one fixed message asking you to look in the
  **Browser** panel, in place of its usual answer. Its next run starts afresh.

### Added

- **Hand long questions to a job** (Settings → Advanced, off by default). When a question you
  ask yourself in the app, by live voice or typed with nothing attached, runs out of steps
  after only looking through your own things (your notes, say, but not mail or anything else
  someone else wrote), Jarvis says what it found and may start a background job to look
  further. It says so only once the job has started. That
  job only reads: it is offered no tool that acts or proposes, whatever you may reach.
- **Spreadsheet evidence in Jobs.** For a supported flat `.xlsx` or `.csv` table,
  Jarvis reads back the file to check its stated row count and sum of values.
  A mismatch is listed under **Not done**; a layout or value it cannot check is
  shown as **Not checked**, not called wrong. This compares the file with what
  the job said about it; it does not check against the original receipts or
  work out formulas.

## [2.14.0] - 2026-12-02

### Added

- **Say "pin that command for my routines"** and Jarvis puts the exact command to you as a
  card showing all of it. Only your tap on a signed-in screen keeps it, never a spoken yes or
  a device. A pin kept this way is never run by a routine until you mark it so by hand in
  Routines → Mac commands.
- **Pinned Mac commands.** Routines → Mac commands keeps an exact command for one of your
  Macs, shown whole, to run later at times you set. You mark it as only reading or as
  changing things, and choose whether routines may run it. Only you, signed in with the
  `computer` scope, can pin one; a device never can. A pinned command's text never changes
  once kept, and text with hidden or direction-changing characters is refused. A routine
  can now "Run a pinned Mac command". In Memory → Specialties, a skill you wrote or imported
  offers its command lines to pin, from its **Commands…** button.
- **Routines can run a pinned Mac command** once, daily or on a cron schedule, with no model
  involved. Jarvis sends exactly the pinned text to that Mac and tells you only when it
  fails, unless you ask to hear every time.
- **Long commands on your Mac run in the background.** Ask Jarvis to run something long on
  your Mac (an update, a backup, a big copy) and it starts it there and comes back at once;
  you are told when it ends, even with every screen closed. Ask to see how it is going, list
  what is running or stop one. It needs the Jarvis desktop app 0.4.0 or later on that Mac;
  older ones still run commands as before, for a few minutes at most.
- **A Build job can hand its coding to Claude Code on your Mac** when you say so: "build a
  small Android app for the bakery, use Claude Code". A site, an app or a tool, on a
  repository you name too. The job researches (or brings the repository) as before, then
  puts a card to you with what you asked and what it found; your tap starts Claude Code on
  your Mac, in a folder of its own that stays there. Claude Code works in rounds: each time
  it stops, the job answers it, asking you first what only you can decide, up to 50 rounds,
  with no time limit but your Claude plan's (it waits for the plan to reset by itself). Then
  what it made comes back to the job: a site to the usual Publish card, a change to a
  repository to a pull request card, anything else (an .apk, an app, the source) as files in
  Jobs. A later job in the same project goes on in the same folder. Without "Claude Code" in
  your words, a Build job writes it itself as before. It needs the `computer` scope, a linked
  Mac, and a Jarvis desktop app that knows how (the next release of jarvis-desktop).

- **Jarvis can use your Macs**, through the Jarvis desktop app, from the glasses, the phone
  or the web: "how much disk is free on my Mac?", "open Spotify on the office Mac", "what's
  on my Mac's screen?", then press and type there. Apps are used where they are, behind the
  one you are working in, so you go on working; one comes to the front only when you agree.
  Each Mac with the app and "Let Jarvis control this Mac" turned on is yours to name; several
  can be asked in one go. A command runs for up to five minutes. It needs
  the new `computer` scope, which only an admin has until they give it in Family, and a
  desktop app that knows how (the next release of jarvis-desktop).
- **What the panels do for jobs, you can now ask for**, typed or spoken, on the glasses too:
  - "What's waiting for me?" lists your jobs' questions, the cards waiting for your OK
    and whether each can be undone, what will be asked later, and what can still be put
    back. Jarvis reads a card whole, says Not now to one, or puts one back.
  - "Remove that job", and "try the dashcam one again, harder", which starts it at once
    with the stronger model.
  - Sites: "which sites are up?", "take the bake sale site down", "put it back".
  - Projects: make one, add or drop a rule, keep a file a job made in one, forget one. A
    name or a rule is kept only as you said it.
  - Which is true now?: Jarvis says the facts that may disagree, a few at a time, and
    keeps or forgets them as you say.
- **Jarvis finds what was said up to a year ago**, where it kept a month: "what did you
  say about the insurance in March?". Each person's chat is kept in Jarvis's own database
  with a word index, searched between days or around a message found before, and by
  Chat's Search too. Older than a year is deleted by itself, so it stays small (about
  64 MB for a busy family of five, however long it runs). Settings → Usage says how much
  is kept. What you had kept is moved over the first time it is used.
- **Jarvis learns by itself.** Now and then (after about ten of your messages, or ten
  rounds of tools, or a background job worth learning from) it looks back over what was
  said and done and keeps what will help next time: facts about you, and specialties, how
  to do a kind of task your way, new or made better. Say "learn this" and it looks back at
  once. Nothing waits for your OK: each shows in Chat as a quiet **Learned** row and in
  Memory as *learned by Jarvis*, and Recently forgotten (**Put back**) and a specialty's
  **Earlier** undo it. What it keeps is checked by code: never a number, an address, a link
  or an account you did not say yourself, nor a tool that reaches a shell, a Mac, the
  browser or the workshop. One look is one model call, at most twelve a day for each
  person, counted in Settings → Usage; on the ChatGPT plan it waits at the plan's limit
  and never spends the key. A guest is never looked back on.
- **Your specialties, by name, with every question.** Jarvis is given the names of your
  specialties and what each is for, and reads the one that fits whole before doing it, even
  when you ask in other words. Specialties Jarvis learned that nobody used for a month are
  put away, said so in Chat: **Memory → Specialties → Archived** puts one back.
- **"What do you know about me?"** Jarvis can reason over what it keeps of you and what you
  said before to answer a question about you that its notes do not settle ("would I rather
  drive or take the train?"): one model call each time, about you only.
- **Find a skill made for another agent, as Hermes does.** **Memory → Specialties → Find a
  skill…** (admins) looks among Hermes's makers' own, the repositories Hermes trusts
  (OpenAI, Anthropic, Hugging Face, NVIDIA), skills.sh and ClawHub, or opens one from a
  GitHub folder, a `SKILL.md`'s address or a site's `/.well-known/skills`. Each shows how
  far it is trusted and what to read closely; nothing is kept until you have read it and
  saved it, and **Check for update** shows a newer one whole first. A skill keeps the header
  it came with (version, licence, tags) and Export writes it back, and specialties now hold
  as much as a Hermes skill does (longer notes, up to 60 files). In chat, Jarvis reads a
  specialty's file when its notes send it there.
- **Share a specialty with the family.** **Share…** on one of yours offers it to others in
  the family; each reads it under **Shared with you** and keeps it or not.
- **Jarvis can suggest changes to your own and imported specialties**, and to ways that use
  your Mac (a lesson for a NAS skill, say). Each waits in Memory → Specialties under
  **Suggested by Jarvis**, showing exactly what it adds or changes, and is kept only by your
  tap.

### Changed

- **A job that cannot take what you attached is not started.** With a photo or file
  attached in Chat, research, an ordinary job, a job on the web and a build are no
  longer started without it: Jarvis says why and asks whether to answer in Chat, make
  a files job on your own things, or go ahead without it. Research asked for beside
  files or a build is refused the same way, by voice and in `POST /api/v1/jobs`, which
  also no longer takes `coder` (Claude Code is asked for in Chat). A refusal does not use a background job allowance.
- **What you attached is in a files job's folder before the job starts.** It is not
  saved, counted or scheduled until every file is there; one that fails leaves no job.
- **A files job whose answer describes a file it never gave** ends as not done.
- **Clear chat empties the screen; it no longer deletes what was said**, which Jarvis can
  still find for a year. To delete it all, use **Memory → Chat history → Forget chat
  history**.
- **Jarvis no longer offers to save an answer's steps, nor puts a card after a job to keep
  how it was done**: it learns those by itself. "Save this as my Monday report" now has it
  look back at once. A card of that kind already waiting says it can no longer be used;
  **Keep for next time** on a finished job still keeps one by hand.

### Fixed

- **On the ChatGPT plan, a page watch's look, a brief's opening and the other one-line asks
  now use the model chosen for the plan in Settings**, as answers and jobs do. They used the
  key's default model.
- **A Build job told not to publish without your OK now still files its Publish card.**
  It used to take that as a reason to file nothing, and gave you only the zip.
- **The browser now reads what a person can reach: the window open over a page, and the
  card in view of a reel.** Opening a post's comments on a social site puts them in a window
  over the feed; Jarvis used to number the feed's hundreds of buttons first, so the comments
  and their Reply buttons were parts away, with other posts' comment boxes among them. On a
  reel, reading further ran the reel viewer down to another reel ("Facebook took me to a
  different reel"), and the next reel's buttons were listed with this one's. A comment or
  message box now also shows what it holds.

### Security

- A routine that runs a pinned Mac command is made, switched on and run now only by its
  person, signed in with the `computer` scope, never by a device token or Home Assistant.
  It never runs on an event, a watch or a page, and at most once per the pin's minimum gap.
  What the command printed is shown as quoted data, never in Jarvis's own words.

- **A Claude Code build is started only by your tap, and is fenced on the Mac.** Its card
  shows all that goes to the Mac, and cannot be approved in words. On the Mac it runs in
  Claude Code's sandbox:
  - it can write only in its own folder, outside your home folder;
  - it can read nothing in your home folder but the Android SDK, read-only;
  - it reaches only the package registries (npm, GitHub, Maven, Gradle, crates.io, PyPI),
    with no web tools.

  The job's answers to its rounds go into that same session and nowhere else on the Mac.
  Its files come back to the job, never published until you tap that card too.
- **Your Mac is used only in your own words, and a command only in a clean turn.** Never by
  a routine, a job, an approval, a Home tile, Telegram, a bot or a device. A command is
  refused in a turn that read mail, a page or the Mac's own screen, or that was heard with
  the glasses' microphone open; the Mac itself never types into a terminal or a password
  field, and opens only an app or a web address, never a file.
- **A card that can be undone can be approved in words**, as well as by a tap: "publish
  the bake sale site", then Jarvis reads the card to you whole, then "yes". Only your own
  next words approve it, within ten minutes, with the same checks as a tap. A card that
  cannot be undone (sending a mail, opening a pull request, anything for the house) still
  needs the tap, and a device, Telegram, a routine or a bot cannot approve any.
- **A page watch reads at most 2 MB of a page.** A page that streams on for ever, or says
  it is bigger, is no longer read until Jarvis runs out of memory: the alert says "the
  page is too big to look at" instead.
- **Saving a specialty Jarvis learned by itself without changing anything no longer
  approves it.** Only a real change makes it yours.
- **A learned change that would use your Mac is never kept by itself.** It is shown with
  what code found in it: commands that delete or reboot, commands never seen run whole,
  addresses new to the way, and changes to when it is used. Keeping it needs the Mac
  permission and the exact suggestion you read.

## [2.13.0] - 2026-11-25

### Added

- **Specialties can be written, changed and put back**, in Memory → Specialties: when
  to use one, its steps, notes at length and, for an admin, small files, each in a form.
  Every change keeps what it was, the last five times, under **Earlier**.
- **A background job follows your specialties.** One on your own things reads those that
  fit; name one ("do it with my Weekly report", or the new box in **Jobs**) and it is given
  that one whole, its files too. One on the web is given only the one you name. Its card
  says which it uses. A routine that names one reads its notes as well as its steps.
- **Jarvis offers to keep how a job was done** when you put it right as it worked, when
  one like it had failed before, or when you say "learn this". A card shows what would be
  kept, which is what you told the job and how it was run, never what it read: **Save**,
  **Change it first**, or **Not now**. A finished job in **Jobs** also has **Keep for next
  time**. Nothing is kept without your tap.
- **Skills made for other agents** (a `SKILL.md`, or a zip with one) are imported in
  Memory → Specialties, by an admin, read whole before they are saved; any of yours can be
  exported the same way. Characters nobody can see are taken out, and an import gets no
  tools of its own.

- **Long background jobs go on.** One that outgrew a single conversation would have
  failed; it now carries on in a new one from what it did, with everything you told it
  word for word. Jobs says so ("went on from its notes").
- **Which is true now?**, in Memory: saved facts that may say the same thing twice, or
  disagree, and ones whose day has passed, with a choice for each. Nothing changes until
  you choose, and what you drop goes to Recently forgotten.
- **Projects**, in Jobs: a name, a few rules and files for jobs that belong together.
  Choose one for a new job, or name it ("for my Kitchen project"), and the job has its
  rules, its files and what its last jobs came back with. What a job makes is kept there
  with a tap.
- **Jarvis builds things itself, and publishes them with your tap.** "Build a page with our
  holiday plan", or **Build** in **Jobs**, starts a job that works in the workshop, on the
  web and with nothing of yours. What it made comes as a card: **Publish** puts a site in
  your sites folder (a new, optional Docker service), where the version before can be put
  back; a change to a repository you listed (**Settings → GitHub**), and named or chose as
  you started it, opens as a pull request, and that job searches nothing. Nothing is live
  until you tap, and what is published is exactly what the card listed. Jobs → **Sites**
  lists them. Needs the workshop; how to set up the rest is in the README.
- **A routine can start a background job.** "Every Friday at six, go through the week's mail
  and plan the next", or **Start a background job** in **Routines**: on your own things or
  the web. In **Routines** it may also be thorough, or stop at about what you set on the API
  key. Any daily or cron routine may have a last day, after which it is off. **Run now**
  starts one at once.
- "What did the solar job find about the rebate?" also looks in what finished jobs came
  back with, not only their titles and briefs.

### Changed

- **A watched page that has not changed is not read again**, so a look at it costs nothing.
- **Hermes is asked only when you name it.** Jarvis used to send it code, and anything on
  its computer, by itself. Say "ask Hermes to…" for that; your next words after it answers
  still reach it. Sites and code can be a background job's instead. A tile that asks it is
  made only when you name it too; those you have go on working.

### Fixed

- **A job moved from the ChatGPT plan to the API key costs only what it runs
  there.** All it had used on the plan was priced as the key's too: a long one was
  told at once that its two dollars were gone, and Jobs, Settings → Usage and the
  month's budget counted dollars nobody had paid. From the key to the plan, the
  key's dollars counted as nothing. What is already in Usage stays as it was. For
  devices: a job's `usage` has a new field, `key` (`docs/api.md`).
- **A routine removed or switched off just as it was due stays so.** If Jarvis was
  checking a watch, reading a page or running another routine at that moment, it came
  back, and ran.
- **Files is offered in Jobs only where the workshop is set up.** The box showed
  everywhere, and starting a job with it was refused.

## [2.12.0] - 2026-11-25

### Added

- **A background job can have helpers, when you ask for them.** "Compare these
  three, with helpers", or the new box in **Jobs**: the job splits its work into
  two or three parts, its helpers do them at the same time, sharing what bears on
  each other's, and the job checks what they bring and writes the answer. Jobs
  shows a row for each (what it is on, its list, and **Stop** for that one alone),
  and Chat shows them under the job's pill. A helper reads what the job may read
  and nothing more: it cannot ask you anything, propose, look into your memory and
  past jobs, or have helpers of its own. In the workshop each has a folder of its
  own, and what you get is only what the job gives you. What you tell the job while
  they work reaches them too. All of it comes out of the job's one hour, searches
  and limit on the key; it uses several times an ordinary job's share of them.
- **Try again harder**, on a finished ordinary job in **Jobs**: its brief, with what
  you told it while it worked, ready in the form for the stronger model. Nothing
  starts until you press Start.

### Fixed

- **A job started while the ChatGPT plan is at its limit waits for it.** With no
  OpenAI key set it failed at once, saying there was no plan.
- **A job cut short by an update just as it ran out keeps what it had.** Its next
  answer was taken for one that had been told to stop, and what it wrote then was
  thrown away. A research team's finding shared just before the plan's limit, or an
  update, now reaches the others.
- **An address a job only named itself is marked "(not checked)"**, as one it never
  saw is. One put in its checklist, or given to a tool that repeats what it is asked,
  counted as seen.
- **What a job may hold in the workshop holds for a command too quick to be
  looked at.** A job's folder was looked at every four seconds, so a short
  command, or one that took the room at once, could go past its 500 MB without
  being stopped, and so could the next. Its folder is looked at every second and
  measured when each command ends: past 500 MB the next may only remove, and one
  that went past 2 GB, or filled the disk, has its folder emptied. What it gave
  you is kept.

## [2.11.0] - 2026-11-24

### Added

- **A background job can ask you, and you can tell it things.** When something
  only you can settle would change the result ("front only, or front and
  rear?"), a job asks, up to three times, and goes on with the rest meanwhile.
  It never asks for a password, a code or a card. With nothing else to do it
  waits a day for you, and no answer is ever assumed: **Go on without me** is
  yours to press. The question comes as an alert, and stays in Chat, in **Jobs**
  and on Home under Now, with its choices as buttons. You may also tell a
  working job anything ("only ones without a contract", **Tell it** in Jobs),
  answer it or stop it, by voice, in Chat, on a device or by Telegram: it is
  told your words as you said them, and Jobs shows whether it has taken them in.
  For devices: `POST /api/v1/jobs/tell`, and alerts with a new field, `ask`
  (`docs/api.md`).
- **A background job can make files for you**, in the **workshop**: a
  spreadsheet, a Word document, a PDF, a chart, a small site. It writes and runs
  programs in a container of its own with no network at all, checks what it
  made, and gives it to you to save, in Chat under its answer and in **Jobs**,
  which also shows what it ran. Ask for one in Chat ("make a spreadsheet of…",
  with a file attached: any kind now, up to 10 MB), or tick **Files**
  in Jobs → New job. A job on your own things can also take attachments from
  your mail; one on the web has nothing of yours. Optional, and off until you
  set it up with Docker (`WORKSHOP_TOKEN` and `--profile workshop`, in the
  README) and, for anyone but an admin, give them the new **workshop** reach: no
  role, routine or Telegram chat has it. For devices: `mode: "files"`,
  `GET /api/v1/jobs/file`, and alerts with a new field, `made`
  (`docs/api.md`).

### Fixed

- **On a shared screen, an alert still up goes when the person in use steps
  aside**, rather than staying for up to five minutes.
- **By live voice, what you said counts as yours when Jarvis says "One moment"
  first.** "Save this as…" was refused then, as not your own words.

### Removed

- **Changing the house through Hermes** (`control_home`). Home Assistant does it
  in seconds; asking Hermes took one to four minutes and was a last resort.
  Hermes is still asked as before (`ask_hermes`). A Home tile made with it no
  longer works: ask Jarvis to make it again.

## [2.10.0] - 2026-11-24

### Added

- **Routines can work in the browser on sites you choose.** In the Browser
  panel, under **Sites your routines may use on their own**, list the sites
  (Facebook, Shopee…) where a routine of yours may open, press, type and
  sign in with nobody there: "every morning, reply to new comments on my
  page", "check my order and tell me when it ships". Only there, checked on
  every step; with none listed a routine has no browser, as before.

- **Drop files on Jarvis to attach them.** Photos, PDFs and text files
  dropped anywhere on the page go with your next typed question, as the
  "+" in the message box does.
- **Ready for the desktop app.** In the Jarvis desktop app for Mac and
  Windows, alerts show as the computer's own notifications, and its talk
  shortcut brings Chat forward and asks aloud, as tapping the orb does. An
  idle or locked computer does not count as seen, so alerts still go on to
  your phone. In a browser nothing changes.
- **A bot's message is read, not just shown.** When a bot you gave its own
  address messages you ("Dana's leave is waiting for your approval"),
  Jarvis reads it against your Chat of the past three hours. If something
  there bears on it, it adds a note under it ("already approved at 3:05")
  and, if you may send to skills, tells the bot too, saying what it sent.
  It only writes: it never acts on what a bot says. At most 3 such replies
  to one bot an hour, and what the bot answers to one is shown, not read
  again. One small model call per message, none when Chat is empty.

- **More than one Google account each.** A work account beside your own: in
  Family → Accounts, under **Add an account**, press **Connect** beside
  Google and choose it there: it is listed with the first, each a card with
  its address and Unlink. "Any new mail" and "what's on
  today" then cover every account and say which each item is in; a reply goes
  from the account the mail came to, and "from my work email" picks one. The
  account already linked stays as it is. The morning brief, invitations found
  in mail and Chat's search still read the first account only. A work or
  school account links only if its administrator allows apps it has not
  approved.
- **Components: other systems plugged into Jarvis.** A school's timetable, a
  shop's till, anything with a world of its own can be a component: an MCP
  server whose tools Jarvis may use. In the new **Settings → Components**, an
  admin adds one by its public https address, has Jarvis list what it offers,
  and approves it; that approved list is what Jarvis is shown from then on,
  and anything the component changes later waits to be approved again. It is
  shared person by person, to look only or to use, as a car is, under a new
  permission, `components`, which adults and children hold and a guest does
  not (an admin needs a share too; a device made with named permissions
  needs it ticked). With nobody there (a routine, a background job), a
  component's tool that acts asks first, unless the owner set that one tool
  to run by itself: Jarvis then says what it did, each time, and stops at 20
  a day. A tool that only reads is used there without asking, so any admin
  may class a tool as acting or switch it off, and only the owner may class
  as reading one that Jarvis took to act. A component can also be given an
  address of its own to report what happened
  (`POST /api/v1/component/events`): a report starts the routines
  people made for it ("when the school says a teacher is on leave, tell me
  who covers"), is told to those who chose to be told, under the component's
  name, and may suggest something to do, which arrives as a card to approve.
  No model reads a report as it arrives, and a routine a report starts runs
  with that component's tools and nothing else. For whoever builds one:
  `docs/components.md`, and a made-up school to copy from in
  `docs/components/school/`.

- **A component can show a video.** A tool's result may carry video links
  (MCP `resource_link`, `video/mp4`, with a poster), and Jarvis plays one on
  the screen of whoever asked: the smaller on a narrow screen, the larger
  otherwise, captioned with the component's name. Only links at the
  component's own https address are taken; the model is told only that the
  video is showing, never its address, and nothing is shown for a routine, a
  job, a Home tile's reading or a device without a screen. A device on `/api/v1/stream` with the
  `screen` permission receives it as a new `display` kind, `video`
  (`docs/api.md`), and one that does not know it skips it.
  `docs/components.md`, "Showing a video".

- **Routines where you are.** "When I get to the grocer, tell me my shopping
  list"; "when I leave the office, tell me the best way home". A person saves
  a place in the Jarvis app on their phone, and the phone tells Jarvis when
  they arrive there or leave: only that, never where they are in between, and
  nothing is kept of it. Off until they turn it on, on their own phone. Needs
  a phone app that does it; for one, three new calls under `/api/v1/places`
  and two event names for `/api/v1/trigger` (`docs/api.md`, "Places").

- **A browser Jarvis can drive.** With a full Chrome running beside it
  (`docker compose --profile browser up -d`, and `BROWSER_URL` in Settings →
  Browser), Jarvis opens a website, reads it, and presses and fills what is on
  it: "open the school portal and tell me what homework is due". It reads
  pages as text, so it costs what any other answer does and needs no extra
  model. It reads inside a page's frames, follows a window the page opens,
  reads a long page part by part, and can point at a menu to open it. You
  sign in yourself in the new **Browser** panel in the menu, which shows the
  browser's screen and takes your taps, drags and typing; the browser stays
  signed in. For a site that signs you out after a while, save its sign-in
  in that panel: Jarvis then signs back in when asked to work there. A saved
  sign-in is sealed, used only on the site it was saved for and only for the
  person who saved it, and never shown to the model. An "are you human"
  check is always yours to do: when a page needs you, or Jarvis is stuck on
  it, the browser's live screen is put in the conversation to press and type
  on, with Enlarge for the whole panel, and Full screen there, which turns a
  phone on its side where the phone allows it. A new scope, `browser`, decides who may use
  it: no role has it but an admin's, and no device unless ticked; routines,
  jobs and Telegram never do. See the README, "Run with Docker".
- **Moving a whole Jarvis to another place**, from Cloudflare to Docker or one
  server to the next: **Settings → Move another Jarvis here** on the new one
  brings over everything the old one keeps: the family and how they sign in,
  devices, memory, routines, panels, conversations, settings with their keys
  (those given at deploy time too), and linked accounts. The old one gives it
  out only while a `MOVE_KEY`
  secret is set on it (24 characters or more, deploy-time only), never to the
  owner key, and server to server: no secret passes through a browser. See
  the README, "Moving Jarvis". **Check against it** then compares the two
  and names anything that did not arrive, writing nothing. `JARVIS_STANDBY=1`
  (deploy-time) puts the old one aside afterwards: everything kept, nothing
  run on its own clock, so the two never both act for one family.

- **Watch a background job work, and change it as it goes.** A job of any size
  now says first what you will have, what it keeps to and what it assumes, and
  makes itself a short checklist. You see it ticked off in **Jobs** and under
  the job's pill in Chat, with what it is doing that moment and **Stop**.
  Press **Change** in Jobs to correct any of it ("front and rear cameras", "not
  for a sedan"): the job takes it in at its next step and keeps what still
  holds. While its checklist moves it may go on to 60 steps, from 25. The
  checklist is the job's own, so a small job has none. For devices:
  `POST /api/v1/jobs/card`, and new fields in `/api/v1/jobs` (`docs/api.md`).

- **A job's result says first what it could not do**, and what it took for
  granted: in the alert, in **Jobs** and when you ask about it. A link in it
  that the job never opened or was shown is marked "(not checked)", and Jobs
  shows where each link really goes.

- **The calendar, any dates ahead.** "When am I free next month?" used to see
  a fortnight and fifteen events; Jarvis now reads up to two months at a time,
  with when each event ends, and says so when there is more than it could read.

- **Thorough background jobs.** For work with many things to weigh together, a
  job may use the stronger model research uses, when you ask for it ("look into
  this thoroughly") or tick it in **New job**. Costs several times an ordinary
  job; at most five a day each.

### Changed

- **"Save this as" is said far less often.** Jarvis ended every answer that
  used two tools with how to save its steps as a specialty. Now it says so
  only after an answer that used three or more, and once a day for each
  person. Saying "save this as" and a name after any multi-step answer still
  works as before.
- **An MCP server added in chat now waits for your approval.** "Add a skill:
  Weather Tools, an MCP server, at https://…" used to connect it at once and
  offer its tools to everyone who may reach the house. It is now added as a
  component: nothing of it is used until an admin opens **Settings →
  Components**, reads what it offers, approves it and shares it. Its key, if
  it needs one, goes there too. Servers added in chat before this are still
  under **Settings → MCP servers** and work as they did.

- **No more "I got stuck working that one out".** A question that runs out of
  steps is answered from what was found, saying what was not, and may offer to
  carry on as a background job. A routine's question gets fifteen steps, from
  six.
- **A background job that runs out no longer loses what it found.** Out of
  steps, time (now an hour, was 20 minutes), searches or two dollars of your
  API key, it writes what it has and what is missing, and comes back as **Part
  done**. It used to be stopped with nothing. Devices that read
  `/api/v1/jobs`: such a job has the status `failed`, and a `result`. One that
  keeps asking the same thing ends the same way, rather than spending the rest
  of its steps on it; and a very long answer from a tool (a house's every
  state, a long thread) is read a part at a time, so it is not paid for again
  at every step.
- **A background job now looks at your own things, or at the web, not both.**
  Jarvis says which when it starts one, the Jobs panel shows it, and **New job**
  there asks. A job on the web has nothing of yours but what its brief says
  (open **What was asked** to read it); one on your own things cannot search the
  web. For something like a trip around your diary, Jarvis reads your calendar
  first and puts the dates in the brief. Research is always the web's.
- **At your ChatGPT plan's limit, a background job now waits.** It used to go
  on with the API key by itself. It now says in Jobs until when it waits and
  goes on when the plan is back, losing nothing; **Use the API key now** there
  moves it, showing what it has used so far would have cost. Questions you ask
  still carry on with the key, if you allow that. So that jobs do not use up
  what the family shares, one person's may use five million tokens of the plan
  a day, and six run in the house at once.
- **Background jobs on an API key cost less.** Each step sends everything
  so far again, and all of it past the fixed instructions was charged in full
  every time. A job's steps now reuse what OpenAI has cached of the steps
  before them. On the ChatGPT plan nothing changes.

### Fixed

- **On Docker, Jarvis no longer waits for the disk at every call.** The runtime
  kept a trace of each one in a database that only grew: on a NAS a question took
  seconds to begin, and the house's fast answers timed out while a background job
  worked. It is off, and the traces kept so far are removed when the container
  starts.
- **A routine that speaks only when something matters no longer repeats
  itself.** An hourly "anything important in my email?" told the same
  message every hour it stayed in the inbox, since each run started afresh.
  It is now shown what it told in the past day and a half and says only
  what is new or has changed. Past runs keep a whole message, not its first
  300 characters.
- **With Docker, a question or a tap now and then failed with "server said
  500".** The runtime's own proxy lost a request sent just as it closed a
  connection that had been quiet for five seconds, and tried again only for
  what reads. It now tries once more for everything, when the request was
  lost before Jarvis saw it. Rebuild the image to have it.
- **A page that froze took the whole browser with it.** When the tab in front
  hung, every later request failed after twenty seconds ("the page did not
  answer in time") whatever address was asked for, and the browser's screen in
  the app stayed empty, until the browser was restarted by hand. Jarvis now
  gives that tab a few seconds, closes it, carries on in a new one and says
  that it did.
- **Jarvis gave up half way through a form in the browser** ("I got stuck
  working that one out"): it stopped after six steps whatever it was doing.
  Work in the browser now has twenty.
- **Three things a portal's leave form did to Jarvis in the browser.** A row
  pressed through a link with no words was listed as a bare "link", forty
  alike: it now takes the words of its row. A calendar left open by a date
  box took the next press, and what was typed after went into the date box:
  the calendar is now closed first, and what is typed for a box goes into
  that box whatever has the keyboard. And an entry of a
  menu that had closed again was pressed where it no longer was: it now says
  so.
- **Asked to approve something on a website, Jarvis handed it to Hermes**
  instead of using the browser, where the sign-in is saved. Work on a
  website, like signing in to a portal and filling in or approving something
  there, is now the browser's whenever a browser is set up.
- **A reminder could be minutes late while a background job worked.** On the
  ChatGPT plan a job's step, research, and a question for Hermes ran inside the
  one alarm that also rings reminders, watches the house and passes messages
  on, and all of those waited for it (up to ten minutes, or half an hour for a
  research team). They now run beside it. Stopping a job also stops its
  request at once instead of paying for it to the end.
- **A background job interrupted by an update could repeat itself.** On the
  ChatGPT plan its tools ran again and the step was asked again, from the
  start of the step, and a component's tool you let run by itself could have
  run twice. A job now carries on from exactly where it was cut short, and
  what acts by itself is never repeated without the model being told it may
  already have happened. Long jobs also keep far less.
- **A job removed while its result was being sent came back** in the Jobs
  panel. Removed now stays removed.
- **A device with no screen was told the browser was in front of you.**
  Handing the browser's screen over is now offered only where there is a
  screen to put it on; the rest of the browser works from anywhere, as before.

### Security

- **On Docker, everything stored could be read without a key from the same
  network.** The runtime Jarvis runs on has a developer's page of all that is
  stored, linked accounts' tokens among it, and it answered whoever reached
  Jarvis's port directly and called themselves `localhost`. It is off. A tunnel
  or proxy that passes on your own address never let it through. Every Docker
  version so far has it: update, and if people you do not trust could reach that
  port, link your accounts and make your devices' tokens again.
- **A job on the web is not told who you are.** Jarvis writes such a job's
  brief, and could put your name or street in it though the work did not need
  them. A brief with your name or your family's, the house or street of an
  address saved in memory, an email address or a phone number is now refused
  and written again without, unless your own message says it.

- **A background job can no longer carry what it reads of yours out through a
  web search.** It had your mail, calendar and memory beside live web search, so
  a mail or a page could have asked it to look something up that gave them away.
  It now has one or the other (see Changed), decided by which tools it is handed.
- **What a mail or a page asks Jarvis to remember is no longer kept unasked.**
  In a turn that read something someone else wrote (mail, a web page, a
  search, an invitation), Jarvis now keeps a fact only if you said it or
  asked for it to be kept; otherwise it tells you and asks. Saving a list you
  asked for works as before. Card numbers, API keys and one-time codes are
  never saved by voice or chat (the Memory panel is your own hand, and takes
  what you type).
- **A page in Jarvis's browser could take over that browser.** The browser
  image (Docker, `--profile browser`) also runs a web desktop. Jarvis never
  uses it: its Browser panel works through the debugging port. But the
  desktop listens without a login, and the image let a page of any site open
  its control socket. A page the browser opened could have pressed and typed
  in it, signed in as the family. Now only the desktop's own address may
  open it, and its file transfers and sharing links are off. Updating as
  usual recreates the browser container with this.
- **A tile on Home could act just by being shown.** What a tile shows (its
  reading) is fetched by itself whenever Home is open, about once a minute,
  and it could be any tool its person was offered. A tile made with a tool
  that does something as its reading (a service call in the house, a note, a
  component's acting tool) ran it each time, with nobody pressing anything.
  A reading may now only be a tool that only looks something up: Jarvis's
  own reading tools (the music, the calendar, mail, the car's state, a
  camera, the family's messages and the like), an MCP server's tool whose
  name says it reads, by the rule background jobs already go by, and a
  component's tool classed as reading. Jarvis no longer makes a tile whose
  reading would act: what acts goes on a button. A tile already made that
  way no longer runs its reading and says so on the tile ("Not shown: … Ask
  Jarvis to make this tile again, with that on a button"). Buttons are as
  before: a press is you asking. A tile whose reading is an MCP tool that
  Jarvis cannot tell reads from its name stops showing it too: put it on a
  button, or plug that server in as a component, where the owner can class
  such a tool as reading.
- **A reading Jarvis looks up is no longer put to Home Assistant's Assist
  first.** A tile's looked-up reading ("the air quality in Springfield")
  went the way a typed question does while Home was open: to Assist, then to
  the model. Assist does what it understands, and nobody had pressed
  anything, so a reading that Assist took for a command would have been
  carried out each time it was looked up. No case of it is known, and with
  the words Jarvis adds to such a question Assist is unlikely to have
  understood one. It now goes to the model alone, with reading tools only,
  as it already did with Home closed.

## [2.9.0] - 2026-11-06

### Added

- **A light's colour on Home panels.** A colour light opens to colour
  swatches and a warm-to-cool white slider beside its brightness, on its own
  tile and as one of a room's lights; a light that only dims keeps its
  slider alone, and switches and plain lights keep On and Off. For other
  screens, `GET /api/hub/panels` gives such a light `more.color`, and
  `POST /api/hub/panels/act` takes `color:<hue>,<sat>` and `kelvin:<k>`
  (`docs/api.md`).
- **Pages for screens without a browser.** `GET /api/page?id=&full=1` also
  returns the page's words as stored (`title`, `subtitle`, `sections` with
  heading, body and table), so a wall panel can draw a page Jarvis made itself
  instead of opening its HTML.
- **"When this happens, do that."** A watch routine can now do anything
  Jarvis can when its condition comes true, not only say a message: "when
  someone is seen outside at night, look at that camera and, only if there
  really is a person, announce it on the kitchen and bedroom speakers";
  "when everyone has left, turn off the lights still on and tell me which".
  Jarvis checks first and says nothing when its checks find nothing. A
  condition can join several sensors and a time of day. Before, Jarvis told
  you it couldn't.
- **A look around.** "Check on me during the day" sets up a routine that reads
  what a brief reads (calendar, mail, car, weather, what waits for your OK) a
  few times a day and tells you only what is worth an interruption, leaving
  out what you were already told today. A look with nothing worth saying sends
  nothing; at most four things a day. Also in **Routines** as "Look around,
  and tell me only what is worth it". Each look is one small model answer.
  It also follows up on what was left open: a message to family that went
  unanswered, a card that lapsed without your OK, a call you approved that
  failed. Under what it says are **Not now** (no look for three hours) and
  **Less of this** (it leaves things like that out for a month).
- **Jarvis sees the house.** A look around now glances at the house too:
  who is home, what is open, unlocked or on and since when, room by room,
  and batteries running low. Jarvis picks what matters by itself (doors,
  locks, lights, presence, leaks, the alarm…), most important first; say
  "don't watch the garden lights" or "also watch the freezer temperature"
  (temperatures only when you ask) to change it. Needs Home
  Assistant.
- **Jarvis watches the house.** Settings → Home Assistant → **Watch the
  house**: off (the default), unusual, or every. Jarvis notices what an
  attentive person would (a door opening at night or while nobody is home,
  a door left open, a light on in an empty room, a leak, the alarm, a low
  battery), then tells the admins, asks before doing anything, or suggests
  an automation. It never changes the house on its own unless you allow
  it for that one thing ("Let Jarvis do this without asking" on a card),
  and even then only with evidence read from Home Assistant at that
  moment, and checked again as it does it: a light, fan or media player is
  switched off only if nobody is home, or its room's presence sensors have
  seen nobody for 20 minutes, and never within 10 minutes of being switched
  on. A gate, garage door, door, lock, cover or switch is only ever a
  question. What it tells you is the sensors' facts, then what it did,
  asked or did not do, and why. "Every" also judges each change. Each
  judgment is a paid answer: at most 40 a day for unusual, 200 for every.
  For changes within seconds rather than every 15 minutes, install Jarvis's
  Home Assistant component (the `jarvis-home-assistant` repository, through
  HACS) with a device token of the first person's that has "the house and
  cameras".
- **Home Assistant automations, by asking.** "Turn the study lights off when
  it's been empty ten minutes and it's dim" has Jarvis write the automation
  in Home Assistant, through ha-mcp. When Jarvis notices the same thing
  keeps happening, or you keep asking for the same house action, it suggests
  one, and a "yes" sets it up. Routines and watching the house never write
  automations themselves. If you saved your own MCP list in Settings, add
  `ha_config_get_automation`, `ha_config_set_automation`,
  `ha_config_remove_automation` and `ha_get_automation_traces` to it.
- **Routines from habits.** Ask the same thing at about the same time on three
  days ("what's the traffic to work like?" most mornings) and Jarvis offers,
  once and quietly, to make it a routine that asks for you. One tap makes it.
  Anything a routine can do is offered: questions, the car, mail. A house
  request ("turn on the porch light" every evening) is offered as a Home
  Assistant automation instead, which costs nothing each day. Not what needs
  a screen or Hermes, which routines run without.
- **Glasses know what is around you.** When Jarvis answers glasses turn by
  turn (the G2, or the Android glasses app; not live voice), it now also
  looks at whether your calendar has you with other people right now, and at
  what is playing near you: the house's speakers and TVs that are in a room
  (while your Home Assistant person in Family is home) and your own car
  (through Tessie, while someone is in it). So a colleague's "yeah, the
  numbers look fine", or a song's lines, are less often taken as said to
  Jarvis, while any question or request, "pause it" included, is still
  answered. Nothing of an event is passed on (not its title, guests, place
  or time), nothing is kept, and no extra AI call is made. Each part needs
  its service and the device's permission (calendar, home, car); without
  them nothing changes.
- **"When I get home" routines just work.** Say "when I get home, remind me
  to take the bins out" (or "when I leave home…") and Jarvis watches your
  Home Assistant person, set in Family → Home → Getting home, and says it
  each time you arrive or leave: not straight away because you are home
  already, not when your phone's position wavers for a minute, and not when
  Home Assistant restarts. Before, it needed an automation of your own
  sending Jarvis an event, which is still how it works without Home
  Assistant or for a child. A watch made through the API can do the same
  with `onChange`.

### Fixed

- **Music, mail and calendar no longer hang when Spotify or Google does.** If
  Spotify or Google stopped answering while Jarvis signed in to it, the
  request waited with it, for as long as the question lasted. Signing in now
  gives up after ten seconds, or when the question ends.

## [2.8.0] - 2026-11-02

### Added

- **Glasses that hear everyone: an open microphone.** `/api/v1/voice` and
  `/api/v1/stream` take `openMic`, for a microphone that hears whoever is
  near (Ray-Ban Meta glasses, listening hands-free): what was not said to
  Jarvis is neither answered nor kept, and the reply says `notForMe` so the
  app keeps nothing either. Live voice takes `client: "glasses"`: worn, no
  screen, and silent unless spoken to. The Jarvis glasses app for Android
  uses both once it is updated.
- **Glasses follow-ups after a pause.** The glasses forget at every pause,
  so "and tomorrow?" after lunch used to start from nothing. Now the first
  question after a pause also sees what you asked on the glasses earlier
  today (from 4am), dated and marked as earlier, and an answer that follows
  on starts with what Jarvis took you to mean ("Tomorrow's calendar: …").
  Nothing more is stored: it reads your own Chat, and Clear chat makes it
  forget. It needs Memory (`memory.read`) on the glasses' token. **Settings →
  Devices → Glasses: earlier talk after a pause** makes it the last hour or
  the last day, or turns it off.

### Changed

- **Questions from glasses are not stored at OpenAI.** Answered with the
  OpenAI key, a glasses question, or one from an open microphone, is no
  longer kept at OpenAI: each step carries the exchange, as on the ChatGPT
  plan.

### Fixed

- **Glasses no longer answer music or other people.** The glasses hear
  whatever is said nearby, so song lyrics, the TV and people talking were
  answered, and sometimes looked up. Now, when nothing it heard was said to
  it, Jarvis does nothing, the glasses show "That didn't sound like it was
  for me. Ask again if it was.", and none of it is kept in Chat or the
  conversation. A real request, however short, is still answered. On the
  Jarvis glasses app for Android too.
- **A ChatGPT plan alone answers again.** With the plan connected and no
  OpenAI key, every question failed ("That request was cut off", or
  `aborted` from `/api/v1/ask`), and no background job could start: Jarvis
  made the key's OpenAI client before trying the plan, and the OpenAI
  library refuses to make one without a key. It is now made only when the
  key answers.

## [2.7.0] - 2026-11-01

### Added

- **Skills, added in chat.** "Add a skill: Zephyr, my Grok bot, for the house
  and the car, at https://…" lets Jarvis send requests to an outside service
  (a bot, an automation, your own code), or, said as an MCP server, use its
  tools. Each service's key goes in **Settings → Skills**, never in chat; a
  service that answers later posts its answer to the reply address that comes
  with each request, so it needs no token; the answer shows in Chat under its
  name, after Jarvis's own reply, and every screen, phone and pair of glasses
  shows it as that service's. An address of its own lets a bot ask Jarvis too
  (plain JSON, MCP or the OpenAI chat API) and message you on its own, under
  its name: ask for one in Chat, by its name ("give Zephyr its own address"),
  and a card comes up on that screen only, or press **Make its address** in
  Settings → Skills. You tick what it may reach and make it; it is then shown
  once, as the kind of app the bot is in asks for it (base URL and API key,
  MCP server, or just a URL), each line with its own Copy. It reaches only
  what you tick, never other skills, your alerts or the family's chat; each
  exchange shows in Chat as "Zephyr asked". Only the owner key and admins can
  add or use skills (the new `skills` scope), and the house and the car still
  go to Jarvis's own tools first. Asked for a tool, a bot or a webhook
  without its address, Jarvis asks for it, rather than having Hermes build
  one on your computer.
- **Jarvis says what is at a pair of coordinates.** Given a position with no
  address (a phone's, from Home Assistant), it names the places nearest it, a
  clinic or a shop, or the street address where nothing named is near, with
  the Maps key it already has. It said it could not. A lookup is Google's
  Nearby Search, a few cents each.
- **Answers for glasses with a display, from any device.** `/api/v1/voice`
  takes `chars`, the most a small display shows: the answer is written for
  it, as it is for G2 glasses through Even AI, plain text and cut to fit. The
  glasses app uses it to show Jarvis on Even Realities G2.
- **What is asked through Even AI is in Chat.** A question to Jarvis on G2
  glasses ("Hey Even, …") and its answer are kept in the person's
  conversation, so Chat shows them, on the phone and the web, and a question
  there afterwards follows on.
- **"Open Jarvis" on display glasses.** Asked to (say "Hi Even, open
  Jarvis" on G2 glasses), Jarvis tells the person's phone app, on the alert
  socket (`{"type":"glasses.open"}`), to show its own screen on the glasses.
  The glasses app for Android does, with G2 glasses.

### Changed

- **Successful multi-step answers are now listed under Memory → Past
  attempts.** A question asked from a screen or device and answered with two
  tools or more is noted with the person's own words and the tools in order,
  so the next question like it starts from what worked. Nothing of the
  answer is kept, so a code or reading a tool found is not held for months.
  Each can be forgotten there. A question that only chatted or used
  one tool, one that started a job (noted when the job finishes), and
  routines, Home tiles and bots asking are not noted.
- **Jarvis offers to keep a multi-step answer as a specialty.** An answer
  that took two tools or more, to a question asked from a screen or device,
  ends by saying how: "save this as" and a name, in your next message, keeps
  it, and Memory → Specialties lists it to check or forget. Jarvis keeps the
  steps itself, your question and the tools in order with only the values you
  said, never what a tool found or the answer said, so a code read from mail
  is not kept. A specialty can no longer be saved at any other time. Not
  offered for routines, Home tiles, bots, glasses, an answer that started a
  background job, or one a specialty already does.

### Fixed

- **A past attempt that failed is named by what the person asked.** Asked in
  a reply in Chat, it was named by the answer replied to; asked in the family
  room, by Jarvis's own note about the room, so every such failure looked the
  same. Memory → Past attempts now keeps only their own words.
- **"What time is it in London?" says London's time.** Home Assistant's
  Assist, asked first, read it as the time at home: an answer from Assist
  about nothing in the house now goes to the router. The router then worked
  London's time out itself and got it wrong, so another place's time now
  comes from a tool, `time_in`, daylight saving included.
- **A document opened from Chat is readable on a wide screen.** Wider than
  about 760 pixels, its title, buttons and words stood one word to a line.
- **An event earlier today can be moved or removed.** Jarvis looked at today
  only from the time you asked, so one already over (a 10 am meeting, asked
  about at 2 pm) was not found, and could not be removed. Today is now the
  whole day.
- **A long question read whole in Chat no longer covers its answer.** Tapped
  open while pinned at the top, it took the whole screen; it now scrolls
  within 40% of it.
- **Jarvis knows what an alert said hours after its last answer.** The
  alert was added to that answer and dated with it, so once the answer was
  three hours old, both were left out of what Jarvis is told with your next
  question.

### Security

- **A reply to an answer is read with only your own words as yours.** The
  answer is quoted with the reply, and a quote mark and a bracket in it (an
  answer repeating what a website or another bot said) could end the quote
  early, so what followed counted as your own words, which is what adding a
  skill or saving a specialty requires. Its quote marks are now curled.

## [2.6.0] - 2026-10-28

### Added

- **Jarvis talks to you about your alerts.** Every alert (a reminder, a
  routine, a finished job, a message from the family, the house) is now in
  your Chat, so you can answer it there, aloud too ("tell her yes"); each
  person's in their own only, and the same words twice in a few minutes only
  once. With **Talk to me about alerts** on (Family → You → Alerts, on unless
  you turn it off, or ask Jarvis to change it), a screen that can speak says
  it and listens for your reply; off, it is in Chat and a notification, not
  said. Two more choices there for the family room: whether its messages are
  said too (yes, unless you turn it off), and whether answering one aloud
  goes to whoever wrote it (the default) or into the room. The device API's
  alerts carry `talk` for this, and `/api/session` takes an `opening` alert
  for a Live session that starts by saying it (docs/api.md).
- **Jarvis moves, renames and removes calendar events.** "Remove the dentist
  tomorrow" or "move my 10 am to 11": Jarvis finds the event in your
  calendar by what you said and changes it, keeping its length; one time of a
  repeating event is changed alone. Someone else's meeting can be taken out
  of your calendar but not moved, and guests are not emailed. Meetings from
  mail now ends with "Ask me to move or remove any of them". The Google
  permission you granted already covers this: nothing to link again.

### Changed

- **Meetings from mail takes invitations, and work mail forwarded to you.**
  A calendar invitation (.ics) that names you as a guest is now put in your
  calendar from its own date and time, read by code with no model, however
  many people were asked. Mail forwarded to Gmail from another address of
  yours (work mail, say) counts as sent to you. Google Calendar adds an
  invitation itself only for the address it went to, so one sent to your work
  address and forwarded was missed before. One already in your calendar is
  still left as it is.

### Fixed

- **Run now in Routines answers where you pressed it.** Its button says
  "Running…" and stays off while the routine runs, the row says so, and the
  row then shows what the run did. Before, the only answer went to the foot
  of the panel, out of sight, and the row kept its old result.
- **Mail written in bold or fancy letters no longer stops Jarvis.** A
  listing cut such a letter in half (𝗠𝗘𝗘𝗧𝗜𝗡𝗚, or an emoji), and the ChatGPT
  plan refused the whole question with "Bad Request", so chat and routines
  that read that mail said only "Something went wrong".

### Security

- **A watch on the house needs the house.** Someone allowed routines but
  not the house (a child, or a device given only routines) could make a
  watch whose condition read anything in Home Assistant, and see what it
  read in the reply. Watches are now refused without the house permission.
- **A device reaches only the routines and jobs it may.** A device token
  given only routines (for a Home Assistant automation, say) could list,
  run and remove every routine of its person's, including ones made with
  full reach, and read their job results. A device now works only what it
  made, or what is no stronger than itself. Revoking or deleting a device
  now stops the routines it made, and narrowing it narrows them; before,
  they kept running.
- **No one can push out the family's phone notifications.** The 20
  notification subscriptions were shared by the whole family, so anyone
  allowed alerts could add 20 made-up ones and stop everyone else's phones
  being told anything. Each person now has 20 of their own.
- **What others write is quoted for the AI.** A family member's message
  waiting for your answer, the family room, family messages, results from
  MCP servers, Hermes's answers to a house request, and alerts from the
  family or a program, now reach the AI marked as their writer's words,
  never as yours or its own. Before, a message could have been read as an
  instruction in a request that could reach Hermes or your mail.
- **Routines no longer reach Hermes.** A routine's question runs with
  nobody there, often over mail or pages strangers wrote, and Hermes can
  run commands on its computer. Routines can still do everything else
  their maker may; ask Hermes yourself, or with a job, for anything that
  needs it.
- **Telegram's secret follows Jarvis's address.** An admin who pointed the
  public address elsewhere could learn the secret Telegram sends and keep
  using it after the address was put back. It is now tied to the address.
  A Telegram set up before this is told the new secret by itself the first
  time a message arrives; that message comes through a moment later.
- **Linking Google or Spotify asks whose Jarvis it is for.** After you
  choose an account, a page now asks "Link this Google account to Sara?",
  and links only when you press it. Before, someone could start a link and
  send it to another family member, whose mailbox would then have gone to
  the first person's Jarvis without a word.
- **Each person's limits are their own.** Background jobs (3 running, 30
  a day, the 30 newest kept) were counted for the whole family, so one
  member, a guest included, could stop everyone else starting jobs, or push
  their finished results out. They are now counted per person, and so are
  routines (50 each, 10 watches, 10 pages watched).
- **Devices and app connections have limits.** A person may have 30
  devices (revoked ones not counted), and a guest may make none or connect
  none, since a guest's device would outlive their pass. Apps waiting to
  connect (Grok's sign-in) are limited to five per person, so one member
  can no longer block everyone's.
- **A profile's PIN waits longer after each round of wrong guesses.** Five
  wrong PINs on a shared screen waited 15 minutes, every time, so a 4-digit
  PIN could be worked through in days. Each wait in a row is now twice as
  long, up to a day; the right PIN starts again at 15 minutes.
- **A flood of sign-ins can no longer shut sign-in off.** Anyone on the
  internet could start 200 passkey sign-ins, or 200 screens waiting to pair,
  and everyone else was told "try again in a few minutes" until they ran
  out. The oldest waiting ones now make room for the newest.
- **Locking a profile on a shared screen stops its alerts there.** A screen
  still connected with the locked sign-in (a copy of it, say) went on being
  sent that person's alerts until it closed. Locking now closes every open
  connection of that sign-in; unlocking with the PIN opens it again.
- **Only the owner key changes the role of the person who set up the
  family.** Another admin could make them a child, or narrow what they
  reach, and they could not undo it. Now that needs the owner key, as
  removing them, clearing their PIN or making them a passkey link already
  did; Family no longer offers it to other admins.
- **Huge requests are refused without being read.** Requests reached before
  signing in (passkey sign-in, pairing, the Google and Spotify pages, apps
  connecting) and the family's own were read whole before their size was
  checked, so a very large one could use up the Worker's memory. Reading now
  stops at each one's limit, and an app's sign-in code is checked for shape
  before it is looked up.
- **Home Assistant tokens are kept out of error messages.** An error that
  quoted a token in the form Home Assistant's take (a JWT) showed it in
  Settings and the logs; so could an MCP server's error in Settings → MCP
  servers. Both are now cut to `eyJ***`, as OpenAI keys already were.
- **A page watch never looks inside your home network.** A watched page
  could redirect Jarvis to an address on the home network, which Jarvis in
  Docker can reach, and the alert said what it read there. Each redirect is
  now checked as the first address is, and addresses written as IPv6,
  `0.0.0.0`, a Tailscale `100.x` one, `.lan`, `.home.arpa` or `localhost.`
  are refused too.
- **A Telegram chat is one person's.** Anyone in the family could put
  another person's Telegram chat number, or the family's own, in Family →
  You: that person's messages then went unanswered, or were answered as
  them, and they were sent the other's alerts. A number someone else
  already uses is now refused.
- **The app's pages can no longer be framed by another site,** so no
  other page can lay Jarvis under its own and trick a tap out of you. Its
  files are also never read as a type they are not.
- **Browsers keep to https for the app's address** for a year once they
  have opened it (HSTS), so nothing can turn a later visit into plain http.
  Only that address: the rest of its domain is left as it is.
- **Settings → Services says when the owner key is short.** One under 16
  letters and digits could be guessed, and whoever guesses it is the owner.
  It still works; only the owner is told, with how to make a new one.

## [2.5.0] - 2026-10-22

### Added

- **Briefs.** A routine can now brief you on your day: "every weekday at
  seven, brief me on my day", or Routines → Brief me on my day. Jarvis puts
  together your calendar (what clashes, your free time, invitations you have
  not answered), the weather, the car, the day's orders and how many old
  promotions sit in your inbox, your jobs, and anything waiting for your OK,
  as a page you can read, opened by a line or two on what matters most. Only
  what you can reach and have set up is in it. One sent after 3 PM covers
  tomorrow. One short answer per brief, so it costs little.
- **Briefs put things to you.** A brief now comes with cards to tap: answer
  an invitation you have left unanswered for three days (Decline when it
  clashes with something, else Accept), and archive the old promotions in your
  inbox once there are 20 or more, with **Put back** for a week. **Don't
  suggest this again** on a brief's card stops it being offered for 30 days.
  Every card's button now says what it does (Lock, Send, Add, Archive), and
  Now shows up to five.
- **Errands for later.** What a background job proposes can wait for when
  you want it: at a time, before a calendar event, or when you get home or
  leave (with Home Assistant and your Home Assistant person in Family). It
  comes as a **Ready now** alert with its card then, checked again first;
  meanwhile it waits in Jobs → Later, where Don't do this drops it. A brief
  also lines up starting the car's climate half an hour before your first
  event with a place, if you can drive the car.
- **Meetings from your mail go in your calendar.** A routine can now add
  meetings emailed to you: Routines → Add meetings emailed to me to my
  calendar, or "every hour on workdays, add meetings sent to me to my
  calendar". Mail sent to you by name with a Meet, Zoom, Teams or Webex link
  is read once, and each meeting is added with a reminder 10 minutes before;
  mailing lists and mail to a crowd are left out, and so is anything at a
  time already taken in your calendar. You are told what was added; an hour
  with nothing new sends nothing.
- **Jobs ask before they act.** A background job that would do something
  (lock the car, put an event in your calendar, archive or star an email,
  send an email it wrote, a Home Assistant call) now proposes it: its result
  comes with a card for each, its button saying what it does (Approve for a
  Home Assistant call) beside Not now, on the alert, under
  its answer in the chat, and on Home under Now until you answer. Only your
  tap does it, once, with no more
  than the job could reach; a card says when something can't be undone, and
  waits a day. An email a job writes is saved to your Drafts, and its card's
  Send sends it. Once you approve something that can be undone (locking
  the car, an event, archiving mail), **Let jobs do this without asking**
  lets them do that one kind from then on; Jobs lists what is allowed, with
  Stop. Anything irreversible, and anything for the house, always asks.
  Routines act as they always have.
- **Run Jarvis on your ChatGPT plan.** Connect your ChatGPT Plus or Pro in
  Settings → ChatGPT plan, and every question, chat, job, research run and
  routine comes out of the usage your plan already includes, at no cost in
  Usage. A ChatGPT plan or an OpenAI API key is now enough on its own; with
  both, the plan is used first, the key runs live voice (which the plan does
  not cover) and, unless you switch it off, carries on when the plan's limit
  is reached. Without a key the Live switch is hidden and push-to-talk uses
  Workers AI. Setting it up: [README](README.md#use-your-chatgpt-plan).

- **Jarvis reads its background jobs back.** Asked "has Hermes answered?" or
  "what did that research find?", Jarvis now answers from your finished job
  (or says it is still working) instead of asking Hermes again or starting a
  new job. This is how Grok, the glasses and `/api/v1/ask`, which never see
  the alert, get a Hermes answer.
- **Jarvis as an MCP server, for Grok.** `POST /api/v1/mcp` lets Grok's custom
  connectors (grok.com → Connectors → New Connector → Custom), xAI's remote
  MCP tool and other MCP clients ask Jarvis things through one tool,
  `ask_jarvis`. Grok signs in with OAuth: Jarvis asks you what it may do, and
  allowing it makes a device you can revoke in Devices. A client that sends
  its own header can use a device token instead. Setting it up:
  [docs/api.md](docs/api.md#grok-and-other-mcp-clients).
- **Change what a device may do.** Each device in Devices has an Edit button
  that changes its scopes and keeps its token, so nothing has to be
  reflashed or reconnected. A change takes up to a minute to reach it.
- **A panel shows its alerts.** A tile with an alert on it says so, e.g.
  "Alert: above 200", whether the alert was set with Alert me or by asking
  Jarvis to watch that thing. Off ones are not shown. In Alert me a number
  alone, such as 200, now means above it.
- **See what Jarvis is doing.** While a typed question is worked on, the chat
  shows a pill for each thing Jarvis checks ("Checking the house", "Checking
  your calendar"), ticked as each is done, where the answer will appear. A
  question says "Read" once Jarvis has it, and stays at the top while its
  answer is read.
- **"On it" for a background job.** A job or a question for Hermes started
  from the chat shows its pill at once; when the result comes, that pill moves
  down to it and takes its name, and opens the job in Jobs. The result is kept
  in the conversation, so it is still there after a reload. A device reading
  `POST /api/v1/stream` gets a `job` event for it
  ([docs/api.md](docs/api.md#streaming-if-you-want-progress)).
- **More info and Reply on a Home panel.** A panel's … menu now has Reply,
  which opens the chat ready to ask for a change, and More info, which says
  how often each thing on it is read, from where, and when it was last and is
  next checked. While Jarvis makes a panel asked for on that screen, a card in
  the making stands in for it.
- **Routines that only speak up when it matters.** A routine that asks Jarvis
  something can now be told to send the answer only when there is something
  worth telling ("every morning, tell me only if there is urgent mail", or the
  new box in Routines). A run with nothing to tell sends nothing, and Routines
  shows "nothing to report".
- **A monthly budget.** Settings → OpenAI → Monthly budget (US dollars): you
  are told at 80% and at 100% of it, once each a month, and nothing is
  stopped. For those who run the house, the Home usage tile and Settings →
  Usage then show how much of it is gone and when it resets.
- **Dictation.** The mic in the chat's message box now writes what you say
  into the box, to read over before sending. `POST /api/v1/voice` takes
  `transcribe=1` to only hear a recording.
- **Jarvis draws pictures.** Ask for a picture ("draw me a red car on a
  beach") and it appears on the screen with a Download button. It needs the
  OpenAI key (the ChatGPT plan has no images), makes up to 10 a day for each
  person, and keeps each person's newest 20 for 30 days; clearing the chat
  removes them. Each counts in Usage, and toward a budget, at OpenAI's price.
- **Export your data.** Settings → Export your data downloads one JSON file
  of your memory, routines, panels, conversation and jobs, and the household's
  settings without any key or token. For the owner and admins.
- **Draft first.** Switch on Settings → Google → Draft first, and mail
  Jarvis writes for you is saved to Gmail's Drafts, never sent by Jarvis: a
  card shows who it is to and what it says, with Send, Open in Gmail and
  Not now. Asked from Telegram or the car, it waits in Drafts. Footer on
  mail Jarvis writes, beside it, puts a line of yours under each one.
- **Panels kept up to date with Home closed.** Ask for a tile to "keep it
  updated", and Jarvis refreshes its reading hourly or daily on its own, as
  Hark's tiles do, so it is fresh when you open Home or an alert needs it.
  At most three such tiles each; More info says so. Each refresh is an
  answer from the model, so it costs what one does.
- **A live sky.** Behind the app, a sky in the theme's colours follows the
  sun where your home is, and the clouds and rain from your Home
  Assistant weather, hazy when a panel's air-quality reading is poor. It
  holds still in the car's driving view, and steps down or stops on a
  screen that struggles.
- **Ask Jarvis on Telegram.** Switch on Settings → Alerts → Ask Jarvis on
  Telegram, and the family's bot answers as well as alerts: a message from
  the private chat someone gave in Family → You → Telegram is answered as
  them, within their hours, without Hermes. A chat nobody gave is told its
  number. Long work becomes a background job whose result comes there.
- **Pages.** "Make me a page comparing these chargers" makes a small web
  page, in sections and tabs, light or dark, marked as made by an AI. It
  comes as a card under the answer to open, typed or spoken; those who run
  the house can Share it as a link anyone can open, and Stop sharing. Each
  person's newest 20 are kept for 30 days; clearing the chat removes them.
- **Research into a table.** Ask for a list of many things found and
  compared ("the 10 cheapest genuine Xiaomi speakers in Malaysia, with seller
  and rating"), or tick As a table in Jobs: a research team fills the rows,
  each from a page it read, checked against its sources. The first rows come
  as a message, and Jobs → Download CSV has them all. It costs as a team does.
- **Formatted answers in Chat.** Lists, headings, code and tables are drawn
  as they are meant, a table with Copy and Download CSV. Something asked for
  to keep or read at length (a plan, a guide, a letter) comes as a document
  card that opens full-screen, with Copy and Reply. The pages an answer cited
  are cards under it. Read aloud, a table is read as its rows.
- **Past attempts.** Jarvis notes how each background job, question for
  Hermes and research run went, and each question whose tools failed, and
  when you ask for something like one of them, it is told what happened
  last time. Memory → Past attempts lists them, each forgettable; no model
  is used to keep them tidy.
- **Specialties.** Say "save this as my Monday report" after Jarvis does
  something in a few steps, and next time you ask for it, by name or as you
  usually would, Jarvis does it the same way. Only you can save one, in your
  own words; Memory → Specialties lists them, with Forget. They are in the
  data export.
- **About you.** Family → You → About you keeps what you like to be called,
  your birthday, your home and work, and the people in your life with who
  each is to you, so "remind my wife" and "how long to work" just work. A
  work address seen in your calendar on three or more days is offered, and
  saved only if you say so.
- **Search in Chat.** One box finds what you and Jarvis said, what it
  remembers and your mail, grouped as Top hit, Messages, Memory and Mail;
  memory and mail only for those allowed them. A message found is shown in
  the chat, a mail opens in Gmail. It costs nothing in Usage.
- **Routines on a cron schedule, and their past runs.** For what "every day
  at" cannot say, a routine can run on a cron schedule, such as
  `0 8,12 * * *` (at 8 and at 12) or `0 9 1 * *` (on the 1st of the month),
  set by asking or in Routines, at most hourly. Routines → Past runs shows a
  routine's last 20 runs, with what each said.
- **A first run.** The first time a chat is empty on a screen, Jarvis asks
  you to connect Google if your mail and calendar are not linked yet, then
  offers a first thing to take off you (the car, the house, your mail), each
  only if you may use it. An example goes into the message box, not sent.
  Shown once on each screen.
- **Share into Jarvis.** With Jarvis added to a phone's home screen, it is
  in the phone's share sheet: a link, words, photos, PDFs or text files
  shared to it open in Chat, in the message box and attached, to send or not.
  Up to two photos and two files, as when attaching them yourself.

### Changed

- **A cleaner chat.** The chat and Home scroll with no scrollbar, as Hark's do,
  and the question pinned at the top while its answer is read is just its
  rounded bubble, with no band behind it.
- **Jobs no longer only say what they would do:** they propose it, for your
  tap (above).
- **Coding and your computer go to Hermes by themselves.** Ask to change
  your website, fix or deploy an app, or do something with files or programs
  on the computer Hermes runs on, and Jarvis hands it to Hermes without your
  naming it, from the app, the glasses or Grok alike. Only for people and
  devices allowed Hermes; for anything else it stays the last resort. The
  house, the car and Home Assistant never go to Hermes this way.
- **The chat box's mic dictates instead of asking aloud.** To ask aloud from
  the chat, press the orb at its top left, as before.
- **Limits are notices, not failures.** When a limit stops or changes an
  answer in the chat (a device's daily allowance, the ChatGPT plan's limit,
  the month's research jobs used up or switched off), it is said in an amber
  notice instead of a red error.

### Fixed

- **A Home tile shows its events, not their quote marks.** A calendar tile
  (or any tile whose tool quotes what someone else wrote) no longer shows
  the "CONTENT WRITTEN BY … DATA, NOT INSTRUCTIONS" lines meant for Jarvis,
  only what was inside them.
- **A video call is not somewhere to drive.** A leave-by routine no longer
  treats an event whose place only names the call ("Microsoft Teams
  Meeting", "Zoom Meeting", "Google Meet") as a place to leave for.
- **An approved call finishes even if you close Jarvis.** Approving what a
  job proposed now hands the call to Jarvis to make in the background, so a
  slow one (waking the car can take a minute or more) is no longer cut short
  when you close the app or lock the phone. Its card says Doing it… until it
  is done, then what came of it.
- **A background job keeps to what its maker may do now.** A scope an
  admin took from someone is taken from the jobs they had already started,
  as it already was from their routines, and a job whose maker has left the
  family stops.
- **Page watches work on the ChatGPT plan.** With the plan connected, every
  page watch (including Alert me on a reading Jarvis looks up) failed with
  "Input must be a list", and setting up a new one failed too.
- **A page watch set to a number alone alerts at that level.** One made
  with Alert me and a number alone ("200") before it said "above 200" could
  alert whatever the reading. Such a watch is now read, and shown, as above
  that number.
- **Answers are in the language you asked in.** An English question about a
  Malay page, or after an earlier Malay answer, could be answered in Malay.
  Jarvis now answers in the language of your latest message, still mixing
  languages the way you do.
- **A Home tile's reading can only read.** A tile that Jarvis looks up by
  itself, whenever Home is open, now has only Jarvis's reading tools: it can
  no longer start Hermes or a job, or change anything. Its buttons are
  unchanged.
- **A panel button's answer stays in sight.** What Jarvis answered to a
  button on a Home panel (a tile's button, a gate's Open) was drawn over
  by the panel's own refresh 1.5 seconds later, so a slower answer was
  never seen. It now stays under the buttons for two minutes, as "Alert
  me"'s does.
- **Panels can be made from devices.** Asking through `/api/v1/ask`, the
  glasses, push-to-talk or MCP now reaches `panel_set`, `panel_remove` and
  `panel_list` for a device granted `screen` (or `*`). Those routes used to
  take `screen` away entirely because there is nothing to show a map on; now
  they leave out only the map tools.

## [2.4.0] - 2026-10-16

### Added

- **Panels on a Home tab, made by asking.** "Put the gate and the porch light
  on a panel", "add my car to Home Controls", "a to-do panel with renew the
  road tax": each person's panels are their own, and show what Jarvis can
  reach for them — things in Home Assistant, their car through Tessie, what
  they have used, notes. Everything is read live when the tab is open, and the
  buttons follow the state (a closed gate offers Open; a locked car, Unlock)
  and are checked again before anything is sent. A room's lights can be one
  row with All on and All off, even when Home Assistant has no group for
  them ("1 of 8 on · Reading lamp unavailable"), and Jarvis lays each panel
  out itself, however it was asked: three or more lights of a room (its area
  in Home Assistant) become one row, and the gate and doors come first, then
  lights, the climate, readings, the car and notes. A panel holds up to 20
  things. Guests have no Home tab. Each thing is a tile with an icon, lit in
  colour while it is on, open, unlocked, charging or armed; a car shows its
  battery and range, then its locks, climate and charging, each with its own
  button. Big panels run across the page and smaller ones sit side by side
  in columns. Drag a panel by its name to move it, or a thing on a panel by
  its own name (on a touch screen, hold it a moment first); the order is
  kept for you on every screen, and when you ask Jarvis to add to a panel
  what you moved stays put, the new thing going beside its kind. "Tidy up
  Home Controls" has Jarvis lay it out again. A tall panel folds to its first row, and its … menu reloads or
  removes it. A room's row opens to show each light with its own button; an
  aircond opens to its temperature, modes and fan; an alarm to Disarm or the
  ways to arm it, with its code when it wants one (never kept). And a panel
  can hold anything else Jarvis can do, not only the house: "put Spotify on a
  panel with pause and next", "a tile with today's calendar" — wired once to
  Jarvis's own tools, so a press needs no model; where no tool can do it, a
  button asks Jarvis a sentence instead. A tile does only what its person
  could ask for, and its car buttons follow the car as its own tiles do:
  Unlock while it is locked, Lock while it is not. Lights dim, fans, blinds
  and speakers set by a slider; a temperature or any other number in the
  house opens to its last day as a chart, the car to where it is on a map,
  and a looked-up reading can show a list (a forecast), a trend and a map.
  A tile's button can take a number or
  typed words (the music's volume, a note to the family). Notes are a checklist:
  tick one off and it is struck through until "Clear ticked", and type new
  ones straight onto the panel. For what no tool can read ("a panel for the latest air
  quality in my town"), Jarvis looks it up with web search and shows a
  verdict and its figures, looked up again at most hourly and only while
  Home is open. **Alert me**, in an opened tile, makes a routine: when the
  gate opens, when a reading goes above a number, or, for a reading Jarvis
  looks up, when what you type comes true ("the API is above 150"), read
  from its source page at most hourly by the cheapest model, about a tenth
  of a cent a look. Jarvis can see what is on your panels, so "what's on my
  panels?", "suggest another panel" and changes to one go by what is there.
- **Light and dark, per screen.** Menu → **Theme**: Auto, the default, is
  light by day and dark at night (07:00–19:00, by the screen's clock), because
  the car's browser can report the wrong system setting. Or System, Dark or
  Light. Each screen keeps its own, so the car and a phone can differ.
- **Watching a camera for a few seconds.** Ask "is that car pulling in or
  out?" or "is someone coming to the door or leaving?", and Jarvis takes three
  pictures a few seconds apart and answers from what changed between them.
  Only when the question is about movement, or you ask it to watch: anything
  else is still one picture, as quick as before. Watching takes a few seconds
  longer.
- **A guide to Hermes** ([docs/hermes.md](docs/hermes.md)): connecting it, who
  may use it, the six-minute wait, an alerts-only token so Hermes can report
  back, and two ready-made Hermes skills in `docs/hermes/`, downloaded straight
  to Hermes's machine: one that reports long work back to you, and one that
  builds what research found with Claude Code and, if asked, deploys it as a
  static site on your own server (a Synology, for example) at its own
  subdomain, or makes it a PowerPoint deck and puts it in your Google Drive
  (with gog). A build asks nobody anything: its commands (npm install, npm run
  build) run by themselves inside Claude Code's sandbox, which can write only
  in the project, can't read the alerts token, Hermes's keys or gog's, gets
  none of Hermes's environment, and reaches npm's registry only;
  `sandbox-check.sh` proves it on Hermes's machine.
- **Research as a team.** Ask Jarvis to research something "as a team", or
  tick *As a team* in Jobs. Three teams look into it at once, each from an
  angle chosen for the question. They pass each other what they find as they
  go, and their reports become one, checked against the pages they found. It
  takes 20–55 minutes, costs roughly $4–7, counts as one of the month's
  research jobs, and one runs at a time. If the reports can't be merged, you
  get each team's report as written.
- **Hand research to Hermes.** Say "send the research on home chargers to
  Hermes and have it build a first version", or press **Send to Hermes** on a
  finished research job in Jobs, and Hermes gets the whole report as
  reference, with your instruction. Only your own finished research, and only
  when you ask. It needs Hermes and the `hermes` permission. With the setup in
  [docs/hermes.md](docs/hermes.md#building-from-research), Hermes can build with
  Claude Code and tell you when it is done.

- **Photos, files and replies in Chat**, as Hark's chat has them. "+" in the
  message box offers Upload file and Take photo: up to two photos and two
  files a question, a PDF or a text file, which Jarvis reads with the
  question and keeps nowhere. Take photo opens the camera in the page, on a
  computer, a phone or the car (in Park). Each answer has a reply button: your
  question then carries a hook back to it, which brings that answer into view,
  and Jarvis knows which one you mean. Answers now stand out from questions,
  solid against see-through, in dark as in light.

- **What your routines say appears in the chat**, as Hark's checks do: under
  a pill with the routine's name (for example "Work email check"), hooked to
  the message, whichever tab is open. Messages that came while Jarvis was
  closed are there when you open it. Press the pill to open that routine in
  Routines; the message can be replied to like any answer.

- **The chat is kept**, as Hark's is: what you typed or said aloud, Jarvis's
  answers and what your routines said are there again when you open Jarvis,
  on any screen of yours, for 30 days (the last 200 messages). **Clear chat**,
  above the conversation in Chat, empties it with two taps, on every screen
  of yours. Jarvis can also look back through it when you ask about
  something said before, such as "what did you say last week about the
  insurance?". This needs permission to read memory, so guests don't get it.

### Changed

- **A question carries only the recent part of the conversation**: the last
  20 turns of the past three hours, rather than up to the last hundred since
  the page opened. A long chat costs no more to ask in than a short one. What
  lasts is still in memory, and older chat is read back only when you ask
  about it. Ending a live session no longer forgets the conversation: the
  next one carries on from it.

- **More room for the conversation on the Jarvis tab.** On a screen wider
  than a phone held upright, the orb is a little smaller with what it is
  doing in a small frosted card under it, and Live and Push-to-talk are a tall
  narrow switch at the right edge instead of a row under the orb; the
  conversation takes all the height left. The line of prices under the orb is
  gone, the running cost of a live session with it (Settings → Usage keeps
  what each one cost). In the car the orb's top no longer
  goes under the tabs, nor the conversation off the foot of the screen.

- **A new look, in Tesla's colours, laid out like Hark.** The app uses the
  greys and blue of Tesla's own screens, so it looks at home in the car, on
  frosted glass over a softly blurred page. The orb is blue when idle and
  while you talk, and amber while Jarvis speaks. Alerts, pictures and the
  sign-in screen follow suit.
- **Jarvis, Chat and Home, as tabs at the top.** Home holds your panels (see
  Added). Chat is what *Type* was, now with replies in bubbles and one message
  box holding a microphone (ask aloud), read-aloud and send; Live and
  Push-to-talk stay under the orb in the Jarvis tab, and coming back from Chat
  returns to whichever of them that screen last used.
- **The menu is a page behind your initial**, top right, as Hark's settings
  are: its items in cards, each with an icon. The family's chat in it is now
  called **Messages**, so it is not confused with the Chat tab.
- **Every panel is a page**, as Hark's settings are: full screen, a large
  title, round buttons to go back and to close, and its content in cards.
  Settings, Family and Memory open on their list on every screen, and a
  section opens on a page of its own.
- **Research reports are checked before they reach you.** When a research job
  has written its report, it takes one more turn to check it against the pages
  it found, searching again where it needs to, and corrects or removes what
  they do not support, ending with a line saying what it changed. If the check
  cannot finish, the report arrives as it was written. A report costs somewhat
  more and can take a few minutes longer; the Jobs panel shows what each one
  cost.
- **A question for Hermes says how long Jarvis waits.** Each one ends with a
  short note: Jarvis waits at most six minutes, so longer work (a build, a
  deploy) should be answered at once and reported with a Jarvis alert when it
  is done, with the address of anything deployed.

### Fixed

- **Typing in the car: the box stays in sight.** The car's on-screen keyboard
  covers the page without the browser being told, so the message box stayed
  under it and you could not see what you typed. In the car, the box you type
  into now moves to the top of the screen while the keyboard is up, as the
  car's own boxes are: in Chat the message box sits under the tabs with the
  newest messages just below it, and a box on a panel or in Settings scrolls
  up. Opening Chat in the car no longer brings the keyboard up by itself.

- **Hermes taking longer than six minutes no longer reads as a failure.** The
  alert said "Could not finish … The operation was aborted due to timeout"
  while Hermes was still working. It now says "Still working", and that its
  answer will not come back to Jarvis.

- **A long research report keeps its Sources list.** Jobs keeps the first
  20,000 characters of a report, and the list came last, so a long report lost
  it. The report is now shortened to make room, and the list is kept whole.

## [2.3.0] - 2026-09-29

### Security

- **Whoever could edit the MCP servers (a family admin) could have the
  family's Home Assistant token sent to a server of their own.** It was put
  into the headers of any MCP server on the same host as the Home Assistant
  MCP URL, and a Nabu Casa webhook's host is shared by every Nabu Casa
  customer. The token now goes only to servers at or under the Home
  Assistant Base URL, and a new MCP URL no longer stops the token being
  used. An MCP server that takes `${HA_TOKEN}` must be under the Base URL.
  The same holds for Jarvis's other keys: each goes only to MCP servers at
  or under the address it is already sent to, not anywhere on that host.
- **A token pasted into an MCP server's header could be sent to another
  address.** Any family admin could keep the server's name, give it a new
  URL, and press **Test** or **Save**: the saved token went to the new
  address. A saved token is now only sent to the address it was saved for:
  a server given a new address needs its token typed again, and Settings
  says so.
- Any family admin could also send a Worker secret set for an MCP server
  (written as `${NAME}`) to a server of their own, with **Test**, **Save**
  or `/api/mcp/call`. Now only the owner key can send one to an address it
  is not already sent to; other admins can still rename, turn off or remove
  servers using one.
- And an admin could change the setting an MCP server's address names (the
  Home Assistant MCP URL, for one) and have that server's token or Worker
  secret sent to the new address. A server whose address is a setting is
  now sent neither; Jarvis's own keys still reach it under their own rule.
  If one of yours needs a token of its own, write its address out in full
  in Settings → MCP servers, and type the token again.
- **A family admin could have another person's own Home Assistant token sent
  to a server of their own** by changing the Home Assistant Base URL: a token
  given in Family → Home went to whatever address the house had. Each
  person's own token is now used only at the address it was checked with,
  and Family → Home shows that address before a token is given: it is sent
  only to the address shown. When the address changes (moving house, say),
  theirs is no longer used, and Family → Home asks them to enter it again,
  showing the new address. Only people who may use the house see the
  address or give a token. Tokens given before this version are tied to no
  address, so each person who gave one enters it once more.
- **On a shared screen, a profile locked with a PIN could still have its own
  choices changed** by whoever was at the screen: where its Telegram
  messages go, its name, and its own Home Assistant token. A locked profile
  now changes nothing until its PIN is given.
- **A profile locked on a shared screen still told who it was.** Anyone who
  copied a locked sign-in from the screen could read that person's Telegram
  chat, their Home Assistant person, their voice and language, and a guest's
  pass (its hours, end and what it opens). A locked sign-in now says only
  who it is and whether it has a PIN, until the PIN is given.
- **Any family admin could sign in as the person who set up the family,**
  and so act as the owner, with their memory, mail and calendar: by signing
  a screen in as them, making them a new passkey link, clearing their PIN on
  a shared screen, or making a device for them. Now only the owner key, or
  that person, can do these for them. Admins can still do them for everyone
  else, to get someone back in, and Sharing Jarvis with your family now says
  that plainly.

### Changed

- **Live now closes after 30 seconds of quiet,** instead of two minutes after
  you last spoke, since an open session is billed even when nobody talks. Quiet
  means neither you nor Jarvis is speaking, so Jarvis is not cut off while
  answering. While Jarvis works on a request, it stays open for up to two
  minutes after you last spoke, as before, and an answer that comes later is
  kept for your next tap.

### Fixed

- **After a new Home Assistant address or token was saved, the cameras of the
  old one were offered** for up to an hour, and a new MCP address could be
  offered the old one's tools for up to a day. Clearing them on saving was
  not enough: a request answered in the seconds before the new settings
  reached it could list the old house and store it again. Each stored list
  now says which address it came from, and one from another address is not
  used. This also fixes the camera Test in Settings, on an address not yet
  saved: it tried the saved house's cameras, or left its own list to be
  offered to the house in use.
- **Live could go on billing for a session it had let go of.** A connection
  given up on in a tunnel could come back once a new session had opened, and
  stay open beside it until the tab closed: billed, writing what was said on
  screen twice, and cutting short the new session's requests. And a session
  ended while still connecting (a second tap on the orb, or the screen
  hidden) could connect anyway, with nothing left to end it, or show a
  browser error in red. Such sessions now close for good.

## [2.2.0] - 2026-09-29

### Security

- **Since 2.0.0, with a family, each person's notifications also reached
  everyone else's browsers and phones** where notifications were on:
  reminders, notes sent to a phone, finished jobs and answers from Hermes,
  family chat messages (direct ones between two other people included),
  passed-on messages and their answers, routines and leave-time warnings.
  Quiet hours did not stop other people's. Each person's now reach only their
  own devices; open Jarvis screens, and each member's own Telegram chat,
  already went only to them. Notifications already delivered stay where they
  arrived, and a phone that was off may still receive one for up to a day.
  An alert raised with the owner key or the first person's device (Home
  Assistant calling `/api/v1/notify`, for one) now reaches only the first
  person's devices; to tell the whole house, use Home Assistant's notify or
  ntfy.

- Signing out did not stop that person's notifications on that browser:
  whoever used it next still got them, and signing out a lost or lent
  screen from **Where you are signed in** left it receiving their alerts
  while it stayed open. Signing out, here or from another screen, now ends
  that browser's notifications, and a Jarvis open there signs out too. A
  sign-in left unused for six months ends them as well (tapping a
  notification counts as using it). Notifications turned on before this
  update end when you sign out on that screen itself; for a lost phone, also
  remove it in Settings → Alerts.
- Settings → Alerts showed every admin the text of everyone's recent alerts,
  direct messages between two other people included, and an admin could
  open anyone's alert by its id, though each person's alerts are meant to be
  theirs alone. An admin now sees when and how another person's alert went,
  not what it said.
- Settings → Google and Settings → Spotify showed, and **Test** used, the
  first person's linked account whoever was looking: Test told another admin
  the first person's Gmail address or Spotify name. Each admin now sees and
  tests their own. And changing the Google or Spotify app in Settings now
  unlinks everyone's accounts, not only the first person's.

### Added

- **Edit a memory** in Memory: each saved fact has an Edit button beside
  Forget, to change its words where it is, and a person's or place's name
  and a place's address. It keeps everything else about the fact: when it
  was saved, how often it has been used, and whether it is kept forever.

### Changed

- **Sharing a car says what it shares.** In Family → Cars the levels are now
  *can check it* (where it is, the battery, the climate) and *can control it*
  (commands too, lock and unlock among them), not "may see it" and "may drive
  it": they only ever decided what Jarvis will do with the car for someone,
  and who can drive it is up to the Tesla app or key. What each level allows
  is unchanged.

### Fixed

- A memory moved to the family's, or back, was labelled "added here" even
  when it had come by voice. It keeps saying where it came from now.

## [2.1.0] - 2026-09-28

### Changed

- **Family and Memory are laid out as Settings is**: a menu on the left, one
  section open beside it, and on a phone the menu first. In Family, each
  person has a page of their own; in Memory, each kind of fact (places,
  people, notes) yours and the family's, with how many there are.

### Fixed

- Four small things: in Family, a button waiting for its second tap (Remove
  it?, Sign out here?) now turns red as it does elsewhere; when the
  browser's own speech recognition failed, push-to-talk said it had not
  heard anything instead of why; a key given in the address could be misread
  on a browser with no storage; and the debug event log wrote an event's
  name into the page unescaped.
- Losing signal more than once, or stopping and starting again before it
  came back, could open a second live conversation when it did come back,
  billed alongside the first. Only one is ever reopened now, and none after
  you stop.
- When the house could not list its things, a guest pass's existing items
  were shown to be typed over, but clearing one did not remove it and
  renaming one was ignored. Both now take effect.
- If your passkeys or the list of where you are signed in could not be
  loaded, Family left those places empty without a word. It now says it
  could not load them, and why.
- Removing a car or unlinking an account in Family said it was done even
  when the server refused, and cancelling an invite, ending another sign-in,
  starting the chores tally again, or removing a device from notifications
  failed without a word. Each now says what went wrong.
- Saving the MCP servers in Settings reloaded the whole sheet: on a phone it
  jumped back to the list, and anything typed but not yet saved in other
  sections was lost. Only the server list is reloaded now.
- A message in the family chat could show twice, when the chat's regular
  check and the one after sending overlapped. Each message now shows once.
- When a shared screen locked itself after half an hour idle with the family
  chat open, the chat kept checking for messages as the person put aside.
  Panels are now closed properly when the screen locks.
- Switching from push-to-talk to typing or to a live conversation while it
  was still listening sent what had been heard so far as a question anyway.
  Putting it down now drops it.
- When a voice conversation failed to start (the microphone blocked, the
  server unreachable), the screen stayed in focus mode, the next tap only
  cleared it instead of trying again, and the idle lock and new-version
  reload waited on it. Now a failed start ends cleanly, the next tap tries
  again, and a failed reconnect keeps retrying as a dropped connection does.
- An MCP server saved with a header value typed as a number (8123 rather
  than "8123") made every question fail to load the house's tools. Such a
  value is now kept as text.
- A camera whose password had a stray "%" or a character such as "€" in it
  could not be shown, and the failure went unhandled. Such passwords now
  work; they are sent as UTF-8.
- Cancelling a car command while the car was waking left the wake-up request
  running for up to 100 seconds. It now stops with the question.
- A connection to Home Assistant (or another MCP server) that opened only
  after Jarvis had given up waiting for it was left open. It is now closed
  when it arrives.
- Hermes could lose the last words of an answer when its stream ended
  without a final newline. And everyone Hermes was shared with talked to one
  Hermes memory, so what the first person told Hermes, anyone else could ask
  it about. Each person now has their own; the first person keeps the one
  they had.
- A Home Assistant reached through an address with a path (behind a proxy,
  such as https://example.com/ha) worked for the house but not for alerts
  sent through Home Assistant, the Settings test, or checking a personal
  Home Assistant token: those dropped the path. All of them now keep it.
- When the car left a reading out, Jarvis said it anyway: "Battery
  undefined%", "Inside undefined°C", a location of "undefined, undefined" —
  and the summary said the car was locked when it had not said. A missing
  reading is now left out, an unknown lock is not claimed, and a reading
  with nothing in it says the car did not report it.
- When Google Maps refused to look a place up (a key not allowed to find
  addresses, or over its quota), Jarvis said it could not find the place and
  asked for the full address. It now says Google Maps refused, and why.
- When Spotify itself failed (overloaded, or down behind an error page),
  Jarvis said nothing was playing. It now says Spotify failed, in Spotify's
  words where it gave any.
- Sending the JSON value null as a request's body made eight routes (probe,
  speech, starting a voice session, typed questions, the MCP test and call,
  memory search and saving) fail with an internal error. They now answer
  that the body must be a JSON object.
- Removing a device with DELETE /api/v1/devices?id=… and no body was refused
  as "body is not valid JSON". The id in the address is enough now, as the
  API documents.
- Through the API, changing your Home Assistant token in the same request as
  your name or your voice and language saved the token alone and silently
  dropped the rest. Everything sent is now kept, and a bad choice refuses
  the request before anything is saved.
- A background job started by an admin was not told it has no screen, so it
  could try to show a map or a photo that nobody would see. It is now told,
  as everyone else's jobs are.
- A message posted through the API to a direct conversation written the
  other way round ("dm:b|a" rather than "dm:a|b"), or to a conversation with
  oneself, was accepted and then never shown to anyone. Such a conversation
  is now refused as not existing.
- A routine's alert kept for someone's quiet time showed in the routine's
  history as failed, saying "nothing is set up to receive it". It now says
  it is held until their quiet time ends; one dropped because it would be
  out of date by then says that.
- A mail from late the day before yesterday, read just after midnight, was
  said to be from "1 days ago". Mail is now dated by the days on the
  calendar, so it is two days ago.
- Asked to keep a roster or a list of numbers for looking up later, voice
  filed it as a note, which is carried into every question, because
  "reference" was missing from the kinds it could choose. It can now, as its
  instructions always said.
- The car was never recognised as the car: its browser does not say
  "Tesla", which is what was looked for. Its notifications were labelled
  "Linux computer", and Family offered to sign in another screen from the
  dashboard. The car is now told apart by its screen, as the voice already
  was.
- Saving or removing your own Home Assistant token in Family → Home closed
  the section, and the message saying it had worked went with it. The
  section now stays open and says so.
- When a long voice conversation reconnected, it kept its oldest turns and
  forgot the newest, so Jarvis lost track of what was just said. It now
  keeps the most recent end.
- The text boxes and pickers in the panels (and the family chat's message
  box) were in the browser's small default type, not 16px, so a phone zoomed
  the page in when one was tapped. The rule meant to set them was not valid
  CSS and was ignored.
- An invite link appeared on the first person's card in Family, not under
  the invite form, once the family had more than one person.
- Something passed on to a child in their quiet time counted as sent at
  once: she was nudged, held till morning, and the sender heard "no answer"
  in the night. It now waits for her quiet time to end, and the sender is
  told when it will reach her.
- Removing someone left their routines running, messages waiting on them,
  and chore rotas passing turns to them. Their routines now stop, rotas go
  on without them, and nothing waits on them.
- "Ask everyone": if one person never answered, the others' answers never
  came back together. They now do once that question lapses, a day on.
- Limits set on an invite (a guest's pass, an end date) were dropped if
  their section was folded away before making the link.
- Moving a reference fact (a roster, a directory) between yours and the
  family's failed, and a moved fact showed under Recently forgotten.
- The first person's own Telegram chat, set in Family → Alerts, was used
  for answers but not for reminders or messages passed on to them.
- A moment's hiccup reaching the family's records could turn away members'
  glasses and ESP32s for half a minute.
- "What's on tomorrow?" started tomorrow at 8 in the morning in Malaysia
  (midnight by the server's clock) and ran two days, and "today" ran 24
  hours from now rather than to midnight. Both are your own days now.
- An all-day event was said a day early west of UTC.
- A "time to leave" warning held for a child's quiet time arrived after
  the event had begun. One that would be too late is now let go.
- Jarvis told someone whose Google was not linked to open an address in
  the API; it now says Family → Accounts.

### Security

- A device's token could end up in the Worker's logs: the voice debugging
  helper, the example request under Routines and one example in docs/api.md
  sent it as X-Jarvis-Key, which the logs do not scrub. They now use
  Authorization: Bearer, which they do.
- When a voice session could not start, OpenAI's error was passed back to
  the app as it came, and such a message can quote the key it was given.
  Keys and tokens are now cut from it first; the rest of the reason still
  shows, to debug from.
- An MCP server added in Settings could name any of Jarvis's keys in a
  header, as `${OPENAI_API_KEY}` or `${HERMES_API_KEY}`, and Jarvis filled it
  in and sent it to that server. Jarvis's own keys are now filled in only for
  a server at an address the key already goes to, such as the Home Assistant
  token for Home Assistant's own MCP server. If a server of yours used one of
  them, give it a Worker secret of its own and name that instead.
- A calendar event's title could end the fence that marks the events as
  data, not instructions: whoever sent an invitation could write text the
  assistant read as though it came from outside the calendar. Events are now
  fenced as mail is, with a marker no one can guess.
- Anyone who could change settings could point the OpenAI address (Settings
  → Advanced) at a server of their own, and Jarvis sent the stored OpenAI key
  there with every question. The OpenAI key now follows the rule the other
  addresses already had: when the address is changed in the panel, the key
  is held back until it is entered again. If you set the OpenAI address in
  Settings yourself, enter the OpenAI key again after updating.
- Named in the family room, the assistant read the room's recent messages
  as requests, while holding the asker's mail, memory and house: something
  one person wrote could be carried out the next time another asked. Only
  the asker's own message is a request now; the rest of the room is quoted
  as context.
- A routine ran with what its maker could reach when they made it: taking
  the house away from someone did not take it from their routines. It now
  reaches no further than they may today.
- An event sent to `/api/v1/trigger` started everyone's routines, whoever
  sent it, with their words attached. A member's event now starts only
  their own; the house's (the owner key, an admin, the first person's
  devices, as Home Assistant uses) still start everyone's.
- A guest could start research in depth, spending the family's monthly
  allowance. Research now needs `routines`, which guests do not have.
- On a shared tablet, a profile put aside kept getting its notifications
  there. Putting someone aside now lets go of them; the next person to use
  the screen gets theirs.
- Put aside on a shared screen, a person's live alerts still reached it
  while the page stayed open: only their pushed notifications were let go.
  Their live connection is now closed as well.

## [2.0.0] - 2026-09-27

Jarvis becomes something a family shares: everyone signs in as themselves,
with their own memory, mail and reminders, and Jarvis passes things on
between you.

### Action needed

Nothing breaks if you update and do nothing: Jarvis keeps working on the
owner key, exactly as before, and your memory, routines, devices and
connected accounts stay yours. To use what is new, once:

1. Open Jarvis on your phone and unlock it with the owner key
   (`JARVIS_SHARED_SECRET`).
2. **Family** offers to set up your family: your name, the family's name,
   and what you call the assistant.
3. Tap **Create my passkey**. You are now the admin, and can invite the
   others from Family → Members.

Keep the owner key somewhere safe: it is the way back in if every passkey is
lost. Passkeys belong to the address you open Jarvis at, so set everyone up
on the one you will keep using. [Sharing Jarvis with your family](docs/family.md).

### Added

- **Share Jarvis with your family.** Everyone signs in as themselves with a
  passkey (Face ID, a fingerprint or the phone's PIN; no passwords), and the
  car or any other screen pairs with a short code approved from a phone. One
  of you is the admin, who invites the others with a link, chooses each
  person's role (admin, adult, child or guest) and what they can reach, and
  can remove them. Call the assistant whatever you like. Until you set a
  family up, nothing changes: the owner key works as before, and keeps
  working after, as the way back in.
  [Sharing Jarvis with your family](docs/family.md).
- **Each person's own.** Memory, mail, calendar and contacts, Spotify,
  reminders, routines, background jobs, alerts, the conversation across
  devices, and what they have used are each person's, and nobody else sees
  them. Each person links their own Google and Spotify, and chooses their
  own voice, language and Telegram chat, in Family → You. Alerts reach only
  the person they are for. What Jarvis kept before is the admin's who set
  up the family, where it always was.
- **Family memory**: "remember for the family that the spare key is under
  the blue pot". Everyone sees it; adults change it. Memory has Mine and The
  family's, and a fact can be moved between them.
- **Cars, shared as far as their owner wants.** Each car has an owner, who
  shares it with each person to see (where it is, the battery) or to drive
  (climate, locks, navigation too). Anyone adds their own car with their
  Tessie token, in Family → You → Cars. Jarvis uses your own car, or one
  shared with you, and "is Mum's car charged?" names another. A car shared
  to see is never operated.
- **Your own Home Assistant user**, if you like: give its token in Family →
  You, and the house answers you as yourself, in Home Assistant's logbook
  and under its rules for you.
- **Jarvis passes things on.** "Remind Aisyah to buy ice cream when she
  gets home, around five", "ask Mum if she wants anything from the shop",
  "tell everyone dinner is at eight": it reaches them at the right time, on
  their own screens and phones, and their Done, Can't or answer comes back to
  you. Unanswered, it nudges once, then tells you. "When she gets home" uses
  her Home Assistant person. Asking everyone gathers every answer for you.
- Something passed on for later shows at once in the two people's
  conversation, and for a reminder, its recipient is told quietly that it is
  coming ("Aisyah will remind you, Sat 17:00: …"), so neither wonders whether
  it went through. Someone whose permissions an admin set by hand also gets
  what their role has gained since, such as passing things on.
- **Each person's own glasses and devices.** Anyone makes a token for
  their own G2 glasses or ESP32 in Devices; it acts as them (their memory,
  mail, reminders and messages) and never reaches further than they may. An
  admin sees everyone's and can make one for a child. When someone leaves,
  their devices stop working.
- **Guests and helpers.** An admin gives someone limits: until a date, only
  between certain hours on certain days, and a pass — only these things in the
  house, such as the gate, with a button for each, ticked from the list of
  what your Home Assistant has. Outside their hours Jarvis does not answer
  them; after the date they are signed out.
- **Children's quiet time**: the same hours, as a child's waking hours.
  Anything passed on to them in quiet time, and any alert, waits until their
  hours begin.
- **Chores, check-ins and medicine.** Routines can pass things on: a chore
  rota that takes turns and earns points on Done (Family → Chores), a daily
  check-in on a grandparent, or medicine reminders, which tell the whole family
  if they go unanswered.
- **Time to answer**: how long someone has before a reminder or question
  counts as unanswered, an hour unless you change it in Settings → Alerts,
  or say otherwise for one ("within 15 minutes").
- **OpenAI address** (Settings → Advanced): an OpenAI-compatible gateway a
  company requires, instead of OpenAI itself.
- **Family chat**: a room the whole family shares and a conversation with
  each person, in the menu. Name the assistant in the room and it answers
  there. Messages Jarvis passed on appear in the two people's conversation,
  with Done or a reply.
- **The assistant goes by the family's name for it**, and knows who it is
  talking to.
- **Settings → Usage** shows each person's part.
- **One car, the whole family.** Add each person to the car once, and tap
  the name at the top to switch. A PIN keeps your profile yours: switching
  away locks it on the car, as does half an hour untouched, and only your
  PIN opens it again.

- **One conversation across your devices**: ask in the car, and "what was
  that address again?" works on the phone or the glasses for the next half
  hour. Only devices allowed to read memory take part.
- **Watches**: "tell me if the gate stays open ten minutes", "let me know when
  the car has finished charging", "tell me when the washer is done". Jarvis
  checks Home Assistant itself every minute, with no AI cost per check, and
  says it once each time the condition comes true. Needs Home Assistant.
- **Research jobs**: "research the best home charger for my car and let me
  know" runs as a background job on a stronger model (GPT-6 Sol by default),
  searches widely, and comes back as a report with its sources, taken from
  the searches' own citations. Roughly $1–2 each, 10 to 40 minutes, capped
  at 10 a month (Settings → OpenAI). The Jobs panel shows what each job cost.
- **Settings → Usage and cost**: what Jarvis has cost this month and today,
  split into answering, live minutes and background jobs; how many questions
  Home Assistant answered for nothing; the typical answer time; and the
  slowest recent answers, with who answered them. Estimates at OpenAI's
  published prices; OpenAI's usage page stays the bill.
- **Settings → OpenAI → Thinking before answering**: how long the AI thinks
  on a question you are waiting for. Auto, the model's own, stays the
  default: tested on real questions, lower levels were no faster with GPT-6
  Luna, and "none" made a serious mistake (docs/DESIGN.md). It is there for a
  heavier router model, where it may help.
- [How Jarvis reaches you](docs/notifications.md): where alerts go, turning
  on notifications, why the app need not be open or reopened after a restart,
  and what to do when one does not arrive.

### Changed

- **Hermes has its own permission,** `hermes`, apart from the house (`home`),
  because Hermes can run commands on its machine: sharing the house with
  someone never shares that. Devices made before this version with the house
  keep Hermes.
- What Jarvis knows about you (the profile it reads before answering) goes
  only to people and devices allowed to read memory (`memory.read`). A device
  without it no longer gets it, as it could not ask for it either.
- **Settings → Voice** (was "Push-to-talk voice") now sets the voice of
  everything Jarvis says outside a Live conversation: push-to-talk's answers
  and alerts said aloud — reminders, routines, watches, finished jobs and
  research. Alerts used to be spoken by OpenAI in a fixed voice whatever was
  chosen there. With the device's own voice chosen, alerts use it too.

### Fixed

- An update never reached a phone with Jarvis on its home screen until the
  app was swiped away: the phone resumes it rather than reloading it. Now,
  whenever Jarvis comes back to the front (and every half hour while it stays
  there, as in the car), it picks up a newer version, unless you are in the
  middle of something.
- The voice prices in Settings: Workers AI's English speech (Deepgram Aura 2,
  $0.03 per 1,000 characters) is dearer than OpenAI's past Cloudflare's free
  allowance, not the cheapest option; the docs said otherwise.

- A phone whose notifications had slipped off Jarvis's list (the push service
  replaced them, or reported them gone) kept believing they were on, and
  alerts stopped without a word. Opening Jarvis now checks them in again. A
  device you removed in Settings → Alerts stays removed until you turn
  notifications on again on it, and the list keeps each device's history.
- Notifications could arrive late on an idle phone (screen off, on a table),
  as Android held them for its next battery-saving window: every alert is now
  sent as high priority. And a phone that was off for more than an hour never
  got them: they are now held for a day, except "time to leave", which is held
  only until the appointment starts.
- Cancelling a background job just as Jarvis was checking on it could be
  undone: the check saved the job as still running, and it ran on to the end
  and reported back. A cancel now sticks, and the work already started is
  stopped.
- Without an OpenAI key, Type and push-to-talk refused every question, even
  those Home Assistant's Assist answers on its own. They now go to Assist
  first, as the glasses do; push-to-talk still needs a key when OpenAI
  transcribes speech.

## [1.1.0] - 2026-09-26

### Added

- Jarvis's voice is louder, to match music: about 8 dB, with a limiter so it
  does not clip. In the car, the volume had to be turned up for Jarvis, and
  Spotify came back far too loud when a live conversation ended; now the
  volume can stay where the music wants it. Live, push-to-talk and spoken
  alerts all follow it. To change it, per screen: **Settings → This screen →
  Jarvis's voice** — Loudest (the default), Louder (about 6 dB) or Normal (as
  before). If a screen hears Jarvis echo in a live conversation, choose less
  there.

- A setup guide for Even Realities G2 glasses: say "Hi Even" and ask, with
  Jarvis in place of the glasses' built-in assistant, so there is no app to
  open. It explains why Jarvis beats connecting OpenClaw or Hermes directly:
  faster, answers that fit the display, and background jobs for slow work.
  [docs/even-g2.md](docs/even-g2.md).

### Changed

- Updating moves to the newest release rather than to the latest code on
  `main`: see [Updating](README.md#updating), and the foot of every release.
  Releases now collect changes that have been in use, rather than one per
  change.

## [1.0.0] - 2026-09-26

The first numbered release. A copy made before it has no version number;
updating to this one needs nothing doing.

### What it does

- **Three ways to talk**, chosen per screen: *Live* (GPT-Live, a real
  conversation), *Push-to-talk* (one question at a time, a fraction of a cent
  each) and *Type* (a chat, for noisy or quiet places).
- **A router with tools**: the car (Tessie), the house (Home Assistant, over
  MCP and through Assist), Gmail, Google Calendar and Contacts, Spotify, Maps
  and Places, web search, any MCP server, and a Hermes agent at home.
- **Memory**, found by meaning as well as by words, in any language, and
  shown in the memory panel.
- **It speaks first**: alerts to open screens and phone notifications, with
  Telegram, ntfy, a webhook and Home Assistant as optional routes.
- **Routines** (reminders, daily requests, events, "tell me when to leave"),
  **background jobs** for work that takes minutes, and **cameras** it can
  look at.
- **Other devices** through the [device API](docs/api.md): ESP32 boards and
  Even Realities G2 glasses, each with its own revocable, scoped token.
- Runs on Cloudflare Workers (the free plan is enough) or in Docker, and is
  set up in the browser.

### Added since the first public snapshot (24 September 2026)

- Alerts, routines, push-to-talk, Type, vision, recall by meaning, background
  jobs and the memory panel.
- Settings in a menu of sections, one open at a time; one menu button on the
  screen, and focus mode while talking.
- Version checking: Settings shows the running version and says when a newer
  release is out. The `UPDATE_REPO` setting points it at a fork's own
  releases, or turns it off.

### Changed

- The router defaults to GPT-6 Luna, about a twentieth of GPT-6 Sol's price,
  and its unchanging prompt is cached, so it is read at a tenth of the price.
- House requests from the glasses, Type and push-to-talk go to Home
  Assistant's Assist first, gates and doors included: under a second and no
  model cost for what Assist understands. What it may do is what you expose to
  Assist in Home Assistant.
- The settings `G2_FASTPATH` and `G2_HA_LANGUAGE` are now `HA_ASSIST` and
  `HA_ASSIST_LANGUAGE`, under Home. Values saved under the old names are still
  read.

### Fixed

- Camera questions timing out over a slow link home: frames are asked for at
  540p, and the camera list no longer waits for every state in the house.
- House questions waiting up to 12 s for Home Assistant's tool list, and
  reconnecting before every call.
- A camera picture in Type mode was drawn under the chat; the chat now keeps
  its newest message in view above the phone's keyboard.

[Unreleased]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.14.0...HEAD
[2.14.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.13.0...v2.14.0
[2.13.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.12.0...v2.13.0
[2.12.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.11.0...v2.12.0
[2.11.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.10.0...v2.11.0
[2.10.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.9.0...v2.10.0
[2.9.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.8.0...v2.9.0
[2.8.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.7.0...v2.8.0
[2.7.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/kucau0901/jarvis-voice-agent/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/kucau0901/jarvis-voice-agent/releases/tag/v1.0.0
