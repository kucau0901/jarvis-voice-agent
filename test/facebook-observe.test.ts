// The owner's one-shot, no-send Facebook observation (lib/facebook-observe.ts), end to end: POST /api/facebook/replies
// {"action": "observe"} through the Worker's own entry and route into the real Durable Object (state.ts), its real
// alarm and rearm(), and the real browserDeps()/dialWebSocket() over a fake Chrome debugging port standing in for
// global fetch and WebSocket. The page answers the source's in-page script (lib/facebook-source.ts) with a synthetic
// reading of one made-up post's thread and its notifications panel; navigation moves the fake tab. It proves: never
// armed, nothing reads or wakes; armed, the one alarm runs it once; a new comment's notice is followed to its row and
// the old one (already replied to) never shows as new; nothing but readings, Page.enable and one Page.navigate is
// sent; no model, no draft, no claim, no send, no replies table; no ID in any answer. And the races: a restart over the
// same storage runs it once; overlapping alarms run it once; a cancel or re-arm while a reading, the navigation's own
// connection, its Page.enable or its Page.navigate is in flight stops the run there (nothing more sent, no result, the
// baseline unchanged); a run cut off by eviction is marked interrupted by a later alarm, reading nothing, never retried;
// a landing read off another tab is not counted; an empty baseline is refused. Nothing reaches Facebook, a real
// browser, a model or a network.
//
//   node test/facebook-observe.test.ts
import { registerHooks } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { memorySql } from "./sql.ts";
import { importsOf, landsAt } from "./imports.ts";
import { mintToken, sha256Hex } from "../src/worker/lib/devices.ts";
import { FB_ORIGIN, ROUTING_SCRIPT } from "../src/worker/lib/facebook-targets.ts";
import { LAND_TRIES, LATE_MS, OBSERVE_AFTER_MS, OBSERVE_STOP, RUN_MS } from "../src/worker/lib/facebook-observe.ts";
import type { Sql } from "../src/worker/lib/transcript.ts";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers") {
      return { url: "data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}", shortCircuit: true };
    }
    return next(spec, ctx);
  },
});
(globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair = class {};
const worker = (await import("../src/worker/index.ts")).default;
const { JarvisState } = await import("../src/worker/state.ts");

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 600)}`}`);
  }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Made-up numbers and names only.
const SECRET = "ABCDEFGHJKLMNPQRSTUV";
const BROWSER = "http://127.0.0.1:9222";
const POST = "200000000001";
const OTHER_POST = "200000000002";
const OLD = "500000000001";
const OLD_REPLY = "500000000009";
const NEW = "500000000002";
const NEWER = "500000000003";
const NEWEST = "500000000004";
const SECOND = "500000000005";
const UNSEEN = "500000000006";
const THREAD = `${FB_ORIGIN}/examplepage/posts/${POST}`;
const notice = (id: string, post = POST) => `${FB_ORIGIN}/examplepage/posts/${post}?comment_id=${id}&notif_id=1700000000&notif_t=feedback_comment&ref=notif`;
const replyNotice = (parent: string, reply: string) => `${FB_ORIGIN}/examplepage/posts/${POST}?comment_id=${parent}&reply_comment_id=${reply}&notif_t=comment_mention&ref=notif`;
const IDS = [POST, OTHER_POST, OLD, OLD_REPLY, NEW, NEWER, NEWEST, SECOND, UNSEEN];
/** One more made-up comment number, never used before, and counted among the IDs no answer may hold. */
let minted = 0;
const fresh = (): string => {
  const id = String(500000000100 + minted++);
  IDS.push(id);
  return id;
};
const noIds = (v: unknown) => !IDS.some((id) => JSON.stringify(v).includes(id));

// ——— the fake tab: a thread, its structured rows, and the panel's notice links ———
const f = {
  url: THREAD,
  /** Structured rows on the thread as loaded now. */
  rows: [OLD] as string[],
  /** Rows a navigation to a comment's own address loads. */
  rowsAfterNav: null as string[] | null,
  notices: [notice(OLD), replyNotice(OLD, OLD_REPLY)] as string[],
  panel: true,
  /** Which tab is in front (its id), and which a navigation brings in front instead, if any. */
  tab: "A",
  switchOnNav: null as string | null,
};

