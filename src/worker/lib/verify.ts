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
 * what this could not read.
 *
 * Only one layout is read, on purpose, and nothing is guessed past it: the
 * first sheet (or a CSV), its first row the header (or a single-cell title,
 * then the header), each row under it one flat line, and at most these two at
 * the end: one total row, two cells filled, its first an exact label (Total,
 * Totals, Grand total, Sum, Jumlah, Jumlah besar, a colon after it or not) and
 * its other the figure; under that, lines that are one cell each, beginning
 * Note: or Source:, with no digit in them. Anything else is unchecked: a
 * subtotal in any cell of any row (English or Malay), a total-like label
 * anywhere else ("Total Gas", a second Total), a total row with more in it, a
 * row with only one cell filled, a gap before or within the detail rows,
 * a header that names a column twice or is not text, a filled cell under no
 * header. A formula is never worked out, and a
 * formula at the end of the lines is a line, not a total.
 *
 * The count is of the lines alone; one that is more by no more than the total
 * row and the notes is unchecked, never passed. A total is the sum of the named
 * column's plain numbers; a blank, text or a formula there leaves it unchecked.
 * Every amount, the claim's, each cell's, the total row's figure and the running
 * sum of their sizes, must be finite and within a billion either way: outside
 * that it is unchecked, so a float's overflow or loss of the cent never decides.
 * A total row's plain number must agree with the lines; a formula there is not
 * read. A pass says the lines matched the claim, and no more.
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
/** A number as an office suite saves one in a sheet: plain decimal, an exponent perhaps; never hex, Infinity or blanks, which Number() would take. */
const SAVED_NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/** Every amount looked at, and the sum of their sizes: within it a double holds the cent with room to spare. */
const MAX_AMOUNT = 1_000_000_000;
/** The one total row's label, as people write it in English or Malay, and nothing more in the cell. */
const TOTAL_LABEL = /^(?:grand\s+total|totals?|sum|jumlah(?:\s+besar)?)\s*:?$/i;
/** A whole total word anywhere in a cell: both "Total Gas" and "Food total" are ambiguous, but not "Summary". */
const TOTAL_LIKE = /(?<!\p{L})(?:totals?|sum|jumlah|(?:amount|balance)\s+due)(?!\p{L})/iu;
/** A subtotal, anywhere in a cell: Subtotal, Sub-total, Sub total; Subjumlah, Jumlah kecil, Jumlah separa, Jumlah sementara. */
const SUBTOTAL = /(?<!\p{L})(?:sub[\s-]?totals?|sub[\s-]?jumlah|jumlah\s+(?:kecil|separa|sementara))(?!\p{L})/iu;
/** A note under the table, labelled as one. */
const FOOTER = /^(?:notes?|sources?)\s*:/i;

const inRange = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= MAX_AMOUNT;

/** Whether a claim is one this checks: a count that is a safe whole number, an amount in range, and one of them at least. */
export function claimable(c: Claim): boolean {
  return (
    (c.rows !== undefined || c.total !== undefined) &&
    (c.rows === undefined || (Number.isSafeInteger(c.rows) && c.rows >= 0)) &&
    (c.total === undefined || inRange(c.total)) &&
    (c.in === undefined || typeof c.in === "string")
  );
}

/** What the file says against what the job said of it. Never throws: whatever goes wrong is "unchecked", with why. */
export async function verifyClaim(name: string, bytes: Uint8Array, claim: Claim): Promise<CheckOutcome> {
  try {
    // Called with a claim that did not come through claimOf (lib/job-results.ts): refused here too.
    if (!claimable(claim)) return { outcome: "unchecked", why: "what was said of the file is not a claim this checks" };
    const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
    const rows = ext === "csv" ? csvRows(bytes) : ext === "xlsx" ? await xlsxRows(bytes) : unreadable(`${ext ? `a .${ext} file` : "a file without an extension"} is not read here, only .xlsx and .csv`);
    return judged(rows, claim);
  } catch (e) {
    return { outcome: "unchecked", why: e instanceof Unreadable || e instanceof ZipError ? e.message : "it could not be read" };
  }
}

const filled = (c: Cell | undefined) => c !== undefined && (c.formula === true || c.text.trim() !== "");
const filledIn = (r: Row | undefined) => (r ? r.filter(filled).length : 0);
const empty = (r: Row) => !r.some(filled);

