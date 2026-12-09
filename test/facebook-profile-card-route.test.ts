// The owner's one-post profile-card diagnostic, end to end: POST /api/facebook/replies {"action": "profile-card"}
// through the Worker's own entry (src/worker/index.ts) and route (routes/facebook-replies.ts) into the real Durable
// Object method (state.ts facebookRepliesProfileCard), its production runtime and contracts (none), and the real
// browserDeps()/dialWebSocket() over a fake Chrome debugging port standing in for global fetch and WebSocket. The one
// reading is the diagnostic's own in-page script, run in a vm against a made-up profile view (test/fb-dom.ts).
// Never configured, never enabled: it proves the diagnostic needs no saved config, writes nothing, claims nothing,
// drafts nothing and sends no input. Plain Node; nothing reaches Facebook, a real browser, a model or a network.
//
//   node test/facebook-profile-card-route.test.ts
import { registerHooks } from "node:module";
import { memorySql } from "./sql.ts";
import { at, h, makePage, type El, type Page } from "./fb-dom.ts";
import { mintToken, sha256Hex } from "../src/worker/lib/devices.ts";
import { FB_ORIGIN } from "../src/worker/lib/facebook-targets.ts";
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
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 500)}`}`);
  }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Made-up numbers and names only.
const SECRET = "ABCDEFGHJKLMNPQRSTUV";
const BROWSER = "http://127.0.0.1:9222";
const PAGE = "100000000001";
const OTHER_ID = "100000000002";
const POST = "200000000001";
const COMMENT = "500000000001";
const PROFILE = `${FB_ORIGIN}/profile.php?id=${PAGE}`;
const postUrl = (p: string) => `${FB_ORIGIN}/examplepage/posts/${p}`;

/** A profile view: the top bar's account link, and one post card with its timestamp link and one comment. */
function profile(url: string, account = PROFILE): Page {
  const stamp = at(h("a", { href: postUrl(POST) }, "3d"), 20, 120, 20, 14);
  const comment = h("div", { role: "article" }, h("span", {}, "Sedap betul, bila buka?"), at(h("a", { href: `${postUrl(POST)}?comment_id=${COMMENT}` }, "2h"), 40, 320, 20, 14));
  const card: El = h("div", { role: "article" }, h("div", {}, at(h("a", { href: PROFILE }, "Example Page"), 20, 100, 120, 18), stamp), comment);
  const banner = h("div", { role: "banner" }, at(h("a", { href: account }, "Example Page"), 1100, 10, 30, 30));
  return makePage(url, [banner, h("div", { role: "main" }, card)]);
}