// ——— holds: one answer, or one connection's opening, kept back until the test lets it go ———
function deferred() {
  let resolve!: () => void;
  const p = new Promise<void>((r) => (resolve = r));
  return { p, resolve };
}
type Hold = { nth: number; seen: number; reached: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> };
const newHold = (nth: number): Hold => ({ nth, seen: 0, reached: deferred(), release: deferred() });
/** The nth answer to `method` from now held back (what was sent is sent: its effect on the fake tab is already made). */
let replyHold: (Hold & { method: string }) | null = null;
/** The nth WebSocket dialled from now held before it opens. */
let openHold: Hold | null = null;
function holdReply(method: string, nth = 1): Hold {
  const h = { ...newHold(nth), method };
  replyHold = h;
  return h;
}
function holdOpen(nth = 1): Hold {
  const h = newHold(nth);
  openHold = h;
  return h;
}
const held = (h: Hold | null): h is Hold => !!h && ++h.seen === h.nth;
const routing = () => JSON.stringify({ v: 1, ok: true, candidates: f.rows.length, structured: f.rows.length, rejected: {}, ids: f.rows });
const scripts: string[] = [];
function answer(x: string): string {
  scripts.push(x);
  if (x === ROUTING_SCRIPT) return routing();
  const kind = /\/\*fb-source:(\w+)\*\//.exec(x)?.[1];
  if (kind !== "list" && kind !== "recheck") return JSON.stringify({ v: 1, ok: false, reason: "page-error" });
  if (kind === "list" && !f.panel) return JSON.stringify({ v: 1, ok: false, reason: "no-notifications-surface" });
  const only = /const comments = \["(\d+)"\]\.map/.exec(x)?.[1] ?? null;
  const named = new Set(f.notices.flatMap((h) => new URL(h).searchParams.getAll("comment_id")));
  const want = kind === "list" ? f.rows.filter((id) => named.has(id)) : only ? [only] : [];
  return JSON.stringify({
    v: 1,
    ok: true,
    href: f.url,
    routing: routing(),
    notices: kind === "list" ? f.notices : null,
    facts: { page: null, owner: null, comments: want.map((id) => ({ id, row: f.rows.includes(id), author: null, time: null, text: null })), coverage: null },
  });
}

// ——— the fake debugging port, behind the object's own fetch and WebSocket ———
const fetched: string[] = [];
const sent: { method: string; params: Record<string, unknown> }[] = [];
let dialled = 0;
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  const url = input instanceof Request ? input.url : String(input);
  fetched.push(`${init?.method ?? "GET"} ${url}`);
  if (url === `${BROWSER}/json/list`) return new Response(JSON.stringify([{ id: f.tab, type: "page", url: f.url, webSocketDebuggerUrl: `ws://127.0.0.1:9222/devtools/page/${f.tab}` }]), { headers: { "content-type": "application/json" } });
  throw new Error(`nothing is listening at ${url}`);
}) as typeof fetch;
globalThis.WebSocket = class {
  on: Record<string, ((e: { data?: unknown }) => void)[]> = { open: [], message: [], close: [], error: [] };
  constructor(url: string) {
    dialled++;
    if (url !== `ws://127.0.0.1:9222/devtools/page/${f.tab}`) throw new Error(`no socket at ${url}`);
    const h = openHold;
    if (held(h)) {
      h.reached.resolve();
      void h.release.p.then(() => this.emit("open", {}));
    } else queueMicrotask(() => this.emit("open", {}));
  }
  addEventListener(type: string, fn: (e: { data?: unknown }) => void) {
    (this.on[type] ??= []).push(fn);
  }
  emit(type: string, e: { data?: unknown }) {
    for (const fn of this.on[type] ?? []) fn(e);
  }
  send(text: string) {
    const m = JSON.parse(text) as { id: number; method: string; params?: Record<string, unknown> };
    sent.push({ method: m.method, params: m.params ?? {} });
    let result: Record<string, unknown> = {};
    if (m.method === "Runtime.evaluate") result = { result: { type: "string", value: answer(String(m.params?.expression)) } };
    if (m.method === "Page.navigate") {
      f.url = String(m.params?.url);
      if (f.rowsAfterNav) f.rows = f.rowsAfterNav;
      if (f.switchOnNav) f.tab = f.switchOnNav;
      result = { frameId: "F", loaderId: "L" };
    }
    const reply = () => this.emit("message", { data: JSON.stringify({ id: m.id, result }) });
    const h = replyHold;
    if (h && h.method === m.method && held(h)) {
      h.reached.resolve();
      void h.release.p.then(reply);
    } else queueMicrotask(reply);
  }
  close() {}
} as never;

