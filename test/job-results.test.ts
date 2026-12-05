// A job's CHECK line (lib/job-results.ts): what it says is in a spreadsheet it gave, for code to read, never for its person.
import { claimOf, flagsOf } from "../src/worker/lib/job-results.ts";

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
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

console.log("the claim");
{
  check("every key", same(claimOf("file=costs.xlsx rows=10 total=1234.50 in=Amount"), { file: "costs.xlsx", rows: 10, total: 1234.5, in: "Amount" }), claimOf("file=costs.xlsx rows=10 total=1234.50 in=Amount"));
  check("in any order, a quoted name, commas in numbers", same(claimOf('in="Amount paid" total=1,234.50 rows=1,200 file="May costs.xlsx"'), { file: "May costs.xlsx", rows: 1200, total: 1234.5, in: "Amount paid" }));
  check("a total from its decimal point, and below zero", claimOf("file=a.csv total=.5 in=x")?.total === 0.5 && claimOf("file=a.csv total=-12.25 in=x")?.total === -12.25);
  check("rows alone, or a total without its column (that one is left unchecked, lib/verify.ts)", same(claimOf("file=a.csv rows=3"), { file: "a.csv", rows: 3 }) && same(claimOf("file=a.csv total=3"), { file: "a.csv", total: 3 }));
  const bad = [
    "", "rows=3 total=4 in=x", "file=a.csv", "file=a.csv in=Amount", "file=a.csv rows=ten", "file=a.csv rows=3.5", "file=a.csv rows=-1",
    "file=a.csv total=RM12", "file=a.csv total=$12", "file=a.csv total=1,23", "file=a.csv rows=3 rows=4", "file=a.csv rows=3 sheet=2",
    "file=May costs.xlsx rows=3", 'file="" rows=3', "file=a.csv rows=3 in=Amount (RM)", "file=a.csv rows=",
  ];
  for (const b of bad) check(`not a claim: ${JSON.stringify(b)}`, claimOf(b) === undefined, claimOf(b));
}

// PR #71 HOLD #2: a claim is a finite amount within the range checked (lib/verify.ts, a billion either way) and a count
// that is a safe whole number. One past that, or one Number turns into Infinity, is no claim: never one that could pass.
console.log("\na claim's numbers, in range");
{
  const out = [
    `file=a.csv total=${"9".repeat(400)} in=x`, "file=a.csv total=1000000000.01 in=x", "file=a.csv total=-1,000,000,001 in=x",
    `file=a.csv rows=${"9".repeat(400)}`, "file=a.csv rows=9007199254740993", 'file=a.csv total="" in=x', 'file=a.csv total=" " in=x',
    "file=a.csv total= in=x", "file=a.csv total=1e3 in=x", "file=a.csv total=0x10 in=x", "file=a.csv total=Infinity in=x", "file=a.csv total=NaN in=x",
  ];
  for (const b of out) check(`out of range, blank or not a number: no claim: ${JSON.stringify(b.slice(0, 60))}`, claimOf(b) === undefined, claimOf(b));
  check("a billion, the edge of the range, either way: a claim", claimOf("file=a.csv total=1,000,000,000 in=x")?.total === 1e9 && claimOf("file=a.csv total=-1000000000 in=x")?.total === -1e9);
  check("a count of nought is a count", claimOf("file=a.csv rows=0")?.rows === 0);
  const late = flagsOf(`CHECK: file=a.csv total=${"9".repeat(400)} in=x\n\nDone.`);
  check("a CHECK line out of range: no claim, and taken out all the same", late.check === undefined && late.rest === "Done.", late);
}

console.log("\namong the lines it begins with");
{
  const f = flagsOf('MISSING: the May receipts\nCHECK: file="May costs.xlsx" rows=10 total=1,234.50 in=Amount\nASSUMED: ringgit\n\nThe sheet has every bill.');
  check("parsed beside MISSING and ASSUMED, and taken out", f.check?.file === "May costs.xlsx" && f.check.rows === 10 && f.missing.join() === "the May receipts" && f.assumed.join() === "ringgit" && f.rest === "The sheet has every bill.", f);
  check("however it is dressed", flagsOf("**CHECK:** `file=a.csv rows=2`\n\nDone.").check?.rows === 2 && flagsOf("- CHECK: file=a.csv rows=2\nDone.").rest === "Done.");
  const m = flagsOf("CHECK: file=a.csv rows=ten\n\nDone.");
  check("one that does not parse: no claim, and taken out all the same", m.check === undefined && m.rest === "Done.", m);
  const two = flagsOf("CHECK: file=a.csv rows=2\nCHECK: file=b.csv rows=9\nDone.");
  check("the first is the claim; another is only taken out", two.check?.file === "a.csv" && two.rest === "Done.", two);
  const last = flagsOf("The sheet.\nMore of it.\n\nCHECK: file=a.csv rows=2\n");
  check("put last instead: taken from there", last.check?.rows === 2 && last.rest === "The sheet.\nMore of it.", last);
  const mid = flagsOf("The sheet.\nCHECK: file=a.csv rows=2\nMore of it.");
  check("in the middle of the result: the result's, as it is", mid.check === undefined && mid.rest === "The sheet.\nCHECK: file=a.csv rows=2\nMore of it.", mid);
  check("a result that begins \"Check:\" in words is the result", flagsOf("Check: the totals came from the bank.").rest === "Check: the totals came from the bank." && flagsOf("Check: the totals came from the bank.").check === undefined);
  check("no CHECK line: none", flagsOf("MISSING: x\n\nThe result.").check === undefined && !("check" in flagsOf("The result.")));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
