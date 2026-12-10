import type { EventSink } from "./sse.ts";
import { citationsOf, sourcesOf } from "./links.ts";
import type { AssistOutcome } from "./assist.ts";
import { DEFAULT_ROUTER_MODEL, shouldFallBack } from "./router-model.ts";

/**
 * The router's loop: from a conversation to an answer.
 *
 * Home Assistant's Assist first where asked for; then up to MAX_STEPS model
 * hops (BROWSER_MAX_STEPS in the browser), running the tools each hop asks
 * for, until the model answers in words. Out of hops, one more, with no tools,
 * answers from what it has. Everything with a side effect (the model, the tools, memory, the
 * house connections) comes in through `deps`, so Node can test the loop with
 * fakes (test/router-loop.test.ts). routes/delegate.ts `run()` builds the real
 * ones.
 */

/** Hard ceiling on tool hops, so a confused router cannot loop forever. */
export const MAX_STEPS = 6;
/**
 * The ceiling once it is working in the browser: signing in, finding a form
 * and filling it is a press or a box a hop, and six ran out half way through.
 */
export const BROWSER_MAX_STEPS = 20;
/** And for a routine, which nobody is waiting for. */
export const ROUTINE_MAX_STEPS = 15;
/** In the browser: finding what is new and answering each of it is five or so hops a reply. */
export const ROUTINE_BROWSER_STEPS = 40;

/** What a question cost, summed over every hop, and reported with the answer. */
interface Usage {
  input: number;
  cached: number;
  written: number;
  output: number;
  hops: number;
  /** Web searches OpenAI ran for it, which it charges for by the call. */
  searches: number;
}

/** As many cited pages as an answer shows as cards. */
const MAX_LINKS = 6;

/** A tool call the model asked for. */
interface FunctionCall {
  type: "function_call";
  name: string;
  call_id: string;
  arguments: string;
}

/** As much of a model response as the loop reads. */
export interface Reply {
  id: string;
  output: readonly { type: string }[];
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  } | null;
}

/** How a question went, for whoever keeps count (usage, the shared conversation). */
export interface LoopRecord {
  /** The model that answered, or "home-assistant". */
  by: string;
  ok: boolean;
  text: string;
  usage: Usage;
  tools: string[];
  ms: number;
  /** Out of hops: an answer from what it had, not an answer to all of it. */
  ranOut?: true;
}

export interface LoopDeps {
  sink: EventSink;
  signal: AbortSignal;
  /** For the log lines: which surface asked. */
  label: string;
  /** Home Assistant's Assist, when it is to be tried first. */
  assist?: () => Promise<AssistOutcome>;
  /** Without a ChatGPT plan or an OpenAI key only Assist can answer (lib/openai-auth.ts). */
  hasKey: boolean;
  /** Tools, memory and the first input: prepareRouter, in production. */
  prepare(): Promise<{ model: string; input: unknown; save(): Promise<void> }>;
  /** Hops this question may take, when not MAX_STEPS. */
  steps?: number;
  /** And once it is in the browser or on a Mac, when not BROWSER_MAX_STEPS. */
  browserSteps?: number;
  /** One model hop. `last`: out of hops, so with no tools, told to answer from what it has. */
  ask(model: string, input: unknown, previousResponseId: string | undefined, last?: true): Promise<Reply>;
  /** Run the tools asked for; returns the next hop's input. */
  runCalls(calls: FunctionCall[]): Promise<unknown>;
  /**
   * Out of hops, before anything is said (lib/router.ts): given what the last hop said, never asked again. What is
   * said instead, what is recorded and the tool it used, when it was asked for a brief; null to say it as it is.
   */
  handOff?(said: string): Promise<{ text: string; kept?: string; tool?: string } | null>;
  /** Whatever must be let go at the end, even if preparing failed (house connections). */
  close(): Promise<void>;
  /** The chosen model was refused on the first hop and the default is taking over. */
  onFallback?(e: unknown, model: string): void;
  record?(r: LoopRecord): void | Promise<void>;
  now?(): number;
  log?(line: string): void;
}

