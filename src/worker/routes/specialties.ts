import type { Env } from "../types.ts";
import { err, json, readObject } from "../lib/http.ts";
import { OWNER } from "../lib/context.ts";
import { WILDCARD, allows, type Grant } from "../lib/scopes.ts";
import { stateStub } from "../lib/state-client.ts";
import { hubStub } from "../lib/hub-client.ts";
import { MAX_FILE, MAX_OF_ONE, MAX_ZIP, importedDraft, type Draft, type Meta, type Provenance } from "../lib/specialty-more.ts";
import { NOT_AN_ADDRESS, digestOf, fromSigned, newerOf, openHub, searchHub, signFrom } from "../lib/skill-hub.ts";
import { GONE } from "../lib/specialty-share.ts";
import { DRAFT_CHANGED, DRAFT_GONE, DRAFT_STALE, NEEDS_COMPUTER } from "../lib/specialty-drafts.ts";
import { b64u, fromB64u } from "../lib/webauthn.ts";
import { wellFormed } from "../lib/quote.ts";
import { WorkshopError, fileHeaders, workshopAsk, workshopConfig, workshopGiven } from "../lib/workshop.ts";

/**
 * Each person's own specialties, as Memory → Specialties keeps them
 * (lib/specialty-more.ts). A device only reads here (routes/memory.ts).
 *
 *   GET    /api/memory/specialties              {specialties, archived, offered, suggested}: yours, those Jarvis put away unused (lib/curator.ts),
 *                                                those others in the family shared with you (lib/specialty-share.ts), and changes
 *                                                Jarvis suggests to them (lib/specialty-drafts.ts; none to a device)
 *   GET    /api/memory/specialties?id=          {specialty, source, text?, files, before, first?}: one, whole; first, as it was before
 *                                                the first suggestion of Jarvis's for it was kept
 *   POST   /api/memory/specialties              {id?, name, when, steps, why?, text?, files?, source?, front?, from?, sig?}: written, or changed;
 *                                                one brought from elsewhere with its header and where it came from, as the Worker signed it
 *   DELETE /api/memory/specialties?id=          one forgotten
 *   POST   /api/memory/specialties/back         {id, at}: as it was before a change of it
 *   POST   /api/memory/specialties/unarchive    {id}: one put away, back
 *   POST   /api/memory/specialties/import       {name, data} → {draft, from, sig}: a SKILL.md or a zip with one, as a draft to read over; keeps nothing. Admins
 *   GET    /api/memory/specialties/hub?q=       {found, notes}: skills other agents share, or what is at an address (lib/skill-hub.ts). Admins
 *   POST   /api/memory/specialties/hub/open     {id} → {draft, from, sig}: one brought, as a draft to read over; keeps nothing. Admins
 *   POST   /api/memory/specialties/hub/update   {id} → {same} | {draft, from, sig}: a newer one of yours from there, to read over. Admins
 *   GET    /api/memory/specialties/share        {people}: who else in the family one may be shared with
 *   POST   /api/memory/specialties/share        {id, to: [person | "*"]}: offered to others in the family, each to read and keep or not
 *   GET    /api/memory/specialties/offer?id=    {draft, from}: one offered to you, whole, from the sharer's as it stands
 *   POST   /api/memory/specialties/offer        {id, keep}: kept as it was shared, or not wanted
 *   GET    /api/memory/specialties/export?id=   one as a zip other agents take
 *   GET    /api/memory/specialties/file?id=&n=  a file of one, to save
 *   GET    /api/memory/specialties/draft?job=   {draft, title}: how a finished job of yours was done, to read over; keeps nothing
 *   GET    /api/memory/specialties/suggested?id=  {draft, way, stale}: a change Jarvis suggests, with the way as it is now. Not a device
 *   POST   /api/memory/specialties/suggested    {id, baseHash, draftHash, keep}: kept as it was shown, onto the way as it was, or not
 *                                                wanted. Not a device; one held for the Mac only by whoever may use it
 */

/** A save with its files, as base64url. */
const MAX_BODY = Math.ceil(MAX_OF_ONE * 1.4) + 100_000;

const bytesOf = (v: unknown): Uint8Array | null => {
  if (typeof v !== "string" || !v) return null;
  try {
    return fromB64u(v);
  } catch {
    return null;
  }
};

