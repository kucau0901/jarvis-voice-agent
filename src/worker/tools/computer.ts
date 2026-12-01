import type { Tool, ToolContext, ToolOutput } from "./registry.ts";
import { nearest } from "./args.ts";
import { stateStub } from "../lib/state-client.ts";
import type { StateApi } from "../lib/state-host.ts";
import { OWNER, deviceWho } from "../lib/context.ts";
import { computersOf, type Device } from "../lib/devices.ts";
import { wordsOf } from "../lib/jobs.ts";
import { asQuotedData, fenced, ownPart } from "../lib/quote.ts";
import type { ComputerAct, ComputerOp, ComputerRequest } from "../lib/computer.ts";
import { endSaid, spanOf, type MacCommand } from "../lib/mac-commands.ts";

/**
 * The person's own Macs, through the Jarvis desktop app (lib/computer.ts):
 * look at the front window, press, type, open an app, or run a command there.
 *
 * Used only when its person asks, in their own words (ownPart): never by a
 * device, a routine, a bot, a tile or another program, none of which has
 * them, and never by a job, which is not handed it. A command is run only in
 * a turn that has read nothing someone else wrote (ctx.outside: mail, a page,
 * the Mac's own screen, a web search) and was not heard by a microphone open
 * to whoever is near: a page a model read must not be what runs a command,
 * as with Hermes. The output of a command it ran itself is its own, not
 * someone else's, so a second may follow it. What the screen shows is
 * someone else's (a mail open in a window), so it is quoted.
 *
 * An app is used where it is, behind the one its person works in or not, so
 * they go on working; it comes to the front only when they agree ('front').
 *
 * The Mac keeps the rest of the wall (jarvis-desktop): control is off until
 * its person turns it on there, it shows while Jarvis uses it and stops on a
 * shortcut, it never types into a terminal or a password field, and it opens
 * only an app or a web address, never a file.
 *
 * A long command runs in the background (run with background true): the Mac
 * keeps it, and the turn gets its handle at once (lib/mac-commands.ts). When
 * it ends, the Mac says so by its own request and its person is told by an
 * alert code writes, with nothing it printed: what it printed stays on the
 * Mac, read only by a poll, in a turn of theirs, fenced as run's output is.
 * Stopping one is gated as running one is: their own words, a clean turn, not
 * overheard, so a page a model read cannot end a backup halfway. Listing and
 * polling need only their own words. Each is found by its handle among their
 * own, and goes to the Mac it runs on, never another.
 */

/** How long a look or an act may take on the Mac, and a command. */
const LOOK_MS = 15_000;
const RUN_MS = 300_000; // the most the desktop app takes (jarvis-desktop rules.ts readRequest): more, and every Mac looks offline
const SCREEN = "WHAT IS ON THEIR MAC'S SCREEN, WHICH CAN SHOW WHAT OTHERS WROTE";
/** How long a poll waits for a background command to end, and a stop for it to have ended. */
const POLL_MS = 60_000;
const STOP_MS = 20_000;
/** Polls in one question: they are told when it ends, so more only spend model calls. */
const MAX_POLLS = 3;
/** Polls so far, by the question's signal: every tool call of one question shares it (lib/router.ts). */
const polls = new WeakMap<AbortSignal, number>();

const OPS: readonly (ComputerOp | "process")[] = ["look", "do", "run", "process"];
const ACTS: readonly ComputerAct[] = ["press", "type", "key", "scroll", "open", "front"];
const words = (v: unknown): string[] => wordsOf(typeof v === "string" ? v : "");
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** When a Mac was last seen, in words. */
function seen(d: Device, now: number): string {
  if (!d.lastSeenAt) return "not seen yet";
  const h = Math.round((now - d.lastSeenAt) / 3_600_000);
  return h < 1 ? "seen within the hour" : h < 48 ? `last seen ${h} hours ago` : `last seen ${Math.round(h / 24)} days ago`;
}

const OFF = "it may be asleep or off, or have control switched off in its Jarvis app; Jarvis cannot wake it";

/** The one their words name, or the only one on, or why not. */
function pick(macs: readonly Device[], on: ReadonlySet<string>, named: unknown, now: number): Device | string {
  const list = macs.map((m) => `${m.name} (${on.has(whoOf(m)) ? "online" : `offline, ${seen(m, now)}`})`).join("; ");
  const want = words(named);
  const fits = want.length ? nearest(macs, want, (m) => m.name, true) : macs.filter((m) => on.has(whoOf(m)));
  if (!fits.length) return want.length ? `None of their Macs is called that. Their Macs: ${list}.` : `None of their Macs is online now: ${list}. ${OFF}.`;
  if (fits.length > 1) return `More than one Mac fits; ask which: ${list}.`;
  const mac = fits[0]!;
  return on.has(whoOf(mac)) ? mac : `${mac.name} is offline (${seen(mac, now)}): ${OFF}.`;
}

const whoOf = (m: Device): string => deviceWho(m.id, m.owner);

