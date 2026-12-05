import { readZip, ZipError, type ZipFile } from "./zip.ts";

/**
 * A job's word on the spreadsheet it gave, checked by code (lib/jobs.ts
 * finish). A job that makes files says what is in one (a CHECK line,
 * lib/job-results.ts), and nothing used to look: "10 rows, total 1,234.50"
 * went out as it was written. Here the file itself is counted and summed,
 * with no model and nothing but its cells' values: what a cell says is a
 * value, never an instruction.
 *
 * Three outcomes, and only one of them a verdict. "failed" is said only when
 * the file was read and its numbers really differ. Anything read ambiguously
 * is "unchecked", which changes nothing said: a job is never called wrong for
 * what this could not read. So a summed column holding a formula (its value is
 * whatever was last saved, or nothing), or text, or anything else that is not
 * a plain number, leaves the total unchecked rather than summed as nought; so
 * does a claim that names no column to sum, and a sheet too big, too wide or
 * too broken to read in little time and memory. A row that is a total or a
 * subtotal (a formula with no number of its own, or a row labelled Total,
 * Subtotal, Sum, Jumlah…) is not one of the lines, and a count that takes one
 * in is taken; a note under the sheet, one cell on a line of its own, is not
 * a line either, and a count that might have taken one in is unchecked, never
 * called wrong. Where the file states its own total as a
 * number, that number must agree with the lines above it.
 */

export interface Claim {
  file: string;
  rows?: number;
  total?: number;
  in?: string;
}

export interface CheckOutcome {
  outcome: "passed" | "failed" | "unchecked";
  why: string;
  facts?: { rows: number; total?: number };
}

/** A spreadsheet's, as an office suite would make it: well inside, so a stranger's cannot make this read for long. */
const ZIP_LIMITS = { files: 200, each: 8_000_000, total: 40_000_000 };
/** Any one part of it: the workbook, its links, its strings, its sheet, or a CSV. */
const MAX_SHEET = 4_000_000;
const MAX_ROWS = 50_000;
/** Far wider than a job's table; past it, a made-up reference would have this hold a row of thousands of empty cells. */
const MAX_COLUMNS = 200;
/** All the cells looked at, empty or not: what bounds the work, whatever shape the sheet is. */
const MAX_CELLS = 300_000;
/** An opening tag's attributes: an office suite's are a few dozen characters. */
const MAX_TAG = 4_096;
/** Half a cent: a sum of decimals is never exact, and what a person checks is to the cent. */
const TOLERANCE = 0.005;

type Cell = { text: string; num?: number; formula?: true };
type Row = Cell[];

