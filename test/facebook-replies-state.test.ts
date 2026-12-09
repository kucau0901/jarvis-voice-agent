// Facebook replies inside the Durable Object itself (src/worker/state.ts), loaded in Node as test/state-object.test.ts
// loads it: the alarm and rearm() with Facebook replies never configured, refused, enabled in storage with the
// production contracts (none), preflighted, disabled, and after a restart. Global fetch and WebSocket are replaced
// and counted: the browser is only ever asked by the owner's preflight, and only to list its tabs; no model is asked;
// other alarms are set exactly as before. Plain Node, nothing real fetched or dialled.
//
//   node test/facebook-replies-state.test.ts
import { registerHooks } from "node:module";
import { memorySql } from "./sql.ts";
import { makeAlert } from "../src/worker/lib/alerts.ts";
import { enable, readConfig } from "../src/worker/lib/facebook-autoreply.ts";
import { STOP } from "../src/worker/lib/facebook-replies-runtime.ts";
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

const BROWSER = "http://127.0.0.1:9222";
const PAGE = "100000000001";
const POST = "200000000001";

let alarmAt: number | null = null;
const sql = memorySql();
function fakeStorage() {
  const m = new Map<string, unknown>();
  return {
    get: async (k: string | string[]) => (Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, structuredClone(m.get(x))])) : structuredClone(m.get(k))),
    put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    delete: async (k: string | string[]) => (Array.isArray(k) ? k.filter((x) => m.delete(x)).length : m.delete(k)),
    list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    getAlarm: async () => alarmAt,
    setAlarm: async (t: number) => void (alarmAt = t),
    deleteAlarm: async () => void (alarmAt = null),
    sql,
  };
}
const kv = new Map<string, string>();
const env = {
  CONFIG: {
    get: async (k: string) => kv.get(k) ?? null,
    put: async (k: string, v: string) => void kv.set(k, v),
    delete: async (k: string) => void kv.delete(k),
    list: async () => ({ keys: [], list_complete: true }),
  },
  ALERT_ORDER: "live",
  BROWSER_URL: BROWSER,
} as never;
const storage = fakeStorage();
const going: Promise<unknown>[] = [];
const ctx = {
  storage,
  blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn(),
  setWebSocketAutoResponse() {},
  waitUntil: (p: Promise<unknown>) => void going.push(p),
  getWebSockets: () => [],
  acceptWebSocket: () => {},
} as never;

// Everything fetched or dialled, counted. The browser lists no tab; anything else is refused.
const fetched: string[] = [];
let dialled = 0;
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  const url = input instanceof Request ? input.url : String(input);
  fetched.push(`${init?.method ?? "GET"} ${url}`);
  if (url === `${BROWSER}/json/list`) return new Response("[]", { headers: { "content-type": "application/json" } });
  throw new Error(`nothing is listening at ${url}`);
}) as typeof fetch;
globalThis.WebSocket = class {
  constructor() {
    dialled++;
    throw new Error("no socket in this test");
  }
} as never;
const browserAsked = () => fetched.filter((f) => f.includes("127.0.0.1:9222"));
const modelAsked = () => fetched.filter((f) => /openai|chatgpt/i.test(f));
const tables = (s: Sql) => s.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'fb_%' ORDER BY name").toArray().map((r) => String(r.name));
const runs = () => (tables(sql).includes("fb_replies_runs") ? sql.exec("SELECT outcome FROM fb_replies_runs").toArray() : []);

