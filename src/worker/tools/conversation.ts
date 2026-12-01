import type { Tool } from "./registry.ts";
import { stateStub } from "../lib/state-client.ts";
import { asQuotedData } from "../lib/quote.ts";
import { localeOf } from "../lib/locale.ts";
import { OWNER } from "../lib/context.ts";

/**
 * "What did you say last week about the insurance?"
 *
 * A question carries only the last twenty turns of the past three hours
 * (src/app/history.ts), while the chat keeps a year, with a full-text index
 * (lib/conversation.ts, lib/transcript.ts). This reads back into it, only
 * when the person refers to something said before: nothing is added to every
 * question, and it costs nothing until it is asked for. By words, between
 * days, or around one message it found before. With memory.read, as the
 * conversation shared between devices (lib/shared.ts): it says as much about
 * the person as memory does.
 *
 * Quoted as data: Jarvis's answers carry what others wrote (a mail it read
 * out, what a routine found).
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{6,64}$/;

export const lookBackTool: Tool = {
  name: "look_back",
  scope: "memory.read",
  pace: "fast",
  reads: true,
  description:
    "Search the user's earlier conversation with you, kept a year. Use it when they refer to something said before " +
    "that is not in the conversation you have: \"what did you say last week about the insurance\". Each line starts " +
    "with its id: give one as around to read either side of it. Not for facts saved with remember: recall has those.",
  parameters: {
    type: "object",
    properties: {
      words: { type: ["string", "null"], description: "Words likely said, e.g. 'insurance renewal'. Null for the latest." },
      from: { type: ["string", "null"], description: "First day, YYYY-MM-DD, or null." },
      to: { type: ["string", "null"], description: "Last day, YYYY-MM-DD, or null." },
      around: { type: ["string", "null"], description: "A line's id, or null." },
    },
    required: ["words", "from", "to", "around"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const state = stateStub(ctx.env);
    if (!state) return "No conversation is kept on this deployment: it has no state object.";
    const words = typeof args.words === "string" ? args.words : "";
    const day = (v: unknown) => (typeof v === "string" && DAY.test(v) ? v : null);
    const days = { from: day(args.from), to: day(args.to) };
    const around = typeof args.around === "string" && ID.test(args.around) ? args.around : null;
    if (!words.trim() && !days.from && !days.to && !around) return "Say what to look for, which days, or around which line.";
    const { timeZone } = localeOf(ctx.env);
    const found = await state.conversationLookBack(ctx.env.JARVIS_PERSON || OWNER, words, days, around, timeZone, Date.now());
    if (!found.length) return around ? "No line with that id is kept." : "Nothing like that in the conversation kept.";
    const when = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const lines = found.map((s) => `${s.id} [${when.format(s.at)}] ${s.routine ? `Routine "${s.routine.name}"` : s.alert ? `Alert "${s.alert.title}"` : s.role === "user" ? "User" : "Jarvis"}: ${s.text}`);
    return asQuotedData("earlier conversation", lines.join("\n"), "THE USER AND YOU, EARLIER");
  },
};
