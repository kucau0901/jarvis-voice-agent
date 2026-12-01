// GET /api/export (routes/export.ts): everything kept of the asker, and of
// nobody else, as one file, with no secret in it.
import { handleExport } from "../src/worker/routes/export.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 300) : "");
  }
}

const calls: { m: string; args: unknown[] }[] = [];
const answers: Record<string, (...args: unknown[]) => unknown> = {
  loadMemory: (book) => ({ rev: 1, facts: [{ id: "f1", text: `a fact in ${String(book) || "the owner's"} book` }], trash: [] }),
  loadReference: () => ({ rev: 1, facts: [{ id: "r1", text: "a reference" }] }),
  listRoutines: () => [{ id: "rt_1", name: "Mine", createdBy: "u_sam" }, { id: "rt_2", name: "Theirs", createdBy: "u_other" }],
  panelsOf: (p) => [{ id: "p_1", title: `${String(p)}'s panel`, items: [], at: 0 }],
  // The year kept, a page at a time: one page here.
  conversationPage: (p, after) => (after === 0 ? [{ n: 1, s: { id: "c_1", at: 1, role: "user", text: `said by ${String(p)}` } }] : []),
  listJobs: () => [
    { id: "j1", title: "Mine", task: "t", engine: "jarvis", status: "done", createdBy: "u_sam", grants: ["*"], responseId: "resp_secretish", draft: { text: "d" }, createdAt: 1, updatedAt: 2 },
    { id: "j2", title: "Theirs", task: "t", engine: "jarvis", status: "done", createdBy: "u_other", grants: ["*"], createdAt: 1, updatedAt: 2 },
  ],
  proposalsOf: (p) => [{ id: "a0123456789abcdefghjk", who: "u_sam~d_x", person: String(p), from: { kind: "job", id: "j1", title: "Mine" }, says: "Car: lock", why: "From your job “Mine”", action: { tool: "car_command", args: {} }, risk: "reversible", grants: ["*"], createdAt: 1, expires: 2, state: "pending" }],
  specialtiesAll: (p) => [{ id: "s1", name: `${String(p)}'s report`, when: [], steps: ["x"], source: "written", more: true, files: [{ n: 1, name: "a.py", size: 3 }], before: 0 }, { id: "s2", name: "Short", when: [], steps: ["y"], source: "answer", more: false, files: [], before: 0 }],
  specialtyWhole: (_p, id) => ({ specialty: { id }, more: { source: "written", ...(id === "s1" ? { text: "Mind the VAT." } : {}), files: [], before: [], next: 1 } }),
  projectsOf: (p) => [{ id: "p1", name: `${String(p)}'s kitchen`, rules: ["Prices in ringgit"], files: [{ n: 1, name: "a.pdf", size: 3, at: 1 }], next: 2, createdAt: 1, updatedAt: 1 }],
  getSettings: () => ({ OPENAI_API_KEY: { v: "sk-test-secret-value", at: 1 }, HA_TOKEN: { v: "ha-test-secret-value", at: 1 }, TIMEZONE: { v: "Asia/Kuala_Lumpur", at: 1 }, NOT_A_SETTING: { v: "x", at: 1 } }),
};
const stub = new Proxy({}, {
  get: (_t, m) => (m === "then" ? undefined : async (...args: unknown[]) => (calls.push({ m: String(m), args }), answers[String(m)]?.(...args))),
});
const STATE = { idFromName: () => "j", get: () => stub };
type Book = { facts: { text: string }[]; reference: unknown[] };
type Bundle = { specialties: { name: string; text: string | null; files: { name: string }[] }[]; memory: Book; family: Book | null; routines: { id: string }[]; jobs: Record<string, unknown>[]; proposals: Record<string, unknown>[]; conversation: { text: string }[]; settings: Record<string, unknown> };
const get = (env: Record<string, unknown>, principal: unknown, method = "GET") =>
  handleExport(new Request("https://j.test/api/export", { method }), { STATE, TIMEZONE: "Asia/Kuala_Lumpur", ...env } as never, principal as never);

console.log("an export");
{
  const member = { kind: "member", id: "u_sam", role: "admin", scopes: ["*"], session: "s1" };
  const r = await get({ JARVIS_PERSON: "u_sam", JARVIS_FAMILY: "fam:s_test", HA_TOKEN: "ha-env-secret", JARVIS_SHARED_SECRET: "OWNERKEY12345678" }, member);
  const text = await r.text();
  const b = JSON.parse(text) as Bundle;
  check("a file to save", r.status === 200 && /^attachment; filename="jarvis-export-\d{4}-\d{2}-\d{2}\.json"$/.test(r.headers.get("content-disposition") ?? ""), r.headers.get("content-disposition"));
  check("their own memory, by their book, and the family's", b.memory.facts[0]!.text === "a fact in u_sam book" && b.family?.facts[0]!.text === "a fact in fam:s_test book" && b.memory.reference.length === 1, b.memory);
  check("their panels and conversation", calls.some((c) => c.m === "panelsOf" && c.args[0] === "u_sam") && b.conversation[0]!.text === "said by u_sam");
  check("their routines and jobs, nobody else's", b.routines.map((x) => x.id).join() === "rt_1" && b.jobs.map((x) => x.id).join() === "j1", { routines: b.routines, jobs: b.jobs });
  check("a job without its grants or internals", !("grants" in b.jobs[0]!) && !("responseId" in b.jobs[0]!) && !("draft" in b.jobs[0]!), b.jobs[0]);
  check("what their jobs proposed, without the grants each would run with", b.proposals.length === 1 && b.proposals[0]!.says === "Car: lock" && !("grants" in b.proposals[0]!) && !("who" in b.proposals[0]!) && calls.some((c) => c.m === "proposalsOf" && c.args[0] === "u_sam"), b.proposals);
  check("their specialties, each with its notes and its files' names", b.specialties.length === 2 && b.specialties[0]!.name === "u_sam's report" && b.specialties[0]!.text === "Mind the VAT." && b.specialties[0]!.files[0]!.name === "a.py" && b.specialties[1]!.text === null, b.specialties);
  check("their projects, with their files' names", JSON.stringify((b as unknown as { projects: unknown[] }).projects).includes("u_sam's kitchen") && JSON.stringify((b as unknown as { projects: unknown[] }).projects).includes("a.pdf"));
  check("settings without a secret among them", b.settings.TIMEZONE === "Asia/Kuala_Lumpur" && !("OPENAI_API_KEY" in b.settings) && !("HA_TOKEN" in b.settings) && !("NOT_A_SETTING" in b.settings), b.settings);
  check("no secret anywhere in it, saved or in the environment", !/sk-test-secret|ha-test-secret|ha-env-secret|OWNERKEY12345678/.test(text));
  calls.length = 0;
  const owner = JSON.parse(await (await get({}, { kind: "owner" })).text()) as Bundle;
  check("the owner's: the first book, and no family", owner.memory.facts[0]!.text === "a fact in the owner's book" && owner.family === null && calls.some((c) => c.m === "conversationPage" && c.args[0] === "owner"), owner.memory);
  check("read only", (await get({}, { kind: "owner" }, "POST")).status === 405);
  check("no state, said so", (await handleExport(new Request("https://j.test/api/export"), {} as never, { kind: "owner" } as never)).status === 503);
  check("for the owner and admins only", requiredScope("/api/export", "GET") === "owner");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
