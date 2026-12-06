import { openaiBase } from "../lib/openai-base.ts";
import OpenAI from "openai";
import type { Env } from "../types.ts";
import { whoOf, grantsOf, personOf, type Principal } from "../lib/auth.ts";
import { isTheirs, personOfWho, unnamed } from "../lib/context.ts";
import type { EventSink } from "../lib/sse.ts";
import { err, json, readObject } from "../lib/http.ts";
import { asQuotedData } from "../lib/quote.ts";
import { stateStub } from "../lib/state-client.ts";
import { WILDCARD, allows, withoutScreen, type Grant } from "../lib/scopes.ts";
import { builtinTools, explicitCache, researchModel } from "../lib/router-model.ts";
import { toToolSchema, type Tool } from "../tools/registry.ts";
import * as hermes from "../tools/hermes.ts";
import { INTERRUPTED, JobChain, beginCalls, stepId, stepOf, type Answered } from "../lib/job-chain.ts";
import { NOT_RUN, runGuarded } from "../lib/job-guards.ts";
import { linksBack, noteLinks, readResult, takeLinks } from "../lib/job-results.ts";
import { FRESH_AT, GOES_ON, MAX_FRESH, NOTES_ASK, NOTES_HEAD, contextOf, everythingTold, noteActs, record, searchActs, tooLong } from "../lib/job-checkpoint.ts";
import { DELEGATE, delegateTool, heardBy, helperId, helperMessage, helperScope, helperUntold, helperView, reportsOf, tasksOf } from "../lib/job-helpers.ts";
import { bringNeeds, handFile } from "../lib/helper-files.ts";
import { JobSpecialties } from "../lib/job-specialties.ts";
import { JobProject } from "../lib/job-project.ts";
import { KEPT_DAYS, WorkshopError, fileHeaders, givenBytes, workshopAsk, workshopConfig, type JobFile } from "../lib/workshop.ts";
import { baseKey, buildReach, buildTools } from "../lib/build-tools.ts";
import { MAC_BUILD, MAC_REPLY, MAC_TOOLS, MAX_REPLY, handOff, macBuildTool, macFinishTool, macReplyTool, macReport, macWaits, type MacWait } from "../lib/mac-build.ts";
import { computersOf } from "../lib/devices.ts";
import { nearest } from "../tools/args.ts";
import { reposOf } from "../lib/github.ts";
import { WORKSHOP_TOOLS, workshopTools } from "../lib/workshop-tools.ts";
import { verifyClaim } from "../lib/verify.ts";
import { mailFile } from "../lib/mail-file.ts";
import { googleConfig } from "../lib/google.ts";
import { ASK_MS, openLines, openQuestions, unfinished, untold, workTools, type Said } from "../lib/job-tools.ts";
import { RESEARCH_MONTHLY_DEFAULT, heldTool, helperTool, jobTool, limitsOf, reachOf, webTool, sharesLeft, usageEntry, wordsOf, type Job, type JobDeps, type Step } from "../lib/jobs.ts";
import { citationsOf, markUnseen } from "../lib/links.ts";
import { toCsv } from "../lib/research-table.ts";
import { HELPER_FILES, JOB_FILES, jobBuild, JOB_HELPERS, MERGE_INSTRUCTIONS, PLAN_INSTRUCTIONS, RAN_OUT, RESEARCH_CHECK, TABLE_CHECK, TABLE_MERGE_INSTRUCTIONS, TABLE_PLAN_INSTRUCTIONS, TABLE_TEAM_INSTRUCTIONS, TEAM_INSTRUCTIONS, wrapUp } from "../lib/router-prompt.ts";
import { SHARE, angleMessage, mergeMaterial, sharedIn, shareReply, shareTool, teamView } from "../lib/research-team.ts";
import { prepareRouter, runCalls, type Prepared } from "../lib/router.ts";
import { held, proposable, type File, type Finish } from "../lib/proposals.ts";
import { eventNear } from "../lib/agenda.ts";
import { localeOf } from "../lib/locale.ts";
import type { Release } from "../lib/later.ts";
import { draftThenAsk, mailDraftSend } from "../lib/mail-draft.ts";
import { mailSend } from "../tools/gmail.ts";
import { recordUsage } from "./usage.ts";
import { costOf } from "../lib/usage.ts";
import { PlanParked, canAsk, clientFor, forKey, forPlan, mayFallBack, modelAuth, planFailedWorking, planLimitedUntil, planRespond, refusalOf } from "../lib/openai-auth.ts";
import type { Storage } from "../lib/state-host.ts";

/**
 * Background jobs (lib/jobs.ts): the engine that runs them, and the HTTP
 * surface. All paths need `ask`; a Hermes job also needs `hermes`, one that makes files `workshop`, and research, a thorough job or one with
 * helpers `routines`.
 *
 *   GET    /api/v1/jobs           the jobs (a device sees its own)
 *   GET    /api/v1/jobs?id=       one, with its whole result
 *   POST   /api/v1/jobs           {task, title?, engine?: "jarvis" | "hermes" | "research", reach?: "private" | "web", mode?: "thorough" | "files" | "build", repo?: "owner/name", helpers?: true, specialty?: id, project?: id, team?: true, from?: id}
 *   POST   /api/v1/jobs/cancel    {id, helper?}   stops it, or one of its helpers
 *   POST   /api/v1/jobs/key       {id}   a job waiting for the ChatGPT plan goes on with the API key instead; needs `routines`
 *   POST   /api/v1/jobs/card      {id, outcome?, limits?, assumptions?}   its person changes its card while it works
 *   POST   /api/v1/jobs/tell      {id, text, question?} or {id, question, skip: true}   tells it something while it works, or answers what it asked
 *   GET    /api/v1/jobs/file?id=&n=   a file it made, to save
 *   DELETE /api/v1/jobs?id=
 */

/** What only says back what the job itself said, or another of its helpers. */
const SAID_BACK = new Set(["job_plan", "job_tick", SHARE.name]);

/** Nowhere to show anything: a job's result is read later. An admin's wildcard too, or the job was never told. */
const jobGrants = (g: readonly Grant[]): Grant[] => withoutScreen(g);

const quiet: EventSink = { send() {}, isClosed: false };

/** How long a Hermes job waits for its answer: inside what one alarm may take. */
const HERMES_WAIT_MS = 6 * 60_000;

/**
 * Said to Hermes at the end of every job's question, by Jarvis: how long it is
 * waited for, and how longer work still reaches the person (docs/api.md, "A home
 * agent reporting back"). Without it Hermes did a long build and deploy inside
 * the one request, the wait ran out, and its answer was lost.
 */
export const HERMES_LONG_WORK =
  `(From Jarvis: I wait at most ${HERMES_WAIT_MS / 60_000} minutes for your answer. If this will take ` +
  "longer, answer at once with what you have started, then carry on; when it is finished, or if it " +
  "fails, tell the person yourself with a Jarvis alert (POST /api/v1/notify with your alerts token), " +
  "saying what happened and, for anything you deployed, its address.)";

type Usage = NonNullable<Job["usage"]>;
function usageOf(r: Answered): Usage {
  const u = r.usage as
    | { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } }
    | undefined;
  return {
    input: u?.input_tokens ?? 0,
    cached: u?.input_tokens_details?.cached_tokens ?? 0,
    written: u?.input_tokens_details?.cache_write_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    // Charged by the call, and most of what research costs besides tokens.
    searches: r.output.filter((o) => o.type === "web_search_call").length,
    model: r.model,
  };
}