export async function routerLoop(deps: LoopDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((l: string) => console.log(l));
  const { sink, signal } = deps;
  const started = now();
  const usage: Usage = { input: 0, cached: 0, written: 0, output: 0, hops: 0, searches: 0 };
  const used: string[] = [];
  let outcome: LoopRecord | null = null;
  const settle = (by: string, ok: boolean, text: string, ranOut?: true) => {
    outcome = { by, ok, text, usage: { ...usage }, tools: [...used], ms: now() - started, ...(ranOut ? { ranOut } : {}) };
  };
  const record = async () => {
    if (!outcome || !deps.record) return;
    try {
      await deps.record(outcome);
    } catch (e) {
      console.warn("could not record the question:", e instanceof Error ? e.message : String(e));
    }
  };

  if (deps.assist) {
    const a = await deps.assist();
    log(`assist (${deps.label}): ${a.handled ? a.kind : a.reason} ${a.ms}ms`);
    if (a.handled) {
      sink.send({ type: "result", text: a.text, model: "home-assistant", usage });
      settle("home-assistant", true, a.text);
      await record();
      return;
    }
  }
  if (!deps.hasKey) {
    // The house may still answer without one (above); everything else needs it.
    sink.send({ type: "error", text: "Jarvis has no ChatGPT plan connected and no OpenAI key, so only the house can answer right now." });
    return;
  }

  let p: Awaited<ReturnType<LoopDeps["prepare"]>>;
  try {
    p = await deps.prepare();
  } catch (e) {
    await deps.close();
    throw e;
  }
  // Where a slow answer spent its time: getting ready, each model hop, each
  // round of tools. One line per question, in the Worker's log.
  const timing = { prep: now() - started, hops: [] as number[], tools: [] as number[] };
  const logTiming = () =>
    log(`router timing: prep ${timing.prep}ms, model ${timing.hops.join("+")}ms, tools ${timing.tools.join("+") || "-"}ms`);
  // `let`, because a first hop the chosen model rejects is retried on the
  // default and the rest follows it.
  let model = p.model;
  let turn = p.input;
  let previousResponseId: string | undefined;

  const count = (res: Reply) => {
    const u = res.usage;
    usage.input += u?.input_tokens ?? 0;
    usage.cached += u?.input_tokens_details?.cached_tokens ?? 0;
    usage.written += u?.input_tokens_details?.cache_write_tokens ?? 0;
    usage.output += u?.output_tokens ?? 0;
    usage.hops += 1;
    usage.searches += res.output.filter((o) => o.type === "web_search_call").length;
  };

  try {
    // A browser or a Mac is used a look and a press at a time.
    const most = () => (used.some((name) => name.startsWith("browser_") || name === "computer") ? (deps.browserSteps ?? BROWSER_MAX_STEPS) : (deps.steps ?? MAX_STEPS));
    for (let step = 0; step < most(); step++) {
      if (signal.aborted) {
        // Cut off between hops: what the hops so far spent still counts.
        if (usage.hops) settle(model, false, "That request was cut off.");
        return;
      }

      let res: Reply;
      const hopStart = now();
      try {
        res = await deps.ask(model, turn, previousResponseId);
      } catch (e) {
        // A model picked in settings that OpenAI now refuses must not take the
        // car down with it. Hop 0 only, before any tool has run, so the retry
        // cannot repeat a side effect.
        if (!shouldFallBack(e, model, step, signal.aborted)) throw e;
        deps.onFallback?.(e, model);
        model = DEFAULT_ROUTER_MODEL;
        res = await deps.ask(model, turn, previousResponseId);
      }
      timing.hops.push(now() - hopStart);
      previousResponseId = res.id;
      count(res);
      // The search ran inside the hop, so nothing could say so while it did;
      // typed chat shows it afterwards, once a hop however many it made.
      if (res.output.some((o) => o.type === "web_search_call")) sink.send({ type: "tool", name: "web_search", phase: "done" });

      const calls = res.output.filter((o): o is FunctionCall => o.type === "function_call");

      if (!calls.length) {
        logTiming();
        const text = res.output_text?.trim();
        if (used.length) sink.send({ type: "used", tools: used });
        if (text) {
          // The pages it cited, for typed chat's link cards (src/app/ui/rich.ts); everything else reads only the text.
          const links = sourcesOf(citationsOf(res.output).filter((c) => /^https:/i.test(c.url)), MAX_LINKS);
          sink.send({ type: "result", text, model, usage, ...(links.length ? { links } : {}) });
          settle(model, true, text);
        } else {
          const said = "I could not work out an answer to that.";
          sink.send({ type: "error", text: said, model, usage });
          settle(model, false, said);
        }
        return;
      }

      // Only the outputs go back; the chain carries everything else.
      for (const call of calls) if (!used.includes(call.name)) used.push(call.name);

      /*
       * Together, not one after another (runCalls). Calls issued in one
       * response cannot depend on each other — the model has none of their
       * results yet — so awaiting them in turn only made the driver wait for
       * the SUM.
       */
      const toolStart = now();
      turn = await deps.runCalls(calls);
      timing.tools.push(now() - toolStart);
    }

    // Out of hops. What its tools found used to be thrown away with them: one more, with none, answers from it.
    if (signal.aborted) {
      settle(model, false, "That request was cut off.");
      return;
    }
    const closing = now();
    const res = await deps.ask(model, turn, previousResponseId, true);
    timing.hops.push(now() - closing);
    count(res);
    let text = res.output_text?.trim();
    // Its brief taken out, and a job started with it where that is in order: before the answer goes.
    let kept: string | undefined;
    const h = deps.handOff ? await deps.handOff(text ?? "") : null;
    if (h) {
      text = h.text.trim();
      kept = h.kept;
      if (h.tool && !used.includes(h.tool)) used.push(h.tool);
    }
    logTiming();
    log(`router out of hops (${deps.label}): ${used.join(",")}`);
    if (used.length) sink.send({ type: "used", tools: used });
    const said = text || "I got stuck working that one out. Ask me again in a moment.";
    if (text) sink.send({ type: "result", text: said, model, usage });
    else sink.send({ type: "error", text: said, model, usage });
    settle(model, !!text, kept ?? said, true);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("delegate failed:", msg);
    // Returning silently on abort left the car with a closed stream and no
    // explanation, which reads to the driver as Jarvis simply giving up. Say
    // something whenever the stream is still open, whatever the cause.
    const said = signal.aborted ? "That request was cut off before your home answered." : spokenFailure(msg);
    if (!sink.isClosed) {
      // The plan's usage limit is a limit, not a failure: typed chat shows it as a notice (src/app/chat.ts).
      sink.send({ type: "error", text: said, detail: msg.slice(0, 300), aborted: signal.aborted, model, usage, ...(/ChatGPT plan: limit/.test(msg) ? { limit: "chatgpt" } : {}) });
    }
    settle(model, false, said);
  } finally {
    const closing = deps.close();
    // Persist once, at the end. Saving inside each tool would mean a KV write
    // per hop, and a turn that saves three facts should cost one write, not
    // three. A failed save must not turn a good answer into an error, so it is
    // logged rather than thrown — the answer was already spoken by then.
    try {
      // Deliberately not gated on signal.aborted: if the user taught Jarvis
      // something and then ended the session, the fact was still learned and
      // must still be kept.
      await p.save();
    } catch (e) {
      console.error("memory save failed:", e instanceof Error ? e.message : String(e));
    }
    await closing;
    await record();
  }
}