class Unreadable extends Error {}
const unreadable = (why: string): never => {
  throw new Unreadable(why);
};

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "row" : "rows"}`;
const mb = (n: number) => `${n / 1_000_000} MB`;
/** A number as a program writes one into a CSV: no currency, perhaps thousands commas. */
const NUMBER = /^-?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/** How a person heads a totals row, in English or Malay; "Summary" or "Totally" is a word, not a label. */
const TOTALS = /^(?:grand\s+total|sub-?totals?|totals?|sum|jumlah)(?!\p{L})/iu;

/** What the file says against what the job said of it. Never throws: whatever goes wrong is "unchecked", with why. */
export async function verifyClaim(name: string, bytes: Uint8Array, claim: Claim): Promise<CheckOutcome> {
  try {
    const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
    const rows = ext === "csv" ? csvRows(bytes) : ext === "xlsx" ? await xlsxRows(bytes) : unreadable(`${ext ? `a .${ext} file` : "a file without an extension"} is not read here, only .xlsx and .csv`);
    return judged(rows, claim);
  } catch (e) {
    return { outcome: "unchecked", why: e instanceof Unreadable || e instanceof ZipError ? e.message : "it could not be read" };
  }
}

const filled = (c: Cell | undefined) => c !== undefined && (c.formula === true || c.text.trim() !== "");
const filledIn = (r: Row | undefined) => (r ? r.filter(filled).length : 0);

/** A row headed as a total: "Total", "Subtotal", "Jumlah"… — a CSV cannot hold the formula, so there it is the label. */
function isLabelledTotals(r: Row): boolean {
  const first = r.find(filled);
  return first !== undefined && TOTALS.test(first.text.trim()) && (r.some((c) => c.formula) || r.some((c) => c.num !== undefined));
}

/** How many rows are looked through for the header: a title or two above it, and no further. */
const HEADER_ROWS = 10;

function judged(all: Row[], claim: Claim): CheckOutcome {
  const used = all.filter((r) => r.some(filled));
  if (!used.length) return { outcome: "unchecked", why: "it has no rows", facts: { rows: 0 } };
  const want = claim.in?.trim().toLowerCase();
  const label = claim.in?.trim().slice(0, 60) ?? "";
  // The header: the row naming the column, among the first few (`Expenses 2026` may stand above it); else the first row,
  // past a lone title cell. A word that only appears lower down — a category, a totals row — is not the header.
  let at = 0;
  if (want) {
    // Only above the first row holding a number: a word further down is a category or a total, never the header.
    const first = used.findIndex((r) => r.some((c) => c.num !== undefined));
    at = used.slice(0, Math.max(1, first < 0 ? Math.min(used.length, HEADER_ROWS) : first)).findIndex((r) => filledIn(r) >= 2 && r.some((c) => c.text.trim().toLowerCase() === want));
    if (at < 0) return { outcome: "unchecked", why: `it has no column called "${label}"`, facts: { rows: 0 } };
  } else if (filledIn(used[0]) === 1 && filledIn(used[1]) >= 2) at = 1;
  const header = used[at]!;
  const col = want ? header.findIndex((c) => c.text.trim().toLowerCase() === want) : -1;
  let kept = 0;
  let notes = 0;
  let unclear = false;
  let saidTotal: number | undefined;
  const data: Row[] = [];
  const body = used.slice(at + 1);
  for (const [i, r] of body.entries()) {
    const last = i === body.length - 1;
    const labelled = isLabelledTotals(r);
    // A last row of formulas with no number of its own is a total the workshop wrote (JOB_FILES asks for one); a row of
    // formulas among the lines is their working (=B2*C2), and is one of them.
    const summed = last && r.some((c) => c.formula) && !r.some((c) => c.num !== undefined);
    if (labelled || summed) {
      kept++;
      const c = col >= 0 ? r[col] : undefined;
      // Only a number it wrote itself: a formula's saved value is stale as often as not, and is left alone.
      if (labelled && c && c.num !== undefined) saidTotal = c.num;
      continue;
    }
    // A note under the sheet ("Source: bank statement") is one cell, not a line of it.
    if (filledIn(r) === 1) {
      notes++;
      if (col >= 0 && filled(r[col])) unclear = true;
      continue;
    }
    data.push(r);
  }
  if (unclear) return { outcome: "unchecked", why: "a row of it may be a total or a note, so its lines could not be counted", facts: { rows: data.length } };
  const rows = data.length;
  let total: number | undefined;
  if (claim.total !== undefined) {
    if (!want) return { outcome: "unchecked", why: "no column was named for its total", facts: { rows } };
    if (col < 0) return { outcome: "unchecked", why: `it has no column called "${label}"`, facts: { rows } };
    const cells = data.map((r) => r[col]).filter(filled) as Cell[];
    // Summed as nought, a formula or a number kept as text would call a right total wrong.
    if (cells.some((c) => c.formula)) return { outcome: "unchecked", why: `the numbers in "${label}" are formulas, not values`, facts: { rows } };
    if (cells.some((c) => c.num === undefined)) return { outcome: "unchecked", why: `a value in "${label}" is not a number`, facts: { rows } };
    total = cells.reduce((sum, c) => sum + c.num!, 0);
  }
  const wrong: string[] = [];
  // A count that takes in a totals or subtotal row it wrote is taken: from the lines to the lines and each of those.
  const counted = kept > 0 && claim.rows !== undefined && claim.rows > rows && claim.rows <= rows + kept;
  if (claim.rows !== undefined && claim.rows !== rows && !counted) {
    // A sheet with notes under it may have been counted either way: which rows are its own is not something this can
    // know, so it is unchecked rather than called wrong. A totals row it counted is allowed above, and nothing else is.
    if (notes) return { outcome: "unchecked", why: `${count(rows)} could be counted, and it may have counted the notes too`, facts: { rows, ...(total !== undefined ? { total } : {}) } };
    wrong.push(`${count(rows)}, not ${claim.rows.toLocaleString("en-US")}`);
  }
  // A totals row it wrote: its own number, where there is one, has to agree with the lines above it.
  if (total !== undefined && saidTotal !== undefined && Math.abs(saidTotal - total) > TOLERANCE) wrong.push(`its total says ${money(saidTotal)}, its lines add up to ${money(total)}`);
  if (total !== undefined && claim.total !== undefined && Math.abs(total - claim.total) > TOLERANCE) wrong.push(`total ${money(total)}, not ${money(claim.total)}`);
  const facts = { rows, ...(total !== undefined ? { total } : {}) };
  if (wrong.length) return { outcome: "failed", why: wrong.join("; "), facts };
  return { outcome: "passed", why: [count(rows), ...(total !== undefined ? [`total ${money(total)}`] : [])].join(", "), facts };
}

/* ---------- CSV ------------------------------------------------------------------ */

function csvRows(bytes: Uint8Array): Row[] {
  if (bytes.length > MAX_SHEET) unreadable(`it is over ${mb(MAX_SHEET)}`);
  const text = new TextDecoder().decode(bytes).replace(/^﻿/, "");
  const rows: Row[] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let cells = 0;
  const endCell = () => {
    if (row.length >= MAX_COLUMNS) unreadable(`it has more than ${MAX_COLUMNS} columns`);
    if (++cells > MAX_CELLS) unreadable(`it has more than ${MAX_CELLS.toLocaleString("en-US")} cells`);
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (rows.length >= MAX_ROWS) unreadable(`it has more than ${MAX_ROWS.toLocaleString("en-US")} rows`);
    rows.push(row.map((t) => ({ text: t, ...(NUMBER.test(t.trim()) ? { num: Number(t.trim().replace(/,/g, "")) } : {}) })));
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") endCell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== "" || row.length) endRow();
  return rows;
}

/* ---------- XLSX ----------------------------------------------------------------- */

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescaped = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITIES[e] ?? all;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });

type Element = { attrs: string; inner: string; from: number; to: number };
const BOUNDARY = new Set([">", "/", " ", "\t", "\n", "\r"]);

/**
 * Each element of one name, in order, by indexOf alone. A lazy regex over a sheet whose closing tags are missing scans
 * to the end from every opening one, which a stranger's 4 MB makes minutes; here a missing close is one scan, and refused.
 * Elements of one name do not nest in a sheet, so the first close is the right one.
 */
function* elements(xml: string, name: string): Generator<Element> {
  const open = `<${name}`;
  const close = `</${name}>`;
  let at = xml.indexOf(open);
  while (at >= 0) {
    // "<c" also begins "<col", and "<t" "<tabColor".
    if (!BOUNDARY.has(xml[at + open.length] ?? "")) {
      at = xml.indexOf(open, at + 1);
      continue;
    }
    const gt = xml.indexOf(">", at);
    if (gt < 0) unreadable("it is not whole: a tag in it never ends");
    if (gt - at > MAX_TAG) unreadable("a tag in it is far longer than a spreadsheet's");
    if (xml[gt - 1] === "/") {
      yield { attrs: xml.slice(at + open.length, gt - 1), inner: "", from: at, to: gt + 1 };
      at = xml.indexOf(open, gt + 1);
      continue;
    }
    const end = xml.indexOf(close, gt + 1);
    if (end < 0) unreadable(`it is not whole: a <${name}> in it is never closed`);
    yield { attrs: xml.slice(at + open.length, gt), inner: xml.slice(gt + 1, end), from: at, to: end + close.length };
    at = xml.indexOf(open, end + close.length);
  }
}

const firstOf = (xml: string, name: string): Element | undefined => {
  const n = elements(xml, name).next();
  return n.done ? undefined : n.value;
};

/** By hand, in one pass: a regex over a long run of letters with no "=" after it backtracks over every one of them, from each. */
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const space = () => {
    while (i < tag.length && /\s/.test(tag[i]!)) i++;
  };
  while (i < tag.length) {
    space();
    const start = i;
    while (i < tag.length && /[\w:.-]/.test(tag[i]!)) i++;
    const key = tag.slice(start, i);
    space();
    if (!key || tag[i] !== "=") break;
    i++;
    space();
    const q = tag[i];
    if (q !== '"' && q !== "'") break;
    const end = tag.indexOf(q, i + 1);
    if (end < 0) break;
    out[key] = unescaped(tag.slice(i + 1, end));
    i = end + 1;
  }
  return out;
}

/** The text of a string item: its runs together, without the pronunciation guides some languages carry beside them. */
function textOf(xml: string): string {
  let bare = "";
  let from = 0;
  for (const g of elements(xml, "rPh")) {
    bare += xml.slice(from, g.from);
    from = g.to;
  }
  bare += xml.slice(from);
  let out = "";
  for (const t of elements(bare, "t")) out += unescaped(t.inner);
  return out;
}

/** From 0; past three letters is past XFD, and is read as too wide rather than added up. */
const columnOf = (ref: string | undefined): number | undefined => {
  const letters = ref ? /^([A-Z]+)\d/i.exec(ref)?.[1] : undefined;
  if (!letters) return undefined;
  if (letters.length > 3) return Infinity;
  return [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
};

async function xlsxRows(bytes: Uint8Array): Promise<Row[]> {
  const files = new Map<string, Uint8Array>((await readZip(bytes, ZIP_LIMITS)).map((f: ZipFile) => [f.name, f.bytes]));
  const read = (path: string, what: string) => {
    const b = files.get(path);
    if (b && b.length > MAX_SHEET) unreadable(`its ${what} is over ${mb(MAX_SHEET)}`);
    return b ? new TextDecoder().decode(b) : undefined;
  };
  const book = read("xl/workbook.xml", "workbook") ?? unreadable("it is not a workbook");
  const first = firstOf(book, "sheet") ?? unreadable("it has no sheet");
  const rid = attrsOf(first.attrs)["r:id"];
  // Which file the first sheet is, by the workbook's own links: its number need not be 1.
  const rels = read("xl/_rels/workbook.xml.rels", "list of parts") ?? "";
  let target: string | undefined;
  for (const r of elements(rels, "Relationship")) {
    const a = attrsOf(r.attrs);
    if (a.Id !== rid) continue;
    if (a.Target) target = a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target}`;
    break;
  }
  const sheet = (target && read(target, "first sheet")) || unreadable("its first sheet could not be found");

  const shared: string[] = [];
  for (const si of elements(read("xl/sharedStrings.xml", "list of strings") ?? "", "si")) shared.push(textOf(si.inner));
  const data = firstOf(sheet, "sheetData")?.inner ?? "";
  const rows: Row[] = [];
  let cells = 0;
  for (const r of elements(data, "row")) {
    if (rows.length >= MAX_ROWS) unreadable(`it has more than ${MAX_ROWS.toLocaleString("en-US")} rows`);
    const row: Row = [];
    for (const c of elements(r.inner, "c")) {
      if (++cells > MAX_CELLS) unreadable(`it has more than ${MAX_CELLS.toLocaleString("en-US")} cells`);
      const a = attrsOf(c.attrs);
      const at = columnOf(a.r) ?? row.length;
      // Refused before anything is held for it: a row is never made wider than this.
      if (at >= MAX_COLUMNS) unreadable(`a cell in it is past its first ${MAX_COLUMNS} columns`);
      const v = firstOf(c.inner, "v")?.inner;
      const value = v === undefined ? "" : unescaped(v);
      let cell: Cell;
      // A formula's value is whatever was last saved with it, if anything: never one of the numbers.
      if (firstOf(c.inner, "f")) cell = { text: value, formula: true };
      else if (a.t === "s") cell = { text: shared[Number(value)] ?? "" };
      else if (a.t === "inlineStr") cell = { text: textOf(firstOf(c.inner, "is")?.inner ?? "") };
      else if ((a.t === undefined || a.t === "n") && value.trim() !== "" && Number.isFinite(Number(value))) cell = { text: value, num: Number(value) };
      else cell = { text: value };
      row[at] = cell;
    }
    rows.push(Array.from(row, (c) => c ?? { text: "" }));
  }
  return rows;
}