/** RESEARCH_MONTHLY_LIMIT, or the default; 0 switches research off. */
const researchLimit = (raw: string | undefined): number => {
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isInteger(n) && n >= 0 ? n : RESEARCH_MONTHLY_DEFAULT;
};

/**
 * A step run on the owner's ChatGPT plan (lib/chatgpt-plan.ts) has an id of
 * its own, since the plan's route has no background mode and stores nothing:
 * it streams here, beside the alarm (state.ts goesOn) as a Hermes question
 * does, and its exchange is kept a row a step (lib/job-chain.ts) instead of a
 * response id at OpenAI.
 */
const isPlanStep = (id: string | undefined): id is string => !!id && id.startsWith("plan_");
/** Whether a job may go on in a new conversation, once more (lib/job-checkpoint.ts). */
const mayGoOn = (j: Job): boolean => !j.cut && (j.fresh?.n ?? 0) < MAX_FRESH;
/** A step kept whole by a version before the rows: read once, by a job that was running across the update. */
interface OldPlanStep {
  input: OpenAI.Responses.ResponseInput;
  response: OpenAI.Responses.Response;
}
/** A research team's chains, beside the job's own: each team's, the plan's and the merge's (its check follows on it); and each helper's. */
const CHAIN = {
  job: "m",
  /** The job's, gone on in a new conversation (lib/job-checkpoint.ts). */
  fresh: (n: number) => `m${n}`,
  team: (t: number) => `t${t}`,
  helper: (t: number) => `h${t}`,
  plan: "p",
  merge: "g",
  /** One carried on from an old step, by its id: a team's three were each on one of their own. */
  old: (id: string) => `o${id.replace(/[^a-z0-9]/g, "").slice(-12)}`,
};

/**
 * A job's tools that act, held (lib/proposals.ts): each call files a proposal
 * for whoever started it to approve with a tap. Mail is drafted, and its
 * sending proposed (lib/mail-draft.ts draftThenAsk).
 */
function proposing(p: Prepared, job: Job): Prepared {
  const person = personOfWho(job.createdBy);
  const file: File = async (action, weighed, ctx, body, later) => {
    const state = stateStub(ctx.env);
    if (!state) return "Nothing can be proposed on this deployment: it has no state object.";
    // Before an event: the event code finds in their calendar by its start, its id and title Google's, never the job's words.
    let release: Release | undefined = later && !("event" in later) ? later : undefined;
    if (later && "event" in later) {
      const e = await eventNear(ctx.env, later.event.start, localeOf(ctx.env).timeZone, AbortSignal.timeout(10_000));
      if (typeof e === "string") return `Not filed: ${e}`;
      release = { event: { id: e.id, start: e.start, title: e.summary, leadMin: later.event.leadMin } };
    }
    return state.proposalAdd({ who: job.createdBy, person, from: { kind: "job", id: job.id, title: job.title }, action, weighed, grants: ctx.grants, ...(body ? { body } : {}), ...(release ? { release } : {}) }, Date.now());
  };
  const finish: Finish = async (q, outcome, ctx) => stateStub(ctx.env)?.proposalFinish(q.person, q.id, outcome, Date.now());
  // The mail this job already drafted for this same ask (lib/mail-draft.ts draftThenAsk).
  const earlier = async (asked: string, ctx: { env: Env }) =>
    (await stateStub(ctx.env)?.proposalsOf(person, Date.now()))?.find((q) => q.from.id === job.id && q.action.tool === mailDraftSend.name && q.action.args.asked === asked) ?? null;
  const mail = p.byName.get(mailSend.name);
  const tools = [...held(p.tools, file, finish), ...(mail ? [draftThenAsk(mail, file, earlier)] : [])];
  return { ...p, tools, byName: new Map(tools.map((t) => [t.name, t])) };
}

