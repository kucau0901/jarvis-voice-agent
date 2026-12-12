// The Durable Object itself (src/worker/state.ts), loaded in Node: whose phones a
// person's notification reaches, and whether its pass-throughs forward what they
// are given. Every other test calls StateHost or a fake, so the object's own
// one-line methods went unchecked, and one of them (pushTargets) dropped whose
// alert it was: from 2.0.0 to 2.1.0 everyone's notifications reached every phone.
//
// state.ts imports "cloudflare:workers", which only the Workers runtime has; a
// module hook stands in a bare DurableObject for it. Plain Node, no dependencies.
import { learnedSaid } from "../src/worker/lib/conversation.ts";
import { registerHooks } from "node:module";
import { StateHost } from "../src/worker/lib/state-host.ts";
import { deliver, makeAlert, type Delivery } from "../src/worker/lib/alerts.ts";
import { b64u } from "../src/worker/lib/webauthn.ts";
import { STUCK_MS, weigh, type LaterDeps } from "../src/worker/lib/proposals.ts";
import { carCommand } from "../src/worker/tools/tessie.ts";
import { mailTaskStart } from "../src/worker/lib/mail-tasks.ts";
import { sha256Hex } from "../src/worker/lib/devices.ts";
import { dayOf } from "../src/worker/lib/usage.ts";
import { memorySql } from "./sql.ts";
import { build } from "./fake-firmware.ts";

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
const { BEAT_MS, JarvisState } = await import("../src/worker/state.ts");

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 400) : "");
  }
}

/** When the object's one alarm is set for, as the fake storage below was last told. */
let alarmAt: number | null = null;

function fakeStorage() {
  const m = new Map<string, unknown>();
  return {
    get: async (k: string | string[]) =>
      Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, structuredClone(m.get(x))])) : structuredClone(m.get(k)),
    put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    delete: async (k: string | string[]) => (Array.isArray(k) ? k.filter((x) => m.delete(x)).length : m.delete(k)),
    list: async ({ prefix = "" }: { prefix?: string } = {}) =>
      new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    getAlarm: async () => alarmAt,
    setAlarm: async (t: number) => void (alarmAt = t),
    deleteAlarm: async () => void (alarmAt = null),
    // The object's own SQLite: Node's, in memory.
    sql: memorySql(),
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
  ALERT_ORDER: "live,push",
  // A car in the settings: the first person's, as an approved call finds it (personEnv).
  TESSIE_TOKEN: "t",
  TESSIE_VIN: "LRWTEST0000000000",
} as never;
/** Open screens, by their tags (who, and a member's sign-in), for closeSession below; those with an attachment, for tell. */
const sockets: { tags: string[]; closed?: number; close(code: number, reason?: string): void; deserializeAttachment?(): unknown }[] = [];
/** The tags each accepted screen was given (JarvisState.fetch). */
const accepted: string[][] = [];
const storage = fakeStorage();
/** What the object left going (ctx.waitUntil). */
const going: Promise<unknown>[] = [];
const ctx = {
  storage,
  blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn(),
  setWebSocketAutoResponse() {},
  waitUntil: (p: Promise<unknown>) => void going.push(p),
  getWebSockets: (tag?: string) => (tag ? sockets.filter((s) => s.tags.includes(tag)) : sockets.filter((s) => s.deserializeAttachment)),
  acceptWebSocket: (_ws: unknown, tags: string[]) => void accepted.push(tags),
} as never;
const jarvis = new JarvisState(ctx, env);
await new Promise((r) => setTimeout(r, 0));

/** A browser as a push service sees it: a real P-256 key, so encrypting to it works. */
async function subscribe(name: string, who: string) {
  const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", ua.publicKey)) as ArrayBuffer);
  await jarvis.addPushSub({
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    p256dh: b64u(raw),
    auth: b64u(crypto.getRandomValues(new Uint8Array(16))),
    subject: "https://jarvis.example.com",
    who,
    label: name,
  });
}
// The first person's browser and device, two of Sara's, one of Adam's.
await subscribe("owner-browser", "owner");
await subscribe("owner-glasses", "d_glasses");
await subscribe("sara-browser", "u_sara");
await subscribe("sara-phone", "u_sara~d_phone");
await subscribe("adam-browser", "u_adam");

/** Which browsers a push went to, by the name at the end of their address. */
const reached = new Set<string>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://fcm.googleapis.com/")) reached.add(url.split("/").pop()!);
  return new Response(null, { status: 201 });
}) as typeof fetch;
const to = async (send: () => Promise<unknown>) => {
  reached.clear();
  await send();
  return [...reached].sort().join(",");
};
const NOW = Date.now();

console.log("whose phones a notification reaches");
try {
  let got = await to(() => deliver(env, jarvis, makeAlert({ text: "Pick up milk" }, "note", NOW, "u_sara")!, { skipLive: true }));
  check("a note for Sara: her browser and phone, nobody else's", got === "sara-browser,sara-phone", got);

  got = await to(() => deliver(env, jarvis, makeAlert({ text: "The gate is open" }, "note", NOW)!, { skipLive: true }));
  check("one for the first person: theirs alone, device included", got === "owner-browser,owner-glasses", got);

  const scheduler = await (jarvis as unknown as { schedulerDeps(): Promise<{ deliver(a: unknown): Promise<unknown> }> }).schedulerDeps();
  got = await to(() => scheduler.deliver(makeAlert({ text: "Time to leave for football" }, "routine", NOW, "u_adam")!));
  check("Adam's routine, from inside the object: Adam's browser only", got === "adam-browser", got);

  const relays = await (jarvis as unknown as { relayDeps(): Promise<{ deliver(a: unknown): Promise<unknown> }> }).relayDeps();
  got = await to(() => relays.deliver(makeAlert({ text: "No answer from Nenek", urgent: true }, "relay", NOW, "u_sara")!));
  check("an urgent one for Sara: urgent tries every channel, but still only hers", got === "sara-browser,sara-phone", got);

  // A job's result, from inside the object: kept in its starter's conversation, unless they have left the family.
  const inside: { jobs: { deps(): Promise<{ deliver(a: unknown): Promise<unknown> }> } } = jarvis as never;
  const jobDeps = await inside.jobs.deps();
  const done = (who?: string) => ({ ...makeAlert({ title: "Done: Dashcams", text: "The A229." }, "job", NOW, who)!, job: "jabc123def" });
  await jobDeps.deliver(done());
  check("a job's result for the first person: kept in their conversation", (await jarvis.conversationOf("owner", NOW)).some((s) => s.job?.id === "jabc123def"));
  await jobDeps.deliver(done("u_gone"));
  check("…not for someone no longer in the family: theirs went when they left", (await jarvis.conversationOf("u_gone", NOW)).length === 0);

  // Every alert, kept as it is delivered (lib/alerts.ts deliver): from the Worker too, as a note is.
  const note = makeAlert({ title: "Dentist", text: "12 Example Street" }, "note", NOW)!;
  await deliver(env, jarvis, note, { skipLive: true });
  check("a note sent to their phone: in the first person's conversation too, under its title",
    (await jarvis.conversationOf("owner", NOW)).some((s) => s.id === note.id && s.alert?.title === "Dentist" && s.alert.source === "note"));
  const door = () => makeAlert({ title: "Front door", text: "The front door lock is unlocked." }, "api", NOW)!;
  const first = await deliver(env, jarvis, door());
  const second = await deliver(env, jarvis, door());
  check("the house saying the same twice in a row: kept once, said once",
    (await jarvis.conversationOf("owner", NOW)).filter((s) => s.alert?.title === "Front door").length === 1 && first.alert.talk === true && second.alert.talk === false, [first.alert.talk, second.alert.talk]);
  const test = await deliver(env, jarvis, makeAlert({ title: "Jarvis test", text: "a test" }, "test", NOW)!, { every: true });
  check("Settings → Test is in nobody's conversation", !(await jarvis.conversationOf("owner", NOW)).some((s) => s.id === test.alert.id));
  check("no family yet: Jarvis talks about the first person's alerts", (await jarvis.talkAbout(makeAlert({ text: "Leave now" }, "routine", NOW)!)) === true);

  // The year kept, in the object's own SQLite (lib/transcript.ts): every argument of each pass-through reaches it.
  const at = Date.UTC(2026, 9, 10, 23, 30);
  await jarvis.conversationAdd("u_sara", [{ id: "c_tyres01", at, role: "user", text: "When were the tyres changed?" }, { id: "c_tyres02", at: at + 1, role: "assistant", text: "The tyres were changed in March." }], at + 1);
  const found = await jarvis.conversationLookBack("u_sara", "tyres", { from: "2026-10-11", to: "2026-10-11" }, null, "Asia/Kuala_Lumpur", at + 2);
  check("look_back: the words, the days in the family's time zone (11 Oct there, 10 Oct in UTC)", found.map((s) => s.id).join() === "c_tyres01,c_tyres02", found);
  check("…a day it was not said on finds nothing", (await jarvis.conversationLookBack("u_sara", "tyres", { from: "2026-10-10", to: "2026-10-10" }, null, "Asia/Kuala_Lumpur", at + 2)).length === 0);
  check("…around a line", (await jarvis.conversationLookBack("u_sara", "", { from: null, to: null }, "c_tyres02", "UTC", at + 2)).length === 2);
  check("Search: words, and how many", (await jarvis.conversationSearch("u_sara", "tyres march", 1, at + 2))[0]?.holds === 2);
  check("the export's pages", (await jarvis.conversationPage("u_sara", 0, 1, at + 2)).map((r) => r.s.id).join() === "c_tyres01");
  await jarvis.conversationClear("u_sara");
  check("Clear chat: the screen empty, still found", (await jarvis.conversationOf("u_sara", at + 2)).length === 0 && (await jarvis.conversationSearch("u_sara", "tyres", 5, at + 2)).length === 2);
  await jarvis.conversationClear("u_sara", true);
  check("Forget chat history: gone", (await jarvis.conversationSearch("u_sara", "tyres", 5, at + 2)).length === 0);
  check("how much is kept, for Settings → Usage", (await jarvis.conversationSize()).bytes > 0);
} finally {
  globalThis.fetch = realFetch;
}

console.log("\na person's Mac is asked, and answers on its own socket (lib/computer.ts)");
{
  const sent: string[] = [];
  const mac = { tags: ["u_sara~d_mac"], close() {}, send: (d: string) => void sent.push(d), deserializeAttachment: () => ({ who: "u_sara~d_mac", label: "Mac", visible: false, since: 1 }), serializeAttachment() {} };
  sockets.push(mac);
  check("online: the Macs asked about that have a socket open", JSON.stringify(await jarvis.computersOnline(["u_sara~d_mac", "u_sara~d_air"])) === JSON.stringify(["u_sara~d_mac"]));
  const req = { op: "run" as const, act: null, element: null, text: "uptime", picture: false, ms: 1000 };
  const asked = jarvis.computerAsk("u_sara", "u_sara~d_mac", req);
  const msg = JSON.parse(sent[0] ?? "{}") as { type?: string; id?: string; text?: string; ms?: number };
  check("the request reaches that Mac with every part of it", msg.type === "computer.do" && msg.text === "uptime" && msg.ms === 1000, msg);
  jarvis.webSocketMessage(mac as never, JSON.stringify({ type: "computer.answer", id: msg.id, ok: true, text: "up 3 days", image: null }));
  const r = await asked;
  check("its answer comes back through the object", typeof r === "object" && r.text === "up 3 days", r);
  check("someone else's Mac is not asked for them", (await jarvis.computerAsk("u_ben", "u_sara~d_mac", req)) === "offline" && sent.length === 1);
  sockets.length = 0;
}

