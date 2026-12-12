import { JarvisSession, type ServerEvent, type SessionState } from "./session";
import { loadKey, saveKey, clearKey, authHeaders, isSession } from "./key";
import { History, alertHistory, askHistory, isComponent, skillHistory } from "./history";
import { Settings } from "./ui/Settings";
import { Devices } from "./ui/Devices";
import { Memory } from "./ui/Memory";
import type { WayDraft } from "./ui/Specialties";
import { Routines } from "./ui/Routines";
import { Jobs } from "./ui/Jobs";
import { Browser } from "./ui/Browser";
import { browserCard } from "./ui/BrowserView";
import { Connect } from "./ui/Connect";
import { ThemePanel } from "./ui/ThemePanel";
import { Home } from "./ui/Home";
import { Stage, type DisplayPayload } from "./ui/Stage";
import { Orb } from "./orb/Orb";
import { VoiceLevels } from "./audio";
import { closeIn, QUIET_MS, WORKING_MS } from "./quiet";
import { watchTheme } from "./theme";
import { Sky } from "./orb/Sky";
import { watchSky } from "./sky";
import { runDelegation } from "./delegate";
import { draftCard, type Draft } from "./draft";
import { addressCard, type Addressee } from "./botAddress";
import { LiveLink, releasePush, speakAlert, speakHere, speakText, syncPush, type Alert } from "./alerts";
import { askTyped } from "./chat";
import { pin, working } from "./working";
import { firstRun } from "./firstRun";
import { Search } from "./ui/Search";
import { takeShared } from "./share";
import { keyboardSpace, watchKeyboard } from "./keyboard";
import { Attachments, type Attached } from "./attach";
import { Reply } from "./reply";
import { fromAsk, fromJob, fromRoutine, fromSkill, jobStarted, jobsSeen, type AskSaid, type JobSaid, type RoutineSaid, type SkillSaid } from "./fromRoutine";
import { askOf, askSaid, beside } from "./jobWords";
import { askUnder } from "./ui/JobAsk";
import { jobFiles } from "./ui/JobFiles";
import { asked, clearKept, keep, kept, restore, saidId, type Rows } from "./conversation";
import { inCar } from "./client";
import { arm } from "./ui/util";
import { answerBody, linkCards, markdown } from "./ui/rich";
import { Reader } from "./ui/Reader";
import { pageCard } from "./pageCard";
import { MadePages, type Page } from "./madePages";
import { PushToTalk } from "./ptt";
import { LiveVoice, wakeVoice } from "./loud";
import { Family } from "./ui/Family";
import { Chat } from "./ui/Chat";
import { relayActions } from "./relay";
import { lookActions } from "./look";
import { proposalCards } from "./proposal";
import { hubStatus, inviteInfo, joinWithInvite, pairThisScreen, signInWithPasskey } from "./account";
import { passkeyError, passkeysSupported } from "./passkey";
import { desktop } from "./desktop";
import { linkComputers } from "./computerLink";
import { describe, dropPerson, endSignIn, keepPerson, loadPeople, lockPerson, unlockPerson, type Person } from "./people";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  orb: $("orb"),
  status: $("status"),
  transcript: $("transcript"),
  log: $("log"),
  logWrap: $("logWrap"),
  audio: $<HTMLAudioElement>("remote"),
  toggleLog: $("toggleLog"),
};

let key = loadKey();
let session: JarvisSession | null = null;
/** The live voice, made louder on this screen if asked (loud.ts). */
const liveVoice = new LiveVoice(els.audio);
// A louder voice needs an audio context, and the browser starts one only inside a tap.
document.addEventListener("pointerdown", wakeVoice, { capture: true });

const unlock = {
  wrap: $("unlock"),
  input: $<HTMLInputElement>("keyInput"),
  go: $<HTMLButtonElement>("keyGo"),
  err: $("keyErr"),
  name: $("unlockName"),
  signIn: $("signIn"),
  passkey: $<HTMLButtonElement>("passkeyGo"),
  pair: $<HTMLButtonElement>("pairGo"),
  pairView: $("pairView"),
  pairCode: $("pairCode"),
  pairLeft: $("pairLeft"),
  pairCancel: $<HTMLButtonElement>("pairCancel"),
  joinView: $("joinView"),
  joinText: $("joinText"),
  joinName: $<HTMLInputElement>("joinName"),
  joinGo: $<HTMLButtonElement>("joinGo"),
  keyWrap: $<HTMLDetailsElement>("keyWrap"),
  signInBack: $<HTMLButtonElement>("signInBack"),
  peopleView: $("peopleView"),
  peopleText: $("peopleText"),
  peopleList: $("peopleList"),
  peopleAdd: $<HTMLButtonElement>("peopleAdd"),
  peopleBack: $<HTMLButtonElement>("peopleBack"),
  pinView: $("pinView"),
  pinText: $("pinText"),
  pinInput: $<HTMLInputElement>("pinInput"),
  pinGo: $<HTMLButtonElement>("pinGo"),
  pinBack: $<HTMLButtonElement>("pinBack"),
};

/** An invite link (#invite=…): read once and taken off the address bar. */
const inviteToken = (() => {
  const m = /invite=([^&]+)/.exec(location.hash);
  if (!m?.[1]) return "";
  window.history.replaceState(null, "", location.pathname + location.search);
  return decodeURIComponent(m[1]);
})();

/* ---------- transcript ------------------------------------------------- */
// Full duplex means the two speakers genuinely overlap, so rows grow in place
// rather than a new row appearing per fragment.
type Row = { who: "you" | "jarvis"; el: HTMLElement; text: string };
let current: { you?: Row; jarvis?: Row } = {};
/** Pages a spoken answer made: the card under that answer when its row ends, kept with it (madePages.ts). */
const voicePages = new MadePages(pageApart);

