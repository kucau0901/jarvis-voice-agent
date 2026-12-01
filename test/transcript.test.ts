// Each person's conversation as rows in the object's SQLite, with a
// full-text index (lib/transcript.ts): first in the test run, so a Node
// without FTS5 is found at once. What is looked for is built from words
// alone, so nothing typed is read by FTS5 as its own syntax; rows go from
// the index with the words they were indexed with; a year, then gone.
import { holds, HOLD_MS, matchOf, Transcript } from "../src/worker/lib/transcript.ts";
import type { Said } from "../src/worker/lib/conversation.ts";
import { memorySql } from "./sql.ts";

let pass = 0, fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 300) : ""); }
}

const DAY = 86_400_000;
const said = (id: string, role: Said["role"], text: string, at: number): Said => ({ id, at, role, text });
const ALL = [0, Number.MAX_SAFE_INTEGER] as const;

console.log("what is looked for");
{
  check("each word the start of one said, any of them", matchOf("car insurance") === '"car"* OR "insurance"*');
  check("one letter alone, or no word, looks for nothing", matchOf("a ?") === null && matchOf("") === null && matchOf("   ") === null);
  check("FTS5's own syntax is only words: NEAR, AND, a column, a quote, a minus",
    matchOf('NEAR(car insurance) AND text: "renew" -house') === '"near"* OR "car"* OR "insurance"* OR "and"* OR "text"* OR "renew"* OR "house"*', matchOf('NEAR(car insurance) AND text: "renew" -house'));
  check("at most twelve words", (matchOf(Array.from({ length: 20 }, (_, i) => `word${i}`).join(" ")) ?? "").split(" OR ").length === 12);
  check("how many words a text holds, each where a word starts", holds("Your car insurance renews", "insur car ouse") === 2);
  check("…with or without accents, as the index reads them", holds("Kafé di Ampang", "kafe") === 1 && holds("Kafe di Ampang", "kafé") === 1);
  check("…a word in Tamil or Hindi, its vowel signs part of it, as the index keeps them", holds("நாளை பள்ளி விடுமுறை", "பள்ளி") === 1 && holds("कल स्कूल बंद है", "स्कूल") === 1);
}

console.log("\nfound, by the index");
{
  const t = new Transcript(memorySql());
  const now = 400 * DAY;
  t.add("u_sam", [
    said("m1", "user", "When does the car insurance renew?", now - 3 * DAY),
    said("m2", "assistant", "Your car insurance renews on 3 March.", now - 3 * DAY + 1),
    said("m3", "user", "Kafé di Jalan Ampang, bila buka?", now - 2 * DAY),
    said("m4", "assistant", "Buka pukul 8 pagi.", now - 2 * DAY + 1),
  ], now);
  t.add("u_ana", [said("n1", "user", "my car insurance too", now - DAY)], now);
  const ids = (rows: { s: Said }[]) => rows.map((r) => r.s.id).join();
  check("a word's start finds it: 'insur' finds insurance", ids(t.find("u_sam", "insur", ...ALL, 10)) === "m2,m1" || ids(t.find("u_sam", "insur", ...ALL, 10)) === "m1,m2", ids(t.find("u_sam", "insur", ...ALL, 10)));
  check("only the person's own", !t.find("u_sam", "insurance", ...ALL, 10).some((r) => r.s.id === "n1") && ids(t.find("u_ana", "insurance", ...ALL, 10)) === "n1");
  check("with or without its accent: 'kafe' finds 'Kafé'", ids(t.find("u_sam", "kafe", ...ALL, 10)) === "m3");
  t.add("u_sam", [said("m5", "user", "நாளை பள்ளி விடுமுறை", now - DAY)], now);
  const tamil = t.find("u_sam", "பள்ளி", ...ALL, 10);
  check("a word in Tamil is found, and counted as held", ids(tamil) === "m5" && tamil[0]!.holds === 1, tamil);
  check("hostile words are words, and no error", t.find("u_sam", 'NEAR( " AND : - * ^ ) "car', ...ALL, 10).length === 2);
  check("most of the words first", t.find("u_sam", "car insurance buka", ...ALL, 10)[0]!.holds === 2);
  check("between two times only", ids(t.find("u_sam", "buka", now - 2 * DAY + 1, now, 10)) === "m4");
  check("nothing to look for finds nothing", t.find("u_sam", "?", ...ALL, 10).length === 0);
  check("a message sent twice is kept once", t.add("u_sam", [said("m1", "user", "When does the car insurance renew?", now)], now) === 0 && t.find("u_sam", "renew", ...ALL, 10).length === 2);
  check("…and found once", t.find("u_sam", "when", ...ALL, 10).length === 1);
}

