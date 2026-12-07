import type { Env } from "../types.ts";
import { whoOf, grantsOf, isAdmin, personOf, type Principal } from "../lib/auth.ts";
import { OWNER, mayWork } from "../lib/context.ts";
import { err, json, readObject } from "../lib/http.ts";
import { stateStub } from "../lib/state-client.ts";
import { localeOf } from "../lib/locale.ts";
import { Collector } from "../lib/collector.ts";
import { computersOf } from "../lib/devices.ts";
import { pinProblem } from "../lib/mac-pins.ts";
import { memoryFor } from "../lib/memory.ts";
import { carWaypoint, drive } from "../lib/travel.ts";
import { EVENT_NAME, describeAction, describeTrigger, type Routine } from "../lib/routines.ts";
import type { Travel } from "../lib/scheduler.ts";
import { SCOPES, WILDCARD, allows, type Grant } from "../lib/scopes.ts";
import { run } from "../lib/router.ts";
import type { Tool } from "../tools/registry.ts";
import { canAsk } from "../lib/openai-auth.ts";
import { SIGN_IN_UNVERIFIED, browserAlone } from "../lib/browser.ts";

/**
 * Routines over HTTP (lib/routines.ts). All need the `routines` scope.
 *
 *   GET    /api/v1/routines          every routine, described
 *   POST   /api/v1/routines          make one (see docs/api.md for the shape)
 *   PATCH  /api/v1/routines          {id, enabled?, name?}
 *   DELETE /api/v1/routines?id=      remove one
 *   POST   /api/v1/routines/run      {id} — run it now
 *   GET    /api/v1/routines/runs?id= its last 20 runs, newest first
 *   POST   /api/v1/trigger           {event, text?} — sets off event routines; never a component's own event
 *                                    (label:type), which only it reports, at its own address (routes/components.ts)
 *
 * The routines live in, and run from, the Durable Object; these only relay.
 */

const MAX_BODY = 8 * 1024;
/** A routine whole: a job's brief (lib/routines.ts MAX_TASK) in any script, as /api/v1/jobs takes one. */
const MAX_ROUTINE = 16 * 1024;

/**
 *   POST   /api/hub/looks/answer     {id, answer: "later" | "less"}: Not now, or Less of this, on what a look around
 *                                    said (lib/notice.ts), by its alert's id. A person's own, never a device's (the gate
 *                                    refuses devices everything under /api/hub/), and only their own looks.
 */
export async function handleLookAnswer(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (req.method !== "POST") return err(405, "POST only");
  if (principal.kind === "device") return err(403, "a look is answered by its person, signed in");
  const state = stateStub(env);
  if (!state) return err(503, "looks need the STATE Durable Object");
  const b = await readObject(req, MAX_BODY);
  if (!b) return err(400, "send a JSON object");
  const id = typeof b.id === "string" && /^[0-9a-z]{1,40}$/i.test(b.id) ? b.id : "";
  const answer = b.answer === "later" || b.answer === "less" ? b.answer : null;
  if (!id || !answer) return err(400, 'give the look\'s id, and answer "later" or "less"');
  const why = await state.lookAnswer(personOf(principal), id, answer, Date.now());
  return why ? err(404, why) : json({ ok: true });
}

/**
 *   GET    /api/hub/macpins          {pins, macs: [{id, name}]}: their pinned Mac commands, and their Macs
 *   POST   /api/hub/macpins          {mac, name, text, effect: "reads" | "changes", routines?, gapMin?}: one kept
 *   PATCH  /api/hub/macpins          {id, name?, effect?, routines?, gapMin?}: never its text or Mac
 *   DELETE /api/hub/macpins?id=      one removed
 *
 * A person's own, signed in, holding `computer`; never a device's (the gate refuses devices everything under
 * /api/hub/, and this refuses them again). Only their own Macs, named by the Mac's own record, never the body.
 */
