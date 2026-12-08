// /api/facebook/handled through the Worker's own entry (src/worker/index.ts): the credential, the lock, the
// hours, the scope gate and the route's own check, composed as a request meets them, and what index.ts makes of
// a ledger that will not read. test/handled.test.ts tests each part alone; this is the wiring between them.
//
// index.ts exports the Durable Object (state.ts), which imports "cloudflare:workers": a module hook stands a bare
// DurableObject in for it, as test/state-object.test.ts does. The object itself is not run: STATE here is a
// StateHost over a Map, with the family's sign-ins scripted. Plain Node, nothing fetched.
import { registerHooks } from "node:module";
import { StateHost, type Storage } from "../src/worker/lib/state-host.ts";
import { HANDLED_MAX, type HandledEntry } from "../src/worker/lib/handled.ts";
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

const KEY = "handled:facebook:owner";
const A = "1234567890123456";
const B = "9876543210987654";
const SECRET = "ABCDEFGHJKLMNPQRSTUV";

// Storage, counting what is written to it.
const m = new Map<string, unknown>();
let puts = 0;
const storage: Storage = {
  get: async <T,>(k: string) => structuredClone(m.get(k)) as T | undefined,
  put: async (k: string, v: unknown) => {
    puts++;
    m.set(k, structuredClone(v));
  },
  delete: async (k: string) => m.delete(k),
  list: async <T,>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
} as Storage;
const host = new StateHost(storage, {} as never);

