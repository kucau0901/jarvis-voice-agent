import type { Env } from "../types.ts";
import { err, json } from "../lib/http.ts";
import { Collector, type Collected } from "../lib/collector.ts";
import { buildHistory, type Turn } from "../lib/history.ts";
import { handleDelegate } from "./delegate.ts";
import { run, type RunOptions } from "../lib/router.ts";
import { whoOf, grantsOf, isAdmin, personOf, type Principal } from "../lib/auth.ts";
import { deviceWho, OWNER } from "../lib/context.ts";
import { hubStub } from "../lib/hub-client.ts";
import { stateStub } from "../lib/state-client.ts";
import { GLASSES_SAID, OVERHEARD_TEXT, charBudget, forGlasses, latestUserText, notForMe, overheard, toChatCompletion, waitSeconds } from "../lib/glasses.ts";
import { allows, saneGrants, SCOPES, WILDCARD, type Grant } from "../lib/scopes.ts";
import { handleAlertApi } from "./alerts.ts";
import { handleRoutines } from "./routines.ts";
import { handleVoice } from "./voice.ts";
import { handleJobs } from "./jobs.ts";
import { handleProjects } from "./projects.ts";
import { handleSites } from "./sites.ts";
import { handleComputer } from "./computer.ts";
import { handleHouse } from "./house.ts";
import { handleSpeakers } from "./speakers.ts";
import { handleSpots } from "./spots.ts";
import { handlePanelFirmware } from "./firmware.ts";

import * as devices from "../lib/devices.ts";
import { wordsOf } from "../lib/jobs.ts";
import { namedAlike } from "../tools/computer.ts";
import { handleLiveUsage } from "./usage.ts";
import { originOf } from "../lib/shared.ts";
import { mcpReply } from "../lib/mcp-server.ts";
import { exchangeSaid, skillExchangeSaid } from "../lib/conversation.ts";
import { canAsk } from "../lib/openai-auth.ts";
import { handleConnect } from "./oauth.ts";
import { JARVIS_VERSION } from "./version.ts";

/**
 * The versioned surface other things talk to.
 *
 * `/api/delegate` is the browser's contract and always answers with an SSE
 * stream, because that is what the car needs. Firmware needs the opposite: one
 * request, one JSON object, no frame reassembly and no heartbeat handling. So
 * this is a separate route rather than content negotiation on the old one —
 * a minimal HTTP client gets negotiation wrong, and keeping them apart means
 * the browser's contract stays free to change.
 */

const MAX_BODY = 32 * 1024;
const DEFAULT_WAIT_S = 60;
const MAX_WAIT_S = 120;
/** Under the ~30s the runtime allows after a response, leaving room to save. */
const AFTER_TIMEOUT_GRACE_MS = 20_000;

/** Reject an oversized body before parsing it, which no route did before. */
// The parsed value as it came: any JSON at all. Callers read fields off it, which are
// undefined for an array, a number or a string, just as for an object without them.
type JsonBody = Record<string, unknown> | null;

async function readJson(req: Request): Promise<{ ok: true; body: JsonBody } | { ok: false; res: Response }> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(len) && len > MAX_BODY) {
    return { ok: false, res: err(413, `body must be under ${MAX_BODY} bytes`) };
  }
  const raw = await req.text();
  if (raw.length > MAX_BODY) {
    return { ok: false, res: err(413, `body must be under ${MAX_BODY} bytes`) };
  }
  try {
    return { ok: true, body: JSON.parse(raw) as JsonBody };
  } catch {
    return { ok: false, res: err(400, "body is not valid JSON") };
  }
}

/**
 * A device sends one string, not a transcript. `context` is there for anything
 * that keeps a conversation, and both go through the same validator the car's
 * transcript does, so the 100-item and 20,000-character caps apply unchanged.
 */
function turnsFrom(body: { text?: unknown; context?: unknown }): Turn[] {
  const raw: unknown[] = Array.isArray(body.context) ? [...body.context] : [];
  if (typeof body.text === "string" && body.text.trim()) {
    raw.push({ role: "user", text: body.text });
  }
  const items = buildHistory(raw);
  if (!items) return [];
  return items.map((i) => ({
    role: i.role === "assistant" ? ("assistant" as const) : ("user" as const),
    text: (i.content as { text: string }[])[0]!.text,
  }));
}

