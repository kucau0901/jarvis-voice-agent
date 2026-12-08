// /api/facebook/routing through the Worker's own entry (src/worker/index.ts): who reaches the no-send routing
// preview, what it refuses before the ledger or the browser is asked, that the ledger is only read, and that no
// comment's number comes back. test/facebook-targets.test.ts tests the reading itself.
//
// The harness is test/facebook-targets-index.test.ts's. Everything is synthetic: global fetch and global WebSocket
// are replaced, the STATE object is a stub that counts what is asked of it and throws on any write. Plain Node,
// nothing real fetched or dialled.
//   node test/facebook-routing-index.test.ts
import { registerHooks } from "node:module";
import { mintToken, sha256Hex } from "../src/worker/lib/devices.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";
import { ROUTING_SCRIPT } from "../src/worker/lib/facebook-targets.ts";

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

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 300)}`}`);
  }
}

const SECRET = "ABCDEFGHJKLMNPQRSTUV";
const BROWSER = "http://127.0.0.1:9222";
const ASK = { diagnose: "routing" };
const NO_BODY = Symbol("no body");

const sessions = new Map<string, unknown>();
const space = { id: "s_x", name: "Home", agentName: "Jarvis", createdAt: 0 };
async function signIn(id: string, role: string, first: boolean): Promise<string> {
  const token = mintToken("jss1_");
  sessions.set(await sha256Hex(token), {
    session: { id: `ses_${id}_${sessions.size}`, user: id, space: space.id, label: "test", via: "passkey", createdAt: 0, lastSeenAt: 0, expiresAt: Date.now() + 86_400_000 },
    user: { id, name: id, createdAt: 0, hasPin: false },
    member: { space: space.id, user: id, role, addedAt: 0, addedBy: "u_first" },
    scopes: ["*"],
    place: { space, first, prefs: {} },
  });
  return token;
}
const kv = new Map<string, unknown>();
async function device(id: string, owner?: string): Promise<string> {
  const token = mintToken();
  const digest = await sha256Hex(token);
  kv.set(`dev:tok:${digest}`, { v: 2, id, name: id, scopes: ["*"], hint: "", digest, createdAt: 0, ...(owner ? { owner } : {}) });
  return token;
}

// The owner's ledger, synthetic. Reads are counted; any write throws and is counted.
const LEDGER_ONLY = "200002"; // marked, never on the page
const HANDLED = "100002"; // marked, and on the page
let ledger: () => unknown[] = () => [
  { id: HANDLED, status: "manual", notedAt: 1 },
  { id: LEDGER_ONLY, status: "manual", notedAt: 2 },
];
const reads: string[] = [];
let writes = 0;
const state = {
  getSettings: async () => ({}),
  hubCall: async (method: string, args: unknown[]) => {
    if (method === "lookupSession") return sessions.get(String(args[0])) ?? null;
    if (method === "personView") return { space, name: String(args[0]), prefs: {}, cars: [], scopes: ["*"] };
    throw new Error(`no hub method ${method}`);
  },
  consume: async () => ({ ok: true, n: 1 }),
  handledList: async (person: string) => (reads.push(person), ledger()),
  handledMark: async () => {
    writes++;
    throw new Error("the routing preview must not mark");
  },
  handledForget: async () => {
    writes++;
    throw new Error("the routing preview must not forget");
  },
};
const bare = {
  JARVIS_SHARED_SECRET: SECRET,
  TIMEZONE: "Asia/Kuala_Lumpur",
  STATE: { idFromName: () => "jarvis", get: () => state },
  CONFIG: {
    get: async (k: string) => kv.get(k) ?? null,
    put: async (k: string, v: unknown) => void kv.set(k, v),
    delete: async (k: string) => void kv.delete(k),
  },
};
const withBrowser = { ...bare, BROWSER_URL: BROWSER } as never;
const noBrowser = bare as never;
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;