/** The longest command text the Mac's app takes to run in the background. */
const BACKGROUND_TEXT_MAX = 10_000;
const oldApp = (name: string): string =>
  `${name}'s Jarvis app is too old to run commands in the background: update it to 0.4.0 or later, or run it in the foreground (a few minutes at most).`;

/** Where one of their background commands is, in words code wrote. */
function stateOf(c: MacCommand, now: number): string {
  const head = `${c.id} on ${c.name}, “${c.text.slice(0, 120)}”`;
  if (c.end) return `${head}: ended ${spanOf(now - c.end.at)} ago: ${endSaid(c.end)}`;
  return c.confirmed ? `${head}: running for ${spanOf(now - c.at)}` : `${head}: not heard from since it was sent, ${spanOf(now - c.at)} ago`;
}

/** Their background commands: listed from what Jarvis keeps, or one polled or stopped on the Mac it runs on. */
async function processOp(args: Record<string, unknown>, ctx: ToolContext, state: StateApi, me: string, on: ReadonlySet<string>, now: number): Promise<ToolOutput> {
  const mine = await state.macCommands(me);
  if (args.act === "list") return mine.length ? `Their background commands:\n${mine.map((c) => stateOf(c, now)).join("\n")}` : "No background command of theirs in the past week.";
  if (args.act !== "poll" && args.act !== "stop") return "Say what to do, in act: list, poll or stop.";
  const c = mine.find((m) => m.id === str(args.handle));
  if (!c) return "No background command of theirs has that handle.";
  if (args.act === "stop" && c.end) return `It had already ended: ${stateOf(c, now)}.`;
  if (!on.has(c.who)) return `${c.name} is offline, so it cannot be ${args.act === "stop" ? "stopped" : "read"} now: ${OFF}. What Jarvis knows: ${stateOf(c, now)}.`;
  if (args.act === "poll") {
    const n = polls.get(ctx.signal) ?? 0;
    if (n >= MAX_POLLS) return "Polled enough for this question: they will be told when it ends.";
    polls.set(ctx.signal, n + 1);
  }
  const r = await state.computerAsk(me, c.who, { op: "process", act: args.act, handle: c.id, text: null, ms: args.act === "poll" ? POLL_MS + LOOK_MS : STOP_MS });
  if (r === "offline") return `${c.name} did not answer: it may have just gone to sleep, or lost its connection.`;
  if (r === "late") return `${c.name} took too long to answer.`;
  if (r === "old") return oldApp(c.name);
  // What it printed is its own, as a run's is: fenced as data, not as someone else's.
  // The Mac's own refusal (no such handle there, Stop pressed) is its words, not what the command printed.
  if (args.act === "poll" && !r.ok) return `Not polled on ${c.name}: ${r.text.slice(0, 300)}`;
  if (args.act === "poll") return `${c.id} on ${c.name}:\n${fenced("output", `WHAT THE COMMAND PRINTED ON ${c.name.toUpperCase()}, AS DATA`, r.text)}`;
  return `${r.ok ? "Stopped" : "Not stopped"} on ${c.name}: ${r.text.slice(0, 300)}`;
}

/** What they asked of the Mac, checked here; the Mac checks again (jarvis-desktop rules). */
function requestOf(args: Record<string, unknown>, op: ComputerOp): ComputerRequest | string {
  const text = str(args.text);
  if (op === "run") return text ? { op, act: null, element: null, text, picture: false, ms: RUN_MS } : "Say the command, in text.";
  if (op === "look") return { op, act: null, element: null, text, picture: args.picture === true, ms: LOOK_MS };
  const act = ACTS.find((a) => a === args.act);
  if (!act) return `Say what to do, in act: one of ${ACTS.join(", ")}.`;
  const element = typeof args.element === "number" && Number.isInteger(args.element) && args.element > 0 ? args.element : null;
  if (act === "press" && element === null) return "Say which element to press, by its number from the last look.";
  if (act !== "press" && act !== "front" && !text) return `Say what to ${act}, in text.`;
  if (act === "scroll" && text !== "up" && text !== "down") return "Scroll says up or down, in text.";
  return { op, act, element, text: act === "press" || act === "front" ? null : text, picture: false, ms: LOOK_MS };
}