const clampWait = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WAIT_S;
  return Math.min(MAX_WAIT_S, Math.max(1, Math.round(n)));
};

/* ---------- one delegation, waited on ------------------------------------ */

type Deadline =
  | { timedOut: true; ms: number }
  | { timedOut: false; ms: number; result: Collected };

/**
 * Run one delegation into a Collector and wait at most `waitS` seconds for it.
 *
 * Shared by /api/v1/ask, the glasses route and MCP, so there is exactly one
 * account of what a timeout does to the work still running. None of them has a
 * screen to draw on.
 */
export async function collectWithDeadline(
  signal: AbortSignal,
  env: Env,
  ctx: ExecutionContext,
  turns: Turn[],
  grants: readonly Grant[],
  waitS: number,
  label: string,
  opts?: RunOptions,
): Promise<Deadline> {
  const startedAt = Date.now();
  const sink = new Collector();
  const ac = new AbortController();
  signal.addEventListener("abort", () => ac.abort());

  const work = run(env, turns, sink, ac.signal, grants, { ...opts, screenless: true, waitUntil: (p) => ctx.waitUntil(p) }).catch((e) => {
    console.error(`${label} failed:`, e instanceof Error ? e.message : String(e));
  });

  /*
   * What happens after our timeout, stated honestly. waitUntil does NOT keep
   * the work alive for as long as it needs: the runtime cancels it roughly 30s
   * after the response ends (measured). An earlier comment
   * here, and docs/api.md, promised the opposite — that the turn would finish
   * and anything it learned would still reach memory.
   *
   * A hard cancel skips run()'s finally block, so memory from steps that DID
   * finish would be lost too. So on timeout the work is given a short grace to
   * finish on its own, then aborted cleanly — which does run the finally and
   * save what was learned — before the runtime would kill it outright.
   */
  ctx.waitUntil(work);

  // Set at once: a Promise runs its executor before returning.
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), waitS * 1000);
  });
  const outcome = await Promise.race([work.then(() => "done" as const), timeout]);
  clearTimeout(timer);

  const ms = Date.now() - startedAt;

  if (outcome === "timeout") {
    setTimeout(() => ac.abort(), AFTER_TIMEOUT_GRACE_MS);
    return { timedOut: true, ms };
  }
  return { timedOut: false, ms, result: sink.finish() };
}

export const TIMEOUT_TEXT = "That is taking longer than I can wait on. Ask me again in a moment.";

/* ---------- POST /api/v1/ask --------------------------------------------- */

/** A skill's bot asking through its own address (routes/skills.ts handleBot): its skill, as the principal carries it. */
const botOf = (p: Principal): { id: string; name: string } | null => (p.kind === "device" && p.skill ? { id: p.skill, name: p.name } : null);

export async function handleAsk(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  grants: readonly Grant[],
  principal: Principal,
): Promise<Response> {
  if (req.method !== "POST") return err(405, "method not allowed");
  if (!(await canAsk(env))) return err(503, "neither a ChatGPT plan nor OPENAI_API_KEY is configured");

  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.res;
  const body = parsed.body ?? {};

  const turns = turnsFrom(body);
  if (!turns.length) return err(400, "text is required");

  const waitS = clampWait(body.timeout);
  const clientRef = typeof body.clientRef === "string" ? body.clientRef.slice(0, 64) : undefined;
  const requestId = "r_" + crypto.randomUUID().replace(/-/g, "").slice(0, 8);

  // A bot neither reads nor adds to the person's devices' conversation (lib/shared.ts): it is told who it is instead.
  const bot = botOf(principal);
  const origin = bot ? null : originOf(principal, body.origin);
  const d = await collectWithDeadline(req.signal, env, ctx, turns, grants, waitS, "v1/ask", bot ? { bot: bot.name } : { habit: true, ...(origin ? { origin } : {}) });

  if (d.timedOut) {
    return json({
      ok: false,
      text: TIMEOUT_TEXT,
      error: "timeout",
      tools: [],
      ms: d.ms,
      requestId,
      ...(clientRef ? { clientRef } : {}),
    });
  }

  if (bot && d.result.ok) ctx.waitUntil(keepInChat(env, personOf(principal), turns.at(-1)!.text, d.result.text, bot));
  return json({
    ...d.result,
    ms: d.ms,
    requestId,
    ...(clientRef ? { clientRef } : {}),
  });
}

