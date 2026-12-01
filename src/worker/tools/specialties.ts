import type { Tool } from "./registry.ts";
import { stateStub } from "../lib/state-client.ts";
import { OWNER } from "../lib/context.ts";

/**
 * Learning now, and forgetting a specialty (lib/specialties.ts): a way of
 * doing something done the same way again.
 *
 * Jarvis learns by itself (lib/learning.ts): now and then, with nobody
 * asking, it looks back over what was said and done and keeps what will help.
 * learn_now has it look back at once: when the person says "learn this",
 * "remember how to do that", "save this as my Monday report", or when the
 * router has worked something out worth keeping, as Hermes's own agent saves
 * a skill as it goes. What is kept is held by code, whoever asked
 * (lib/learning.ts check), and shown in Chat as Learned.
 *
 * Only from a turn with a person's own words in it (ToolContext.asked): never
 * a routine, a tile or a bot, which would have Jarvis learn on every run. Jobs
 * are never offered it (lib/jobs.ts READ_TOOLS): a job is looked back on as it
 * ends (state.ts).
 */

const said = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export const learnNow: Tool = {
  name: "learn_now",
  scope: "memory.write",
  pace: "fast",
  description:
    "Look back now over what was just said and done, and keep what will help next time: facts about the user, and " +
    "how to do this kind of task for them (a specialty). When the user asks ('learn this', 'save this as my Monday " +
    "report', 'remember how to do that'), or when you have worked out a way worth keeping. Jarvis also does this by itself.",
  parameters: {
    type: "object",
    properties: {
      what: { type: ["string", "null"], description: "What to learn, in a line: the user's words, or what you worked out. Null for all of it." },
    },
    required: ["what"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const state = stateStub(ctx.env);
    if (!state) return "Nothing can be learned on this deployment: it has no state object.";
    const asked = ctx.asked;
    if (!asked) return "Not now: learning starts only from what a person says themselves.";
    const what = typeof args.what === "string" ? args.what.trim().slice(0, 400) : "";
    // Their words only as they said them: a paraphrase is Jarvis's note.
    const hint = what ? { text: what, theirs: said(asked).includes(said(what)) } : null;
    // What this turn has done so far goes with it: the look back begins before the turn ends and is noted (lib/router.ts).
    const r = await state.learnNow(ctx.env.JARVIS_PERSON || OWNER, hint, ctx.soFar?.() ?? null, Date.now());
    return r === "learning"
      ? "Looking back over it now, by itself: what is kept will show in Chat as Learned, and in Memory. Say so briefly."
      : `Not now: ${r}. Say so.`;
  },
};

export const specialtyForget: Tool = {
  name: "specialty_forget",
  scope: "memory.write",
  pace: "fast",
  description: "Forget a saved specialty, by its name, when the user asks.",
  parameters: {
    type: "object",
    properties: { name: { type: "string", description: "Its name." } },
    required: ["name"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const state = stateStub(ctx.env);
    if (!state) return "Specialties cannot be kept on this deployment: it has no state object.";
    const name = typeof args.name === "string" ? args.name.trim() : "";
    return (await state.specialtyForget(ctx.env.JARVIS_PERSON || OWNER, name)) ? `Forgot the specialty "${name}".` : `No specialty is called "${name}".`;
  },
};

/**
 * One read whole in chat, by its name in the list a question is given
 * (lib/specialties.ts specialtyIndex), as Hermes's agent reads a skill it was
 * told the name of. Only in a person's own question: a routine, a bot or a
 * relayed question (no ctx.asked) never reads one Jarvis learned by itself,
 * which nobody approved. Not `reads`: no Home tile runs it with nobody there.
 */
export const specialtyRead: Tool = {
  name: "specialty_read",
  scope: "memory.read",
  pace: "fast",
  description: "Read one of the user's specialties whole, by its name as listed: its steps, notes and why; or a file of it its notes send you to. When one listed fits what they ask, before doing it.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Its name, as listed." },
      file: { type: ["string", "null"], description: "A file with it, by name. Null for the specialty itself." },
    },
    required: ["name", "file"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const state = stateStub(ctx.env);
    if (!state) return "Specialties cannot be kept on this deployment: it has no state object.";
    const name = typeof args.name === "string" ? args.name.trim() : "";
    const file = typeof args.file === "string" ? args.file.trim() : "";
    return (await state.specialtyRead(ctx.env.JARVIS_PERSON || OWNER, name, file, !ctx.asked, Date.now())) ?? `No specialty is called "${name}".`;
  },
};

export const specialtyTools = [learnNow, specialtyRead, specialtyForget];