const asked: string[] = [];
let answer: () => Response = () => {
  throw new Error("nothing is listening");
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  asked.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : String(input)}`);
  return answer();
}) as typeof fetch;
const WS = "ws://127.0.0.1:9222/devtools/page/TAB1";
const tabs = () => new Response(JSON.stringify([{ id: "TAB1", type: "page", title: "x", url: "https://www.facebook.com/kedai/posts/77", webSocketDebuggerUrl: WS }]), { headers: { "content-type": "application/json" } });

type Script = { onSend?: (s: Socket, text: string) => void };
let script: Script = {};
const sockets: Socket[] = [];
class Socket {
  url: string;
  heard: Record<string, ((e: { data?: unknown }) => void)[]> = {};
  sent: string[] = [];
  closed = 0;
  constructor(url: string) {
    this.url = String(url);
    sockets.push(this);
    setTimeout(() => this.tell("open", {}), 0);
  }
  tell(type: string, e: { data?: unknown }): void {
    for (const fn of this.heard[type] ?? []) fn(e);
  }
  addEventListener(type: string, fn: (e: { data?: unknown }) => void): void {
    (this.heard[type] ??= []).push(fn);
  }
  send(text: string): void {
    this.sent.push(text);
    script.onSend?.(this, text);
  }
  close(): void {
    this.closed++;
  }
}
const realSocket = globalThis.WebSocket;
globalThis.WebSocket = Socket as never;
const frame = (value: unknown): string => JSON.stringify({ id: 1, result: { result: { type: typeof value, value } } });
const says = (value: string): Script => ({ onSend: (s) => void setTimeout(() => s.tell("message", { data: frame(value) }), 0) });

async function call(credential: string | null, method = "POST", q = "", body: unknown = ASK, env = withBrowser) {
  const headers: Record<string, string> = {};
  if (credential) headers["x-jarvis-key"] = credential;
  const sends = body !== NO_BODY && method !== "GET" && method !== "HEAD";
  if (sends) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`https://j.test/api/facebook/routing${q}`, { method, headers, ...(sends ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }) as never, env, ctx);
  const text = await r.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  return { status: r.status, body: parsed, text };
}
const unfit = (b: Record<string, unknown>): boolean => b.eligibleForPosting === 0 && b.timestamps === "unverified" && b.ownPost === "unverified" && b.freshness === "unverified";
const untouched = (): boolean => reads.length === 0 && asked.length === 0 && sockets.length === 0 && writes === 0;
const reset = (): void => void ((reads.length = 0), (asked.length = 0), (sockets.length = 0));