function append(who: "you" | "jarvis", delta: string) {
  let row = current[who];
  if (!row) {
    const el = document.createElement("div");
    el.className = `row ${who}`;
    el.innerHTML = `<span class="who">${who === "you" ? "You" : "Jarvis"}</span><span class="txt"></span>`;
    els.transcript.appendChild(el);
    row = current[who] = { who, el, text: "" };
  }
  row.text += delta;
  (row.el.querySelector(".txt") as HTMLElement).textContent = row.text;
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

/** A row ended: the next utterance starts a new one, and this one is kept (conversation.ts). */
function endRow(who: "you" | "jarvis") {
  const row = current[who];
  current[who] = undefined;
  if (!row?.text.trim()) return;
  const page = who === "jarvis" ? voicePages.take() : undefined;
  if (page && key) row.el.appendChild(pageCard(key, page));
  row.el.dataset.said = saidId();
  keep(key, { id: row.el.dataset.said, role: who === "you" ? "user" : "assistant", text: row.text, ...(page ? { page } : {}) });
}
const endRows = () => { endRow("you"); endRow("jarvis"); };
/** A pause on one side ends that row. */
const settle = (who: "you" | "jarvis") => setTimeout(() => endRow(who), 1500);
let settleTimers: Partial<Record<"you" | "jarvis", number>> = {};
function touch(who: "you" | "jarvis") {
  clearTimeout(settleTimers[who]);
  settleTimers[who] = settle(who);
}

/* ---------- raw event log ---------------------------------------------- */
// Phase 1 exists to observe the real event stream, so nothing is filtered out.
let logCount = 0;
const counts = new Map<string, number>();
function logEvent(ev: ServerEvent) {
  counts.set(ev.type, (counts.get(ev.type) ?? 0) + 1);
  if (++logCount > 400) {
    els.log.firstElementChild?.remove();
  }
  const line = document.createElement("div");
  line.className = "ln";
  const isErr = ev.type === "error" || ev.type === "__unparseable";
  line.innerHTML =
    `<span class="t ${isErr ? "e" : ""}">${escapeHtml(ev.type)}</span>` +
    `<span class="j">${escapeHtml(summarise(ev))}</span>`;
  els.log.appendChild(line);
  els.log.scrollTop = els.log.scrollHeight;
}

function summarise(ev: ServerEvent): string {
  const { type, event_id, ...rest } = ev as Record<string, unknown>;
  void type; void event_id;
  const s = JSON.stringify(rest);
  return s.length > 300 ? s.slice(0, 300) + "…" : s;
}
const escapeHtml = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/* ---------- orb ---------------------------------------------------------- */
// The orb is driven by continuous levels, not a state enum: GPT-Live is full
// duplex, so "listening" and "speaking" genuinely overlap and the visual has to
// blend rather than switch.
const levels = new VoiceLevels();
let orb: Orb | null = null;

try {
  orb = new Orb($<HTMLCanvasElement>("orbCanvas"));
  orb.start();
} catch (e) {
  // WebGL can be unavailable or blocked; the app must still work without it.
  $("orbWrap").classList.add("nogl");
  console.warn("orb unavailable:", e);
}
addEventListener("resize", () => orb?.resize());
// The sky behind it all (orb/Sky.ts, sky.ts): as with the orb, the app works without it.
let sky: Sky | null = null;
/** The weather for the sky now: after an unlock that gave this screen a key. */
let refreshSky: (() => void) | null = null;
try {
  sky = new Sky($<HTMLCanvasElement>("skyCanvas"));
  refreshSky = watchSky(() => key, sky);
} catch (e) {
  console.warn("sky unavailable:", e);
}
watchTheme((t) => {
  orb?.setTheme(t === "light");
  sky?.setTheme(t === "light");
});

let thinking = false;
/** When the Live session was last spoken in, for armIdle below (performance.now(): a clock change must not move it). */
const quiet = { spokeAt: 0, saidAt: 0, heardAt: 0, doneAt: 0 };
let errorFlash = 0;
let orbOverride: { user?: number; agent?: number; think?: number; error?: number } | null = null;

function setOrb(...states: string[]) {
  // Only the pre-session states still need CSS; everything else is the shader.
  els.orb.className = "orb " + states.filter((s) => s === "connecting").join(" ");
}

function tick() {
  const on = session?.live || ptt?.active;
  // Read even without the orb: while Jarvis is heard, a Live session is not quiet.
  const agent = on ? levels.read("agent") : 0;
  if (session?.live && agent > 0.05) quiet.heardAt = performance.now();
  if (orb) {
    orb.set(
      orbOverride ?? {
        user: on ? levels.read("user") : 0,
        agent,
        think: thinking ? 1 : 0,
        error: errorFlash,
      },
    );
  }
  errorFlash *= 0.94;
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

/** An answer that arrived while the session was down (a dead zone): said once it is back. */
let heldAnswer: string | null = null;

function sayOrHold(text: string, id: string) {
  if (session) {
    session.commentary(text, id);
    return;
  }
  heldAnswer = heldAnswer ? `${heldAnswer} ${text}` : text;
  history.add("assistant", text);
  status("answer ready — tap to hear");
}

/* ---------- event routing ----------------------------------------------- */
function onEvent(ev: ServerEvent, liveConnection: string | undefined) {
  logEvent(ev);

  switch (ev.type) {
    case "session.input_transcript.delta":
      append("you", String(ev.delta ?? ""));
      history.add("user", String(ev.delta ?? ""));
      touch("you");
      quiet.spokeAt = performance.now();
      armIdle();
      break;

    case "session.output_transcript.delta":
      append("jarvis", String(ev.delta ?? ""));
      history.add("assistant", String(ev.delta ?? ""));
      touch("jarvis");
      quiet.saidAt = performance.now();
      break;

    case "session.delegation.created": {
      const d = ev.delegation as { id?: string; target?: string } | undefined;
      if (!d?.id || d.target !== "client") break;

      thinking = true;

      // One delegation at a time: a second request would otherwise race the
      // first and both would speak over each other.
      delegateAbort?.abort();
      const mine = (delegateAbort = new AbortController());
      // Answered, or given up on: Jarvis is not working any more. The one this
      // replaced reports done too, while this one still works.
      const finish = () => {
        if (delegateAbort !== mine) return;
        thinking = false;
        quiet.saidAt = quiet.doneAt = performance.now();
        armIdle();
      };

      void runDelegation(
        key,
        d.id,
        history.snapshot(),
        {
          say: (t, id) => { finish(); sayOrHold(t, id); },
          think: (t, id) => session?.thinking(t, id),
          log: (type, data) => logEvent({ type, ...data }),
          display: (payload) => {
            if (!key || browserShown(payload)) return;
            voicePages.seen(payload);
            stage ??= new Stage(key);
            void stage.show(payload as unknown as DisplayPayload);
          },
          tool: (name, phase) => panelTool(name, phase),
          drafted: showDraft,
          address: showAddress,
          // Given up on (another question took its place): a page it made is not left for the next answer.
          done: () => {
            if (mine.signal.aborted) voicePages.flush();
            finish();
          },
        },
        mine.signal,
        liveConnection,
      );
      break;
    }

    case "error":
      status(`error: ${JSON.stringify(ev.error ?? ev).slice(0, 160)}`, true);
      break;
  }
}

/* ---------- ui ---------------------------------------------------------- */
function status(text: string, bad = false) {
  els.status.textContent = text;
  els.status.classList.toggle("bad", bad);
  // Every state change of a live session and of push-to-talk passes through
  // here, so this is where focus mode follows whether anyone is talking.
  document.body.classList.toggle("focus", !!(session || userWantsSession || ptt?.busy));
  // The chat box's mic, marked while it is taking down what is said (ptt.ts dictate).
  document.getElementById("askAloud")?.setAttribute("aria-pressed", String(!!ptt?.dictatingNow));
}

/**
 * When the live session in use went live, for Settings → Usage: GPT-Live bills
 * by the open minute, and only this screen knows when a session ended.
 */
let liveSince = 0;
function reportLiveMinutes() {
  if (!liveSince || !key) return;
  const seconds = Math.round((Date.now() - liveSince) / 1000);
  liveSince = 0; // "closed" arrives more than once
  if (seconds < 1) return;
  void fetch("/api/v1/usage/live", {
    method: "POST",
    headers: authHeaders(key),
    body: JSON.stringify({ seconds }),
    // Sent even if the page is closing.
    keepalive: true,
  }).catch(() => {});
}

function onState(s: SessionState, detail?: string) {
  switch (s) {
    case "requesting-mic": status("waiting for microphone permission…"); setOrb("orb", "connecting"); break;
    case "connecting":     status("connecting…"); setOrb("connecting"); break;
    case "live":
      attempt = 0; droppedAt = 0;
      if (!liveSince) liveSince = Date.now();
      status("listening — tap to end");
      // Start the meter now, not on first speech: a session opened and never
      // spoken to is exactly the one worth closing, and it would otherwise
      // bill until the tab did.
      quiet.spokeAt = performance.now();
      armIdle();
      // Anything that arrived while the session was down gets said first. This
      // has to be here rather than at the tap: `session` is non-null well
      // before its data channel opens, and a commentary sent into a channel
      // that is not open yet is dropped without a word.
      if (heldAnswer) {
        const held = heldAnswer;
        heldAnswer = null;
        session?.commentary(held);
      }
      break;
    case "closed":
      clearTimeout(idleTimer);
      reportLiveMinutes();
      session = null;
      levels.detach("user"); levels.detach("agent");
      liveVoice.detach();
      thinking = false;
      stage?.hide();
      if (userWantsSession) break;   // a reconnect is already in flight
      status(detail && detail !== "stopped" ? `ended — ${detail}` : "tap to start");
      setOrb();
      break;
    case "error":
      // Only a session that failed to start says this (session.ts). A reconnect
      // that failed tries again, as a drop does. A first start that failed is
      // over: left wanted, focus mode stuck, the idle lock and a new build waited
      // on it, and the next tap only "stopped" it.
      session = null;
      if (userWantsSession && attempt > 0 && !detail?.includes("unauthorized")) {
        scheduleReconnect(detail ?? "could not reconnect");
        break;
      }
      userWantsSession = false;
      attempt = 0;
      errorFlash = 1;
      status(detail ?? "something went wrong", true);
      setOrb("error");
      // A stored key can stop working (rotated, revoked). Re-prompt rather than
      // leaving the driver tapping an orb that will never start.
      if (detail?.includes("unauthorized")) { clearKey(); key = ""; void requireKey(); }
      break;
  }
}

/* ---------- reconnect ---------------------------------------------------- */
// A car on LTE drives through tunnels and dead zones, and GPT-Live has no resume
// endpoint: live.create is the only way in. So recovery means a brand new session
// seeded with the transcript so far, which the API supports via `input`.
const history = new History();
let delegateAbort: AbortController | null = null;
const BACKOFF_MS = [1000, 3000, 7000, 15000];
let attempt = 0;
let reconnectTimer = 0;
let userWantsSession = false;
let droppedAt = 0;

function scheduleReconnect(reason: string) {
  if (!userWantsSession) return;
  session = null;

  if (attempt >= BACKOFF_MS.length) {
    status(`lost connection — ${reason}. Tap to retry.`, true);
    setOrb("error");
    userWantsSession = false;
    attempt = 0;
    return;
  }

  const wait = BACKOFF_MS[attempt]!;
  attempt++;
  setOrb("connecting");

  // Burning attempts while the radio is plainly down helps nobody; wait for the
  // browser to say it is back instead.
  if (!navigator.onLine) {
    status("no signal — waiting…", true);
    // One wait at a time, taken back if the user stops: each drop used to add another,
    // and each came back as its own session.
    if (!onlineWait) {
      onlineWait = () => { onlineWait = null; attempt = 0; void reconnect(); };
      addEventListener("online", onlineWait, { once: true });
    }
    return;
  }

  status(`reconnecting (${attempt}/${BACKOFF_MS.length})…`);
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => void reconnect(), wait);
}

/** Waiting for the signal to come back, to reconnect: at most one (scheduleReconnect). */
let onlineWait: (() => void) | null = null;

async function reconnect() {
  // Not while one is open: a second would bill alongside it, and nothing could close the first.
  if (!userWantsSession || !key || session) return;
  const gapSec = Math.round((Date.now() - droppedAt) / 1000);
  await openSession(history.snapshot(), gapSec);
}

async function toggle() {
  if (session || userWantsSession) {
    userWantsSession = false;
    clearTimeout(reconnectTimer);
    if (onlineWait) removeEventListener("online", onlineWait);
    onlineWait = null;
    attempt = 0;
    delegateAbort?.abort();
    if (session) session.stop("ended by user");
    else { status("tap to start"); setOrb(); }
    return;
  }
  if (!key) { requireKey(); return; }
  userWantsSession = true;
  attempt = 0;
  const resume = history.snapshot();
  await openSession(resume.length ? resume : undefined);
}

/** `gapSec`: how long the connection was down, when this replaces a dropped session. */
async function openSession(seed?: ReturnType<History["snapshot"]>, gapSec?: number) {
  // Provider delegation ids need only be unique within this connection. Capture our own namespace once, including on reconnect.
  const liveConnection = globalThis.crypto?.randomUUID?.();
  session = new JarvisSession(key, {
    onDropped: (reason) => {
      delegateAbort?.abort();
      if (!droppedAt) droppedAt = Date.now();
      logEvent({ type: "[dropped]", reason });
      scheduleReconnect(reason);
    },
    onEvent: (ev) => onEvent(ev, liveConnection),
    onState,
    onDiagnostic: (type, data) => logEvent({ type: `[${type}]`, ...data }),
    onLocalStream: (stream) => levels.attach("user", stream),
    onRemoteStream: (stream) => {
      levels.attach("agent", stream);
      els.audio.srcObject = stream;
      void liveVoice.attach(stream);
      // Autoplay is allowed here because this runs inside the tap that started
      // the session, and a granted getUserMedia already unblocks audio.
      els.audio.play().catch((e) => status(`audio blocked: ${e.message}`, true));
    },
  });
  await session.start({ history: seed });

  if (gapSec !== undefined && seed?.length && session?.live) {
    // Silent, not spoken: Jarvis should absorb that there was a gap and behave
    // sensibly if the user repeats themselves, without narrating every blip.
    session.thinking(
      `The connection dropped for about ${gapSec || 1} seconds and has just been ` +
      `restored. The conversation above continued across that gap. If the user ` +
      `asked something during it you never received, ask them to repeat it once. ` +
      `Do not apologise at length and do not explain the network.`,
    );
  }
}

/* ---------- alerts: Jarvis speaking first --------------------------------- */
/*
 * An alert arrives over the live socket (alerts.ts). It is always shown. If a
 * session happens to be open, the session says it — no extra cost. Otherwise
 * a short clip says it, which never opens GPT-Live: nothing automatic may
 * start the $0.05-a-minute meter.
 */
const alertsBox = $("alerts");
const MAX_CARDS = 3;
const CARD_MS = 5 * 60_000;

function showAlert(a: Alert): HTMLElement {
  alertsBox.querySelector(`[data-id="${CSS.escape(a.id)}"]`)?.remove();
  const card = document.createElement("div");
  card.className = `alert${a.urgent ? " urgent" : ""}`;
  card.dataset.id = a.id;
  const head = document.createElement("div");
  head.className = "ahead";
  const title = document.createElement("b");
  title.textContent = a.title;
  const when = document.createElement("span");
  when.textContent = new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const hear = document.createElement("button");
  hear.className = "hear";
  hear.textContent = "▶";
  hear.setAttribute("aria-label", "Hear it");
  hear.addEventListener("click", () => void speakAlert(key, a));
  const close = document.createElement("button");
  close.textContent = "✕";
  close.setAttribute("aria-label", "Dismiss");
  close.addEventListener("click", () => card.remove());
  for (const n of [title, when, hear, close]) head.appendChild(n);
  // A job's result can be a table or a list (ui/rich.ts): drawn as it is meant, from text nodes.
  const body = document.createElement("div");
  body.className = "atext";
  body.appendChild(markdown(a.ask ? askOf(a.text).question : beside(a), ""));
  card.appendChild(head);
  card.appendChild(body);
  // What a job asks: answered right here (ui/JobAsk.ts).
  if (a.ask && key) card.appendChild(askUnder(key, a.ask, askOf(a.text).choices));
  // What a job made, to save (ui/JobFiles.ts).
  if (a.job && a.made?.length && key) card.appendChild(jobFiles(key, a.job, a.made));
  // What a job proposed: Approve or Not now, right here (proposal.ts).
  if (a.proposals?.length && key) card.appendChild(proposalCards(key, a.proposals.map((p) => p.id)));
  // Passed on from someone in the family: answer it right here (relay.ts).
  if (a.relay && a.relay.kind !== "tell") {
    const acts = relayActions(key, a.relay, (said) => {
      acts.replaceWith(Object.assign(document.createElement("div"), { className: "cdone", textContent: said }));
    });
    card.appendChild(acts);
  }
  // A chat message, or anything passed on: open the conversation.
  if (a.convo || a.relay) {
    const open = document.createElement("button");
    open.className = "aopen";
    open.textContent = "Open Messages";
    open.addEventListener("click", () => {
      card.remove();
      openChat(a.convo);
    });
    card.appendChild(open);
  }
  alertsBox.insertBefore(card, alertsBox.firstChild);
  while (alertsBox.children.length > MAX_CARDS) alertsBox.lastElementChild?.remove();
  setTimeout(() => card.remove(), CARD_MS);
  return card;
}

/** What a routine said: its name, then its words, in the conversation whichever tab is up (fromRoutine.ts); a brief's cards under them, as a job's are. */
function routineSaid(a: RoutineSaid): boolean {
  const label = fromRoutine(a, openRoutine);
  if (!label) return false;
  els.transcript.appendChild(label);
  const row = addRow("jarvis", a.text);
  if (a.proposals?.length && key) (row.querySelector(":scope > .who + *") ?? row).appendChild(proposalCards(key, a.proposals));
  if (a.look && key) (row.querySelector(":scope > .who + *") ?? row).appendChild(lookActions(key, a.id));
  return true;
}

/** What a job came back with: its pill, moved down from where it was started on this screen, then its words (fromRoutine.ts). */
function jobSaid(a: JobSaid): boolean {
  const label = fromJob(a, openJob);
  if (!label) return false;
  els.transcript.appendChild(label);
  const row = addRow("jarvis", beside(a));
  // Under the answer, in its bubble, as a page's card is (addRow).
  if (a.made?.length && key) (row.querySelector(":scope > .who + *") ?? row).appendChild(jobFiles(key, a.job, a.made));
  if (a.proposals?.length && key) (row.querySelector(":scope > .who + *") ?? row).appendChild(proposalCards(key, a.proposals));
  return true;
}

/** What a job asks: its pill, its question, and its answer's buttons under it, as they now stand. */
function jobAsked(a: AskSaid): boolean {
  const label = fromAsk(a, openJob);
  if (!label) return false;
  els.transcript.appendChild(label);
  const { question, choices } = askOf(a.text);
  const row = addRow("jarvis", question);
  if (key) (row.querySelector(":scope > .who + *") ?? row).appendChild(askUnder(key, a.ask, choices));
  return true;
}

/**
 * What a skill said, an outside bot: its pill, then its words under its name, never as Jarvis's (fromRoutine.ts).
 * A component's report the same, its pill opening Components, and what it suggested as cards under its words.
 */
function skillSaid(a: SkillSaid): boolean {
  const label = fromSkill(a, () => openSettings(isComponent(a.skill) ? "components" : "skills"));
  if (!label) return false;
  els.transcript.appendChild(label);
  const row = addRow("jarvis", a.text, "skill");
  row.querySelector(".who")!.textContent = a.skill.name;
  row.dataset.said = a.id;
  if (a.proposals?.length && key) (row.querySelector(":scope > .who + *") ?? row).appendChild(proposalCards(key, a.proposals));
  return true;
}

/** What any other alert put to them ("Ready now", "Make it a routine?", the house): its cards under its words, as a routine's are. */
function cardsUnder(row: HTMLElement, ids: string[]): void {
  if (key) (row.querySelector(":scope > .who + *") ?? row).appendChild(proposalCards(key, ids));
}

function onAlert(a: Alert) {
  const card = showAlert(a);
  // Into the conversation as the server keeps it (lib/conversation.ts alertSaid): a routine's or a job's under its name,
  // anything else as "Title: text"; Settings → Test, which is kept nowhere, only while typing.
  if (a.routine) routineSaid({ ...a, routine: a.routine, proposals: a.proposals?.map((p) => p.id) });
  else if (a.job) jobSaid({ ...a, job: a.job, proposals: a.proposals?.map((p) => p.id) });
  else if (a.ask) jobAsked({ ...a, ask: a.ask });
  else if (a.skill) skillSaid({ id: a.id, at: a.at, text: a.text, skill: a.skill, proposals: a.proposals?.map((p) => p.id) });
  else if (a.source !== "test" || mode === "type") {
    const row = addRow("jarvis", a.title !== "Jarvis" ? `${a.title}: ${a.text}` : a.text);
    row.dataset.said = a.id;
    if (a.proposals?.length) cardsUnder(row, a.proposals.map((p) => p.id));
  }
  // Into the conversation either way: "yes, do that" after Hermes asks a
  // question in an alert must have the question to refer to.
  history.add("assistant", a.skill ? skillHistory(a.skill, a.text) : a.ask ? askHistory(a.title, a.text) : alertHistory(a.title, a.text, a.source));
  // Said only when the server says to talk about it: their "Talk to me about alerts" (Family → You), and not a repeat.
  // One fetched from an older log has no `talk`: as it was, by `speak`.
  const talk = a.talk ?? a.speak;
  if (session?.live) {
    if (!talk) return;
    session.commentary(a.ask ? askSaid(a.title, a.text) : a.title !== "Jarvis" ? `${a.title}: ${a.text}` : a.text);
    quiet.saidAt = performance.now(); // not closed before Jarvis gets to say it
    return;
  }
  // …and this screen may speak (Settings → Alerts, per screen).
  if (!talk || !speakHere()) return;
  // The browser may refuse sound before the first tap on this page; the ▶ is then the way.
  void speakAlert(key, a).then((played) => card.classList.toggle("unplayed", !played));
}

/** How the kept conversation is drawn: when the app opens, and a bot's exchange with Jarvis as it is kept (conversation.ts). */
const chatRows: Rows = {
  row: (who, text, links, page) => addRow(who, text, "", links, page),
  routine: routineSaid,
  job: jobSaid,
  ask: jobAsked,
  skill: skillSaid,
  cards: cardsUnder,
  apart: (p) => showCard(pageCard(key, p)),
};

const live = new LiveLink(key, onAlert, signedOutElsewhere, forgetChat, (said) => restore(said, chatRows, history));

/**
 * This screen's sign-in was ended from another screen (a lost or lent one,
 * from Where you are signed in): it signs out here too, rather than go on
 * showing what it had. Reloading, as signing in does, leaves nothing behind.
 */
function signedOutElsewhere() {
  if (isSession(key)) dropPerson(key);
  clearKey();
  key = "";
  location.reload();
}
if (key) {
  live.start();
  void syncPush(key);
  // The conversation kept from before, routines' words and all (conversation.ts).
  void kept(key).then((all) => {
    restore(all, chatRows, history);
    // Nothing said yet: the first run, once on this screen (firstRun.ts).
    if (!all.length) void firstRun(key, els.transcript, chatWith);
  }).catch(() => {});
}

/** A tapped notification: it carries only an id, so the text is fetched. */
async function openAlert(id: string) {
  if (!key || !id) return;
  try {
    const r = await fetch(`/api/v1/alerts?id=${encodeURIComponent(id)}`, { headers: authHeaders(key) });
    if (!r.ok) return;
    onAlert((await r.json() as { alert: Alert }).alert);
  } catch {
    // an alert that cannot be fetched is not worth an error on screen
  }
}

{
  const url = new URL(location.href);
  const id = url.searchParams.get("alert");
  if (id) {
    url.searchParams.delete("alert");
    window.history.replaceState(null, "", url);
    void openAlert(id);
  }
}
/** An MCP client asking to connect (ui/Connect.ts): it waits in the address until someone is signed in. */
function openConnect() {
  const ask = new URL(location.href).searchParams.get("connect");
  if (ask && key) void new Connect(key, ask).show();
}
openConnect();
navigator.serviceWorker?.addEventListener("message", (e) => {
  const m = e.data as { type?: string; id?: string } | null;
  if (m?.type === "alert-open" && m.id) void openAlert(m.id);
});

/* ---------- unlock ------------------------------------------------------ */
// Verify the key against the Worker before storing it. Discovering a bad key
// only when the orb fails to start would be a miserable way to find out.
async function tryKey(candidate: string) {
  unlock.err.textContent = "";
  unlock.go.disabled = true;
  unlock.go.textContent = "checking…";
  try {
    const res = await fetch("/api/health", { headers: authHeaders(candidate) });
    if (res.ok) {
      key = saveKey(candidate);
      live.start(key);
      void syncPush(key);
      refreshSky?.();
      unlock.wrap.classList.remove("show");
      setMode(mode);
      openConnect();
      // Unlocked with the owner key and no family yet: offer to set one up, once.
      void hubStatus().then((s) => {
        let asked = false;
        try {
          asked = !!localStorage.getItem("jarvis.familyOffered");
          localStorage.setItem("jarvis.familyOffered", "1");
        } catch { /* private mode */ }
        if (!s.claimed && !asked) openFamily();
      });
      return;
    }
    unlock.err.textContent =
      res.status === 401 ? "That key was not accepted." : `Server said ${res.status}.`;
    clearKey();
  } catch (e) {
    unlock.err.textContent = `Could not reach the server: ${
      e instanceof Error ? e.message : String(e)
    }`;
  } finally {
    unlock.go.disabled = false;
    unlock.go.textContent = "Unlock";
  }
}

unlock.go.addEventListener("click", () => void tryKey(unlock.input.value));
unlock.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void tryKey(unlock.input.value);
});