// The family's sign-ins, by the digest of each session token (lib/hub-client.ts sessionFor).
const sessions = new Map<string, unknown>();
const space = { id: "s_x", name: "Home", agentName: "Jarvis", createdAt: 0 };
async function signIn(id: string, role: string, first: boolean, more: { locked?: boolean; access?: unknown; noPlace?: boolean } = {}): Promise<string> {
  const token = mintToken("jss1_");
  sessions.set(await sha256Hex(token), {
    session: { id: `ses_${id}_${sessions.size}`, user: id, space: space.id, label: "test", via: "passkey", createdAt: 0, lastSeenAt: 0, expiresAt: Date.now() + 86_400_000, ...(more.locked ? { locked: true } : {}) },
    user: { id, name: id, createdAt: 0, hasPin: !!more.locked },
    member: { space: space.id, user: id, role, addedAt: 0, addedBy: "u_first" },
    scopes: ["*"],
    ...(more.noPlace ? {} : { place: { space, first, prefs: {}, ...(more.access ? { access: more.access } : {}) } }),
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
  handledList: (person: string) => host.handledList(person),
  handledMark: (person: string, ids: string[]) => host.handledMark(person, ids),
  handledForget: (person: string, id: string) => host.handledForget(person, id),
};
const env = {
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

/** One request through the Worker's entry, as `credential` (none for a stranger). */
async function call(credential: string | null, method: string, q = "", body?: unknown, path = "/api/facebook/handled") {
  const headers: Record<string, string> = {};
  if (credential) headers["x-jarvis-key"] = credential;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await worker.fetch(new Request(`https://j.test${path}${q}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }) as never, env, ctx);
  const text = await r.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON: left empty, and the status says what it was */
  }
  return { status: r.status, body: parsed, text };
}
/** GET, POST and DELETE as one caller: each one's status, and its error. */
async function all(credential: string | null) {
  return [await call(credential, "GET"), await call(credential, "POST", "", { target: B }), await call(credential, "DELETE", `?target=${A}`)];
}
const stored = () => JSON.stringify(m.get(KEY) ?? null);

console.log("/api/facebook/handled, through index.ts");
{
  // The owner key: through every gate, to the route.
  const empty = await call(SECRET, "GET");
  check("the owner key, GET: 200, the empty ledger", empty.status === 200 && JSON.stringify(empty.body.items) === "[]" && empty.body.max === HANDLED_MAX, empty);
  const made = await call(SECRET, "POST", "", { target: `https://www.facebook.com/somepage/posts/1?comment_id=${A}` });
  check("the owner key, POST: 201, marked manual in the owner's ledger", made.status === 201 && (m.get(KEY) as HandledEntry[] | undefined)?.[0]?.id === A && (m.get(KEY) as HandledEntry[])[0]!.status === "manual" && puts === 1, made);
  const marked = stored();

  // No credential, or a wrong one: stopped before the lock, the gate and the route.
  for (const [what, cred] of [
    ["no credential", null],
    ["a wrong owner key", "ABCDEFGHJKLMNPQRSTUW"],
    ["a session nobody holds", mintToken("jss1_")],
    ["a device token nobody holds", mintToken()],
  ] as const) {
    const got = await all(cred);
    check(`${what}: 401 for reading, marking and removing`, got.every((r) => r.status === 401), got.map((r) => r.status));
  }

  // The first person, signed in: the owner's ledger.
  const first = await signIn("u_first", "admin", true);
  const seen = await call(first, "GET");
  check("the first person, signed in: 200, the same ledger", seen.status === 200 && JSON.stringify((seen.body.items as HandledEntry[]).map((e) => e.id)) === JSON.stringify([A]), seen);
  const one = await call(first, "GET", `?target=${A}`);
  check("…and GET ?target= answers for that comment", one.status === 200 && one.body.handled === true && one.body.id === A, one);

  // Everyone else: 403, at the gate (members who are not admins, every device) or at the route (another admin).
  const gate: [string, string, RegExp][] = [
    ["another admin of the family", await signIn("u_ann", "admin", false), /owner's alone/],
    ["an admin whose place in the family is not known", await signIn("u_first", "admin", true, { noPlace: true }), /owner's alone/],
    ["the first person, no longer an admin", await signIn("u_first", "adult", true), /only a family admin/],
    ["an adult of the family, holding every scope", await signIn("u_sam", "adult", false), /only a family admin/],
    ["a child", await signIn("u_kid", "child", false), /only a family admin/],
    ["a guest", await signIn("u_guest", "guest", false), /only a family admin/],
    ["the owner's own device, holding every scope", await device("d_glass"), /owner credential required/],
    ["an admin's device", await device("d_ann", "u_ann"), /owner credential required/],
  ];
  for (const [what, cred, why] of gate) {
    const got = await all(cred);
    check(`${what}: 403 for reading, marking and removing`, got.every((r) => r.status === 403 && why.test(String(r.body.error))), got.map((r) => [r.status, r.body.error]));
  }

  // A locked profile, the first person's included: nothing until its PIN is given.
  const locked = await all(await signIn("u_first", "admin", true, { locked: true }));
  check("the first person's profile, locked on a shared screen: 423 for all three", locked.every((r) => r.status === 423 && r.body.locked === true), locked.map((r) => r.status));

  // Outside what an admin's limits allow (lib/access.ts): refused before the route.
  const ended = await all(await signIn("u_first", "admin", true, { access: { until: 1 } }));
  check("the first person, their access ended: 403 for all three, as outside it", ended.every((r) => r.status === 403 && r.body.outside === true), ended.map((r) => [r.status, r.body]));

  check("none of those read out a mark", [...locked, ...ended].every((r) => !r.text.includes(A)));
  check("…and none of them wrote: the ledger is as the owner left it, in one write", stored() === marked && puts === 1 && [...m.keys()].join() === KEY, { puts, keys: [...m.keys()] });

  // Only this address: nothing beside it reaches the route.
  for (const path of ["/api/facebook/handled/", "/api/facebook/handled/x", "/api/facebook"]) {
    const r = await call(SECRET, "GET", "", undefined, path);
    check(`${path}: 404, even for the owner`, r.status === 404 && !r.text.includes(A), r);
  }

  // The route's own refusals, as the Worker answers them.
  const reply = await call(SECRET, "DELETE", `?target=https://www.facebook.com/x?comment_id=${A}&reply_comment_id=${B}`);
  check("DELETE with an unencoded reply link: 400, the parent's mark kept", reply.status === 400 && stored() === marked && puts === 1, reply);
  const twice = await call(SECRET, "GET", `?target=${A}&target=${B}`);
  check("GET with target twice: 400, no comment answered for", twice.status === 400 && !("handled" in twice.body), twice);
  const absent = await call(SECRET, "DELETE", "?target=77777");
  check("DELETE one never marked: 404", absent.status === 404 && puts === 1, absent);
}

console.log("\na ledger that will not read, through index.ts");
{
  const log = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  try {
    for (const [what, raw] of [
      ["null", null],
      ["not a list", { id: A, status: "manual", notedAt: 1 }],
      ["an entry marked verified", [{ id: A, status: "verified", notedAt: 1 }]],
      ["an entry with a field of its own", [{ id: A, status: "manual", notedAt: 1, postedBy: "someone" }]],
      ["one comment twice", [{ id: A, status: "manual", notedAt: 1 }, { id: A, status: "manual", notedAt: 2 }]],
    ] as const) {
      m.set(KEY, structuredClone(raw));
      const was = stored();
      const before = puts;
      const got = [await call(SECRET, "GET"), await call(SECRET, "GET", `?target=${A}`), await call(SECRET, "POST", "", { target: B }), await call(SECRET, "DELETE", `?target=${A}`)];
      check(`stored as ${what}: 500 for GET, POST and DELETE, saying nothing of what is stored`, got.every((r) => r.status === 500 && r.body.error === "internal error" && !/verified|someone|items|handled/.test(r.text.replace("internal error", ""))), got.map((r) => [r.status, r.text]));
      check("…and nothing written over it", stored() === was && puts === before);
    }
    check("…each logged for the owner to find", logged.some((l) => /handled ledger/.test(l)), logged.slice(0, 2));

    // A removal that did not take: 500, not the 404 of a comment that was not marked.
    m.set(KEY, [{ id: A, status: "manual", notedAt: 1 }]);
    const put = storage.put;
    storage.put = async () => {};
    const stuck = await call(SECRET, "DELETE", `?target=${A}`);
    const still = await call(SECRET, "GET", `?target=${A}`);
    storage.put = put;
    check("DELETE whose removal did not take: 500, not 404", stuck.status === 500, stuck);
    check("…and the comment is still reported handled", still.status === 200 && still.body.handled === true, still);
  } finally {
    console.error = log;
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