/* ---------- POST /api/v1/mcp (Grok and other MCP clients) ---------------- */

/**
 * Jarvis as an MCP server (lib/mcp-server.ts): its one tool asks what
 * /api/v1/ask would, with the same grants. Nothing is streamed to the client,
 * so a GET, which would open that stream, is refused as the spec allows.
 */
export async function handleMcp(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  grants: readonly Grant[],
  principal: Principal,
): Promise<Response> {
  if (req.method !== "POST") return err(405, "method not allowed");
  if (!(await canAsk(env))) return err(503, "neither a ChatGPT plan nor OPENAI_API_KEY is configured");

  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.res;

  const bot = botOf(principal);
  const origin = originOf(principal, null) ?? { id: "owner-mcp", label: "an MCP client" };
  const reply = await mcpReply(parsed.body, async (question) => {
    const d = await collectWithDeadline(req.signal, env, ctx, turnsFrom({ text: question }), grants, DEFAULT_WAIT_S, "v1/mcp", bot ? { bot: bot.name } : { origin, relayed: true });
    if (bot && !d.timedOut && d.result.ok) ctx.waitUntil(keepInChat(env, personOf(principal), question, d.result.text, bot));
    return d.timedOut ? { ok: false, text: TIMEOUT_TEXT } : d.result;
  }, JARVIS_VERSION);
  return reply ? json(reply) : new Response(null, { status: 202 });
}

/* ---------- POST /api/v1/chat/completions (Even Realities G2) ------------- */

/**
 * Jarvis as a custom agent on Even Realities G2 glasses.
 *
 * The Even app speaks a narrow dialect of the OpenAI chat-completions API (see
 * lib/glasses.ts for what was measured): one message in, one completion out,
 * no streaming. So this is /api/v1/ask in the shape the app reads, with three
 * differences.
 *
 *  - Home Assistant's own Assist is tried first (lib/assist.ts). It answers
 *    "turn on the study light" in well under a second where the router takes
 *    8 to 11, and anything it does not understand reaches the router untouched.
 *  - The app sends only the latest message, so the last few exchanges are kept
 *    in the Durable Object and handed to the router as the conversation. Each
 *    is in the person's Chat too, as if asked there.
 *  - Every outcome is a 200 with something readable in it. Anything else makes
 *    the glasses show a bare "AI server error", which tells the user nothing.
 *    Only a body that is not a chat request at all is refused.
 *
 * A skill's bot (routes/skills.ts handleBot) speaks the same dialect, as many
 * agents can: it gets the whole answer, written for no glasses, no Assist
 * first, and the exchange is kept under its name.
 */