/*
 * Signing in as a person (src/app/account.ts): with a passkey, by pairing
 * this screen with a phone that is signed in, or by joining from an invite.
 * The owner key stays, folded away, for a Jarvis with no family yet and as
 * the way back in. Each ends by reloading: every panel was made with the old
 * key, and a fresh start is the simple way to leave none of them behind.
 */
async function signedIn(token: string) {
  // Whoever was using this screen is put aside (locked, if they have a PIN),
  // and the new person joins the screen's people (people.ts).
  if (isSession(key) && key !== token) await lockPerson(key);
  const d = await describe(token);
  if (d && d !== "gone") {
    const replaced = keepPerson({ id: d.id, name: d.name, hasPin: d.hasPin, token });
    // The same person again: their older sign-in on this screen is not needed.
    if (replaced) await endSignIn(replaced);
  }
  key = saveKey(token);
  location.reload();
}

type UnlockView = "signin" | "pair" | "join" | "people" | "pin";
function unlockView(v: UnlockView) {
  unlock.signIn.hidden = v !== "signin";
  unlock.pairView.hidden = v !== "pair";
  unlock.joinView.hidden = v !== "join";
  unlock.peopleView.hidden = v !== "people";
  unlock.pinView.hidden = v !== "pin";
  unlock.keyWrap.hidden = v !== "signin";
  // From signing in, back to the people already here, if there are any.
  unlock.signInBack.hidden = !(v === "signin" && loadPeople().length);
}