export async function handleMacPins(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (principal.kind === "device") return err(403, "a command is pinned by its person, signed in, never by a device");
  if (!allows(grantsOf(principal), "computer")) return err(403, "pinning a command needs the computer scope");
  const state = stateStub(env);
  if (!state) return err(503, "pinned commands need the STATE Durable Object");
  const person = personOf(principal);
  const url = new URL(req.url);
  if (req.method === "GET") {
    const [pins, macs] = await Promise.all([state.macPinsOf(person), computersOf(env, person)]);
    return json({ pins, macs: macs.map((m) => ({ id: m.id, name: m.name })) });
  }
  if (req.method === "DELETE") {
    return (await state.macPinRemove(person, url.searchParams.get("id") ?? "")) ? json({ ok: true }) : err(404, "no such pinned command");
  }
  const b = await readObject(req, MAX_BODY);
  if (!b) return err(400, "send a JSON object");
  if (req.method === "POST") {
    const mac = (await computersOf(env, person)).find((m) => m.id === b.mac);
    if (!mac) return err(400, "that is not one of your Macs");
    const text = typeof b.text === "string" ? b.text : "";
    const why = pinProblem(text);
    if (why) return err(400, why);
    const pin = await state.macPinAdd(person, { mac: mac.id, macName: mac.name, name: b.name, text, effect: b.effect, routines: b.routines, gapMin: b.gapMin, from: "hand" }, whoOf(principal), Date.now());
    return typeof pin === "string" ? err(400, pin) : json({ ok: true, pin }, { status: 201 });
  }
  if (req.method === "PATCH") {
    if ("text" in b || "mac" in b) return err(400, "a pinned command's text and Mac never change: pin a new one");
    const pin = await state.macPinChange(person, typeof b.id === "string" ? b.id : "", { name: b.name, effect: b.effect, routines: b.routines, gapMin: b.gapMin });
    return typeof pin === "string" ? err(pin === "no such pinned command" ? 404 : 400, pin) : json({ ok: true, pin });
  }
  return err(405, "method not allowed");
}

const creator = (p: Principal) => ({ who: whoOf(p), grants: grantsOf(p) });

/** A routine as the panel and the API show it. */
function view(r: Routine, timeZone: string) {
  return { ...r, when: describeTrigger(r.trigger, timeZone, r.until), does: describeAction(r.action) };
}