export async function handleChatCompletions(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  grants: readonly Grant[],
  principal: Principal,
): Promise<Response> {
  if (req.method !== "POST") return err(405, "method not allowed");

  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.res;
  const text = latestUserText(parsed.body);
  if (!text) return err(400, "messages must include a user message");

  const budget = charBudget(env.G2_CHAR_BUDGET);
  const thread = threadOf(principal);
  const reply = (answer: string, model?: string) => json(toChatCompletion(answer, model));

  const prior = await priorTurns(env, thread);
  const turns: Turn[] = [...prior, { role: "user", text }];
  const bot = botOf(principal);
  // Assist first (RunOptions.assist): the house answers what it understands.
  const d = await collectWithDeadline(
    req.signal, env, ctx, turns, grants, bot ? DEFAULT_WAIT_S : waitSeconds(env.G2_WAIT_S), "v1/chat/completions",
    bot
      ? { bot: bot.name }
      : {
          surface: "glasses", charBudget: budget, assist: true, habit: true,
          // One conversation across devices (lib/shared.ts); the owner key on glasses is "glasses".
          origin: originOf(principal, null) ?? { id: "owner-glasses", label: "glasses" },
          // Their own conversation lapsed after a pause: what was asked on them earlier goes with it, dated (lib/glasses.ts).
          ...(prior.length ? {} : { earlierOnGlasses: true }),
        },
  );

  if (d.timedOut) {
    console.log(`g2 router: timeout ${d.ms}ms`);
    return reply(TIMEOUT_TEXT);
  }

  const r = d.result;
  // Heard, but not said to Jarvis (lib/glasses.ts): a fixed line, and, when nothing was done, kept nowhere. Never the words in the log.
  const ignored = !bot && overheard(r);
  console.log(`g2: ${r.model ?? "-"} ${ignored ? "not for me" : r.ok ? "ok" : r.error} ${d.ms}ms tools=${r.tools.join(",") || "-"}`);
  const said = r.text || (r.ok ? "Done." : "Something went wrong.");
  const answer = bot ? said : forGlasses(notForMe(r.text) ? OVERHEARD_TEXT : said, budget);
  // A failed turn is not context worth carrying: the user will ask again.
  if (r.ok && !ignored) ctx.waitUntil(Promise.all([recordTurns(env, thread, text, answer), keepInChat(env, personOf(principal), text, answer, bot)]));
  return reply(answer, r.model);
}

/**
 * A question asked on glasses, and its answer, in the person's Chat too (lib/conversation.ts); or a skill's
 * bot's, under its name, never as theirs (skillExchangeSaid). Never throws.
 */
async function keepInChat(env: Env, person: string, asked: string, answered: string, bot?: { id: string; name: string } | null): Promise<void> {
  const state = stateStub(env);
  if (!state) return;
  const now = Date.now();
  try {
    const id = `${bot ? "b_" : GLASSES_SAID}${crypto.randomUUID()}`;
    await state.conversationAdd(person, bot ? skillExchangeSaid(id, bot, asked, answered, now) : exchangeSaid(id, asked, answered, now), now);
  } catch (e) {
    console.warn("not kept in chat:", e instanceof Error ? e.message : String(e));
  }
}

/** One thread per device and per member, and one for the owner key. */
const threadOf = (p: Principal): string => whoOf(p);

/** Never throws: an unreadable thread costs a follow-up its context, not the question. */
export async function priorTurns(env: Env, key: string): Promise<Turn[]> {
  const state = stateStub(env);
  if (!state) return [];
  try {
    return await state.loadThread(key);
  } catch (e) {
    console.warn("thread unavailable:", e instanceof Error ? e.message : String(e));
    return [];
  }
}

export async function recordTurns(env: Env, key: string, asked: string, answered: string): Promise<void> {
  const state = stateStub(env);
  if (!state) return;
  try {
    await state.appendThread(key, [
      { role: "user", text: asked },
      { role: "assistant", text: answered },
    ]);
  } catch (e) {
    console.warn("thread not saved:", e instanceof Error ? e.message : String(e));
  }
}

/* ---------- GET/POST/PATCH/DELETE /api/v1/devices ------------------------- */

/**
 * Devices: each person's glasses and ESP32s, which act as them (lib/auth.ts).
 * A member sees and manages their own; an admin everyone's, and may make one
 * for a member (a child's ESP32, say). A device never manages devices.
 */