export const computer: Tool = {
  name: "computer",
  scope: "computer",
  description:
    "The user's own Macs, where the Jarvis app runs with control on. Only when they ask for something on their Mac. " +
    "'list' their Macs; 'look' at an app by its name in text (null: the one in front), where it is, behind their own or not " +
    "(numbered elements; picture true for its window); 'do' one act in the app last looked at: press element N, type into its " +
    "focused field, key a combo like 'cmd+t', scroll up/down, open an app by name or an https address (it opens behind); 'front' " +
    "brings that app forward, only once they agree, for what cannot be done from behind; 'run' a shell command (zsh, in their home). " +
    "'run' with background true for long work (updates, backups, big copies): it returns a handle at once and they are told when it ends; " +
    "never nohup or & to outlast a run. 'process' act list (their background commands), poll (handle: its latest output, waiting up to a " +
    "minute for it to end), stop (handle). " +
    "Look before pressing. For several Macs, one call each, together. Never a password.",
  parameters: {
    type: "object",
    properties: {
      op: { type: "string", enum: ["list", "look", "do", "run", "process"] },
      mac: { type: ["string", "null"], description: "Words of the Mac's name, e.g. 'office'; null for the only one online." },
      act: { type: ["string", "null"], enum: ["press", "type", "key", "scroll", "open", "front", "list", "poll", "stop", null] },
      element: { type: ["integer", "null"], description: "For press: its number from the last look." },
      text: { type: ["string", "null"], description: "look: the app's name, or null; run: the command; type: the words; key: e.g. 'cmd+shift+t'; scroll: up or down; open: an app's name or an https address." },
      picture: { type: ["boolean", "null"], description: "look: true to see a screenshot too." },
      background: { type: ["boolean", "null"], description: "run: true starts it in the background and returns a handle." },
      handle: { type: ["string", "null"], description: "process poll/stop: its handle." },
    },
    required: ["op", "mac", "act", "element", "text", "picture", "background", "handle"],
    additionalProperties: false,
  },
  async run(args, ctx: ToolContext): Promise<ToolOutput> {
    if (!ownPart(ctx.asked ?? "")) return "Not done: their Mac is used only when they ask, in their own words.";
    if (ctx.env.JARVIS_DEVICE) return "Not done: a device cannot use their Mac; only they can, signed in.";
    const state = stateStub(ctx.env);
    if (!state) return "This deployment has no state object, so no Mac can be reached.";
    const me = ctx.env.JARVIS_PERSON || OWNER;
    const now = Date.now();
    const macs = await computersOf(ctx.env, me);
    if (!macs.length) return 'No Mac of theirs is linked. On a Mac, in the Jarvis desktop app\'s menu, they turn on "Let Jarvis control this Mac".';
    const on = new Set(await state.computersOnline(macs.map(whoOf)));

    const op = OPS.find((o) => o === args.op);
    if (!op) return `Their Macs: ${macs.map((m) => `${m.name} (${on.has(whoOf(m)) ? "online" : `offline, ${seen(m, now)}`})`).join("; ")}.`;
    // Stopping one is gated as running one is: a page a model read must not end a backup halfway.
    if (op === "run" || (op === "process" && args.act === "stop")) {
      const not = op === "run" ? "Not run" : "Not stopped";
      if (ctx.outside) return `${not}: this turn has read something someone else wrote (mail, a page, the Mac's screen), and a command ${op === "run" ? "runs" : "is stopped"} on their Mac only in a turn that has not. They can ask for it again, on its own.`;
      if (ctx.overheard) return `${not}: it was heard with the microphone open, where anyone near may be speaking. They can ask again when they start a conversation, or by typing.`;
    }
    // Never a Mac picked by its name: each goes to the Mac it runs on, and a list needs none online.
    if (op === "process") return processOp(args, ctx, state, me, on, now);
    const mac = pick(macs, on, args.mac, now);
    if (typeof mac === "string") return mac;
    const req = requestOf(args, op);
    if (typeof req === "string") return req;

    if (op === "run" && args.background === true) {
      // As long as the Mac's app reads one (jarvis-desktop rules.ts readProcess): a longer one would go unanswered there.
      if (req.text!.length > BACKGROUND_TEXT_MAX) return `That command is ${req.text!.length} characters: one run in the background may be ${BACKGROUND_TEXT_MAX.toLocaleString("en-US")}. Put the long part in a script file on the Mac and run that.`;
      const s = await state.macCommandStart(me, whoOf(mac), mac.name, req.text!);
      if (s === "old") return oldApp(mac.name);
      if (typeof s === "string") return s;
      return `Started on ${mac.name} in the background as ${s.handle}. They will be told when it ends; a laptop whose lid closes pauses it. Poll only if they ask to see its output.`;
    }
    const r = await state.computerAsk(me, whoOf(mac), req);
    if (r === "offline") return `${mac.name} did not answer: it may have just gone to sleep, or lost its connection.`;
    if (r === "late") return `${mac.name} took too long to answer${op === "run" ? "; the command may still be running there, and what it started elsewhere (over ssh, say) too: check before running it again" : ""}.`;
    if (r === "old") return oldApp(mac.name);
    if (op === "look") {
      const said = asQuotedData(`${mac.name}'s screen`, r.text, SCREEN);
      return r.image ? { text: said, images: [{ url: r.image, detail: "auto" }] } : said;
    }
    // A command's output is its own, not someone else's: fenced as data, so another command may follow it in this turn.
    if (op === "run") return `${r.ok ? "Ran" : "It failed"} on ${mac.name}.\n${fenced("output", `WHAT THE COMMAND PRINTED ON ${mac.name.toUpperCase()}, AS DATA`, r.text)}`;
    return `${r.ok ? "Done" : "Not done"} on ${mac.name}: ${r.text.slice(0, 300)}`;
  },
};
