import type { Env } from "../types.ts";
import { err, json } from "../lib/http.ts";
import { personOf, type Principal } from "../lib/auth.ts";
import { stateStub } from "../lib/state-client.ts";
import { bookOf, isTheirs } from "../lib/context.ts";
import { SETTINGS } from "../lib/settings.ts";
import { localeOf } from "../lib/locale.ts";
import { dayOf } from "../lib/usage.ts";
import { jobView } from "./jobs.ts";
import { JARVIS_VERSION } from "./version.ts";
import { viewOf } from "../lib/proposals.ts";
import type { Said } from "../lib/conversation.ts";
import type { StateApi } from "../lib/state-host.ts";

/** Rows of the conversation read at a time: a year of a busy person's is far more than one call should carry. */
const PAGE = 2000;

/** The whole year of their conversation kept (lib/conversation.ts), read a page at a time. */
async function yearOf(state: StateApi, me: string, now: number): Promise<Said[]> {
  const all: Said[] = [];
  for (let after = 0; ; ) {
    const page = await state.conversationPage(me, after, PAGE, now);
    all.push(...page.map((r) => r.s));
    if (page.length < PAGE) return all;
    after = page[page.length - 1]!.n;
  }
}

/**
 *   GET /api/export   everything Jarvis keeps of the asker, as one JSON file
 *
 * Their memory (and the family's shared book, for one in a family), their
 * specialties, projects, past attempts, routines, panels, the year of conversation kept, jobs and what they proposed, and the household's settings with
 * no secret among them: a secret is never sent to the browser, here as in
 * Settings. Admins only (lib/scopes.ts), and only their own: nobody else's
 * words are in it.
 *
 * The state is read directly, not through MemoryStore, which reads a failure
 * as an empty memory: an export that came back empty without saying so would
 * mislead.
 */
export async function handleExport(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (req.method !== "GET") return err(405, "GET only");
  const state = stateStub(env);
  if (!state) return err(503, "the export needs the STATE Durable Object");
  const me = personOf(principal);
  const book = bookOf(env.JARVIS_PERSON);
  const now = Date.now();
  const [memory, reference, familyMemory, familyReference, routines, panels, conversation, jobs, saved, specialties, archived, past, proposals, projects] = await Promise.all([
    state.loadMemory(book),
    state.loadReference(book),
    env.JARVIS_FAMILY ? state.loadMemory(env.JARVIS_FAMILY) : null,
    env.JARVIS_FAMILY ? state.loadReference(env.JARVIS_FAMILY) : null,
    state.listRoutines(),
    state.panelsOf(me),
    yearOf(state, me, now),
    state.listJobs(),
    state.getSettings(),
    state.specialtiesAll(me),
    state.specialtiesArchived(me),
    state.episodesOf(me, now),
    state.proposalsOf(me, now),
    state.projectsOf(me),
  ]);
  // With its notes; its files are the zip Memory → Specialties saves of each.
  const ways = await Promise.all(specialties.map(async (s) => ({ ...s, text: (await state.specialtyWhole(me, s.id))?.more.text ?? null })));
  // Only what Settings would show as a value: a secret's never, nor a name no setting has.
  const plain = new Set(SETTINGS.filter((s) => s.kind !== "secret").map((s) => s.name));
  const settings = Object.fromEntries(Object.entries(saved).filter(([name]) => plain.has(name)).map(([name, s]) => [name, s.v]));
  const bundle = {
    version: JARVIS_VERSION,
    exportedAt: new Date(now).toISOString(),
    person: me,
    memory: { facts: memory.facts, trash: memory.trash, reference: reference.facts },
    family: familyMemory && familyReference ? { facts: familyMemory.facts, trash: familyMemory.trash, reference: familyReference.facts } : null,
    routines: routines.filter((r) => isTheirs(r.createdBy, me)),
    panels,
    specialties: ways,
    // Those Jarvis learned and put away unused (lib/curator.ts): their steps; their notes come back with them.
    specialtiesArchived: archived,
    past,
    projects,
    conversation,
    jobs: jobs.filter((j) => isTheirs(j.createdBy, me)).map((j) => jobView(j, true)),
    // Without the grants each would run with: what it was, not what it could reach.
    proposals: proposals.map(viewOf),
    settings,
  };
  const day = dayOf(now, localeOf(env).timeZone);
  return json(bundle, { headers: { "content-disposition": `attachment; filename="jarvis-export-${day}.json"` } });
}