export async function handleRoutines(req: Request, env: Env, url: URL, principal: Principal): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/api/v1/routines" && p !== "/api/v1/routines/run" && p !== "/api/v1/routines/runs" && p !== "/api/v1/trigger") return null;
  const state = stateStub(env);
  if (!state) return err(503, "routines need the STATE Durable Object");
  const tz = localeOf(env).timeZone;

  if (p === "/api/v1/trigger") {
    if (req.method !== "POST") return err(405, "method not allowed");
    const b = await readObject(req, MAX_BODY);
    const event = typeof b?.event === "string" ? b.event.trim().toLowerCase() : "";
    if (!EVENT_NAME.test(event)) return err(400, "event is required: letters, digits and _ . : - , like arrived_home");
    const text = typeof b?.text === "string" ? b.text.trim().slice(0, 500) : undefined;
    // The house's events (the owner key, an admin, the first person's devices, as Home Assistant
    // uses) reach everyone's routines; anyone else's, only their own, and never with words of theirs in someone else's.
    const whose = personOf(principal);
    const houseWide = isAdmin(principal) || (principal.kind === "device" && whose === "owner");
    const started = await state.fireEvent(event, text || undefined, houseWide ? undefined : whose);
    return json({ event, started });
  }

  // Each person's own routines (lib/context.ts); a device, only those it made or no stronger than itself.
  const person = personOf(principal);
  const caller = { JARVIS_PERSON: person, ...(principal.kind === "device" ? { JARVIS_DEVICE: whoOf(principal) } : {}) };
  const mine = (r: Routine) => mayWork(r, caller, grantsOf(principal));
  const theirs = async (id: string): Promise<Routine | null> => {
    const r = (await state.listRoutines()).find((x) => x.id === id);
    return r && mine(r) ? r : null;
  };
  // A pinned Mac command's routine is made, switched on, changed and run now only by its person, signed in, who may use
  // their Mac: never a device, which could otherwise run one again and again (lib/mac-pins.ts). Removing one stays open.
  const cmd = (r: Routine) => r.action.kind === "command";
  const mayMac = principal.kind !== "device" && allows(grantsOf(principal), "computer");
  const NOT_MAC = "a pinned Mac command is set and run by its person, signed in, who may use their Mac; never by a device";

  if (p === "/api/v1/routines/runs") {
    if (req.method !== "GET") return err(405, "GET only");
    const id = url.searchParams.get("id") ?? "";
    const r = await theirs(id);
    if (!r) return err(404, "no such routine");
    const runs = await state.routineRuns(id);
    // What a command printed is its person's: a device sees how each run went, not what it said.
    return json({ id, runs: cmd(r) && principal.kind === "device" ? runs.map(({ said: _said, ...rest }) => rest) : runs });
  }

  if (p === "/api/v1/routines/run") {
    if (req.method !== "POST") return err(405, "method not allowed");
    const b = await readObject(req, MAX_BODY);
    const found = await theirs(typeof b?.id === "string" ? b.id : "");
    if (!found) return err(404, "no such routine");
    if (cmd(found) && !mayMac) return err(403, NOT_MAC);
    const r = await state.runRoutine(typeof b?.id === "string" ? b.id : "");
    return typeof r === "string" ? err(404, r) : json({ ok: true, routine: view(r, tz) });
  }

  // /api/v1/routines
  if (req.method === "GET") {
    const all = (await state.listRoutines()).filter(mine);
    return json({ timeZone: tz, routines: all.map((r) => view(r, tz)) });
  }
  if (req.method === "DELETE") {
    const b = req.headers.get("content-type")?.includes("json") ? await readObject(req, MAX_BODY) : null;
    const id = typeof b?.id === "string" ? b.id : url.searchParams.get("id") ?? "";
    if (!(await theirs(id))) return err(404, "no such routine");
    return (await state.removeRoutine(id)) ? json({ ok: true, id }) : err(404, "no such routine");
  }
  const b = await readObject(req, MAX_ROUTINE);
  if (!b) return err(400, "body must be a small JSON object");
  if (req.method === "POST") {
    if (b.command !== undefined && b.command !== null && b.command !== "" && !mayMac) return err(403, NOT_MAC);
    const r = await state.addRoutine(b, creator(principal));
    return typeof r === "string" ? err(400, r) : json({ ok: true, routine: view(r, tz) }, { status: 201 });
  }
  if (req.method === "PATCH") {
    const patch: { enabled?: boolean; name?: string } = {};
    if (typeof b.enabled === "boolean") patch.enabled = b.enabled;
    if (typeof b.name === "string") patch.name = b.name;
    const found = await theirs(typeof b.id === "string" ? b.id : "");
    if (!found) return err(404, "no such routine");
    if (cmd(found) && !mayMac) return err(403, NOT_MAC);
    const r = await state.updateRoutine(typeof b.id === "string" ? b.id : "", patch);
    return typeof r === "string" ? err(r === "no such routine" ? 404 : 400, r) : json({ ok: true, routine: view(r, tz) });
  }
  return err(405, "method not allowed");
}

/* ---------- what the Durable Object runs a routine with ----------------------- */

/** Home Assistant's automations written or removed (ha-mcp's ha_config_set_automation and the like): never unattended. */
export const WRITES_HOUSE_CONFIG = /__ha_config_(set|remove)_/;

