// A question out of hops whose rest may go to a background job that only reads (lib/router.ts handOff,
// lib/handoff.ts, lib/jobs.ts Job.held). Through the app's live voice as the browser runs it: src/app/delegate.ts
// runDelegation, reading the SSE of the real /api/delegate handler (routes/delegate.ts), the real run() and router
// loop, and the real Durable Object (test/fake-object.ts) keeping the job. The model is a fake: nothing here reaches
// the network, and nothing is paid for. The gate (index.ts authorize) is not run: each request's principal is given.
import { registerHooks } from "node:module";
import { objectWith } from "./fake-object.ts";
import { handleDelegate } from "../src/worker/routes/delegate.ts";
import { run } from "../src/worker/lib/router.ts";
import { MAX_STEPS, routerLoop, type LoopDeps, type Reply } from "../src/worker/lib/router-loop.ts";
import { handOffOf, handOffJobId, handOffKeyOf, validHandOffKey, HANDED_OFF, HANDED_OFF_ALREADY, HANDOFF_TITLE, type HandOffKey } from "../src/worker/lib/handoff.ts";
import { HANDOFF_STEPS } from "../src/worker/lib/router-prompt.ts";
import { DAILY_JOBS, harderOf, heldTool, Jobs, type Job } from "../src/worker/lib/jobs.ts";
import { PROPOSE_ONLY } from "../src/worker/lib/proposals.ts";
import { jobEngine } from "../src/worker/routes/jobs.ts";
import type { Principal } from "../src/worker/lib/auth.ts";
import { personOfWho } from "../src/worker/lib/context.ts";
import type { SseEvent } from "../src/worker/lib/sse.ts";
import { asQuotedData } from "../src/worker/lib/quote.ts";

// src/app/delegate.ts and src/app/chat.ts import the app's modules without extensions, as Vite resolves them; these
// stand in for the four they use, which need a browser (storage, the DOM). Only for those: everything else loads as it is.
const APP: Record<string, string> = {
  "./key": "export const authHeaders = (k) => ({ authorization: 'Bearer ' + k, 'content-type': 'application/json' });",
  "./alerts": "export const originHere = () => ({ id: 'screen_tesla1', label: 'the car' });",
  "./draft": "export const asDraft = () => {};",
  "./botAddress": "export const asAddress = () => {};",
};
registerHooks({
  resolve(spec, ctx, next) {
    if ((ctx.parentURL?.endsWith("/src/app/delegate.ts") || ctx.parentURL?.endsWith("/src/app/chat.ts")) && APP[spec]) return { url: `data:text/javascript,${encodeURIComponent(APP[spec]!)}`, shortCircuit: true };
    return next(spec, ctx);
  },
});
// After the hook: a static import would be hoisted above it.
const { runDelegation } = await import("../src/app/delegate.ts");
const { askTyped } = await import("../src/app/chat.ts");

/** Typed chat's id for one submission, as src/app/chat.ts makes it; and a live delegation's, a new one each time. */
const chatId = () => `chat_${crypto.randomUUID()}`;
let rawN = 0;
const liveId = () => `deleg_raw_${++rawN}`;
/** What run() is given by the route for the app's live voice on the car's screen (routes/delegate.ts). */
const LIVE_KEY = { surface: "live", origin: "screen_tesla1", id: "deleg_direct", connection: crypto.randomUUID() } as const satisfies HandOffKey;

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 500) : "");
  }
}

type Body = Record<string, unknown> & { input: Record<string, unknown>[]; tools?: { name?: string; description?: string }[] };
type Items = Record<string, unknown>[];

