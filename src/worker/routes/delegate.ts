import type { Env } from "../types.ts";
import { err } from "../lib/http.ts";
import { SseStream, type EventSink } from "../lib/sse.ts";
import { buildHistory, type Turn } from "../lib/history.ts";
import { originOf } from "../lib/shared.ts";
import { personOf, type Principal } from "../lib/auth.ts";
import { OWNER } from "../lib/context.ts";
import type { Grant } from "../lib/scopes.ts";
import { filesFrom, photosFrom } from "../lib/photos.ts";
import { run, type RunOptions } from "../lib/router.ts";
import { notForMe } from "../lib/glasses.ts";
import { handOffKeyOf } from "../lib/handoff.ts";

export async function handleDelegate(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  grants: readonly Grant[],
  principal: Principal,
): Promise<Response> {
  if (req.method !== "POST") return err(405, "method not allowed");
  // No OpenAI key is not refused here: Home Assistant's Assist can still
  // answer a typed house request, and run() says plainly what cannot be.

  let body: { transcript?: unknown; delegationId?: unknown; liveConnection?: unknown; images?: unknown; files?: unknown; surface?: unknown; origin?: unknown; openMic?: unknown };
  try {
    body = await req.json();
  } catch {
    return err(400, "body is not valid JSON");
  }
  // null is JSON too, and the rest reads fields off it.
  if (body === null || typeof body !== "object") return err(400, "body must be a JSON object");

  const turns = normaliseTranscript(body.transcript);
  if (!turns.length) return err(400, "transcript is empty");

  const sse = new SseStream();
  const ac = new AbortController();
  const startedAt = Date.now();

  /*
   * If nothing can receive the answer any more, stop working for it.
   *
   * Note what this does NOT mean. The client keeps this fetch open even while
   * it tears the voice session down — the session is what costs $0.05 a minute;
   * an idle HTTP stream costs nothing. So an abort here is a real departure,
   * not a cost-saving one, and there is no point continuing.
   *
   * Work cannot outlive the request in any case: waitUntil is for cleanup, and
   * the runtime cancels anything still running a short while after the
   * invocation ends. Measured, not assumed.
   */
  req.signal.addEventListener("abort", () => {
    console.warn(`delegate: client gone after ${Date.now() - startedAt}ms`);
    ac.abort();
  });

  // A photo the user took with the phone to ask about, in a live session; or photos and files attached in the chat.
  const images = photosFrom(body.images);
  const files = body.surface === "chat" ? filesFrom(body.files) : [];
  const origin = originOf(principal, body.origin);
  /*
   * Out of hops, the rest may go to a background job that only reads (lib/router.ts handOff), when the owner turned
   * it on (JOB_HANDOFF), and only for the owner themselves, signed in on a screen of theirs (personOf; never a
   * device, a bot or a member): the app's live voice, which sends no surface, with its microphone closed, or its
   * typed chat; with nothing attached. Nothing the request says of itself is taken as consent beyond that.
   * And only with the asking's own id (lib/handoff.ts handOffKeyOf: connection + GPT-Live delegation, or typed chat's own for
   * that submission, on that screen), so the same asking sent again finds its job rather than making another. Without
   * one, or with the old fixed "typed", the answer is as with it off.
   */
  const key = handOffKeyOf(body.surface, origin, body.delegationId, body.liveConnection);
  const handOff =
    env.JOB_HANDOFF === "1" && principal.kind !== "device" && personOf(principal) === OWNER && !!origin &&
    (body.surface === undefined || body.surface === "chat") && body.openMic === undefined &&
    body.images === undefined && body.files === undefined && !!key;
  const opts: RunOptions = {
    ...(images.length ? { images } : {}),
    ...(files.length ? { files } : {}),
    // Typed chat (src/app/chat.ts): written for reading, not for GPT-Live to say.
    ...(body.surface === "chat" ? { surface: "chat" as const, assist: true } : {}),
    // One conversation across the user's devices (lib/shared.ts).
    ...(origin ? { origin } : {}),
    // Their own asking, in a live session or typed: a habit may be offered as a routine (lib/habits.ts).
    habit: true,
    // A live voice on glasses whose microphone hears everyone: the router judges again (RunOptions.openMic).
    ...(body.openMic === true ? { openMic: true } : {}),
    ...(handOff && key ? { handOff: key } : {}),
    waitUntil: (p) => ctx.waitUntil(p),
  };
  /*
   * Not awaited — the response must start streaming immediately so the first
   * progress note reaches the driver while the work is still running — but
   * registered with waitUntil. Without it the runtime may tear the Worker down
   * as soon as the client disconnects, and the write that saves memory would be
   * killed half-way: a fact remembered during a drive was gone by the next one.
   * It does not keep the work alive indefinitely (see the note above).
   */
  ctx.waitUntil(run(env, turns, opts.openMic ? notForMeSink(sse) : sse, ac.signal, grants, opts).finally(() => sse.close()));

  return sse.response();
}

/**
 * For an open microphone: the router's word for "not said to me" (lib/glasses.ts)
 * never reaches the live voice to be said. With no tool run, the result says so
 * (notForMe), for the app to tell the live voice silently; after one, it is only
 * emptied, as what was done stays to be said.
 */
function notForMeSink(sse: EventSink): EventSink {
  let tools: unknown[] = [];
  return {
    send(ev) {
      if (ev.type === "used" && Array.isArray(ev.tools)) tools = ev.tools;
      if (ev.type === "result" && typeof ev.text === "string" && notForMe(ev.text)) {
        return sse.send({ ...ev, text: "", ...(tools.length ? {} : { notForMe: true }) });
      }
      sse.send(ev);
    },
    get isClosed() {
      return sse.isClosed;
    },
  };
}

function normaliseTranscript(raw: unknown): Turn[] {
  // Reuse the validator that already guards the reconnect path, then flatten
  // back to plain turns. Nothing from the car becomes a developer message.
  const items = buildHistory(raw);
  if (!items) return [];
  return items.map((i) => ({
    role: i.role === "assistant" ? ("assistant" as const) : ("user" as const),
    text: (i.content as { text: string }[])[0]!.text,
  }));
}