try {
  console.log("the gate");
  check("owner, for every method", ["GET", "POST", "PUT", "PATCH", "DELETE"].every((m) => requiredScope("/api/facebook/routing", m) === "owner"));

  console.log("\nwho reaches it");
  {
    for (const cred of [null, "ABCDEFGHJKLMNPQRSTUW", mintToken("jss1_"), mintToken()]) {
      const r = await call(cred);
      check("no or a wrong credential: 401", r.status === 401, r);
    }
    for (const [what, cred] of [
      ["a device holding every scope", await device("d_glass")],
      ["the owner's own device", await device("d_own", "u_first")],
      ["another admin of the family", await signIn("u_ann", "admin", false)],
      ["an adult holding every scope", await signIn("u_sam", "adult", false)],
    ] as const) {
      const r = await call(cred);
      check(`${what}: 403`, r.status === 403 && r.body.read !== true, r);
    }
    check("none of those read the ledger or asked the browser", untouched(), { reads, asked });
  }

  console.log("\nrefused before the ledger or the browser is asked");
  {
    const first = await signIn("u_first", "admin", true);
    for (const [who, cred] of [["the owner key", SECRET], ["the first person", first]] as const) {
      for (const method of ["GET", "DELETE", "PUT"]) {
        const r = await call(cred, method);
        check(`${who}, ${method}: 405`, r.status === 405 && unfit(r.body), r);
      }
      check(`${who}, something in the address: 400`, (await call(cred, "POST", "?diagnose=routing")).status === 400);
      for (const [what, body] of [
        ["no body", NO_BODY],
        ["the structure diagnostic's body", { diagnose: "structure" }],
        ["a field beside it", { diagnose: "routing", target: "100001" }],
        ["a list", [ASK]],
        ["not JSON", "diagnose=routing"],
      ] as const) {
        const r = await call(cred, "POST", "", body);
        check(`${who}, ${what}: 400`, r.status === 400 && unfit(r.body), r);
      }
      const none = await call(cred, "POST", "", ASK, noBrowser);
      check(`${who}, no browser set up: 404`, none.status === 404 && unfit(none.body), none);
    }
    check("none of those read the ledger or asked the browser", untouched(), { reads, asked });
  }

  console.log("\na damaged ledger: 500, and the browser never asked");
  {
    reset();
    const was = ledger;
    ledger = () => {
      throw new Error("handled ledger: what is stored is not a ledger");
    };
    answer = tabs;
    script = says("{}");
    const r = await call(SECRET);
    check("500, no detail", r.status === 500 && !r.text.includes("ledger:"), r);
    check("the ledger read once, the browser not at all, nothing written", reads.length === 1 && asked.length === 0 && sockets.length === 0 && writes === 0, { reads, asked });
    ledger = was;
  }

  console.log("\nthe preview, over a synthetic tab");
  {
    const GOOD = JSON.stringify({ v: 1, ok: true, candidates: 3, structured: 2, rejected: { nested: 1 }, ids: ["100001", HANDLED] });
    for (const cred of [SECRET, await signIn("u_first", "admin", true)]) {
      reset();
      answer = tabs;
      script = says(GOOD);
      const r = await call(cred);
      const sent = (sockets[0]?.sent ?? []).map((t) => JSON.parse(t) as { method?: string; params?: Record<string, unknown> });
      check("200: one handled by exact equality, one not", r.status === 200 && r.body.read === true && r.body.structured === 2 && r.body.handled === 1 && r.body.unhandled === 1 && r.body.candidates === 3, r);
      check("…nothing fit to reply to, freshness and ownership unverified", unfit(r.body) && r.body.diagnostic === "facebook-routing-preview", r.body);
      check("…no comment's number, from the page or the ledger", !/100001|100002|200002|"ids"/.test(r.text), r.text);
      check("…the owner's ledger read once, nothing written", reads.length === 1 && reads[0] === "owner" && writes === 0, { reads, writes });
      check("…the tab list once, one connection, one evaluation of ROUTING_SCRIPT, nothing else", asked.length === 1 && asked[0] === `GET ${BROWSER}/json/list` && sockets.length === 1 && sent.length === 1 && sent[0]!.method === "Runtime.evaluate" && sent[0]!.params?.expression === ROUTING_SCRIPT && sent[0]!.params?.userGesture === false, { asked, sent: sent.map((s) => s.method) });
    }

    reset();
    script = says(JSON.stringify({ v: 1, ok: true, candidates: 3, structured: 2, rejected: { nested: 1 } }));
    const old = await call(SECRET);
    check("a page answering the counts without numbers: 409 unreadable", old.status === 409 && old.body.side === "page" && old.body.unsupported === "unreadable" && unfit(old.body), old);

    reset();
    script = says(JSON.stringify({ v: 1, ok: true, candidates: 3, structured: 2, rejected: { nested: 1 }, ids: ["0100001", HANDLED] }));
    const zero = await call(SECRET);
    check("a number in another spelling: 409 unreadable, never matched loosely", zero.status === 409 && zero.body.unsupported === "unreadable" && !/100002/.test(zero.text), zero);

    reset();
    ledger = () => [];
    script = says(GOOD);
    const empty = await call(SECRET);
    check("an empty ledger: every structured row unhandled", empty.status === 200 && empty.body.handled === 0 && empty.body.unhandled === 2, empty);
  }
  check("nothing was written to the ledger, in any case", writes === 0, writes);
} finally {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
