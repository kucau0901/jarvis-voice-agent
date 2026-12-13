import { HubHost } from "../src/worker/lib/hub.ts";
import { _clearSessionCache } from "../src/worker/lib/hub-client.ts";
import { authorize, grantsOf, isAdmin, personOf, whoOf, type Principal } from "../src/worker/lib/auth.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";
import { create as createDevice, lookup, sha256Hex } from "../src/worker/lib/devices.ts";
import { deviceWho, personOfWho } from "../src/worker/lib/context.ts";
import { narrow } from "../src/worker/lib/scopes.ts";
import { handleAuth, handleHub } from "../src/worker/routes/hub.ts";
import { handleV1 } from "../src/worker/routes/v1.ts";
import { makeFake, register, signIn } from "./fake-authenticator.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 300) : "");
  }
}

function fakeStorage() {
  const m = new Map<string, unknown>();
  return {
    get: async <T,>(k: string) => (m.has(k) ? (structuredClone(m.get(k)) as T) : undefined),
    put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    delete: async (k: string) => m.delete(k),
    list: async <T,>({ prefix }: { prefix: string }) =>
      new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
  };
}

const kv = new Map<string, string>();
const forgotten: string[] = [];
/** Sign-ins whose open screens the object was told to close (routes/hub.ts). */
const closed: string[] = [];
/** And what each was told: "signed out", or "locked" on a shared screen. */
const closedWhy: string[] = [];
const peopleStorage = fakeStorage();
const people = new HubHost(peopleStorage);
const env = {
  JARVIS_SHARED_SECRET: "NOTAREALKEY12345",
  CONFIG: {
    get: async (k: string, t?: unknown) => {
      const v = kv.get(k);
      if (v === undefined) return null;
      const json = t === "json" || (typeof t === "object" && t !== null && (t as { type?: string }).type === "json");
      return json ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => void kv.set(k, v),
    delete: async (k: string) => void kv.delete(k),
  },
  // The Durable Object, as the Worker reaches it: one hubCall for everything.
  STATE: {
    idFromName: () => "jarvis",
    get: () => ({
      hubCall: (m: string, a: unknown[]) => (people as unknown as Record<string, (...x: unknown[]) => unknown>)[m]!(...a),
      forgetDevice: async (who: string) => void forgotten.push(who),
      closeSession: async (session: string, why = "signed out") => {
        closed.push(session);
        closedWhy.push(why);
      },
      forgetMember: async () => {},
    }),
  },
} as never;

const SITE = "https://jarvis.example.com";
const call = async (path: string, body?: unknown, o: { method?: string; origin?: string; principal?: Principal } = {}) => {
  const req = new Request(SITE + path, {
    method: o.method ?? (body === undefined ? "GET" : "POST"),
    headers: { origin: o.origin ?? SITE, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = o.principal ? await handleHub(req, env, o.principal) : await handleAuth(req, env);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const who = async (token: string) => {
  const r = await authorize(new Request(SITE + "/api/health", { headers: { authorization: `Bearer ${token}` } }), env);
  return r.ok ? r.principal : null;
};
const want = (challenge: string) => ({ challenge, origin: SITE, rpId: "jarvis.example.com" });

/** Join with an invite the way the app does: look, get options, make a passkey, send it. */
async function join(token: string, name: string) {
  const fake = await makeFake();
  const opt = await call("/api/auth/invite/options", { token, name });
  const credential = await register(fake, want(opt.body.options.challenge));
  const done = await call("/api/auth/invite/verify", { token, name, credential, label: `${name}'s phone` });
  return { fake, done };
}

const OWNER: Principal = { kind: "owner" };

console.log("before anyone is here");
{
  const s = await call("/api/auth/status");
  check("the hub says it has no family yet", s.status === 200 && s.body.claimed === false);
  const me = await call("/api/hub/me", undefined, { principal: OWNER });
  check("the owner key sees the same", me.body.owner === true && me.body.claimed === false);
  const members = await call("/api/hub/members", undefined, { principal: OWNER });
  check("there are no members to list", members.status === 409);
}

console.log("\nclaiming, with the owner key");
let admin: Principal;
let adminToken = "";
let adminFake: Awaited<ReturnType<typeof makeFake>>;
{
  const notOwner: Principal = { kind: "device", id: "d_1", name: "esp", scopes: ["*"] };
  check("a device cannot claim, even with every scope", (await call("/api/hub/claim", { name: "x", spaceName: "y" }, { principal: notOwner })).status === 403);
  const claim = await call("/api/hub/claim", { name: "Adam", spaceName: "The Rahmans", agentName: "Friday" }, { principal: OWNER });
  check("the owner makes the family and gets the admin's invite", claim.status === 200 && claim.body.token.startsWith("jin1_") && claim.body.space.agentName === "Friday");
  const peek = await call("/api/auth/invite", { token: claim.body.token });
  check("the invite says who it is for", peek.body.role === "admin" && peek.body.name === "Adam" && !("digest" in peek.body));
  const { fake, done } = await join(claim.body.token, "Adam");
  adminFake = fake;
  check("making a passkey joins, and signs in", done.status === 200 && done.body.token.startsWith("jss1_") && done.body.agentName === "Friday", done.body);
  adminToken = done.body.token;
  admin = (await who(done.body.token))!;
  check("the session is the admin, bounded by nothing", admin?.kind === "member" && isAdmin(admin) && grantsOf(admin).join() === "*");
  check("an admin's things are the owner's, until they are each person's", whoOf(admin) === "owner");
  check("the status now shows the assistant's name", (await call("/api/auth/status")).body.agentName === "Friday");
}

console.log("\ninviting a member");
let sara: Principal;
let saraFake: Awaited<ReturnType<typeof makeFake>>;
let saraToken = "";
{
  const inv = await call("/api/hub/invites", { role: "adult", name: "Sara" }, { principal: admin });
  check("an admin makes an invite link", inv.status === 200 && inv.body.url === `${SITE}/#invite=${inv.body.token}`);
  const { fake, done } = await join(inv.body.token, "Sara");
  saraFake = fake;
  saraToken = done.body.token;
  sara = (await who(saraToken))!;
  check("she is a member, with an adult's reach", sara?.kind === "member" && !isAdmin(sara) && grantsOf(sara).includes("home") && grantsOf(sara).includes("memory.read") && !grantsOf(sara).includes("hermes"));
  check("her things are her own", whoOf(sara) === (sara as { id: string }).id);
  check("she cannot invite", (await call("/api/hub/invites", { role: "admin", name: "x" }, { principal: sara })).status === 403);
  check("nor change anyone", (await call("/api/hub/members", { user: (admin as { id: string }).id, role: "guest" }, { method: "PATCH", principal: sara })).status === 403);
  const list = await call("/api/hub/members", undefined, { principal: sara });
  check("she sees who is in the family, but not their reach or the invites", list.body.members.length === 2 && list.body.members.every((m: Record<string, unknown>) => !("scopes" in m)) && !("invites" in list.body));
  const full = await call("/api/hub/members", undefined, { principal: admin });
  check("the admin sees reach and pending invites", full.body.members.every((m: Record<string, unknown>) => Array.isArray(m.scopes)) && Array.isArray(full.body.invites));
  const reused = await call("/api/auth/invite/options", { token: inv.body.token, name: "Sara" });
  check("the used invite is spent", reused.status === 404);
}

console.log("\nsigning in again");
{
  const opt = await call("/api/auth/login/options", {});
  check("a sign-in gets a challenge for this site", opt.body.options.rpId === "jarvis.example.com" && opt.body.options.userVerification === "required");
  const credential = await signIn(saraFake, want(opt.body.options.challenge));
  const v = await call("/api/auth/login/verify", { credential, label: "Laptop" });
  check("her passkey signs her in", v.status === 200 && v.body.name === "Sara" && (await who(v.body.token))?.kind === "member");
  const again = await call("/api/auth/login/verify", { credential, label: "Laptop" });
  check("the same signed answer cannot be used twice", again.status === 400);

  const opt2 = await call("/api/auth/login/options", {});
  const elsewhere = await signIn(saraFake, { ...want(opt2.body.options.challenge), origin: "https://evil.example" });
  const bad = await call("/api/auth/login/verify", { credential: elsewhere }, { origin: "https://evil.example" });
  check("an answer made on another site is refused", bad.status === 401, bad.body);

  const opt3 = await call("/api/auth/login/options", {});
  const stranger = await makeFake();
  const unknown = await call("/api/auth/login/verify", { credential: await signIn(stranger, want(opt3.body.options.challenge)) });
  check("a passkey never registered here is refused", unknown.status === 401 && /not registered/.test(unknown.body.error));
}

console.log("\npairing the car");
{
  const start = await call("/api/auth/pair/start", { label: "Tesla browser" });
  check("the car gets a code to show", /^[A-Z2-9]{6}$/.test(start.body.code));
  check("and waits", (await call("/api/auth/pair/poll", { poll: start.body.poll })).body.status === "waiting");
  const forAdmin = await call("/api/hub/pair", { code: start.body.code, user: (admin as { id: string }).id }, { principal: sara });
  check("a member cannot pair a screen as someone else", forAdmin.status === 403);
  const yes = await call("/api/hub/pair", { code: start.body.code }, { principal: sara });
  check("she approves it from her phone", yes.status === 200 && yes.body.label === "Tesla browser");
  const done = await call("/api/auth/pair/poll", { poll: start.body.poll });
  check("the car is now signed in as her", done.body.status === "approved" && (await who(done.body.token)) !== null && (await who(done.body.token) as { id: string }).id === (sara as { id: string }).id);

  const tablet = await call("/api/auth/pair/start", { label: "Kitchen tablet" });
  const byAdmin = await call("/api/hub/pair", { code: tablet.body.code, user: (sara as { id: string }).id }, { principal: admin });
  const tab = await call("/api/auth/pair/poll", { poll: tablet.body.poll });
  check("an admin may pair a screen for a member, and it is theirs", byAdmin.status === 200 && ((await who(tab.body.token)) as { id: string } | null)?.id === (sara as { id: string }).id);
}

console.log("\nher own glasses");
{
  const saraId = (sara as { id: string }).id;
  const { token, device } = await createDevice(env, "Sara's G2", ["*"], undefined, saraId);
  check("a member's device is theirs", device.owner === saraId);
  _clearSessionCache();
  const g = (await who(token))!;
  check("it acts as her", g?.kind === "device" && personOf(g) === saraId);
  check("with no more than she may, though it was given everything", !grantsOf(g).includes("*") && grantsOf(g).includes("home") && !grantsOf(g).includes("hermes"));
  check("what it makes and hears is hers", whoOf(g) === `${saraId}~${device.id}` && personOfWho(whoOf(g)) === saraId);
  check("the first person's devices are named as always", deviceWho("d_1") === "d_1" && personOfWho("d_1") === "owner");
  check("two sets of grants narrow to what both allow", narrow(["ask", "home", "mail"], ["ask", "mail", "chat"]).join() === "ask,mail" && narrow(["*"], ["ask"]).join() === "ask");
  (globalThis as { __saraG2?: string }).__saraG2 = token;
}

console.log("\nher sessions, and removing her");
{
  const mine = await call("/api/hub/sessions", undefined, { principal: sara });
  check("she sees each screen she is signed in on", mine.body.sessions.length === 4 && mine.body.sessions.filter((s: { current: boolean }) => s.current).length === 1, mine.body.sessions.map((s: { label: string; current: boolean }) => `${s.label}:${s.current}`));
  const keys = await call("/api/hub/passkeys", undefined, { principal: sara });
  check("and her passkey", keys.body.passkeys.length === 1);
  const owner = await call("/api/hub/passkeys", undefined, { principal: OWNER });
  check("the owner key has no passkeys of its own", owner.status === 400);

  const gone = await call("/api/hub/members", { user: (sara as { id: string }).id }, { method: "DELETE", principal: admin });
  check("the admin removes her", gone.status === 200);
  check("and at once, her sessions stop working here", (await who(saraToken)) === null);
  _clearSessionCache();
  check("her glasses stop working too", (await who((globalThis as { __saraG2?: string }).__saraG2!)) === null);
  check("her open screens and phones stop getting alerts", forgotten.includes((sara as { id: string }).id));
  const lastAdmin = await call("/api/hub/members", { user: (admin as { id: string }).id }, { method: "DELETE", principal: admin });
  check("the last admin cannot remove themselves", lastAdmin.status === 400);
}

console.log("\nsigning out");
{
  const opt = await call("/api/auth/login/options", {});
  const v = await call("/api/auth/login/verify", { credential: await signIn(adminFake, want(opt.body.options.challenge)), label: "Car" });
  const p = (await who(v.body.token))!;
  check("signed in", p !== null);
  await call("/api/hub/signout", {}, { principal: p });
  _clearSessionCache();
  check("signing out ends that session", (await who(v.body.token)) === null);
  check("and closes that sign-in's open screens", closed.includes((p as { session: string }).session), closed);
  check("and only that one", (await who((await call("/api/auth/login/verify", {})).body.token ?? "")) === null && (await call("/api/hub/sessions", undefined, { principal: admin })).body.sessions.length >= 1);
}

console.log("\na shared screen, with PINs");
{
  const inv = await call("/api/hub/invites", { role: "adult", name: "Nur" }, { principal: admin });
  const { done } = await join(inv.body.token, "Nur");
  const token = done.body.token;
  const as = async () => (await who(token))!;
  const withToken = async (path: string, body: unknown) => {
    const req = new Request(SITE + path, { method: "POST", headers: { origin: SITE, "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const res = await handleHub(req, env, await as());
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  check("a PIN can be set", (await withToken("/api/hub/pin", { pin: "2468" })).status === 200);
  _clearSessionCache();
  check("and shows as set", (await as() as { hasPin?: boolean }).hasPin === true);
  // Whatever else a request carries, the lock is of the sign-in the gate checked (x-jarvis-key first).
  const both = new Request(SITE + "/api/hub/lock", { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-jarvis-key": token, authorization: "Bearer jss1_someoneelse" }, body: "{}" });
  const lock = await handleHub(both, env, await as());
  check("switching away locks her", ((await lock.json()) as { locked?: boolean }).locked === true);
  const locked = await as();
  check("a locked session says so", (locked as { locked?: boolean }).locked === true);
  const session = (locked as { session: string }).session;
  check("and her open screens close, told she is locked, not signed out", closed.at(-1) === session && closedWhy.at(-1) === "locked", { closed, closedWhy });
  const me = await call("/api/hub/me", undefined, { principal: locked });
  check("and reaches nothing", me.body.locked === true && me.body.scopes.length === 0);
  // Nor changes anything of hers from the shared screen: where her messages go, her name, her own Home Assistant token.
  const nurId = (locked as { id: string }).id;
  const changed = await call("/api/hub/me", { prefs: { telegram: "123456789" }, name: "Someone else", haToken: "" }, { method: "PATCH", principal: locked });
  const kept = await people.personView(nurId);
  check("nor changes her choices, her name or her token", changed.status === 423 && kept.prefs.telegram === undefined && kept.name === "Nur", { status: changed.status, kept });
  check("a wrong PIN is refused", (await withToken("/api/hub/unlock", { pin: "1357" })).status === 403);
  check("the right one unlocks her at once", (await withToken("/api/hub/unlock", { pin: "2468" })).status === 200 && !(await as() as { locked?: boolean }).locked);
  const clear = await call("/api/hub/members", { user: (await as() as { id: string }).id, clearPin: true }, { method: "PATCH", principal: admin });
  _clearSessionCache();
  check("an admin can clear a forgotten PIN", clear.status === 200 && (await as() as { hasPin?: boolean }).hasPin === false);
  const notAdmin = await call("/api/hub/members", { user: (admin as { id: string }).id, clearPin: true }, { method: "PATCH", principal: await as() });
  check("nobody else can", notAdmin.status === 403);
}

console.log("\na second admin, and the person who set up the family");
{
  // Signed in as the first person, a screen acts as the owner: only the owner key, or they, open one.
  const inv = await call("/api/hub/invites", { role: "admin", name: "Bea" }, { principal: admin });
  const bea = (await who((await join(inv.body.token, "Bea")).done.body.token))!;
  const adamId = (admin as { id: string }).id;
  const nurId = (await call("/api/hub/members", undefined, { principal: admin })).body.members.find((x: { name: string }) => x.name === "Nur").id as string;
  check("she is an admin too", isAdmin(bea) && (bea as { place?: { first?: boolean } }).place?.first !== true);
  await people.setPin(adamId, "1357");
  const adamsPin = async () => (await call("/api/hub/members", undefined, { principal: OWNER })).body.members.find((x: { id: string }) => x.id === adamId).hasPin as boolean;

  const car = await call("/api/auth/pair/start", { label: "Car" });
  const asAdam = await call("/api/hub/pair", { code: car.body.code, user: adamId }, { principal: bea });
  check("another admin cannot pair a screen as the first person", asAdam.status === 403 && /owner key/.test(asAdam.body.error), asAdam.body);
  check("and the screen is not signed in", (await call("/api/auth/pair/poll", { poll: car.body.poll })).body.status === "waiting");
  const asNur = await call("/api/hub/pair", { code: car.body.code, user: nurId }, { principal: bea });
  const nurCar = await call("/api/auth/pair/poll", { poll: car.body.poll });
  check("but can for anyone else", asNur.status === 200 && ((await who(nurCar.body.token)) as { id: string } | null)?.id === nurId);

  check("nor make them a new passkey link", (await call("/api/hub/invites", { user: adamId }, { principal: bea })).status === 403);
  check("but can for anyone else", (await call("/api/hub/invites", { user: nurId }, { principal: bea })).status === 200);
  check("nor clear their PIN", (await call("/api/hub/members", { user: adamId, clearPin: true }, { method: "PATCH", principal: bea })).status === 403 && (await adamsPin()));
  const adam = async () => (await call("/api/hub/members", undefined, { principal: OWNER })).body.members.find((x: { id: string }) => x.id === adamId) as { role: string; custom: boolean };
  const demote = await call("/api/hub/members", { user: adamId, role: "child" }, { method: "PATCH", principal: bea });
  const narrow = await call("/api/hub/members", { user: adamId, scopes: ["ask"] }, { method: "PATCH", principal: bea });
  check("nor change their role or what they reach", demote.status === 403 && narrow.status === 403 && (await adam()).role === "admin" && !(await adam()).custom, demote.body);
  check("but can for anyone else", (await call("/api/hub/members", { user: nurId, scopes: ["ask", "family"] }, { method: "PATCH", principal: bea })).status === 200);

  check("they may still make one for themselves", (await call("/api/hub/invites", { user: adamId }, { principal: admin })).status === 200);
  const tablet = await call("/api/auth/pair/start", { label: "Tablet" });
  const byKey = await call("/api/hub/pair", { code: tablet.body.code, user: adamId }, { principal: OWNER });
  const adamTablet = await call("/api/auth/pair/poll", { poll: tablet.body.poll });
  check("the owner key pairs a screen as them", byKey.status === 200 && ((await who(adamTablet.body.token)) as { id: string } | null)?.id === adamId);
  check("makes them a new passkey link", (await call("/api/hub/invites", { user: adamId }, { principal: OWNER })).status === 200);
  const cleared = await call("/api/hub/members", { user: adamId, clearPin: true }, { method: "PATCH", principal: OWNER });
  check("and clears their PIN", cleared.status === 200 && !(await adamsPin()));

  const devices = async (principal: Principal, body?: unknown) => {
    const req = new Request(SITE + "/api/v1/devices", { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const res = await handleV1(req, env, { waitUntil() {} } as never, principal);
    return { status: res.status, body: (await res.json()) as { error: string; owner: string; people: { id: string }[] } };
  };
  const theirs = await devices(bea, { name: "ESP32", scopes: ["*"], owner: "owner" });
  check("another admin cannot make a device for the first person", theirs.status === 403 && /owner key/.test(theirs.body.error), theirs.body);
  check("nor is offered them", !(await devices(bea)).body.people.some((p: { id: string }) => p.id === "owner"));
  check("but can for anyone else", (await devices(bea, { name: "ESP32", scopes: ["ask"], owner: nurId })).body.owner === nurId);
  check("the first person makes their own", (await devices(admin, { name: "G2", scopes: ["*"], owner: "owner" })).status === 201);
  check("and the owner key makes one for them", (await devices(OWNER, { name: "G2", scopes: ["*"], owner: "owner" })).status === 201);

  const mac = (await devices(admin, { name: "Office Mac mini", scopes: ["ask"], owner: "owner" })).body as unknown as { id: string };
  const patch = async (body: unknown) => {
    const res = await handleV1(new Request(SITE + "/api/v1/devices", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env, { waitUntil() {} } as never, admin);
    return { status: res.status, body: (await res.json()) as { name: string; error: string } };
  };
  const renamed = await patch({ id: mac.id, name: "  Home Mac mini " });
  check("a device renamed by its person: the name they chose, trimmed", renamed.status === 200 && renamed.body.name === "Home Mac mini", renamed.body);
  const blank = await patch({ id: mac.id, name: "   " });
  const listed = ((await devices(admin)).body as unknown as { devices: { id: string; name: string }[] }).devices;
  check("never to no name: refused, and the name kept", blank.status === 400 && listed.find((d) => d.id === mac.id)?.name === "Home Mac mini", blank.body);
  const twoLines = await patch({ id: mac.id, name: "Den\nMac\tmini" });
  check("a name on more than one line: kept on one", twoLines.status === 200 && twoLines.body.name === "Den Mac mini", twoLines.body);
  check("nor made with only control characters: refused", (await devices(admin, { name: "\n\u0007", scopes: ["ask"], owner: "owner" })).status === 400);

  const office = (await devices(admin, { name: "Office Mac mini", scopes: ["computer"], owner: "owner" })).body as unknown as { id: string };
  const studio = (await devices(admin, { name: "Studio Mac", scopes: ["computer"], owner: "owner" })).body as unknown as { id: string };
  const twin = await patch({ id: studio.id, name: "office mac-mini" });
  const nowListed = ((await devices(admin)).body as unknown as { devices: { id: string; name: string }[] }).devices;
  check("a Mac never given another of theirs' name, as said: refused, and its name kept",
    twin.status === 409 && /Office Mac mini/.test(twin.body.error) && nowListed.find((d) => d.id === studio.id)?.name === "Studio Mac", twin.body);
  check("…though a device that is not a Mac may share one", (await patch({ id: mac.id, name: "Office Mac mini" })).status === 200);
  check("…and a Mac's own name, saved again as Edit does, is no clash", (await patch({ id: office.id, name: "Office Mac mini" })).status === 200);
  check("…but that device made a Mac, with its name as it was: refused", (await patch({ id: mac.id, scopes: ["ask", "computer"] })).status === 409);
  check("…also as Edit sends it, its name with what it may do: refused", (await patch({ id: mac.id, name: "Office Mac mini", scopes: ["ask", "computer"] })).status === 409);
  check("a Mac's name long enough to be cut to another's, as kept: refused", (await patch({ id: studio.id, name: `Office Mac mini ${"-".repeat(48)} 2` })).status === 409);
  const noWords = await patch({ id: studio.id, name: "🖥️" });
  check("a Mac's name with no letter or number, so it could not be named in words: refused", noWords.status === 400 && /letter or a number/.test(noWords.body.error), noWords.body);
}

console.log("\na locked guest, to whoever copies her sign-in");
{
  const inv = await call("/api/hub/invites", { role: "guest", name: "Siti", access: { allow: [{ entity: "cover.main_gate", label: "Main gate" }] } }, { principal: admin });
  const { done } = await join(inv.body.token, "Siti");
  const token = done.body.token;
  const as = async () => {
    _clearSessionCache();
    return (await who(token))!;
  };
  const withToken = async (path: string, body: unknown, method = "POST") => {
    const req = new Request(SITE + path, { method, headers: { origin: SITE, "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const res = await handleHub(req, env, await as());
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  await withToken("/api/hub/me", { prefs: { telegram: "123456", presence: "person.siti" } }, "PATCH");
  await withToken("/api/hub/pin", { pin: "1357" });
  const open = await call("/api/hub/me", undefined, { principal: await as() });
  check("unlocked, she sees her own choices and pass", open.body.prefs.telegram === "123456" && open.body.access?.allow?.[0]?.entity === "cover.main_gate", open.body);
  await withToken("/api/hub/lock", {});
  const locked = await call("/api/hub/me", undefined, { principal: await as() });
  check("locked, the screen still knows who she is and that she has a PIN", locked.body.locked === true && locked.body.user?.name === "Siti" && locked.body.hasPin === true && locked.body.space?.agentName === "Friday", locked.body);
  check("but not her choices, her pass or her reach", JSON.stringify(locked.body.prefs) === "{}" && locked.body.access === null && locked.body.haToken === false && locked.body.scopes.length === 0, locked.body);
  const changed = await withToken("/api/hub/me", { name: "Not Siti", prefs: { telegram: "999999" } }, "PATCH");
  check("nor can it change her name or choices", changed.status === 423, changed.body);
  await withToken("/api/hub/unlock", { pin: "1357" });
  const after = await call("/api/hub/me", undefined, { principal: await as() });
  check("which are as she left them", after.body.user?.name === "Siti" && after.body.prefs.telegram === "123456", after.body);
}

console.log("\neach person's own choices");
{
  const me = await call("/api/hub/me", { prefs: { voice: "robot" } }, { method: "PATCH", principal: admin });
  check("an unknown voice is refused", me.status === 400 && /voice must be one of/.test(me.body.error));
  const tg = await call("/api/hub/me", { prefs: { telegram: "not a chat" } }, { method: "PATCH", principal: admin });
  check("so is a Telegram chat that is not one", tg.status === 400);
  const bad = await Promise.all([{ birthday: "1990-02-30" }, { birthday: "2999-01-01" }, { birthday: "2 April" }, { nickname: "Sara {{ignore}}" }].map((prefs) =>
    call("/api/hub/me", { prefs }, { method: "PATCH", principal: admin })));
  check("a birthday that is not a day that has been, or a nickname that is not a name, is refused", bad.every((r) => r.status === 400), bad.map((r) => r.body));
  const about = await call("/api/hub/me", { prefs: { nickname: "Kak Sara", birthday: "1990-04-02" } }, { method: "PATCH", principal: admin });
  check("good ones are kept: a nickname and a birthday", about.status === 200 && about.body.prefs.nickname === "Kak Sara" && about.body.prefs.birthday === "1990-04-02", about.body);
  // Siti's chat is 123456 (above): one chat is one person's.
  const taken = await call("/api/hub/me", { prefs: { telegram: "123456" } }, { method: "PATCH", principal: admin });
  check("another person's Telegram chat is refused", taken.status === 409 && /someone else's/.test(taken.body.error), taken.body);
  const dina = (await who((await join((await call("/api/hub/invites", { role: "adult", name: "Dina" }, { principal: admin })).body.token, "Dina")).done.body.token))!;
  const withChat = async (principal: Principal) => {
    const req = new Request(SITE + "/api/hub/me", { method: "PATCH", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify({ prefs: { telegram: "777777" } }) });
    return (await handleHub(req, { ...(env as object), TELEGRAM_CHAT_ID: "777777" } as never, principal)).status;
  };
  check("and so is the family's own chat, but for the first person", (await withChat(dina)) === 409 && (await withChat(admin)) === 200);
  const ok = await call("/api/hub/me", { prefs: { voice: "marin", language: "ms", telegram: "654321" } }, { method: "PATCH", principal: admin });
  check("good ones are kept", ok.status === 200 && ok.body.prefs.voice === "marin" && ok.body.prefs.telegram === "654321");
  const again = await call("/api/hub/me", { prefs: { telegram: "654321" } }, { method: "PATCH", principal: admin });
  check("their own again is fine", again.status === 200);
  const owner = await call("/api/hub/me", { prefs: { voice: "marin" } }, { method: "PATCH", principal: OWNER });
  check("the owner key has no choices of its own", owner.status === 400);

  // "Talk to me about alerts" (lib/alerts.ts talk): said either way, on until they turn it off.
  const before = await call("/api/hub/me", undefined, { principal: admin });
  check("talking about alerts is on when never chosen, and says so", before.body.prefs.alertTalk === "on", before.body.prefs);
  check("…the family room's too: said, and answered to whoever wrote", before.body.prefs.roomTalk === "on" && before.body.prefs.roomReply === "sender", before.body.prefs);
  const badRoom = await Promise.all([{ roomTalk: "loud" }, { roomReply: "everyone" }].map((prefs) => call("/api/hub/me", { prefs }, { method: "PATCH", principal: admin })));
  check("the room's choices are only theirs", badRoom.every((r) => r.status === 400), badRoom.map((r) => r.body));
  const toRoom = await call("/api/hub/me", { prefs: { roomTalk: "off", roomReply: "room" } }, { method: "PATCH", principal: admin });
  check("kept when they are", toRoom.status === 200 && toRoom.body.prefs.roomTalk === "off" && toRoom.body.prefs.roomReply === "room", toRoom.body);
  await call("/api/hub/me", { prefs: { roomTalk: "", roomReply: "" } }, { method: "PATCH", principal: admin });
  const wrong = await call("/api/hub/me", { prefs: { alertTalk: "loud" } }, { method: "PATCH", principal: admin });
  check("it is on or off, nothing else", wrong.status === 400 && /on or off/.test(wrong.body.error), wrong.body);
  const quiet = await call("/api/hub/me", { prefs: { alertTalk: "off" } }, { method: "PATCH", principal: admin });
  _clearSessionCache();
  const after = await call("/api/hub/me", undefined, { principal: (await who(adminToken))! });
  check("turned off, it is kept and said", quiet.status === 200 && quiet.body.prefs.alertTalk === "off" && after.body.prefs.alertTalk === "off", after.body.prefs);
  await call("/api/hub/me", { prefs: { alertTalk: "" } }, { method: "PATCH", principal: admin });

  // Sent together, everything is kept: a Home Assistant token no longer swallows the rest.
  // (What comes back is what was saved: setPrefs and renameUser answer with it.)
  const both = await call("/api/hub/me", { haToken: "", prefs: { voice: "cedar", language: "en" } }, { method: "PATCH", principal: admin });
  check("a token with choices: the choices are kept too", both.status === 200 && both.body.prefs?.voice === "cedar", both.body);
  const named = await call("/api/hub/me", { haToken: "", name: "Adam R" }, { method: "PATCH", principal: admin });
  check("a token with a name: the name is kept too", named.status === 200 && named.body.name === "Adam R", named.body);
  const badBoth = await call("/api/hub/me", { haToken: "", prefs: { voice: "robot" } }, { method: "PATCH", principal: admin });
  check("a bad choice refuses the lot, before anything is kept", badBoth.status === 400 && /voice must be one of/.test(badBoth.body.error));
  await call("/api/hub/me", { name: "Adam" }, { method: "PATCH", principal: admin });
}

console.log("\ntheir own Home Assistant token: kept for the address it was checked with");
{
  const TOKEN = "adam-ha-token-0123456789";
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
    asked.push(String(u));
    return new Response("{}", { status: new Headers(init?.headers).get("authorization") === `Bearer ${TOKEN}` ? 200 : 401 });
  }) as typeof fetch;
  // The house as the settings have it at the time.
  const at = async (base: string, body?: unknown, who: Principal = admin) => {
    const req = new Request(SITE + "/api/hub/me", {
      method: body === undefined ? "GET" : "PATCH",
      headers: { origin: SITE, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await handleHub(req, { ...env, HA_BASE_URL: base } as never, who);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const id = admin.kind === "member" ? admin.id : "";

  const saved = await at("https://home.example", { haToken: TOKEN, haBase: "https://home.example" });
  check("checked with the house, then kept", saved.status === 200 && asked.at(-1) === "https://home.example/api/", saved.body);
  check("for the address it was checked with", (await people.haTokenFor(id)) === "https://home.example");
  const view = await people.personView("owner");
  check("which a request is given with it", view.haToken === TOKEN && view.haTokenFor === "https://home.example");
  const here = await at("https://home.example");
  check("there, it is in use", here.body.haToken === true && here.body.haTokenStale === false, here.body);
  check("and they are shown where it goes", here.body.haAddress === "https://home.example");
  const lockedHere = (await at("https://home.example", undefined, { ...admin, locked: true } as Principal)).body;
  check("a locked profile is not told of it", lockedHere.haToken === false && lockedHere.haTokenStale === false && lockedHere.haAddress === null, lockedHere);

  // An admin changes the address: moving house, or a server of their own.
  const moved = await at("https://new-house.example");
  check("the address changed: not in use, and they are asked for it again", moved.body.haToken === false && moved.body.haTokenStale === true, moved.body);
  check("shown the new address before giving it", moved.body.haAddress === "https://new-house.example");
  const lockedMoved = (await at("https://new-house.example", undefined, { ...admin, locked: true } as Principal)).body;
  check("nor that it must be entered again", lockedMoved.haToken === false && lockedMoved.haTokenStale === false, lockedMoved);
  // Changed while their screen still showed the old one: nothing is sent to the new one unseen.
  const sent = asked.length;
  const unseen = await at("https://new-house.example", { haToken: TOKEN, haBase: "https://home.example" });
  check("a token for the address they were shown, which is no longer it: refused, with the new one", unseen.status === 409 && unseen.body.haAddress === "https://new-house.example", unseen.body);
  check("and sent nowhere", asked.length === sent && (await people.haTokenFor(id)) === "https://home.example");
  // A look-alike name (a Cyrillic o) is shown as the name fetch would reach, and a token for the look-alike is refused.
  const lookAlike = "https://h\u043eme.example";
  check("a look-alike address is shown as the name it really is", (await at(lookAlike)).body.haAddress === "https://xn--hme-sed.example");
  check("and a token given for how it looks is sent nowhere", (await at(lookAlike, { haToken: TOKEN, haBase: lookAlike })).status === 409 && asked.length === sent);
  const blind = await at("https://new-house.example", { haToken: TOKEN });
  check("an app that shows no address (an older one) is refused too", blind.status === 409 && asked.length === sent);
  const refused = await at("https://new-house.example", { haToken: "not-their-token-0123456789", haBase: "https://new-house.example" });
  check("a token the house refuses is not kept", refused.status === 400 && (await people.haTokenFor(id)) === "https://home.example");
  await at("https://new-house.example", { haToken: TOKEN, haBase: "https://new-house.example" });
  check("entered again, it is kept for the new address", (await people.haTokenFor(id)) === "https://new-house.example" && (await at("https://new-house.example")).body.haToken === true);

  // One given before the address was kept: not in use, asked for again, and it can still be removed.
  const record = (await peopleStorage.get<Record<string, unknown>>(`hub:user:${id}`))!;
  const { haTokenFor: _, ...legacy } = record;
  await peopleStorage.put(`hub:user:${id}`, legacy);
  const old = await at("https://new-house.example");
  check("one saved before the address was kept: asked for again", old.body.haToken === false && old.body.haTokenStale === true && (await people.haTokenFor(id)) === "", old.body);

  await at("https://new-house.example", { haToken: "" });
  const gone = await at("https://new-house.example");
  check("removed: neither in use nor asked for", gone.body.haToken === false && gone.body.haTokenStale === false && (await people.haTokenFor(id)) === null);
  check("and the address goes with it", !("haTokenFor" in (await people.personView("owner"))));

  // Someone who may not use the house (getting home needs only chat) is not told where it is.
  const noHouse = { ...admin, role: "adult", scopes: ["chat"] } as Principal;
  check("a locked profile: not shown the address", (await at("https://new-house.example", undefined, { ...admin, locked: true } as Principal)).body.haAddress === null);
  check("no house: not shown its address", (await at("https://new-house.example", undefined, noHouse)).body.haAddress === null);
  const theirs = await at("https://new-house.example", { haToken: TOKEN, haBase: "https://new-house.example" }, noHouse);
  check("nor given a token of their own for it", theirs.status === 403 && asked.length === sent + 2 && (await people.haTokenFor(id)) === null, theirs.body);
  globalThis.fetch = realFetch;
}

console.log("\nwhether a finished report may be offered to Hermes (Jobs)");
{
  // With only an OpenAI key, Hermes is not there to offer anything to, whatever the scopes (invented address and key).
  const HERMES = { HERMES_BASE_URL: "https://hermes.example", HERMES_API_KEY: "test-hermes-key" };
  const offered = async (who: Principal, set: boolean) => {
    const res = await handleHub(new Request(SITE + "/api/hub/me", { headers: { origin: SITE } }), (set ? { ...env, ...HERMES } : env) as never, who);
    return ((await res.json()) as { hermes?: unknown }).hermes;
  };
  const holder = { ...admin, role: "adult", scopes: ["ask", "hermes"] } as Principal;
  check("an admin, Hermes not set up: not offered", (await offered(admin, false)) === false);
  check("the owner key, Hermes not set up: not offered", (await offered(OWNER, false)) === false);
  check("someone with hermes, Hermes not set up: not offered", (await offered(holder, false)) === false);
  check("someone with hermes, once it is set up: offered", (await offered(holder, true)) === true);
  check("an admin, once it is set up: offered", (await offered(admin, true)) === true);
  check("someone without hermes: not offered", (await offered({ ...admin, role: "adult", scopes: ["ask", "home"] } as Principal, true)) === false);
  check("a locked profile: not offered", (await offered({ ...holder, locked: true } as Principal, true)) === false);
}

console.log("\nscopes and devices");
{
  check("the family routes are for people, never devices", requiredScope("/api/hub/members", "GET") === "person");
  const device: Principal = { kind: "device", id: "d_1", name: "esp", scopes: ["*"] };
  check("a device cannot see the family", (await call("/api/hub/members", undefined, { principal: device })).status === 403);

  // A device made before Hermes had its own scope, with `home`, keeps it.
  const token = "jdv1_" + "a".repeat(32);
  kv.set(`dev:tok:${await sha256Hex(token)}`, JSON.stringify({ id: "d_old", name: "G2", scopes: ["ask", "home"], digest: "x", createdAt: 1 }));
  const old = await lookup(env, token);
  check("an older device with the house keeps Hermes", old.ok && old.device.scopes.includes("hermes"));
  const token2 = "jdv1_" + "b".repeat(32);
  kv.set(`dev:tok:${await sha256Hex(token2)}`, JSON.stringify({ v: 2, id: "d_new", name: "gate", scopes: ["ask", "home"], digest: "y", createdAt: 1 }));
  const fresh = await lookup(env, token2);
  check("a new one with the house does not get it", fresh.ok && !fresh.device.scopes.includes("hermes"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