async function handleDevices(req: Request, env: Env, principal: Principal): Promise<Response> {
  const url = new URL(req.url);
  if (principal.kind === "device") return err(403, "a device cannot manage devices");
  const admin = isAdmin(principal);
  const me = personOf(principal);
  const theirs = (d: devices.Device) => admin || (d.owner ?? "owner") === me;
  const family = (await hubStub(env)?.familyPeople().catch(() => null)) ?? [];

  if (req.method === "GET") {
    const names = new Map(family.map((p) => [p.person, p.name]));
    const list = (await devices.list(env)).filter(theirs).map((d) => ({ ...d, ownerName: names.get(d.owner ?? "owner") ?? null }));
    // What a new one may be given: everything for an admin, a member's own reach otherwise.
    const offer = admin ? [WILDCARD, ...SCOPES] : grantsOf(principal);
    const forWhom = family.filter((p) => p.person !== OWNER || me === OWNER);
    return json({ devices: list, scopes: offer, people: admin ? forWhom.map((p) => ({ id: p.person, name: p.name })) : [] });
  }

  // A DELETE may name the device in the query alone, with no body at all.
  const bare = req.method === "DELETE" && !(await req.clone().text()).trim();
  const parsed: Awaited<ReturnType<typeof readJson>> = bare ? { ok: true, body: {} } : await readJson(req);
  if (!parsed.ok) return parsed.res;
  const body = parsed.body ?? {};

  if (req.method === "POST") {
    // A guest's access ends with their pass; a device of theirs would outlive it.
    if (principal.kind === "member" && principal.role === "guest") return err(403, "a guest cannot make devices");
    const name = typeof body.name === "string" ? devices.nameOf(body.name) : "";
    if (!name) return err(400, "name is required");

    const scopes = saneGrants(body.scopes);
    if (!scopes.length) {
      return err(400, `scopes must include at least one of: ${[WILDCARD, ...SCOPES].join(", ")}`);
    }
    const expiresAt =
      typeof body.expiresAt === "number" && body.expiresAt > Date.now() ? body.expiresAt : undefined;
    // Whose: the maker's own, or for an admin, any member of the family.
    const owner = admin && typeof body.owner === "string" && family.some((p) => p.person === body.owner) ? body.owner : me;
    // A device of the first person's acts as the owner: only the owner key, or they, make one (routes/hub.ts).
    if (owner === OWNER && me !== OWNER) return err(403, "only the owner key can make a device for the person who set up the family");
    if (!(await devices.roomFor(env, owner))) return err(409, `${devices.MAX_PER_PERSON} devices is the most a person may have; revoke one first`);

    const { device, token } = await devices.create(env, name, scopes, expiresAt, owner);
    return json(
      {
        ...device,
        token,
        note: "This is the only time the token is shown. Only its digest is stored, so it cannot be recovered — mint a new one if it is lost.",
      },
      { status: 201 },
    );
  }

  if (req.method === "PATCH") {
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) return err(400, "id is required");
    const patch: { name?: string; scopes?: Grant[]; revoked?: boolean } = {};
    if (typeof body.name === "string") patch.name = devices.nameOf(body.name);
    if (patch.name === "") return err(400, "name cannot be empty");
    if (body.scopes !== undefined) patch.scopes = saneGrants(body.scopes);
    if (typeof body.revoked === "boolean") patch.revoked = body.revoked;

    const before = (await devices.list(env)).find((d) => d.id === id);
    if (!before || !theirs(before)) return err(404, `no device ${id}`);
    // A Mac is picked by its whole name, in words (tools/computer.ts): one renamed, or made a Mac, must be one it can be
    // picked by. One already named so is left as it is when only what it may do changes.
    const name = patch.name ?? before.name;
    const isMac = (patch.scopes ?? before.scopes).includes("computer");
    if (isMac && (name !== before.name || !before.scopes.includes("computer"))) {
      if (!wordsOf(name).length) return err(400, "a Mac's name needs a letter or a number, so it can be named in words");
      const twin = namedAlike(await devices.computersOf(env, before.owner ?? "owner"), id, name);
      if (twin) return err(409, `another Mac is already called ${twin.name}: give this one a name of its own, so the two can be told apart`);
    }
    const updated = await devices.update(env, id, patch);
    // Its open screens and its notifications go with the grant.
    if (updated && (patch.revoked === true || (patch.scopes && !allows(patch.scopes, "alerts")))) {
      await stateStub(env)?.forgetDevice(deviceWho(id, before.owner)).catch(() => {});
    }
    // The routines it made: stopped with it, or no stronger than it now is.
    if (updated && (patch.revoked === true || patch.scopes)) {
      await stateStub(env)?.routinesOfDevice(deviceWho(id, before.owner), patch.revoked === true ? null : patch.scopes!).catch(() => 0);
    }
    return updated ? json(updated) : err(404, `no device ${id}`);
  }

  if (req.method === "DELETE") {
    const id = typeof body.id === "string" ? body.id : url.searchParams.get("id") ?? "";
    if (!id) return err(400, "id is required");
    const before = (await devices.list(env)).find((d) => d.id === id);
    if (!before || !theirs(before)) return err(404, `no device ${id}`);
    if (!(await devices.remove(env, id))) return err(404, `no device ${id}`);
    await stateStub(env)?.forgetDevice(deviceWho(id, before.owner)).catch(() => {});
    await stateStub(env)?.routinesOfDevice(deviceWho(id, before.owner), null).catch(() => 0);
    return json({ ok: true, id });
  }

  return err(405, "method not allowed");
}