/*
 * Who's using Jarvis: the people signed in on this screen (people.ts). Picking
 * someone puts the one in use aside — locked, if they have a PIN — and takes
 * the chosen one up, asking for their PIN if they have one.
 */
function showPeople(why = "") {
  const people = loadPeople();
  unlock.wrap.classList.add("show");
  unlockView("people");
  unlock.err.textContent = why;
  unlock.name.textContent = (document.title || "Jarvis").toUpperCase();
  unlock.peopleText.textContent = `Who's using ${document.title || "Jarvis"}?`;
  unlock.peopleList.replaceChildren(
    ...people.map((p) => {
      const b = document.createElement("button");
      b.className = p.token === key ? "now" : "";
      const n = document.createElement("span");
      n.textContent = p.name;
      const t = document.createElement("span");
      t.className = "tag";
      t.textContent = p.token === key ? "now" : p.hasPin ? "PIN" : "";
      b.appendChild(n);
      b.appendChild(t);
      b.addEventListener("click", () => void switchTo(p));
      return b;
    }),
  );
  // Back to the app only while someone is still in use here.
  unlock.peopleBack.hidden = !key;
}

/**
 * The one in use steps aside on this screen, and their notifications with
 * them: pushed ones, and the live ones this screen was listening for. Nobody
 * is in use until someone is picked.
 */
async function putAside(): Promise<void> {
  await releasePush(key);
  live.stop();
  clearKey();
  key = "";
  home?.forget();
  home = null;
  // Nothing of theirs waits in the message box, the chat or an alert still up for the next person.
  attachments.clear();
  forgetChat();
  alertsBox.replaceChildren();
  document.body.classList.remove("home");
  markTabs();
  $("menuBtn").textContent = $("hubAvatar").textContent = $("hubName").textContent = "";
}

let pinFor: Person | null = null;
async function switchTo(p: Person) {
  unlock.err.textContent = "";
  if (p.token === key) {
    unlock.wrap.classList.remove("show");
    return;
  }
  const d = await describe(p.token);
  if (d === "gone") {
    dropPerson(p.token);
    return showPeople(`${p.name}'s sign-in here has ended. Add them again.`);
  }
  // The one in use steps aside first.
  if (isSession(key) && (await lockPerson(key))) await putAside();
  if (d?.locked) {
    pinFor = p;
    unlockView("pin");
    unlock.pinText.textContent = `${p.name}'s PIN`;
    unlock.pinInput.value = "";
    unlock.pinInput.focus();
    return;
  }
  key = saveKey(p.token);
  location.reload();
}

