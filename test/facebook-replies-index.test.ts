// /api/facebook/replies through the Worker's own entry (src/worker/index.ts): who reaches the owner's Facebook replies
// status, no-send preflight, enable and disable, and what is refused before the object is asked. The harness is
// test/facebook-routing-index.test.ts's: the STATE object is a stub that records what is asked of it. What the object
// does is tested in test/facebook-replies-runtime.test.ts and test/facebook-replies-state.test.ts. Plain Node, nothing
// real fetched or dialled.
//
//   node test/facebook-replies-index.test.ts
import { registerHooks } from "node:module";
import { mintToken, sha256Hex } from "../src/worker/lib/devices.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";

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
const NO_BODY = Symbol("no body");
const PAGE = "100000000001";
const POST = "200000000001";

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

/** What the object was asked, in order: method and person. */
const asked: string[] = [];
let enableAnswer: Record<string, unknown> = { ok: false, status: 409, error: "not turned on: not every part is verified", missing: ["exact.contracts"] };
let cardAnswer: Record<string, unknown> = { noSend: true, evidenceOnly: true, outcome: "refused", reason: "no-tab" };
const CARD = { action: "profile-card", pageId: PAGE, postId: POST };
const state = {
  getSettings: async () => ({}),
  hubCall: async (method: string, args: unknown[]) => {
    if (method === "lookupSession") return sessions.get(String(args[0])) ?? null;
    if (method === "personView") return { space, name: String(args[0]), prefs: {}, cars: [], scopes: ["*"] };
    throw new Error(`no hub method ${method}`);
  },
  consume: async () => ({ ok: true, n: 1 }),
  facebookRepliesStatus: async (p: string) => (asked.push(`status ${p}`), { ready: false, missing: ["exact.contracts"] }),
  facebookRepliesPreflight: async (p: string) => (asked.push(`preflight ${p}`), { noSend: true, read: true }),
  facebookRepliesProfileCard: async (p: string, input: unknown) => (asked.push(`profile-card ${p} ${JSON.stringify(input)}`), cardAnswer),
  facebookRepliesEnable: async (p: string, input: unknown) => (asked.push(`enable ${p} ${JSON.stringify(input)}`), enableAnswer),
  facebookRepliesDisable: async (p: string) => (asked.push(`disable ${p}`), { ok: true, active: false }),
};
const envOf = {
  JARVIS_SHARED_SECRET: SECRET,
  TIMEZONE: "Asia/Kuala_Lumpur",
  STATE: { idFromName: () => "jarvis", get: () => state },
  CONFIG: {
    get: async (k: string) => kv.get(k) ?? null,
    put: async (k: string, v: unknown) => void kv.set(k, v),
    delete: async (k: string) => void kv.delete(k),
  },
} as never;
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;

const realFetch = globalThis.fetch;
const fetched: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  fetched.push(String(input instanceof Request ? input.url : input));
  throw new Error("nothing is listening");
}) as typeof fetch;

async function call(credential: string | null, method = "POST", body: unknown = { action: "preflight" }, q = "") {
  const headers: Record<string, string> = {};
  if (credential) headers["x-jarvis-key"] = credential;
  const sends = body !== NO_BODY && method !== "GET" && method !== "HEAD";
  if (sends) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`https://j.test/api/facebook/replies${q}`, { method, headers, ...(sends ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }) as never, envOf, ctx);
  const text = await r.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  return { status: r.status, body: parsed, text, cache: r.headers.get("cache-control") };
}