/**
 * What to say when the router loop itself fails.
 *
 * Tool failures never reach here — callTool catches them and hands the reason
 * to the router, which says it properly — so what does is the OpenAI call. This
 * used to blame the home system for everything, so an expired key or an empty
 * account was announced as Home Assistant refusing credentials, and the user
 * went to debug the wrong thing.
 */
export function spokenFailure(msg: string): string {
  // The owner's ChatGPT plan said no, and the key was not to be used (lib/openai-auth.ts).
  if (/ChatGPT plan: limit/.test(msg)) return "The ChatGPT plan's usage limit is reached, so I cannot work that out until it resets.";
  if (/ChatGPT plan: (signin|not_eligible)/.test(msg)) return "The ChatGPT plan is not connected properly; it needs to be connected again in Settings.";
  if (/ChatGPT plan:/.test(msg)) return "The ChatGPT plan is not answering properly right now. Try again in a moment.";
  if (/insufficient_quota|exceeded your current quota|billing/i.test(msg)) {
    return "My OpenAI account is out of credit, so I cannot work that out right now.";
  }
  if (/\b401\b|incorrect api key|invalid_api_key/i.test(msg)) {
    return "OpenAI refused my key, so I cannot work that out right now.";
  }
  if (/\b429\b|rate limit/i.test(msg)) return "OpenAI is rate-limiting me. Try again in a moment.";
  if (/\b5\d\d\b|overloaded|timed? ?out|fetch failed|network/i.test(msg)) {
    return "OpenAI is not answering properly right now. Try again in a moment.";
  }
  return "Something went wrong while I was working that out.";
}
