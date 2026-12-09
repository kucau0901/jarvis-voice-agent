import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types.ts";
import { StateHost } from "./lib/state-host.ts";
import { tokenise, type Changeset, type RefChangeset } from "./lib/memory.ts";
import type { Turn } from "./lib/history.ts";
import type { Changes } from "./lib/settings.ts";
import { LiveHub, type LiveClient, type LiveSocket } from "./lib/live.ts";
import { Computers, type BuildRequest, type ComputerRequest, type ProcessRequest } from "./lib/computer.ts";
import { endAlert, MacCommands, type MacCommandEnd } from "./lib/mac-commands.ts";
import { MAC_PIN_KEEP, MacPins, runPin, type PinInput, type PinPatch } from "./lib/mac-pins.ts";
import type { Alert, Delivery } from "./lib/alerts.ts";
import type { PushRecord } from "./lib/state-host.ts";
import { deliver, makeAlert } from "./lib/alerts.ts";
import { effectiveEnv } from "./lib/settings.ts";
import { localeOf } from "./lib/locale.ts";
import { upcomingEvents } from "./lib/leave.ts";
import { Scheduler, type SchedulerDeps } from "./lib/scheduler.ts";
import type { Routine, RoutineInput } from "./lib/routines.ts";
import { allows, narrow, reachNow, SCOPES, type Grant } from "./lib/scopes.ts";
import { canAsk, respondOnce } from "./lib/openai-auth.ts";
import { lookUp } from "./lib/router.ts";
import { askForRoutine, travelFor } from "./routes/routines.ts";
import { Jobs, STAGED_ID, type Job, type MacReport } from "./lib/jobs.ts";
import type { HandOffKey } from "./lib/handoff.ts";
import { jobEngine } from "./routes/jobs.ts";
import type { UsageEntry } from "./lib/usage.ts";
import type { SharedTurn } from "./lib/shared.ts";
import { haConfig, renderTemplate, truthy } from "./lib/ha.ts";
import { HUB_METHODS, HubHost, liveSessionIds } from "./lib/hub.ts";
import { Relays, type Relay, type RelayDeps, type RelayKind } from "./lib/relays.ts";
import { Chat, dmId, talksAbout, type ChatMessage } from "./lib/chat.ts";
import { Panels, type PanelItem, type PanelRefreshDeps, type Reading } from "./lib/panels.ts";
import { alertSaid, Conversation, learnedSaid, type Days, type Said } from "./lib/conversation.ts";
import { Images, type StoredImage } from "./lib/images.ts";
import { MAX_SPECIALTIES, nameOf, Specialties, type Specialty } from "./lib/specialties.ts";
import { SpecialtyMore, type Meta, type MoreInput, type Source } from "./lib/specialty-more.ts";
import { SpecialtyShares } from "./lib/specialty-share.ts";
import { SpecialtyDrafts, baseOf } from "./lib/specialty-drafts.ts";
import { textIn } from "./lib/skill-md.ts";
import { Curator } from "./lib/curator.ts";
import { asQuotedData } from "./lib/quote.ts";
import { TrueNow } from "./lib/true-now.ts";
import { Projects } from "./lib/projects.ts";
import { ASKED_MS, FAILED_MS, learned, scriptsOf, type Learned } from "./lib/learn.ts";
import { fileSaid, whole as wholeWay } from "./lib/job-specialties.ts";
import { HELD_SCOPES, Learning, learnFor, MEMORY_EVERY, NEVER_NAMED_SCOPES, NEVER_NAMED_TOOLS, SPECIALTY_EVERY, wayText, WORKSHOP_TOOLS, type Cause, type JobRead, type LearnDeps, type Turn as LearnedTurn } from "./lib/learning.ts";
import { toolAvailability } from "./tools/registry.ts";
import { heldToRelease, Skills } from "./lib/skills.ts";
import { Components, didAlert, type Listed } from "./lib/components.ts";
import { sealed, takeReport, type ReportDeps } from "./lib/component-reports.ts";
import { Pages, type StoredPage } from "./lib/pages.ts";
import { Episodes, episodeOfJob, type Episode } from "./lib/episodes.ts";
import { cardOf, Proposals, type LaterDeps, type Proposal, type ProposalInput } from "./lib/proposals.ts";
import { PRESENCE, whenSaid } from "./lib/later.ts";
import { eventById } from "./lib/agenda.ts";
import { LACKS, carryOut, inverseOf, lacks, notAsShown } from "./lib/approval.ts";
import { OWNER, deviceWho, personOfWho, withPerson } from "./lib/context.ts";
import { macBuildStart, type MacWait } from "./lib/mac-build.ts";
import { baseKey as repoBaseKey } from "./lib/build-tools.ts";
import { computersOf } from "./lib/devices.ts";
import { lookAtPage, type PageSeen } from "./lib/page-look.ts";
import { runBrief } from "./lib/brief.ts";
import { MeetingsSeen, meetingsSaid, runMeetings } from "./lib/meetings.ts";
import { Noticed, runNotice } from "./lib/notice.ts";
import { Habits } from "./lib/habits.ts";
import { checkTemplate, House, HOUSE_INSTRUCTIONS, modeOf, parseThings, QUESTION_MS, watchList, type Change, type HouseDeps, type Prefs } from "./lib/house.ts";
import { routineMake } from "./tools/routines.ts";
import { houseDo } from "./tools/house.ts";
import { DEFAULT_ROUTER_MODEL } from "./lib/router-model.ts";
import { budgetOf, budgetSays, costOf, dayOf } from "./lib/usage.ts";
import { nextAllowed } from "./lib/access.ts";
import { ChatGptPlan, type PlanFailure } from "./lib/chatgpt-plan.ts";
import { Move } from "./lib/move.ts";
import { Vault, type SavedLogin } from "./lib/vault.ts";
import { Spots } from "./lib/spots.ts";
import { productionReplies, repliesSaid, READ_MS, SEND_MS, type RepliesRuntime } from "./lib/facebook-replies-runtime.ts";
import { browserDeps } from "./routes/facebook-targets.ts";
import { facebookObserve, type FacebookObserve } from "./lib/facebook-observe.ts";

/** Chore points, per person (lib/relays.ts award). */
const POINTS = "chore:points";
/** Alerts kept for someone's quiet time (lib/alerts.ts). */
const HELD = "held:";
/**
 * While work goes on that the alarm does not wait for, the object is woken this
 * often. Measured under `wrangler dev` (workerd 1.20260916.1, Nov 2026): an
 * object with nothing coming in is dropped within 140 seconds, its requests
 * cut, whether or not they were given to waitUntil and whether or not bytes
 * were arriving; woken every 45 seconds, it was kept to the end.
 */
export const BEAT_MS = 25_000;

/**
 * The Durable Object. Memory, settings and push live in lib/state-host.ts,
 * where Node can test them; this class adds the sockets, the alarm (approved
 * calls, routines, jobs, relays and held alerts), the family's chat and the
 * hub's RPC.
 *
 * SQLite-backed (see the `new_sqlite_classes` migration in
 * wrangler.example.jsonc), because that is the only kind the Workers free
 * plan allows.
 */