// ——— the fake debugging port, behind the runtime's own fetch and WebSocket ———
let page: Page = profile(PROFILE);
const fetched: string[] = [];
const sent: string[] = [];
let dialled = 0;
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  const url = input instanceof Request ? input.url : String(input);
  fetched.push(`${init?.method ?? "GET"} ${url}`);
  if (url === `${BROWSER}/json/list`) return new Response(JSON.stringify([{ id: "A", type: "page", url: page.url, webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/A" }]), { headers: { "content-type": "application/json" } });
  throw new Error(`nothing is listening at ${url}`);
}) as typeof fetch;
globalThis.WebSocket = class {
  on: Record<string, ((e: { data?: unknown }) => void)[]> = { open: [], message: [], close: [], error: [] };
  constructor(url: string) {
    dialled++;
    if (url !== "ws://127.0.0.1:9222/devtools/page/A") throw new Error(`no socket at ${url}`);
    queueMicrotask(() => this.emit("open", {}));
  }
  addEventListener(type: string, fn: (e: { data?: unknown }) => void) {
    (this.on[type] ??= []).push(fn);
  }
  emit(type: string, e: { data?: unknown }) {
    for (const f of this.on[type] ?? []) f(e);
  }
  send(text: string) {
    const m = JSON.parse(text) as { id: number; method: string; params?: Record<string, unknown> };
    sent.push(m.method);
    const result = m.method === "Runtime.evaluate" ? { result: { type: "string", value: page.run(String(m.params?.expression)) } } : {};
    queueMicrotask(() => this.emit("message", { data: JSON.stringify({ id: m.id, result }) }));
  }
  close() {}
} as never;

// ——— the object, as test/facebook-replies-state.test.ts builds it ———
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
const jarvis = new JarvisState(ctx, stateEnv);
await new Promise((r) => setTimeout(r, 0));

// ——— the Worker in front of it: sign-in is stood in for; the Facebook replies methods are the real object's ———
const asked: string[] = [];
const workerKv = new Map<string, unknown>();
const facade = {
  getSettings: async () => ({}),
  hubCall: async (method: string) => {
    throw new Error(`no hub method ${method}`);
  },
  consume: async () => ({ ok: true, n: 1 }),
  facebookRepliesStatus: (p: string) => (asked.push("status"), jarvis.facebookRepliesStatus(p)),
  facebookRepliesPreflight: (p: string) => (asked.push("preflight"), jarvis.facebookRepliesPreflight(p)),
  facebookRepliesProfileCard: (p: string, i: { pageId: unknown; postId: unknown }) => (asked.push("profile-card"), jarvis.facebookRepliesProfileCard(p, i)),
  facebookRepliesEnable: (p: string, i: { pageId: unknown; postIds: unknown }) => (asked.push("enable"), jarvis.facebookRepliesEnable(p, i)),
  facebookRepliesDisable: (p: string) => (asked.push("disable"), jarvis.facebookRepliesDisable(p)),
};
const workerEnv = {
  JARVIS_SHARED_SECRET: SECRET,
  TIMEZONE: "Asia/Kuala_Lumpur",
  STATE: { idFromName: () => "jarvis", get: () => facade },
  CONFIG: { get: async (k: string) => workerKv.get(k) ?? null, put: async (k: string, v: unknown) => void workerKv.set(k, v), delete: async (k: string) => void workerKv.delete(k) },
} as never;
const wctx = { waitUntil() {}, passThroughOnException() {} } as never;

async function call(credential: string, body: unknown, method = "POST") {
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
const tables = (s: Sql) => s.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").toArray().map((r) => String(r.name));
const CARD = { action: "profile-card", pageId: PAGE, postId: POST };

try {
  console.log("never configured: the owner's diagnostic reads anyway, structure only");
  {
    check("before: no table, nothing asked of the browser", tables(sql).length === 0 && fetched.length === 0 && dialled === 0);
    const alarmBefore = alarmAt;
    const storeBefore = JSON.stringify([...store]);
    const r = await call(SECRET, CARD);
    check("200, not stored", r.status === 200 && r.cache === "no-store", r);
    check(
      "the exact JSON: no-send, evidence only, structure mode, bound by links, the owner binding unverified",
      same(r.body, { noSend: true, evidenceOnly: true, mode: "structure", outcome: "read", reason: "read", postId: POST, view: "numeric", counts: { cards: 1, holders: 1, ownKeys: 1, otherKeys: 0 }, binding: "bound", owner: { outcome: "refused", reason: "profile-card-unverified" } }),
      r.body,
    );
    check("…the object asked once, for the diagnostic only (no status, preflight or enable)", same(asked, ["profile-card"]), asked);
    check("…the browser: its tab listed twice, one socket, one Runtime.evaluate, no input, no other method", same(fetched, [`GET ${BROWSER}/json/list`, `GET ${BROWSER}/json/list`]) && dialled === 1 && same(sent, ["Runtime.evaluate"]), { fetched, sent, dialled });
    check("…the reading ran no contract: no account, insights or owner selector", page.scripts.length === 1 && page.runs.card === 1 && !/data-test|\(card\) =>/.test(page.scripts[0]!));
    check("…nothing written: no table (config, claim, schedule, run), the alarm and storage unchanged", tables(sql).length === 0 && alarmAt === alarmBefore && JSON.stringify([...store]) === storeBefore, { tables: tables(sql), alarmAt, store: [...store.keys()] });
  }
  const alarmKept = alarmAt;

  console.log("\nit grants nothing: status, readiness and enable are exactly as before");
  {
    const s = await call(SECRET, null, "GET");
    check("status: not ready, not configured, no wake", s.status === 200 && s.body.ready === false && s.body.config === null && (s.body.schedule as { nextWake: unknown }).nextWake === null, s.body);
    const n = fetched.length;
    const e = await call(SECRET, { action: "enable", pageId: PAGE, postIds: [POST] });
    check("enable after it: 409, the contracts still missing, nothing written, the browser not asked", e.status === 409 && (e.body.missing as string[]).includes("exact.contracts") && (!tables(sql).includes("fb_autoreply_config") || sql.exec("SELECT 1 FROM fb_autoreply_config").toArray().length === 0) && fetched.length === n && alarmAt === alarmKept, { e: e.body, tables: tables(sql) });
  }

  console.log("\nthe page ID and post key are lookups only");
  {
    asked.length = 0;
    const n = fetched.length;
    for (const [what, body] of [
      ["a post key that is not one", { ...CARD, postId: "abc" }],
      ["a post's address for its key", { ...CARD, postId: postUrl(POST) }],
      ["a list of keys", { ...CARD, postId: [POST] }],
    ] as const) {
      const r = await call(SECRET, body);
      check(`${what}: 400, refused (bad-post-id), the bad key never echoed`, r.status === 400 && r.body.reason === "bad-post-id" && r.body.postId === null && r.body.counts === null, r.body);
    }
    const bp = await call(SECRET, { ...CARD, pageId: PROFILE });
    check("a page given as a profile address: 400, refused (bad-page-id)", bp.status === 400 && bp.body.reason === "bad-page-id", bp.body);
    check("…none of them asked the browser", fetched.length === n && dialled === 1, fetched.slice(n));

    page = profile(`${FB_ORIGIN}/profile.php?id=${OTHER_ID}`);
    const other = await call(SECRET, CARD);
    check("the tab on another numbered profile: 200, refused (not-own-profile), no counts", other.status === 200 && other.body.outcome === "refused" && other.body.reason === "not-own-profile" && other.body.counts === null && other.body.owner === null, other.body);
    page = profile(postUrl(POST));
    const thread = await call(SECRET, CARD);
    check("the tab on the post's thread: refused (not-profile-view)", thread.status === 200 && thread.body.reason === "not-profile-view", thread.body);

    page = profile(`${FB_ORIGIN}/examplepage`, `${FB_ORIGIN}/profile.php?id=${OTHER_ID}`);
    const claimed = await call(SECRET, { ...CARD, pageId: OTHER_ID });
    check("a vanity tab, a page ID matching the signed-in account: structure read, owner still unverified, never corroborated", claimed.status === 200 && claimed.body.view === "vanity" && claimed.body.binding === "bound" && same(claimed.body.owner, { outcome: "refused", reason: "profile-card-unverified" }), claimed.body);
    check("…every reading only a Runtime.evaluate, and still nothing written", sent.every((m) => m === "Runtime.evaluate") && tables(sql).length === 0 && alarmAt === alarmKept, { sent, tables: tables(sql) });
  }

  console.log("\nthe owner's alone");
  {
    asked.length = 0;
    const token = mintToken();
    const digest = await sha256Hex(token);
    workerKv.set(`dev:tok:${digest}`, { v: 2, id: "d_glass", name: "d_glass", scopes: ["*"], hint: "", digest, createdAt: 0 });
    const r = await call(token, CARD);
    check("a device holding every scope: 403, the object not asked", r.status === 403 && asked.length === 0, { r, asked });
    check("the object itself: null for anyone but the owner", (await jarvis.facebookRepliesProfileCard("u_sara", { pageId: PAGE, postId: POST })) === null);
  }
} finally {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