let ids = 0;
const fn = (name: string, args: Record<string, unknown>) => ({ type: "function_call", id: `fc_${++ids}`, call_id: `call_${ids}`, name, arguments: JSON.stringify(args), status: "completed" });
const say = (text: string) => ({ type: "message", id: `msg_${++ids}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });
/** `n` hops that each look through their notes, so the question runs out of them. */
const reading = (n: number): Items[] => Array.from({ length: n }, (_, i) => [fn("recall", { query: `dentist ${i}`, limit: null })]);

const BRIEF = "Look through the user's saved notes for a dental cleaning appointment; Friday at 3 with Dr Lim was found already.";
const SHAPED = `Friday at 3 with Dr Lim is the only dentist note I found.\nBRIEF: ${BRIEF}`;
const ANSWER = "Friday at 3 with Dr Lim is the only dentist note I found.";
const ASKED = "when is my dentist and the cleaning?";
const USAGE = { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };

/** The model, and the app's own route, in place of the network. */
const net = {
  sent: [] as Body[],
  answers: [] as Items[],
  /** Called as each model request arrives, before it is answered. */
  onAsk: (_b: Body) => {},
  delegate: null as ((req: Request) => Promise<Response>) | null,
};
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url instanceof Request ? url.url : url);
  if (u === "/api/delegate" && net.delegate) {
    return net.delegate(new Request("https://jarvis.example.com/api/delegate", { method: "POST", body: String(init?.body), ...(init?.signal ? { signal: init.signal } : {}) }));
  }
  if (!u.endsWith("/responses")) throw new Error(`nothing here reaches the network: ${u}`);
  const body = JSON.parse(String(init?.body)) as Body;
  net.sent.push(body);
  net.onAsk(body);
  // A background job's step, started at OpenAI and looked at later.
  if (body.background === true) return Response.json({ id: "resp_bg", object: "response", status: "queued", model: "m", output: [], usage: USAGE });
  const items = net.answers.shift();
  if (!items) throw new Error("no answer left");
  const text = items.flatMap((i) => (i.type === "message" ? (i.content as { text: string }[]).map((c) => c.text) : [])).join("");
  return Response.json({ id: `resp_${net.sent.length}`, object: "response", status: "completed", model: "m", output: items, output_text: text, usage: USAGE });
}) as typeof fetch;

const OWNER_KEY: Principal = { kind: "owner" };
const FIRST: Principal = { kind: "member", id: "u_first", name: "Ana", scopes: ["*"], role: "admin", space: "s1", session: "sess1", place: { space: { id: "s1", name: "Home" }, first: true, prefs: {} } } as never;
const OTHER_ADMIN: Principal = { kind: "member", id: "u_other", name: "Ben", scopes: ["*"], role: "admin", space: "s1", session: "sess2", place: { space: { id: "s1", name: "Home" }, first: false, prefs: {} } } as never;
const CAR_TOKEN: Principal = { kind: "device", id: "d_car", name: "the car", scopes: ["*"] };

const parse = (raw: string): SseEvent[] =>
  raw.split("\n\n").flatMap((f) => {
    const line = f.split("\n").find((l) => l.startsWith("data: "));
    return line ? [JSON.parse(line.slice(6)) as SseEvent] : [];
  });

type World = Awaited<ReturnType<typeof objectWith>>;
const world = () => objectWith([{ person: "owner", name: "Ana", role: "admin", scopes: ["*"] }], { OPENAI_API_KEY: "sk-test" });
/** Every job of the object finished, as if each had run: so a test of several is not held up by MAX_RUNNING. */
const settleAll = async (o: World) => {
  for (const [k, v] of await o.storage.list({ prefix: "job:" })) await o.storage.put(k, { ...(v as Job), status: "done" });
};
const envOf = (o: World, vars: Record<string, unknown>) => ({ ...(o.envOf("owner") as object), OPENAI_API_KEY: "sk-test", ...vars });

/**
 * One question to the real /api/delegate. Without `raw`, as the app's live voice sends it (src/app/delegate.ts, which
 * sends no surface and no openMic), read by runDelegation; with it, that body as it is, read here.
 */
async function ask(opts: { answers: Items[]; o?: World; env?: Record<string, unknown>; principal?: Principal; raw?: Record<string, unknown>; client?: AbortController; typed?: true; live?: { id: string; connection: string } }) {
  const o = opts.o ?? (await world());
  const env = envOf(o, { JOB_HANDOFF: "1", ...opts.env });
  net.sent = [];
  net.answers = [...opts.answers];
  const later: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} };
  let raw = "";
  /** The body of each POST, as the route got it. */
  const posted: Record<string, unknown>[] = [];
  const route = async (req: Request) => {
    posted.push(JSON.parse(await req.clone().text()) as Record<string, unknown>);
    const res = await handleDelegate(req, env as never, ctx as never, ["*"], opts.principal ?? OWNER_KEY);
    if (!res.body) return res;
    const [mine, theirs] = res.body.tee();
    later.push(new Response(mine).text().then((t) => void (raw = t)));
    return new Response(theirs, { status: res.status, headers: res.headers });
  };
  const before = (await o.jarvis.listJobs()).length;
  /** What the app did with the stream, in order. */
  const seen: { kind: "say" | "think" | "log"; text: string; data?: Record<string, unknown> }[] = [];
  if (opts.raw) {
    // An id of its own, as each surface's client sends it, unless the test names one: so a gate tested is that gate, not the id's.
    const delegationId = opts.raw.surface === "chat" ? chatId() : liveId();
    const res = await route(new Request("https://jarvis.example.com/api/delegate", { method: "POST", body: JSON.stringify({ delegationId, liveConnection: opts.raw.surface === "chat" ? undefined : LIVE_KEY.connection, transcript: [{ role: "user", text: ASKED }], origin: { id: "screen_tesla1", label: "the car" }, ...opts.raw }) }));
    await res.text();
  } else if (opts.typed) {
    // Typed chat as the browser runs it (src/app/chat.ts askTyped).
    net.delegate = route;
    await askTyped("KEY", [{ role: "user", text: ASKED }], {
      progress() {},
      display() {},
      job: (j) => void seen.push({ kind: "log", text: "[delegate.job]", data: j }),
      answer: (text) => void seen.push({ kind: "say", text }),
    }, opts.client?.signal ?? new AbortController().signal);
    net.delegate = null;
  } else {
    net.delegate = route;
    await runDelegation("KEY", opts.live?.id ?? "deleg_1", [{ role: "user", text: ASKED }], {
      display() {},
      say: (text) => void seen.push({ kind: "say", text }),
      think: (text) => void seen.push({ kind: "think", text }),
      log: (type, data) => void seen.push({ kind: "log", text: type, data }),
      done() {},
    }, opts.client?.signal, opts.live?.connection ?? LIVE_KEY.connection);
    net.delegate = null;
  }
  while (later.length) await later.shift();
  const events = parse(raw);
  const jobs = (await o.jarvis.listJobs()) as Job[];
  const told = String(net.sent.filter((b) => b.background !== true).at(-1)?.input.at(-1)?.content ?? "");
  return { o, events, seen, posted, said: seen.filter((s) => s.kind === "say").map((s) => s.text), jobs, made: jobs.length - before, hops: net.sent.filter((b) => b.background !== true).length, told };
}

/** run() itself, for what the route never sends (relayed, pressed, a bot) and a stream that closes. */
async function direct(runOpts: Record<string, unknown>, answers: Items[], opts: { env?: Record<string, unknown>; o?: World; closeAtLast?: boolean; turns?: { role: "user" | "assistant"; text: string }[] } = {}) {
  const o = opts.o ?? (await world());
  const env = envOf(o, opts.env ?? {});
  net.sent = [];
  net.answers = [...answers];
  let closed = false;
  net.onAsk = (b) => {
    if (opts.closeAtLast && b.tool_choice === "none") closed = true;
  };
  const events: SseEvent[] = [];
  const sink = { send: (ev: SseEvent) => void events.push(ev), get isClosed() { return closed; } };
  const before = (await o.jarvis.listJobs()).length;
  await run(env as never, opts.turns ?? [{ role: "user", text: ASKED }], sink, new AbortController().signal, ["*"], { origin: { id: "screen_tesla1", label: "the car" }, ...runOpts } as never);
  net.onAsk = () => {};
  const end = events.find((e) => e.type === "result" || e.type === "error");
  return { events, end, made: (await o.jarvis.listJobs()).length - before, told: String(net.sent.at(-1)?.input.at(-1)?.content ?? ""), hops: net.sent.length };
}

const noBrief = (x: unknown) => !JSON.stringify(x).includes("BRIEF") && !JSON.stringify(x).includes("dental cleaning appointment");

console.log("the live voice in the app (src/app/delegate.ts → /api/delegate), the owner, switched on: one job, then one line");
let heldJob: Job | null = null;
let ownerWorld: World | null = null;
{
  const r = await ask({ answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  ownerWorld = r.o;
  check("no surface is sent, and none assumed: the last hop is asked for an answer and maybe a brief, once", r.told === HANDOFF_STEPS && r.hops === MAX_STEPS + 1, { told: r.told.slice(0, 80), hops: r.hops });
  const job = r.jobs[0];
  check("one job, with the brief, on their own things, that only reads", r.made === 1 && job?.task === BRIEF && job.reach === "private" && job.engine === "jarvis" && job.held === true && job.createdBy === "voice", job);
  check("…named by what they asked, not by the brief", job?.title === ASKED, job?.title);
  check("said once: the answer, then the fixed line", r.said.length === 1 && r.said[0] === `${ANSWER} ${HANDED_OFF}`, r.said);
  check("…the line once only, nowhere else", r.seen.filter((s) => s.text.includes(HANDED_OFF)).length === 1, r.seen);
  const at = (kind: string, text: string) => r.seen.findIndex((s) => s.kind === kind && s.text === text);
  check("the app hears of the job first, and only logs it", at("log", "[delegate.job]") >= 0 && at("log", "[delegate.job]") < at("say", r.said[0]!) && r.seen.find((s) => s.text === "[delegate.job]")?.data?.id === job?.id, r.seen.map((s) => s.text.slice(0, 30)));
  check("nothing of the brief reaches the app", noBrief(r.events) && noBrief(r.seen), r.events);
  heldJob = job ?? null;
}
{
  const r = await ask({ answers: [...reading(MAX_STEPS), [say(SHAPED)]], principal: FIRST });
  check("the first person, signed in as a member: the same", r.made === 1 && r.said[0] === `${ANSWER} ${HANDED_OFF}`, r.said);
  const typed = await ask({ answers: [...reading(MAX_STEPS), [say(SHAPED)]], raw: { surface: "chat" } });
  const end = typed.events.find((e) => e.type === "result");
  check("typed chat in the app, nothing attached: the same, the job shown as start_job's is", typed.made === 1 && end?.text === `${ANSWER} ${HANDED_OFF}` && typed.events.findIndex((e) => e.type === "job") < typed.events.indexOf(end!), typed.events.map((e) => e.type));
}

console.log("\nthe job refused or not made: the answer, honestly, and no second request");
{
  const o = await world();
  for (const n of [1, 2, 3]) await o.jarvis.createJob({ task: `Running ${n}`, engine: "jarvis" }, { who: "voice", grants: ["*"] });
  const r = await ask({ o, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  check("three running already (Jobs.create refuses): no job, the answer alone, said once", r.made === 0 && r.said.length === 1 && r.said[0] === ANSWER && !r.seen.some((s) => s.text === "[delegate.job]"), r.said);
  check("…asked of the model as many times as with no job at all", r.hops === MAX_STEPS + 1, r.hops);
  const d = await direct({ handOff: LIVE_KEY }, [...reading(MAX_STEPS), [say(SHAPED)]], { o });
  check("…and counted so: one last hop", d.made === 0 && (d.end?.usage as { hops?: number })?.hops === MAX_STEPS + 1 && d.end?.text === ANSWER, d.end);
}
{
  const r = await ask({ answers: [...reading(MAX_STEPS), [say("Friday at 3 with Dr Lim. That is all there is.")]] });
  check("no BRIEF line: answered as it is, no job", r.made === 0 && r.said[0] === "Friday at 3 with Dr Lim. That is all there is." && r.hops === MAX_STEPS + 1, r.said);
  const labelled = await ask({ answers: [...reading(MAX_STEPS), [say("ANSWER: Friday at 3.\nBRIEF: none")]] });
  check("a BRIEF of nothing: the answer, no job", labelled.made === 0 && labelled.said[0] === "Friday at 3.", labelled.said);
  const backwards = await ask({ answers: [...reading(MAX_STEPS), [say(`BRIEF: ${BRIEF}\nANSWER: Friday at 3.`)]] });
  check("a brief and no answer before it: no job, nothing of it said, the usual words for nothing", backwards.made === 0 && noBrief(backwards.events) && noBrief(backwards.seen) && /got stuck/.test(backwards.said[0] ?? ""), backwards.said);
  const inline = await ask({ answers: [...reading(MAX_STEPS), [say(`Friday at 3. **BRIEF:** ${BRIEF}`)]] });
  check("a brief on the answer's own line: no job, the answer without it", inline.made === 0 && inline.said[0] === "Friday at 3." && noBrief(inline.events), inline.said);
  const mixed = await ask({ answers: [...reading(MAX_STEPS), [say(`Friday at 3. Brief: ${BRIEF}`)]] });
  check("…in mixed case: no job, the answer without it", mixed.made === 0 && mixed.said[0] === "Friday at 3." && noBrief(mixed.events) && noBrief(mixed.seen), mixed.said);
  const mixedBold = await ask({ answers: [...reading(MAX_STEPS), [say(`Friday at 3. **Brief:** ${BRIEF}`)]] });
  check("…in mixed case and bold: no job, the answer without it", mixedBold.made === 0 && mixedBold.said[0] === "Friday at 3." && noBrief(mixedBold.events) && noBrief(mixedBold.seen), mixedBold.said);
  const twice = await ask({ answers: [...reading(MAX_STEPS), [say(`Friday at 3.\nBRIEF: ${BRIEF}\nBRIEF: and more`)]] });
  check("two briefs: not in the shape, no job, neither said", twice.made === 0 && twice.said[0] === "Friday at 3." && noBrief(twice.events), twice.said);
  const empty = await ask({ answers: [...reading(MAX_STEPS), [say("")]] });
  check("nothing at all: the usual words for that, no job", empty.made === 0 && /got stuck/.test(empty.said[0] ?? ""), empty.said);
}

console.log("\nswitched off, or not the owner's own asking in the app: as before");
{
  const check0 = (name: string, r: { made: number; told: string; said?: string[]; hops: number }) =>
    check(name, r.made === 0 && r.told !== HANDOFF_STEPS && /carry on with it in the background|OUT OF STEPS/.test(r.told) && r.hops === MAX_STEPS + 1, { made: r.made, told: r.told.slice(0, 80) });
  const off = await ask({ answers: [...reading(MAX_STEPS), [say("Friday at 3. Shall I look for the cleaning in the background?")]], env: { JOB_HANDOFF: undefined } });
  check0("off by default (JOB_HANDOFF unset): asked to answer and offer, as before", off);
  check("…said as it came", off.said[0] === "Friday at 3. Shall I look for the cleaning in the background?", off.said);
  check0("JOB_HANDOFF \"0\"", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], env: { JOB_HANDOFF: "0" } }));
  check0("a device's token, even with every scope (the car's own, glasses)", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], principal: CAR_TOKEN }));
  check0("an admin who is not the owner", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], principal: OTHER_ADMIN }));
  check0("an open microphone (glasses' live voice)", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], raw: { openMic: true } }));
  check0("openMic false, said all the same: not the app's live voice", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], raw: { openMic: false } }));
  check0("a photo with it", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], raw: { images: [] } }));
  check0("a file with typed chat", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], raw: { surface: "chat", files: [] } }));
  check0("another surface named", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], raw: { surface: "voice" } }));
  check0("no screen of theirs named (origin)", await ask({ answers: [...reading(MAX_STEPS), [say("Friday.")]], raw: { origin: null } }));
}
{
  // What the route never sends, and run() refuses anyway if it were.
  const asIf = (extra: Record<string, unknown>) => direct({ handOff: LIVE_KEY, ...extra }, [...reading(MAX_STEPS), [say(SHAPED)]]);
  for (const [name, extra] of [["relayed (an MCP client's model)", { relayed: true }], ["a tile's press", { relayed: true, pressed: true }], ["a bot", { surface: "chat", bot: "Zephyr" }], ["the family room", { assistAsk: "when is the dentist?" }], ["an open microphone", { surface: "voice", openMic: true }]] as const) {
    const r = await asIf(extra);
    check(`${name}: no brief asked for, no job`, r.made === 0 && r.told !== HANDOFF_STEPS && r.hops === MAX_STEPS + 1, { told: r.told.slice(0, 60), made: r.made });
  }
  const unset = await direct({}, [...reading(MAX_STEPS), [say("Friday at 3. Shall I look for the rest in the background?")]]);
  check("not opted into by the route (no RunOptions.handOff): as before, even from no surface",
    unset.made === 0 && /carry on with it in the background/.test(unset.told) && unset.end?.text === "Friday at 3. Shall I look for the rest in the background?", unset.end);
  const stateless = await direct({ handOff: LIVE_KEY }, [...reading(MAX_STEPS), [say("Friday.")]], { env: { STATE: undefined } });
  check("no state object: as before", stateless.made === 0 && stateless.told !== HANDOFF_STEPS && stateless.end?.text === "Friday.", { told: stateless.told.slice(0, 60), end: stateless.end });
  // run() itself, given no key of an asking (the old `true`, or one that is not a key): as if it were not opted into.
  for (const [name, h] of [["the old handOff: true", true], ["a key with the old typed id", { surface: "chat", origin: "screen_tesla1", id: "typed" }], ["a key of another surface", { surface: "voice", origin: "screen_tesla1", id: "deleg_x1" }]] as const) {
    const r = await direct({ handOff: h }, [...reading(MAX_STEPS), [say("Friday at 3. Shall I look for the rest in the background?")]]);
    check(`run() given ${name}: no brief asked for, no job, the usual offer`, r.made === 0 && r.told !== HANDOFF_STEPS && /carry on with it in the background/.test(r.told) && r.hops === MAX_STEPS + 1, { told: r.told.slice(0, 60), made: r.made });
  }
}

console.log("\nonly after reading their own things with Jarvis's own reading tools");
{
  const web = Array.from({ length: MAX_STEPS }, (_, i) => [{ type: "web_search_call", id: `ws_${i}`, status: "completed", action: { type: "search", query: "dentist" } }, fn("recall", { query: "dentist", limit: null })]);
  const searched = await ask({ answers: [...web, [say("Friday.")]] });
  check("searched the web: no brief asked for, no job", searched.made === 0 && searched.told !== HANDOFF_STEPS, searched.told.slice(0, 60));
  const remembered = await ask({ answers: [[fn("remember", { text: "Dentist is Dr Lim", address: null })], ...reading(MAX_STEPS - 1), [say("Friday.")]] });
  check("a tool that is not one of a job's readers (remember): none", remembered.made === 0 && remembered.told !== HANDOFF_STEPS, remembered.told.slice(0, 60));
  const started = await ask({ answers: [[fn("start_job", { title: "Dentist", task: "Find every dentist appointment.", reach: "private", mode: "ordinary", helpers: false, research: "no" })], ...reading(MAX_STEPS - 1), [say("It is on it.")]] });
  check("start_job called already: no second job", started.made === 1 && started.told !== HANDOFF_STEPS && started.said[0] === "It is on it.", { made: started.made, said: started.said });
}

console.log("\ncalled off, or nobody listening, before it is made: no job");
{
  const client = new AbortController();
  net.onAsk = (b) => {
    if (b.tool_choice === "none") client.abort();
  };
  const r = await ask({ answers: [...reading(MAX_STEPS), [say(SHAPED)]], client });
  net.onAsk = () => {};
  check("the app let go during the last hop: no job, nothing said of one", r.made === 0 && !r.seen.some((s) => s.text.includes(HANDED_OFF)), r.seen);
  const shut = await direct({ handOff: LIVE_KEY }, [...reading(MAX_STEPS), [say(SHAPED)]], { closeAtLast: true });
  check("the stream closed during the last hop: no job, the answer alone", shut.made === 0 && shut.end?.text === ANSWER, shut.end);
}

console.log("\nonce per logical request");
{
  const o = await world();
  // The separate learning review wakes after enough tool rounds across turns. Isolate the foreground hop count.
  o.jarvis.learnNote = async () => {};
  const one = await ask({ o, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  check("one request: one job, one job event, the last hop asked once", one.made === 1 && one.events.filter((e) => e.type === "job").length === 1 && one.hops === MAX_STEPS + 1);
  const again = await ask({ o, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  check("the same live delegation and screen on another POST gets the existing job ID", again.made === 0 && again.jobs.length === 1 && again.events.find((e) => e.type === "job")?.id === one.jobs[0]?.id);
  const fresh = await ask({ o, raw: { delegationId: "deleg_2", origin: { id: "screen_tesla1" } }, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  check("a new delegation is a new job even with the same words", fresh.made === 1 && fresh.jobs.length === 2 && fresh.events.find((e) => e.type === "job")?.id !== one.jobs[0]?.id);
  check("…the same delegation said honestly: the answer, then that it was started already, never that a new one was",
    again.said.length === 1 && again.said[0] === `${ANSWER} ${HANDED_OFF_ALREADY}` && !again.seen.some((s) => s.text.includes(HANDED_OFF)), again.said);
  check("…one job event, the same receipt the app logs, nothing of the brief or the key in it",
    again.events.filter((e) => e.type === "job").length === 1 && again.seen.find((s) => s.text === "[delegate.job]")?.data?.id === one.jobs[0]?.id &&
      noBrief(again.events) && !JSON.stringify(again.events).includes("deleg_1"), again.events);
  check("…asked of the model no more than the first time", again.hops === one.hops, { one: one.hops, again: again.hops });
  check("the job's id is the key's hash, as any job id, with nothing of the key in it",
    /^jh[0-9a-z]{26}$/.test(one.jobs[0]?.id ?? "") && /^j[a-z0-9]{4,32}$/.test(one.jobs[0]?.id ?? "") && !one.jobs[0]!.id.includes("deleg") && !JSON.stringify(one.jobs[0]).includes("deleg_1"), one.jobs[0]?.id);
  // Those two finished, so the limit of running jobs (MAX_RUNNING) is not what is tested below.
  await settleAll(o);
  const typedTwice = { surface: "chat", delegationId: chatId() };
  const t1 = await ask({ o, raw: typedTwice, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const t2 = await ask({ o, raw: typedTwice, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const end2 = t2.events.find((e) => e.type === "result");
  check("typed chat's own id sent again: its job, said to be there already", t1.made === 1 && t2.made === 0 && t2.events.find((e) => e.type === "job")?.id === t1.events.find((e) => e.type === "job")?.id && end2?.text === `${ANSWER} ${HANDED_OFF_ALREADY}`, end2);
  const otherScreen = await ask({ o, raw: { delegationId: "deleg_1", origin: { id: "screen_phone1", label: "iPhone" } }, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  check("the same delegation id from another screen: another job", otherScreen.made === 1 && !one.jobs.some((j) => j.id === otherScreen.events.find((e) => e.type === "job")?.id), otherScreen.made);
}

console.log("\nprovider delegation ids are local to a live connection");
{
  const o = await world();
  const oldConnection = crypto.randomUUID();
  const newConnection = crypto.randomUUID();
  o.jarvis.learnNote = async () => {};
  const id = "d1"; // Deliberately short and reused, as a locally numbered provider ID could be.
  const a = await ask({ o, live: { id, connection: oldConnection }, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const b = await ask({ o, live: { id, connection: newConnection }, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const replay = await ask({ o, live: { id, connection: newConnection }, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const idOf = (r: typeof a) => r.events.find((e) => e.type === "job")?.id;
  check("a new live connection can reuse the provider's id without taking the old job", a.made === 1 && b.made === 1 && idOf(a) !== idOf(b));
  check("replaying on the same connection returns only that connection's job", replay.made === 0 && !!idOf(b) && idOf(replay) === idOf(b));
  check("the browser sends its connection while keeping the provider id unchanged", a.posted[0]?.liveConnection === oldConnection && b.posted[0]?.liveConnection === newConnection && replay.posted[0]?.liveConnection === newConnection && [a, b, replay].every((r) => r.posted[0]?.delegationId === id));
}

console.log("\ntyped chat in the app (src/app/chat.ts askTyped): an id of its own each time it is asked");
{
  const o = await world();
  const a = await ask({ o, typed: true, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const b = await ask({ o, typed: true, answers: [...reading(MAX_STEPS), [say(SHAPED)]] });
  const ida = a.posted[0]?.delegationId;
  const idb = b.posted[0]?.delegationId;
  const uuid = /^chat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  check("each submission its own id, chat_ and a UUID, never the old typed", typeof ida === "string" && typeof idb === "string" && uuid.test(ida) && uuid.test(idb) && ida !== idb && a.posted.length === 1 && b.posted.length === 1, { ida, idb });
  check("the same words asked twice: two jobs, each said to have started", a.made === 1 && b.made === 1 && a.said[0] === `${ANSWER} ${HANDED_OFF}` && b.said[0] === `${ANSWER} ${HANDED_OFF}` && a.seen.find((s) => s.kind === "log")?.data?.id !== b.seen.find((s) => s.kind === "log")?.data?.id, { a: a.said, b: b.said });
}

console.log("\nno id of the asking's own: as with it off, the answer and the usual offer");
{
  const asOff = (name: string, r: { made: number; told: string; hops: number; events: SseEvent[] }) =>
    check(name, r.made === 0 && r.told !== HANDOFF_STEPS && /carry on with it in the background|OUT OF STEPS/.test(r.told) && r.hops === MAX_STEPS + 1 && !r.events.some((e) => e.type === "job"), { made: r.made, told: r.told.slice(0, 80) });
  const offer = [...reading(MAX_STEPS), [say("Friday at 3. Shall I look for the cleaning in the background?")]];
  const old = await ask({ raw: { surface: "chat", delegationId: "typed" }, answers: offer });
  asOff("typed chat with the old fixed \"typed\"", old);
  check("…said as it came", old.events.find((e) => e.type === "result")?.text === "Friday at 3. Shall I look for the cleaning in the background?", old.events.find((e) => e.type === "result"));
  asOff("typed chat with no id", await ask({ raw: { surface: "chat", delegationId: undefined }, answers: offer }));
  asOff("typed chat with an id not its own shape", await ask({ raw: { surface: "chat", delegationId: "chat_not-a-uuid" }, answers: offer }));
  asOff("typed chat with a live delegation's id", await ask({ raw: { surface: "chat", delegationId: "deleg_live7" }, answers: offer }));
  asOff("the live voice with no id", await ask({ raw: { delegationId: undefined }, answers: offer }));
  asOff("the live voice with \"typed\"", await ask({ raw: { delegationId: "typed" }, answers: offer }));
  asOff("…with an empty id", await ask({ raw: { delegationId: "" }, answers: offer }));
  asOff("…from a cached live browser with no connection UUID", await ask({ raw: { liveConnection: undefined }, answers: offer }));
  asOff("…with an invalid connection UUID", await ask({ raw: { liveConnection: "not-a-uuid" }, answers: offer }));
  asOff("…typed with a live connection UUID", await ask({ raw: { surface: "chat", liveConnection: LIVE_KEY.connection }, answers: offer }));
  asOff("…with spaces", await ask({ raw: { delegationId: "deleg one two" }, answers: offer }));
  asOff("…too long", await ask({ raw: { delegationId: `d${"x".repeat(200)}` }, answers: offer }));
  asOff("…a number", await ask({ raw: { delegationId: 12345678 }, answers: offer }));
  check("a live id is taken as opaque, not as a UUID", !!handOffKeyOf(undefined, { id: "screen_tesla1" }, "call_AbC.12:x-9", LIVE_KEY.connection) && !!handOffKeyOf(undefined, { id: "screen_tesla1" }, crypto.randomUUID(), LIVE_KEY.connection) && !handOffKeyOf(undefined, null, "deleg_1", LIVE_KEY.connection) && !handOffKeyOf("voice", { id: "screen_tesla1" }, "deleg_1", LIVE_KEY.connection));
  check("a key is the surface, the screen's id and the request's id, nothing else", JSON.stringify(handOffKeyOf("chat", { id: "screen_tesla1", label: "the car" } as never, "chat_00000000-0000-4000-8000-000000000000")) === JSON.stringify({ surface: "chat", origin: "screen_tesla1", id: "chat_00000000-0000-4000-8000-000000000000" }) && !validHandOffKey({ ...LIVE_KEY, origin: "x y" }));
}

console.log("\nat the jobs (State.handOffJob, lib/jobs.ts Jobs.handOff): at most one job for one asking, for as long as it is kept");
{
  const by = { who: "voice", grants: ["*"] as const };
  const brief = { title: ASKED, task: BRIEF };
  {
    const o = await world();
    const sentBefore = net.sent.length;
    const all = await Promise.all(Array.from({ length: 5 }, () => o.jarvis.handOffJob(brief, by, LIVE_KEY)));
    const jobs = (await o.jarvis.listJobs()) as Job[];
    const got = all.filter((r): r is { job: Job; existing: boolean } => typeof r !== "string");
    check("five at once, the same key: one job, each given it, one of them new", jobs.length === 1 && got.length === 5 && got.every((r) => r.job.id === jobs[0]!.id) && got.filter((r) => !r.existing).length === 1, all);
    check("…no model asked for any of it", net.sent.length === sentBefore, net.sent.length - sentBefore);
    const dayKey = [...(await o.storage.list({ prefix: "jobs:day:" })).keys()][0]!;
    check("…counted once in the day", (await o.storage.get(dayKey) as { n: number }).n === 1, await o.storage.get(dayKey));
    // As after a restart: another Jobs on the same storage, the day's limit reached.
    await o.storage.put(dayKey, { ...(await o.storage.get(dayKey) as object), n: DAILY_JOBS });
    const again = new Jobs(o.storage as never, async () => ({}) as never);
    const back = await again.handOff(brief, by, LIVE_KEY);
    check("read back after a restart, at the day's limit: the same job, not refused", typeof back !== "string" && back.existing && back.job.id === jobs[0]!.id, back);
    check("…and the day not counted again", (await o.storage.get(dayKey) as { n: number }).n === DAILY_JOBS, await o.storage.get(dayKey));
    const refused = await again.handOff(brief, by, { ...LIVE_KEY, id: "deleg_new1" });
    check("another asking at the limit: refused, and nothing kept for it", typeof refused === "string" && ((await o.jarvis.listJobs()) as Job[]).length === 1, refused);
    await o.storage.put(dayKey, { ...(await o.storage.get(dayKey) as object), n: 1 });
    const later = await again.handOff(brief, by, { ...LIVE_KEY, id: "deleg_new1" });
    check("…asked again once there is room: made then, as new", typeof later !== "string" && !later.existing, later);
    await settleAll(o);
    const screen = await again.handOff(brief, by, { ...LIVE_KEY, origin: "screen_phone1" });
    const surface = await again.handOff(brief, by, { surface: "chat", origin: LIVE_KEY.origin, id: chatId() });
    check("another screen, another surface: a job each", typeof screen !== "string" && !screen.existing && typeof surface !== "string" && !surface.existing && screen.job.id !== surface.job.id && screen.job.id !== jobs[0]!.id, { screen, surface });
    check("another person's same key: another id", (await handOffJobId(personOfWho("voice"), LIVE_KEY)) !== (await handOffJobId("u_other", LIVE_KEY)));
    await settleAll(o);
    await again.remove(jobs[0]!.id);
    const after = await again.handOff(brief, by, LIVE_KEY);
    check("removed: no longer kept, so no longer held to (a new one)", typeof after !== "string" && !after.existing && after.job.id === jobs[0]!.id, after);
  }
  {
    // Not the person's, or not one Jarvis started by itself, where the key's job would be: never given back.
    const o = await world();
    const id = await handOffJobId(personOfWho("voice"), LIVE_KEY);
    const made = await o.jarvis.createJob({ task: "Someone else's", engine: "jarvis" }, { who: "voice", grants: ["*"] });
    await o.storage.put(`job:${id}`, { ...(made as Job), id });
    const r = await o.jarvis.handOffJob(brief, by, LIVE_KEY);
    check("a job at that id that is not a hand-off: refused, not given back", typeof r === "string", r);
  }
  {
    // A look that throws: that call fails, the next for the key goes on.
    const o = await world();
    let boom = true;
    const storage = { ...o.storage, get: async (k: string) => { if (boom && k.startsWith("job:jh")) { boom = false; throw new Error("storage hiccup"); } return o.storage.get(k); } };
    const jobs = new Jobs(storage as never, async () => ({}) as never);
    // Either request can finish hashing first. The losing lookup must not poison the other claim.
    const outcomes = await Promise.allSettled([jobs.handOff(brief, by, LIVE_KEY), jobs.handOff(brief, by, LIVE_KEY)]);
    const rejected = outcomes.filter((r) => r.status === "rejected" && (r.reason as Error).message === "storage hiccup");
    const made = outcomes.filter((r) => r.status === "fulfilled" && typeof r.value !== "string" && !r.value.existing);
    check("one that threw lets the other through to make the job", rejected.length === 1 && made.length === 1, outcomes);
    check("…and no job was claimed for the one that threw", ((await o.jarvis.listJobs()) as Job[]).length === 1);
  }
}

console.log("\na job saved just before its alarm write failed can recover on replay");
{
  const o = await world();
  const key = { ...LIVE_KEY, id: "deleg_alarm_recovery" };
  const args = { title: ASKED, task: BRIEF };
  const by = { who: "voice", grants: ["*"] as const };
  const set = o.storage.setAlarm;
  o.storage.setAlarm = async () => { throw new Error("synthetic alarm write failure"); };
  let failed = false;
  try { await o.jarvis.handOffJob(args, by, key); }
  catch (e) { failed = (e as Error).message === "synthetic alarm write failure"; }
  finally { o.storage.setAlarm = set; }
  const saved = await o.jarvis.listJobs();
  check("failed after saving the job but before scheduling it", failed && saved.length === 1 && o.alarmAt() === null);
  const again = await o.jarvis.handOffJob(args, by, key);
  check("same job is returned and its wake is scheduled", typeof again !== "string" && again.existing && again.job.id === saved[0]?.id && o.alarmAt() !== null && (await o.jarvis.listJobs()).length === 1);
}

console.log("\nthe job it starts only reads (routes/jobs.ts), whatever its maker may reach; one started by hand is as before");
{
  const o = ownerWorld!;
  const env = envOf(o, { TESSIE_TOKEN: "t", TESSIE_VIN: "5YJTEST0000000001" });
  const engine = jobEngine(env as never, async (a) => ({ alert: a, attempts: [], deliveredBy: null }) as never, async () => env as never);
  const offered = async (j: Job) => {
    net.sent = [];
    await engine.start(j);
    return net.sent.find((b) => b.background === true)?.tools ?? [];
  };
  const OWN = new Set(["job_plan", "job_tick", "ask_person", "read_result"]);
  const held = await offered(heldJob!);
  check("started by Jarvis, with every scope: only Jarvis's own readers and its own list", held.length > 0 && held.every((t) => heldTool({ name: t.name ?? "" }) || OWN.has(t.name ?? "")), held.map((t) => t.name));
  check("…nothing to propose or to do by itself (no car_command, no mail_send)", !held.some((t) => (t.description ?? "").startsWith(PROPOSE_ONLY) || t.name === "car_command" || t.name === "mail_send"), held.map((t) => t.name));
  const byHand = await o.jarvis.createJob({ task: "Find every dentist appointment.", engine: "jarvis", reach: "private" }, { who: "voice", grants: ["*"] });
  const manual = await offered(byHand as Job);
  check("started by hand (start_job, Jobs): as before, its acting tools held to propose", typeof byHand !== "string" && !byHand.held && manual.some((t) => t.name === "car_command" && (t.description ?? "").startsWith(PROPOSE_ONLY)), manual.map((t) => t.name));
  const kept = await new Jobs(o.storage as never, async () => ({}) as never).get(heldJob!.id);
  check("kept as such: read back from storage, as after a restart", kept?.held === true, kept);
  check("not tried again harder by asking (its brief was a model's); one started by hand still is",
    typeof harderOf({ ...heldJob!, status: "done" }) === "string" && typeof harderOf({ ...(byHand as Job), status: "done" }) !== "string");
}

console.log("\nreading the last hop (lib/handoff.ts)");
{
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  check("an answer, then a brief", same(handOffOf("Two found.\nBRIEF: Compare three dashcams.\nUnder RM800."), { say: "Two found.", brief: "Compare three dashcams.\nUnder RM800." }));
  check("labels in bold, and ANSWER:", same(handOffOf("**ANSWER:** Two found.\n\n**BRIEF:** Do it."), { say: "Two found.", brief: "Do it." }));
  check("no label: as it is", same(handOffOf("Here is what I found."), { say: "Here is what I found.", brief: null }));
  check("'in brief:' in a sentence is not a label", same(handOffOf("In short, in brief: two."), { say: "In short, in brief: two.", brief: null }));
  check("not in the shape: the brief never said, none kept",
    same(handOffOf("BRIEF: Do it."), { say: "", brief: null }) && same(handOffOf("x\nBRIEF:   "), { say: "x", brief: null }) &&
      same(handOffOf("Two. BRIEF: Do it."), { say: "Two.", brief: null }) && same(handOffOf("Two.\n## Brief:\nDo it.\nANSWER: more"), { say: "Two.", brief: null }) &&
      same(handOffOf("Two.\n- brief: n/a"), { say: "Two.", brief: null }));
  check("an inline label in mixed case: cut, never kept", same(handOffOf("Two. Brief: Do it."), { say: "Two.", brief: null }) && same(handOffOf("Two. brief: Do it."), { say: "Two.", brief: null }));
  check("…and in bold", same(handOffOf("Two. **Brief:** Do it."), { say: "Two.", brief: null }) && same(handOffOf("Two. __Brief__: Do it."), { say: "Two.", brief: null }));
  check("a proper BRIEF line with a mixed-case inline one in it: not in the shape, none kept",
    same(handOffOf("Two.\nBRIEF: Do it. Brief: more."), { say: "Two.", brief: null }) && same(handOffOf("Two.\nBrief: Do it. **brief:** more."), { say: "Two.", brief: null }));
  check("a separate mixed-case Brief line: still the shape", same(handOffOf("Two found.\nBrief: Compare three dashcams."), { say: "Two found.", brief: "Compare three dashcams." }));
  check("'in brief:' mid-sentence, after a sentence too: read as it is",
    same(handOffOf("Two found. Put in brief: both are fine."), { say: "Two found. Put in brief: both are fine.", brief: null }));
}

console.log("\nan auto handoff's title when what they asked names nothing: fixed, never the brief");
{
  const o = await world();
  const r = await direct({ handOff: LIVE_KEY }, [...reading(MAX_STEPS), [say(SHAPED)]], { o, turns: [{ role: "user", text: "\u0007" }] });
  const job = ((await o.jarvis.listJobs()) as Job[])[0];
  check("one job, titled with the fixed title, nothing of the brief in it", r.made === 1 && job?.title === HANDOFF_TITLE && job.task === BRIEF && !job.title.includes("dental"), job);
  check("…and the job event shows that title", r.events.some((e) => e.type === "job" && (e as { title?: string }).title === HANDOFF_TITLE) && noBrief(r.events), r.events.map((e) => e.type));
}

console.log("\nthe loop (lib/router-loop.ts): the last hop asked once, whatever comes of it");
{
  const reply = (id: string, over: Partial<Reply> = {}): Reply => ({ id, output: [], output_text: "", usage: { input_tokens: 1, output_tokens: 1 }, ...over });
  const loop = async (handOff?: LoopDeps["handOff"]) => {
    const answers = [...Array.from({ length: MAX_STEPS }, (_, i) => reply(`r${i}`, { output: [{ type: "function_call", name: "recall", call_id: `c${i}`, arguments: "{}" } as { type: string }] })), reply("end", { output_text: "Part of it." })];
    const events: Record<string, unknown>[] = [];
    let asks = 0;
    let handed = 0;
    let kept = "";
    await routerLoop({
      sink: { send: (ev) => void events.push(ev), isClosed: false }, signal: new AbortController().signal, label: "test", hasKey: true,
      prepare: async () => ({ model: "m", input: "x", save: async () => {} }),
      ask: async () => (asks++, answers.shift()!),
      runCalls: async () => "outputs", close: async () => {}, record: (r) => void (kept = r.text), log: () => {},
      ...(handOff ? { handOff: async (said: string) => (handed++, handOff(said)) } : {}),
    });
    return { events, asks, handed, kept };
  };
  const h = await loop(async (said) => ({ text: `${said} Started.`, kept: "kept", tool: "start_job" }));
  check("given what the last hop said, once; its text said instead; asked no more", h.handed === 1 && h.asks === MAX_STEPS + 1 && h.events.find((e) => e.type === "result")?.text === "Part of it. Started." && h.kept === "kept" && (h.events.find((e) => e.type === "used")?.tools as string[]).includes("start_job"), h);
  const none = await loop(async () => null);
  check("nothing to do with it: said as it came", none.events.find((e) => e.type === "result")?.text === "Part of it." && none.asks === MAX_STEPS + 1);
  const empty = await loop(async () => ({ text: "" }));
  check("emptied: the usual words for nothing", empty.events.find((e) => e.type === "error")?.text === "I got stuck working that one out. Ask me again in a moment." && empty.asks === MAX_STEPS + 1);
}

console.log("\nstart_job in typed chat with something attached (/api/delegate): refused before anything is made, counted or shown");
{
  // Invented data. The model asks for research, or an ordinary job, with a CSV and a photo attached: neither can be given them.
  const ATTACHED = { surface: "chat", files: [{ name: "Costs.csv", kind: "text", data: "a,b\n1,2\n" }], images: ["data:image/png;base64,UE5H"] };
  const start = (args: Record<string, unknown>) => fn("start_job", { title: "Costs", task: "Add up the costs in the sheet.", reach: "web", mode: "ordinary", helpers: false, research: "no", ...args });
  for (const [what, args] of [["research", { research: "yes" }], ["a research table", { research: "table" }], ["research beside files", { research: "team", mode: "files" }], ["an ordinary job", { reach: "private" }], ["files on the web", { mode: "files" }]] as const) {
    const r = await ask({ answers: [[start(args)], [say("That can't take your file; shall I answer here, or make the sheet in a files job?")]], raw: ATTACHED });
    const out = String((net.sent.at(-1)?.input ?? []).find((i) => i.type === "function_call_output")?.output ?? "");
    const counted = [...(await r.o.storage.list({ prefix: "jobs:day:" }))].length;
    check(`${what}: no job, no count, no job card, the refusal given back to the model, and no more model calls than the turn's two`, r.made === 0 && counted === 0 && !r.events.some((e) => e.type === "job") && /Not started: /.test(out) && !out.includes("Costs.csv") && !out.includes("1,2") && r.hops === 2, { made: r.made, counted, hops: r.hops, out, events: r.events.map((e) => e.type) });
  }
  // Nothing attached: an ordinary job starts, and its card is sent, as before.
  const plain = await ask({ answers: [[start({ reach: "private" })], [say("Started.")]], raw: { surface: "chat" } });
  check("nothing attached: an ordinary job is made, and its card sent", plain.made === 1 && plain.events.some((e) => e.type === "job"), { made: plain.made, events: plain.events.map((e) => e.type) });
}

console.log("\nwhat other devices are shown of a question (lib/shared.ts): their own words, not the answer they replied to");
{
  const o = await world();
  // A pinned command's alert, its output quoted, replied to in Chat (src/app/reply.ts): the wrapper ends on the quote's last line.
  const alert = `Failed on Office Mac: exit code 1.\n${asQuotedData("output", "disk full", "A COMMAND ON THEIR MAC")}`;
  await direct({}, [[say("The disk is full: free some space.")]], { o, turns: [{ role: "user", text: `(Replying to this answer of yours: "${alert}")\nwhat does that mean?` }] });
  const rows = await o.jarvis.recentShared("screen_phone1", Date.now());
  check("their words are shared, not lost behind the quote", rows.some((r) => r.role === "user" && r.text === "what does that mean?"), rows);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);