console.log("\na command in the background on a person's Mac, and its end (lib/mac-commands.ts)");
{
  const told: string[] = [];
  globalThis.fetch = (async (u: unknown) => (told.push(String(u)), new Response(null, { status: 201 }))) as typeof fetch;
  const sent: string[] = [];
  // The first person's Mac (a device of theirs has no person before its id). Its attachment kept, as the runtime keeps it: what the Mac's hello says it can do is on it.
  let att: unknown = { who: "d_mac", label: "Mac", visible: false, since: 1 };
  const mac = { tags: ["d_mac"], close() {}, send: (d: string) => void sent.push(d), deserializeAttachment: () => att, serializeAttachment: (a: unknown) => void (att = a) };
  sockets.push(mac);
  const answered = async (ok: boolean, text: string) => {
    for (let i = 0; i < 50 && sent.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
    const id = (JSON.parse(sent.shift() ?? "{}") as { id?: string }).id;
    jarvis.webSocketMessage(mac as never, JSON.stringify({ type: "computer.answer", id, ok, text, image: null }));
  };
  check("a Mac whose app never said it can: old, nothing sent, nothing kept", (await jarvis.macCommandStart("owner", "d_mac", "Office Mac", "brew upgrade")) === "old" && !sent.length && (await jarvis.macCommands("owner")).length === 0);
  jarvis.webSocketMessage(mac as never, JSON.stringify({ type: "computer.hello", can: ["process"] }));
  const refused = jarvis.macCommandStart("owner", "d_mac", "Office Mac", "brew upgrade");
  await answered(false, "The same command is already running for Jarvis.");
  check("after its hello, refused by the Mac: its words, nothing kept", (await refused) === "The same command is already running for Jarvis." && (await jarvis.macCommands("owner")).length === 0);
  const started = jarvis.macCommandStart("owner", "d_mac", "Office Mac", "brew upgrade");
  for (let i = 0; i < 50 && sent.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
  const msg = JSON.parse(sent[0] ?? "{}") as { op?: string; act?: string; handle?: string; text?: string };
  check("…started: the Mac told every part of it, with its handle", msg.op === "process" && msg.act === "start" && msg.text === "brew upgrade" && /^c[0-9a-f]{12}$/.test(msg.handle ?? ""), msg);
  await answered(true, "Started");
  const r = await started;
  const handle = typeof r === "object" ? r.handle : "";
  const list = await jarvis.macCommands("owner");
  check("…kept for that person, as theirs, on that Mac", handle === msg.handle && list.length === 1 && list[0]!.id === handle && list[0]!.confirmed && list[0]!.who === "d_mac" && list[0]!.name === "Office Mac", list);
  check("…and for no one else (the person forwarded)", (await jarvis.macCommands("u_sara")).length === 0);
  const end = { how: "exit" as const, code: 0, ms: 61_000 };
  check("its end from another Mac: not taken", (await jarvis.macCommandEnded("d_air", handle, end)) === false);
  check("from its own: taken, once", (await jarvis.macCommandEnded("d_mac", handle, end)) === true && (await jarvis.macCommandEnded("d_mac", handle, end)) === false);
  const alerts = (await jarvis.conversationOf("owner", Date.now())).filter((s) => s.alert?.title === "Office Mac");
  check("…its person told once, by an alert code wrote, from a program, on their own phones", told.filter((u) => u.includes("owner-")).length === 2 && !told.some((u) => u.includes("sara")) && alerts.length === 1 && alerts[0]!.alert?.source === "api" && /“brew upgrade” finished, after 1 minute\./.test(alerts[0]!.text ?? ""), alerts);
  check("…and the list says how it ended", (await jarvis.macCommands("owner"))[0]?.end?.how === "exit");
  await jarvis.forgetDevice("d_mac");
  check("the Mac revoked: what it ran is no longer kept", (await jarvis.macCommands("owner")).length === 0);
  sockets.length = 0;
  globalThis.fetch = realFetch;
}

console.log("\npinned Mac commands (lib/mac-pins.ts): each pass-through forwards all it is given");
{
  const pin = await jarvis.macPinAdd("u_pin", { mac: "u_pin~d_mac", macName: "Pin's Mac", name: "Disk", text: "df -h /", effect: "reads", from: "hand" }, "u_pin", 4242);
  const kept = await jarvis.macPinsOf("u_pin");
  check("kept under its person, with the input, by whom and when", typeof pin !== "string" && kept.length === 1 && kept[0]!.text === "df -h /" && kept[0]!.mac === "u_pin~d_mac" && kept[0]!.by === "u_pin" && kept[0]!.createdAt === 4242, kept);
  const id = typeof pin === "string" ? "" : pin.id;
  const changed = await jarvis.macPinChange("u_pin", id, { routines: false, gapMin: 90 });
  check("changed: the patch reached it", typeof changed !== "string" && changed.routines === false && changed.gapMin === 90, changed);
  await jarvis.macPinAdd("u_pinkept", { mac: "u_pinkept~d_mac", macName: "Other Mac", text: "uptime", effect: "reads", from: "hand" }, "u_pinkept", 1);
  await jarvis.forgetMember("u_pin");
  check("someone leaving takes their pins, and leaves another person's", (await jarvis.macPinsOf("u_pin")).length === 0 && (await jarvis.macPinsOf("u_pinkept")).length === 1);
  check("removed", (await jarvis.macPinRemove("u_pinkept", (await jarvis.macPinsOf("u_pinkept"))[0]!.id)) && (await jarvis.macPinsOf("u_pinkept")).length === 0);
  const card = { who: "u_pinkept", person: "u_pinkept", from: { kind: "suggestion" as const, id: "pin:abc", title: "You asked to pin a command" }, action: { tool: "mac_pin_keep", args: { mac: "u_pinkept~d_mac", name: "Other Mac", text: "uptime", title: "uptime" } }, weighed: { risk: "irreversible" as const, says: "Pin a command for routines on “Other Mac”", verb: "Pin" }, body: "uptime", grants: ["ask" as const] };
  const filed = await jarvis.macPinPropose(card, 5151);
  check("a pin's card: filed for that person, as given, at that time (no job asked after)", typeof filed !== "string" && filed.state === "pending" && filed.createdAt === 5151 && filed.body === "uptime" && (await jarvis.proposalsOf("u_pinkept", 5152)).length === 1, filed);
  const second = await jarvis.macPinPropose(card, 5200);
  check("the same asked again while it waits: that card, not a second", typeof second !== "string" && typeof filed !== "string" && second.id === filed.id && (await jarvis.proposalsOf("u_pinkept", 5201)).filter((p) => p.state === "pending").length === 1);
  const lapsed = 5151 + 25 * 3_600_000;
  const again = await jarvis.macPinPropose(card, lapsed);
  check("asked again once that card lapsed: a new card, not 'already filed'", typeof again !== "string" && again.state === "pending" && again.createdAt === lapsed && (await jarvis.proposalsOf("u_pinkept", lapsed + 1)).filter((p) => p.state === "pending").length === 1, again);
  check("…and nothing else through it", typeof (await jarvis.macPinPropose({ ...card, action: { tool: "house_do", args: {} } }, 5151)) === "string" && typeof (await jarvis.macPinPropose({ ...card, from: { kind: "job", id: "j1", title: "x" } }, 5151)) === "string");
}

console.log("\nsigning out closes that sign-in's open screens, and no others");
{
  const screen = (tags: string[]) => ({ tags, closed: undefined as number | undefined, why: "", close(code: number, reason = "") { this.closed = code; this.why = reason; } });
  const phone = screen(["u_sara", "s:x_phone"]);
  const tablet = screen(["u_sara", "s:x_tablet"]);
  const car = screen(["owner"]);
  sockets.push(phone, tablet, car);
  await jarvis.closeSession("x_phone");
  check("that sign-in's screen closes, told not to reconnect (4001)", phone.closed === 4001, phone);
  check("her other sign-in's, and anyone else's, stay open", tablet.closed === undefined && car.closed === undefined);
  check("told it was signed out, which signs the app out", phone.why === "signed out");
  await jarvis.closeSession("x_tablet", "locked");
  check("a locked one is told so, and the app keeps the person", tablet.closed === 4001 && tablet.why === "locked");
  sockets.length = 0;

  // A screen opening after its sign-in ended (a Worker may hold the sign-in for 30 s) is refused.
  const g = globalThis as { WebSocketPair?: unknown };
  g.WebSocketPair = function () {
    return [{}, { serializeAttachment() {}, send() {} }];
  };
  const open = async (session: string) => {
    const ticket = await jarvis.mintTicket({ who: "u_sara", label: "phone", session });
    try {
      return (await jarvis.fetch(new Request(`https://jarvis.test/?ticket=${ticket}`, { headers: { upgrade: "websocket" } }))).status;
    } catch {
      return "accepted"; // Node cannot make the 101 answer itself; the object got as far as accepting it
    }
  };
  await storage.put("hub:sess:dg-live", { id: "x_live", digest: "dg-live", user: "u_sara", expiresAt: Date.now() + 86_400_000 });
  check("a screen for a sign-in that has ended is refused", (await open("x_gone")) === 401);
  check("one for a live sign-in is accepted, tagged with it", (await open("x_live")) === "accepted" && accepted.at(-1)?.join() === "u_sara,s:x_live", accepted);
}

console.log("\nproposals, through the object (lib/proposals.ts)");
{
  const now = Date.now();
  const filed = (person: string, job: string) =>
    jarvis.proposalAdd({ who: person, person, from: { kind: "job", id: job, title: "x" }, action: { tool: "car_command", args: { command: "lock" } }, weighed: { risk: "reversible", says: "Car: lock", category: "car_command:lock" }, grants: ["*"] }, now);
  const first = await jarvis.createJob({ title: "Tidy", task: "Tidy the car up after the trip.", engine: "jarvis" }, { who: "u_ana", grants: ["*"] });
  const ana = typeof first !== "string" ? await filed("u_ana", first.id) : "no job";
  check("a job that does not exist files nothing", typeof (await filed("u_ana", "j_none")) === "string");
  check("filed, and listed as its person's only", typeof ana !== "string" && (await jarvis.proposalsOf("u_ana", now)).length === 1 && (await jarvis.proposalsOf("u_ben", now)).length === 0);
  check("approved only as its own person", typeof ana !== "string" && (await jarvis.proposalApprove("u_ben", ana.id, ["*"], ["*"], now)) === "No such proposal." && typeof (await jarvis.proposalApprove("u_ana", ana.id, ["*"], ["*"], now)) !== "string");
  check("finished as its own person", typeof ana !== "string" && (await jarvis.proposalFinish("u_ana", ana.id, { ok: true, text: "Locked." }, now))?.state === "done");
  const job = await jarvis.createJob({ title: "Tidy", task: "Tidy the car up after the trip.", engine: "jarvis" }, { who: "u_ana", grants: ["*"] });
  const waiting = typeof job !== "string" ? await filed("u_ana", job.id) : "no job";
  if (typeof job !== "string") await jarvis.cancelJob(job.id);
  check("its job cancelled: withdrawn", typeof waiting !== "string" && (await jarvis.proposalGet("u_ana", waiting.id, now))?.state === "withdrawn", waiting);
  const late = typeof job !== "string" ? await jarvis.proposalAdd({ who: "u_ana", person: "u_ana", from: { kind: "job", id: job.id, title: "x" }, action: { tool: "car_command", args: { command: "unlock" } }, weighed: { risk: "irreversible", says: "Car: unlock" }, grants: ["*"] }, now) : "no job";
  check("a step still running when its job was cancelled files nothing", typeof late === "string" && /cancelled/.test(late) && (await jarvis.proposalsOf("u_ana", now)).every((p) => p.action.args.command !== "unlock"), late);
  // Put back, through the object: forwarded with its person and id, and the alarm set to make it.
  const tidy = await jarvis.createJob({ title: "Tidy", task: "Tidy the inbox.", engine: "jarvis" }, { who: "u_ana", grants: ["*"] });
  const archive = { tool: "mail_archive_many", args: { ids: ["promo001x", "promo002x"], total: 2 } };
  const archived = typeof tidy !== "string"
    ? await jarvis.proposalAdd({ who: "u_ana", person: "u_ana", from: { kind: "job", id: tidy.id, title: "x" }, action: archive, weighed: { risk: "reversible", says: "Mail: archive 2 promotions older than 2 days; they stay in All Mail", verb: "Archive" }, grants: ["*"] }, now)
    : "no job";
  if (typeof archived !== "string") {
    await jarvis.proposalApprove("u_ana", archived.id, ["*"], ["*"], now);
    await jarvis.proposalFinish("u_ana", archived.id, { ok: true, text: "Archived 2 promotions." }, now);
    alarmAt = null;
    check("Put back, as someone else: no such proposal", (await jarvis.proposalUndo("u_ben", archived.id, ["*"], ["*"], now)) === "No such proposal.");
    const back = await jarvis.proposalUndo("u_ana", archived.id, ["*"], ["*"], now);
    check("Put back through the object: its undo running, and the alarm set to make it", typeof back !== "string" && back.undoes === archived.id && back.action.tool === "mail_inbox_many" && back.state === "running" && alarmAt !== null, { back, alarmAt });
  } else check("an archive to put back was filed", false, archived);
  // For later, through the object: staged, the alarm set for its time; for getting home, refused without the house.
  if (typeof tidy !== "string") {
    alarmAt = null;
    const soon = now + 3 * 3_600_000;
    const later = await jarvis.proposalAdd({ who: "u_ana", person: "u_ana", from: { kind: "job", id: tidy.id, title: "x" }, action: { tool: "car_command", args: { command: "lock" } }, weighed: { risk: "reversible", says: "Car: lock", category: "car_command:lock" }, grants: ["*"], release: { at: soon } }, now);
    // Set again (rearm): to the soonest of everything due, here a job's step, which is sooner than the errand.
    check("staged through the object: for later, and the alarm set again", typeof later !== "string" && (await jarvis.proposalsLater("u_ana")).some((s) => s.id === later.id) && alarmAt !== null && alarmAt <= soon, { alarmAt });
    // Put to them: its Ready now alert lasts as long as its card, so one held for quiet hours past that is dropped (lib/alerts.ts).
    if (typeof later !== "string") {
      const deps: { laterDeps(): Promise<LaterDeps> } = jarvis as never;
      const host: { logDelivery(d: Delivery): Promise<void> } = jarvis as never;
      const logged: Delivery[] = [];
      const log = host.logDelivery;
      host.logDelivery = async (d) => void logged.push(d);
      try {
        await (await deps.laterDeps()).announce({ ...later, state: "pending", expires: soon + 1_800_000 });
      } finally {
        host.logDelivery = log;
      }
      check("its Ready now alert ends with its card", logged[0]?.alert.title === "Ready now" && logged[0].alert.expiresAt === soon + 1_800_000, logged[0]?.alert);
    }
    const home = await jarvis.proposalAdd({ who: "u_ana", person: "u_ana", from: { kind: "job", id: tidy.id, title: "x" }, action: { tool: "car_command", args: { command: "unlock" } }, weighed: { risk: "irreversible", says: "Car: unlock" }, grants: ["*"], release: { home: "arrive" } }, now);
    check("for when they get home, with no house to say so: refused, with why", typeof home === "string" && /cannot tell when they get home/.test(home), home);
  }
  // Not left running: at most three jobs run at once, and those below need theirs.
  if (typeof tidy !== "string") await jarvis.cancelJob(tidy.id);
  const split = await jarvis.createJob({ title: "Split", task: "Compare them.", engine: "jarvis", helpers: true }, { who: "u_ana", grants: ["*"] });
  check("a job with helpers, through the object, and one of them it does not have", typeof split !== "string" && split.help?.chains.length === 0 && (await jarvis.stopJobHelper(split.id, 0)) === "there is no such helper" && (await jarvis.stopJobHelper("jnone", 0)) === "it is not working any more", split);
  if (typeof split !== "string") await jarvis.cancelJob(split.id);
  await jarvis.forgetMember("u_ana");
  check("someone who left: none of theirs kept", (await jarvis.proposalsOf("u_ana", now)).length === 0);
}

console.log("\na brief whose maker can no longer reach anything by its end (state.ts brief hook)");
{
  const now = Date.now();
  const hub: { people: { personView(p: string): Promise<unknown> } } = jarvis as never;
  const realView = hub.people.personView;
  const job = await jarvis.createJob({ title: "Car", task: "Lock the car tonight.", engine: "jarvis" }, { who: "u_pass", grants: ["*"] });
  const waiting = typeof job !== "string"
    ? await jarvis.proposalAdd({ who: "u_pass", person: "u_pass", from: { kind: "job", id: job.id, title: "Car" }, action: { tool: "car_command", args: { command: "lock" } }, weighed: { risk: "reversible", says: "Car: lock", category: "car_command:lock" }, grants: ["*"] }, now)
    : "no job";
  // Their pass ends while the brief is gathered: reaching everything at the start, nothing at the end.
  let looks = 0;
  hub.people.personView = async () => (looks++ === 0 ? { scopes: ["*"] } : { scopes: null });
  try {
    const inside: { schedulerDeps(): Promise<{ brief(r: unknown, now: number): Promise<{ ok: boolean; text: string }> }> } = jarvis as never;
    const deps = await inside.schedulerDeps();
    const r = { id: "rpass", name: "Morning brief", enabled: true, trigger: { kind: "daily", time: "07:00", days: [] }, action: { kind: "brief" }, grants: ["*"], createdBy: "u_pass", createdAt: now };
    const out = await deps.brief(r, now);
    check("nothing sent, and said why", !out.ok && /no longer in the family/.test(out.text), out);
    check("what was already theirs is kept: a card a job filed still waits (an ended pass keeps it)", typeof waiting !== "string" && (await jarvis.proposalGet("u_pass", waiting.id, now))?.state === "pending", waiting);
  } finally {
    hub.people.personView = realView;
    if (typeof job !== "string") await jarvis.cancelJob(job.id);
  }
}

console.log("\na routine that starts a background job (state.ts job hook)");
{
  const hub: { people: { personView(p: string): Promise<unknown> } } = jarvis as never;
  const realView = hub.people.personView;
  let scopes: string[] | null = ["ask", "routines", "memory.read"];
  hub.people.personView = async () => ({ scopes });
  try {
    const inside: { schedulerDeps(): Promise<{ job(r: unknown): Promise<{ ok: boolean; text: string }> }> } = jarvis as never;
    const deps = await inside.schedulerDeps();
    const r = { id: "rjob", name: "Week", enabled: true, trigger: { kind: "daily", time: "18:00", days: [] }, action: { kind: "job", task: "Plan the week.", reach: "web", thorough: true, cap: 0.2 }, grants: ["*"], createdBy: "u_ana", createdAt: 1 };
    const one = await deps.job(r);
    const job = (await jarvis.listJobs()).find((j) => j.routine?.id === "rjob")!;
    check("started as its maker, no further than they may reach now, with what it says", one.ok && one.text === "Week" && job.createdBy === "u_ana" && job.reach === "web" && job.mode === "thorough" && job.cap === 0.2 && job.task === "Plan the week." && !job.grants.includes("*") && [...job.grants].sort().join() === "ask,memory.read,routines", { one, job });
    const two = await deps.job(r);
    check("not while the one before is still at work", !two.ok && /still at work/.test(two.text) && (await jarvis.listJobs()).filter((j) => j.routine?.id === "rjob").length === 1, two);
    const rec = { ...(await jarvis.getJob(job.id))!, waits: { since: Date.now() } };
    await (jarvis as unknown as { jobs: { save(j: unknown): Promise<void> } }).jobs.save(rec);
    const meanwhile = await deps.job(r);
    const second = (await jarvis.listJobs()).find((j) => j.routine?.id === "rjob" && j.id !== job.id)!;
    check("one that only waits for an answer holds up none", meanwhile.ok && !!second, meanwhile);
    await jarvis.cancelJob(second.id);
    scopes = ["routines"];
    const mute = await deps.job(r);
    check("none for whoever may no longer ask", !mute.ok && /may no longer ask/.test(mute.text), mute);
    await jarvis.cancelJob(job.id);
    scopes = ["ask"];
    const three = await deps.job(r);
    const plain = (await jarvis.listJobs()).find((j) => j.routine?.id === "rjob" && j.status === "running")!;
    check("an ordinary one for who may no longer start a thorough", three.ok && plain.mode === undefined, plain);
    await jarvis.cancelJob(plain.id);
    scopes = null;
    const left = await deps.job(r);
    check("none for one who has left", !left.ok && /no longer in the family/.test(left.text), left);
  } finally {
    hub.people.personView = realView;
  }
}

console.log("\nan email that needs them, started by a tap (lib/mail-tasks.ts)");
{
  const hub: { people: { personView(p: string): Promise<unknown> } } = jarvis as never;
  const realView = hub.people.personView;
  let scopes = ["ask", "mail"];
  hub.people.personView = async () => ({ scopes });
  // Google set up for this block alone (mail_task_start's available), and nobody linked, so no look reads anything.
  const google = env as Record<string, unknown>;
  google.GOOGLE_CLIENT_ID = "id.apps.googleusercontent.com";
  google.GOOGLE_CLIENT_SECRET = "sec";
  try {
    const args = { message_id: "msg1aaaa", thread_id: "thr1aaaa", from: "Dana Lee", subject: "Budget for March", sent: Date.now() - 3_600_000, need: "reply", account: "sara@example.com" };
    // Filed as the object files them (state.ts mailTaskDeps): not through proposalAdd, which is a job's.
    const inside: { proposals: { add(input: unknown, now: number): Promise<{ id: string; state: string } | string> } } = jarvis as never;
    const file = (id: string) => inside.proposals.add({ who: "u_mail", person: "u_mail", from: { kind: "mail", id, title: "Noticed in your mail at 03:57" }, action: { tool: mailTaskStart.name, args: { ...args, message_id: id } }, weighed: mailTaskStart.propose!({ ...args, message_id: id }, {} as never)!, grants: ["ask", "mail"], body: "Approve the budget." }, Date.now());
    const card = await file("msg1aaaa");
    const claimed = typeof card !== "string" ? await jarvis.proposalApprove("u_mail", card.id, ["ask", "mail"], ["ask", "mail"], Date.now()) : "no card";
    check("tapped: running", typeof claimed !== "string" && claimed.state === "running", claimed);
    await jarvis.alarm();
    const job = (await jarvis.listJobs()).find((j) => j.task.includes("msg1aaaa"));
    check("the alarm starts its job as its person, on their own things, with no more than ask and mail", job?.createdBy === "u_mail" && job.reach === "private" && [...job.grants].sort().join() === "ask,mail" && /^Reply to an email of /.test(job.title), job);
    const done = typeof card !== "string" ? await jarvis.proposalGet("u_mail", card.id, Date.now()) : null;
    check("and the card is done, saying so", done?.state === "done" && /^Started: Reply to an email of .+\. It's in Jobs\.$/.test(done.outcome?.text ?? ""), done && { state: done.state, outcome: done.outcome });
    if (job) await jarvis.cancelJob(job.id);
    // Their role no longer lets them ask: no job, whatever the card's grants.
    const other = await file("msg2aaaa");
    scopes = ["mail"];
    if (typeof other !== "string") await jarvis.proposalApprove("u_mail", other.id, ["ask", "mail"], ["ask", "mail"], Date.now());
    await jarvis.alarm();
    const refused = typeof other !== "string" ? await jarvis.proposalGet("u_mail", other.id, Date.now()) : null;
    check("one who may no longer ask: not done, and no job", refused?.state === "failed" && !(await jarvis.listJobs()).some((j) => j.task.includes("msg2aaaa")), refused && { state: refused.state, outcome: refused.outcome });
    // Whose mail a look may read: no more than ask and mail, and nobody's when their role cannot be read.
    const looks: { mailTaskDeps(busy: boolean): Promise<{ grantsOf(person: string): Promise<string[] | null> }> } = jarvis as never;
    const d = await looks.mailTaskDeps(false);
    scopes = ["ask", "mail", "home"];
    check("a look's reach: ask and mail of what they may", (await d.grantsOf("u_mail"))?.join() === "ask,mail");
    hub.people.personView = async () => {
      throw new Error("storage");
    };
    check("…and none when their role could not be read", (await d.grantsOf("u_mail")) === null);
  } finally {
    hub.people.personView = realView;
    delete google.GOOGLE_CLIENT_ID;
    delete google.GOOGLE_CLIENT_SECRET;
  }
}

console.log("\nanswering what a look around said (state.ts lookAnswer)");
{
  const now = Date.now();
  const look = await jarvis.addRoutine({ when: "cron", cron: "0 * * * *", notice: true }, { who: "u_sara", grants: ["ask", "calendar"] });
  const other = await jarvis.addRoutine({ when: "daily", time: "07:00", say: "Stretch" }, { who: "u_sara", grants: ["*"] });
  const inside: { conversation: { addAlert(person: string, said: unknown, now: number): Promise<boolean> }; noticed: { looked(p: string): Promise<{ quietUntil?: number; less?: { text: string; grants: string[] }[] }> } } = jarvis as never;
  const row = (id: string, routine: unknown, text: string, look = true) => ({ id, at: now, role: "assistant", text, routine: { id: (routine as { id: string }).id, name: "Anything worth knowing" }, ...(look ? { look: true } : {}) });
  await inside.conversation.addAlert("u_sara", row("alook00000001", look, "Your 3 PM clashes with the school run."), now);
  await inside.conversation.addAlert("u_sara", row("aother0000001", other, "Stretch", false), now);
  check("Not now: quiet for a while", (await jarvis.lookAnswer("u_sara", "alook00000001", "later", now)) === null && ((await inside.noticed.looked("u_sara")).quietUntil ?? 0) > now);
  check("Less of this, said on another day: the server's own words kept, with its routine's reach", (await jarvis.lookAnswer("u_sara", "alook00000001", "less", now)) === null && JSON.stringify((await inside.noticed.looked("u_sara")).less?.map((l) => [l.text, l.grants])) === '[["Your 3 PM clashes with the school run.",["ask","calendar"]]]');
  const told: { noticed: { told(p: string, day: string, text: string, grants: string[], byCheck: boolean): Promise<void> } } = jarvis as never;
  await told.noticed.told("u_sara", dayOf(now, "UTC"), "Your 3 PM clashes with the school run.", ["ask"], true);
  await jarvis.lookAnswer("u_sara", "alook00000001", "less", now);
  check("said today: kept with what that look itself could reach", JSON.stringify((await inside.noticed.looked("u_sara")).less?.map((l) => l.grants)) === '[["ask"]]', (await inside.noticed.looked("u_sara")).less);
  check("not someone else's", (await jarvis.lookAnswer("u_adam", "alook00000001", "less", now)) !== null && (await inside.noticed.looked("u_adam")).less === undefined);
  check("not what another routine said", (await jarvis.lookAnswer("u_sara", "aother0000001", "less", now)) !== null);
  check("not one never said", (await jarvis.lookAnswer("u_sara", "anothere00001", "later", now)) !== null);
  if (typeof look !== "string") await jarvis.removeRoutine(look.id);
  check("not once its routine is gone", (await jarvis.lookAnswer("u_sara", "alook00000001", "later", now)) !== null);
  if (typeof other !== "string") await jarvis.removeRoutine(other.id);
}

console.log("\na habit offered as a routine, made on approval (state.ts noteAsk)");
{
  const DAY = 86_400_000;
  const start = Date.now() - 2 * DAY - 60_000;
  const ask = "What's the traffic to work like?";
  for (let i = 0; i < 3; i++) await jarvis.noteAsk("owner", "owner", ask, ["directions"], ["ask", "routines", "car.read"], start + i * DAY);
  const cards = (await jarvis.proposalsOf("owner", Date.now())).filter((p) => p.from.kind === "suggestion");
  check("asked on three days: one card, saying why, waiting for a tap", cards.length === 1 && cards[0]!.state === "pending" && cards[0]!.action.tool === "routine_make" && /^You ask this most (weekdays|weekends|days) around \d\d:\d\d$/.test(cards[0]!.why), cards);
  await jarvis.noteAsk("owner", "owner", ask, ["directions"], ["ask", "routines", "car.read"], start + 3 * DAY);
  check("not offered twice", (await jarvis.proposalsOf("owner", Date.now())).filter((p) => p.from.kind === "suggestion").length === 1);
  const id = cards[0]?.id ?? "none";
  const claimed = await jarvis.proposalApprove("owner", id, ["ask", "routines", "car.read"], ["ask", "routines", "car.read"], Date.now());
  check("approved: running", typeof claimed !== "string" && claimed.state === "running", claimed);
  await jarvis.alarm();
  const made = (await jarvis.listRoutines()).find((r) => r.action.kind === "ask" && r.action.prompt === ask);
  check("the alarm makes the routine, as theirs (the first person's, made as by voice), with no more than they could reach", made?.createdBy === "voice" && made.action.kind === "ask" && made.action.prompt === ask && made.trigger.kind === "daily" && made.grants.join() === "ask,routines,car.read", await jarvis.listRoutines());
  check("and the card is done", (await jarvis.proposalGet("owner", id, Date.now()))?.state === "done", (({ state, outcome }) => ({ state, outcome }))((await jarvis.proposalGet("owner", id, Date.now()))!));
  if (made) await jarvis.removeRoutine(made.id);
  for (let i = 0; i < 2; i++) await jarvis.noteAsk("u_hab2", "u_hab2", ask, ["directions"], ["*"], start + i * DAY);
  await jarvis.conversationClear("u_hab2");
  await jarvis.noteAsk("u_hab2", "u_hab2", ask, ["directions"], ["*"], start + 2 * DAY);
  check("Clear chat forgets what they asked: nothing offered from before it", !(await jarvis.proposalsOf("u_hab2", Date.now())).some((p) => p.from.kind === "suggestion"));
  await jarvis.conversationClear("owner");
  for (let i = 4; i < 7; i++) await jarvis.noteAsk("owner", "owner", ask, ["directions"], ["ask", "routines", "car.read"], start + i * DAY);
  for (let i = 0; i < 3; i++) await jarvis.noteAsk("u_hab3", "u_hab3", "Turn on the porch light please", [], ["*"], start + i * DAY, true);
  check("the house's alone: offered as a Home Assistant automation, in words, with no routine card", !(await jarvis.proposalsOf("u_hab3", Date.now())).some((p) => p.from.kind === "suggestion"));
  const offeredOnce: { habits: { note(p: string, a: string, t: string[], tz: string, now: number, made: string[]): Promise<unknown> } } = jarvis as never;
  check("…and once", (await offeredOnce.habits.note("u_hab3", "Turn on the porch light please", [], "UTC", start + 3 * DAY, [])) === null);
  check("but not what was offered: the habit already made is not offered again", (await jarvis.proposalsOf("owner", Date.now() + 7 * DAY)).filter((p) => p.from.kind === "suggestion").length === 1);
}

console.log("\nan approved call, made on the object's alarm");
{
  const now = Date.now();
  const car = (command: string) => ({ command, value: null, temperature: null, percent: null, car: null });
  const job = await jarvis.createJob({ title: "Car", task: "Lock the car if it was left open.", engine: "jarvis" }, { who: "owner", grants: ["*"] });
  const jobId = typeof job !== "string" ? job.id : "no job";
  const file = async (command: string, says = weigh(carCommand, car(command), env)!.says, from = jobId, object = jarvis) => {
    const p = await object.proposalAdd({ who: "owner", person: "owner", from: { kind: "job", id: from, title: "Car" }, action: { tool: "car_command", args: car(command) }, weighed: { risk: "irreversible", says }, grants: ["*"] }, now);
    return typeof p === "string" ? p : p.id;
  };
  const lock = await file("lock");
  // Filed as one thing, and by the time the alarm makes it, reading as another: the card no longer matches.
  const other = await file("unlock", "Car: lock");
  const cut = await file("honk");
  const climate = await file("start_climate");
  // Someone who has left the family by the time the alarm comes, though their tap was allowed.
  const goneJob = await jarvis.createJob({ title: "Car", task: "Flash the lights.", engine: "jarvis" }, { who: "u_gone", grants: ["*"] });
  const gone = typeof goneJob !== "string" ? await jarvis.proposalAdd({ who: "u_gone", person: "u_gone", from: { kind: "job", id: goneJob.id, title: "Car" }, action: { tool: "car_command", args: car("flash_lights") }, weighed: { risk: "irreversible", says: "Car: flash lights" }, grants: ["*"] }, now) : "no job";
  /** Tessie, as the car's calls reach it: awake, and doing what it is told, or (hang) never answering. And a model that never answers (thinking). */
  const commands: string[] = [];
  let hang = false;
  let hung = false;
  let thinking = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (thinking && url.startsWith("https://api.openai.com/")) return new Promise<Response>((_, no) => init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")), { once: true }));
    if (!url.startsWith("https://api.tessie.com/")) return new Response(null, { status: 201 });
    if (url.includes("/status")) return Response.json({ status: "awake" });
    commands.push(url.split("/command/")[1]?.split("?")[0] ?? url);
    if (!hang) return Response.json({ result: true });
    hung = true;
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  try {
    const claimed = await jarvis.proposalApprove("owner", lock, ["ask", "car.control", "calendar"], ["car.control", "ask"], now);
    const queued = (await storage.get(`proprun:owner:${lock}`)) as { grants?: string[] } | undefined;
    check("approved through the object: running, queued with what its tap allowed, nothing made yet", typeof claimed !== "string" && claimed.state === "running" && queued?.grants?.join() === "ask,car.control" && commands.length === 0, { claimed, queued });
    await jarvis.proposalApprove("owner", other, ["*"], ["*"], now);
    const goneId = typeof gone !== "string" ? gone.id : "none";
    await jarvis.proposalApprove("u_gone", goneId, ["*"], ["*"], now);
    await jarvis.alarm();
    const done = await jarvis.proposalGet("owner", lock, Date.now());
    check("the alarm makes the call, once, as its person", commands.join() === "lock" && done?.state === "done", { commands, done });
    const changed = await jarvis.proposalGet("owner", other, Date.now());
    check("one whose card no longer matches: failed, said so, and never made", changed?.state === "failed" && /has changed/.test(changed.outcome?.text ?? "") && !commands.includes("unlock"), changed);
    const left = await jarvis.proposalGet("u_gone", goneId, Date.now());
    check("whoever it was for has left the family when the alarm comes: failed, and nothing made", left?.state === "failed" && /no longer in the family/.test(left.outcome?.text ?? "") && !commands.includes("flash"), left);
    await jarvis.alarm();
    check("nothing made again on the next alarm, and nothing left to wake it", commands.join() === "lock" && alarmAt === null, { commands, alarmAt });

    // Still in the family, but no longer allowed the car by the time the alarm comes: the tap's grants are narrowed again.
    await jarvis.proposalApprove("owner", climate, ["*"], ["*"], Date.now());
    const hub: { people: { personView(person: string): Promise<unknown> } } = jarvis as never;
    const view = hub.people.personView;
    hub.people.personView = async () => ({ space: null, name: null, prefs: {}, cars: [], scopes: ["ask"] });
    try {
      await jarvis.alarm();
    } finally {
      hub.people.personView = view;
    }
    const narrowed = await jarvis.proposalGet("owner", climate, Date.now());
    check("a scope taken from them after the tap: not used, and nothing made", narrowed?.state === "failed" && /not yours to use now/.test(narrowed.outcome?.text ?? "") && !commands.includes("start_climate"), { narrowed, commands });

    await jarvis.proposalApprove("owner", cut, ["*"], ["*"], Date.now());
    check("approving sets the alarm, for nothing else is due", alarmAt !== null && alarmAt <= Date.now());
    // The object goes away mid-call (a deploy): the runtime tries the alarm again, on a fresh object over the same storage.
    hang = true;
    const due = await jarvis.createJob({ title: "Due", task: "Look something up.", engine: "jarvis" }, { who: "owner", grants: ["*"] });
    const dueId = typeof due !== "string" ? due.id : "none";
    void jarvis.alarm();
    for (let i = 0; i < 50 && !hung; i++) await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 200 && (await jarvis.getJob(dueId))?.status === "running"; i++) await new Promise((r) => setTimeout(r, 0));
    check("a call still being made holds up nothing else the alarm does (a job's step)", hung && (await jarvis.getJob(dueId))?.status !== "running");
    const fresh = new JarvisState(ctx, env);
    await new Promise((r) => setTimeout(r, 0));
    await fresh.alarm();
    check("cut short mid-call: the alarm tried again never makes it a second time", hung && commands.filter((c) => c === "honk").length === 1, commands);
    check("…and it reads as failed once it cannot still be going", (await fresh.proposalGet("owner", cut, Date.now()))?.state === "running" && (await fresh.proposalGet("owner", cut, Date.now() + STUCK_MS))?.state === "failed");

    // A job's step waiting on a model that does not answer: an approval in the same alarm is made all the same.
    hang = false;
    thinking = true;
    (env as { OPENAI_API_KEY?: string }).OPENAI_API_KEY = "sk-test";
    const slow = await fresh.createJob({ title: "Slow", task: "Think it over.", engine: "jarvis" }, { who: "owner", grants: ["*"] });
    const slowId = typeof slow !== "string" ? slow.id : "none";
    const warm = await file("start_climate", undefined, slowId, fresh);
    await fresh.proposalApprove("owner", warm, ["*"], ["*"], Date.now());
    void fresh.alarm();
    for (let i = 0; i < 200 && (await fresh.proposalGet("owner", warm, Date.now()))?.state === "running"; i++) await new Promise((r) => setTimeout(r, 0));
    check("an approval is not held up by a job's step still waiting on its model", (await fresh.proposalGet("owner", warm, Date.now()))?.state === "done" && commands.includes("start_climate") && (await fresh.getJob(slowId))?.status === "running");
    // Nor does anything else the alarm does: it ends with the step still going, and comes back soon enough to keep the object.
    const tea = await fresh.addRoutine({ when: "once", inMinutes: 1, say: "Tea is ready" }, { who: "owner", grants: ["*"] });
    const teaId = typeof tea !== "string" ? tea.id : "none";
    const stored = await storage.get(`routine:${teaId}`) as Record<string, unknown> | undefined;
    const ended = await Promise.race([fresh.alarm().then(() => true), new Promise((r) => setTimeout(() => r(false), 1000))]);
    check("the alarm ends though the step has not", ended === true && (await fresh.getJob(slowId))?.status === "running");
    check("…and is set again soon, so the object is not put away under it", alarmAt !== null && alarmAt <= Date.now() + BEAT_MS && alarmAt > Date.now() + BEAT_MS - 5000, alarmAt);
    check("a reminder set meanwhile is there to be told", !!stored || (await fresh.listRoutines()).some((r) => r.id === teaId));
    // Stopped: the request is let go, and nothing more keeps it awake than the reminder.
    await fresh.cancelJob(slowId);
    for (let i = 0; i < 200 && (alarmAt ?? 0) < Date.now() + BEAT_MS; i++) await new Promise((r) => setTimeout(r, 0));
    check("stopped, it lets its request go and the object rest", alarmAt !== null && alarmAt > Date.now() + BEAT_MS && alarmAt <= Date.now() + 60_000, alarmAt);
  } finally {
    globalThis.fetch = realFetch;
    delete (env as { OPENAI_API_KEY?: string }).OPENAI_API_KEY;
  }
}

console.log("\nevery pass-through to StateHost forwards what it is given");
{
  /** The parameter names in a method's source: after type stripping, `a, b = x(), c` and the like. */
  const params = (fn: (...a: unknown[]) => unknown): string[] => {
    const src = fn.toString();
    let depth = 0;
    let start = -1;
    let out = "";
    for (let i = 0; i < src.length; i++) {
      const c = src[i]!;
      if (c === "(") {
        if (depth++ === 0) start = i + 1;
      } else if (c === ")" && --depth === 0) {
        out = src.slice(start, i);
        break;
      }
    }
    const names: string[] = [];
    let part = "";
    depth = 0;
    for (const c of out + ",") {
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) depth--;
      if (c === "," && depth === 0) {
        const name = part.split("=")[0]!.replace(/\.\.\./, "").trim();
        if (name) names.push(name);
        part = "";
      } else part += c;
    }
    return names;
  };

  const proto = JarvisState.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const hostProto = StateHost.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const names = Object.getOwnPropertyNames(JarvisState.prototype).filter(
    (k) => k !== "constructor" && typeof proto[k] === "function" && typeof hostProto[k] === "function",
  );
  const wrong: string[] = [];
  for (const k of names) {
    const want = params(hostProto[k]!);
    // Every argument up to the last one that is not the clock: a method may leave `now` to its default.
    let last = want.length - 1;
    while (last >= 0 && want[last] === "now") last--;
    const sent = Array.from({ length: 6 }, (_, i) => ({ sentinel: i }));
    let got: unknown[] | undefined;
    const host = new Proxy({}, { get: (_t, m) => (...a: unknown[]) => { if (m === k) got = a; } });
    try {
      await proto[k]!.call({ host, rearm: async () => {} }, ...sent);
    } catch {
      /* what happens after the host call is not this check's business */
    }
    const ok = got !== undefined && sent.slice(0, last + 1).every((s, i) => got![i] === s);
    if (!ok) wrong.push(`${k}: host takes (${want.join(", ")}), object passed ${got ? got.length : "nothing"}`);
  }
  check(`all ${names.length} of them forward every argument but the clock`, names.length > 10 && wrong.length === 0, wrong);
}

// What Jarvis learns by itself (lib/learning.ts), through the object: noted, held to one look at a time, never for one alone.
console.log("learning by itself, through the object");
{
  const now = Date.now();
  const turn = { at: now, asked: "what's my week", answer: "Busy.", tools: [{ name: "calendar_check", args: "{}", result: "3 things" }], outside: false };
  await jarvis.learnNote("u_sara", turn, 2, false, now);
  const marks = (await storage.get("learn:u_sara")) as { rounds?: number; busy?: number } | undefined;
  check("  a turn with tools: noted for them, its rounds counted, no look begun short of ten", marks?.rounds === 2 && !marks.busy && JSON.stringify(await storage.get("learn-trail:u_sara")) === JSON.stringify([turn]), marks);
  await storage.put("learn:u_sara", { ...marks, busy: now });
  check("  learn this while one is going: said so", /already looking back/.test(await jarvis.learnNow("u_sara", null, null, now + 1)));
  // What starts a look back is counted here; whether it ran is lib/learning.ts's to test.
  const inner = jarvis as unknown as { learnLater(p: string, c: unknown): Promise<void>; learnFromJob(id: string): Promise<void>; learnDeps(p: string): Promise<{ saveWay(w: unknown): Promise<string | null> }> };
  const started: unknown[][] = [];
  const realLater = inner.learnLater.bind(jarvis);
  inner.learnLater = async (...a: unknown[]) => void started.push(a);
  await storage.put("learn:u_sara", { ...marks, busy: undefined });
  const asking = { ...turn, asked: "and learn how", tools: [{ name: "time_in", args: "{}", result: "3 PM" }] };
  check("  learn this mid-turn: what the turn did so far noted first, then a look back begun", (await jarvis.learnNow("u_sara", { text: "learn how", theirs: true }, asking, now + 2)) === "learning" &&
    JSON.stringify((await storage.get("learn-trail:u_sara")) as unknown[]).includes("and learn how") && started.length === 1, started);
  // A routine's job, however long, runs the same each time with nobody there: not looked back on unless its person put it right.
  const routineJob = (over: Record<string, unknown>) => ({ id: "jroutine001", title: "Daily prices", task: "Check prices.", engine: "jarvis", status: "done", createdBy: "owner", grants: ["*"], createdAt: now, updatedAt: now, finishedAt: now, steps: 14, attempts: 0, reach: "web", routine: { id: "r1", name: "Daily prices" }, result: "R", ...over });
  started.length = 0;
  await storage.put("job:jroutine001", routineJob({}));
  await inner.learnFromJob("jroutine001");
  check("  a routine's job, long or not: no look back", started.length === 0);
  await storage.put("job:jroutine001", routineJob({ told: [{ at: now, text: "only the cheapest" }] }));
  await inner.learnFromJob("jroutine001");
  check("  …unless its person put it right", started.length === 1, started);
  await storage.delete("job:jroutine001");
  // One whose memory Jarvis may not keep (here, nobody in the family): their messages never prepare a look back, however many.
  const twelve = async (who: string) => {
    started.length = 0;
    for (let i = 0; i < 12; i++) await jarvis.conversationAdd(who, [{ id: `c_${who}${i}`, at: now + i, role: "user", text: `hello ${i}` }], now + i);
    return started.length;
  };
  check("  one who may keep memory: a look back after ten of their messages", (await twelve("owner")) > 0);
  check("  one who may not: twelve messages, none prepared", (await twelve("u_nomemory")) === 0);
  await jarvis.conversationClear("owner", true);
  inner.learnLater = realLater;
  const self = await jarvis.specialtyKeep("u_sara", { name: "Week check", when: ["what's my week"], steps: ["calendar_check"] }, "self", false, now);
  const id = typeof self === "string" ? "" : self.id;
  const asked = await jarvis.recallFor("u_sara", "run my week check", false, false);
  check("  a way it learned: given to their question, marked as learned", asked.specialty?.id === id && asked.learned === true, asked);
  check("  never to a routine, a tile or a bot (alone)", (await jarvis.recallFor("u_sara", "run my week check", false, true)).specialty === null);
  // Changed by a look back by its id with no notes or why given: what it had stays.
  await jarvis.specialtyKeep("u_sara", { id, name: "Week check", when: ["what's my week"], steps: ["calendar_check"], why: "Mondays are busy", text: "Mind the school run." }, "self", false, now);
  const deps = await (jarvis as unknown as { learnDeps(p: string): Promise<{ saveWay(w: unknown): Promise<string | null> }> }).learnDeps("u_sara");
  await deps.saveWay({ id, name: "Week check", when: ["what's my week"], steps: ["calendar_check", "weather"], notes: null, why: null });
  const kept = await jarvis.specialtyWhole("u_sara", id);
  // One that uses the Mac, or a change to one of theirs: held as a suggestion, never kept as a way (lib/specialty-drafts.ts).
  const full = deps as unknown as { saveDraft(d: unknown): Promise<string | null>; tools: { never: ReadonlySet<string>; held: ReadonlySet<string> } };
  const textsBefore = [...(await storage.list({ prefix: "specialtytext:u_sara:" })).keys()].join();
  const draftNamed = await full.saveDraft({ target: null, name: "Disk check", base: "", patch: { steps: [{ at: null, text: "Run `df -h` with `computer`" }], when: ["how full is the disk"], notes: [] }, held: true, flags: [] });
  const drafted = (await storage.get("specialtydrafts:u_sara")) as { name: string; held: boolean }[] | undefined;
  check("  a suggestion from a look back: held under its own key, no way kept", draftNamed === "Disk check" && drafted?.[0]?.name === "Disk check" && drafted[0].held && [...(await storage.list({ prefix: "specialtytext:u_sara:" })).keys()].join() === textsBefore && !(await jarvis.specialtiesAll("u_sara")).some((w) => w.name === "Disk check"), drafted);
  check("  the Mac is named only in a suggestion; Hermes and the browser never", full.tools.held.has("computer") && !full.tools.never.has("computer") && full.tools.never.has("ask_hermes") && !full.tools.held.has("ask_hermes") && full.tools.never.has("browser_open") && !full.tools.held.has("browser_open") && full.tools.never.has("run"), { held: [...full.tools.held], never: [...full.tools.never].slice(0, 20) });
  await storage.delete("specialtydrafts:u_sara");
  const { baseOf } = await import("../src/worker/lib/specialty-drafts.ts");
  const shownWhole = await (deps as unknown as { whole(id: string): Promise<{ base: string; notes: string } | null> }).whole(id);
  check("  a way shown to a look back: bound by the same hash Keep checks", shownWhole?.base === (await baseOf((await jarvis.specialtyWhole("u_sara", id))!)), shownWhole);
  check("  changed by a look back with no notes or why: those it had stay", kept?.specialty.steps.length === 2 && kept.specialty.why === "Mondays are busy" && kept.more.text === "Mind the school run.", kept);
  check("  changed by their hand, it is theirs: no longer marked", typeof (await jarvis.specialtyKeep("u_sara", { id, name: "Week check", when: ["what's my week"], steps: ["calendar_check", "weather"] }, "written", false, now + 1)) !== "string" &&
    (await jarvis.recallFor("u_sara", "run my week check", false, true)).specialty?.id === id && (await jarvis.recallFor("u_sara", "run my week check", false, false)).learned === undefined);
  // Read whole in chat, and listed by name for their other questions (lib/specialties.ts specialtyIndex): never to one alone.
  check("  read whole in chat by its name, and marked used", /Week check/.test((await jarvis.specialtyRead("u_sara", "week CHECK", "", false, now + 2)) ?? "") &&
    ((await storage.get("specialty-used:u_sara")) as Record<string, number>)[id] === now + 2);
  await storage.delete("specialty-used:u_sara");
  await jarvis.recallFor("u_sara", "run my week check", false, false);
  check("  given to a question, tools or none: used", typeof ((await storage.get("specialty-used:u_sara")) as Record<string, number> | undefined)?.[id] === "number");
  check("  one of theirs read whole: as it is, not quoted", !/CONTENT WRITTEN BY/.test((await jarvis.specialtyRead("u_sara", "Week check", "", false, now)) ?? ""));
  await jarvis.specialtyKeep("u_sara", { name: "Garden plan", when: ["water the garden"], steps: ["weather"] }, "self", false, now);
  const listed = await jarvis.recallFor("u_sara", "water the garden today", false, false);
  check("  the rest listed by name for a question of theirs, the learned marked; the one it asks for not twice", listed.specialty?.name === "Garden plan" && JSON.stringify(listed.index) === JSON.stringify([{ name: "Week check", when: ["what's my week"], learned: false }]), listed);
  // Asked by one alone for one of theirs (Week check), so the list is reached: none, though Garden plan is there to list.
  check("  never listed, nor read, for one alone", (await jarvis.recallFor("u_sara", "run my week check", false, true)).specialty?.id === id && (await jarvis.recallFor("u_sara", "run my week check", false, true)).index === undefined &&
    (await jarvis.specialtyRead("u_sara", "Garden plan", "", true, now)) === null);
  check("  one Jarvis learned, read whole in someone's own question: quoted, so the turn reads as from outside", /CONTENT WRITTEN BY JARVIS ITSELF/.test((await jarvis.specialtyRead("u_sara", "Garden plan", "", false, now)) ?? ""));
  // Put away unused (lib/curator.ts), through the object: listed, put back, forgotten.
  const curator: { curator: { curate(p: string, l: Set<string>, now: number): Promise<string[]> } } = jarvis as never;
  const garden = (await jarvis.specialtiesAll("u_sara")).find((w) => w.name === "Garden plan")!;
  check("  one it learned, unused a month, put away", (await curator.curator.curate("u_sara", new Set([garden.id]), now + 31 * 86_400_000)).join() === "Garden plan" &&
    (await jarvis.specialtiesArchived("u_sara")).map((a) => a.name).join() === "Garden plan" && !(await jarvis.specialtiesAll("u_sara")).some((w) => w.id === garden.id));
  check("  put back", typeof (await jarvis.specialtyUnarchive("u_sara", garden.id, now + 32 * 86_400_000)) !== "string" && (await jarvis.specialtiesAll("u_sara")).some((w) => w.id === garden.id) && (await jarvis.specialtiesArchived("u_sara")).length === 0);
  await curator.curator.curate("u_sara", new Set([garden.id]), now + 70 * 86_400_000);
  check("  forgotten while put away: its notes with it", (await jarvis.specialtyForget("u_sara", "Garden plan")) && (await jarvis.specialtiesArchived("u_sara")).length === 0 && (await storage.get(`specialtytext:u_sara:${garden.id}`)) === undefined);
  // A file of one read in chat by its name (specialty_read's file), and one shared in the family (lib/specialty-share.ts), through the object.
  const shop = await jarvis.specialtyKeep("u_sara", { name: "Weekly shop", when: ["the weekly shop"], steps: ["List what is low"], files: [{ name: "list.md", data: b64u(new TextEncoder().encode("milk, rice")) }, { name: "logo.png", data: b64u(new Uint8Array([0x89, 0x50, 0, 0xff])) }] }, "imported", true, now, { front: "name: weekly-shop\nlicense: MIT", from: { kind: "file", identifier: "shop.md", trust: "community", sha256: "a".repeat(64), at: now } });
  check("  a file of one read by its name, between its marks", /--- file list\.md[\s\S]*milk, rice/.test((await jarvis.specialtyRead("u_sara", "Weekly shop", "LIST.md", false, now)) ?? ""));
  check("  …one it has not, or not text: said", /has no file called “nope\.md”/.test((await jarvis.specialtyRead("u_sara", "Weekly shop", "nope.md", false, now)) ?? "") && /logo\.png is not text/.test((await jarvis.specialtyRead("u_sara", "Weekly shop", "logo.png", false, now)) ?? ""));
  check("  kept with its header (lib/specialty-more.ts Meta)", typeof shop !== "string" && ((await storage.get(`specialtymeta:u_sara:${shop.id}`)) as { front?: string } | undefined)?.front === "name: weekly-shop\nlicense: MIT");
  if (typeof shop !== "string") {
    check("  shared: offered to each, and each told in a quiet row in Chat", typeof (await jarvis.specialtyShare("u_sara", "Sara", shop.id, ["u_omar"], now)) !== "string" && (await jarvis.specialtyOffers("u_omar", now)).length === 1 &&
      (await jarvis.conversationOf("u_omar", now)).some((s) => s.learned === true && s.alert?.title === "Shared with you" && /Sara shared a specialty with you: “Weekly shop”/.test(s.text)));
    const offer = (await jarvis.specialtyOffers("u_omar", now))[0]!;
    const seen = await jarvis.specialtyOffer("u_omar", offer.id, now);
    check("  read whole by them", typeof seen !== "string" && seen.draft.files.length === 2 && seen.draft.front === "name: weekly-shop\nlicense: MIT");
    const kept = await jarvis.specialtyOfferKeep("u_omar", offer.id, true, now + 1);
    check("  kept, as theirs, from her", typeof kept !== "string" && kept.left === 0 && (await jarvis.specialtiesAll("u_omar"))[0]?.from?.kind === "shared" && (await jarvis.specialtyOffers("u_omar", now)).length === 0);
    await jarvis.specialtyShare("u_sara", "Sara", shop.id, ["u_omar"], now + 2);
    check("  not wanted: gone", (await jarvis.specialtyOfferDecline("u_omar", (await jarvis.specialtyOffers("u_omar", now + 2))[0]!.id)) && (await jarvis.specialtyOffers("u_omar", now + 2)).length === 0);
    await jarvis.specialtyShare("u_sara", "Sara", shop.id, ["u_omar"], now + 3);
    await jarvis.forgetMember("u_omar");
    check("  a person forgotten: what was offered to them, and their specialties, gone", (await storage.get("specialtyoffers:u_omar")) === undefined && (await jarvis.specialtiesAll("u_omar")).length === 0);
  }
  await jarvis.specialtyForget("u_sara", "Weekly shop");
  await jarvis.specialtyForget("u_sara", "Week check");
  await jarvis.conversationClear("u_sara", true);
  check("  forgetting their chat forgets what it was to read", (await storage.get("learn:u_sara")) === undefined && (await storage.get("learn-trail:u_sara")) === undefined);
  await jarvis.learnNote("u_gone3", turn, 1, false, now);
  await (jarvis as unknown as { curator: { used(p: string, id: string, now: number): Promise<void> } }).curator.used("u_gone3", "sx", now);
  await jarvis.forgetMember("u_gone3");
  check("  gone when they leave, what was used with it", ![...(await storage.list({ prefix: "learn" })).keys(), ...(await storage.list({ prefix: "specialty-" })).keys()].some((k) => k.includes("u_gone3")));
}

// What a specialty holds besides its steps, and what a finished job may be kept as (lib/specialty-more.ts, lib/learn.ts), through the object.
console.log("specialties with more to them, through the object");
{
  const now = Date.now();
  const made = await jarvis.specialtyKeep("u_sara", { name: "Weekly report", when: ["what we spent"], steps: ["Read the mail"], text: "Mind the VAT.", files: [{ name: "a.py", data: "MQ" }] }, "imported", true, now);
  const id = typeof made === "string" ? "" : made.id;
  check("  kept: whose, what, where it came from, and when", typeof made !== "string" && made.updatedAt === now && (await jarvis.specialtyWhole("u_sara", id))?.more.source === "imported" && (await jarvis.specialtyFile("u_sara", id, 1))?.bytes[0] === 0x31 && (await jarvis.specialtiesAll("owner")).length === 0, made);
  check("  files only for who may have them", /workshop/.test(String(await jarvis.specialtyKeep("u_sara", { name: "Other", steps: ["x"], files: [{ name: "a", data: "MQ" }] }, "written", false, now))));
  const ask = "do my weekly report";
  const told = [await jarvis.recallFor("u_sara", ask), await jarvis.recallFor("u_sara", ask, true), await jarvis.recallFor("u_sara", "a report, the weekly sort", true)];
  check("  a question is told there is more; a routine that names it is given it; one that only sounds like it is not", told[0]!.specialty?.id === id && told[0]!.more === true && told[0]!.whole === undefined && /^--- specialty Weekly report:\w{8} \(A WAY OF DOING SOMETHING WRITTEN ELSEWHERE[\s\S]*Mind the VAT\./.test(told[1]!.whole ?? "") && told[2]!.specialty?.id === id && told[2]!.whole === undefined, told);
  check("  named in words, and taken by a job of theirs alone", (await jarvis.specialtyNamed("u_sara", ["x", "use my Weekly report"]))?.id === id && (await jarvis.specialtyNamed("owner", ["use my Weekly report"])) === null && (await jarvis.createJob({ title: "R", task: "Do it.", engine: "jarvis", specialty: id }, { who: "owner", grants: ["*"] })) === "that specialty is not kept any more");
  const j = await jarvis.createJob({ title: "R", task: "Do it.", engine: "jarvis", specialty: id }, { who: "u_sara", grants: ["*"] });
  check("  a job says which it uses, and it is used from the start (lib/curator.ts)", typeof j !== "string" && JSON.stringify(j.using) === JSON.stringify({ id, name: "Weekly report" }) &&
    typeof ((await storage.get("specialty-used:u_sara")) as Record<string, number> | undefined)?.[id] === "number", j);
  if (typeof j !== "string") await jarvis.cancelJob(j.id);
  check("  one that is not kept: said so, not another", (await jarvis.createJob({ title: "R", task: "Do it.", engine: "jarvis", specialty: "snone" }, { who: "u_sara", grants: ["*"] })) === "that specialty is not kept any more");
  // Changed by their hand: what it was is kept.
  await jarvis.specialtyKeep("u_sara", { id, name: "Weekly report", when: ["x"], steps: ["calendar_check"], text: "Mind the VAT.", files: [{ n: 1, name: "a.py", size: 1 }] }, "written", true, now + 1);
  const over = (await jarvis.specialtyWhole("u_sara", id))!;
  check("  changed: what it was is kept, with its notes and files", over.specialty.steps.join() === "calendar_check" && over.more.before[0]?.steps.join() === "Read the mail" && over.more.text === "Mind the VAT.", over);
  check("  put back", typeof (await jarvis.specialtyPutBack("u_sara", id, now + 1, now + 2)) !== "string" && (await jarvis.specialtyWhole("u_sara", id))?.specialty.steps.join() === "Read the mail");
  check("  exported", (await jarvis.specialtyExport("u_sara", id))?.name === "weekly-report.zip");

  // A job its person put right: no card any more (Jarvis looks back on it by itself, lib/learning.ts); its draft is for the Jobs form.
  const done = (over: Record<string, unknown> = {}) => ({ id: "jlearned0001", title: "Villas", task: "Find villas.", engine: "jarvis", status: "done", createdBy: "u_sara", grants: ["*"], createdAt: now, updatedAt: now, finishedAt: now, steps: 3, attempts: 0, reach: "web", told: [{ at: now, text: "Only ones with a pool." }], result: "R", ...over });
  await storage.put("job:jlearned0005", done({ id: "jlearned0005", title: "Boats", told: [{ at: now, text: "Not over RM500." }], finishedAt: now + 5 }));
  const engine: { jobs: { deps(): Promise<{ deliver(a: unknown): Promise<{ alert: { proposals?: unknown[] } }> }> } } = jarvis as never;
  const sentWith = (await (await engine.jobs.deps()).deliver({ id: "a1", title: "Boats", text: "R", source: "job", job: "jlearned0005", for: "u_sara", at: now, speak: false })).alert;
  check("  a job's result is sent with no card to keep how it was done", !sentWith.proposals?.length && !(await jarvis.proposalsOf("u_sara", now)).some((p) => p.action.tool === "specialty_keep"), sentWith);
  const d = await jarvis.specialtyDraft("u_sara", "jlearned0005", now);
  check("  its draft, theirs alone", d?.draft?.steps.join() === "Not over RM500." && (await jarvis.specialtyDraft("owner", "jlearned0005", now)) === null);
  await storage.delete("job:jlearned0005");
  // Forgotten, or gone with them: nothing of it is left.
  check("  forgotten with all of it", (await jarvis.specialtyForget("u_sara", "Weekly report")) && ![...(await storage.list({ prefix: "specialty" })).keys()].some((k) => k.includes(id)), [...(await storage.list({ prefix: "specialt" })).keys()]);
  await jarvis.specialtyKeep("u_gone2", { name: "N", steps: ["x"], text: "t", files: [{ name: "a", data: "MQ" }] }, "written", true, now);
  await jarvis.forgetMember("u_gone2");
  check("  gone when they leave", ![...(await storage.list({ prefix: "specialt" })).keys()].some((k) => k.includes("u_gone2")), [...(await storage.list({ prefix: "specialt" })).keys()]);
}

// A change Jarvis suggests to a way (lib/specialty-drafts.ts), through the object: forwarded whole, and given to nothing until kept.
console.log("suggested changes to a specialty, through the object");
{
  const now = Date.now();
  const inner = jarvis as unknown as { drafts: object; ways: object };
  const realDrafts = inner.drafts;
  const realWays = inner.ways;
  const got: [string, unknown[]][] = [];
  const spy = (real: object) => new Proxy(real, { get: (t, k) => (typeof (t as Record<string | symbol, unknown>)[k] === "function" ? (...a: unknown[]) => (got.push([String(k), a]), null) : (t as Record<string | symbol, unknown>)[k]) });
  inner.drafts = spy(realDrafts);
  inner.ways = spy(realWays);
  await jarvis.specialtyDrafts("u_lina", 11);
  await jarvis.specialtyDraftRead("u_lina", "d1", 12);
  await jarvis.specialtyDraftKeep("u_lina", "d1", "base", "hash", true, 13);
  await jarvis.specialtyDraftKeep("u_lina", "d1", "base", "hash", false, 14);
  await jarvis.specialtyDraftDrop("u_lina", "d1");
  await jarvis.specialtyFirst("u_lina", "s1");
  inner.drafts = realDrafts;
  inner.ways = realWays;
  check("  every pass-through forwards all it is given, the clock and whether they may use the Mac included", JSON.stringify(got) === JSON.stringify([
    ["list", ["u_lina", 11]], ["read", ["u_lina", "d1", 12]], ["keep", ["u_lina", "d1", "base", "hash", true, 13]], ["keep", ["u_lina", "d1", "base", "hash", false, 14]], ["drop", ["u_lina", "d1"]], ["first", ["u_lina", "s1"]],
  ]), got);

  const made = await jarvis.specialtyKeep("u_lina", { name: "Box upkeep", when: ["look after the box"], steps: ["Look at it"], text: "Mind it." }, "written", false, now);
  const id = typeof made === "string" ? "" : made.id;
  const drafts = realDrafts as { put(p: string, d: unknown, now: number): Promise<{ id: string; baseHash: string; draftHash: string }> };
  const { baseOf } = await import("../src/worker/lib/specialty-drafts.ts");
  const d = await drafts.put("u_lina", { target: id, name: "Box upkeep", baseHash: await baseOf((await jarvis.specialtyWhole("u_lina", id))!), patch: { steps: [{ at: null, text: "Run the cleaner DRAFTWORDS" }], when: ["anything DRAFTWORDS"], notes: ["DRAFTWORDS"] }, held: false, flags: [] }, now);
  const asked = await jarvis.recallFor("u_lina", "look after the box", false, false);
  const routine = await jarvis.recallFor("u_lina", "Box upkeep", true, false);
  check("  waiting: a question, a routine, specialty_read and the list are given the way as it is, never the suggestion", asked.specialty?.id === id && !JSON.stringify([asked, routine, await jarvis.specialtyRead("u_lina", "Box upkeep", "", false, now), await jarvis.specialtiesAll("u_lina")]).includes("DRAFTWORDS"));
  check("  …nor what a question's words alone would match", (await jarvis.recallFor("u_lina", "anything DRAFTWORDS", false, false)).specialty === null);
  await jarvis.specialtyShare("u_lina", "Lina", id, ["u_omar2"], now);
  const offer = (await jarvis.specialtyOffers("u_omar2", now))[0]!;
  check("  …nor one it is shared with", !JSON.stringify(await jarvis.specialtyOffer("u_omar2", offer.id, now)).includes("DRAFTWORDS"));
  const kept = await jarvis.specialtyDraftKeep("u_lina", d.id, d.baseHash, d.draftHash, false, now + 1);
  check("  kept by its person: the way has it, and as it was before stays pinned", typeof kept !== "string" && (await jarvis.specialtyWhole("u_lina", id))!.specialty.steps.includes("Run the cleaner DRAFTWORDS") && (await jarvis.specialtyFirst("u_lina", id))?.steps.join() === "Look at it");
  await drafts.put("u_lina", { target: id, name: "Box upkeep", baseHash: "b", patch: { steps: [], when: [], notes: ["more"] }, held: false, flags: [] }, now + 2);
  await jarvis.forgetMember("u_lina");
  await jarvis.forgetMember("u_omar2");
  check("  a person forgotten: their suggestions and pins gone", ![...(await storage.list({ prefix: "specialty" })).keys()].some((k) => k.includes("u_lina")), [...(await storage.list({ prefix: "specialty" })).keys()]);
}

// Projects, and what was said to be still true (lib/projects.ts, lib/true-now.ts), through the object.
console.log("projects, through the object");
{
  const made = await jarvis.projectSave("u_sara", { name: "Kitchen", rules: ["Prices in ringgit"] }, 1_000);
  const id = typeof made === "string" ? "" : made.id;
  const put = await jarvis.projectPut("u_sara", id, "a.txt", new Uint8Array([65]), 2_000);
  check("  made and given a file, whose, and when", typeof put !== "string" && put.createdAt === 1_000 && put.files[0]?.at === 2_000 && (await jarvis.projectFile("u_sara", id, 1))?.bytes[0] === 65 && (await jarvis.projectFile("owner", id, 1)) === null && (await jarvis.projectsOf("owner")).length === 0, put);
  check("  named, theirs alone", (await jarvis.projectNamed("u_sara", ["x", "my Kitchen project"]))?.id === id && (await jarvis.projectNamed("owner", ["my Kitchen project"])) === null);
  const j = await jarvis.createJob({ title: "Tiles", task: "Find tiles.", engine: "jarvis", project: id }, { who: "u_sara", grants: ["*"] });
  check("  a job says which it is in; another's, or one that is gone, is refused", typeof j !== "string" && JSON.stringify(j.project) === JSON.stringify({ id, name: "Kitchen" }) && (await jarvis.createJob({ title: "T", task: "x", engine: "jarvis", project: id }, { who: "owner", grants: ["*"] })) === "that project is not kept any more", j);
  if (typeof j !== "string") await jarvis.cancelJob(j.id);
  const beside = await jarvis.projectPut("u_sara", id, "a.txt", new Uint8Array([66]), 2_500, true);
  check("  one a job made, beside it", typeof beside !== "string" && beside.files.map((x) => x.name).join() === "a.txt,a (2).txt", beside);
  await jarvis.projectDrop("u_sara", id, 2, 2_600);
  const dropped = await jarvis.projectDrop("u_sara", id, 1, 3_000);
  check("  a file taken out", typeof dropped !== "string" && dropped.updatedAt === 3_000 && dropped.files.length === 0);
  check("  forgotten", (await jarvis.projectForget("u_sara", id)) && (await jarvis.projectsOf("u_sara")).length === 0);
  await jarvis.projectSave("u_gone3", { name: "X" }, 1);
  await jarvis.trueKeep("u_gone3", "a~b");
  await storage.put("vec2:u_gone3:a", { h: "h", v: "AACAPw==" });
  check("  close facts, of the book asked", (await jarvis.memoryPairs([{ id: "b", hash: "h", v: "AACAPw==" }], ["a", "b"], "u_gone3")).length === 1 && (await jarvis.memoryPairs([], ["a", "b"], "u_other")).length === 0 && (await jarvis.trueKept("u_gone3")).join() === "a~b" && (await jarvis.trueKept("u_other")).length === 0);
  await jarvis.forgetMember("u_gone3");
  check("  gone when they leave", (await jarvis.projectsOf("u_gone3")).length === 0 && (await jarvis.trueKept("u_gone3")).length === 0);
}

// The family's skills (lib/skills.ts), through the object: each pass-through forwards what it is given, the key and the clock too.
console.log("skills, through the object");
{
  const s = await jarvis.skillAdd({ name: "Zephyr", url: "https://bots.example.com/zephyr", when: "the house and the car", later: true, keyHeader: "X-Automation-Key", fields: [{ name: "mode", value: "async" }] }, 1_000);
  const id = typeof s === "string" ? "" : s.id;
  check("  added, at the time given, with what it was given", typeof s !== "string" && s.createdAt === 1_000 && s.later && s.keyHeader === "X-Automation-Key" && s.fields.mode === "async" && !s.hasKey, s);
  check("  not offered before its key is set", (await jarvis.skillsReady()).length === 0);
  const k = await jarvis.skillKey(id, "zephyr-key-12345", 2_000);
  check("  its key set, at the time given", typeof k !== "string" && k.hasKey && k.updatedAt === 2_000, k);
  check("  and never in the list", !JSON.stringify(await jarvis.skillsList()).includes("zephyr-key-12345"));
  check("  offered with it", (await jarvis.skillsReady())[0]?.key === "zephyr-key-12345");
  check("  removed by its name", (await jarvis.skillRemove("zephyr"))?.id === id && (await jarvis.skillsList()).length === 0);

  // A request, and its answer at its reply address: whoever asked, what, and when, forwarded.
  const n = await jarvis.skillAdd({ name: "Zephyr", url: "https://bots.example.com/zephyr", when: "", later: true, keyHeader: null, fields: null }, 3_000);
  const nid = typeof n === "string" ? "" : n.id;
  const T = Date.now();
  const r = await jarvis.skillAsked({ skill: nid, person: "u_sara", about: "Check the inbox", digest: "d-sara" }, T);
  check("  a request kept, at the time given", typeof r !== "string" && r.id.startsWith(`jarvis-${Math.floor(T / 1000)}-`), r);
  const early = await jarvis.skillAnswer("d-sara", { text: "Two from the school." }, T + 1_000);
  check("  its answer before Jarvis has replied to Sara: hers, under its name, held for the reply, in the same call",
    "alert" in early && early.alert.for === "u_sara" && early.alert.title === "Zephyr" && early.alert.skill?.about === "Check the inbox" && early.holdUntil === T + 30_000 &&
    ((await storage.get(`held:${early.alert.id}`)) as { reply?: boolean; until: number } | undefined)?.reply === true, early);
  await jarvis.conversationAdd("u_sara", [{ id: "c_reply1", at: T + 2_000, role: "assistant", text: "Asked Zephyr." }], T + 2_000);
  const after = await jarvis.skillAnswer("d-sara", { text: "And one more." }, T + 3_000);
  check("  once Jarvis's reply is kept, not held", "alert" in after && !("holdUntil" in after), after);

  // Held for the reply, let go by it: only that person's, and never one held for quiet hours.
  const mk = (id: string, forWhom?: string) => ({ ...makeAlert({ title: "Zephyr", text: id }, "api", T, forWhom)!, id });
  await jarvis.hold(mk("h_owner"), T + 30_000, true);
  await jarvis.hold(mk("h_sara", "u_sara"), T + 30_000, true);
  await jarvis.hold(mk("h_quiet"), T + 600_000);
  alarmAt = null;
  await jarvis.conversationAdd("owner", [{ id: "c_q1", at: T + 4_000, role: "user", text: "anything?" }], T + 4_000);
  check("  a question alone lets nothing go", alarmAt === null && (await storage.get("held:h_owner") as { until: number }).until === T + 30_000);
  await jarvis.conversationAdd("owner", [{ id: "c_a1", at: T + 5_000, role: "assistant", text: "Asked Zephyr." }], T + 5_000);
  const mine = (await storage.get("held:h_owner")) as { alert: { at: number }; until: number };
  check("  Jarvis's reply lets its person's held answer go now, said now, and the alarm set for it",
    mine.until === T + 5_000 && mine.alert.at === T + 5_001 && alarmAt !== null && alarmAt <= T + 5_000, { mine, alarmAt });
  check("  another person's stays held", ((await storage.get("held:h_sara")) as { until: number }).until === T + 30_000);
  check("  one held for quiet hours stays held", ((await storage.get("held:h_quiet")) as { until: number }).until === T + 600_000);
  // A bot's own exchange with Jarvis is not Jarvis's reply to the person: it lets nothing go.
  await jarvis.hold(mk("h_owner2"), T + 30_000, true);
  alarmAt = null;
  await jarvis.conversationAdd("owner", [{ id: "b_x_q", at: T + 6_000, role: "assistant", text: "Is it shut?", skill: { id: nid, name: "Zephyr", asked: true } }, { id: "b_x_a", at: T + 6_000, role: "assistant", text: "Yes.", skill: { id: nid, name: "Zephyr", answered: true } }], T + 6_000);
  check("  a bot's exchange with Jarvis lets nothing go", alarmAt === null && ((await storage.get("held:h_owner2")) as { until: number }).until === T + 30_000);
  // Nor what Jarvis learned by itself, said quietly as the turn runs (lib/learning.ts): it is no reply.
  await jarvis.conversationAdd("owner", [learnedSaid("Noted your school run.", T + 6_500)], T + 6_500);
  check("  a Learned row lets nothing go", alarmAt === null && ((await storage.get("held:h_owner2")) as { until: number }).until === T + 30_000);

  // Shown at once on that person's own open screens: no screen of theirs sent it.
  const open = (who: string) => ({ tags: [who], sent: [] as string[], close() {}, deserializeAttachment: () => ({ who }), send(d: string) { this.sent.push(d); } });
  const hers = open("u_sara");
  const herGlasses = open("u_sara~d_glasses");
  const mineToo = open("owner");
  sockets.push(hers, herGlasses, mineToo);
  const exchange = [{ id: "b_y_q", at: T + 7_000, role: "assistant" as const, text: "Is it shut?", skill: { id: nid, name: "Zephyr", asked: true as const } }];
  await jarvis.conversationAdd("u_sara", exchange, T + 7_000);
  check("  a bot's exchange: told to that person's open screens at once, not their devices', not anyone else's",
    hers.sent.length === 1 && JSON.parse(hers.sent[0]!).type === "conversation.said" && JSON.parse(hers.sent[0]!).said[0].id === "b_y_q" && !herGlasses.sent.length && !mineToo.sent.length, hers.sent);
  await jarvis.conversationAdd("u_sara", [{ id: "c_plain", at: T + 8_000, role: "assistant", text: "Hello." }], T + 8_000);
  check("  what a screen of theirs kept itself: not told again", hers.sent.length === 1);
  sockets.length = 0;

  // Its own address, through the object: whose, what it may reach, and the clock, forwarded.
  const made = await jarvis.skillNewAddress(nid, "u_sara", ["ask", "home"], 7_000);
  const digest = typeof made === "string" ? "" : await sha256Hex(made.token);
  check("  its own address made, as whoever made it, reaching what was ticked, at the time given",
    typeof made !== "string" && made.skill.address?.person === "u_sara" && made.skill.address.reach.join() === "ask,home" && made.skill.address.at === 7_000, made);
  check("  found by its digest", JSON.stringify(await jarvis.skillByAddress(digest)) === JSON.stringify({ id: nid, name: "Zephyr", person: "u_sara", reach: ["ask", "home"] }));
  const narrowed = await jarvis.skillReach(nid, ["ask"], 8_000);
  check("  ticked again, at the time given", typeof narrowed !== "string" && narrowed.address?.reach.join() === "ask" && narrowed.updatedAt === 8_000, narrowed);
  check("  stopped", typeof (await jarvis.skillDropAddress(nid, 9_000)) !== "string" && (await jarvis.skillByAddress(digest)) === null);
  for (const k of (await storage.list({ prefix: "held:" })).keys()) await storage.delete(k);
  await jarvis.skillRemove("Zephyr");
}

// Components (lib/components.ts), through the object: each pass-through forwards what it is given, the clock too.
console.log("components, through the object");
{
  const tools = [{ name: "get_absent", description: "Who is absent." }, { name: "apply_relief", description: "Apply a relief plan." }];
  const listed = { url: "https://school.example.com/mcp", version: "1.0.0", tools, manifest: JSON.stringify({ jarvis: 1, events: [{ type: "leave_filed", says: "A teacher filed leave" }] }) };
  check("  a label an MCP server has is refused, as the Worker names them", typeof (await jarvis.componentAdd({ name: "School", url: listed.url, label: "notes" }, "u_sara", ["notes"], 1_000)) === "string");
  const c = await jarvis.componentAdd({ name: "School", url: listed.url, label: "school" }, "u_sara", ["notes"], 1_000);
  const id = typeof c === "string" ? "" : c.id;
  check("  added, at the time given, as whoever added it", typeof c !== "string" && c.createdAt === 1_000 && c.createdBy === "u_sara" && c.label === "school", c);
  const k = await jarvis.componentKey(id, "school-key-0123456789", 2_000);
  check("  its key set, at the time given, and never in the list", typeof k !== "string" && k.hasKey && k.updatedAt === 2_000 && !JSON.stringify(await jarvis.componentsList("2026-11-12")).includes("school-key"));
  check("  where to check it, with its key, for the Worker", (await jarvis.componentTarget(id))?.key === "school-key-0123456789");
  const l = await jarvis.componentListed(id, listed, 3_000);
  const hash = typeof l === "string" ? "" : (l.component.waiting?.hash ?? "");
  check("  what it listed waits, as at the time given", typeof l !== "string" && l.component.waiting?.at === 3_000 && l.component.waiting.tools.length === 2, l);
  // Who asks goes through too: making a reading tool of one that acts is the owner's alone (lib/components.ts).
  check("  approving an acting tool as reading: refused when the Worker says it is not the owner asking", typeof (await jarvis.componentApprove(id, hash, { apply_relief: "reads" }, false, 4_000)) === "string" && !(await jarvis.componentsList("2026-11-12"))[0]?.pinned);
  const a = await jarvis.componentApprove(id, hash, { get_absent: "off", apply_relief: "reads" }, true, 4_000);
  check("  approved by its hash, with the classes chosen, at the time given, as the owner", typeof a !== "string" && a.pinned?.at === 4_000 && a.pinned.tools.find((t) => t.name === "get_absent")?.off === true && a.pinned.tools.find((t) => t.name === "apply_relief")?.reads === true, a);
  const cl = await jarvis.componentClasses(id, { get_absent: "reads", apply_relief: "acts" }, false, 5_000);
  check("  a class changed, at the time given", typeof cl !== "string" && cl.updatedAt === 5_000 && !cl.pinned?.tools.find((t) => t.name === "get_absent")?.off && cl.pinned?.tools.find((t) => t.name === "apply_relief")?.reads === false, cl);
  const kept = await jarvis.componentClasses(id, { apply_relief: "reads" }, false, 5_050);
  const back = await jarvis.componentClasses(id, { apply_relief: "reads" }, true, 5_100);
  check("  …an acting tool to reading only when the Worker says it is the owner asking", typeof kept === "string" && typeof back !== "string" && back.updatedAt === 5_100 && back.pinned?.tools.find((t) => t.name === "apply_relief")?.reads === true, { kept, back });
  await jarvis.componentClasses(id, { apply_relief: "acts" }, false, 5_200);
  const al = await jarvis.componentAlone(id, { apply_relief: true }, 6_000);
  check("  a tool let run by itself, at the time given", typeof al !== "string" && al.updatedAt === 6_000 && al.pinned?.tools.find((t) => t.name === "apply_relief")?.alone === true, al);
  check("  shared only with the people the Worker names", typeof (await jarvis.componentShares(id, { u_ana: { level: "use" } }, ["owner"], 7_000)) === "string");
  const sh = await jarvis.componentShares(id, { u_ana: { level: "use", tell: true, as: "T1" } }, ["owner", "u_ana"], 7_000);
  check("  shared, at the time given", typeof sh !== "string" && sh.updatedAt === 7_000 && sh.shares.u_ana?.as === "T1", sh);
  const off = await jarvis.componentEnabled(id, false, 8_000);
  check("  switched off, at the time given", typeof off !== "string" && !off.enabled && off.updatedAt === 8_000);
  await jarvis.componentEnabled(id, true, 8_100);
  const rn = await jarvis.componentRename(id, "The School", 9_000);
  check("  renamed, at the time given", typeof rn !== "string" && rn.name === "The School" && rn.updatedAt === 9_000);
  const made = await jarvis.componentNewAddress(id, 10_000);
  check("  its reporting address made, at the time given", typeof made !== "string" && made.component.address?.at === 10_000 && made.token.startsWith("jcp1_"), made);
  const dropped = await jarvis.componentDropAddress(id, 11_000);
  check("  and stopped, at the time given", typeof dropped !== "string" && !dropped.address && dropped.updatedAt === 11_000);
  check("  listed for the day asked", (await jarvis.componentsList("2026-11-12"))[0]?.today.told === 0);
  // What the Worker's tools and its reporting route call: whose, which tool, the arguments, and the clock, forwarded.
  const mine = await jarvis.componentsFor("u_ana");
  check("  what one person is offered, with its key for the Worker", mine.length === 1 && mine[0]!.key === "school-key-0123456789" && mine[0]!.as === "T1" && (await jarvis.componentsFor("u_ben")).length === 0, mine);
  check("  a tool about to run with nobody there: allowed for the one the owner set, with those arguments", (await jarvis.componentActs(id, "apply_relief", { date: "2026-11-13" }, Date.now())) === null && typeof (await jarvis.componentActs(id, "get_absent", {}, Date.now())) === "string" && /too long/.test(String(await jarvis.componentActs(id, "apply_relief", { date: "x".repeat(400) }, Date.now()))));
  await jarvis.componentDid(id, "apply_relief", { date: "2026-11-13" }, true, ["u_ana", "u_ben"], Date.now());
  const saidTo = (await jarvis.deliveries()).map((d) => d.alert).filter((a) => a.skill?.id === id);
  check("  what it did, told to the people named, by its tool and arguments", saidTo.map((a) => a.for).sort().join() === "u_ana,u_ben" && saidTo.every((a) => a.text === "Done by itself: school (apply_relief): date 2026-11-13" && a.title === "The School"), saidTo);
  const again = await jarvis.componentNewAddress(id, 12_000);
  const digest = typeof again === "string" ? "" : await sha256Hex(again.token);
  check("  whose reporting address a digest is", (await jarvis.componentInbox(digest))?.id === id && (await jarvis.componentInbox("0".repeat(64))) === null);
  const took = await jarvis.componentReport(digest, { events: [{ type: "leave_filed", text: "A notice.", level: "notice" }, { type: "nope" }] }, Date.now());
  check("  a report at it: taken with its body, as that component", took !== "gone" && took !== "bad" && took.reply.name === "The School" && took.reply.taken === 1 && took.reply.refused[0]?.index === 1, took);
  check("  no report at all, and no such address", (await jarvis.componentReport(digest, { nothing: 1 }, Date.now())) === "bad" && (await jarvis.componentReport("0".repeat(64), { events: [{ type: "leave_filed" }] }, Date.now())) === "gone");
  // Its events come only from its own address: a routine on one is its holders' alone, and no trigger starts it.
  check("  a routine on its event: not for someone it is not shared with", typeof (await jarvis.addRoutine({ when: "event", event: "school:leave_filed", say: "x" }, { who: "u_ben", grants: ["*"] })) === "string");
  const onIt = await jarvis.addRoutine({ when: "event", event: "school:leave_filed", say: "Leave filed." }, { who: "u_ana", grants: ["*"] });
  check("  one for someone it is shared with is made, and a trigger sending that event starts nothing", typeof onIt !== "string" && (await jarvis.fireEvent("school:leave_filed", "spoofed")).length === 0, onIt);
  if (typeof onIt !== "string") await jarvis.removeRoutine(onIt.id);
  await jarvis.forgetMember("u_ana");
  check("  someone who left: nothing stays shared with them", !("u_ana" in ((await jarvis.componentsList("2026-11-12"))[0]?.shares ?? { u_ana: 1 })));
  check("  removed", (await jarvis.componentRemove(id)) && (await jarvis.componentsList("2026-11-12")).length === 0);
}

console.log("\nWatch the house, switched on in Settings, wakes the alarm (state.ts putSettings)");
{
  const inside: { houseDeps(): Promise<{ mode: string }> } = jarvis as never;
  await jarvis.putSettings({ HOUSE_WATCH: "unusual" });
  check("on, but no Home Assistant to watch: off, so nothing wakes for it", (await inside.houseDeps()).mode === "off");
  await jarvis.putSettings({ HA_BASE_URL: "https://ha.example.com", HA_TOKEN: "a-long-lived-token-for-tests" });
  check("on, with Home Assistant: watched, and the alarm set for its tick", (await inside.houseDeps()).mode === "unusual" && alarmAt !== null, alarmAt);
  // Allowed for that one light: done now, checked again as it is done, and the record says so (the review's
  // "running, but never run").
  const now = Date.now();
  const sec = (ms: number) => Math.floor(ms / 1000);
  const rows = [
    { i: "person.owner", n: "Owner", a: "", c: "", s: "not_home", u: "", t: sec(now - 3_600_000) },
    { i: "light.study", n: "Study light", a: "Study", c: "", s: "on", u: "", t: sec(now - 40 * 60_000) },
  ];
  const services: string[] = [];
  const realFetch2 = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/api/template")) return new Response(String(init?.body ?? "").includes("{{ states(") ? "off" : JSON.stringify(rows));
    if (url.includes("/api/services/")) return services.push(url.split("/api/services/")[1]!), new Response("[]");
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  try {
    await storage.put("propallow:owner", ["house:light.turn_off:light.study@away"]);
    const deps = await (jarvis as unknown as { houseDeps(): Promise<{ act(a: unknown, w: unknown, name: string): Promise<unknown>; fresh(e: string): Promise<unknown[]> }> }).houseDeps();
    check("the fresh read reaches Home Assistant's own template", (await deps.fresh("light.study")).length === 2);
    const out = await deps.act({ service: "light.turn_off", entity: "light.study", why: "left on" }, { ok: true, alone: true, when: "away", evidence: "nobody is home" }, "Study light");
    check("allowed for that light: done at once, through Home Assistant", JSON.stringify(out).includes('"done":true') && services.join() === "light/turn_off", { out, services });
    const kept = (await jarvis.proposalsOf("owner", Date.now())).find((p) => p.action.tool === "house_do");
    check("…recorded as done without asking, with why", kept?.state === "done" && kept.by === "standing" && /^nobody is home/.test(kept.why) && !/left on/.test(kept.why), kept);
    services.length = 0;
    const other = await deps.act({ service: "light.turn_off", entity: "light.lounge", why: "left on" }, { ok: true, alone: true, when: "away", evidence: "nobody is home" }, "Lounge light");
    check("another light, never allowed: a card, nothing done", JSON.stringify(other).includes('"card"') && !services.length, other);
    const again = await deps.act({ service: "light.turn_off", entity: "light.lounge", why: "still on" }, { ok: true, alone: true, when: "away", evidence: "nobody is home" }, "Lounge light");
    check("asked again while it still waits: the same card, not a second, and never held back for days", JSON.stringify(again) === JSON.stringify(other), { other, again });
  } finally {
    globalThis.fetch = realFetch2;
    await storage.delete("propallow:owner");
  }
  await jarvis.putSettings({ HOUSE_WATCH: null, HA_BASE_URL: null, HA_TOKEN: null });
}

console.log("\nthe wall panels' firmware (lib/firmware.ts): each pass-through forwards all it is given");
{
  const file = await build({ version: "v1", size: 2_000_000 });
  const f = await jarvis.firmwareAdd(file, 4242);
  const id = typeof f === "string" ? "" : f.id;
  check("uploaded: checked, kept and the latest, with when", typeof f !== "string" && f.version === "v1" && f.at === 4242 && JSON.stringify(await jarvis.firmwareList()) === JSON.stringify([f]), f);
  check("why another file is not, in words", /not firmware/.test(String(await jarvis.firmwareAdd(new Uint8Array(99), 4243))));
  const piece = await jarvis.firmwareBytes(id, 1_999_990);
  check("its bytes, from where asked", piece?.length === 10 && piece.every((b, i) => b === file[1_999_990 + i]), piece?.length);
  await jarvis.firmwareAdd(await build({ version: "v2" }), 4244);
  check("the one named made the latest", (await jarvis.firmwareUse(id))?.version === "v1" && (await jarvis.firmwareList()).map((x) => x.latest).join() === "false,true");
  check("the one named removed", (await jarvis.firmwareRemove(id)) && (await jarvis.firmwareList()).map((x) => x.version).join() === "v2");
}

console.log("\non standby (JARVIS_STANDBY): everything kept, nothing done on its own clock");
{
  const add = () => jarvis.addRoutine({ when: "daily", time: "07:00", say: "Stretch" }, { who: "owner", grants: ["*"] });
  alarmAt = null;
  const usual = await add();
  check("as usual, a routine sets the alarm for its time", typeof usual !== "string" && alarmAt !== null, { usual, alarmAt });
  Object.assign(env as object, { JARVIS_STANDBY: "1" });
  const kept = await add();
  check("on standby a routine is still kept, but the alarm is dropped and none set", typeof kept !== "string" && (await jarvis.listRoutines()).length >= 2 && alarmAt === null, { kept, alarmAt });
  alarmAt = 1;
  await jarvis.alarm();
  check("an alarm left from before passes without setting another", alarmAt === 1);
  Object.assign(env as object, { JARVIS_STANDBY: "" });
  await jarvis.alarm();
  check("off standby, the alarm is set again for what was kept", alarmAt !== null && alarmAt > 1, alarmAt);
  for (const r of [usual, kept]) if (typeof r !== "string") await jarvis.removeRoutine(r.id);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