// ——— the object, as test/facebook-profile-card-route.test.ts builds it, with a clock the test moves ———
const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;
let alarmAt: number | null = null;
const sql = memorySql();
const store = new Map<string, unknown>();
const storage = {
  get: async (k: string | string[]) => (Array.isArray(k) ? new Map(k.filter((x) => store.has(x)).map((x) => [x, structuredClone(store.get(x))])) : structuredClone(store.get(k))),
  put: async (k: string, v: unknown) => void store.set(k, structuredClone(v)),
  delete: async (k: string | string[]) => (Array.isArray(k) ? k.filter((x) => store.delete(x)).length : store.delete(k)),
  list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...store].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
  getAlarm: async () => alarmAt,
  setAlarm: async (t: number) => void (alarmAt = t),
  deleteAlarm: async () => void (alarmAt = null),
  sql,
};
const stateKv = new Map<string, string>();
const stateEnv = {
  CONFIG: { get: async (k: string) => stateKv.get(k) ?? null, put: async (k: string, v: string) => void stateKv.set(k, v), delete: async (k: string) => void stateKv.delete(k), list: async () => ({ keys: [], list_complete: true }) },
  ALERT_ORDER: "live",
  BROWSER_URL: BROWSER,
} as never;
const going: Promise<unknown>[] = [];
const ctx = { storage, blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn(), setWebSocketAutoResponse() {}, waitUntil: (p: Promise<unknown>) => void going.push(p), getWebSockets: () => [], acceptWebSocket: () => {} } as never;
/** The object over that storage; replaced by a new one over the same storage for a restart or an eviction. */
let jarvis = new JarvisState(ctx, stateEnv);
await new Promise((r) => setTimeout(r, 0));
async function restart(): Promise<void> {
  jarvis = new JarvisState(ctx, stateEnv);
  await new Promise((r) => setTimeout(r, 0));
}
/** The object's alarm, and everything it started without waiting. */
async function alarm(): Promise<void> {
  await jarvis.alarm();
  while (going.length) await going.shift();
}

// ——— the Worker in front of it: sign-in is stood in for; the Facebook methods are the real object's ———
const asked: string[] = [];
const workerKv = new Map<string, unknown>();
const facade = {
  getSettings: async () => ({}),
  hubCall: async (method: string) => {
    throw new Error(`no hub method ${method}`);
  },
  consume: async () => ({ ok: true, n: 1 }),
  facebookRepliesStatus: (p: string) => (asked.push("status"), jarvis.facebookRepliesStatus(p)),
  facebookObserveArm: (p: string, i: { postId: unknown }) => (asked.push("observe"), jarvis.facebookObserveArm(p, i)),
  facebookObserveCancel: (p: string) => (asked.push("observe-cancel"), jarvis.facebookObserveCancel(p)),
};
const workerEnv = {
  JARVIS_SHARED_SECRET: SECRET,
  TIMEZONE: "Asia/Kuala_Lumpur",
  STATE: { idFromName: () => "jarvis", get: () => facade },
  CONFIG: { get: async (k: string) => workerKv.get(k) ?? null, put: async (k: string, v: unknown) => void workerKv.set(k, v), delete: async (k: string) => void workerKv.delete(k) },
} as never;
const wctx = { waitUntil() {}, passThroughOnException() {} } as never;
async function call(body: unknown, method = "POST", credential = SECRET) {
  const headers: Record<string, string> = { "x-jarvis-key": credential };
  if (method === "POST") headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request("https://j.test/api/facebook/replies", { method, headers, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) }) as never, workerEnv, wctx);
  const text = await r.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  return { status: r.status, body: parsed, cache: r.headers.get("cache-control") };
}
const tables = (s: Sql) => s.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'fb_%' ORDER BY name").toArray().map((r) => String(r.name));
const observeOf = async () => ((await call(null, "GET")).body.observe ?? null) as Record<string, unknown> | null;
const resultOf = async () => ((await observeOf())?.result ?? null) as Record<string, unknown> | null;
const methods = () => sent.map((s) => s.method);
const browserAsked = () => fetched.filter((x) => x.includes("127.0.0.1:9222")).length + sent.length;
const modelAsked = () => fetched.filter((x) => /openai|chatgpt/i.test(x));
/** Nothing that could post: no input, reload, new tab, target, or accepted box; navigation only to a notice's own link. */
const noSubmit = () =>
  sent.every((s) => ["Runtime.evaluate", "Page.enable", "Page.navigate"].includes(s.method) && (s.method !== "Page.navigate" || /[?&]comment_id=\d+&notif_id=/.test(String(s.params.url)))) &&
  !fetched.some((x) => /json\/(new|close|activate)/.test(x));
/** Readings ran no contract: the source's script with every contract null. */
const noContract = () => scripts.every((x) => !x.includes("safe(() => ("));
const UNVERIFIED = ["actingPage", "postOwner", "commentAuthor", "commentTime", "commentText", "coverage"];
const ARM = { action: "observe", postId: POST };
/** Armed now, then the clock moved past due. */
async function armAndWait(): Promise<Record<string, unknown>> {
  const a = await call(ARM);
  shift += OBSERVE_AFTER_MS + 1000;
  return a.body;
}