try {
  const jarvis = new JarvisState(ctx, env);
  await new Promise((r) => setTimeout(r, 0));

  console.log("never configured: the default path");
  {
    await jarvis.alarm();
    await Promise.all(going);
    check("an alarm with nothing due: no alarm left set", alarmAt === null, alarmAt);
    check("…the browser not asked, no socket, no model", browserAsked().length === 0 && dialled === 0 && modelAsked().length === 0, fetched);
    check("…and no Facebook table created", tables(sql).length === 0, tables(sql));
  }

  console.log("\nexisting alarms are unaffected");
  const until = Date.now() + 30 * 60_000;
  {
    const alert = makeAlert({ text: "held for later" }, "test", Date.now());
    await jarvis.hold(alert!, until);
    check("a held alert points the one alarm at its time, as before", alarmAt === until, alarmAt);
  }

  console.log("\nthe owner's methods, with the production contracts");
  {
    const s = await jarvis.facebookRepliesStatus("owner");
    check("status: not ready, the missing contracts named, not configured, no wake, how to stop it", !!s && s.ready === false && (s.missing as string[]).includes("exact.contracts") && (s.missing as string[]).includes("source.actingPage") && s.config === null && (s.schedule as { nextWake: unknown }).nextWake === null && same(s.stop, STOP), s);
    check("…anyone else: null, for every method", (await jarvis.facebookRepliesStatus("u_sara")) === null && (await jarvis.facebookRepliesPreflight("u_sara")) === null && (await jarvis.facebookRepliesEnable("u_sara", { pageId: PAGE, postIds: [POST] })) === null && (await jarvis.facebookRepliesDisable("u_sara")) === null);
    const e = await jarvis.facebookRepliesEnable("owner", { pageId: PAGE, postIds: [POST] });
    check("enable: refused, 409, nothing written", !!e && e.ok === false && e.status === 409 && (!tables(sql).includes("fb_autoreply_config") || readConfig(sql, "owner") === null), e);
    check("…the alarm left as it was, the browser and model not asked", alarmAt === until && browserAsked().length === 0 && modelAsked().length === 0 && dialled === 0, { alarmAt, fetched });
  }

  console.log("\nenabled in storage anyway (no route can now): the missing readiness still wins");
  {
    enable(sql, "owner", { pageId: PAGE, postIds: [POST] }, Date.now() - 60_000);
    await jarvis.hold(makeAlert({ text: "another" }, "test", Date.now())!, until + 1000);
    check("rearm: the alarm is the held alert's, not a Facebook wake", alarmAt === until, alarmAt);
    await jarvis.alarm();
    await Promise.all(going);
    check("an alarm: no Facebook run recorded, the browser and model not asked", runs().length === 0 && browserAsked().length === 0 && modelAsked().length === 0 && dialled === 0, { runs: runs(), fetched });
    check("…and the held alert's alarm is still set", alarmAt === until, alarmAt);
    const s = await jarvis.facebookRepliesStatus("owner");
    check("status: on in storage, not ready, no wake", !!s && s.active === true && s.ready === false && (s.schedule as { nextWake: unknown }).nextWake === null, s);
  }

  console.log("\nthe no-send preflight");
  {
    const before = fetched.length;
    const p = await jarvis.facebookRepliesPreflight("owner");
    const probe = p?.probe as Record<string, unknown>;
    check("no-send; the browser listed no tab, so both readings refused at the browser", !!p && p.noSend === true && p.read === true && probe.ok === false && probe.refused === "no-tab" && probe.side === "browser", p);
    const asked = fetched.slice(before);
    check("…all it asked of anything was the browser's tab list: no socket, no model", asked.length > 0 && asked.every((f) => f === `GET ${BROWSER}/json/list`) && dialled === 0, asked);
    check("…no run recorded, no schedule written, the alarm unchanged", runs().length === 0 && (!tables(sql).includes("fb_replies_sched") || sql.exec("SELECT 1 FROM fb_replies_sched").toArray().length === 0) && alarmAt === until);
  }

  console.log("\ndisable, and a restart");
  {
    const d = await jarvis.facebookRepliesDisable("owner");
    check("disable: off; the alarm still the held alert's", !!d && d.active === false && readConfig(sql, "owner")?.enabled === false && alarmAt === until, { d, alarmAt });
    const fresh = new JarvisState(ctx, env);
    await new Promise((r) => setTimeout(r, 0));
    const s = await fresh.facebookRepliesStatus("owner");
    check("restarted: the saved scope kept, off, no wake", !!s && same(s.config && { enabled: (s.config as { enabled: boolean }).enabled, pageId: (s.config as { pageId: string }).pageId }, { enabled: false, pageId: PAGE }) && (s.schedule as { nextWake: unknown }).nextWake === null, s);
    const n = browserAsked().length;
    await fresh.alarm();
    await Promise.all(going);
    check("…its alarm asks nothing of the browser or a model, and keeps the held alert's time", browserAsked().length === n && modelAsked().length === 0 && alarmAt === until, { fetched, alarmAt });
  }
} finally {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