export class JarvisState extends DurableObject<Env> {
  private host: StateHost;
  /** Who uses this Jarvis and how they sign in (lib/hub.ts). */
  private people: HubHost;
  private hub = new LiveHub();
  /** Requests waiting on a person's Macs (lib/computer.ts), on the same sockets. */
  private computers = new Computers();
  /** Commands run in the background on a person's Macs, until they end (lib/mac-commands.ts). */
  private macCmds: MacCommands;
  /** Each person's pinned Mac commands, which routines run by code (lib/mac-pins.ts). */
  private macPins: MacPins;
  private scheduler: Scheduler;
  private jobs: Jobs;
  /** Work going on that the alarm does not wait for (goesOn). */
  private going = 0;
  /** Messages passed on between the family (lib/relays.ts), and their conversations (lib/chat.ts). */
  private relays: Relays;
  private chat: Chat;
  /** What each person put on their Home tab (lib/panels.ts). */
  private panels: Panels;
  /** Each person's conversation with Jarvis, kept (lib/conversation.ts). */
  private conversation: Conversation;
  /** Jarvis learning by itself (lib/learning.ts): when each person is next looked back on, and what was done meanwhile. */
  private learning: Learning;
  private images: Images;
  private specialties: Specialties;
  private ways: SpecialtyMore;
  private shares: SpecialtyShares;
  /** Changes Jarvis suggests to a way, each kept or not by its person (lib/specialty-drafts.ts). */
  private drafts: SpecialtyDrafts;
  /** Ways Jarvis learned by itself, put away when unused (lib/curator.ts). */
  private curator: Curator;
  /** What its person said of facts that may no longer be true (lib/true-now.ts). */
  private trueNow: TrueNow;
  private projects: Projects;
  /** The family's skills: outside services added in chat (lib/skills.ts). */
  private skills: Skills;
  /** Outside systems plugged in (lib/components.ts). */
  private components: Components;
  private pages: Pages;
  private episodes: Episodes;
  private proposals: Proposals;
  private meetingsSeen: MeetingsSeen;
  private noticed: Noticed;
  private habits: Habits;
  private house: House;
  /** The owner's ChatGPT plan, which model calls use first (lib/chatgpt-plan.ts). */
  private plan: ChatGptPlan;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.host = new StateHost(ctx.storage, env);
    this.people = new HubHost(ctx.storage);
    this.scheduler = new Scheduler(ctx.storage, () => this.schedulerDeps());
    this.chat = new Chat(ctx.storage);
    this.panels = new Panels(ctx.storage);
    this.conversation = new Conversation(ctx.storage, ctx.storage.sql);
    this.learning = new Learning(ctx.storage);
    this.images = new Images(ctx.storage);
    this.specialties = new Specialties(ctx.storage);
    this.ways = new SpecialtyMore(ctx.storage);
    this.shares = new SpecialtyShares(ctx.storage, this.ways);
    this.drafts = new SpecialtyDrafts(ctx.storage, this.ways);
    this.curator = new Curator(ctx.storage);
    this.trueNow = new TrueNow(ctx.storage);
    this.projects = new Projects(ctx.storage);
    this.skills = new Skills(ctx.storage);
    this.components = new Components(ctx.storage);
    this.pages = new Pages(ctx.storage);
    this.episodes = new Episodes(ctx.storage);
    this.proposals = new Proposals(ctx.storage);
    this.meetingsSeen = new MeetingsSeen(ctx.storage);
    this.noticed = new Noticed(ctx.storage);
    this.habits = new Habits(ctx.storage);
    this.house = new House(ctx.storage);
    this.plan = new ChatGptPlan(ctx.storage, (input, init) => fetch(input, init));
    this.macCmds = new MacCommands(ctx.storage);
    this.macPins = new MacPins(ctx.storage);
    this.relays = new Relays(ctx.storage, () => this.relayDeps());
    this.jobs = new Jobs(ctx.storage, async () => {
      const env = await this.localEnv();
      // Each job runs as whoever started it: their memory, their mail (lib/context.ts).
      // Its storage, for steps run on the owner's ChatGPT plan (routes/jobs.ts).
      // What the job proposed goes with its result: one alert, its cards in the conversation (lib/proposals.ts).
      const deliverJob = async (given: Alert) => {
        // A job worth looking back on, looked back on by itself, after it is delivered (lib/learning.ts).
        if (given.job) await this.learnFromJob(given.job).catch((e) => console.warn("job", given.job, "not looked back on:", e instanceof Error ? e.message : String(e)));
        return deliver(env, this, await this.proposals.attach(given, given.for ?? OWNER, Date.now(), localeOf(env).timeZone));
      };
      // How it went, for the next question like it (lib/episodes.ts).
      const episode = (job: Job) => this.episodes.add(personOfWho(job.createdBy), episodeOfJob(job), Date.now());
      // A job reaches no further than whoever started it may now, as a routine (reachNow).
      const reach = async (job: Job) => reachNow(job.grants, await this.people.personView(personOfWho(job.createdBy)).catch(() => null));
      // What a Claude Code session on a person's Mac is to do (lib/mac-build.ts): to that Mac alone, while it is theirs.
      const mac = (person: string, who: string, req: BuildRequest, build: string) => this.computers.start(this.sockets(), person, who, req, build);
      return { ...jobEngine(env, deliverJob, (job) => this.personEnv(env, job.createdBy), ctx.storage, reach), episode, mac };
    });
    // Screens ping to keep their socket open through proxies. The runtime
    // answers these itself, so a hibernating object is not woken to say pong.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    // Nothing is served until memory has been copied out of KV. The KV read is
    // outside I/O, which would otherwise let a second request in half-way.
    ctx.blockConcurrencyWhile(() => this.host.ready());
  }

  loadMemory(book?: string) {
    return this.host.loadMemory(book);
  }

  /** The environment as `who` would have it (lib/context.ts), for a routine or a job they made. */
  private async personEnv(env: Env, who: string): Promise<Env> {
    const person = personOfWho(who);
    const v = await this.people.personView(person).catch(() => null);
    return withPerson(env, { person, name: v?.name, space: v?.space, prefs: v?.prefs, cars: v?.space ? v.cars : undefined, haToken: v?.haToken, haTokenFor: v?.haTokenFor, access: v?.access });
  }

  /** When someone's quiet time ends, if they are in it now (lib/access.ts). */
  async quietUntil(person: string): Promise<number | null> {
    if (person === "owner") return null;
    const v = await this.people.personView(person).catch(() => null);
    if (!v?.access?.hours) return null;
    return nextAllowed(v.access, Date.now(), localeOf(await this.localEnv()).timeZone);
  }

  /**
   * Keep an alert for someone in their quiet time; the alarm delivers it when it ends. `reply`: a skill's
   * answer held for Jarvis's own reply instead, let go when that is kept (conversationAdd).
   */
  async hold(alert: Alert, until: number, reply = false): Promise<void> {
    await this.ctx.storage.put(HELD + alert.id, { alert, until, ...(reply ? { reply } : {}) });
    await this.rearm();
  }

  /** Held alerts whose quiet time is over: delivered now (and held again if it is not, after all). */
  private async releaseHeld(): Promise<void> {
    const now = Date.now();
    const held = await this.ctx.storage.list<{ alert: Alert; until: number }>({ prefix: HELD });
    // In the order they were said: a bot's quick answers, let go together, keep theirs (lib/skills.ts heldToRelease).
    const due = [...held.entries()].filter(([, h]) => h.until <= now).sort(([, a], [, b]) => a.alert.at - b.alert.at);
    if (!due.length) return;
    const env = await this.localEnv();
    for (const [k, h] of due) {
      await this.ctx.storage.delete(k);
      // Past its use while it waited (its quiet time grew longer, say): let go, not delivered late.
      if (h.alert.expiresAt !== undefined && h.alert.expiresAt <= now) continue;
      await deliver(env, this, h.alert).catch(() => null);
    }
  }

  /** Someone's own Telegram chat, for their alerts (lib/alerts.ts): "owner" is the first person's. */
  async chatFor(person: string): Promise<string | null> {
    const id = person === "owner" ? await this.people.firstPerson() : person;
    return id ? ((await this.people.prefsOf(id)).telegram ?? null) : null;
  }

  /**
   * An alert, into its person's conversation as it is delivered (lib/alerts.ts): false when it repeats what was
   * just said there. Not for someone who has left meanwhile: their conversation went with them (forgetMember).
   */
  async keepAlert(alert: Alert): Promise<boolean> {
    const said = alertSaid(alert);
    const who = alert.for ?? OWNER;
    if (!said || (who !== OWNER && !(await this.people.personView(who).catch(() => null))?.space)) return true;
    return this.conversation.addAlert(who, said, Date.now());
  }

  /** Whether Jarvis talks to an alert's person about it (lib/alerts.ts talk), as they chose (lib/chat.ts talksAbout); "owner" is the first person. */
  async talkAbout(alert: Alert): Promise<boolean> {
    const person = alert.for ?? OWNER;
    const id = person === OWNER ? await this.people.firstPerson() : person;
    return talksAbout(id ? await this.people.prefsOf(id) : {}, alert);
  }

  /** The people and their sign-ins: one RPC method for the listed few (lib/hub.ts). */
  hubCall(method: string, args: unknown[]): Promise<unknown> {
    if (!(HUB_METHODS as readonly string[]).includes(method)) throw new Error(`no hub method ${method}`);
    const fn = (this.people as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!;
    return fn.apply(this.people, args);
  }

  loadReference(book?: string) {
    return this.host.loadReference(book);
  }

  applyMemory(cs: Changeset | null, rcs: RefChangeset | null, book?: string) {
    return this.host.applyMemory(cs, rcs, book);
  }

  consume(deviceId: string, cap: number, day: string) {
    return this.host.consume(deviceId, cap, day);
  }

  telegramSeen(updateId: number) {
    return this.host.telegramSeen(updateId);
  }

  handledList(person: string) {
    return this.host.handledList(person);
  }

  handledMark(person: string, ids: string[]) {
    return this.host.handledMark(person, ids);
  }

  handledForget(person: string, id: string) {
    return this.host.handledForget(person, id);
  }

  loadThread(key: string) {
    return this.host.loadThread(key);
  }

  appendThread(key: string, turns: Turn[]) {
    return this.host.appendThread(key, turns);
  }

  getSettings() {
    return this.host.getSettings();
  }

  /** Saved, then the alarm pointed again: a setting such as Watch the house decides what wakes (lib/house.ts). */
  async putSettings(changes: Changes) {
    const r = await this.host.putSettings(changes);
    await this.rearm();
    return r;
  }

  vectorsNeeded(items: { id: string; hash: string }[], book?: string) {
    return this.host.vectorsNeeded(items, book);
  }

  searchVectors(query: string, put: { id: string; hash: string; v: string }[], ids: string[], k: number, prune: boolean, book?: string) {
    return this.host.searchVectors(query, put, ids, k, prune, book);
  }

  /* ---------- live screens (lib/live.ts) ------------------------------------ */

  /**
   * Open a screen's socket. Reachable only through the Worker, which hands
   * over a ticket it issued after authenticating the caller; the ticket is the
   * whole of the check here, and it works once.
   */
  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket", { status: 426 });
    }
    const who = await this.host.takeTicket(new URL(req.url).searchParams.get("ticket") ?? "");
    // A sign-in that has ended since the ticket was made (a Worker may still hold it for 30 s): no screen for it.
    const ended = who?.session !== undefined && !(await liveSessionIds(this.ctx.storage, Date.now())).has(who.session);
    if (!who || ended) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    // Hibernatable: the object can leave memory while the socket stays open.
    this.ctx.acceptWebSocket(server, who.session ? [who.who, `s:${who.session}`] : [who.who]);
    const c: LiveClient = { ...who, visible: false, since: Date.now() };
    server.serializeAttachment(c);
    server.send(JSON.stringify({ type: "hello", label: c.label }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    // A Mac's answer first: it can be longer than the screens' hub takes.
    const sock = this.wrap(ws);
    if (!this.computers.receive(sock, msg)) this.hub.receive(sock, msg);
  }

  webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed, or a code that cannot be sent back (1005, 1006).
    }
  }

  private wrap(ws: WebSocket): LiveSocket {
    return {
      send: (d) => ws.send(d),
      client: () => (ws.deserializeAttachment() as LiveClient | null) ?? null,
      update: (c) => ws.serializeAttachment(c),
    };
  }

  private sockets(): LiveSocket[] {
    return this.ctx.getWebSockets().map((ws) => this.wrap(ws));
  }

  broadcast(alert: Alert, waitMs: number) {
    return this.hub.broadcast(this.sockets(), alert, waitMs);
  }

  liveClients() {
    return this.hub.clients(this.sockets());
  }

  glassesOpen(person: string) {
    return this.hub.openGlasses(this.sockets(), person);
  }

  /** Which of a person's Macs have a socket open (tools/computer.ts). */
  computersOnline(whos: string[]) {
    return this.computers.online(this.sockets(), whos);
  }

  /** Ask one of a person's Macs, and wait for its answer (lib/computer.ts). */
  computerAsk(person: string, who: string, req: ComputerRequest | ProcessRequest) {
    return this.computers.ask(this.sockets(), person, who, req);
  }

  /** A command started in the background on one of a person's Macs (lib/mac-commands.ts): kept first, so a quick one's report finds it. */
  async macCommandStart(person: string, who: string, name: string, text: string) {
    const c = await this.macCmds.begin(person, who, name, text, Date.now());
    const r = await this.computers.ask(this.sockets(), person, who, { op: "process", act: "start", handle: c.id, text, ms: 15_000 });
    return this.macCmds.started(c.id, r);
  }

  /** A person's background commands, newest first. */
  macCommands(person: string) {
    return this.macCmds.mine(person, Date.now());
  }

  /** A person's pinned Mac commands (lib/mac-pins.ts), kept by their own hand. */
  macPinsOf(person: string) {
    return this.macPins.of(person);
  }

  macPinAdd(person: string, input: PinInput, by: string, now: number) {
    return this.macPins.add(person, input, by, now);
  }

  macPinChange(person: string, id: string, patch: PinPatch) {
    return this.macPins.change(person, id, patch);
  }

  macPinRemove(person: string, id: string) {
    return this.macPins.remove(person, id);
  }

  /** A command put to its person as a card to pin (tools/computer.ts op pin): filed here, as a habit's is, since it is no job's; that card only. */
  async macPinPropose(input: ProposalInput, now: number) {
    if (input.action.tool !== MAC_PIN_KEEP || input.from.kind !== "suggestion") return "Not filed: only a command to pin is filed here.";
    // Asked for, not suggested: the card still waiting is that one again, but one answered or lapsed never stops a new ask (proposals dedupe by from.id for a month).
    const waiting = (await this.proposals.list(input.person, now)).find((p) => p.state === "pending" && p.action.tool === MAC_PIN_KEEP && p.from.id.startsWith(`${input.from.id}:`));
    return waiting ?? this.proposals.add({ ...input, from: { ...input.from, id: `${input.from.id}:${now}` } }, now);
  }

  /** A Mac's report that one ended (routes/computer.ts): taken once, from that Mac, and its person told by an alert code wrote. */
  async macCommandEnded(who: string, id: string, report: MacCommandEnd) {
    const c = await this.macCmds.ended(who, id, report, Date.now());
    if (!c) return false;
    const a = endAlert(c, Date.now());
    if (a) await deliver(await this.localEnv(), this, a);
    return true;
  }

  /** A tap's start of a job's build on its person's Mac (lib/mac-build.ts): that Mac, while it is still theirs, says it got it. */
  async macBuildStart(person: string, job: string, mac: string, sum: string) {
    const m = (await computersOf(await this.localEnv(), person)).find((d) => d.id === mac);
    const r = await this.jobs.macStart(person, job, mac, sum, m ? deviceWho(m.id, m.owner) : null);
    await this.rearm();
    return r;
  }

  /** A job's answer to a round of its build, or its end (routes/jobs.ts poll): sent to its Mac. */
  async macBuildSend(job: string, call: string, what: { reply: string } | { finish: true }) {
    const r = await this.jobs.macSend(job, call, what);
    await this.rearm();
    return r;
  }

  /** What a Mac says of a build (routes/computer.ts): the job it is for, while that waits on it from this Mac, and the commit a repository's files are at. */
  async macBuildPending(who: string, build: string): Promise<{ job: string; phase: MacWait["phase"]; round: number; repo: string | null; base: string | null } | null> {
    const j = await this.jobs.macPending(who, build);
    if (!j?.mac) return null;
    const base = j.repo ? ((await this.ctx.storage.get<string>(repoBaseKey(j.id))) ?? null) : null;
    return { job: j.id, phase: j.mac.phase, round: j.mac.round, repo: j.repo ?? null, base };
  }

  /** And what it says: the job waits on, or goes on now. */
  async macBuildHeard(who: string, build: string, report: MacReport) {
    const ok = await this.jobs.macHeard(who, build, report);
    await this.rearm();
    return ok;
  }

  /**
   * Someone left the family (routes/hub.ts): their routines stop, rotas go on
   * without them, and messages to or from them are no longer waited on.
   */
  /** A device revoked, deleted (`scopes` null) or narrowed: its routines stop, or keep no more than it may now. */
  async routinesOfDevice(who: string, scopes: Grant[] | null): Promise<number> {
    const n = await this.scheduler.forDevice(who, scopes);
    await this.rearm();
    return n;
  }

  async forgetMember(person: string): Promise<void> {
    await this.scheduler.forget(person);
    await this.relays.forget(person);
    await this.panels.forget(person);
    await new Vault(this.ctx.storage).forget(person);
    await new Spots(this.ctx.storage).forget(person);
    await this.conversation.forget(person);
    await this.learning.forget(person);
    await this.images.clear(person);
    await this.pages.clear(person);
    await this.specialties.clear(person);
    await this.ways.clear(person);
    await this.shares.clear(person);
    await this.drafts.clear(person);
    await this.curator.clear(person);
    await this.trueNow.clear(person);
    await this.projects.clear(person);
    await this.episodes.clear(person);
    await this.proposals.forget(person);
    await this.meetingsSeen.forget(person);
    await this.noticed.forget(person);
    await this.habits.forget(person);
    await this.components.forget(person);
    await this.macCmds.forget(person);
    await this.macPins.clear(person);
    await this.rearm();
  }

  /** One sign-in ended (routes/hub.ts): its open screens close; 4001 stops them reconnecting. */
  async closeSession(session: string, why: "signed out" | "locked" = "signed out") {
    for (const ws of this.ctx.getWebSockets(`s:${session}`)) {
      try {
        ws.close(4001, why);
      } catch {
        // already gone
      }
    }
  }

  async forgetDevice(who: string) {
    for (const ws of this.ctx.getWebSockets(who)) {
      try {
        ws.close(4001, "revoked");
      } catch {
        // already gone
      }
    }
    await this.host.forgetPushFor(who);
    await this.macCmds.forgetMac(who);
  }

  /* ---------- routines (lib/scheduler.ts) ------------------------------------- */

  /**
   * The Worker's environment as the panel has configured it, for work the
   * object does on its own. Anything that reaches the object through
   * stateStub(env) — memory, alerts — gets this object itself: a plain call,
   * not a request from the object to itself.
   */
  private async localEnv(): Promise<Env> {
    const eff = effectiveEnv(this.env, await this.host.getSettings());
    const self = this;
    return { ...eff, STATE: { idFromName: () => ({}), get: () => self } as unknown as DurableObjectNamespace };
  }

  private async schedulerDeps(): Promise<SchedulerDeps> {
    const env = await this.localEnv();
    const ha = haConfig(env);
    // A page is read by a model: the owner's ChatGPT plan or the key (lib/openai-auth.ts).
    const reads = !!env.OPENAI_API_KEY || (await this.plan.status(Date.now())).connected;
    return {
      timeZone: localeOf(env).timeZone,
      deliver: (alert) => deliver(env, this, alert),
      // A routine runs as whoever made it: their memory, their calendar (lib/context.ts).
      ask: async (prompt, grants, routine) => {
        // No further than its maker may reach now: something an admin took from them is taken from their routines too.
        const now = reachNow(grants, await this.people.personView(personOfWho(routine.createdBy)).catch(() => null));
        if (!now) return { ok: false, text: "whoever made it is no longer in the family" };
        const penv = await this.personEnv(env, routine.createdBy);
        // What a component reports can only move that same component (lib/component-reports.ts): a routine it starts runs
        // with that component's tools and nothing else. No memory, mail, calendar, house, web or other component, whose
        // contents its words could otherwise have Jarvis read out or hand back, and no acting anywhere else.
        const part = routine.trigger.kind === "event" ? await this.components.ofEvent(routine.trigger.event) : null;
        if (part) return askForRoutine(sealed(penv), prompt, narrow(now, ["ask", "components"]), routine, (t) => t.scope === "components" && t.name.startsWith(`${part.label}__`));
        return askForRoutine(penv, prompt, now, routine);
      },
      events: async (now, person) => upcomingEvents(await this.personEnv(env, person), now),
      travel: async (destination, person) => travelFor(await this.personEnv(env, person), destination),
      renderTemplate: ha ? (template) => renderTemplate(ha, template) : null,
      // A page watch's look (lib/page-look.ts): counted in its maker's usage, as any model call is.
      ...(reads
        ? {
            readPage: async (r: Routine, last?: PageSeen) => {
              if (r.trigger.kind !== "page") return { state: null, text: "", error: "not a page watch" };
              const look = await lookAtPage(env, r.trigger.url, r.trigger.question, r.trigger.condition, fetch, undefined, last);
              if (look.usage) {
                const at = Date.now();
                await this.recordUsage(
                  { at, surface: "routine", by: look.usage.model, ok: look.state !== null, ms: look.usage.ms, input: look.usage.input, cached: 0, written: 0, output: look.usage.output, searches: 0, tools: [], ask: `page check: ${r.name}`.slice(0, 80), who: personOfWho(r.createdBy) },
                  dayOf(at, localeOf(env).timeZone),
                ).catch((e) => console.warn("page check not counted:", e instanceof Error ? e.message : String(e)));
              }
              return look;
            },
          }
        : {}),
      // A background job, as its maker, no further than they may reach now; not while the one before is still at work.
      job: async (r) => {
        if (r.action.kind !== "job") return { ok: false, text: "not a routine that starts one" };
        const grants = reachNow(r.grants, await this.people.personView(personOfWho(r.createdBy)).catch(() => null));
        if (!grants) return { ok: false, text: "whoever made it is no longer in the family" };
        if (!allows(grants, "ask")) return { ok: false, text: "whoever made it may no longer ask" };
        // Not one that only waits for its person's answer: it holds up nothing, and may for a day.
        if ((await this.jobs.list()).some((j) => j.routine?.id === r.id && j.status === "running" && !j.waits)) return { ok: false, text: "the one it started last is still at work" };
        const { task, reach, thorough, cap } = r.action;
        const j = await this.jobs.create(
          { title: r.name, task, engine: "jarvis", reach, ...(thorough && allows(grants, "routines") ? { mode: "thorough" } : {}) },
          { who: r.createdBy, grants, routine: { id: r.id, name: r.name }, ...(cap !== undefined ? { cap } : {}) },
        );
        return typeof j === "string" ? { ok: false, text: j } : { ok: true, text: j.title };
      },
      // A brief (lib/brief.ts): as far as its maker may reach now, its opening counted in their usage,
      // what it puts to them filed as a job's calls are, with no more than it may reach.
      brief: async (r, now) => {
        const person = personOfWho(r.createdBy);
        const grants = reachNow(r.grants, await this.people.personView(person).catch(() => null));
        if (!grants) return { ok: false, text: "whoever made it is no longer in the family" };
        const jobs = (await this.jobs.list()).filter((j) => personOfWho(j.createdBy) === person);
        const timeZone = localeOf(env).timeZone;
        const from = { kind: "brief" as const, id: `${r.id}@${now}`, title: r.name, routine: r.id };
        const b = await runBrief(r, now, {
          env: await this.personEnv(env, r.createdBy),
          grants,
          timeZone,
          house: ha,
          jobs,
          waiting: async () => (await this.proposals.list(person, now)).filter((p) => p.state === "pending"),
          file: (action, weighed, detail, release) => this.proposals.add({ who: r.createdBy, person, from, action, weighed, grants, ...(detail ? { detail } : {}), ...(release ? { release } : {}) }, now),
        });
        if (b.usage) {
          const u = b.usage;
          await this.recordUsage(
            { at: now, surface: "routine", by: u.model, ok: u.ok, ms: u.ms, input: u.input, cached: 0, written: 0, output: u.output, searches: 0, tools: [], ask: `brief: ${r.name}`.slice(0, 80), who: person },
            dayOf(now, timeZone),
          ).catch((e) => console.warn("brief not counted:", e instanceof Error ? e.message : String(e)));
        }
        // No longer reaching anything (removed, or their pass ended) while it was gathered: what this run filed and still
        // waits goes (one tapped meanwhile stays, as its audit), and nothing else of theirs (removing them took the rest;
        // an ended pass keeps it).
        if (!reachNow(r.grants, await this.people.personView(person).catch(() => null))) {
          await this.proposals.forgetRun(person, from.id, now);
          return { ok: false, text: "whoever made it is no longer in the family" };
        }
        // What a look around later today leaves out (lib/notice.ts).
        await this.noticed.told(person, dayOf(now, timeZone), b.text, grants, false);
        return { ok: true, text: b.text, proposals: b.proposals.map(cardOf) };
      },
      // A look around for its maker (lib/notice.ts): as far as they may reach now, its judging counted in their usage.
      notice: async (r, now) => {
        const person = personOfWho(r.createdBy);
        const grants = reachNow(r.grants, await this.people.personView(person).catch(() => null));
        if (!grants) return { ok: false, text: "whoever made it is no longer in the family" };
        const timeZone = localeOf(env).timeZone;
        const n = await runNotice(r, now, {
          env: await this.personEnv(env, r.createdBy),
          grants,
          timeZone,
          house: ha,
          person,
          day: dayOf(now, timeZone),
          noticed: this.noticed,
          jobs: (await this.jobs.list()).filter((j) => personOfWho(j.createdBy) === person),
          proposals: () => this.proposals.list(person, now),
          // As far as the family tools reach them (tools/family.ts, scope chat); without a family there are none.
          relays: allows(grants, "chat") ? (await this.relays.forPerson(person, now)).sent : [],
          // The house is the household's: read with its own token, as watches read it, for those who may reach it.
          glance: async () => (ha && allows(grants, "home") ? this.house.now((t) => renderTemplate(ha, t), now) : null),
        });
        if (typeof n === "string") return { ok: false, text: n };
        if (n.usage) {
          const u = n.usage;
          await this.recordUsage(
            { at: now, surface: "routine", by: u.model, ok: u.ok, ms: u.ms, input: u.input, cached: 0, written: 0, output: u.output, searches: 0, tools: [], ask: `look around: ${r.name}`.slice(0, 80), who: person },
            dayOf(now, timeZone),
          ).catch((e) => console.warn("look around not counted:", e instanceof Error ? e.message : String(e)));
        }
        // No longer in the family while it looked: what it remembered of them goes too, as forgetting them took the rest.
        if (!reachNow(r.grants, await this.people.personView(person).catch(() => null))) {
          await this.noticed.forget(person);
          return { ok: false, text: "whoever made it is no longer in the family" };
        }
        if (n.failed) return { ok: false, text: n.detail };
        return { ok: true, text: n.text, detail: n.detail, proposals: n.proposals.map(cardOf) };
      },
      // Meetings emailed to its maker (lib/meetings.ts): as far as they may reach now, both mail and calendar; its reading counted in their usage.
      meetings: async (r, now) => {
        const person = personOfWho(r.createdBy);
        const grants = reachNow(r.grants, await this.people.personView(person).catch(() => null));
        if (!grants) return { ok: false, text: "whoever made it is no longer in the family" };
        if (!allows(grants, "mail") || !allows(grants, "calendar")) return { ok: false, text: "it needs both mail and the calendar, which its maker may no longer use" };
        const penv = await this.personEnv(env, r.createdBy);
        if (!(await canAsk(penv))) return { ok: false, text: "it needs a ChatGPT plan or an OpenAI key to read the emails" };
        const timeZone = localeOf(env).timeZone;
        const run = await runMeetings(
          {
            env: penv,
            person,
            timeZone,
            seen: this.meetingsSeen,
            ask: (input, instructions) => respondOnce(penv, { model: DEFAULT_ROUTER_MODEL, instructions, input }, AbortSignal.timeout(45_000)),
            signal: AbortSignal.timeout(60_000),
          },
          now,
        );
        if (typeof run === "string") return { ok: false, text: run };
        if (run.usage) {
          const u = run.usage;
          await this.recordUsage(
            { at: now, surface: "routine", by: u.model ?? DEFAULT_ROUTER_MODEL, ok: u.ok, ms: u.ms, input: u.input, cached: 0, written: 0, output: u.output, searches: 0, tools: [], ask: `meetings: ${r.name}`.slice(0, 80), who: person },
            dayOf(now, timeZone),
          ).catch((e) => console.warn("meetings not counted:", e instanceof Error ? e.message : String(e)));
        }
        return { ok: true, text: meetingsSaid(run, timeZone) };
      },
      // A pinned Mac command (lib/mac-pins.ts): by code, as pinned, to that Mac of its maker's, while they may still use it.
      command: async (r, now) =>
        runPin(r, now, {
          reach: async () => reachNow(r.grants, await this.people.personView(personOfWho(r.createdBy)).catch(() => null)),
          pins: this.macPins,
          macs: (person) => computersOf(env, person),
          ask: (who, req) => this.computerAsk(personOfWho(r.createdBy), who, req),
        }),
      // A chore, a check-in or medicine: passed on to whoever's turn it is.
      relay: async (r, to) => {
        if (r.action.kind !== "relay") return "not a routine that passes things on";
        const from = personOfWho(r.createdBy);
        const fromName = (await this.people.personView(from).catch(() => null))?.name ?? "Someone at home";
        const home = (await this.people.familyPeople()).find((p) => p.person === to.person)?.presence;
        const made = await this.relays.create({
          kind: r.action.relay,
          from,
          fromName,
          to: [{ person: to.person, name: to.name, ...(home ? { home } : {}) }],
          text: r.action.text,
          ...(r.action.points ? { points: r.action.points } : {}),
          ...(r.action.escalate ? { escalate: true } : {}),
          ...(r.action.answerMin ? { answerMin: r.action.answerMin } : {}),
          routine: r.id,
        });
        return typeof made === "string" ? made : null;
      },
    };
  }

  /** Point the one alarm at whatever is due first: an approved call, a routine, a job, a relay or a held alert. */
  private async rearm(): Promise<void> {
    // On standby nothing wakes: what is due stays due, for whenever this Jarvis is the one again.
    if (this.env.JARVIS_STANDBY === "1") return void (await this.ctx.storage.deleteAlarm());
    const held = [...(await this.ctx.storage.list<{ until: number }>({ prefix: HELD })).values()].map((h) => h.until);
    // Watched only with Home Assistant to watch: without it, the setting wakes nothing.
    const houseEnv = await this.localEnv();
    const mode = haConfig(houseEnv) ? modeOf(houseEnv.HOUSE_WATCH) : "off";
    const wakes = [...(await Promise.all([this.proposals.nextWake(), this.scheduler.nextWake(), this.jobs.nextWake(), this.relays.nextWake(), this.panels.nextWake(), this.house.nextWake(mode, Date.now())])), ...held].filter(
      (t): t is number => t !== null,
    );
    // Facebook replies' own durable wake: null unless on and every part verified. Its failure is never the other wakes'.
    const fb = this.repliesWake(houseEnv);
    if (fb !== null) wakes.push(fb);
    // The owner's one armed Facebook observation, if any: null unless armed. Its failure is never the other wakes'.
    const seen = this.observeWake();
    if (seen !== null) wakes.push(seen);
    if (this.going) wakes.push(Date.now() + BEAT_MS);
    const at = wakes.length ? Math.min(...wakes) : null;
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  /**
   * Work the alarm started and does not wait for. waitUntil and the beat
   * (rearm) keep the object while it runs; when it ends, the alarm is set for
   * whatever that made due.
   */
  private goesOn(work: Promise<void>): void {
    this.going += 1;
    this.ctx.waitUntil(
      work.catch(() => {}).then(() => {
        this.going -= 1;
        return this.rearm();
      }),
    );
  }

  /**
   * Facebook replies for the owner (lib/facebook-replies-runtime.ts), built for one use: the production contracts,
   * fresh browser deps for every read and every send, the tool-less drafter (respondOnce: an instruction and an input,
   * no tools), the owner's handled ledger read from the host, and runs told to the owner in fixed words. Building it
   * asks nothing of the browser or a model.
   */
  private facebookReplies(env: Env): RepliesRuntime {
    const base = env.BROWSER_URL || null;
    return productionReplies({
      sql: this.ctx.storage.sql,
      clock: Date.now,
      handled: async () => new Set((await this.host.handledList(OWNER)).map((e) => e.id)),
      readBrowser: base ? () => browserDeps(base, READ_MS) : null,
      sendBrowser: base ? () => browserDeps(base, SEND_MS) : null,
      ask: async (instructions, input) => (await respondOnce(env, { model: DEFAULT_ROUTER_MODEL, instructions, input }, AbortSignal.timeout(45_000))).text,
      askable: () => canAsk(env),
      report: async (r) => {
        const alert = makeAlert({ title: "Facebook replies", text: repliesSaid(r) }, "routine", Date.now(), OWNER);
        if (alert) await deliver(env, this, alert);
      },
    });
  }

  /** Its next wake, or null: never configured, off, or a part missing. A failure here is null, never the alarm's. */
  private repliesWake(env: Env): number | null {
    try {
      return this.facebookReplies(env).wake();
    } catch (e) {
      console.warn("facebook replies wake:", e instanceof Error ? e.name : "error");
      return null;
    }
  }

  /** One run, started only when its own wake is due; the alarm does not wait for it (goesOn). */
  private async repliesTick(): Promise<void> {
    const r = this.facebookReplies(await this.localEnv());
    const at = r.wake();
    if (at === null || at > Date.now()) return;
    this.goesOn(r.tick().then(() => undefined));
  }

  /**
   * The owner's one-shot, no-send Facebook observation (lib/facebook-observe.ts): reading and, for its one candidate,
   * following that notice's link in the same tab. No model, sender, ledger or replies config.
   */
  private observer(env: Env): FacebookObserve {
    const base = env.BROWSER_URL || null;
    return facebookObserve({ sql: this.ctx.storage.sql, clock: Date.now, browser: base ? () => browserDeps(base, READ_MS) : null });
  }

  /** Its wake, or null: never armed, done or cancelled. Asks no browser; a failure here is null, never the alarm's. */
  private observeWake(): number | null {
    try {
      return facebookObserve({ sql: this.ctx.storage.sql, clock: Date.now, browser: null }).wake();
    } catch (e) {
      console.warn("facebook observe wake:", e instanceof Error ? e.name : "error");
      return null;
    }
  }

  /** The one run, started only when due; the alarm does not wait for it (goesOn). Its row is taken before it is started. */
  private async observeTick(): Promise<void> {
    const at = this.observeWake();
    if (at === null || at > Date.now()) return;
    this.goesOn(this.observer(await this.localEnv()).tick().then(() => undefined));
  }

  /** The owner's Facebook replies status (routes/facebook-replies.ts), with the observation's: null for anyone else. */
  async facebookRepliesStatus(person: string): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    const env = await this.localEnv();
    return { ...this.facebookReplies(env).status(), observe: this.observer(env).status() };
  }

  /** Arm the one observation of one post the front tab is on; then the alarm is pointed again. */
  async facebookObserveArm(person: string, input: { postId: unknown }): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    const r = await this.observer(await this.localEnv()).arm({ postId: input.postId });
    if (r.ok) await this.rearm();
    return r;
  }

  /** Cancelled, always; the alarm pointed again. */
  async facebookObserveCancel(person: string): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    const r = this.observer(await this.localEnv()).cancel();
    await this.rearm();
    return r;
  }

  /** The no-send preflight: one read-only probe and listing, nothing drafted, claimed, typed, pressed or scheduled. */
  async facebookRepliesPreflight(person: string): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    return this.facebookReplies(await this.localEnv()).preflight();
  }

  /**
   * The owner's one-post profile-card diagnostic: one read-only reading, its page ID and post key lookups only. No
   * config read or written, no schedule, claim, draft, sender or rearm. Evidence only, granting nothing.
   */
  async facebookRepliesProfileCard(person: string, input: { pageId: unknown; postId: unknown }): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    return { ...(await this.facebookReplies(await this.localEnv()).profileCard(input)) };
  }

  /** Turned on only when every real contract is there and proves itself now; then the alarm is pointed again. */
  async facebookRepliesEnable(person: string, input: { pageId: unknown; postIds: unknown }): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    const r = await this.facebookReplies(await this.localEnv()).enable(input);
    if (r.ok) await this.rearm();
    return r;
  }

  /** Turned off, always; the alarm pointed again, so it has no wake. */
  async facebookRepliesDisable(person: string): Promise<Record<string, unknown> | null> {
    if (person !== OWNER) return null;
    const r = this.facebookReplies(await this.localEnv()).disable();
    await this.rearm();
    return r;
  }

  async alarm() {
    // An alarm set before standby began: let it pass, and set no other (types.ts JARVIS_STANDBY).
    if (this.env.JARVIS_STANDBY === "1") return;
    // Each catches per item, so this only throws on a storage failure — and then
    // the runtime retries, which is what is wanted.
    // Approved calls beside the rest: someone is waiting on them, and a car waking holds up nothing due now.
    // What comes due while a call is still being made waits for it.
    const done = await Promise.allSettled([
      this.laterDeps().then((later) => this.proposals.tick({ carryOut: (p, grants) => this.makeApproved(p, grants), later })),
      (async () => {
        // Started, not waited for (goesOn): a routine's question, and a job's step on the ChatGPT plan or with Hermes,
        // take minutes, and a reminder, the house or a relay due meanwhile must not wait for them.
        const asks: Promise<void>[] = [];
        await this.scheduler.tick(Date.now(), asks);
        for (const work of [...asks, ...(await this.jobs.begin())]) this.goesOn(work);
        await this.relays.tick();
        // Facebook replies (lib/facebook-replies-runtime.ts): only when its own wake is due, not waited for (a send and
        // its reload take a minute), and its failure is its own, logged, never the alarm's.
        await this.repliesTick().catch((e) => console.warn("facebook replies:", e instanceof Error ? e.name : "error"));
        // The owner's one armed Facebook observation (lib/facebook-observe.ts): the same, once.
        await this.observeTick().catch((e) => console.warn("facebook observe:", e instanceof Error ? e.name : "error"));
        // The house (lib/house.ts): its failure is its own, logged, never the alarm's.
        await this.houseDeps().then((d) => this.house.tick(d, Date.now())).then((what) => {
          if (what !== "not due" && what !== "off" && what !== "quiet") console.log(`house: ${what}`);
        }, (e) => console.warn("house:", e instanceof Error ? e.message : String(e)));
        await this.releaseHeld();
        // Last, and a couple a run: what this alarm has left of its budget is the panels' (lib/panels.ts).
        await this.panels.refresh(await this.panelDeps());
      })(),
    ]);
    for (const d of done) if (d.status === "rejected") throw d.reason;
    await this.rearm();
  }

  /**
   * Watching the house (lib/house.ts): judged as the first person, with the house and little else, no screen and
   * never Hermes (askForRoutine); what is worth it told to the household's admins.
   */
  private async houseDeps(): Promise<HouseDeps> {
    const env = await this.localEnv();
    const ha = haConfig(env);
    const timeZone = localeOf(env).timeZone;
    const now = Date.now();
    return {
      mode: ha ? modeOf(env.HOUSE_WATCH) : "off",
      timeZone,
      day: dayOf(now, timeZone),
      render: ha ? (t) => renderTemplate(ha, t) : null,
      judge: async (input) =>
        // The house only: what it says goes to every admin, so never anyone's own memory or calendar. And no house tool
        // at all, not even one that reads by its name (a Home Assistant script can be called get_…): only a camera's look.
        // What it proposes doing is decided by code (lib/house.ts weighAct).
        askForRoutine(await this.personEnv(env, OWNER), `${HOUSE_INSTRUCTIONS}\n\n${input}`, ["ask", "home"], {
          name: "Watching the house",
          action: { kind: "ask", prompt: "", notify: "if-important" },
        }, (t) => t.name === "look_at_camera"),
      fresh: async (entity) => {
        if (!ha) throw new Error("Home Assistant is not set up");
        return parseThings(await renderTemplate(ha, checkTemplate(entity)));
      },
      // Filed as the first person's card: done at once only if they allow that kind and it had its evidence (lib/proposals.ts).
      act: async (a, w, name) => {
        const args = { service: a.service, entity_id: a.entity, name, when: w.alone ? w.when : "ask" };
        const base = houseDo.propose?.(args, env);
        if (!base) return "it is not something Jarvis does in the house";
        // One that still waits for the same thing is that card again: a question is never held back for days, as a
        // brief's dismissed card is (no about), and lasts half an hour.
        const open = (await this.proposals.list(OWNER, Date.now())).find((p) => p.state === "pending" && p.action.tool === houseDo.name && p.action.args.entity_id === a.entity && p.action.args.service === a.service);
        if (open) return { card: cardOf(open) };
        const weighed = { ...base, until: Date.now() + QUESTION_MS };
        // Its why is the sensors' facts, never the model's words (lib/house.ts parseJudgment).
        const why = (w.alone ? w.evidence : `asked by Jarvis watching the house`).slice(0, 120);
        const p = await this.proposals.add({ who: OWNER, person: OWNER, from: { kind: "suggestion", id: `house:${Date.now()}:${a.entity}`, title: why }, action: { tool: houseDo.name, args }, weighed, grants: ["ask", "home"] }, Date.now());
        if (typeof p === "string") return p;
        // Allowed for that thing: done now, house_do checking its evidence again as it does it, and only then said.
        if (p.state === "running" && p.by === "standing") {
          const out = await this.makeApproved(p, p.grants);
          await this.proposals.finish(OWNER, p.id, out, Date.now());
          return { done: out.ok, text: out.text };
        }
        return { card: cardOf(p) };
      },
      tell: async (text, cards = []) => {
        // The admins, and the first person always: the questions are their cards, so theirs carries them.
        const admins = (await this.people.familyPeople()).filter((p) => p.role === "admin").map((p) => p.person);
        for (const person of [...new Set([OWNER, ...admins])]) {
          const mine = person === OWNER;
          const words = !mine && cards.length ? `${text}\nThe question waits for the first person, in their Jarvis.` : text;
          const made = makeAlert({ title: "The house", text: words }, "routine", Date.now(), person);
          if (made) await deliver(env, this, { ...made, ...(mine && cards.length ? { proposals: cards } : {}) });
        }
      },
    };
  }

  /** Putting errands for later to their person (lib/later.ts, Proposals.tick), each as that person. */
  private async laterDeps(): Promise<LaterDeps> {
    const env = await this.localEnv();
    const ha = haConfig(env);
    const timeZone = localeOf(env).timeZone;
    const view = (person: string) => this.people.personView(person).catch(() => null);
    return {
      timeZone,
      eventOf: async (person, id) => eventById(await this.personEnv(env, person), id, timeZone, AbortSignal.timeout(10_000)),
      presenceOf: async (person) => (await view(person))?.prefs.presence ?? null,
      renderTemplate: ha ? (template) => renderTemplate(ha, template) : null,
      reach: async (p) => reachNow(p.grants, await view(p.person)),
      check: async (p) => notAsShown(await this.personEnv(env, p.who), p),
      announce: (p) => {
        const when = p.release ? `${whenSaid(p.release, timeZone)}: ` : "";
        // As long as its card: held for quiet hours past that, it is not sent at all (lib/alerts.ts).
        const made = makeAlert({ title: "Ready now", text: `${when}${p.says}\n\n${p.why}. It waits for your OK in Jarvis.`, expiresAt: p.expires }, p.from.kind === "job" ? "job" : "routine", Date.now(), p.person)!;
        return deliver(env, this, { ...made, proposals: [cardOf(p)] });
      },
    };
  }

  /** An approved call (lib/proposals.ts tick). A build that did not start: its job hears why now, not when its wait is up (lib/mac-build.ts). */
  private async makeApproved(p: Proposal, grants: readonly Grant[]): Promise<{ ok: boolean; text: string }> {
    const out = await this.madeApproved(p, grants);
    if (p.action.tool === macBuildStart.name && !out.ok && (await this.jobs.macEnd(String(p.action.args.job), `its card was tapped, but: ${out.text}`))) await this.rearm();
    return out;
  }

  /** Made as its person, with no more than its tap allowed and they may reach now. */
  private async madeApproved(p: Proposal, grants: readonly Grant[]): Promise<{ ok: boolean; text: string }> {
    const view = await this.people.personView(p.person).catch(() => null);
    const reach = reachNow(grants, view);
    if (!reach) return { ok: false, text: "Whoever it was for is no longer in the family." };
    if (lacks(p.action.tool, view?.scopes)) return { ok: false, text: LACKS };
    return carryOut(await this.personEnv(await this.localEnv(), p.who), p, reach);
  }

  /** What keeping panels fresh with Home closed needs (lib/panels.ts refresh). */
  private async panelDeps(): Promise<PanelRefreshDeps> {
    const env = await this.localEnv();
    const view = (person: string) => this.people.personView(person).catch(() => null);
    return {
      paused: async () => !(await canAsk(env)),
      may: async (person) => {
        const v = await view(person);
        return !!v?.scopes && allows(v.scopes, "screen");
      },
      // As them, with what they may reach, less the house (no MCP to discover on an alarm), Hermes and the browser.
      look: async (person, text) => {
        const v = await view(person);
        const grants = narrow(v?.scopes ?? [], SCOPES.filter((s) => s !== "home" && s !== "hermes" && s !== "browser" && s !== "workshop" && s !== "computer"));
        return lookUp(await this.personEnv(env, person), text, grants, AbortSignal.timeout(90_000));
      },
    };
  }

  /* ---------- the family's messages (lib/relays.ts, lib/chat.ts) ------------------- */

  private async relayDeps(): Promise<RelayDeps> {
    const env = await this.localEnv();
    const ha = haConfig(env);
    return {
      deliver: (alert) => deliver(env, this, alert),
      // Home, by their Home Assistant person; unknown without the house.
      isHome: async (entity) => {
        if (!ha || !/^(person|device_tracker)\.[a-z0-9_]+$/.test(entity)) return null;
        return truthy(await renderTemplate(ha, `{{ is_state('${entity}', 'home') }}`));
      },
      post: async (between, msg) => void (await this.chat.post(dmId(between[0], between[1]), msg)),
      markPosted: (between, id, note) => this.chat.markRelay(dmId(between[0], between[1]), id, note),
      timeZone: localeOf(env).timeZone,
      answerMin: Number(env.RELAY_ANSWER_MIN) || undefined,
      award: async (person, points) => {
        const tally = (await this.ctx.storage.get<Record<string, number>>(POINTS)) ?? {};
        await this.ctx.storage.put(POINTS, { ...tally, [person]: (tally[person] ?? 0) + points });
      },
      // A check-in nobody answered is for the family: not a guest or a helper.
      family: async () => (await this.people.familyPeople()).filter((p) => p.role !== "guest").map((p) => p.person),
      quietUntil: (person) => this.quietUntil(person),
    };
  }

  /**
   * Pass something on: `to` is a family member's name ("Aisyah", or just
   * her first name) or "everyone". Returns what was made, or why not.
   */
  async relayCreate(input: {
    kind: RelayKind;
    from: string;
    fromName: string;
    to: string;
    text: string;
    after?: number;
    whenHome?: boolean;
    answerMin?: number;
  }): Promise<{ relays: Relay[]; noHome: string[] } | string> {
    const family = await this.people.familyPeople();
    if (!family.some((p) => p.person === input.from)) return "only a member of the family can pass things on";
    const want = input.to.trim().toLowerCase();
    const others = family.filter((p) => p.person !== input.from);
    // Everyone is everyone who takes part in messages: a guest cannot answer, so is never waited for.
    const to = ["everyone", "everybody", "all", "the family"].includes(want)
      ? others.filter((p) => p.chat)
      : others.filter((p) => p.name.toLowerCase() === want || p.name.toLowerCase().split(/\s+/)[0] === want).slice(0, 1);
    if (!to.length) return `nobody in the family is called "${input.to}". The family: ${others.map((p) => p.name).join(", ") || "only you so far"}`;
    const mute = to.find((p) => !p.chat);
    if (mute && input.kind !== "tell") return `${mute.name} cannot answer messages here (they are a guest), so cannot be reminded or asked; tell them instead`;
    const made = await this.relays.create(
      { ...input, to: to.map((p) => ({ person: p.person, name: p.name, ...(p.presence ? { home: p.presence } : {}) })) },
      Date.now(),
    );
    await this.rearm();
    if (typeof made === "string") return made;
    // Asked for "when home", but without their Home Assistant person: it goes by the time alone.
    const noHome = input.whenHome ? to.filter((p) => !p.presence).map((p) => p.name) : [];
    return { relays: made, noHome };
  }

  async relayAnswer(id: string, by: string, a: { status: "done" | "declined" | "answered"; answer?: string }) {
    const r = await this.relays.answer(id, by, a);
    await this.rearm();
    return r;
  }

  async relayCancel(id: string, by: string) {
    const r = await this.relays.cancel(id, by);
    await this.rearm();
    return r;
  }

  relaysFor(person: string) {
    return this.relays.forPerson(person);
  }

  relaysAwaiting(person: string) {
    return this.relays.awaiting(person);
  }

  chatPost(convo: string, msg: Omit<ChatMessage, "id" | "at">) {
    return this.chat.post(convo, msg);
  }

  chatMessages(convo: string, since = 0) {
    return this.chat.messages(convo, since);
  }

  chatConvos(person: string, family: { id: string; name: string }[]) {
    return this.chat.convos(person, family);
  }

  chatSeen(person: string, convo: string, at: number) {
    return this.chat.seen(person, convo, at);
  }

  familyPeople() {
    return this.people.familyPeople();
  }

  /* ---------- sign-ins a person saved for the browser (lib/vault.ts) ---------------- */

  vaultAll(person: string) {
    return new Vault(this.ctx.storage).all(person);
  }

  vaultList(person: string) {
    return new Vault(this.ctx.storage).list(person);
  }

  vaultSave(person: string, login: Pick<SavedLogin, "origin" | "user" | "sealed">) {
    return new Vault(this.ctx.storage).save(person, login);
  }

  vaultRemove(person: string, id: string) {
    return new Vault(this.ctx.storage).remove(person, id);
  }

  vaultAloneSites(person: string) {
    return new Vault(this.ctx.storage).aloneSites(person);
  }

  vaultAloneAdd(person: string, site: string) {
    return new Vault(this.ctx.storage).aloneAdd(person, site);
  }

  vaultAloneRemove(person: string, site: string) {
    return new Vault(this.ctx.storage).aloneRemove(person, site);
  }

  /* ---------- a person's places, where their phone says they arrived or left (lib/spots.ts) ---------------- */

  spotsList(person: string) {
    return new Spots(this.ctx.storage).list(person);
  }

  spotSave(person: string, input: { name?: unknown; lat?: unknown; lng?: unknown; radius?: unknown }) {
    return new Spots(this.ctx.storage).save(person, input);
  }

  spotRemove(person: string, slug: string) {
    return new Spots(this.ctx.storage).remove(person, slug);
  }

  /* ---------- moving a whole Jarvis to another place (lib/move.ts) ---------------- */

  moveOut(after?: string) {
    return new Move(this.ctx.storage).page(after);
  }

  moveIn(entries: [string, unknown][]) {
    return new Move(this.ctx.storage).put(entries);
  }

  moveRead(keys: string[]) {
    return new Move(this.ctx.storage).read(keys);
  }

  moveHolds() {
    return new Move(this.ctx.storage).holdsAnything();
  }

  async moveClear() {
    await this.ctx.storage.deleteAlarm();
    await new Move(this.ctx.storage).clear();
  }

  // Everything is in, under the classes above that had already read what was here:
  // the object ends itself so the next call starts from what was moved, and the
  // alarm set first wakes it to find what is due.
  async moveSettle() {
    await this.ctx.storage.setAlarm(Date.now() + 1000);
    await this.ctx.storage.sync();
    setTimeout(() => this.ctx.abort("a move has replaced what this object had read"), 50);
  }

  /* ---------- panels on a person's Home tab (lib/panels.ts) ---------------------- */

  panelsOf(person: string) {
    return this.panels.list(person);
  }

  // A tile kept fresh with Home closed wakes the alarm (lib/panels.ts refresh).
  async panelSet(person: string, title: string, items: PanelItem[], mode: "add" | "replace") {
    const p = await this.panels.set(person, title, items, mode);
    await this.rearm();
    return p;
  }

  async panelRemove(person: string, title: string, item: string | null) {
    const left = await this.panels.remove(person, title, item);
    await this.rearm();
    return left;
  }

  panelOrder(person: string, ids: string[]) {
    return this.panels.order(person, ids);
  }

  panelOrderThings(person: string, panelId: string, keys: string[]) {
    return this.panels.orderThings(person, panelId, keys);
  }

  panelAddNote(person: string, panelId: string, text: string) {
    return this.panels.addNote(person, panelId, text);
  }

  panelTick(person: string, panelId: string, key: string) {
    return this.panels.tick(person, panelId, key);
  }

  panelClearTicked(person: string, panelId: string) {
    return this.panels.clearTicked(person, panelId);
  }

  panelReading(person: string, tile: string) {
    return this.panels.reading(person, tile);
  }

  panelClaimReading(person: string, tile: string, every: number, now: number) {
    return this.panels.claimReading(person, tile, every, now);
  }

  panelKeepReading(person: string, tile: string, reading: Reading | null) {
    return this.panels.keepReading(person, tile, reading);
  }

  /* ---------- each person's conversation with Jarvis (lib/conversation.ts) ------- */

  /* ---------- pictures Jarvis made (lib/images.ts) ---------------------------------- */

  imagePut(person: string, img: Pick<StoredImage, "mime" | "data" | "prompt">, now: number) {
    return this.images.put(person, img, now);
  }

  imageGet(person: string, id: string, now: number) {
    return this.images.get(person, id, now);
  }

  pagePut(person: string, page: Pick<StoredPage, "title" | "subtitle" | "sections">, now: number) {
    return this.pages.put(person, page, now);
  }

  pageMine(person: string, id: string, now: number) {
    return this.pages.mine(person, id, now);
  }

  pageView(person: string, id: string, now: number) {
    return this.pages.viewToken(person, id, now);
  }

  pageShare(person: string, id: string, now: number) {
    return this.pages.share(person, id, now);
  }

  pageUnshare(person: string, id: string, now: number) {
    return this.pages.unshare(person, id, now);
  }

  pageOpen(id: string, token: string, now: number) {
    return this.pages.open(id, token, now);
  }

  async specialtyForget(person: string, which: string) {
    const was = await this.specialties.of(person);
    const gone = await this.specialties.forget(person, which);
    if (gone) {
      const left = new Set((await this.specialties.of(person)).map((s) => s.id));
      for (const s of was) if (!left.has(s.id)) await this.ways.forget(person, s.id);
      return true;
    }
    // One put away (lib/curator.ts): forgotten from there.
    const away = await this.curator.drop(person, which);
    if (away) await this.ways.forget(person, away);
    return !!away;
  }

  memoryPairs(put: readonly { id: string; hash: string; v: string }[], ids: readonly string[], book: string) {
    return this.trueNow.pairs(put, ids, book);
  }

  trueKept(book: string) {
    return this.trueNow.kept(book);
  }

  trueKeep(book: string, what: string) {
    return this.trueNow.keep(book, what);
  }

  specialtiesAll(person: string) {
    return this.ways.all(person);
  }

  specialtyWhole(person: string, id: string) {
    return this.ways.whole(person, id);
  }

  specialtyKeep(person: string, input: MoreInput, source: Source, mayFiles: boolean, now: number, meta?: Meta) {
    return this.ways.save(person, input, source, mayFiles, now, meta);
  }

  /* ---------- A specialty shared in the family (lib/specialty-share.ts) ---------- */

  /** One of theirs offered to each of `to`, each told in a quiet row in Chat: its record, or why not. */
  async specialtyShare(person: string, name: string, id: string, to: readonly string[], now: number) {
    const s = await this.shares.offer(person, name, id, to, now);
    if (typeof s === "string") return s;
    for (const p of to.filter((x) => x !== person)) {
      await this.conversationAdd(p, [learnedSaid(`${name || "Someone in the family"} shared a specialty with you: “${s.name}”. Read it in Memory → Specialties, and keep it there if you want it.`, now, "Shared with you")], now);
    }
    return s;
  }

  specialtyOffers(person: string, now: number) {
    return this.shares.offers(person, now);
  }

  specialtyOffer(person: string, offerId: string, now: number) {
    return this.shares.read(person, offerId, now);
  }

  specialtyOfferKeep(person: string, offerId: string, mayFiles: boolean, now: number) {
    return this.shares.keep(person, offerId, mayFiles, now);
  }

  specialtyOfferDecline(person: string, offerId: string) {
    return this.shares.decline(person, offerId);
  }

  specialtyPutBack(person: string, id: string, at: number, now: number) {
    return this.ways.putBack(person, id, at, now);
  }

  /** As one was before the first suggestion of Jarvis's for it was kept, to put back. */
  specialtyFirst(person: string, id: string) {
    return this.ways.first(person, id);
  }

  /* ---------- A change Jarvis suggests to a way, kept by its person's tap (lib/specialty-drafts.ts) ---------- */

  specialtyDrafts(person: string, now: number) {
    return this.drafts.list(person, now);
  }

  specialtyDraftRead(person: string, id: string, now: number) {
    return this.drafts.read(person, id, now);
  }

  specialtyDraftKeep(person: string, id: string, baseHash: string, draftHash: string, mayComputer: boolean, now: number) {
    return this.drafts.keep(person, id, baseHash, draftHash, mayComputer, now);
  }

  specialtyDraftDrop(person: string, id: string) {
    return this.drafts.drop(person, id);
  }

  /** Those put away, unused (lib/curator.ts): Memory → Specialties → Archived. */
  specialtiesArchived(person: string) {
    return this.curator.archived(person);
  }

  /** One put away, back. */
  specialtyUnarchive(person: string, id: string, now: number) {
    return this.curator.putBack(person, id, now);
  }

  /**
   * One read whole in chat (tools/specialties.ts specialty_read), by its name, or one of its files by its name: as a job
   * reads one, and marked used. `alone`: nobody's own question, so never one Jarvis learned by itself. Null when none is called that.
   */
  async specialtyRead(person: string, name: string, file: string, alone: boolean, now: number): Promise<string | null> {
    const want = nameOf(name);
    const s = want ? (await this.specialties.of(person)).find((x) => nameOf(x.name) === want) : undefined;
    const w = s ? await this.ways.whole(person, s.id) : null;
    if (!w || (alone && w.more.source === "self")) return null;
    await this.curator.used(person, w.specialty.id, now);
    let text = wholeWay(w.specialty, w.more);
    if (file) {
      const f = w.more.files.find((x) => x.name === file) ?? w.more.files.find((x) => x.name.toLowerCase() === file.toLowerCase());
      const got = f ? await this.ways.file(person, w.specialty.id, f.n) : null;
      if (!got) return `“${w.specialty.name}” has no file called “${file}”.`;
      const words = textIn(got.bytes);
      if (words === null) return `${got.name} is not text: only a background job can use it, in the workshop.`;
      text = fileSaid(w.more, got.name, words);
    }
    // One Jarvis learned, quoted: the turn that reads it is then read as from outside (lib/router.ts hasQuoted), so the gates
    // for remember, the Mac and Hermes hold, as they do when it is given to a question.
    return w.more.source === "self" ? asQuotedData("a way Jarvis learned", text, "JARVIS ITSELF, FROM EARLIER WORK THE USER HAS NOT APPROVED") : text;
  }

  specialtyFile(person: string, id: string, n: number) {
    return this.ways.file(person, id, n);
  }

  specialtyExport(person: string, id: string) {
    return this.ways.exported(person, id);
  }

  /** The one whose whole name is in one of `texts`, for a job to use (tools/jobs.ts). */
  specialtyNamed(person: string, texts: readonly string[]) {
    return this.specialties.named(person, texts);
  }

  /** What a job used, as it stands now; null when it used none, or that is kept no more. */
  private async usedBy(person: string, j: Job): Promise<Specialty | null> {
    return j.using ? ((await this.specialties.of(person)).find((s) => s.id === j.using!.id) ?? null) : null;
  }

  /* ---------- Jarvis learning by itself (lib/learning.ts) ------------------------ */

  /** A job, as a look back reads it: what it was asked, its checklist, what its person told it, what it ran and found. */
  private jobRead(j: Job): JobRead {
    return {
      title: j.title,
      task: j.task,
      todo: (j.todo ?? []).map((t) => `${t.text} (${t.state})`),
      told: (j.told ?? []).filter((t) => !t.by && !t.to && !t.card).map((t) => t.text),
      ran: (j.ran ?? []).filter((r) => !r.by).slice(-20).map((r) => `${r.cmd}${r.code ? ` (exit ${r.code})` : ""}`),
      result: j.result ?? j.summary ?? j.error ?? "",
      failed: j.status !== "done",
    };
  }

  /**
   * A job just delivered, looked back on by itself when it is worth it, as
   * Hermes looks back after many rounds of tools: one long enough, one its
   * person corrected as it worked, one that used a specialty, or one like it
   * that failed lately. Jarvis's own jobs, for one who may keep their memory.
   */
  private async learnFromJob(id: string): Promise<void> {
    const j = await this.jobs.get(id);
    if (!j || j.engine !== "jarvis" || !allows(j.grants, "memory.write")) return;
    const person = personOfWho(j.createdBy);
    const now = Date.now();
    const read = this.jobRead(j);
    // A routine's job runs the same each time, with nobody there: looked back on only when its person put it right.
    if (j.routine && !read.told.length) return;
    const failedBefore = await this.episodes.failedLike(person, j.title || j.task, now - FAILED_MS, now);
    if ((j.steps ?? 0) < SPECIALTY_EVERY && !read.told.length && !j.using && !failedBefore) return;
    if (await this.mayLearn(person, now)) await this.learnLater(person, { job: read });
  }

  /** A turn of theirs that used tools (lib/router.ts record): kept to be read, and a look back begun once enough rounds have gone by. */
  async learnNote(person: string, turn: LearnedTurn, rounds: number, remembered: boolean, now: number) {
    if ((await this.learning.note(person, turn, rounds, remembered, now)) && (await this.mayLearn(person, now))) await this.learnLater(person, {});
  }

  /**
   * "Learn this" (tools/specialties.ts learn_now): a look back now, with what the turn asking did so far (`turn`, noted
   * first, so the tools it just used are read) and the job of theirs that just ended if one did. "learning", or why not.
   */
  async learnNow(person: string, hint: { text: string; theirs: boolean } | null, turn: LearnedTurn | null, now: number): Promise<string> {
    const why = await this.learning.mayBegin(person, dayOf(now, localeOf(await this.localEnv()).timeZone), now);
    if (why) return why;
    if (turn) await this.learning.note(person, turn, 0, false, now);
    const last = (await this.jobs.list())
      .filter((j) => personOfWho(j.createdBy) === person && j.engine === "jarvis" && j.finishedAt && now - j.finishedAt < ASKED_MS)
      .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
    await this.learnLater(person, { ...(hint ? { hint } : {}), ...(last ? { job: this.jobRead(last) } : {}) });
    return "learning";
  }

  /**
   * Whether a look back could run for them now: one whose memory Jarvis may read and keep, with none going, today's
   * not used up, and none just parked or failed (Learning.mayBegin). Asked before one is prepared, so a guest's every
   * message, or every message while one waits, costs no more than this.
   */
  private async mayLearn(person: string, now: number): Promise<boolean> {
    const scopes = (await this.people.personView(person).catch(() => null))?.scopes ?? [];
    if (!allows(scopes, "memory.read") || !allows(scopes, "memory.write")) return false;
    return !(await this.learning.mayBegin(person, dayOf(now, localeOf(await this.localEnv()).timeZone), now));
  }

  /** A look back for one person, off the alarm as a routine's question is, and the object kept awake for it. */
  private async learnLater(person: string, cause: Cause): Promise<void> {
    this.goesOn(
      this.learnDeps(person).then(
        (d) => learnFor(d, person, cause, Date.now()).then(() => undefined),
        (e) => console.warn("learning:", e instanceof Error ? e.message : String(e)),
      ),
    );
    await this.rearm();
  }

  /** What a look back needs of the object, for one person: their environment, what they may reach now, their chat and ways. */
  private async learnDeps(person: string): Promise<LearnDeps> {
    const env = await this.localEnv();
    const view = await this.people.personView(person).catch(() => null);
    const timeZone = localeOf(env).timeZone;
    const tools = toolAvailability(env);
    const scoped = new Set<string>(NEVER_NAMED_SCOPES);
    const held = new Set<string>(HELD_SCOPES);
    return {
      learning: this.learning,
      env: await this.personEnv(env, person),
      grants: view?.scopes ?? null,
      name: view?.name ?? "",
      timeZone,
      rows: async (since) => this.conversation.since(person, since, Date.now()),
      ways: async () => (await this.ways.all(person)).map((w) => ({ id: w.id, name: w.name, when: w.when, self: w.source === "self" })),
      whole: async (id) => {
        const w = await this.ways.whole(person, id);
        return w ? { text: wayText(w.specialty, w.more), when: w.specialty.when, steps: w.specialty.steps, notes: w.more.text ?? "", base: await baseOf(w) } : null;
      },
      like: async (words) => (await this.specialties.match(person, words))?.id ?? null,
      saveWay: async (w) => {
        // Changed by its id: what it had and the review left out (null) stays, rather than being erased.
        const had = w.id ? await this.ways.whole(person, w.id) : null;
        const s = await this.ways.save(person, { ...(w.id ? { id: w.id } : {}), name: w.name, when: w.when, steps: w.steps, why: w.why ?? had?.specialty.why ?? "", text: w.notes ?? had?.more.text ?? "" }, "self", false, Date.now());
        return typeof s === "string" ? null : s.name;
      },
      // Held for its person to keep in Memory → Specialties, given to nothing until then (lib/specialty-drafts.ts).
      saveDraft: async (d) => (await this.drafts.put(person, { target: d.target, name: d.name, baseHash: d.base, patch: d.patch, held: d.held, flags: d.flags }, Date.now())).name,
      tell: (text) => this.conversationAdd(person, [learnedSaid(text, Date.now())], Date.now()),
      record: (e) => this.recordUsage(e, dayOf(e.at, timeZone)),
      tools: {
        all: new Set([...tools.map((t) => t.name), ...WORKSHOP_TOOLS]),
        never: new Set([...tools.filter((t) => scoped.has(t.scope)).map((t) => t.name), ...NEVER_NAMED_TOOLS, ...WORKSHOP_TOOLS]),
        held: new Set(tools.filter((t) => held.has(t.scope)).map((t) => t.name)),
      },
      most: MAX_SPECIALTIES,
      curate: async () => this.curator.curate(person, new Set((await this.ways.all(person)).filter((w) => w.source === "self").map((w) => w.id)), Date.now()),
    };
  }

  /** What a finished job of theirs could be kept as, for the form (routes/memory.ts): its draft, and the scripts it ran that worked. */
  async specialtyDraft(person: string, id: string, now: number): Promise<{ draft: Learned | null; scripts: string[]; title: string } | null> {
    const j = await this.jobs.get(id);
    if (!j || personOfWho(j.createdBy) !== person || j.engine !== "jarvis" || j.status !== "done") return null;
    const used = await this.usedBy(person, j);
    return { draft: learned(j, { used, failed: await this.episodes.failedLike(person, j.title || j.task, now - FAILED_MS, now), asked: true }), scripts: scriptsOf(j), title: j.title };
  }

  skillsList() {
    return this.skills.list();
  }

  skillsReady() {
    return this.skills.ready();
  }

  skillAdd(input: { name: unknown; url: unknown; when: unknown; later: unknown; keyHeader: unknown; fields: unknown }, now: number) {
    return this.skills.add(input, now);
  }

  skillKey(id: string, key: unknown, now: number, origin?: string) {
    return this.skills.setKey(id, key, now, origin);
  }

  skillRemove(which: string) {
    return this.skills.remove(which);
  }

  skillAsked(input: { skill: string; person: string; about: string; digest: string; unasked?: boolean }, now: number) {
    return this.skills.asked(input, now);
  }

  skillNewAddress(id: string, person: string, reach: unknown, now: number) {
    return this.skills.newAddress(id, person, reach, now);
  }

  skillDropAddress(id: string, now: number) {
    return this.skills.dropAddress(id, now);
  }

  skillReach(id: string, reach: unknown, now: number) {
    return this.skills.setReach(id, reach, now);
  }

  skillByAddress(digest: string) {
    return this.skills.byAddress(digest);
  }

  async skillAnswer(digest: string, body: Record<string, unknown>, now: number) {
    const r = await this.skills.answer(digest, body, now, (person, since) => this.conversation.answeredSince(person, since, now));
    // Held in the same call, so Jarvis's reply cannot be kept between the two and miss it (conversationAdd).
    if ("alert" in r && r.holdUntil) await this.hold(r.alert, r.holdUntil, true);
    return r;
  }

  /* ---------- components: outside systems plugged in (lib/components.ts) ---------------- */

  componentsList(day: string) {
    return this.components.list(day);
  }

  componentAdd(input: { name: unknown; url: unknown; label?: unknown }, by: string, taken: readonly string[], now: number) {
    return this.components.add(input, by, taken, now);
  }

  componentKey(id: string, key: unknown, now: number) {
    return this.components.setKey(id, key, now);
  }

  componentTarget(id: string) {
    return this.components.target(id);
  }

  componentListed(id: string, listed: Listed, now: number) {
    return this.components.listed(id, listed, now);
  }

  componentApprove(id: string, hash: unknown, classes: unknown, owner: boolean, now: number) {
    return this.components.approve(id, hash, classes, owner, now);
  }

  componentClasses(id: string, classes: unknown, owner: boolean, now: number) {
    return this.components.setClasses(id, classes, owner, now);
  }

  componentAlone(id: string, alone: unknown, now: number) {
    return this.components.setAlone(id, alone, now);
  }

  componentShares(id: string, shares: unknown, people: readonly string[], now: number) {
    return this.components.setShares(id, shares, people, now);
  }

  componentEnabled(id: string, enabled: unknown, now: number) {
    return this.components.setEnabled(id, enabled, now);
  }

  componentRename(id: string, name: unknown, now: number) {
    return this.components.rename(id, name, now);
  }

  componentNewAddress(id: string, now: number) {
    return this.components.newAddress(id, now);
  }

  componentDropAddress(id: string, now: number) {
    return this.components.dropAddress(id, now);
  }

  componentRemove(id: string) {
    return this.components.remove(id);
  }

  componentsFor(person: string) {
    return this.components.offeredTo(person);
  }

  // By the household's day, as its usage is counted.
  async componentActs(id: string, tool: string, args: Record<string, unknown>, now: number) {
    return this.components.acts(id, tool, args, dayOf(now, localeOf(await this.localEnv()).timeZone));
  }

  // Told under the component's name: to whose routine or job it was, or to who its report was for.
  async componentDid(id: string, tool: string, args: Record<string, unknown>, ok: boolean, people: readonly string[], now: number) {
    const c = await this.components.stored(id);
    if (!c) return;
    const env = await this.localEnv();
    for (const person of new Set(people)) {
      const alert = didAlert(c, tool, args, ok, now, person);
      if (alert) await deliver(env, this, alert);
    }
  }

  /** Whose reporting address this is (routes/components.ts handleReport), while it is switched on: for its allowance. */
  async componentInbox(digest: string) {
    const c = await this.components.byToken(digest);
    return c ? { id: c.id } : null;
  }

  /** A report at a component's own address (lib/component-reports.ts): "gone" when it is no longer one, "bad" for no report at all. */
  async componentReport(digest: string, body: Record<string, unknown>, now: number) {
    const c = await this.components.byToken(digest);
    if (!c) return "gone" as const;
    return (await takeReport(this.components, c, body, await this.reportDeps(now), now)) ?? ("bad" as const);
  }

  /** What taking a report needs (lib/component-reports.ts), wired as houseDeps is. */
  private async reportDeps(now: number): Promise<ReportDeps> {
    const env = await this.localEnv();
    const view = (person: string) => this.people.personView(person).catch(() => null);
    return {
      day: dayOf(now, localeOf(env).timeZone),
      holds: async (person) => allows((await view(person))?.scopes ?? [], "components"),
      nameOf: async (person) => (await view(person))?.name ?? "",
      fire: async (event, line, only) => {
        if ((await this.scheduler.fireEvent(event, line, now, only)).length) await this.rearm();
      },
      // Filed inside the object, as the house's are (houseDeps act): the Worker's proposalAdd is a job's, and asks whether its job still runs.
      card: async (person, from, action, says) => {
        const p = await this.proposals.add({ who: person, person, from: { kind: "suggestion", ...from }, action, weighed: { risk: "irreversible", says }, grants: ["ask", "components"] }, now);
        return typeof p === "string" ? p : cardOf(p);
      },
      tell: (alert) => deliver(env, this, alert),
    };
  }

  episodesOf(person: string, now: number) {
    return this.episodes.of(person, now);
  }

  episodeAdd(person: string, e: Omit<Episode, "at" | "keys" | "seen">, now: number) {
    return this.episodes.add(person, e, now);
  }

  episodeForget(person: string, id: string) {
    return this.episodes.forget(person, id);
  }

  proposalsOf(person: string, now: number) {
    return this.proposals.list(person, now);
  }

  proposalGet(person: string, id: string, now: number) {
    return this.proposals.get(person, id, now);
  }

  // One for when they get home or leave needs the house to say where they are (Family: their Home Assistant person).
  // Not for a job cancelled or removed while its step ran: asked in its turn to be filed, so no cancel comes between.
  // Staged, it wakes the alarm when its time comes.
  async proposalAdd(input: ProposalInput, now: number) {
    if (input.release && "home" in input.release) {
      const presence = (await this.people.personView(input.person).catch(() => null))?.prefs.presence;
      if (!haConfig(await this.localEnv()) || !presence || !PRESENCE.test(presence)) return "Not filed: Jarvis cannot tell when they get home or leave (Home Assistant, and their Home Assistant person in Family). Ask now, or at a time.";
    }
    const r = await this.proposals.add(input, now, async () => (await this.jobs.get(input.from.id))?.status === "running");
    if (input.release) await this.rearm();
    return r;
  }

  // Made by the alarm, not the request that approved it: a slow call finishes whether or not that screen stays.
  // A new name (it was proposalClaim, which queued nothing): across a deploy, a Worker and an object on different code fail the call and change nothing.
  async proposalApprove(person: string, id: string, scopesNow: readonly Grant[] | null | undefined, approver: readonly Grant[], now: number) {
    const r = await this.proposals.claim(person, id, scopesNow, approver, now);
    await this.rearm();
    return r;
  }

  // An errand for later declined no longer wakes the alarm.
  async proposalDecline(person: string, id: string, now: number) {
    const r = await this.proposals.decline(person, id, now);
    // A build's card: its job hears it now (lib/mac-build.ts).
    if (typeof r !== "string" && r.action.tool === macBuildStart.name) await this.jobs.macEnd(String(r.action.args.job), "the user said not now to its card");
    await this.rearm();
    return r;
  }

  // Read to them whole in words, before a yes in words approves it (tools/inbox.ts).
  proposalHeard(person: string, id: string, asked: string, now: number) {
    return this.proposals.heard(person, id, asked, now);
  }

  proposalWasHeard(person: string, id: string, asked: string, now: number) {
    return this.proposals.wasHeard(person, id, asked, now);
  }

  /** Their errands for later (lib/later.ts), the soonest first. */
  proposalsLater(person: string) {
    return this.proposals.later(person);
  }

  // Put back (lib/proposals.ts undo): its inverse made by code, and made by the alarm as an approval is.
  async proposalUndo(person: string, id: string, scopesNow: readonly Grant[] | null | undefined, approver: readonly Grant[], now: number) {
    const env = await this.localEnv();
    const r = await this.proposals.undo(person, id, (p) => inverseOf(env, p), scopesNow, approver, now);
    await this.rearm();
    return r;
  }

  proposalFinish(person: string, id: string, outcome: { ok: boolean; text: string }, now: number) {
    return this.proposals.finish(person, id, outcome, now);
  }

  proposalAllowed(person: string) {
    return this.proposals.allowed(person);
  }

  proposalAllow(person: string, id: string, now: number) {
    return this.proposals.allow(person, id, now);
  }

  proposalDisallow(person: string, category: string) {
    return this.proposals.disallow(person, category);
  }

  /**
   * What goes with a question of theirs (lib/router.ts): the specialty it asks for, and past attempts like it, in
   * one call, so the question waits on one. `whole`: all of it, for a routine that names it, as a job is given one.
   * `alone`: nobody is there to see it followed (a routine, a tile, a bot), so never one Jarvis learned by itself,
   * which nobody approved.
   */
  async recallFor(person: string, ask: string, whole = false, alone = false) {
    const now = Date.now();
    const [specialty, past] = await Promise.all([this.specialties.match(person, ask), this.episodes.match(person, ask, now)]);
    // More than its steps, which a background job reads; and all of it, for a routine that names it (lib/router.ts), as a job is given one.
    const named = whole ? await this.specialties.named(person, [ask]) : null;
    const of = named ?? specialty;
    const more = of ? (await this.ways.whole(person, of.id))?.more : undefined;
    const learned = more?.source === "self";
    if (of && learned && alone) return { specialty: null, past };
    // Given to a question: used, not one to put away (lib/curator.ts).
    if (of) await this.curator.used(person, of.id, now);
    // The names of the rest, for a question of their own (lib/specialties.ts specialtyIndex): those like it first, then the newest.
    const words = new Set(tokenise(ask));
    const index = alone
      ? []
      : (await this.ways.all(person))
          .filter((w) => w.id !== of?.id)
          .sort((a, b) => b.keys.filter((k) => words.has(k)).length - a.keys.filter((k) => words.has(k)).length || b.updatedAt - a.updatedAt)
          .map((w) => ({ name: w.name, when: w.when, learned: w.source === "self" }));
    return { specialty: of, past, ...(more?.text || more?.files.length ? { more: true as const } : {}), ...(named && more ? { whole: wholeWay(named, more) } : {}), ...(learned ? { learned: true as const } : {}), ...(index.length ? { index } : {}) };
  }

  conversationOf(person: string, now: number) {
    return this.conversation.list(person, now);
  }

  /** What look_back finds in the year kept (tools/conversation.ts), its days read in `timeZone`. */
  conversationLookBack(person: string, words: string, days: Days, around: string | null, timeZone: string, now: number) {
    return this.conversation.lookBack(person, words, days, around, timeZone, now);
  }

  /** Chat's search (lib/search.ts). */
  conversationSearch(person: string, words: string, limit: number, now: number) {
    return this.conversation.search(person, words, limit, now);
  }

  /** The year kept, a page at a time (routes/export.ts). */
  conversationPage(person: string, after: number, limit: number, now: number) {
    return this.conversation.page(person, after, limit, now);
  }

  /** How much chat is kept, for everyone (Settings → Usage). */
  conversationSize() {
    return this.conversation.size();
  }

  /** Watch a thing in the house whatever its kind, leave it out, or let its kind decide again (lib/house.ts, tools/house.ts). */
  houseWatchSet(entity: string, choice: "watch" | "ignore" | "default"): Promise<Prefs | string> {
    return this.house.setPref(entity, choice);
  }

  houseWatched(): Promise<Prefs> {
    return this.house.prefs();
  }

  /** What the component in Home Assistant should listen to (routes/house.ts): read from the house if not lately; why not, in words. */
  async houseWatchList(now: number): Promise<{ version: string; entities: string[]; urgent: string[] } | string> {
    const ha = haConfig(await this.localEnv());
    if (!ha) return "Home Assistant is not set up";
    try {
      const { things, changed } = await this.house.watching((t) => renderTemplate(ha, t), now);
      // What changed while the component was not sending (a restart, a lost link): judged like anything it sends.
      if (changed.length && modeOf((await this.localEnv()).HOUSE_WATCH) !== "off") {
        await this.house.queue(changed);
        await this.rearm();
      }
      return await watchList(things, await this.house.prefs());
    } catch (e) {
      return `Home Assistant could not be read: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** What the component sent (routes/house.ts): kept as the house now; the watch list's version, and how many were changes. */
  async houseEvents(batch: Change[], now: number): Promise<{ version: string; changed: number }> {
    const changed = await this.house.apply(batch, now);
    // Watched: judged on the alarm, now, never in this request (a judgment takes seconds).
    if (changed.length && modeOf((await this.localEnv()).HOUSE_WATCH) !== "off") {
      await this.house.queue(changed);
      await this.rearm();
    }
    const last = await this.house.last();
    return { version: (await watchList(last?.things ?? [], await this.house.prefs())).version, changed: changed.length };
  }

  /**
   * One request someone made, as the router noted it (lib/router.ts record): when it is the same thing at about the
   * same time on several days, a routine that asks it is offered once, as a quiet card (lib/habits.ts). `who` is who
   * asked (their device, or them), whose routine it would be, with `grants`, what they could reach.
   */
  async noteAsk(person: string, who: string, ask: string, tools: string[], grants: readonly Grant[], now: number, house = false): Promise<void> {
    const env = await this.localEnv();
    const timeZone = localeOf(env).timeZone;
    const made = (await this.scheduler.list()).flatMap((r) => (personOfWho(r.createdBy) === person && r.action.kind === "ask" ? [r.action.prompt] : []));
    const habit = await this.habits.note(person, ask, tools, timeZone, now, made);
    if (!habit) return;
    const days = habit.days.length === 5 ? "most weekdays" : habit.days.length === 2 ? "most weekends" : "most days";
    // The house's alone (Assist, Home Assistant's tools): better done by Home Assistant itself, free every day, than
    // a routine, a paid answer each time. Offered in words: a "yes" in the conversation has it written (ha-mcp).
    if (house) {
      const text = `You ask "${habit.ask}" ${days} around ${habit.time}. Home Assistant could do that by itself: say "make it an automation" and I'll set it up there.`;
      const said = makeAlert({ title: "Make it an automation?", text, speak: false }, "routine", now, person);
      if (said) await deliver(env, this, said);
      await this.habits.offered(person, habit.key, now);
      return;
    }
    const args = { ask: habit.ask, time: habit.time, days: habit.days };
    const weighed = routineMake.propose?.(args, env);
    if (!weighed) return;
    const from = { kind: "suggestion" as const, id: `habit:${habit.key}`.slice(0, 200), title: `You ask this ${days} around ${habit.time}` };
    const p = await this.proposals.add({ who, person, from, action: { tool: routineMake.name, args }, weighed, grants }, now);
    if (typeof p === "string") return;
    await this.habits.offered(person, habit.key, now);
    const alert = makeAlert({ title: "Make it a routine?", text: `${p.says}. ${from.title}.`, speak: false }, "routine", now, person);
    if (alert) await deliver(env, this, { ...alert, proposals: [cardOf(p)] });
  }

  /**
   * Not now or Less of this, on what a look around said (lib/notice.ts): found by its alert's id in the person's own
   * conversation, its routine still theirs, and what is kept is the server's text, never the request's. Why not, or null.
   */
  async lookAnswer(person: string, id: string, answer: "later" | "less", now: number): Promise<string | null> {
    const said = (await this.conversation.list(person, now)).find((s) => s.id === id && s.look && s.routine);
    const r = said?.routine ? (await this.scheduler.list()).find((x) => x.id === said.routine!.id) : undefined;
    if (!said || !r || r.action.kind !== "notice" || personOfWho(r.createdBy) !== person) return "That look is no longer here.";
    // Kept with what the look that said it could reach, as what they were told is; said on another day, its routine's
    // grants, which reach at least as far: either way never shown to a look that may not read what it came from.
    const told = (await this.noticed.today(person, dayOf(now, localeOf(await this.localEnv()).timeZone))).said.find((s) => s.text === said.text);
    await this.noticed.answer(person, answer, said.text, told?.grants ?? r.grants, now);
    return null;
  }

  /* ---------- the owner's ChatGPT plan (lib/chatgpt-plan.ts) ----------------------- */

  chatgptStatus(now: number) {
    return this.plan.status(now);
  }

  chatgptStart(now: number) {
    return this.plan.start(now);
  }

  chatgptFinish(pasted: string, now: number) {
    return this.plan.finish(pasted, now);
  }

  chatgptToken(now: number) {
    return this.plan.accessToken(now);
  }

  chatgptFailed(why: PlanFailure, now: number) {
    return this.plan.failed(why, now);
  }

  chatgptSetModel(model: string | null) {
    return this.plan.setModel(model);
  }

  chatgptDisconnect() {
    return this.plan.disconnect();
  }

  async conversationAdd(person: string, said: Said[], now: number) {
    const fresh = await this.conversation.add(person, said, now);
    // Enough of their own words since memory was last kept (live voice's too): a look back (lib/learning.ts), counted where the chat is kept.
    if (fresh && said.some((s) => s.role === "user") && (await this.mayLearn(person, now)) && this.conversation.ownSince(person, await this.learning.memorySince(person, now)) >= MEMORY_EVERY) {
      await this.learnLater(person, {});
    }
    // A bot's exchange with Jarvis (routes/v1.ts), or what Jarvis learned by itself, which no screen of theirs sent: shown on those open now.
    if (said.some((s) => s.skill || s.learned)) this.hub.tell(this.sockets(), person, { type: "conversation.said", said });
    // A skill's answer held for Jarvis's own reply (lib/skills.ts SETTLE_MS) follows it now: the alarm delivers it.
    // A bot's exchange with Jarvis (lib/conversation.ts skillExchangeSaid) is not a reply to the person.
    if (!said.some((s) => s.role === "assistant" && !s.skill && !s.learned)) return;
    const due = heldToRelease(await this.ctx.storage.list({ prefix: HELD }), person, now);
    for (const [k, h] of due) await this.ctx.storage.put(k, h);
    if (due.length) await this.rearm();
  }

  /**
   * Clear chat: Chat starts again empty on every open screen of theirs, not only the one it was cleared on.
   * What was said is still kept for its year, for look_back and Search; `forget` (Memory → Forget chat history) deletes it.
   */
  async conversationClear(person: string, forget = false) {
    // Forgotten, what learning kept of it to read goes too (lib/learning.ts); what it already learned stays, in Memory, to forget there.
    if (forget) await Promise.all([this.conversation.forget(person), this.learning.forget(person)]);
    else await this.conversation.clear(person, Date.now());
    // What they asked goes with it, so no routine is offered from it (lib/habits.ts); what was offered stays offered.
    await this.habits.clearAsked(person);
    // The pictures and pages made in it go with it (lib/images.ts, lib/pages.ts).
    await this.images.clear(person);
    await this.pages.clear(person);
    this.hub.tell(this.sockets(), person, { type: "conversation.cleared" });
  }

  /* ---------- background jobs (lib/jobs.ts) ------------------------------------- */

  listJobs() {
    return this.jobs.list();
  }

  jobTable(id: string) {
    return this.jobs.table(id);
  }

  getJob(id: string) {
    return this.jobs.get(id);
  }

  projectsOf(person: string) {
    return this.projects.of(person);
  }

  projectSave(person: string, input: { id?: unknown; name?: unknown; rules?: unknown }, now: number) {
    return this.projects.save(person, input, now);
  }

  projectForget(person: string, id: string) {
    return this.projects.forget(person, id);
  }

  projectPut(person: string, id: string, name: unknown, bytes: Uint8Array, now: number, beside?: boolean) {
    return this.projects.put(person, id, name, bytes, now, beside);
  }

  projectDrop(person: string, id: string, n: number, now: number) {
    return this.projects.drop(person, id, n, now);
  }

  projectFile(person: string, id: string, n: number) {
    return this.projects.file(person, id, n);
  }

  projectNamed(person: string, texts: readonly string[]) {
    return this.projects.named(person, texts);
  }

  // `specialty` and `project`: the ones its person named for it, theirs and kept; any other is none.
  // `staged`: the id start_job put what was attached under in the workshop (tools/jobs.ts), so the job is saved, counted and due only once its files are there. Never from a request body.
  async createJob(input: { title?: unknown; task?: unknown; engine?: unknown; reach?: unknown; mode?: unknown; repo?: unknown; team?: unknown; from?: unknown; table?: unknown; helpers?: unknown; specialty?: unknown; project?: unknown; coder?: unknown }, by: { who: string; grants: readonly Grant[]; held?: true }, staged?: string) {
    if (staged !== undefined && (!STAGED_ID.test(staged) || input.engine !== "jarvis" || input.mode !== "files" || input.reach !== "private" || input.repo !== undefined || input.coder !== undefined || by.held || !allows(by.grants, "workshop") || (await this.jobs.get(staged)))) return "its files could not be matched to a new job";
    const using = typeof input.specialty === "string" && input.specialty ? ((await this.specialties.of(personOfWho(by.who))).find((s) => s.id === input.specialty) ?? null) : null;
    if (typeof input.specialty === "string" && input.specialty && !using) return "that specialty is not kept any more";
    const project = typeof input.project === "string" && input.project ? await this.projects.get(personOfWho(by.who), input.project) : null;
    if (typeof input.project === "string" && input.project && !project) return "that project is not kept any more";
    if (using) await this.curator.used(personOfWho(by.who), using.id, Date.now());
    const j = await this.jobs.create(input, { ...by, using, project }, Date.now(), staged);
    await this.rearm();
    return j;
  }

  /** A job Jarvis starts by itself, at most one for one asking of one person (lib/jobs.ts Jobs.handOff): no specialty, no project. */
  async handOffJob(input: { title?: unknown; task?: unknown }, by: { who: string; grants: readonly Grant[] }, key: HandOffKey) {
    const r = await this.jobs.handOff({ title: input.title, task: input.task }, { who: by.who, grants: by.grants }, key);
    // The first call may have saved the job but lost the wake (or its acknowledgement). Recheck on replay too.
    if (typeof r !== "string") await this.rearm();
    return r;
  }

  // A job cancelled or removed: what it proposed is not to be done (lib/proposals.ts).
  async cancelJob(id: string) {
    const j = await this.jobs.cancel(id);
    if (typeof j !== "string") await this.proposals.withdrawJob(personOfWho(j.createdBy), id, Date.now());
    await this.rearm();
    return j;
  }

  async stopJobHelper(id: string, t: number) {
    const j = await this.jobs.stopHelper(id, t);
    await this.rearm();
    return j;
  }

  async jobUseKey(id: string) {
    const j = await this.jobs.useKey(id);
    await this.rearm();
    return j;
  }

  async tellJob(id: string, input: { text?: unknown; question?: unknown; skip?: unknown }) {
    const j = await this.jobs.tell(id, input);
    await this.rearm();
    return j;
  }

  jobsAsking(person: string) {
    return this.jobs.asking(person);
  }

  async changeJobCard(id: string, input: { outcome?: unknown; limits?: unknown; assumptions?: unknown }) {
    const j = await this.jobs.changeCard(id, input);
    await this.rearm();
    return j;
  }

  async removeJob(id: string) {
    const j = await this.jobs.get(id);
    const ok = await this.jobs.remove(id);
    if (ok && j) await this.proposals.withdrawJob(personOfWho(j.createdBy), id, Date.now());
    await this.rearm();
    return ok;
  }

  listRoutines() {
    return this.scheduler.list();
  }

  async addRoutine(input: RoutineInput, by: { who: string; grants: readonly Grant[] }) {
    // Passed on to people named by the family's names: who they are, found here.
    if (Array.isArray(input.passTo) && input.passTo.some((x) => typeof x === "string")) {
      const family = await this.people.familyPeople();
      const to: { person: string; name: string }[] = [];
      for (const n of input.passTo as unknown[]) {
        const want = String(n).trim().toLowerCase();
        const p = family.find((x) => x.name.toLowerCase() === want || x.name.toLowerCase().split(/\s+/)[0] === want);
        if (!p) return `nobody in the family is called "${String(n)}". The family: ${family.map((x) => x.name).join(", ")}`;
        if (!p.chat) return `${p.name} cannot answer messages here (they are a guest), so cannot be given a chore or a check-in`;
        to.push({ person: p.person, name: p.name });
      }
      input = { ...input, passTo: to };
    }
    // On a component's event: only for someone it is shared with, and an event it declares (lib/components.ts).
    if (typeof input.when === "string" && input.when.trim().toLowerCase() === "event" && typeof input.event === "string") {
      const why = await this.components.eventFor(input.event.trim().toLowerCase(), personOfWho(by.who), allows(by.grants, "components"));
      if (why) return why;
    }
    // A pinned Mac command: one of the maker's own, that routines may run; named as the pin is, unless named.
    if (input.command !== undefined && input.command !== null && input.command !== "") {
      const pin = await this.macPins.forRoutine(personOfWho(by.who), String(input.command));
      if (typeof pin === "string") return pin;
      if (!(typeof input.name === "string" && input.name.trim())) input = { ...input, name: pin.name };
    }
    const r = await this.scheduler.add(input, by);
    await this.rearm();
    return r;
  }

  /** Chore points, each person's, with their names (lib/relays.ts award). */
  async choresPoints(): Promise<{ person: string; name: string; points: number }[]> {
    const tally = (await this.ctx.storage.get<Record<string, number>>(POINTS)) ?? {};
    const family = await this.people.familyPeople();
    return family.filter((p) => p.chat).map((p) => ({ person: p.person, name: p.name, points: tally[p.person] ?? 0 })).sort((a, b) => b.points - a.points);
  }

  async resetPoints(): Promise<void> {
    await this.ctx.storage.delete(POINTS);
  }

  async updateRoutine(id: string, patch: { enabled?: boolean; name?: string }) {
    const r = await this.scheduler.update(id, patch);
    await this.rearm();
    return r;
  }

  async removeRoutine(id: string) {
    const ok = await this.scheduler.remove(id);
    await this.rearm();
    return ok;
  }

  async runRoutine(id: string) {
    const r = await this.scheduler.queue(id);
    await this.rearm();
    return r;
  }

  routineRuns(id: string) {
    return this.scheduler.runs(id);
  }

  // A component's events (label:type) come only from its own address (componentReport): sent here, they start nothing.
  async fireEvent(event: string, data?: string, only?: string) {
    if (await this.components.ofEvent(event)) return [];
    const started = await this.scheduler.fireEvent(event, data, Date.now(), only === undefined ? undefined : [only]);
    if (started.length) await this.rearm();
    return started;
  }

  /* ---------- alerts' storage (lib/state-host.ts) ---------------------------- */

  vapidPublicKey() {
    return this.host.vapidPublicKey();
  }

  listPushSubs() {
    return this.host.listPushSubs();
  }

  addPushSub(input: Omit<PushRecord, "id" | "createdAt" | "failures" | "okAt">, now = Date.now(), opts?: { resync?: boolean }) {
    return this.host.addPushSub(input, now, opts);
  }

  removePushSub(idOrEndpoint: string, byOwner = false) {
    return this.host.removePushSub(idOrEndpoint, byOwner);
  }

  /** Whose browsers: an alert for one person reaches only theirs (lib/alerts.ts). */
  pushTargets(person: string) {
    return this.host.pushTargets(person);
  }

  pushResults(results: { id: string; ok: boolean; gone: boolean }[]) {
    return this.host.pushResults(results);
  }

  logDelivery(d: Delivery) {
    return this.host.logDelivery(d);
  }

  deliveries() {
    return this.host.deliveries();
  }

  findAlert(id: string) {
    return this.host.findAlert(id);
  }

  appendShared(turns: SharedTurn[], now = Date.now(), book = "") {
    return this.host.appendShared(turns, now, book);
  }

  recentShared(origin: string, now = Date.now(), book = "") {
    return this.host.recentShared(origin, now, book);
  }

  async recordUsage(e: UsageEntry, day: string) {
    await this.host.recordUsage(e, day);
    // The month's budget (USAGE_BUDGET, Settings → OpenAI): told at 80% and at 100%, once each a month; nothing is stopped.
    if (!costOf(e)) return;
    const env = await this.localEnv();
    const budget = budgetOf(env.USAGE_BUDGET);
    if (!budget) return;
    const crossed = await this.host.budgetCrossed(day, budget);
    if (!crossed) return;
    const alert = makeAlert({ title: "Usage budget", text: budgetSays(crossed.step, crossed.spent, budget, day.slice(0, 7)), speak: false }, "note", Date.now(), OWNER);
    if (alert) await deliver(env, this, alert, { skipLive: true }).catch(() => {});
  }

  usageReport(today: string, person?: string) {
    return this.host.usageReport(today, person);
  }

  mintTicket(client: Pick<LiveClient, "who" | "label">) {
    return this.host.mintTicket(client);
  }
}