async function submitPin() {
  if (!pinFor) return;
  unlock.pinGo.disabled = true;
  try {
    await unlockPerson(pinFor.token, unlock.pinInput.value.trim());
    key = saveKey(pinFor.token);
    location.reload();
  } catch (e) {
    unlock.err.textContent = e instanceof Error ? e.message : String(e);
    unlock.pinInput.value = "";
  } finally {
    unlock.pinGo.disabled = false;
  }
}
unlock.pinGo.addEventListener("click", () => void submitPin());
unlock.pinInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void submitPin();
});
unlock.pinBack.addEventListener("click", () => showPeople());
unlock.peopleBack.addEventListener("click", () => unlock.wrap.classList.remove("show"));
// Adding someone: they sign in here, with a passkey or by pairing their phone.
unlock.peopleAdd.addEventListener("click", () => {
  unlock.err.textContent = "";
  unlockView("signin");
  unlock.passkey.hidden = !passkeysSupported();
});
unlock.signInBack.addEventListener("click", () => showPeople());

async function requireKey() {
  unlock.wrap.classList.add("show");
  if (inviteToken) return void showInvite();
  // People are signed in here, just none in use: choose one.
  if (loadPeople().length) return showPeople();
  unlockView("signin");
  const s = await hubStatus();
  unlock.name.textContent = (s.agentName ?? "Jarvis").toUpperCase();
  // No family yet: the owner key is the only way in, as it always was.
  unlock.signIn.hidden = !s.claimed;
  unlock.passkey.hidden = !passkeysSupported();
  unlock.keyWrap.open = !s.claimed;
  if (!s.claimed) unlock.input.focus();
}

unlock.passkey.addEventListener("click", async () => {
  unlock.err.textContent = "";
  unlock.passkey.disabled = true;
  try {
    signedIn((await signInWithPasskey()).token);
  } catch (e) {
    unlock.err.textContent = passkeyError(e);
  } finally {
    unlock.passkey.disabled = false;
  }
});

let pairing: AbortController | null = null;
/**
 * Show a code for a signed-in phone to approve. From the sign-in screen, or
 * from Family on a screen still unlocked with the owner key: that key stays
 * until the phone says yes, so the screen is never left signed out.
 */