try {
  console.log("never armed: the default path");
  {
    const o = await observeOf();
    check("status: nothing armed, no result, how to stop it", !!o && o.state === null && o.result === null && same(o.stop, OBSERVE_STOP), o);
    await alarm();
    check("an alarm: no alarm left, the browser and model not asked, no table", alarmAt === null && browserAsked() === 0 && modelAsked().length === 0 && dialled === 0 && tables(sql).length === 0, { alarmAt, fetched, tables: tables(sql) });
    const c = await call({ action: "observe-cancel" });
    check("cancel with nothing armed: 200, nothing created", c.status === 200 && c.body.state === null && tables(sql).length === 0, c);
  }

  console.log("\narming is refused unless the front tab is that exact post's thread, panel open");
  {
    for (const [what, body] of [
      ["a post key that is not one", { ...ARM, postId: "abc" }],
      ["a post's address for its key", { ...ARM, postId: THREAD }],
    ] as const) {
      const r = await call(body);
      check(`${what}: 400 bad-post-id, the browser not asked`, r.status === 400 && r.body.reason === "bad-post-id" && browserAsked() === 0, r);
    }
    asked.length = 0;
    for (const body of [{ action: "observe" }, { ...ARM, pageId: "100000000001" }, { ...ARM, at: 1 }]) {
      check(`the body ${JSON.stringify(Object.keys(body))}: 400, the object not asked`, (await call(body)).status === 400 && !asked.includes("observe"));
    }
    const other = await call({ ...ARM, postId: OTHER_POST });
    check("another post than the tab's: 409 wrong-thread, nothing written", other.status === 409 && other.body.reason === "wrong-thread" && tables(sql).length === 0 && alarmAt === null, other);
    f.panel = false;
    const closed = await call(ARM);
    check("the panel not open: 409 no-notifications-surface, nothing written", closed.status === 409 && closed.body.reason === "no-notifications-surface" && tables(sql).length === 0, closed);
    f.panel = true;
    const shown = f.notices;
    f.notices = [];
    const empty = await call(ARM);
    check("the panel open but no notice naming a comment (still loading looks the same): 409 empty-baseline, nothing written", empty.status === 409 && empty.body.reason === "empty-baseline" && tables(sql).length === 0 && alarmAt === null, empty);
    f.notices = shown;
    check("…every reading the source's script with no contract, and only readings sent", noContract() && methods().every((m) => m === "Runtime.evaluate"), methods());
  }

  console.log("\narmed: the old comment, replied to, is the baseline; one new comment arrives, its row not yet loaded");
  {
    const a = await call(ARM);
    const dueAt = a.body.dueAt as number;
    check("200, armed for the fixed delay, counts only", a.status === 200 && a.cache === "no-store" && dueAt - Date.now() <= OBSERVE_AFTER_MS && dueAt - Date.now() > OBSERVE_AFTER_MS - 5000 && same(a.body.counts, { baselineNotices: 2, baselineRows: 1 }) && noIds(a.body), a.body);
    check("…the one alarm pointed at it", alarmAt === dueAt, { alarmAt, dueAt });
    const o = await observeOf();
    check("…read back: armed, due then, no result, no ID", o?.state === "armed" && o.dueAt === dueAt && o.result === null && noIds(o), o);

    const n = browserAsked();
    await alarm();
    check("an alarm before it is due: nothing read, still armed, the alarm kept", browserAsked() === n && (await observeOf())?.state === "armed" && alarmAt === dueAt);

    f.notices = [notice(NEW), notice(OLD), replyNotice(OLD, OLD_REPLY)];
    f.rowsAfterNav = [OLD, NEW];
    sent.length = 0;
    shift += OBSERVE_AFTER_MS + 1000;
    await alarm();
    const r = await resultOf();
    check(
      "due: observed-new, followed to its structured row, the facts checked kept apart from what was never read",
      !!r &&
        r.outcome === "observed-new" &&
        r.reason === null &&
        same(r.landed, { followed: true, structured: true }) &&
        r.landedReason === null &&
        same(r.verified, ["front-tab-on-scoped-thread", "notice-names-comment-on-scoped-thread", "comment-outside-visible-baseline", "comment-named-by-one-notice", "landed-on-scoped-thread", "landed-comment-structured"]) &&
        same(r.unverified, UNVERIFIED) &&
        r.owner === "unverified" &&
        r.commentTime === "unverified" &&
        r.freshness === "relative-to-visible-baseline-only",
      r,
    );
    check("…the old comment not taken for new: one candidate of two on-thread notices", same(r?.counts, { baselineNotices: 2, baselineRows: 1, notices: 3, onThread: 2, offThread: 0, replies: 1, unsafe: 0, candidates: 1 }), r?.counts);
    check("…nothing drafted, claimed, sent or eligible; no ID anywhere", r?.noSend === true && r.drafted === 0 && r.claimed === 0 && r.sent === 0 && r.eligibleForPosting === 0 && noIds(await observeOf()), r);
    const navs = sent.filter((s) => s.method === "Page.navigate");
    check("…one Page.navigate, to that notice's own link; otherwise only readings and Page.enable", navs.length === 1 && navs[0]!.params.url === notice(NEW) && noSubmit() && noContract(), methods());
    check("…done: no wake left, no model asked, no replies table", (await observeOf())?.state === "done" && alarmAt === null && modelAsked().length === 0 && same(tables(sql), ["fb_observe"]), { alarmAt, tables: tables(sql) });
    const n2 = browserAsked();
    await alarm();
    check("another alarm: nothing read again, the result kept", browserAsked() === n2 && (await resultOf())?.outcome === "observed-new");
    const s = (await call(null, "GET")).body;
    check("the replies status beside it is as before: not ready, not configured, no wake", s.ready === false && s.config === null && (s.schedule as { nextWake: unknown }).nextWake === null, s);
  }

  console.log("\nre-armed on the landed tab: a newer comment already on the page is found in place, not followed");
  {
    f.rowsAfterNav = null;
    const a = await call(ARM);
    check("the tab on the comment's own address is still the post's thread: armed", a.status === 200 && same(a.body.counts, { baselineNotices: 3, baselineRows: 2 }), a.body);
    f.notices = [notice(NEWER), ...f.notices];
    f.rows = [OLD, NEW, NEWER];
    sent.length = 0;
    shift += OBSERVE_AFTER_MS + 1000;
    await alarm();
    const r = await resultOf();
    check("observed-new, its row structured in place, nothing followed", r?.outcome === "observed-new" && same(r.landed, { followed: false, structured: true }) && !methods().includes("Page.navigate") && methods().every((m) => m === "Runtime.evaluate"), { r, m: methods() });
  }

  console.log("\nwhat is refused or not observed");
  {
    await armAndWait();
    await alarm();
    check("no new notice: not-observed (never \"no new comment\")", (await resultOf())?.outcome === "not-observed" && (await resultOf())?.reason === null);

    await call(ARM);
    f.notices = [notice(NEWEST), replyNotice(NEWEST, OLD_REPLY), ...f.notices];
    shift += OBSERVE_AFTER_MS + 1000;
    await alarm();
    check("a new comment another notice also names: refused ambiguous-comment", (await resultOf())?.reason === "ambiguous-comment");

    f.notices = f.notices.filter((h) => !h.includes(NEWEST));
    await call(ARM);
    f.notices = [notice(NEWEST), notice(SECOND), ...f.notices];
    shift += OBSERVE_AFTER_MS + 1000;
    sent.length = 0;
    await alarm();
    check("two new comments: refused many-candidates, nothing followed", (await resultOf())?.reason === "many-candidates" && !methods().includes("Page.navigate"));

    f.notices = f.notices.filter((h) => !h.includes(NEWEST) && !h.includes(SECOND));
    await call(ARM);
    f.notices = [notice(NEWEST), ...f.notices];
    const kept = f.url;
    f.url = `${FB_ORIGIN}/examplepage/posts/${OTHER_POST}`;
    shift += OBSERVE_AFTER_MS + 1000;
    sent.length = 0;
    await alarm();
    check("the tab moved to another post meanwhile: refused wrong-thread, nothing followed", (await resultOf())?.reason === "wrong-thread" && !methods().includes("Page.navigate"));
    f.url = kept;

    await call(ARM);
    f.panel = false;
    shift += OBSERVE_AFTER_MS + 1000;
    await alarm();
    check("the panel closed meanwhile: refused no-notifications-surface (it is never opened by a press)", (await resultOf())?.reason === "no-notifications-surface");
    f.panel = true;

    await call(ARM);
    const n = browserAsked();
    shift += OBSERVE_AFTER_MS + LATE_MS + 1000;
    await alarm();
    check("woken too late: refused late, nothing read", (await resultOf())?.reason === "late" && browserAsked() === n);

    await call(ARM);
    check("cancelled: no wake", (await call({ action: "observe-cancel" })).body.state === "cancelled" && alarmAt === null);
    const n3 = browserAsked();
    shift += OBSERVE_AFTER_MS + 1000;
    await alarm();
    check("…an alarm reads nothing, and no result is written", browserAsked() === n3 && (await observeOf())?.state === "cancelled" && (await observeOf())?.result === null);
  }

  console.log("\nfollowed, but the row never shows: said so, after a bounded number of readings");
  {
    await call(ARM);
    f.notices = [notice(UNSEEN), ...f.notices];
    f.rowsAfterNav = f.rows;
    shift += OBSERVE_AFTER_MS + 1000;
    sent.length = 0;
    await alarm();
    const r = await resultOf();
    const reads = sent.filter((s) => s.method === "Runtime.evaluate").length;
    check("observed-new, followed, not structured", r?.outcome === "observed-new" && same(r.landed, { followed: true, structured: false }) && r.landedReason === "not-structured" && !(r.verified as string[]).includes("landed-comment-structured"), r);
    check(`…one listing and ${LAND_TRIES} readings after, no more`, reads === 1 + LAND_TRIES && noSubmit(), reads);
  }

  console.log("\nraces: restart, overlap, a cancel or re-arm mid-run, a landing on another tab, eviction");
  {
    f.url = THREAD;
    f.rows = [OLD];
    f.rowsAfterNav = null;
    f.notices = [notice(OLD), replyNotice(OLD, OLD_REPLY)];
    /** The stored baseline, as stored: compared byte for byte. */
    const baseline = () => String(sql.exec("SELECT baseline FROM fb_observe").toArray()[0]?.baseline ?? "");
    const navs = () => sent.filter((s) => s.method === "Page.navigate").length;
    /** Armed on the thread as it is; then one new comment's notice shown, its row loaded by following it or not; the clock past due. */
    async function armOneNew(landsWithRow: boolean): Promise<{ dueAt: number; base: string }> {
      f.rowsAfterNav = null;
      const a = await call(ARM);
      if (a.status !== 200) throw new Error(`not armed: ${JSON.stringify(a.body)}`);
      const id = fresh();
      f.notices = [notice(id), ...f.notices];
      f.rowsAfterNav = landsWithRow ? [...f.rows, id] : null;
      shift += OBSERVE_AFTER_MS + 1000;
      sent.length = 0;
      return { dueAt: a.body.dueAt as number, base: baseline() };
    }

    {
      const { dueAt, base } = await armOneNew(true);
      await restart();
      check("restart after arming: the durable alarm still points at it, still armed", alarmAt === dueAt && (await observeOf())?.state === "armed", { alarmAt, dueAt });
      await alarm();
      const r = await resultOf();
      check("…the new object's alarm runs it once: observed-new, landed, one navigation, done, no wake", r?.outcome === "observed-new" && same(r.landed, { followed: true, structured: true }) && navs() === 1 && (await observeOf())?.state === "done" && alarmAt === null, { r, m: methods() });
      check("…the baseline byte for byte as armed (never promoted by a run)", baseline() === base);
      const n = browserAsked();
      await restart();
      await alarm();
      check("…restarted again: nothing read, the result kept", browserAsked() === n && (await resultOf())?.outcome === "observed-new");
    }

    {
      const { base } = await armOneNew(true);
      await Promise.all([jarvis.alarm(), jarvis.alarm()]);
      while (going.length) await going.shift();
      const evals = sent.filter((s) => s.method === "Runtime.evaluate").length;
      check("overlap, two alarms at once: run once (one listing, one navigation, one reading after), the baseline unchanged", navs() === 1 && evals === 2 && (await resultOf())?.outcome === "observed-new" && baseline() === base, methods());
    }

    {
      await armOneNew(true);
      const h = holdReply("Runtime.evaluate");
      const run = alarm();
      await h.reached.p;
      const n = browserAsked();
      await jarvis.alarm();
      const o = await observeOf();
      check("overlap, an alarm while a run is going: nothing read, nothing taken, still firing, no result", browserAsked() === n && o?.state === "firing" && o.result === null, o);
      h.release.resolve();
      await run;
      replyHold = null;
      check("…the one run then finishes, once", navs() === 1 && (await resultOf())?.outcome === "observed-new" && (await observeOf())?.state === "done", methods());
    }

    {
      const { base } = await armOneNew(false);
      const h = holdReply("Runtime.evaluate");
      const run = alarm();
      await h.reached.p;
      const c = await call({ action: "observe-cancel" });
      h.release.resolve();
      await run;
      replyHold = null;
      const o = await observeOf();
      check(
        "cancel during its first reading: 200 cancelled; nothing sent after (no navigation), no result, the baseline unchanged, no wake",
        c.status === 200 && c.body.state === "cancelled" && same(methods(), ["Runtime.evaluate"]) && o?.state === "cancelled" && o.result === null && baseline() === base && alarmAt === null,
        { c: c.body, m: methods(), o },
      );
    }

    {
      await armOneNew(false);
      const h = holdReply("Runtime.evaluate");
      const run = alarm();
      await h.reached.p;
      const a = await call(ARM);
      const base = baseline();
      h.release.resolve();
      await run;
      replyHold = null;
      const o = await observeOf();
      check(
        "re-armed during its first reading: the old run stops (only its held reading and the new arming's own reading sent), the new arming armed and its wake kept, no result",
        a.status === 200 && same(methods(), ["Runtime.evaluate", "Runtime.evaluate"]) && o?.state === "armed" && o.dueAt === a.body.dueAt && o.result === null && alarmAt === a.body.dueAt && baseline() === base,
        { a: a.body, m: methods(), o, alarmAt },
      );
      await call({ action: "observe-cancel" });
    }

    {
      const { base } = await armOneNew(false);
      const h = holdOpen(2); // the listing's connection is the first; the navigation's, the second
      const run = alarm();
      await h.reached.p;
      const c = await call({ action: "observe-cancel" });
      h.release.resolve();
      await run;
      openHold = null;
      const o = await observeOf();
      check(
        "cancel while the navigation's connection is being made: nothing sent on it, not even Page.enable; no navigation, no result",
        c.body.state === "cancelled" && same(methods(), ["Runtime.evaluate"]) && o?.state === "cancelled" && o.result === null && baseline() === base,
        { m: methods(), o },
      );
    }

    {
      await armOneNew(false);
      const h = holdReply("Page.enable");
      const run = alarm();
      await h.reached.p;
      const a = await call(ARM);
      h.release.resolve();
      await run;
      replyHold = null;
      const o = await observeOf();
      check("re-armed while the navigation's connection waits on Page.enable: no navigation; the new arming armed, no result", a.status === 200 && navs() === 0 && o?.state === "armed" && o.result === null, { m: methods(), o });
      await call({ action: "observe-cancel" });
    }

    // Written straight to the row, so the run's abort is never pulled: only the arming's check at the send itself can stop it.
    for (const [what, write] of [
      ["cancelled", "UPDATE fb_observe SET state = 'cancelled'"],
      ["re-armed", "UPDATE fb_observe SET gen = gen + 1, state = 'armed'"],
    ] as const) {
      const { base } = await armOneNew(false);
      const h = holdReply("Page.enable");
      const run = alarm();
      await h.reached.p;
      sql.exec(write).toArray();
      h.release.resolve();
      await run;
      replyHold = null;
      check(
        `${what} by a write its abort never hears of, after the connection was made: the generation check at the send stops Page.navigate; no result`,
        same(methods(), ["Runtime.evaluate", "Page.enable"]) && (await observeOf())?.result === null && baseline() === base,
        methods(),
      );
      await call({ action: "observe-cancel" });
    }

    {
      const { base } = await armOneNew(true);
      const h = holdReply("Page.navigate");
      const run = alarm();
      await h.reached.p;
      const c = await call({ action: "observe-cancel" });
      h.release.resolve();
      await run;
      replyHold = null;
      const o = await observeOf();
      check(
        "cancel after Page.navigate was sent: that one navigation is not taken back, its connection only hung up; nothing read after it, no result",
        c.body.state === "cancelled" && same(methods(), ["Runtime.evaluate", "Page.enable", "Page.navigate"]) && o?.state === "cancelled" && o.result === null && baseline() === base,
        { m: methods(), o },
      );
    }

    {
      const { base } = await armOneNew(false);
      const h = holdReply("Runtime.evaluate", 2); // the first reading after the navigation
      const run = alarm();
      await h.reached.p;
      const c = await call({ action: "observe-cancel" });
      h.release.resolve();
      await run;
      replyHold = null;
      const o = await observeOf();
      check(
        "cancel during a reading after the navigation: no reading more (not the bounded rest), no result",
        c.body.state === "cancelled" && same(methods(), ["Runtime.evaluate", "Page.enable", "Page.navigate", "Runtime.evaluate"]) && o?.state === "cancelled" && o.result === null && baseline() === base,
        { m: methods(), o },
      );
    }

    {
      await armOneNew(true);
      f.switchOnNav = "B";
      await alarm();
      f.switchOnNav = null;
      f.tab = "A";
      const r = await resultOf();
      check(
        "another tab in front after the navigation, showing the row: never counted as landed (tab-changed)",
        r?.outcome === "observed-new" && same(r.landed, { followed: true, structured: false }) && r.landedReason === "tab-changed" && !(r.verified as string[]).includes("landed-comment-structured") && navs() === 1,
        r,
      );
    }

    {
      const { dueAt, base } = await armOneNew(true);
      const h = holdReply("Runtime.evaluate");
      await jarvis.alarm();
      await h.reached.p;
      // Evicted: the object running it is gone (its work no longer waited on), and a new one is made over the same storage.
      const orphan = going.splice(0);
      await restart();
      const n = browserAsked();
      const staleAt = dueAt + LATE_MS + RUN_MS;
      const o0 = await observeOf();
      check("evicted mid-run: the row left firing, no result", o0?.state === "firing" && o0.result === null, o0);
      await alarm();
      check("…the new object's alarm before it could be cut off: nothing read, the alarm pointed at when it would be", browserAsked() === n && alarmAt === staleAt && (await observeOf())?.state === "firing", { alarmAt, staleAt });
      shift += LATE_MS + RUN_MS;
      await alarm();
      const o = await observeOf();
      const r = o?.result as Record<string, unknown> | null;
      check(
        "…then: done, refused interrupted, nothing read, nothing retried, no wake, the baseline unchanged, no ID",
        o?.state === "done" && r?.outcome === "refused" && r.reason === "interrupted" && r.noSend === true && r.sent === 0 && browserAsked() === n && alarmAt === null && baseline() === base && noIds(o),
        { o, alarmAt },
      );
      await alarm();
      check("…another alarm: nothing read, still interrupted", browserAsked() === n && (await resultOf())?.reason === "interrupted");
      h.release.resolve();
      replyHold = null;
      await Promise.all(orphan);
      check("…the cut-off run, were it somehow still going, stops: no navigation, nothing more read, the result kept", navs() === 0 && browserAsked() === n && (await resultOf())?.reason === "interrupted", methods());
    }
  }

  console.log("\nthe owner's alone");
  {
    asked.length = 0;
    const token = mintToken();
    const digest = await sha256Hex(token);
    workerKv.set(`dev:tok:${digest}`, { v: 2, id: "d_glass", name: "d_glass", scopes: ["*"], hint: "", digest, createdAt: 0 });
    for (const body of [ARM, { action: "observe-cancel" }]) check(`a device holding every scope, ${body.action}: 403, the object not asked`, (await call(body, "POST", token)).status === 403 && asked.length === 0);
    check("the object itself: null for anyone else", (await jarvis.facebookObserveArm("u_sara", { postId: POST })) === null && (await jarvis.facebookObserveCancel("u_sara")) === null);
  }

  console.log("\nwired narrowly, read from actual imports");
  {
    const root = new URL("../src/", import.meta.url);
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((x) => /\.(ts|mjs|js)$/.test(x)).map((x) => x.replaceAll("\\", "/"));
    const text = new Map(files.map((x) => [x, readFileSync(new URL(x, root), "utf8")]));
    const OBSERVE = "worker/lib/facebook-observe.ts";
    const self = text.get(OBSERVE)!;
    check(
      "it imports the browser's read and one navigation, the origin, the source's script and parser, the link readers, the key check, the owner and the Sql type",
      same(importsOf(self).map((m) => [m.spec, m.names]), [
        ["./transcript.ts", ["Sql"]],
        ["./browser.ts", ["browserNavigateFront", "browserPeekTab", "BrowserDeps"]],
        ["./facebook-targets.ts", ["FB_ORIGIN"]],
        ["./facebook-source.ts", ["landing", "namedBy", "readSourceAnswer", "sourceScript", "SOURCE_CONTRACT_NAMES", "SourceContracts"]],
        ["./facebook-notification-proof.ts", ["linkOf", "postKeyOfThread"]],
        ["./handled.ts", ["isPostKey"]],
        ["./context.ts", ["OWNER"]],
      ]),
      importsOf(self),
    );
    const code = self.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    check(
      "…no model, sender, ledger, replies config, enable, input, reload, fetch, alert or production contracts in its code",
      !/respondOnce|\bask\b|\.send\(|sendBrowser|handled\(|enable\(|fb_autoreply|fb_replies|Input\.|reload|fetch\(|deliver|makeAlert|facebookSource\(|\bSOURCE_CONTRACTS\b/.test(code),
    );
    const importers = (target: string) => files.flatMap((x) => importsOf(text.get(x)!).filter((m) => landsAt(x, m.spec) === target).map((m) => `${x}: ${m.names.join(" ")}`));
    check("its one importer is the object", same(importers("worker/lib/facebook-observe"), ["worker/state.ts: facebookObserve FacebookObserve"]), importers("worker/lib/facebook-observe"));
    const nav = files.filter((x) => importsOf(text.get(x)!).some((m) => landsAt(x, m.spec) === "worker/lib/browser" && m.names.includes("browserNavigateFront")));
    check("only it takes browserNavigateFront", same(nav, [OBSERVE]), nav);
    const br = text.get("worker/lib/browser.ts")!;
    const part = br.slice(br.indexOf("export async function browserNavigateFront"), br.indexOf("const GONE ="));
    check("browserNavigateFront sends one Page.navigate and nothing else of its own: no input, reload, tab or accepted box", part.length > 300 && (part.match(/l\.call\(/g) ?? []).length === 1 && /l\.call\("Page\.navigate"/.test(part) && !/Input\.|Page\.reload|json\/|Target\.|accept: true|evaluate/.test(part));
  }
} finally {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
  Date.now = realNow;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
