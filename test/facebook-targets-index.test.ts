// /api/facebook/targets through the Worker's own entry (src/worker/index.ts): who reaches the structure
// diagnostic, what it refuses before the browser is asked anything, and what it makes of a browser that will
// not be read. test/facebook-targets.test.ts tests the reading itself; this is the wiring in front of it.
//
// The loader hook and the scripted sign-ins are test/handled-index.test.ts's. Everything here is synthetic:
// global fetch and global WebSocket are both replaced, so the only "browser" is a tab list and a scripted
// connection written below. Plain Node, nothing real fetched or dialled.
//   node test/facebook-targets-index.test.ts
import { registerHooks } from "node:module";
import { mintToken, sha256Hex } from "../src/worker/lib/devices.ts";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers") {
      return { url: "data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}", shortCircuit: true };
    }
    return next(spec, ctx);
  },
});
(globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair = class {};
// After the hook: a static import would be hoisted above it.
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
const MARK = "synthetic-marker-7f3a";
const ASK = { diagnose: "structure" };
// Passed as call()'s body to send a POST with no body at all. An explicit `undefined` cannot say that: a
// default parameter takes it for "not given" and sends ASK.
const NO_BODY = Symbol("no body");

// The family's sign-ins, by the digest of each session token.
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

// Devices, as lib/devices.ts keeps them in KV: by the digest of each token.
const kv = new Map<string, unknown>();
async function device(id: string, owner?: string): Promise<string> {
  const token = mintToken();
  const digest = await sha256Hex(token);
  kv.set(`dev:tok:${digest}`, { v: 2, id, name: id, scopes: ["*"], hint: "", digest, createdAt: 0, ...(owner ? { owner } : {}) });
  return token;
}

const state = {
  getSettings: async () => ({}),
  hubCall: async (method: string, args: unknown[]) => {
    if (method === "lookupSession") return sessions.get(String(args[0])) ?? null;
    if (method === "personView") return { space, name: String(args[0]), prefs: {}, cars: [], scopes: ["*"] };
    throw new Error(`no hub method ${method}`);
  },
  consume: async () => ({ ok: true, n: 1 }),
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

// The only thing fetch reaches: a scripted debugging port. Anything asked of it is counted.
const asked: string[] = [];
let answer: () => Response = () => {
  throw new Error("nothing is listening");
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  asked.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : String(input)}`);
  return answer();
}) as typeof fetch;
const list = (tabs: unknown): (() => Response) => () => new Response(JSON.stringify(tabs), { headers: { "content-type": "application/json" } });
const tab = (url: string, ws: string) => ({ id: "TAB1", type: "page", title: MARK, url, webSocketDebuggerUrl: ws });
const WS = "ws://127.0.0.1:9222/devtools/page/TAB1";
const FB = "https://www.facebook.com";

// The only thing a connection reaches: as much of a WebSocket as lib/browser.ts dialWebSocket uses (the pattern of
// test/browser.test.ts's), scripted a frame at a time. The runtime's own is replaced for the whole run, so no case
// here can open a real one.
type Script = { refuse?: boolean; onSend?: (s: Socket, text: string) => void };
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
    const refuse = script.refuse === true;
    setTimeout(() => (refuse ? (this.tell("error", {}), this.tell("close", {})) : this.tell("open", {})), 0);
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
/** The page's answer to the evaluation numbered `id`, as Chrome frames a string given by value. */
const frame = (value: unknown, id: unknown = 1): string => JSON.stringify({ id, result: { result: { type: typeof value, value } } });
const says = (...frames: string[]): Script => ({ onSend: (s) => void setTimeout(() => { for (const f of frames) s.tell("message", { data: f }); }, 0) });
const pageSays = (reason: string): string => JSON.stringify({ v: 1, ok: false, reason });

/** One request through the Worker's entry, as `credential` (none for a stranger). */
async function call(credential: string | null, method = "POST", q = "", body: unknown = ASK, env = withBrowser) {
  const headers: Record<string, string> = {};
  if (credential) headers["x-jarvis-key"] = credential;
  const sends = body !== NO_BODY && method !== "GET" && method !== "HEAD";
  if (sends) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`https://j.test/api/facebook/targets${q}`, { method, headers, ...(sends ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }) as never, env, ctx);
  const text = await r.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON: left empty, and the status says what it was */
  }
  return { status: r.status, body: parsed, text };
}
/** Says nothing is fit to reply to, whatever else it says. */
const unfit = (b: Record<string, unknown>): boolean => b.read === false && b.eligibleForPosting === 0 && b.timestamps === "unverified" && b.ownPost === "unverified";