/* ---------- the router ---------------------------------------------------- */

export async function handleV1(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  principal: Principal,
): Promise<Response> {
  const url = new URL(req.url);
  const grants: readonly Grant[] = grantsOf(principal);

  // No display channel on /ask, the glasses' route or MCP: the tools that draw
  // are left out rather than offered and silently discarded (RunOptions.screenless).
  if (url.pathname === "/api/v1/ask") return handleAsk(req, env, ctx, grants, principal);

  // Even Realities G2 glasses. Text only, like /ask: the glasses draw text but
  // nothing here can put a map or a camera on them.
  if (url.pathname === "/api/v1/chat/completions") {
    return handleChatCompletions(req, env, ctx, grants, principal);
  }

  // Grok's connectors and other MCP clients: /ask as an MCP tool, text only.
  if (url.pathname === "/api/v1/mcp") {
    return handleMcp(req, env, ctx, grants, principal);
  }

  // The same delegation, streamed, for clients that want progress while a slow
  // tool runs. Identical contract to /api/delegate — this is just the versioned
  // name, so firmware never has to reference the browser's internal route.
  if (url.pathname === "/api/v1/stream") return handleDelegate(req, env, ctx, grants, principal);

  // Push-to-talk: a spoken question in, a spoken answer out, never a live session.
  if (url.pathname === "/api/v1/voice") return handleVoice(req, env, ctx, principal, grants);
  if (url.pathname === "/api/v1/usage/live") return handleLiveUsage(req, env);

  if (url.pathname === "/api/v1/devices") return handleDevices(req, env, principal);
  // An MCP client's OAuth (routes/oauth.ts): allowing it makes a device of the person's.
  if (url.pathname === "/api/v1/devices/connect") return handleConnect(req, env, principal);

  // A wall panel's own firmware: which is the latest, and its bytes.
  if (url.pathname === "/api/v1/firmware" || url.pathname === "/api/v1/firmware/image") return handlePanelFirmware(req, env, url);

  // Alerts: open screens, notifications, and asking Jarvis to tell you something.
  const alerts = await handleAlertApi(req, env, url, principal);
  if (alerts) return alerts;

  // Routines: things Jarvis does by itself, and the events that set them off.
  const routines = await handleRoutines(req, env, url, principal);
  if (routines) return routines;

  // Background jobs: minutes of work, answered later.
  const projects = await handleProjects(req, env, url, principal);
  if (projects) return projects;

  const sites = await handleSites(req, env, url, principal);
  if (sites) return sites;

  const jobs = await handleJobs(req, env, url, principal);
  if (jobs) return jobs;

  // A Mac's build for a job: what it says of it, what it made, a repository's files (lib/mac-build.ts).
  const built = await handleComputer(req, env, url, principal);
  if (built) return built;

  // The house: what Jarvis's component in Home Assistant watches, and what changed.
  const house = await handleHouse(req, env, url, principal);
  if (house) return house;

  // The house's speakers, for a wall panel to have Jarvis's voice come out of one.
  const speakers = await handleSpeakers(req, env, url);
  if (speakers) return speakers;

  // A person's places, for their phone to tell Jarvis they arrived at or left.
  const spots = await handleSpots(req, env, url, principal);
  if (spots) return spots;

  return err(404, `no route for ${url.pathname}`);
}