async function pairHere() {
  unlock.err.textContent = "";
  unlock.wrap.classList.add("show");
  unlockView("pair");
  unlock.pairCode.textContent = "······";
  pairing = new AbortController();
  let tick = 0;
  try {
    const r = await pairThisScreen((code, expiresAt) => {
      unlock.pairCode.textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
      const left = () => {
        const s = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
        unlock.pairLeft.textContent = `Waiting for your phone… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      };
      left();
      tick = setInterval(left, 1000);
    }, pairing.signal);
    signedIn(r.token);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (!pairing?.signal.aborted) {
      if (key) status(why, true);
      else unlock.err.textContent = why;
    }
    leavePairing();
  } finally {
    clearInterval(tick);
    pairing = null;
  }
}

/** Back to where pairing began: the app, if this screen is still unlocked; else choosing or signing in. */
function leavePairing() {
  if (key) unlock.wrap.classList.remove("show");
  else if (loadPeople().length) showPeople();
  else unlockView("signin");
}

unlock.pair.addEventListener("click", () => void pairHere());
unlock.pairCancel.addEventListener("click", () => {
  pairing?.abort();
  leavePairing();
});

async function showInvite() {
  unlockView("join");
  unlock.joinGo.disabled = true;
  try {
    const inv = await inviteInfo(inviteToken);
    unlock.name.textContent = inv.agentName.toUpperCase();
    unlock.joinText.textContent = inv.existing
      ? `A new passkey for ${inv.name} on this device, to use ${inv.agentName} with ${inv.spaceName}.`
      : `You're invited to join ${inv.spaceName}${inv.role === "admin" ? " as its admin" : ""}, and use ${inv.agentName}, its assistant.`;
    unlock.joinName.value = inv.name;
    unlock.joinName.hidden = inv.existing;
    if (!passkeysSupported()) {
      unlock.err.textContent = "This browser cannot make a passkey. Open the link on your phone; then pair this screen from Family.";
      return;
    }
    unlock.joinGo.disabled = false;
    if (!inv.existing) unlock.joinName.focus();
  } catch (e) {
    unlock.joinText.textContent = "";
    unlock.err.textContent = e instanceof Error ? e.message : String(e);
  }
}

unlock.joinGo.addEventListener("click", async () => {
  const name = unlock.joinName.value.trim();
  if (!unlock.joinName.hidden && !name) {
    unlock.err.textContent = "Your name, as the family should see it.";
    return;
  }
  unlock.err.textContent = "";
  unlock.joinGo.disabled = true;
  try {
    signedIn((await joinWithInvite(inviteToken, name)).token);
  } catch (e) {
    unlock.err.textContent = passkeyError(e);
    unlock.joinGo.disabled = false;
  }
});

let chat: Chat | null = null;
function openChat(convo?: string) {
  if (!key) { void requireKey(); return; }
  chat ??= new Chat(key, document.title);
  void chat.show(convo);
}
$("openChat").addEventListener("click", () => openChat());

/** Unread messages, on the menu: looked at now and then, and when the app comes back. */
async function unreadChat() {
  const item = $("openChat");
  if (!isSession(key) || item.hidden) return;
  try {
    const r = await fetch("/api/hub/chat", { headers: authHeaders(key) });
    if (!r.ok) return;
    const { convos } = (await r.json()) as { convos: { unread: number }[] };
    const n = convos.reduce((t, c) => t + c.unread, 0);
    item.textContent = n ? `Messages (${n})` : "Messages";
    $("menuBtn").classList.toggle("dot", n > 0);
  } catch {
    // Next time.
  }
}
setInterval(() => void unreadChat(), 60_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void unreadChat();
});

let family: Family | null = null;
function openFamily() {
  if (!key) { void requireKey(); return; }
  family ??= new Family(key, (t) => void signedIn(t), () => void pairHere(), () => void whoAmI());
  void family.show();
}
$("openFamily").addEventListener("click", openFamily);

let devices: Devices | null = null;
let memory: Memory | null = null;
let settings: Settings | null = null;
let stage: Stage | null = null;
/** Settings, at one section when given: a skill's pill in the chat opens Skills, a component's Components. */
function openSettings(section?: string) {
  if (!key) { requireKey(); return; }
  settings ??= new Settings(key);
  void settings.show(section);
}
$("openSettings").addEventListener("click", () => openSettings());

$("openMemory").addEventListener("click", () => {
  if (!key) { requireKey(); return; }
  memory ??= new Memory(key);
  void memory.show();
});
/** Memory → Specialties, with a job's way of doing it in its form, or a card's being changed. */
function openWays(ways: { job: string } | { draft: WayDraft }) {
  if (!key) { requireKey(); return; }
  memory ??= new Memory(key);
  jobs?.hide();
  void memory.show(ways);
}
document.addEventListener("jarvis:way", (e) => openWays({ draft: (e as CustomEvent<WayDraft>).detail }));

let jobs: Jobs | null = null;
/** Jobs, with one of them opened out when a job's pill in the conversation was pressed. */
function openJob(id?: string) {
  if (!key) { requireKey(); return; }
  jobs ??= new Jobs(key, jobsSeen, (job) => openWays({ job }));
  void jobs.show(id);
}
$("openJobs").addEventListener("click", () => openJob());

let browser: Browser | null = null;
function openBrowser() {
  if (!key) { requireKey(); return; }
  browser ??= new Browser(key);
  browser.show();
}
$("openBrowser").addEventListener("click", openBrowser);
/** The browser handed over in the conversation (the browser_show tool): its screen as a card, live, on this screen only. */
function browserShown(payload: Record<string, unknown>): boolean {
  if (payload.kind !== "browser") return false;
  if (key) showCard(browserCard(key, openBrowser));
  return true;
}

let search: Search | null = null;
/** A message found by Search, shown where it is in the chat; false when this screen does not have it. */
function showSaid(id: string): boolean {
  const row = els.transcript.querySelector<HTMLElement>(`[data-said="${CSS.escape(id)}"]`);
  if (!row) return false;
  showTab("chat");
  row.scrollIntoView({ block: "center" });
  row.classList.remove("flash");
  void row.offsetWidth;
  row.classList.add("flash");
  return true;
}
$("openSearch").addEventListener("click", () => {
  if (!key) return requireKey();
  (search ??= new Search(key, { message: showSaid, routine: openRoutine, job: openJob })).show();
});

let routines: Routines | null = null;
/** Routines, with one of them in view when a routine's pill in the conversation was pressed. */
function openRoutine(id?: string) {
  if (!key) { requireKey(); return; }
  routines ??= new Routines(key);
  void routines.show(id);
}
$("openRoutines").addEventListener("click", () => openRoutine());

$("openDevices").addEventListener("click", () => {
  if (!key) { requireKey(); return; }
  devices ??= new Devices(key);
  void devices.show();
});

// Needs no key: it changes nothing but this screen.
let theme: ThemePanel | null = null;
$("openTheme").addEventListener("click", () => (theme ??= new ThemePanel()).show());

/* ---------- two ways to talk ----------------------------------------------- */
/*
 * Live: GPT-Live, a real conversation, $0.05 for every minute it is open.
 * Push-to-talk: one question at a time, transcribed, answered by the same
 * router and spoken back — a fraction of a cent a question (ptt.ts). Chosen
 * per screen, and remembered.
 */
type Mode = "live" | "ptt" | "type";
const MODE_KEY = "jarvis.mode";
const asMode = (v: string | null | undefined): Mode => (v === "ptt" || v === "type" ? v : "live");
let mode: Mode = (() => {
  try {
    return asMode(localStorage.getItem(MODE_KEY));
  } catch {
    return "live";
  }
})();
/** How the Jarvis tab talks, kept apart from the tab: back from Chat, push-to-talk never turns into Live, which bills. */
const VOICE_KEY = "jarvis.voiceMode";
let voice: Mode = mode !== "type" ? mode : (() => {
  try {
    return localStorage.getItem(VOICE_KEY) === "ptt" ? "ptt" : "live";
  } catch {
    return "live";
  }
})();
let ptt: PushToTalk | null = null;

function pushToTalk(): PushToTalk {
  return (ptt ??= new PushToTalk(key, levels, {
    status,
    heard: (text) => {
      endRows();
      append("you", text);
      // Whole as heard: kept now, before any page its answer makes is kept apart.
      endRow("you");
      history.add("user", text);
    },
    answered: (text, ok) => {
      append("jarvis", text);
      if (!ok) current.jarvis = undefined; // what went wrong is not kept
      endRows();
      history.add("assistant", text);
      if (!ok) errorFlash = 1;
    },
    display: (payload) => {
      if (!key || browserShown(payload)) return;
      voicePages.seen(payload);
      stage ??= new Stage(key);
      void stage.show(payload as unknown as DisplayPayload);
    },
    // Done: a page no answer took (it failed, or was stopped) gets its own card.
    thinking: (on) => {
      thinking = on;
      if (!on) voicePages.flush();
    },
    history: () => history.snapshot(),
    tool: (name, phase) => panelTool(name, phase),
    dictated: (text) => insertTyped(text),
    drafted: showDraft,
    address: showAddress,
  }));
}

function setMode(m: Mode) {
  // Out of Chat, dictation would write into a box no one can see: put down.
  if (m !== "type" && ptt?.dictatingNow) ptt.stop();
  mode = m;
  if (m !== "type") voice = m;
  try {
    localStorage.setItem(MODE_KEY, m);
    localStorage.setItem(VOICE_KEY, voice);
  } catch {
    // private mode: this screen forgets, which is harmless
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>("#modes button")) {
    b.classList.toggle("on", b.dataset.mode === m);
    b.setAttribute("aria-pressed", String(b.dataset.mode === m));
  }
  document.body.classList.toggle("typing", m === "type");
  markTabs();
  // Switching away from a live session ends it: it is the thing that bills.
  if (m !== "live" && (session || userWantsSession)) void toggle();
  if (m === "type") {
    ptt?.stop();
    status("");
    // A keyboard only where one is not a screen-full of glass: the car's says its pointer is fine, but it is glass too.
    if (!matchMedia("(pointer: coarse)").matches && !inCar()) typed.focus();
  } else if (m === "ptt") {
    status(key ? "tap and ask" : "");
  } else {
    ptt?.stop();
    status(key ? "tap to start" : "");
  }
}

for (const b of document.querySelectorAll<HTMLButtonElement>("#modes button")) {
  b.addEventListener("click", () => setMode(asMode(b.dataset.mode)));
}
/** The tab in use: Home over the mode, else Chat while typing, else Jarvis. */
function markTabs() {
  const on = document.body.classList.contains("home") ? "home" : mode === "type" ? "chat" : "jarvis";
  for (const b of document.querySelectorAll<HTMLButtonElement>("#tabs button")) b.setAttribute("aria-pressed", String(b.dataset.tab === on));
}
// Jarvis talks, in the way last chosen on this screen; Chat types; Home is this person's panels (ui/Home.ts).
let home: Home | null = null;
function showTab(tab: string | undefined) {
  document.body.classList.toggle("home", tab === "home");
  if (tab === "home") (home ??= new Home(key, chatWith)).show();
  else home?.hide();
  if ((tab === "chat") !== (mode === "type")) setMode(tab === "chat" ? "type" : voice);
  else markTabs();
}
for (const b of document.querySelectorAll<HTMLButtonElement>("#tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));

/** Chat, with words typed in its box to finish: a panel's Reply (ui/Home.ts). */
/** What chatWith last put in the box: still there untouched, it gives way to the next rather than piling up. */
let offered = "";
function chatWith(text: string) {
  showTab("chat");
  // Anything already being written stays, the new words after it.
  let draft = typed.value.trimEnd();
  if (offered && draft.endsWith(offered)) draft = draft.slice(0, -offered.length).trimEnd();
  typed.value = draft && text ? `${draft}\n${text}` : draft || text;
  offered = text.trimEnd();
  fitTyped();
  typed.focus();
  typed.setSelectionRange(typed.value.length, typed.value.length);
}

/** panel_set or panel_remove under way for a question asked here, any way: Home shows a card in the making, then reads its panels again (ui/Home.ts). */
function panelTool(name: string, phase: string) {
  if (name === "panel_set") home?.building(phase === "start");
  else if (name === "panel_remove" && phase !== "start") home?.building(false);
}

els.orb.addEventListener("click", () => {
  if (mode === "live") return void toggle();
  // Typing too: the orb still takes one spoken question, answered aloud.
  if (!key) return requireKey();
  const p = pushToTalk();
  p.setKey(key);
  void p.press();
});
// The desktop app's talk shortcut (desktop.ts): Chat in front, then as the orb's click.
desktop?.onTalk(() => {
  showTab("chat");
  els.orb.click();
});
// Linking this computer, when the desktop app asks (computerLink.ts).
linkComputers(() => key);
/* ---------- typing ------------------------------------------------------ */
/*
 * The conversation so far goes to the router as text and the answer comes
 * back as text (chat.ts) — no speech either way. It shares the history with
 * the voice modes, so a typed question can be followed by a spoken one.
 */
const typebar = $<HTMLFormElement>("typebar");
const typed = $<HTMLTextAreaElement>("typed");
const sendBtn = $<HTMLButtonElement>("send");
// Photos and files to ask about (attach.ts), and the answer a question replies to (reply.ts), shown above the box.
const tray = $("tray");
const attachments = new Attachments(tray, $<HTMLButtonElement>("attach"), $("attachMenu"), $<HTMLInputElement>("attachInput"), (t) => status(t, true));
const reply = new Reply(tray, typed);
// Files dropped while Jarvis or Home is in front: Chat comes forward, where attach.ts takes them.
document.addEventListener("drop", (e) => e.dataTransfer?.types.includes("Files") && showTab("chat"));
// Shared from another app (share.ts): into Chat's box and tray, never sent.
if (key) void takeShared().then((shared) => {
  if (!shared) return;
  chatWith(shared.text);
  void attachments.add(shared.files);
  if (shared.tooBig.length) status(`${shared.tooBig.join(", ")}: too big to share into Jarvis.`, true);
});
// The chat makes room for the tray, however many rows it holds (--tray, index.html), the newest message kept in view.
new ResizeObserver(() => {
  const t = els.transcript;
  const atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
  document.body.style.setProperty("--tray", tray.hidden ? "0px" : `${tray.offsetHeight + 8}px`);
  if (atEnd) t.scrollTop = t.scrollHeight;
}).observe(tray);
const readAloudBtn = $<HTMLButtonElement>("readAloud");
const READ_KEY = "jarvis.readReplies";
let readAloud = (() => {
  try {
    return localStorage.getItem(READ_KEY) === "1";
  } catch {
    return false;
  }
})();
function showReadAloud() {
  readAloudBtn.setAttribute("aria-pressed", String(readAloud));
  readAloudBtn.title = readAloud ? "Replies are read aloud" : "Read replies aloud";
}
showReadAloud();
// The orb's spoken question, from the message box: the orb is small here.
// Dictation: the box's mic writes what is said into the box, to read over before sending (ptt.ts). Asking aloud stays the orb's, top left in Chat.
$("askAloud").addEventListener("click", () => {
  if (!key) return requireKey();
  const p = pushToTalk();
  p.setKey(key);
  void p.dictate();
});
readAloudBtn.addEventListener("click", () => {
  readAloud = !readAloud;
  try {
    localStorage.setItem(READ_KEY, readAloud ? "1" : "0");
  } catch {
    // remembered for this page only
  }
  showReadAloud();
});

/** The chat emptied: cleared here or on another screen of yours (conversation.ts), or its person put aside. */
function forgetChat() {
  current = {};
  voicePages.clear();
  els.transcript.replaceChildren();
  history.clear();
  reply.clear();
}
arm($<HTMLButtonElement>("clearChat"), "Clear the screen?", () =>
  clearKept(key).then(forgetChat, (e) => status(`not cleared: ${e instanceof Error ? e.message : String(e)}`, true)));

/** A card in a row of its own, in the thread above what is still working. */
function showCard(card: HTMLElement): HTMLElement {
  const row = document.createElement("div");
  row.className = "row jarvis";
  row.appendChild(card);
  els.transcript.insertBefore(row, els.transcript.querySelector(".row.working"));
  els.transcript.scrollTop = els.transcript.scrollHeight;
  return row;
}
/** A page no answer took (madePages.ts): its card, kept as an entry of its own, so it can be opened again. */
function pageApart(p: Page) {
  if (!key) return;
  const row = showCard(pageCard(key, p));
  row.dataset.said = saidId();
  keep(key, { id: row.dataset.said, role: "assistant", text: p.title, page: p });
}
/** A mail held for the person's tap (Draft first). */
function showDraft(d: Draft) {
  if (key) showCard(draftCard(key, d));
}
/** A skill's bot's own address to make, on this screen only: never kept, so never on another (botAddress.ts). */
function showAddress(s: Addressee) {
  if (key) showCard(addressCard(key, s));
}

let reader: Reader | null = null;
/** A finished row of its own, its markdown drawn, a document as a card to open (ui/rich.ts), and the pages it cited. */
function addRow(who: "you" | "jarvis", text: string, cls = "", links?: { url: string; title: string }[], page?: { id: string; title: string }) {
  endRows();
  const el = document.createElement("div");
  el.className = `row ${who}${cls ? ` ${cls}` : ""}`;
  const w = document.createElement("span");
  w.className = "who";
  w.textContent = who === "you" ? "You" : "Jarvis";
  el.appendChild(w);
  // Replied to only where a reply is offered (below): never a skill's words, read whole.
  const body = who === "jarvis" ? answerBody(text, (doc) => (reader ??= new Reader()).show(doc, () => !cls && reply.quote(el, text))) : Object.assign(document.createElement("span"), { className: "txt", textContent: text });
  if (links?.length) body.appendChild(linkCards(links));
  if (page && key) body.appendChild(pageCard(key, page));
  el.appendChild(body);
  if (who === "jarvis" && !cls) reply.offer(el, text);
  els.transcript.appendChild(el);
  els.transcript.scrollTop = els.transcript.scrollHeight;
  return el;
}

let typedAbort: AbortController | null = null;
async function sendTyped() {
  const text = typed.value.trim();
  if ((!text && !attachments.list.length) || typedAbort) return;
  /** The pages this question made, for their cards. */
  const pages = new MadePages(pageApart);
  if (!key) return requireKey();
  const to = reply.take();
  const attached: Attached[] = attachments.take();
  typed.value = "";
  fitTyped();
  const row = addRow("you", text);
  if (attached.length) row.insertBefore(Attachments.shown(attached), row.querySelector(".txt"));
  if (to) Reply.hook(row, to.row);
  pin(els.transcript, row);
  const files = attached.map((a) => a.name);
  row.dataset.said = saidId();
  keep(key, { id: row.dataset.said, role: "user", text, files, replyTo: to?.row.dataset.said });
  history.add("user", asked(to, text, files));
  typedAbort = new AbortController();
  sendBtn.disabled = true;
  thinking = true;
  const work = working(els.transcript);
  await askTyped(key, history.snapshot(), {
    // It reached Jarvis (Hark shows the same): said once, under the question.
    opened: () => row.appendChild(Object.assign(document.createElement("small"), { className: "seen", textContent: "Read" })),
    tool: (ev) => {
      work.tool(ev);
      panelTool(ev.name, ev.phase);
    },
    progress: (t, call) => work.note(t, call),
    drafted: showDraft,
    address: showAddress,
    // Handed to a background job: its pill at once, which the result takes when it comes (fromRoutine.ts).
    job: (j) => {
      els.transcript.insertBefore(jobStarted(j, openJob, key), els.transcript.querySelector(".row.working"));
      els.transcript.scrollTop = els.transcript.scrollHeight;
    },
    display: (payload) => {
      if (browserShown(payload)) return;
      // A page Jarvis made goes under the answer, as a card to open (pageCard.ts), not on the stage.
      if (pages.seen(payload)) return;
      stage ??= new Stage(key);
      void stage.show(payload as unknown as DisplayPayload);
    },
    // A limit, as Hark shows one: a notice in the thread, not a failure in red.
    limit: (text) => void addRow("jarvis", text, "limit"),
    answer: (reply, ok, limit, links) => {
      work.stop();
      // A failed answer is not kept, so its page's card goes apart, where it is.
      if (!ok) pages.flush();
      const page = pages.take();
      const said = addRow("jarvis", reply, ok ? "" : limit ? "bad limit" : "bad", ok ? links : undefined, page);
      // What went wrong is not kept, nor told to the model again later.
      if (ok) {
        said.dataset.said = saidId();
        keep(key, { id: said.dataset.said, role: "assistant", text: reply, ...(links?.length ? { links } : {}), ...(page ? { page } : {}) });
      }
      history.add("assistant", reply);
      if (!ok) errorFlash = 1;
      if (ok && readAloud) void speakText(key, reply);
    },
  }, typedAbort.signal, attached);
  // Stopped with Escape, no answer comes to take its place, nor its page.
  pages.flush();
  work.stop();
  typedAbort = null;
  sendBtn.disabled = false;
  thinking = false;
  if (mode === "type") status("");
}

/** Dictated words (ptt.ts dictate), put where the cursor is, never sent. */
function insertTyped(text: string) {
  const at = typed.selectionStart ?? typed.value.length;
  const before = typed.value.slice(0, at);
  typed.setRangeText((before && !/\s$/.test(before) ? " " : "") + text, at, typed.selectionEnd ?? at, "end");
  fitTyped();
  if (!matchMedia("(pointer: coarse)").matches && !inCar()) typed.focus();
}

/** The box grows with what is typed, up to a limit. */
function fitTyped() {
  typed.style.height = "auto";
  typed.style.height = `${Math.min(typed.scrollHeight, innerHeight * 0.3)}px`;
}
typed.addEventListener("input", fitTyped);
// Enter sends; Shift+Enter is a new line. Escape stops a question in flight.
typed.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void sendTyped();
  } else if (e.key === "Escape" && typedAbort) {
    typedAbort.abort();
  }
});
typebar.addEventListener("submit", (e) => {
  e.preventDefault();
  void sendTyped();
});

// The on-screen keyboard, the car's among them (keyboard.ts).
watchKeyboard();
// Once the keyboard is up, the newest message should be in view above it.
typed.addEventListener("focus", () => {
  setTimeout(() => {
    keyboardSpace();
    els.transcript.scrollTop = els.transcript.scrollHeight;
  }, 350);
});
// Likewise when a picture opens above the chat, or its first frame arrives and
// takes more room — unless you had scrolled up to read. Judged against the
// height before it shrank: a scroll event in the same frame already sees the
// new one, and takes the lost room for scrolling up.
let chatH = 0;
new ResizeObserver(() => {
  const t = els.transcript;
  const shrunk = chatH - t.clientHeight;
  chatH = t.clientHeight;
  if (shrunk > 0 && t.scrollHeight - t.scrollTop - t.clientHeight - shrunk < 40) t.scrollTop = t.scrollHeight;
}).observe(els.transcript);

/*
 * Who this screen is: the family's name for its assistant in the title, and
 * only the menu items this person may use. The server enforces the same; this
 * only spares someone a panel that would refuse them.
 */
async function whoAmI() {
  if (!key) return;
  try {
    const res = await fetch("/api/hub/me", { headers: authHeaders(key) });
    if (!res.ok) return;
    const me = (await res.json()) as {
      space: { agentName: string } | null;
      role: string;
      scopes: string[];
      user: { id: string; name: string } | null;
      hasPin: boolean;
      locked: boolean;
      live?: boolean;
      browser?: boolean;
      workshop?: boolean;
    };
    if (me.space?.agentName) document.title = me.space.agentName;
    // No OpenAI key, only the ChatGPT plan: no Live voice; push-to-talk answers on the plan.
    if (me.live === false) {
      document.querySelector<HTMLElement>('#modes button[data-mode="live"]')?.setAttribute("hidden", "");
      if (voice === "live") voice = "ptt";
      if (mode === "live") setMode("ptt");
    }
    if (me.user) keepPerson({ id: me.user.id, name: me.user.name, hasPin: me.hasPin, token: key });
    // Put aside on this screen (a shared one, left idle): choose who is using it.
    if (me.locked) {
      await putAside();
      return showPeople();
    }
    // On a screen several people share, the title says whose Jarvis this is now.
    const shared = loadPeople().length > 1;
    const first = me.user?.name.split(/\s+/)[0] ?? "";
    const title = $("title");
    title.textContent = ((me.space?.agentName ?? "Jarvis") + (shared && first ? ` · ${first}` : "")).toUpperCase();
    title.classList.toggle("switchable", isSession(key));
    // The menu is behind your initial, as Hark's is behind your picture; a person outline without one.
    $("menuBtn").textContent = $("hubAvatar").textContent = ([...first][0] ?? "").toUpperCase();
    $("hubName").textContent = me.user?.name ?? me.space?.agentName ?? "Jarvis";
    const may = (need: string) => me.role === "admin" || me.scopes.includes("*") || (need !== "admin" && me.scopes.includes(need));
    for (const b of document.querySelectorAll<HTMLElement>("#topbtns [data-need], #tabs [data-need]")) b.hidden = !may(b.dataset.need!);
    // The family's chat is for people in a family.
    $("openChat").hidden = !me.space || !isSession(key) || !may("chat");
    // The browser, where one is set up and theirs to use (routes/hub.ts).
    $("openBrowser").hidden = !me.browser;
    attachments.any = me.workshop === true;
    void unreadChat();
  } catch {
    // Offline: the menu stays as it is.
  }
}
void whoAmI();
$("title").addEventListener("click", () => {
  if (isSession(key)) showPeople();
});

/*
 * A shared screen left alone: after half an hour with nobody touching it, the
 * person in use is put aside if they have a PIN, so whoever sits in the car
 * next cannot carry on as them.
 */
const IDLE_LOCK_MS = 30 * 60_000;
let touchedAt = Date.now();
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => (touchedAt = Date.now()), { capture: true });
setInterval(async () => {
  const people = loadPeople();
  const me = people.find((p) => p.token === key);
  if (people.length < 2 || !me?.hasPin || Date.now() - touchedAt < IDLE_LOCK_MS) return;
  if (session || userWantsSession || ptt?.busy || typedAbort) return;
  if (await lockPerson(key)) {
    await putAside();
    setMenu(false);
    // Closed the way their own close buttons close them: Chat stops asking for messages as the one put aside.
    document.querySelectorAll<HTMLElement>(".panel.open").forEach((el) => {
      el.querySelector<HTMLElement>(".close")?.click();
      el.classList.remove("open");
    });
    showPeople();
  }
}, 60_000);