export async function handleSpecialties(req: Request, env: Env, url: URL, grants: readonly Grant[], device: boolean): Promise<Response> {
  const state = stateStub(env);
  if (!state) return err(503, "specialties need the STATE Durable Object");
  const person = env.JARVIS_PERSON || OWNER;
  const p = url.pathname.slice("/api/memory/specialties".length);
  const id = url.searchParams.get("id") ?? "";
  const now = Date.now();
  // Bringing in another agent's skill: its steps are followed, and its scripts run, once it is kept.
  const admin = !device && grants.includes(WILDCARD);

  if (p === "" && req.method === "GET") {
    if (!id) {
      return json({ specialties: await state.specialtiesAll(person), archived: await state.specialtiesArchived(person), offered: await state.specialtyOffers(person, now), suggested: device ? [] : await state.specialtyDrafts(person, now) });
    }
    const w = await state.specialtyWhole(person, id);
    const first = w ? await state.specialtyFirst(person, id) : null;
    return w ? json({ specialty: w.specialty, source: w.more.source, ...(w.more.text ? { text: w.more.text } : {}), files: w.more.files, before: w.more.before, ...(first ? { first } : {}) }) : err(404, "no such specialty");
  }
  if (p === "" && req.method === "DELETE") return (await state.specialtyForget(person, id)) ? json({ ok: true }) : err(404, "no such specialty");
  if (p === "" && req.method === "POST") {
    const b = await readObject(req, MAX_BODY);
    if (!b) return err(400, "body must be a JSON object, with no more files than one may have");
    // Where a new one came from is only said of it; from a file is for whoever may import one.
    const source = b.source === "learned" ? "learned" : b.source === "imported" && grants.includes(WILDCARD) ? "imported" : "written";
    // Where one brought in came from is kept only as the Worker signed it when it was drafted (lib/skill-hub.ts); its header with it.
    let meta: Meta | undefined;
    if (source === "imported" && b.from !== undefined) {
      const from = await fromSigned(env, b.from, b.sig, now);
      if (!from) return err(400, "where it came from could not be told, or it was brought over a day ago: bring it in again");
      meta = { from, ...(typeof b.front === "string" ? { front: b.front } : {}) };
    }
    const s = await state.specialtyKeep(person, b, source, allows(grants, "workshop"), now, meta);
    return typeof s === "string" ? err(400, s) : json({ ok: true, specialty: s }, { status: b.id ? 200 : 201 });
  }

  if (p === "/unarchive" && req.method === "POST") {
    const b = await readObject(req, 4_000);
    const s = await state.specialtyUnarchive(person, typeof b?.id === "string" ? b.id : "", now);
    return typeof s === "string" ? err(409, s) : json({ ok: true, specialty: s });
  }

  if (p === "/back" && req.method === "POST") {
    const b = await readObject(req, 4_000);
    const s = await state.specialtyPutBack(person, typeof b?.id === "string" ? b.id : "", Number(b?.at), now);
    return typeof s === "string" ? err(404, s) : json({ ok: true, specialty: s });
  }

  if (p === "/import" && req.method === "POST") {
    if (!grants.includes(WILDCARD)) return err(403, "only an admin can import one");
    const b = await readObject(req, Math.ceil(MAX_ZIP * 1.4) + 10_000);
    const bytes = bytesOf(b?.data);
    if (!bytes) return err(400, `no file came, or it is over ${MAX_ZIP / 1_000_000} MB`);
    const name = typeof b?.name === "string" ? b.name : "";
    const draft = await importedDraft(name, bytes);
    if (typeof draft === "string") return err(400, draft);
    const from: Provenance = { kind: "file", identifier: wellFormed(name.slice(0, 200)) || "a file", trust: "community", sha256: await digestOf(bytes, []), at: now };
    return json({ draft, from, sig: await signFrom(env, from) });
  }

  if (p === "/hub" && req.method === "GET") {
    if (!admin) return err(403, "only an admin can bring in another agent's skill");
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 300);
    return q.length < 2 ? err(400, "say what to look for") : json(await searchHub(q, now));
  }

  if ((p === "/hub/open" || p === "/hub/update") && req.method === "POST") {
    if (!admin) return err(403, "only an admin can bring in another agent's skill");
    const b = await readObject(req, 4_000);
    const which = typeof b?.id === "string" ? b.id : "";
    if (p === "/hub/open") {
      const r = await openHub(env, which, now);
      return typeof r === "string" ? err(r === NOT_AN_ADDRESS ? 400 : 502, r) : json(r);
    }
    const from = (await state.specialtiesAll(person)).find((w) => w.id === which)?.from;
    if (!from) return err(404, "no specialty of yours by that id was brought in from elsewhere");
    const r = await newerOf(env, from, now);
    if (typeof r === "string") return err(502, r);
    return "same" in r ? json({ same: true }) : json({ ...r, draft: { ...r.draft, id: which } });
  }

  if (p === "/share") {
    if (device) return err(403, "a device does not share");
    const family = (await hubStub(env)?.familyPeople().catch(() => null)) ?? [];
    const me = family.find((x) => x.person === person);
    // A guest keeps no specialties.
    const others = me ? family.filter((x) => x.person !== person && x.role !== "guest") : [];
    if (req.method === "GET") return json({ people: others.map((x) => ({ person: x.person, name: x.name })) });
    if (req.method !== "POST") return err(405, "GET or POST");
    if (!me) return err(409, "there is no family to share it with");
    const b = await readObject(req, 20_000);
    const to = Array.isArray(b?.to) ? b.to.filter((x): x is string => typeof x === "string") : [];
    const them = others.filter((x) => to.includes("*") || to.includes(x.person));
    if (!them.length) return err(400, "say who in the family to share it with");
    const s = await state.specialtyShare(person, me.name, typeof b?.id === "string" ? b.id : "", them.map((x) => x.person), now);
    return typeof s === "string" ? err(s === "no such specialty" ? 404 : 409, s) : json({ ok: true, to: them.map((x) => x.name) });
  }

  if (p === "/offer" && req.method === "GET") {
    const r = await state.specialtyOffer(person, id, now);
    return typeof r === "string" ? err(410, r) : json({ draft: r.draft, from: r.offer.fromName });
  }

  if (p === "/offer" && req.method === "POST") {
    if (device) return err(403, "a device keeps no specialties");
    const b = await readObject(req, 4_000);
    const which = typeof b?.id === "string" ? b.id : "";
    if (b?.keep !== true) return (await state.specialtyOfferDecline(person, which)) ? json({ ok: true }) : err(410, "that is no longer offered to you");
    const r = await state.specialtyOfferKeep(person, which, allows(grants, "workshop"), now);
    return typeof r === "string" ? err(r === GONE ? 410 : 409, r) : json({ ok: true, specialty: r.specialty, left: r.left });
  }

  // A change Jarvis suggests: read on a screen, and kept only as it was read, never from what the request says it is.
  if (p === "/suggested") {
    if (device) return err(403, "a suggestion is kept by its person, on a screen");
    if (req.method === "GET") {
      const r = await state.specialtyDraftRead(person, id, now);
      return typeof r === "string" ? err(410, r) : json(r);
    }
    if (req.method !== "POST") return err(405, "GET or POST");
    const b = await readObject(req, 4_000);
    const which = typeof b?.id === "string" ? b.id : "";
    if (b?.keep !== true) return (await state.specialtyDraftDrop(person, which)) ? json({ ok: true }) : err(410, DRAFT_GONE);
    const r = await state.specialtyDraftKeep(person, which, String(b.baseHash), String(b.draftHash), allows(grants, "computer"), now);
    if (typeof r !== "string") return json({ ok: true, specialty: r });
    return err(r === DRAFT_GONE ? 410 : r === DRAFT_CHANGED || r === DRAFT_STALE ? 409 : r === NEEDS_COMPUTER ? 403 : 400, r);
  }

  if (p === "/export" && req.method === "GET") {
    const z = await state.specialtyExport(person, id);
    return z ? new Response(z.bytes as Uint8Array<ArrayBuffer>, { headers: fileHeaders(z.name, z.bytes.byteLength) }) : err(404, "no such specialty");
  }

  if (p === "/file" && req.method === "GET") {
    const f = await state.specialtyFile(person, id, Number(url.searchParams.get("n")));
    return f ? new Response(f.bytes as Uint8Array<ArrayBuffer>, { headers: fileHeaders(f.name.split("/").pop()!, f.bytes.byteLength) }) : err(404, "no such file");
  }

  if (p === "/draft" && req.method === "GET") {
    if (device) return err(403, "a job is kept by its person, not a device");
    const job = url.searchParams.get("job") ?? "";
    const d = await state.specialtyDraft(person, job, now);
    if (!d) return err(404, "no finished job of yours by that id");
    const draft: Draft & { id?: string } = { ...(d.draft?.id ? { id: d.draft.id } : {}), name: d.draft?.name ?? wellFormed(d.title.slice(0, 60)), when: d.draft?.when ?? [], steps: d.draft?.steps ?? [], ...(d.draft?.why ? { why: d.draft.why } : {}), text: "", files: [], notes: [] };
    // The scripts of it that ran and worked, as they are in its folder: shown whole before they are kept.
    const shop = allows(grants, "workshop") ? workshopConfig(env) : null;
    if (shop) {
      for (const path of d.scripts) {
        try {
          const { sha256, size } = await workshopAsk<{ sha256: string; size: number }>(shop, "give", { job, path }, AbortSignal.timeout(20_000));
          if (size <= MAX_FILE) draft.files.push({ name: path, data: b64u(await workshopGiven(shop, job, sha256, AbortSignal.timeout(20_000))) });
        } catch (e) {
          if (!(e instanceof WorkshopError)) throw e;
          draft.notes.push(`${path} could not be brought: ${e.message}.`);
        }
      }
    }
    return json({ draft });
  }
  return err(404, "no such thing here");
}