console.log("\na year, then gone; forgotten, gone at once");
{
  const t = new Transcript(memorySql());
  const now = 900 * DAY;
  t.add("u_sam", Array.from({ length: 1200 }, (_, i) => said(`old${i}`, "user", `the old boiler ${i}`, now - HOLD_MS - DAY - i)), now - HOLD_MS - DAY);
  check("all of it there, until a message is kept after its year", t.page("u_sam", 0, 5000).length === 1200, t.page("u_sam", 0, 5000).length);
  t.add("u_sam", [said("kept", "user", "the boiler this year", now - DAY), said("new", "user", "hello", now)], now);
  check("then all older than a year goes, a batch at a time, from the index too",
    t.page("u_sam", 0, 5000).map((r) => r.s.id).join() === "kept,new" && t.find("u_sam", "boiler", ...ALL, 2000).map((r) => r.s.id).join() === "kept", t.page("u_sam", 0, 5000).length);
  t.add("u_ana", [said("a1", "user", "her boiler", now)], now);
  t.add("u_quiet", [said("q1", "user", "said once, long ago", now - HOLD_MS - DAY)], now - HOLD_MS - DAY);
  t.add("u_ana", [said("a2", "user", "anything", now)], now);
  check("one who has gone quiet does not keep theirs past the year: anyone's next message lets it go", t.page("u_quiet", 0, 10).length === 0);
  t.forget("u_sam");
  check("forgotten: none of theirs, in the table or the index", t.page("u_sam", 0, 10).length === 0 && t.find("u_sam", "boiler hello", ...ALL, 10).length === 0);
  check("…someone else's still there", t.find("u_ana", "boiler", ...ALL, 10).length === 1);
  check("how much is kept, and the database's size", t.size().messages === 2 && t.size().bytes > 0, t.size());
}

console.log("\nread around a message, and beside it");
{
  const t = new Transcript(memorySql());
  t.add("u_sam", Array.from({ length: 20 }, (_, i) => said(`r${i}`, i % 2 ? "assistant" : "user", `line ${i}`, i)), 100);
  t.add("u_ana", [said("x", "user", "between", 5)], 100);
  const a = t.around("u_sam", "r10", 3).map((r) => r.s.id).join();
  check("that message and three either side, oldest first, of theirs only", a === "r7,r8,r9,r10,r11,r12,r13", a);
  check("a message nobody kept: nothing", t.around("u_sam", "nope", 3).length === 0 && t.around("u_ana", "r10", 3).length === 0);
  const [r] = t.find("u_sam", "line 4", ...[0, 100] as const, 1).length ? t.around("u_sam", "r4", 0) : [];
  check("the one said just after, and just before", t.beside("u_sam", r!.n, 1)?.s.id === "r5" && t.beside("u_sam", r!.n, -1)?.s.id === "r3");
}

// Cloudflare bills rows read, and the free plan stops at 5 million a day: a plan that reads a whole year, run on
// every message or every look_back, would reach it. Each query as SQLite plans it, with no statistics, as in the object.
console.log("\neach read by an index, never a whole table or a whole year");
{
  const db = memorySql();
  const ran: { query: string; bindings: (string | number | null)[] }[] = [];
  const t = new Transcript({ exec: (query, ...bindings) => (ran.push({ query, bindings }), db.exec(query, ...bindings)), get databaseSize() { return db.databaseSize; } });
  const now = 400 * DAY;
  t.add("u_sam", [said("p1", "user", "the boiler again", now - 2 * DAY), said("p2", "assistant", "The boiler is fine.", now - DAY)], now);
  t.add("u_ana", [said("p3", "user", "the garden", now)], now);
  ran.length = 0;
  t.find("u_sam", "the boiler", 0, now + 1, 12);
  const found = ran.length;
  t.recent("u_sam", now - 3 * DAY, 20);
  t.between("u_sam", 0, now + 1, 36);
  const [mid] = t.around("u_sam", "p2", 5);
  t.beside("u_sam", mid!.n, -1);
  t.beside("u_sam", mid!.n, 1);
  t.page("u_sam", 0, 10);
  t.add("u_sam", [said("p4", "user", "and again", now + 1)], now + 1);
  t.forget("u_ana");
  const plans = ran.filter((r) => /^\s*(SELECT|DELETE|INSERT INTO chat_said_fts \(chat_said_fts)/.test(r.query))
    .map((r, i) => ({ i, query: r.query.replace(/\s+/g, " "), plan: db.exec(`EXPLAIN QUERY PLAN ${r.query}`, ...r.bindings).toArray().map((x) => String(x.detail)).join(" | ") }));
  check("none reads the whole table", plans.length > 8 && plans.every((p) => !/SCAN chat_said(?!_fts)/.test(p.plan)), plans.filter((p) => /SCAN chat_said(?!_fts)/.test(p.plan)));
  // What sorts: the search, what it found by rank; and the rows of a window of time asked for, found by (person, at).
  const sortsWhole = (p: { i: number; plan: string }) => p.i >= found && /TEMP B-TREE/.test(p.plan) && !/\(person=\? AND at>\?/.test(p.plan);
  check("none sorts a person's rows whole: only what was found, or a window of time", plans.every((p) => !sortsWhole(p)), plans.filter(sortsWhole));
  check("the search asks its index once, first, never once a row", /^SCAN chat_said_fts VIRTUAL TABLE/.test(plans[0]?.plan ?? ""), plans[0]);
  check("…and still finds", t.find("u_sam", "the boiler", 0, now + 1, 12).length === 2 && t.find("u_ana", "garden", 0, now + 1, 12).length === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