/*
 * Picking up a new version.
 *
 * A home-screen app on a phone is resumed, not reloaded: iOS keeps the page
 * alive for days, so a deploy went unseen until the app was swiped away. And
 * the car's tab can stay open for a whole drive. So when the app comes back to
 * the front (and every half hour while it stays there), it asks the server for
 * the page it would serve now; if that loads a different build, it reloads —
 * but never in the middle of anything.
 */
const myBuild = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.src ?? "";
let buildCheckedAt = 0;
function busy(): boolean {
  return !!(
    session ||
    userWantsSession ||
    ptt?.busy ||
    typedAbort ||
    typed.value.trim() ||
    pairing ||
    document.querySelector(".panel.open") ||
    // A bot's address shown once: reloaded for a new build, it would be gone before it is copied.
    document.querySelector(".addrcard .addrlines") ||
    !unlock.joinView.hidden ||
    !unlock.pinView.hidden
  );
}
async function freshen() {
  // Only a built app has a build to compare; the dev server's modules do not.
  if (!myBuild || document.visibilityState !== "visible" || Date.now() - buildCheckedAt < 60_000) return;
  buildCheckedAt = Date.now();
  try {
    const page = await (await fetch("/", { cache: "no-store" })).text();
    const m = /<script[^>]*type="module"[^>]*src="([^"]*\/assets\/[^"]+)"/.exec(page);
    if (!m?.[1] || new URL(m[1], location.href).href === myBuild) return;
    if (busy()) {
      buildCheckedAt = 0; // look again at the next chance
      return;
    }
    location.reload();
  } catch {
    // Offline: carry on with what is loaded.
  }
}
document.addEventListener("visibilitychange", () => void freshen());
setInterval(() => void freshen(), 30 * 60_000);