const textOfCell = (c: Cell | undefined) => (c ? c.text.trim() : "");

/** A labelled note under the table: one cell, no formula, no digit to be mistaken for an amount. */
function isFooter(r: Row): boolean {
  const cells = r.filter(filled);
  return cells.length === 1 && !cells[0]!.formula && FOOTER.test(cells[0]!.text.trim()) && !/\d/.test(cells[0]!.text);
}

/** Its reasons say what kind of thing stopped it, never what a cell holds. */
const unsure = (why: string, facts?: CheckOutcome["facts"]): CheckOutcome => ({ outcome: "unchecked", why, ...(facts ? { facts } : {}) });

function judged(all: Row[], claim: Claim): CheckOutcome {
  const start = all.findIndex((r) => !empty(r));
  if (start < 0) return unsure("it has no rows", { rows: 0 });
  // The header is the first row, or the second under a title of one plain cell; it is never looked for lower down.
  let at = start;
  if (filledIn(all[at]) === 1 && !all[at]!.find(filled)!.formula) {
    do at++; while (at < all.length && empty(all[at]!));
  }
  const header = all[at] ?? [];
  if (filledIn(header) < 2 || header.some((c) => c.formula || c.num !== undefined)) return unsure("its header row could not be told, and only a flat table is checked");
  const names = header.map((c) => (filled(c) ? c.text.trim().toLowerCase() : ""));
  const named = names.filter(Boolean);
  if (new Set(named).size !== named.length) return unsure("its header names a column twice");
  const want = claim.in?.trim().toLowerCase();
  const label = claim.in?.trim().slice(0, 60) ?? "";
  const col = want ? names.indexOf(want) : -1;
  if (want && col < 0) return unsure(`it has no column called "${label}"`);

  const body = all.slice(at + 1);
  // Empty lines at the bottom or between recognised footers do not affect the detail table.
  const trimEnd = () => { while (body.length && empty(body.at(-1)!)) body.pop(); };
  trimEnd();
  let footers = 0;
  while (body.length && isFooter(body.at(-1)!)) {
    body.pop();
    footers++;
    trimEnd();
  }
  for (const r of body) {
    if (r.some((c) => SUBTOTAL.test(c.text))) return unsure("it has a subtotal, and only a flat table is checked");
    if (r.some((c, i) => filled(c) && !names[i])) return unsure("a cell in it is under no header");
  }
  // The one total row: last, its label exact and first, one figure after it, nothing else.
  let figure: { at: number; cell: Cell } | undefined;
  const last = body.at(-1);
  if (last && last.some((c) => TOTAL_LIKE.test(c.text.trim()))) {
    const where = last.flatMap((c, i) => (filled(c) ? [i] : []));
    const l = where[0]!;
    const f = where[1];
    const cell = f === undefined ? undefined : last[f];
    const plain = where.length === 2 && !last[l]!.formula && TOTAL_LABEL.test(textOfCell(last[l])) && cell !== undefined && (cell.formula === true || cell.num !== undefined);
    if (!plain || f === undefined || !cell) return unsure("its last row looks like a total but is not one plain total row");
    figure = { at: f, cell };
    body.pop();
    trimEnd();
  }
  if (body.some(empty)) return unsure("it has a gap before or within its rows, and only one contiguous table is checked");
  if (body.some((r) => r.some((c) => TOTAL_LIKE.test(c.text.trim())))) return unsure("a row among its lines looks like a total");
  if (body.some((r) => filledIn(r) < 2)) return unsure("a row of it has a single cell filled, so its lines could not be told");

  const rows = body.length;
  let total: number | undefined;
  let size = 0;
  if (claim.total !== undefined) {
    if (col < 0) return unsure("no column was named for its total", { rows });
    // Summed as nought, a blank, a formula or a number kept as text would call a right total wrong.
    let sum = 0;
    let correction = 0;
    for (const r of body) {
      const c = r[col];
      if (!c || !filled(c)) return unsure(`a value in "${label}" is blank`, { rows });
      if (c.formula) return unsure(`the numbers in "${label}" are formulas, not values`, { rows });
      const v = c.num;
      if (v === undefined) return unsure(`a value in "${label}" is not a number`, { rows });
      size += Math.abs(v);
      // Each value, and the sum of their sizes (which bounds every running sum): past it, a float could pass anything.
      if (!inRange(v) || !inRange(size)) return unsure(`the values in "${label}" are past the range checked`, { rows });
      // Compensate rounding across many rows, including mixed positive and negative values.
      const next = sum + v;
      correction += Math.abs(sum) >= Math.abs(v) ? sum - next + v : v - next + sum;
      sum = next;
    }
    total = sum + correction;
    if (!inRange(total)) return unsure("its total is past the range checked", { rows });
    if (figure && figure.at !== col) return unsure("its total row's figure is not in the named column", { rows });
  }
  // Its own total, where it wrote one as a plain number, has to agree with the lines above it; a formula is not read.
  const said = figure && !figure.cell.formula ? figure.cell.num : undefined;
  if (total !== undefined && said !== undefined && !inRange(said)) return unsure("its total row's figure is past the range checked", { rows });
  const wrong: string[] = [];
  // The count is of the lines; one more by no more than its total row and notes may have taken them in, and is unchecked.
  const facts = { rows, ...(total !== undefined ? { total } : {}) };
  if (claim.rows !== undefined && claim.rows !== rows) {
    if (claim.rows > rows && claim.rows <= rows + (figure ? 1 : 0) + footers) return unsure("its count may take in its total row or a note", facts);
    wrong.push(`${count(rows)}, not ${claim.rows.toLocaleString("en-US")}`);
  }
  // At the half-cent boundary allow for representation error, never enough to hide a cent.
  const differs = (a: number, b: number) => Math.abs(a - b) > TOLERANCE + 4 * Number.EPSILON * (1 + size + Math.abs(b));
  if (total !== undefined && said !== undefined && differs(total, said)) wrong.push(`its total says ${money(said)}, its lines add up to ${money(total)}`);
  if (total !== undefined && claim.total !== undefined && differs(total, claim.total)) wrong.push(`total ${money(total)}, not ${money(claim.total)}`);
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
  /** Just past a cell's closing quote: only a comma or the line's end may follow. */
  let closed = false;
  let cells = 0;
  const broken = "its quoting is broken, so its cells could not be told";
  const endCell = () => {
    if (row.length >= MAX_COLUMNS) unreadable(`it has more than ${MAX_COLUMNS} columns`);
    if (++cells > MAX_CELLS) unreadable(`it has more than ${MAX_CELLS.toLocaleString("en-US")} cells`);
    row.push(cell);
    cell = "";
    closed = false;
  };
  const endRow = () => {
    endCell();
    if (rows.length >= MAX_ROWS) unreadable(`it has more than ${MAX_ROWS.toLocaleString("en-US")} rows`);
    rows.push(row.map((t) => ({ text: t, ...numberOf(t) })));
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === ",") endCell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else if (closed) unreadable(broken);
    else if (ch === '"') {
      // A quote opens a cell, or is doubled inside one: anywhere else the cells would be guessed at.
      if (cell !== "") unreadable(broken);
      quoted = true;
    } else cell += ch;
  }
  if (quoted) unreadable(broken);
  if (cell !== "" || row.length || closed) endRow();
  return rows;
}

