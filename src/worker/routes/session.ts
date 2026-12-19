import { openaiBase } from "../lib/openai-base.ts";
import OpenAI from "openai";
import type { Env } from "../types.ts";
import { json, err, redact } from "../lib/http.ts";
import { isClientKind, jarvisPrompt } from "../lib/prompt.ts";
import { buildHistory, openingEvent, openingOf, withOpening } from "../lib/history.ts";
import { liveModel } from "../lib/router-model.ts";

/** Confirmed against openai@7 `BuiltInVoice`. Default is `marin`. */
export const VOICES = [
  "alloy", "ash", "ballad", "beacon", "bossa", "cedar", "cinder", "coral",
  "delta", "echo", "gleam", "marin", "meridian", "quartz", "ripple", "sage",
  "shimmer", "stone", "tempo", "verse", "vesper", "willow",
] as const;

const DEFAULT_VOICE = "cedar";

/**
 * Relay the browser's SDP offer to GPT-Live and hand back the answer.
 *
 * GPT-Live has no ephemeral client secret: the server creates the session with
 * the offer inline, so the OpenAI key never reaches the car.
 *
 * With `opening` ({id, title, text}, an alert of theirs), the session is one
 * the phone opened to say that alert and hear the reply: it is last in the
 * history, and the answer carries `first`, the event to send on oai-events as
 * soon as it opens, which has Jarvis say it (lib/history.ts openingEvent).
 */
export async function handleSession(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return err(405, "method not allowed");
  if (!env.OPENAI_API_KEY) return err(503, "OPENAI_API_KEY is not configured");

  let body: { sdp?: unknown; voice?: unknown; history?: unknown; client?: unknown; opening?: unknown };
  try {
    body = await req.json();
  } catch {
    return err(400, "body is not valid JSON");
  }
  // null is JSON too, and the rest reads fields off it.
  if (body === null || typeof body !== "object") return err(400, "body must be a JSON object");
  if (typeof body.sdp !== "string" || !body.sdp.includes("v=0")) {
    return err(400, "missing or malformed sdp offer");
  }

  const voice =
    typeof body.voice === "string" && (VOICES as readonly string[]).includes(body.voice)
      ? body.voice
      : DEFAULT_VOICE;

  // Where this session is running. The car is the default because it is the
  // one place Jarvis is used without a spare hand to correct it.
  const clientKind = isClientKind(body.client) ? body.client : "car";

  const opening = body.opening == null ? null : openingOf(body.opening);
  if (body.opening != null && !opening) return err(400, "opening must be {id, title, text}: an alert's");
  const input = opening ? withOpening(buildHistory(body.history), opening) : buildHistory(body.history);
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, baseURL: openaiBase(env) });

  try {
    const result = await client.live.create({
      session: {
        model: liveModel(env.LIVE_MODEL),
        instructions: jarvisPrompt(clientKind, { agentName: env.JARVIS_AGENT_NAME, personName: env.JARVIS_PERSON_NAME, alert: !!opening }),
        audio: { output: { voice } },
        // Client delegation: this app handles tool work, which is what lets the
        // Worker run MCP and speak progress during a slow Hermes call.
        delegation: { type: "client" },
        // Present on a reconnect, and with an opening. GPT-Live has no resume endpoint,
        // so a dropped session is replaced by a new one carrying the transcript.
        ...(input ? { input } : {}),
        // The car browser is an untrusted frontend on a public URL, so allow it
        // only the events it actually needs. Server events stay open for now
        // because Phase 1 exists to observe the raw event stream.
        client: {
          data_channel: {
            allowed_client_events: [
              "session.commentary.append",
              "session.thinking.append",
              "session.input_audio.mute",
              "session.input_audio.unmute",
              "session.close",
            ],
            allowed_server_events: "all",
          },
        },
        store: false,
      },
      transport: { type: "webrtc", sdp: body.sdp },
    });

    return json({
      sdp: result.transport.sdp,
      sessionId: result.session.id,
      voice,
      restoredTurns: input?.length ?? 0,
      ...(opening ? { first: openingEvent(opening) } : {}),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("live.create failed:", msg);
    // Surface the reason — this is the call most likely to fail in the car, and
    // a bare 500 would leave nothing to debug from the driver's seat. Redacted
    // first: OpenAI's message can quote the key it was given (index.ts).
    return err(502, "could not start the Live session", { detail: redact(msg).slice(0, 400) });
  }
}