/* ---------- the menu, and focus mode ------------------------------------ */
const menuBtn = $<HTMLButtonElement>("menuBtn");
const menu = $("hub");
function setMenu(open: boolean) {
  menu.classList.toggle("open", open);
  menuBtn.setAttribute("aria-expanded", String(open));
}
menuBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setMenu(!menu.classList.contains("open"));
});
// Choosing an item, its close button, or tapping anywhere else, closes it.
menu.addEventListener("click", (e) => {
  if (e.target === menu || (e.target as HTMLElement).closest("button")) setMenu(false);
});
let peekTimer = 0;
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!menu.contains(t) && t !== menuBtn) setMenu(false);
  // In focus mode, a tap on empty space shows the controls for a few seconds.
  if (!document.body.classList.contains("focus")) return;
  if (t.closest("button, a, input, select, textarea, label, #orbWrap, .panel, #stage, #alerts, #transcript, #logWrap")) return;
  document.body.classList.add("peek");
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => document.body.classList.remove("peek"), 6000);
});

els.toggleLog.addEventListener("click", () => {
  const open = els.logWrap.classList.toggle("open");
  els.toggleLog.textContent = open ? "Hide events" : "Events";
  if (open) {
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.table(Object.fromEntries(top));
  }
});

// A session left open keeps billing at $0.05/min, so never rely on the car to
// tear it down. But do not kill it the instant the page hides either — the car
// can hide the page briefly when the driver touches another control, and an
// instant kill would end the conversation with no way back. Hold it for a
// grace period and cancel if the page comes back.
const HIDDEN_GRACE_MS = 60_000;
let hiddenTimer = 0;

/*
 * Silence costs the same as conversation.
 *
 * A Live session bills $0.05 a minute from the moment it opens, and nothing
 * else in this app is close — the router that does the actual work rounds to
 * zero. So a quiet session is let go; quiet.ts says when.
 */
let idleTimer = 0;
/** The quiet spell a driver just starting to speak was given a few seconds in. */
let graceFor = -1;
const quietLeft = () => closeIn(performance.now(), { ...quiet, working: thinking });

function armIdle(wait = quietLeft()) {
  clearTimeout(idleTimer);
  const s = session;
  if (!s) return;
  idleTimer = setTimeout(() => {
    // Dropped, replaced or still connecting: the next one arms itself on "live".
    if (session !== s || !s.live) return;
    // Jarvis's voice cannot be measured while the page is hidden; the hidden timer decides.
    if (document.hidden) quiet.heardAt = performance.now();
    // Someone spoke since, or work started: wait out what is left.
    const left = quietLeft();
    if (left > 0) return armIdle(left);
    // Words take a moment to be transcribed: a driver just starting to talk gets a few seconds, once.
    if (graceFor !== quiet.spokeAt && levels.read("user") > 0.08) {
      graceFor = quiet.spokeAt;
      return armIdle(4000);
    }
    userWantsSession = false;
    s.stop(thinking ? `still working after ${WORKING_MS / 60_000} min` : `quiet for ${QUIET_MS / 1000}s`);
    status("tap to start");
  }, wait);
}

addEventListener("pagehide", () => { endRows(); userWantsSession = false; session?.stop("page unloaded"); });

addEventListener("visibilitychange", () => {
  logEvent({ type: "[visibilitychange]", state: document.visibilityState });
  if (document.visibilityState === "hidden") {
    clearTimeout(hiddenTimer);
    hiddenTimer = setTimeout(() => {
      userWantsSession = false;
      clearTimeout(reconnectTimer);
      // History is deliberately kept: tapping the orb again resumes
      // the conversation rather than starting from nothing.
      session?.stop(`hidden for ${HIDDEN_GRACE_MS / 1000}s`);
    }, HIDDEN_GRACE_MS);
  } else {
    clearTimeout(hiddenTimer);
  }
});

/* ---------- debug handle ------------------------------------------------ */
// The Tesla browser has no devtools, so the only way to poke at a live session
// from the car is an affordance the page itself provides. The data-channel
// allowlist set in /api/session still bounds what this can actually send.
declare global {
  interface Window {
    __jarvis: {
      get session(): JarvisSession | null;
      say(text: string, delegationId?: string | null): boolean;
      think(text: string, delegationId?: string | null): boolean;
      send(ev: Record<string, unknown>): boolean;
      history(): { role: string; text: string }[];
      simulateDrop(): void;
      /** Hold an answer as if it had come while the session was down. */
      hold(text: string): void;
      orb(): { tier: number; detail: number } | null;
      orbForce(v: { user?: number; agent?: number; think?: number; error?: number } | null): void;
      speak(text: string): Promise<void>;
      events(): Record<string, number>;
      stop(): void;
    };
  }
}

window.__jarvis = {
  get session() { return session; },
  say: (t, id = null) => session?.commentary(t, id) ?? false,
  think: (t, id = null) => session?.thinking(t, id) ?? false,
  send: (ev) => session?.send(ev) ?? false,
  events: () => Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1])),
  stop: () => { userWantsSession = false; session?.stop("debug stop"); },
  simulateDrop: () => session?.simulateDrop(),
  hold: (text: string) => {
    heldAnswer = text;
    status("answer ready — tap to hear");
  },
  orb: () => orb?.quality ?? null,
  orbForce: (v: { user?: number; agent?: number; think?: number; error?: number } | null) => {
    orbOverride = v;
  },
  speak: (text: string) => session?.injectSpeech(text, key) ?? Promise.resolve(),
  history: () => history.snapshot(),
};

if (key && !inviteToken) {
  setMode(mode);
} else {
  status("");
  void requireKey();
}

/*
 * Installable on a phone.
 *
 * The worker caches the shell and never /api/*, because everything this app says
 * is live state — what the car is doing, what a camera sees — and a cached answer
 * to any of that is a wrong answer. Registration failing is not fatal: the app
 * works exactly as before, it just cannot be added to a home screen.
 */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((e) => {
      console.warn("[pwa] service worker did not register:", e);
    });
  });
}