try {
  console.log("/api/facebook/targets, through index.ts: who reaches it");
  {
    for (const [what, cred] of [
      ["no credential", null],
      ["a wrong owner key", "ABCDEFGHJKLMNPQRSTUW"],
      ["a session nobody holds", mintToken("jss1_")],
      ["a device token nobody holds", mintToken()],
    ] as const) {
      const r = await call(cred);
      check(`${what}: 401`, r.status === 401, r);
    }
    for (const [what, cred] of [
      ["a device holding every scope", await device("d_glass")],
      ["the owner's own device, holding every scope", await device("d_own", "u_first")],
      ["another admin's device", await device("d_ann", "u_ann")],
      ["another admin of the family", await signIn("u_ann", "admin", false)],
      ["an adult of the family, holding every scope", await signIn("u_sam", "adult", false)],
    ] as const) {
      const r = await call(cred);
      check(`${what}: 403, nothing read`, r.status === 403 && r.body.read !== true, r);
    }
    check("none of those asked the browser anything", asked.length === 0, asked);
  }

  console.log("\nthe owner, and what is refused before the browser is asked");
  {
    const first = await signIn("u_first", "admin", true);
    for (const [who, cred] of [["the owner key", SECRET], ["the first person, signed in", first]] as const) {
      for (const method of ["GET", "DELETE", "PUT"]) {
        const r = await call(cred, method);
        check(`${who}, ${method}: 405`, r.status === 405 && unfit(r.body), r);
      }
      const q = await call(cred, "POST", "?diagnose=structure");
      check(`${who}, something in the address: 400`, q.status === 400 && unfit(q.body), q);
      for (const [what, body] of [
        ["no body", NO_BODY],
        ["an empty object", {}],
        ["another word", { diagnose: "everything" }],
        ["a field beside it", { diagnose: "structure", url: "https://www.facebook.com/x" }],
        ["a list", [ASK]],
        ["not JSON", "diagnose=structure"],
        ["too long a body", { diagnose: "structure", pad: "x".repeat(2000) }],
      ] as const) {
        const r = await call(cred, "POST", "", body);
        check(`${who}, ${what}: 400`, r.status === 400 && unfit(r.body), r);
      }
      const none = await call(cred, "POST", "", ASK, noBrowser);
      check(`${who}, no browser set up: 404`, none.status === 404 && unfit(none.body), none);
    }
    check("none of those asked the browser anything", asked.length === 0, asked);
  }

  console.log("\na browser that is not read (synthetic tab lists)");
  {
    const cases: [string, () => Response, number, string][] = [
      ["a browser that does not answer", () => { throw new Error("nothing is listening"); }, 503, "browser-unreachable"],
      ["a browser answering 500", () => new Response(MARK, { status: 500 }), 503, "browser-unreachable"],
      ["what answers is not a debugging port", () => new Response(`<html>${MARK}</html>`), 503, "browser-unreachable"],
      ["a Facebook tab whose debugger address is another machine's", list([tab(`https://www.facebook.com/${MARK}`, "ws://203.0.113.9:9222/devtools/page/TAB1")]), 503, "browser-unreachable"],
      ["no tab open", list([]), 409, "no-tab"],
      ["the tab in front is somewhere else", list([tab(`https://example.test/${MARK}`, "ws://127.0.0.1:9222/devtools/page/TAB1")]), 409, "off-origin"],
      ["the tab in front only looks like Facebook", list([tab(`https://www.facebook.com.example.test/${MARK}`, "ws://127.0.0.1:9222/devtools/page/TAB1")]), 409, "off-origin"],
    ];
    // A connection, were one made, would be answered as a good page answers: so a refusal below is the code's own.
    script = says(frame('{"v":1,"ok":true,"candidates":1,"structured":1,"rejected":{}}'));
    for (const [what, reply, status, why] of cases) {
      asked.length = 0;
      sockets.length = 0;
      answer = reply;
      const r = await call(SECRET);
      check(`${what}: ${status}, ${why}`, r.status === status && r.body.side === "browser" && r.body.unsupported === why && unfit(r.body), r);
      check("…asked only for the tab list, once, and no connection made", asked.length === 1 && asked[0] === `GET ${BROWSER}/json/list` && sockets.length === 0, [asked, sockets.length]);
      check("…and says nothing of the tab", !r.text.includes(MARK) && !r.text.includes("example.test") && !r.text.includes("203.0.113.9"), r.text);
    }
  }

  console.log("\na debugger address that is not the port asked, or a tab that is no document of Facebook's");
  {
    const on = `${FB}/${MARK}`;
    const cases: [string, unknown, number, string][] = [
      ["the secure scheme where the port was asked in the clear", tab(on, "wss://127.0.0.1:9222/devtools/page/TAB1"), 503, "browser-unreachable"],
      ["an address that is not a WebSocket's", tab(on, "http://127.0.0.1:9222/devtools/page/TAB1"), 503, "browser-unreachable"],
      ["the port left out: the scheme's default, not the one asked", tab(on, "ws://127.0.0.1/devtools/page/TAB1"), 503, "browser-unreachable"],
      ["another port", tab(on, "ws://127.0.0.1:9223/devtools/page/TAB1"), 503, "browser-unreachable"],
      ["another name for the same machine", tab(on, "ws://localhost:9222/devtools/page/TAB1"), 503, "browser-unreachable"],
      ["another tab's address", tab(on, "ws://127.0.0.1:9222/devtools/page/TAB2"), 503, "browser-unreachable"],
      ["the browser's own address", tab(on, "ws://127.0.0.1:9222/devtools/browser/TAB1"), 503, "browser-unreachable"],
      ["a query on it", tab(on, `${WS}?${MARK}`), 503, "browser-unreachable"],
      ["a blob: address of Facebook's origin", tab(`blob:${FB}/3f1c2a9e-7b64-4d0a-9c1e-5a2b8d7e6f01`, WS), 409, "off-origin"],
      ["Facebook over http", tab(`http://www.facebook.com/${MARK}`, WS), 409, "off-origin"],
      ["Facebook on another port", tab(`${FB}:8443/${MARK}`, WS), 409, "off-origin"],
      ["Facebook's name only in the title", { ...tab(`https://example.test/${MARK}`, WS), title: "Facebook" }, 409, "off-origin"],
    ];
    for (const [what, listed, status, why] of cases) {
      asked.length = 0;
      sockets.length = 0;
      answer = list([listed]);
      const r = await call(SECRET);
      check(`${what}: ${status}, ${why}`, r.status === status && r.body.side === "browser" && r.body.unsupported === why && unfit(r.body), r);
      check("…the tab list once, and no connection made", asked.length === 1 && asked[0] === `GET ${BROWSER}/json/list` && sockets.length === 0, [asked, sockets.map((s) => s.url)]);
      check("…and says nothing of the tab", !r.text.includes(MARK) && !r.text.includes("3f1c2a9e") && !r.text.includes("example.test"), r.text);
    }
  }

  console.log("\na Facebook tab that is connected to (a stand-in WebSocket): 200, the page's 409, the browser's 503");
  {
    const first = await signIn("u_first", "admin", true);
    const GOOD = '{"v":1,"ok":true,"candidates":3,"structured":1,"rejected":{"nested":2}}';
    const WORDS = `${MARK} Aminah Zul: jumpa di 12 Jalan Bukit`;
    /** One request as the owner over `s`: what came back, and all that was asked of the browser for it. */
    const run = async (s: Script, cred: string = SECRET, title = MARK) => {
      asked.length = 0;
      sockets.length = 0;
      script = s;
      answer = list([{ ...tab(`${FB}/kedai/posts/77?${MARK}`, WS), title }, { ...tab(`${FB}/behind`, "ws://127.0.0.1:9222/devtools/page/TAB2"), id: "TAB2" }]);
      const r = await call(cred);
      const one = sockets[0];
      const sent = (one?.sent ?? []).map((t) => JSON.parse(t) as { id?: unknown; method?: unknown; params?: Record<string, unknown> });
      // The list once; one connection, to the tab in front; one evaluation, numbered 1, by value, awaiting nothing; hung up.
      const once = asked.length === 1 && asked[0] === `GET ${BROWSER}/json/list` && sockets.length === 1 && one?.url === WS;
      const read = sent.length === 1 && sent[0]?.id === 1 && sent[0].method === "Runtime.evaluate" && sent[0].params?.returnByValue === true && sent[0].params.awaitPromise === false && sent[0].params.userGesture === false;
      return { r, once, read, sent: sent.length, hungUp: (one?.closed ?? 0) >= 1, quiet: !r.text.includes(MARK) && !/Aminah|Jalan|kedai|TAB1/.test(r.text) };
    };
    const all = (o: { once: boolean; read: boolean; hungUp: boolean; quiet: boolean }): boolean => o.once && o.read && o.hungUp && o.quiet;

    for (const [who, cred] of [["the owner key", SECRET], ["the first person, signed in", first]] as const) {
      const ok = await run(says(frame(GOOD)), cred);
      check(`${who}, a page that answers counts: 200, read`, ok.r.status === 200 && ok.r.body.read === true && ok.r.body.candidates === 3 && ok.r.body.structured === 1 && JSON.stringify(ok.r.body.unsupported) === '{"nested":2}', ok.r);
      check("…still nothing fit to reply to, and no error", ok.r.body.eligibleForPosting === 0 && ok.r.body.timestamps === "unverified" && ok.r.body.ownPost === "unverified" && ok.r.body.error === undefined, ok.r.body);
      check("…the list once, one connection to the tab in front, one evaluation, hung up, nothing of the tab said", all(ok), ok);
    }
    const titles = [await run(says(frame(GOOD)), SECRET, ""), await run(says(frame(GOOD)), SECRET, "Log in to Facebook"), await run(says(frame(GOOD)), SECRET, "https://example.test/")];
    check("whatever the tab calls itself: the same 200", titles.every((t) => t.r.status === 200 && t.r.body.read === true && t.r.body.candidates === 3 && all(t)), titles.map((t) => t.r));

    const noise = await run(says(
      "not JSON",
      JSON.stringify({ method: "Page.javascriptDialogOpening", params: { message: WORDS } }),
      JSON.stringify({ method: "Runtime.consoleAPICalled", params: { args: [{ type: "string", value: WORDS }] } }),
      frame(WORDS, 2),
      frame(WORDS, "1"),
      JSON.stringify({ id: 7, error: { message: WORDS } }),
      frame(GOOD),
      frame(WORDS),
    ));
    check("frames that are not its answer, around its answer: 200 all the same, none answered", noise.r.status === 200 && noise.r.body.read === true && noise.r.body.candidates === 3 && all(noise), noise);

    for (const reason of ["auth-or-checkpoint", "off-origin", "page-loading", "navigated", "not-top-frame", "too-many-candidates", "page-error"]) {
      const p = await run(says(frame(pageSays(reason))));
      check(`the page answering ${reason}: 409, the page's side`, p.r.status === 409 && p.r.body.side === "page" && p.r.body.unsupported === reason && unfit(p.r.body) && all(p), p);
    }
    for (const [what, value] of [
      ["words of its own", WORDS],
      ["one of the browser's reasons", pageSays("no-answer")],
      ["the browser's other reason", pageSays("browser-unreachable")],
      ["counts that do not add up", '{"v":1,"ok":true,"candidates":3,"structured":3,"rejected":{"nested":2}}'],
      ["counts with a word of its own beside them", `{"v":1,"ok":true,"candidates":0,"structured":0,"rejected":{},"note":"${MARK}"}`],
    ] as const) {
      const p = await run(says(frame(value)));
      check(`the page answering ${what}: 409 unreadable, the page's side, never a 503`, p.r.status === 409 && p.r.body.side === "page" && p.r.body.unsupported === "unreadable" && unfit(p.r.body) && all(p), p);
    }

    const silent: [string, Script][] = [
      ["the browser refusing the evaluation (a CDP error)", says(JSON.stringify({ id: 1, error: { code: -32000, message: WORDS } }))],
      ["the script throwing in the page", says(JSON.stringify({ id: 1, result: { result: { type: "string", value: GOOD }, exceptionDetails: { text: WORDS } } }))],
      ["an answer that is not a string by value", says(JSON.stringify({ id: 1, result: { result: { type: "object", objectId: "1", description: WORDS } } }))],
      ["the browser hanging up instead of answering", { onSend: (s) => void setTimeout(() => s.tell("close", {}), 0) }],
      ["the connection failing instead", { onSend: (s) => void setTimeout(() => s.tell("error", {}), 0) }],
      ["only frames that are not its answer, then hanging up", { onSend: (s) => void setTimeout(() => (s.tell("message", { data: frame(WORDS, 2) }), s.tell("message", { data: new Uint8Array([1]) }), s.tell("close", {})), 0) }],
    ];
    for (const [what, s] of silent) {
      const p = await run(s);
      check(`${what}: 503, no answer, the browser's side`, p.r.status === 503 && p.r.body.side === "browser" && p.r.body.unsupported === "no-answer" && unfit(p.r.body) && all(p), p);
    }
    const shut = await run({ refuse: true });
    check("a connection the browser would not take: 503, no answer, nothing sent on it", shut.r.status === 503 && shut.r.body.side === "browser" && shut.r.body.unsupported === "no-answer" && unfit(shut.r.body) && shut.once && shut.sent === 0 && shut.quiet, shut);
  }
} finally {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