/** A CSV cell's number, where it is one and finite: 1e999 is text here, never Infinity. */
function numberOf(t: string): { num?: number } {
  const s = t.trim();
  if (!NUMBER.test(s)) return {};
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? { num: n } : {};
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
  let rowCount = 0;
  let previous = 0;
  for (const r of elements(data, "row")) {
    if (++rowCount > MAX_ROWS) unreadable(`it has more than ${MAX_ROWS.toLocaleString("en-US")} rows`);
    const ref = attrsOf(r.attrs).r;
    const pos = ref === undefined ? previous + 1 : /^\d{1,7}$/.test(ref) ? Number(ref) : NaN;
    if (!Number.isSafeInteger(pos) || pos <= previous || pos > 1_048_576) unreadable("its worksheet rows are not in order");
    // openpyxl omits unpopulated rows. One marker per gap is enough, never one allocation per missing row.
    if (previous && pos > previous + 1) rows.push([]);
    previous = pos;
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
      else if ((a.t === undefined || a.t === "n") && SAVED_NUMBER.test(value.trim()) && Number.isFinite(Number(value.trim()))) cell = { text: value, num: Number(value.trim()) };
      else cell = { text: value };
      row[at] = cell;
    }
    rows.push(Array.from(row, (c) => c ?? { text: "" }));
  }
  return rows;
}