/**
 * A routine's question, answered by the router with the creator's grants and
 * no screen. Two minutes at most: nobody is waiting, but nothing should run
 * away with an alarm either. Never Hermes: it runs with nobody present, often
 * over text strangers wrote ("check my email every morning"), and Hermes can
 * run commands on its machine. The browser only on the sites its maker chose
 * for routines (lib/vault.ts), checked in code on every call (tools/browser.ts):
 * none chosen, and it has no browser at all. A sign-in it tries there with a
 * saved password cannot be checked by anyone: the run stops at it, and its
 * answer is then SIGN_IN_UNVERIFIED and `stopped` says why, never a model's
 * words (lib/browser.ts BrowserAlone).
 */
export async function askForRoutine(
  env: Env,
  prompt: string,
  grants: readonly Grant[],
  routine: Pick<Routine, "name" | "action">,
  /** Only these tools: watching the house only looks (lib/house.ts), what it proposes doing is decided by code. */
  only?: (t: Tool) => boolean,
): Promise<{ ok: boolean; text: string; stopped?: "sign-in-unverified" }> {
  if (!(await canAsk(env))) return { ok: false, text: "no ChatGPT plan or OpenAI key is set" };
  const sink = new Collector();
  const sites = env.BROWSER_URL && allows(grants, "browser") ? ((await stateStub(env)?.vaultAloneSites(env.JARVIS_PERSON || OWNER).catch(() => [])) ?? []) : [];
  // With the browser, the run can be stopped from inside: at a sign-in nobody is there to check (lib/browser.ts BrowserAlone).
  const stop = new AbortController();
  const alone = sites.length ? browserAlone(() => stop.abort()) : null;
  // Nothing to show a map on: screen tools are left out rather than offered and lost; Hermes too (above), and the browser without sites chosen.
  const unattended = (grants.includes(WILDCARD) ? SCOPES : grants).filter((g) => g !== "screen" && g !== "hermes" && g !== "workshop" && g !== "computer" && (g !== "browser" || sites.length > 0));
  await run(env, [{ role: "user", text: prompt }], sink, alone ? AbortSignal.any([AbortSignal.timeout(120_000), stop.signal]) : AbortSignal.timeout(120_000), unattended, {
    surface: "routine",
    // Nor Home Assistant's own configuration: an automation is written when someone asks, in the conversation.
    // Nor a tool classed as acting (a component's, lib/components.ts), unless the owner lets it run by itself.
    toolFilter: (t) => !WRITES_HOUSE_CONFIG.test(t.name) && t.name !== "browser_show" && (t.reads !== false || t.alone === true) && (!only || only(t)),
    routineName: routine.name,
    ...(alone ? { browserSites: sites, browserAlone: alone } : {}),
    ...(routine.action.kind === "ask" ? { standing: routine.action.prompt } : {}),
    ...(routine.action.kind === "ask" && routine.action.notify === "if-important" ? { routineIfImportant: true } : {}),
  });
  const c = sink.finish();
  // A saved password may have been typed, and nobody was there to see what came of it: the person is told so in fixed
  // words, whatever the model said or did not (NOTHING, a guess that it worked, a run cut off), so they look themselves.
  if (alone?.signInTried) return { ok: true, text: SIGN_IN_UNVERIFIED, stopped: "sign-in-unverified" };
  return { ok: c.ok, text: c.text };
}

/**
 * How long the drive is to `destination` right now: from the car if Tessie
 * knows where it is, else from the place saved as "home". Null when there is
 * no Maps key or nowhere to start from — the warning then comes a fixed time
 * ahead instead.
 */
export async function travelFor(env: Env, destination: string): Promise<Travel | null> {
  if (!env.GOOGLE_MAPS_API_KEY) return null;
  let from: Travel["from"] = "car";
  let origin = await carWaypoint(env);
  if (!origin) {
    const memory = memoryFor(env, ["memory.read"]);
    await memory.load().catch(() => {});
    const home = memory.findPlace("home");
    if (!home?.address) return null;
    origin = { address: home.address };
    from = "home";
  }
  const d = await drive(env, origin, { address: destination });
  return typeof d === "string" ? null : { min: d.withTraffic, from };
}