try {
  console.log("the gate");
  check("owner, for every method", ["GET", "POST", "PUT", "PATCH", "DELETE"].every((m) => requiredScope("/api/facebook/replies", m) === "owner"));

  console.log("\nwho reaches it");
  {
    for (const cred of [null, "ABCDEFGHJKLMNPQRSTUW", mintToken("jss1_"), mintToken()]) check("no or a wrong credential: 401", (await call(cred)).status === 401);
    for (const [what, cred] of [
      ["a device holding every scope", await device("d_glass")],
      ["the owner's own device", await device("d_own", "u_first")],
      ["another admin of the family", await signIn("u_ann", "admin", false)],
      ["an adult holding every scope", await signIn("u_sam", "adult", false)],
    ] as const) {
      for (const [method, body] of [["GET", NO_BODY], ["POST", { action: "preflight" }], ["POST", CARD], ["POST", { action: "enable", pageId: PAGE, postIds: [POST] }], ["POST", { action: "disable" }]] as const) {
        const r = await call(cred, method, body);
        check(`${what}, ${method} ${JSON.stringify(body === NO_BODY ? null : body)}: 403`, r.status === 403, r);
      }
    }
    check("none of those asked the object", asked.length === 0, asked);
  }

  console.log("\nrefused before the object is asked");
  {
    const first = await signIn("u_first", "admin", true);
    for (const [who, cred] of [["the owner key", SECRET], ["the first person", first]] as const) {
      for (const method of ["PUT", "DELETE", "PATCH"]) check(`${who}, ${method}: 405`, (await call(cred, method)).status === 405);
      check(`${who}, something in the address: 400`, (await call(cred, "GET", NO_BODY, "?action=enable")).status === 400);
      for (const [what, body] of [
        ["no body", NO_BODY],
        ["an unknown action", { action: "send" }],
        ["preflight with a field beside it", { action: "preflight", commentId: "500000000001" }],
        ["disable with a field beside it", { action: "disable", force: true }],
        ["profile-card without its page", { action: "profile-card", postId: POST }],
        ["profile-card with a list of posts", { action: "profile-card", pageId: PAGE, postIds: [POST] }],
        ["profile-card with an address beside it", { ...CARD, url: `https://www.facebook.com/profile.php?id=${PAGE}` }],
        ["profile-card claiming who is signed in", { ...CARD, accountId: PAGE }],
        ["enable without its posts", { action: "enable", pageId: PAGE }],
        ["enable with a field more", { action: "enable", pageId: PAGE, postIds: [POST], verified: true }],
        ["a list", [{ action: "disable" }]],
        ["not JSON", "action=disable"],
      ] as const) {
        const r = await call(cred, "POST", body);
        check(`${who}, ${what}: 400`, r.status === 400, r);
      }
    }
    check("none of those asked the object", asked.length === 0, asked);
  }

  console.log("\nthe owner's four requests, forwarded as the owner");
  {
    for (const cred of [SECRET, await signIn("u_first", "admin", true)]) {
      asked.length = 0;
      const s = await call(cred, "GET", NO_BODY);
      check("GET: the status, not stored", s.status === 200 && s.body.ready === false && s.cache === "no-store", s);
      const p = await call(cred, "POST", { action: "preflight" });
      check("preflight: 200, no-send", p.status === 200 && p.body.noSend === true, p);
      enableAnswer = { ok: false, status: 409, error: "not turned on: not every part is verified", missing: ["exact.contracts"] };
      const e = await call(cred, "POST", { action: "enable", pageId: PAGE, postIds: [POST] });
      check("enable refused by the object: 409, with what is missing", e.status === 409 && (e.body.missing as string[])[0] === "exact.contracts", e);
      enableAnswer = { ok: false, status: 400, error: "give the page's numeric ID", missing: [] };
      check("enable with a bad page, as the object says: 400", (await call(cred, "POST", { action: "enable", pageId: "x", postIds: [POST] })).status === 400);
      enableAnswer = { ok: true, since: 1, gen: 1 };
      check("enable proved by the object: 200", (await call(cred, "POST", { action: "enable", pageId: PAGE, postIds: [POST] })).status === 200);
      const d = await call(cred, "POST", { action: "disable" });
      check("disable: 200, off", d.status === 200 && d.body.active === false, d);
      check("…each asked once, as the owner, the enable's two fields only", asked.length === 6 && asked.every((a) => / owner( |$)/.test(a)) && asked[2] === `enable owner ${JSON.stringify({ pageId: PAGE, postIds: [POST] })}`, asked);
      asked.length = 0;
      cardAnswer = { noSend: true, evidenceOnly: true, outcome: "refused", reason: "no-tab" };
      const c = await call(cred, "POST", CARD);
      check("profile-card: 200 with the object's answer, not stored, asked once as the owner with its two lookups only", c.status === 200 && c.body.reason === "no-tab" && c.cache === "no-store" && asked.length === 1 && asked[0] === `profile-card owner ${JSON.stringify({ pageId: PAGE, postId: POST })}`, { c, asked });
      cardAnswer = { noSend: true, evidenceOnly: true, outcome: "refused", reason: "bad-post-id" };
      const cb = await call(cred, "POST", { ...CARD, postId: "abc" });
      check("profile-card the object finds malformed: 400 with its answer", cb.status === 400 && cb.body.reason === "bad-post-id", cb);
    }
    check("nothing fetched by the route itself", fetched.length === 0, fetched);
  }
} finally {
  globalThis.fetch = realFetch;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