/** The engine, bound to an environment: what the Durable Object runs jobs with. `kept`, its storage, for steps on the plan. */
/** `reachFor`: what a job may reach now, null when whoever started it has left (lib/scopes.ts reachNow); as it was given, without. */
export function jobEngine(
  env: Env,
  deliver: JobDeps["deliver"],
  envFor: (job: Job) => Promise<Env>,
  kept?: Storage,
  reachFor: (job: Job) => Promise<readonly Grant[] | null> = async (job) => job.grants,
): JobDeps {
  const client = () => new OpenAI({ apiKey: env.OPENAI_API_KEY, baseURL: openaiBase(env) });
  /** A minute, or until the person stops the job. */
  const signal = (stop?: AbortSignal, ms = 60_000) => (stop ? AbortSignal.any([AbortSignal.timeout(ms), stop]) : AbortSignal.timeout(ms));

  /** Its coding handed to Claude Code on one of its person's Macs (lib/mac-build.ts): the one its brief names, else the one seen last. */
  async function macHandOff(job: Job, call: { call_id: string; arguments: string }): Promise<MacWait | string> {
    const macs = await computersOf(env, personOfWho(job.createdBy));
    if (!macs.length) return "Not put to them: no Mac of theirs is linked now, so Claude Code cannot build it. Finish, saying so.";
    const named = nearest(macs, wordsOf(job.task), (m) => m.name, true);
    const mac = named.length === 1 ? named[0]! : [...macs].sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))[0]!;
    // On a repository, the commit its files were brought at: Claude Code starts from those.
    const base = job.repo && kept ? ((await kept.get<string>(baseKey(job.id))) ?? null) : null;
    return handOff(env, job, call, mac, base, Date.now());
  }

  /** Its answer to a round of Claude Code's, or its end: sent to the Mac, and what it waits on now; else why not. */
  async function macCall(job: Job, call: { call_id: string; name: string; arguments: string }): Promise<MacWait | string> {
    const state = stateStub(env);
    if (!state) return "Not sent: this deployment has no state object.";
    if (call.name !== MAC_REPLY) return state.macBuildSend(job.id, call.call_id, { finish: true });
    let text = "";
    try {
      const t = (JSON.parse(call.arguments) as { text?: unknown }).text;
      text = typeof t === "string" ? t.trim() : "";
    } catch {
      // nothing to send
    }
    if (!text) return "Not sent: write what to tell Claude Code in text.";
    if (text.length > MAX_REPLY) return `Not sent: it is ${text.length.toLocaleString("en-US")} characters, and is ${MAX_REPLY.toLocaleString("en-US")} at most.`;
    return state.macBuildSend(job.id, call.call_id, { reply: text });
  }

  /** `t`: for a research team's chain, or a helper's (lib/job-helpers.ts), which is offered share_findings besides. */
  async function request(job: Job, turns: { role: "user"; text: string }[], t?: number, stop?: AbortSignal, say: (s: Said) => Promise<void> = async () => {}) {
    const research = job.engine === "research";
    const helper = t === undefined ? null : (job.help?.chains[t] ?? null);
    // Its person's own things, or the web, never both (lib/jobs.ts Reach): by what it is handed, not by what it is told.
    const web = reachOf(job) === "web";
    // As whoever started it (lib/context.ts): their memory, their mail. On the web, as nobody in particular.
    const env = web ? unnamed(await envFor(job)) : await envFor(job);
    const may = await reachFor(job);
    if (!may) throw new Error("whoever started it is no longer in the family");
    const grants: Grant[] = web ? ["ask"] : jobGrants(may);
    // A job that may act proposes instead (lib/proposals.ts); on the web it has nothing to act on.
    // A helper only reads, and has nothing of its person's past: less than the job, whatever its brief says.
    // Given a repository, which may be private, it has no way out beside it: no search, and nothing that asks elsewhere.
    // One Jarvis started by itself (Job.held) only reads: nothing to propose, nothing that acts by itself.
    const toolFilter = job.repo ? () => false : web ? webTool : helper ? helperTool : job.held ? heldTool : (t: { name: string }) => jobTool(t) || proposable(t) || t.name === mailSend.name;
    const prepared = await prepareRouter(env, turns, signal(stop), grants, { surface: research ? "research" : "job", reach: reachOf(job), toolFilter, ...(helper ? { helper: true as const } : {}) });
    const p = web || helper || job.held ? prepared : proposing(prepared, job);
    const searches = web && !job.repo ? builtinTools(env) : [];
    // Research, and a thorough job: the stronger model, thinking hard (lib/jobs.ts "research").
    const strong = research || job.mode === "thorough";
    const model = strong ? researchModel(env.RESEARCH_MODEL) : p.model;
    // Its own tools, which no question in the conversation is ever offered: an ordinary job's, or a research team's one.
    // The workshop's, for one that makes files, while its person may have one use it.
    const shop = job.mode === "files" && allows(may, "workshop") ? workshopConfig(env) : null;
    // In the workshop a helper is somebody of its own: its own user, its own folder (lib/helper-files.ts).
    const bench = helper ? helperId(job.id, t!) : job.id;
    const mailIn = shop && allows(grants, "mail") && googleConfig(env, "https://jarvis.invalid") ? [mailFile(shop, bench, stop)] : [];
    // Their own ways of doing things, for the job itself: any of theirs, or on the web the one they named (lib/job-specialties.ts).
    const ways = kept && !helper && t === undefined && job.engine === "jarvis" ? new JobSpecialties(kept, job, allows(may, "memory.read")) : null;
    const theirs = ways ? await ways.list() : [];
    // One that builds has its own besides: to publish what it made, by a tap, and the repository it was started on (lib/build-tools.ts).
    const building = job.build && shop && kept && !helper && t === undefined ? await buildReach(shop, env, job, may.includes(WILDCARD), stop) : null;
    const builds = building && shop && kept ? (give: (path: string) => Promise<JobFile | string>) => buildTools(shop, env, job, { ...building, kept, ...(stop ? { stop } : {}) }, give) : undefined;
    // Its coding Claude Code's on their Mac, as they asked (lib/mac-build.ts).
    const claude = !!building && job.coder === "claude_code";
    // The project it is in: its rules, its files, what its last jobs came back with (lib/job-project.ts).
    const belongs = kept && job.project && t === undefined && job.engine === "jarvis" && allows(may, "memory.read") ? new JobProject(kept, job) : null;
    const project = belongs ? await belongs.it() : null;
    const own: Tool[] = helper
      ? [
          // Its list, and nothing else of the job's own: no card, no question, no helpers.
          ...workTools({ todo: helper.todo }, say).filter((x) => x.name === "job_tick"),
          readResult(kept, helperScope(job.id, t!)),
          shareTool("", [], 0, true),
          ...(shop ? workshopTools(shop, { id: bench, ran: (job.ran ?? []).filter((x) => x.by === t! + 1) }, say, stop, [...mailIn, handFile(shop, job, t!, say, stop)], true) : []),
        ]
      : t !== undefined
        ? [shareTool("", [], 0)]
        : job.engine === "jarvis"
          ? [...workTools(job, say), readResult(kept, job.id), ...(shop ? workshopTools(shop, job, say, stop, mailIn, false, builds) : []), ...(theirs.length ? [ways!.tool(shop, stop)] : []), ...(project?.files.length ? [belongs!.tool(project)] : []), ...(job.help ? [delegateTool(!!shop)] : []), ...(claude ? [macBuildTool(), macReplyTool(), macFinishTool()] : [])]
          : [];
    const functions = [...p.tools, ...own].map(toToolSchema);
    return {
      job,
      p,
      env,
      grants,
      stop,
      say,
      strong,
      searches,
      functions,
      own,
      shop,
      /** What it is told of its project and their specialties, as it starts. */
      /** `placed`: their files are in its folder already, as it has them now, and are not put there again. */
      given: async (placed = false): Promise<OpenAI.Responses.ResponseInput> => {
        const said = [project ? await belongs!.said(project, shop, stop, placed) : null, theirs.length ? await ways!.said(theirs, shop, stop, placed) : null];
        return said.flatMap((content) => (content ? [{ role: "user" as const, content }] : []));
      },
      base: {
        model,
        ...(strong ? { reasoning: { effort: "high" as const } } : {}),
        instructions: p.instructions + (shop ? (helper ? HELPER_FILES : JOB_FILES) : "") + (building ? jobBuild({ ...building, claude }) : "") + (!helper && job.help ? JOB_HELPERS : ""),
        tools: [...functions, ...searches],
        tool_choice: "auto" as const,
        // Background mode: the step runs at OpenAI, and nobody has to stay connected for it.
        background: true,
        store: true,
        // Implicit, unlike a chat question's explicit mode (lib/router.ts): a job's steps share everything so far, and
        // in explicit mode all of it past the marked prefix is paid for whole again at every step. The mark stays, so
        // a research team's three chains still share it.
        ...(explicitCache(model) ? { prompt_cache_options: { mode: "implicit" as const, ttl: "30m" as const } } : {}),
      },
    };
  }

  /**
   * Start a step: on the owner's ChatGPT plan when it can be used and the step
   * does not continue a response at OpenAI, else in the background at OpenAI
   * with the key, as before. `to`: the step it follows, or the chain it begins.
   * At the plan's limit it waits for the plan (PlanParked), unless its person
   * has moved it to the key; a plan that will not answer at all is the key's,
   * if the owner allows it (lib/openai-auth.ts).
   */
  async function send(
    r: Awaited<ReturnType<typeof request>>,
    added: OpenAI.Responses.ResponseInput,
    to: { after: string } | { begin: string },
    toolChoice: "auto" | "none" = "auto",
    took?: number,
  ): Promise<{ responseId: string; took?: number }> {
    const after = "after" in to ? to.after : undefined;
    const previous = after && !isPlanStep(after) ? after : undefined;
    const chain = kept ? new JobChain(kept, r.job.id) : null;
    // Where it stands on the plan: after a row of a chain, or at the start of one (an old step's exchange begins a chain).
    const at = stepOf(after);
    const name = at?.chain ?? ("begin" in to ? to.begin : CHAIN.old(to.after));
    const n = (at?.n ?? -1) + 1;
    const before = !chain || previous || !after ? [] : at ? await chain.exchange(at.chain, at.n) : ((await kept!.get<OldPlanStep>(`jobplan:${after}`))?.input ?? []);
    let input = [...before, ...added];
    // On the plan, the house's one allowance: at its limit the job waits, and only a tap moves it to the key (lib/openai-auth.ts).
    const onPlan = !!chain && !previous && !r.job.onKey;
    const limited = onPlan ? await planLimitedUntil(r.env, Date.now()) : null;
    if (chain && limited) {
      await chain.keep(name, n, at ? added : input, Date.now(), took);
      throw new PlanParked(limited);
    }
    const auth = onPlan ? await modelAuth(r.env) : null;
    if (chain && auth?.kind === "plan") {
      if (r.stop?.aborted) throw new Error("it was stopped");
      const why = await chain.asking(name, n, at ? added : input, Date.now(), took);
      if (why) throw new Error(why);
      let searching = false;
      try {
        const res = await planRespond(clientFor(r.env, auth), {
          model: r.strong ? r.base.model : (auth.model ?? r.base.model),
          instructions: r.base.instructions,
          input: forPlan(input),
          tools: [{ type: "namespace", name: "jarvis", description: "Jarvis's own tools", tools: r.functions }, ...r.searches],
          tool_choice: toolChoice,
          include: ["reasoning.encrypted_content"],
          ...(r.strong ? { reasoning: { effort: "high" as const } } : {}),
        }, signal(r.stop, r.strong ? 10 * 60_000 : 3 * 60_000), () => {
          // Said once a step, however many it makes.
          if (!searching) void r.say({ doing: ["web_search"] });
          searching = true;
        });
        await chain.answered(name, n, res);
        return { responseId: stepId(name, n), took };
      } catch (e) {
        const refused = refusalOf(e);
        if (!refused) throw e;
        await chain.refused(name, n);
        if (!(await planFailedWorking(r.env, refused, Date.now()))) throw e;
        input = forKey(input);
      }
    } else if (before.length) input = forKey(input);
    const res = await client().responses.create(
      { ...r.base, tool_choice: toolChoice, input: previous ? added : input, ...(previous ? { previous_response_id: previous } : {}) },
      { signal: signal(r.stop) },
    );
    return { responseId: res.id, took };
  }

  /** Its notes could not be had: null, and it goes on without them. Not where it was stopped, or waits for the plan. */
  const noNotes = (stop?: AbortSignal) => (e: unknown): null => {
    if (e instanceof PlanParked || stop?.aborted) throw e;
    console.warn("job: went on without its notes:", e instanceof Error ? e.message : String(e));
    return null;
  };

  /** What a step that was cut short was about to ask, or where it got to: its tools are not run, nor it asked, a second time. */
  async function pickUp(r: Awaited<ReturnType<typeof request>>, to: { after: string } | { begin: string }, toolChoice: "auto" | "none" = "auto"): Promise<{ responseId: string; took?: number; untold?: true; noting?: true; unnoted?: true } | null> {
    const at = "after" in to ? stepOf(to.after) : { chain: to.begin, n: -1 };
    const next = kept && at ? await new JobChain(kept, r.job.id).next(at.chain, at.n) : null;
    if (!next || !at) return null;
    const asked = (head: string) => next.input.some((i) => "role" in i && "content" in i && i.role === "developer" && typeof i.content === "string" && i.content.startsWith(head));
    const noting = asked(NOTES_HEAD);
    // Asked for its notes and not given them, again: it goes on without.
    if (noting && !next.answered) {
      const again = await send(r, next.input, to, "none", next.took).catch(noNotes(r.stop));
      return again ? { ...again, untold: true as const, noting: true as const } : { responseId: "", unnoted: true as const };
    }
    return {
      ...(next.answered ? { responseId: stepId(at.chain, at.n + 1), took: next.took } : await send(r, next.input, to, toolChoice, next.took)),
      ...(asked(RAN_OUT) ? {} : { untold: true as const }),
      ...(noting ? { noting: true as const } : {}),
    };
  }

  /** Neither a plan nor a key. A plan at its limit is still one: what needs it waits (PlanParked), rather than fail as though there were none. */
  const nothingToAsk = async () => !(await canAsk(env)) && !(await planLimitedUntil(env, Date.now()));

  /** Why a job cannot give its work out now: something it left running, which would keep its helpers from running anything. */
  async function busy(job: Job): Promise<string | null> {
    const shop = job.mode === "files" ? workshopConfig(env) : null;
    if (!shop) return null;
    const { processes } = await workshopAsk<{ processes: { id: string; running: boolean }[] }>(shop, "process", { job: job.id, op: "list" }, AbortSignal.timeout(10_000)).catch(() => ({ processes: [] }));
    const on = processes.filter((p) => p.running).map((p) => p.id);
    return on.length ? `Not given out: ${on.join(", ")} of yours is still running, and your helpers could run nothing beside it. Wait for it with process, or stop it, then give the work out.` : null;
  }

  /**
   * A job on in a new conversation, from what code kept of the last and the notes it wrote (lib/job-checkpoint.ts).
   * Cut short, or at the plan's limit: what was about to be asked is, as it was.
   */
  async function goOn(job: Job, notes: string, usage: Usage, stop?: AbortSignal, say?: (s: Said) => Promise<void>): Promise<Step> {
    const to = { begin: CHAIN.fresh((job.fresh?.n ?? 0) + 1) };
    const last = job.cut ? ("none" as const) : ("auto" as const);
    const begun = (x: { responseId: string; took?: number; untold?: true }): Step => ({ kind: "continued", responseId: x.responseId, usage, fresh: "begun", ...(x.took ? { took: x.took } : {}), ...(x.untold ? { untold: true as const } : {}) });
    try {
      const r = await request(job, [{ role: "user", text: job.task }], undefined, stop, say);
      const before = await pickUp(r, to, last);
      if (before) return begun(before);
      const state = stateStub(r.env);
      const person = personOfWho(job.createdBy);
      const [now, later] = kept && state ? await Promise.all([state.proposalsOf(person, Date.now()), state.proposalsLater(person)]) : [[], []];
      const mine = <T extends { from: { id: string } }>(all: readonly T[] | null | undefined) => (all ?? []).filter((p) => p.from.id === job.id);
      const proposed = [...mine(now).map((p) => `${p.says} (${p.state})`), ...mine(later).map((p) => `${p.says} (waiting for its time)`)];
      const input: OpenAI.Responses.ResponseInput = [
        ...r.p.input,
        ...(await r.given(true)),
        ...everythingTold(job),
        ...(kept ? [{ role: "user" as const, content: await record(kept, job, notes, proposed) }] : []),
        // What its helpers brought, as it was brought.
        ...(job.help?.call ? [{ role: "user" as const, content: reportsOf(job.help) }] : []),
        { role: "developer", content: GOES_ON },
        ...(job.cut ? [{ role: "developer" as const, content: wrapUp(job.cut.why) }] : []),
      ];
      return begun(await send(r, input, to, last, job.told?.length));
    } catch (e) {
      if (e instanceof PlanParked) return { kind: "parked", until: e.until };
      throw e;
    }
  }

  /** A step on the plan, as it was answered; null when it is no longer kept. */
  const planStep = async (job: Job, id: string): Promise<Answered | null> =>
    kept ? ((await new JobChain(kept, job.id).answer(id)) ?? (await kept.get<OldPlanStep>(`jobplan:${id}`))?.response ?? null) : null;

  return {
    deliver,
    researchLimit: researchLimit(env.RESEARCH_MONTHLY_LIMIT),
    // Research without the web is forty steps of nothing to search.
    researchBlocked: builtinTools(env).length ? null : "research needs web search, which is withheld in Settings → Advanced",
    record: (e) => recordUsage(env, e),

    async workshop(what, id) {
      const cfg = workshopConfig(env);
      if (cfg) await workshopAsk(cfg, what, { job: id }, AbortSignal.timeout(5000));
    },

    // Read from the workshop alone, and only here: the file goes nowhere else, and no model sees it.
    async verify(job, file, claim) {
      const cfg = workshopConfig(env);
      if (!cfg) return null;
      try {
        const bytes = await givenBytes(cfg, job.id, file, AbortSignal.timeout(15_000));
        if (!bytes) return { outcome: "unchecked", why: "its file is no longer as the job gave it" };
        return await verifyClaim(file.name, new Uint8Array(bytes), claim);
      } catch (e) {
        return { outcome: "unchecked", why: e instanceof WorkshopError ? `the workshop could not give it: ${e.message}` : "its file could not be read" };
      }
    },

    async start(job, t, stop, say) {
      if (await nothingToAsk()) return { error: "no ChatGPT plan or OpenAI key is set" };
      try {
        const r = await request(job, [{ role: "user", text: job.task }], t, stop, say);
        const helper = t === undefined ? undefined : job.help?.chains[t];
        const to = { begin: t === undefined ? CHAIN.job : helper ? CHAIN.helper(t) : CHAIN.team(t) };
        const before = await pickUp(r, to);
        if (before) return before;
        // A helper's: its person's whole task, then its part as the job put it, with copies of what it was said to need.
        const got = helper?.needs.length && r.shop ? await bringNeeds(r.shop, job.id, t!, helper.needs, stop) : "";
        // A research team's: the same for every team, then its own angle, planned from the user's brief.
        const said = t === undefined ? await r.given() : [];
        const input: OpenAI.Responses.ResponseInput = helper
          ? [...r.p.input, { role: "user", content: helperMessage(helper, got) }]
          : t === undefined
            ? [...r.p.input, ...said]
            : [
                ...r.p.input,
                // Into a table: the same team, filling its share of the rows (lib/research-table.ts).
                { role: "developer", content: TEAM_INSTRUCTIONS + (job.table?.columns ? TABLE_TEAM_INSTRUCTIONS : "") },
                { role: "user", content: angleMessage(job.team!.angles![t]!, job.table?.columns) },
              ];
        return await send(r, input, to);
      } catch (e) {
        if (e instanceof PlanParked) return { parked: e.until };
        return { error: `it could not start: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
      }
    },

    async plan(job, stop) {
      if (await nothingToAsk()) return { error: "no ChatGPT plan or OpenAI key is set" };
      try {
        // One answer, no searching: the angles, as JSON (lib/jobs.ts parseAngles).
        const r = await request(job, [{ role: "user", text: job.task }], undefined, stop);
        const to = { begin: CHAIN.plan };
        return (await pickUp(r, to, "none")) ?? (await send(r, [...r.p.input, { role: "developer", content: job.table ? TABLE_PLAN_INSTRUCTIONS : PLAN_INSTRUCTIONS }], to, "none"));
      } catch (e) {
        if (e instanceof PlanParked) return { parked: e.until };
        return { error: `the teams could not be planned: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
      }
    },

    async merge(job, stop) {
      try {
        // One answer, no searching: what the teams found is all it has, quoted (lib/research-team.ts).
        const r = await request(job, [{ role: "user", text: job.task }], undefined, stop);
        const to = { begin: CHAIN.merge };
        return (await pickUp(r, to, "none")) ?? (await send(r, [...r.p.input, { role: "developer", content: job.table?.columns ? TABLE_MERGE_INSTRUCTIONS : MERGE_INSTRUCTIONS }, { role: "user", content: mergeMaterial(job) }], to, "none"));
      } catch (e) {
        if (e instanceof PlanParked) return { parked: e.until };
        return { error: `the teams' reports could not be merged: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
      }
    },

    async check(job, after, stop) {
      try {
        // The next turn of the chain that wrote the report, with web search still on.
        const r = await request(job, [], undefined, stop);
        const check: OpenAI.Responses.ResponseInput = [{ role: "developer", content: job.table?.columns ? TABLE_CHECK : RESEARCH_CHECK }];
        // Written on the plan: its whole exchange, then the check.
        if (isPlanStep(after) && !(await planStep(job, after))) return { error: "the report's step is no longer kept" };
        return (await pickUp(r, { after })) ?? (await send(r, check, { after }));
      } catch (e) {
        if (e instanceof PlanParked) return { parked: e.until };
        return { error: `the check could not start: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
      }
    },

    async poll(job, t, stop, say): Promise<Step> {
      const helper = t === undefined ? undefined : job.help?.chains[t];
      const id = t === undefined ? job.responseId! : (job.team ?? job.help)!.chains[t]!.responseId!;
      // What it keeps beside its exchange: the job's, or the helper's own.
      const scope = helper ? helperScope(job.id, t!) : job.id;
      // A step on the plan is over by the time it is kept: read here, not at OpenAI.
      const onPlan = isPlanStep(id) ? await planStep(job, id) : null;
      if (isPlanStep(id) && !onPlan) return { kind: "failed", error: "its step on the ChatGPT plan is no longer kept" };
      const r = onPlan ?? (await client().responses.retrieve(id, {}, { signal: signal(stop) }));
      if (r.status === "queued" || r.status === "in_progress") return { kind: "wait" };
      // On the plan: part of what the owner already pays for (lib/usage.ts).
      const usage = onPlan ? { ...usageOf(r), model: `chatgpt:${r.model}` } : usageOf(r);
      // Asked for its notes: with them, or with none if that failed, it goes on in a new conversation.
      if (t === undefined && job.fresh?.noting) return goOn(job, r.status === "completed" ? (r.output_text?.trim() ?? "") : "", usage, stop, say);
      if (r.status !== "completed") {
        const why = r.error?.message ?? r.incomplete_details?.reason ?? r.status ?? "unknown";
        // Longer than its model takes: on in a new conversation, without its notes.
        if (t === undefined && job.engine === "jarvis" && mayGoOn(job) && tooLong({ code: r.error?.code, message: why })) return goOn(job, "", usage, stop, say);
        return { kind: "failed", error: `OpenAI stopped it (${why})` };
      }
      const calls = r.output.filter((o): o is OpenAI.Responses.ResponseFunctionToolCall => o.type === "function_call");
      // Cut short after its tools ran, or waiting for the plan: what they gave is kept, and only the asking is done again.
      const parked = (e: unknown): Step => {
        if (e instanceof PlanParked) return { kind: "parked", until: e.until };
        throw e;
      };
      // An ordinary job's own: what its person told it since, and its checklist. A helper hears what they said, too.
      const ordinary = t === undefined && job.engine === "jarvis";
      const cut = helper ? helper.cut : job.cut;
      const works = ordinary && !cut;
      // Out of its budget, it still has what they said before that, with being told to write what it has.
      const told = cut?.sent ? [] : ordinary ? untold(job) : helper ? helperUntold(job, t!) : [];
      const all = told.length ? job.told!.length : undefined;
      const took = (x: { took?: number }) => (x.took ? { took: x.took } : {});
      const last = cut ? "none" as const : "auto" as const;
      const wrap = cut ? [{ role: "developer" as const, content: wrapUp(cut.why) }] : [];
      if (!calls.length) {
        const text = r.output_text?.trim() ?? "";
        if (!text) return { kind: "failed", error: "it finished without an answer" };
        // With a question of its own unanswered, and nothing they have said to go on with: it waits for them.
        if (works && !told.length && openQuestions(job.asked).length) return { kind: "asks", usage };
        // Its answer before it has heard them, or with its checklist unfinished: it goes on, the second only once.
        const nudge = works && !told.length && !job.nudged && openLines(job.todo).length > 0;
        if (told.length || nudge) {
          const req = await request(job, [], t, stop, say);
          // Cut short, or waiting for the plan, after it was told something: that, as it was. What they said since goes with the step after.
          const before = onPlan ? await pickUp(req, { after: id }, last).catch(parked) : null;
          if (before) return "kind" in before ? before : { kind: "continued", responseId: before.responseId, usage, ...took(before), ...(before.untold ? { untold: true as const } : {}), ...(before.took ? {} : { nudged: true as const }) };
          const next = await send(req, [...(told.length ? told : [{ role: "developer" as const, content: unfinished(job.todo) }]), ...wrap], { after: id }, last, all).catch(parked);
          return "kind" in next ? next : { kind: "continued", responseId: next.responseId, usage, ...took(next), ...(nudge ? { nudged: true as const } : {}) };
        }
        // An address it never saw is said to be unchecked; its brief and what it was told count as seen.
        const seen = kept && (ordinary || helper) ? await noteLinks(kept, scope, r.output, [job.task, ...(job.told ?? []).map((x) => x.text)]) : null;
        // Research lists them (lib/jobs.ts withSources), after its check.
        return { kind: "done", text: seen ? markUnseen(text, seen) : text, cited: citationsOf(r.output), usage };
      }
      // Its work given out (lib/job-helpers.ts): nothing else is run, and it is looked at again once its helpers are done.
      const gives = ordinary && job.help ? calls.filter((c) => c.name === DELEGATE) : [];
      const tasks = works && gives[0] && !job.help!.chains.length ? ((await busy(job)) ?? tasksOf(job, gives[0].arguments, Date.now())) : null;
      if (gives[0] && Array.isArray(tasks)) return { kind: "helps", call: gives[0].call_id, tasks, usage };
      // Done: the call that gave it out is answered with what they wrote, any other with why not. What they saw, it has seen.
      const reports = new Map(gives.map((c) => [c.call_id, c.call_id === job.help!.call ? reportsOf(job.help!) : typeof tasks === "string" && c === gives[0] ? tasks : "You have had your helpers: they work once in a job."]));
      if (kept && gives.some((c) => c.call_id === job.help!.call)) for (const i of job.help!.chains.keys()) await takeLinks(kept, helperScope(job.id, i), job.id);
      // Its coding handed to Claude Code on their Mac (lib/mac-build.ts): its card filed, a round answered, or its files asked for; looked at
      // again once the Mac has done it, when the call that waited on it is answered with what came of it.
      const handing = ordinary && job.coder ? calls.filter((c) => MAC_TOOLS.has(c.name)) : [];
      const w = job.mac;
      const waited = w && !macWaits(w) ? handing.find((c) => c.call_id === w.call) : undefined;
      const hand = handing.find((c) => c !== waited);
      const free = !w || !macWaits(w);
      const handed = works && hand && free && !waited ? await (hand.name === MAC_BUILD ? macHandOff(job, hand) : macCall(job, hand)) : null;
      if (handed && typeof handed !== "string") return { kind: "mac", wait: handed, usage };
      for (const c of handing) reports.set(c.call_id, c === waited ? macReport(w!, !!job.repo) : c === hand && typeof handed === "string" ? handed : "Not done: one call to the Mac at a time, alone.");
      const answered = (c: { call_id: string }, output: string) => ({ type: "function_call_output" as const, call_id: c.call_id, output });
      // The tools it asked for run here, between steps; then the next step starts.
      const req = await request(job, [], t, stop, say);
      const { p, env: theirs, grants } = req;
      // Told to write what it has; the check of a report written so is not told again, and may look things up.
      const wraps = !!cut && !job.draft;
      const resumed = onPlan ? await pickUp(req, { after: id }, wraps ? "none" : "auto").catch(parked) : null;
      // What it shared in that step is not on the board yet: it goes there with it.
      const given = t === undefined ? [] : sharedIn(calls);
      if (resumed && "unnoted" in resumed) return goOn(job, "", usage, stop, say);
      if (resumed) return "kind" in resumed ? resumed : { kind: "continued", responseId: resumed.responseId, usage, ...took(resumed), ...(resumed.untold ? { untold: true as const } : {}), ...(resumed.noting ? { fresh: "noting" as const } : {}), ...(given.length ? { shared: given, saw: (job.team ?? job.help)!.chains[t!]!.seen } : {}) };
      // Out of its budget: nothing more is run, and it writes what it has, its helpers' reports with it.
      if (cut && wraps) {
        const unrun = calls.map((c) => answered(c, c.call_id === job.help?.call || c.call_id === job.mac?.call ? (reports.get(c.call_id) ?? NOT_RUN) : NOT_RUN));
        const end = await send(req, [...unrun, ...told, ...wrap], { after: id }, "none", all).catch(parked);
        return "kind" in end ? end : { kind: "continued", responseId: end.responseId, usage, ...took(end) };
      }
      // A team's share_findings: posted by lib/jobs.ts teamStep, answered with what the others shared.
      const shared: string[] = [];
      const byName = new Map(p.byName);
      for (const tool of req.own) byName.set(tool.name, tool);
      if (t !== undefined) byName.set(SHARE.name, shareTool(shareReply(job, t), shared, sharesLeft(job, t)));
      // What acts by itself is never begun twice (lib/job-chain.ts): a run cut short may have made it.
      const acts = calls.filter((c) => byName.get(c.name)?.alone);
      const begun = kept && acts.length ? await beginCalls(kept, scope, id, acts.map((c) => c.call_id)) : new Set<string>();
      // What it looked up itself, and what may have been done when it was cut short: for what it goes on from.
      if (kept && ordinary) await noteActs(kept, scope, [...searchActs(r.output), ...acts.filter((c) => begun.has(c.call_id)).map((c) => ({ name: c.name, args: c.arguments, acted: true as const, cut: true as const }))]);
      const fresh = calls.filter((c) => !begun.has(c.call_id) && !reports.has(c.call_id));
      await say?.({ doing: [...new Set(fresh.map((c) => c.name))] });
      const runThem = (some: typeof calls) => runCalls(some, byName, { env: theirs, signal: signal(stop), memory: p.memory, grants }, quiet);
      // An ordinary job's, and a helper's: kept from going round in a circle (lib/job-guards.ts), and its long answers cut (lib/job-results.ts).
      const guarded = kept && job.engine === "jarvis" ? await runGuarded(kept, scope, fresh, runThem, (name) => !!byName.get(name)?.alone) : null;
      const ran = guarded?.outputs ?? (await runThem(fresh));
      if (guarded && kept) {
        // Not what came from the workshop, nor was kept of that: a job that reads back what it wrote has not seen where it leads.
        // Nor its own list said back, or what another helper told it, until it has looked.
        const own = (c: { name: string }) => WORKSHOP_TOOLS.has(c.name) || (job.mode === "files" && c.name === "read_result") || SAID_BACK.has(c.name);
        const answerTo = new Map(ran.map((o) => ["call_id" in o ? o.call_id : "", "output" in o && typeof o.output === "string" ? o.output : ""]));
        await noteLinks(kept, scope, r.output, [], fresh.flatMap((c) => (own(c) ? [] : linksBack(c.arguments, answerTo.get(c.call_id) ?? ""))));
      }
      const outputs: OpenAI.Responses.ResponseInput = [...ran, ...[...begun].map((call_id) => answered({ call_id }, INTERRUPTED)), ...[...reports].map(([call_id, said]) => answered({ call_id }, said))];
      await p.memory.save().catch(() => {});
      await say?.({ doing: [] });
      // Full: asked for its notes, with what its tools gave, and then on in a new conversation.
      const brims = works && contextOf(usage) >= FRESH_AT;
      const full = brims && mayGoOn(job);
      // On the plan, the whole exchange goes again; at OpenAI, the chain carries it.
      const next = await send(req, [...outputs, ...told, ...(full ? [{ role: "developer" as const, content: NOTES_ASK }] : [])], { after: id }, full ? "none" : "auto", all).catch((e: unknown) => {
        if (e instanceof PlanParked) return parked(e);
        // No notes to be had; or, short of the mark, longer than its model takes.
        if (full) return noNotes(stop)(e);
        if (works && mayGoOn(job) && tooLong(e)) return null;
        throw e;
      });
      if (!next) return goOn(job, "", usage, stop, say);
      if ("kind" in next) return next;
      return { kind: "continued", responseId: next.responseId, usage, ...(full ? { fresh: "noting" as const } : brims ? { fresh: "spent" as const } : {}), ...took(next), ...(guarded?.stuck ? { stuck: true as const } : {}), ...(calls.some((c) => c.name === SHARE.name) ? { shared, saw: (job.team ?? job.help)?.board.length ?? 0 } : {}) };
    },

    async cancel(job) {
      // A step on the plan is its job's to clear (lib/jobs.ts), and its stream was let go (stop).
      if (job.responseId && !isPlanStep(job.responseId)) await client().responses.cancel(job.responseId).catch(() => {});
    },

    async hermes(job, reference, stop) {
      // As whoever started it, like the other engines: their own Hermes memory (hermes.ts sessionKey).
      const theirs = await envFor(job);
      if (!hermes.hermesConfig(theirs)) return { ok: false, text: "Hermes is not set up" };
      // Research handed over: the person's instruction, then the report, quoted. It was written from strangers' pages, and Hermes can run commands.
      const asked =
        reference === undefined
          ? job.task
          : `${job.task}\n\n${asQuotedData("research", reference, "JARVIS, AS A RESEARCH REPORT FROM PAGES ON THE WEB (REFERENCE MATERIAL)")}`;
      try {
        const text = await hermes.ask(theirs, `${asked}\n\n${HERMES_LONG_WORK}`, { signal: signal(stop, HERMES_WAIT_MS) });
        return text.trim() ? { ok: true, text } : { ok: false, text: "Hermes answered with nothing" };
      } catch (e) {
        // Past the wait, Hermes has not failed: it carries on with nobody listening for its answer.
        if (e instanceof Error && e.name === "TimeoutError") {
          return { ok: false, late: true, text: `Hermes did not answer within ${HERMES_WAIT_MS / 60_000} minutes, so its answer will not come back here. It may still be working, and if it can, it sends its own alert when it is done.` };
        }
        return { ok: false, text: `Hermes did not answer: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
      }
    },
  };
}

/* ---------- HTTP ------------------------------------------------------------- */

const MAX_BODY = 16 * 1024;


/**
 * The panel's view: everything but the grants and the internals; of a research team, its progress. `mayKey`: of one
 * waiting for the plan, whether whoever is looking may move it to the key, with what its tokens so far would have cost there.
 */
export function jobView(j: Job, whole = false, mayKey = false) {
  const { grants: _g, responseId: _r, draft: _d, team: _t, waited: _w, ticked: _k, stuck: _s, nudged: _n, counted: _o, pinned: _p, help, told, asked, waits, cut, parked, files, ran, fresh, ...rest } = j;
  void _o;
  void _p;
  void _k;
  void _s;
  void _n;
  void _g;
  void _r;
  void _d;
  void _t;
  void _w;
  // What it cost so far, at OpenAI's prices (lib/usage.ts): the key's part of it alone; null for a model with no price.
  const cost = j.usage ? costOf(usageEntry(j, true, j.updatedAt)) : null;
  const keyCost = mayKey && parked && j.usage ? costOf({ ...usageEntry(j, true, j.updatedAt), by: (j.usage.model ?? "").replace(/^chatgpt:/, ""), key: undefined }) : null;
  const view = {
    ...rest,
    // What it set out to do: while it works, and with the whole of it; a list of thirty need not carry it.
    ...(whole || j.status === "running" ? (told ? { told: told.map((t, i) => ({ ...t, ...(heardBy(j, i) ? { helped: true as const } : {}) })).filter((t) => !t.by) } : {}) : { card: undefined, todo: undefined }),
    // What it made, to save; and what it ran: the last of it while it works, all that is kept with the whole.
    ...(files ? { files: files.map(({ n, name, size, at }) => ({ n, name, size, at })) } : {}),
    ...(ran && (whole || j.status === "running") ? { ran: whole ? ran : ran.slice(-3) } : {}),
    ...(j.team ? { team: teamView(j) } : {}),
    // Started with helpers: none until it gives its work out, then each, with its list while it works or with the whole.
    ...(help ? { helpers: helperView(help, whole || j.status === "running") } : {}),
    // What it may take, and once it is out of that, what of: it is writing what it has.
    ...(j.status === "running" && j.engine === "jarvis" ? { limits: { steps: limitsOf(j.engine, j.mac?.round).maxSteps, going: limitsOf(j.engine, j.mac?.round).going, minutes: limitsOf(j.engine, j.mac?.round).maxMs / 60_000 } } : {}),
    ...(j.status === "running" && cut ? { wrapping: cut.why } : {}),
    // Gone on in a new conversation, from its notes: how often.
    ...(fresh?.n ? { carried: fresh.n } : {}),
    // What it asks and has not had, for whoever is looking to answer; all of it, with the whole.
    ...(j.status === "running" && openQuestions(asked).length ? { asks: openQuestions(asked).map(({ id, at, text, choices }) => ({ id, at, text, choices })) } : {}),
    ...(whole && asked ? { asked } : {}),
    ...(waits && !parked ? { waiting: { for: "you" as const, until: waits.since + ASK_MS } } : {}),
    ...(parked ? { waiting: { for: "plan" as const, until: parked.until, ...(mayKey ? { key: { soFar: keyCost } } : {}) } } : {}),
    cost,
  };
  return whole ? view : { ...view, result: undefined, hasResult: !!j.result };
}

export async function handleJobs(req: Request, env: Env, url: URL, principal: Principal): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/api/v1/jobs" && p !== "/api/v1/jobs/cancel" && p !== "/api/v1/jobs/key" && p !== "/api/v1/jobs/card" && p !== "/api/v1/jobs/tell" && p !== "/api/v1/jobs/csv" && p !== "/api/v1/jobs/file") return null;
  const state = stateStub(env);
  if (!state) return err(503, "jobs need the STATE Durable Object");
  const grants: Grant[] = grantsOf(principal);
  const who = whoOf(principal);
  // A device sees its own jobs; a person theirs, including those they started by
  // voice (lib/context.ts). Another person's are theirs, admin or not.
  const mine = (j: Job) => (principal.kind === "device" ? j.createdBy === who : isTheirs(j.createdBy, personOf(principal)));

  // Spending the owner's key on background work is for the family, as research is, and only where the owner lets it stand in for the plan.
  const mayKey = mayFallBack(env) && allows(grants, "routines");

  if (p === "/api/v1/jobs/key") {
    if (req.method !== "POST") return err(405, "method not allowed");
    const b = await readObject(req, MAX_BODY);
    const j = await state.getJob(typeof b?.id === "string" ? b.id : "");
    if (!j || !mine(j)) return err(404, "no such job");
    if (!allows(grants, "routines")) return err(403, 'using the API key for a job needs "routines"', { need: "routines" });
    if (!mayKey) return err(400, "there is no OpenAI key that may be used in the plan's place (Settings → OpenAI)");
    if (!j.parked) return err(400, "that job is not waiting for the ChatGPT plan");
    const r = await state.jobUseKey(j.id);
    return typeof r === "string" ? err(404, r) : json({ ok: true, job: jobView(r) });
  }

  if (p === "/api/v1/jobs/card") {
    if (req.method !== "POST") return err(405, "method not allowed");
    const b = await readObject(req, MAX_BODY);
    const j = await state.getJob(typeof b?.id === "string" ? b.id : "");
    if (!b || !j || !mine(j)) return err(404, "no such job");
    const r = await state.changeJobCard(j.id, { outcome: b.outcome, limits: b.limits, assumptions: b.assumptions });
    return typeof r === "string" ? err(400, r) : json({ ok: true, job: jobView(r) });
  }

  if (p === "/api/v1/jobs/tell") {
    if (req.method !== "POST") return err(405, "method not allowed");
    const b = await readObject(req, MAX_BODY);
    const j = await state.getJob(typeof b?.id === "string" ? b.id : "");
    if (!b || !j || !mine(j)) return err(404, "no such job");
    const r = await state.tellJob(j.id, { text: b.text, question: b.question, skip: b.skip });
    return typeof r === "string" ? err(400, r) : json({ ok: true, job: jobView(r) });
  }

  // A research table's rows, as a spreadsheet opens them (lib/research-table.ts).
  if (p === "/api/v1/jobs/csv") {
    if (req.method !== "GET") return err(405, "GET only");
    const j = await state.getJob(url.searchParams.get("id") ?? "");
    const t = j && mine(j) ? await state.jobTable(j.id) : null;
    if (!j || !t) return err(404, "no such table");
    // A header carries plain letters only.
    const name = j.title.replace(/[^A-Za-z0-9 -]/g, "").trim().slice(0, 60) || "table";
    return new Response(toCsv(t.columns, t.rows), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"`, "cache-control": "no-store" },
    });
  }

  // A file it made, as it was when it gave it (lib/workshop.ts), and only if it still is that.
  if (p === "/api/v1/jobs/file") {
    if (req.method !== "GET") return err(405, "GET only");
    const j = await state.getJob(url.searchParams.get("id") ?? "");
    const f = j && mine(j) ? j.files?.find((x) => String(x.n) === url.searchParams.get("n")) : undefined;
    if (!j || !f) return err(404, "no such file");
    const cfg = workshopConfig(env);
    if (!cfg) return err(503, "the workshop it is in is not set up");
    try {
      const bytes = await givenBytes(cfg, j.id, f);
      if (!bytes) return err(409, "that file is not as the job gave it, so it is not handed over");
      return new Response(bytes, { headers: fileHeaders(f.name, bytes.byteLength) });
    } catch (e) {
      if (!(e instanceof WorkshopError)) throw e;
      return err(e.refused ? 404 : 503, e.refused ? `it is no longer kept: the workshop keeps files for ${KEPT_DAYS} days` : e.message);
    }
  }

  if (p === "/api/v1/jobs/cancel") {
    if (req.method !== "POST") return err(405, "method not allowed");
    const b = await readObject(req, MAX_BODY);
    const j = await state.getJob(typeof b?.id === "string" ? b.id : "");
    if (!j || !mine(j)) return err(404, "no such job");
    // One of its helpers, by its number; or all of it.
    const r = b?.helper === undefined ? await state.cancelJob(j.id) : await state.stopJobHelper(j.id, Number(b.helper) - 1);
    return typeof r === "string" ? err(404, r) : json({ ok: true, job: jobView(r) });
  }

  if (req.method === "GET") {
    const id = url.searchParams.get("id");
    if (id) {
      const j = await state.getJob(id);
      return j && mine(j) ? json({ job: jobView(j, true, mayKey) }) : err(404, "no such job");
    }
    return json({ jobs: (await state.listJobs()).filter(mine).map((j) => jobView(j, false, mayKey)) });
  }

  if (req.method === "DELETE") {
    const id = url.searchParams.get("id") ?? "";
    const j = await state.getJob(id);
    if (!j || !mine(j)) return err(404, "no such job");
    return json({ ok: await state.removeJob(id) });
  }

  if (req.method === "POST") {
    const b = await readObject(req, MAX_BODY);
    if (!b) return err(400, "body must be a small JSON object");
    if (b.engine === "hermes" && !allows(grants, "hermes")) return err(403, 'a Hermes job needs "hermes"', { need: "hermes" });
    // Research spends the family's monthly allowance (Settings → OpenAI), and a thorough job the stronger model: not a guest's to spend.
    if (b.engine === "research" && !allows(grants, "routines")) return err(403, 'a research job needs "routines"', { need: "routines" });
    if (b.mode === "thorough" && !allows(grants, "routines")) return err(403, 'a thorough job needs "routines"', { need: "routines" });
    // Several times an ordinary job's share of what the house pays for.
    if (b.helpers === true && !allows(grants, "routines")) return err(403, 'a job with helpers needs "routines"', { need: "routines" });
    // One kind or the other, never one quietly in place of the other (tools/jobs.ts mismatch): research makes no files and builds nothing.
    if (b.engine === "research" && (b.mode === "files" || b.mode === "build")) return err(400, 'research makes a report or a table, no other files: start it, or a job with mode "files" or "build", not both');
    if (b.engine === "hermes" && (b.mode === "files" || b.mode === "build")) return err(400, 'a Workshop job with mode "files" or "build" cannot use the Hermes engine');
    // Claude Code on a Mac is asked for in their own words in chat, where the computer scope and a linked Mac are looked at (tools/jobs.ts).
    if (b.coder !== undefined) return err(400, "coder is not chosen here: ask for Claude Code in chat");
    if (b.mode === "files" || b.mode === "build") {
      if (!allows(grants, "workshop")) return err(403, 'a job that makes files needs "workshop"', { need: "workshop" });
      if (!workshopConfig(env)) return err(400, "making files needs the workshop, which is not set up (Settings → Workshop)");
    }
    const named = [b.specialty, b.project].some((x) => typeof x === "string" && x);
    if (named && !allows(grants, "memory.read")) return err(403, 'using a specialty or a project needs "memory.read"', { need: "memory.read" });
    // Theirs, beside a search: only their own hand puts it there (the form), or their own words (tools/jobs.ts).
    if (named && (b.reach === "web" || b.mode === "build") && principal.kind === "device") return err(403, "a device's job on the web has nothing of its owner's");
    // The owner's, beside nothing: an admin's hand puts it there (the form), or their own words (tools/jobs.ts).
    if (b.repo !== undefined) {
      if (b.mode !== "build") return err(400, "repo goes with mode \"build\"");
      if (principal.kind === "device" || !grants.includes(WILDCARD)) return err(403, "a repository is an admin's to choose, signed in");
      if (typeof b.repo !== "string" || !reposOf(env).includes(b.repo)) return err(400, "that repository is not listed in Settings → GitHub");
    }
    const j = await state.createJob(b, { who, grants });
    return typeof j === "string" ? err(400, j) : json({ ok: true, job: jobView(j) }, { status: 201 });
  }
  return err(405, "method not allowed");
}
