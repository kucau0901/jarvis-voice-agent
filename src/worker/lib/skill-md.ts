/**
 * A specialty as other agents write one (agentskills.io): a folder with a
 * SKILL.md, whose first lines (its header) say its name and when it is for,
 * and the rest how it is done. Read from a file an admin chose or from the
 * skill hub (lib/skill-hub.ts), and written for one to take elsewhere
 * (lib/specialty-more.ts): its whole header is kept and written back, so
 * what it says of its version, licence, tags or settings goes with it.
 * Someone else's text: shown whole before it is kept, with what could not be
 * seen taken out, and what it says of tools it may use is not followed. What
 * a job may do is by what it is handed.
 */

export interface SkillMd {
  name: string;
  description: string;
  body: string;
  /** Its header as written, what nobody could see taken out: kept, and written back on export (formatSkill). */
  front: string;
  /** What the reader should know of it before keeping it. */
  notes: string[];
}

/** Characters nobody sees: controls, joiners, direction marks, tag letters, spare variation selectors. A line's end and a tab stay. */
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0E\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E0FFF}]/gu;

/** Text as a person can see it, and how much was taken out to make it so. Lines end one way. */
export function seen(text: string): { text: string; hidden: number } {
  const whole = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const out = whole.replace(HIDDEN, "");
  return { text: out, hidden: [...whole].length - [...out].length };
}

const unquoted = (v: string): string => {
  const t = v.trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) {
    try {
      return JSON.parse(t) as string;
    } catch {
      return t.slice(1, -1);
    }
  }
  if (/^'.*'$/s.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  const note = t.search(/\s#/);
  return note < 0 ? t : t.slice(0, note).trimEnd();
};

/** Bytes as text; null when they are not: no text holds a NUL. */
export function textIn(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

/** A header this long is not kept, only its name and when it is for: no skill's is. */
export const MAX_FRONT = 8_000;

/** What a list in the header holds, wherever it stands (`tags:` under metadata, say): a flow list, or the items below it. An item that is a map gives its `name`. */
function listOf(lines: readonly string[], key: string): string[] {
  const at = lines.findIndex((l) => new RegExp(`^\\s*${key}:`).test(l));
  if (at < 0) return [];
  const indent = /^\s*/.exec(lines[at]!)![0].length;
  const own = lines[at]!.slice(lines[at]!.indexOf(":") + 1).trim();
  if (own.startsWith("[")) return own.replace(/^\[|\][^\]]*$/g, "").split(",").map((v) => unquoted(v)).filter(Boolean);
  if (own) return [unquoted(own)];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.trim()) continue;
    if (/^\s*/.exec(l)![0].length <= indent) break;
    const item = /^\s*-\s*(?:name:\s*)?(.*)$/.exec(l);
    if (item && item[1]!.trim() && !/^[A-Za-z][\w-]*:\s/.test(item[1]!)) out.push(unquoted(item[1]!));
  }
  return out;
}

/** What a header says of a skill besides its name and when it is for, in a line each: shown before it is kept. */
export function headerSays(front: string): string[] {
  const lines = front.split("\n");
  const top = new Map([...frontOf(lines)].filter(([, v]) => v.length <= 120));
  const facts = [
    top.get("version") ? `version ${top.get("version")}` : "",
    top.get("license") ? `licence ${top.get("license")}` : "",
    top.get("author") ? `by ${top.get("author")}` : "",
  ].filter(Boolean);
  const tags = listOf(lines, "tags").slice(0, 12);
  const platforms = listOf(lines, "platforms");
  const settings = listOf(lines, "required_environment_variables").filter((v) => /^[A-Z][A-Z0-9_]{1,63}$/.test(v));
  return [
    ...(facts.length || tags.length ? [`Its header says: ${[...facts, ...(tags.length ? [`tags ${tags.join(", ")}`] : [])].join(" · ")}.`] : []),
    ...(platforms.length ? [`It is written for ${platforms.join(", ")}.`] : []),
    ...(settings.length ? [`It expects ${settings.join(", ")} to be set where it runs. The workshop holds no secret, so what needs ${settings.length === 1 ? "it" : "them"} will not work there.`] : []),
  ];
}

/** The header without the top-level keys named, and what stands under each: written back with Jarvis's own name and description. */
export function headerWithout(front: string, keys: readonly string[]): string {
  const out: string[] = [];
  let skipping = false;
  for (const l of front.split("\n")) {
    // A key however it is written ("description :", "'description':"), so none is written back twice.
    const top = /^["']?([A-Za-z][\w-]*)["']?\s*:/.exec(l);
    if (top) skipping = keys.includes(top[1]!.toLowerCase());
    else if (l.trim() && !/^\s/.test(l)) skipping = false;
    if (!skipping) out.push(l);
  }
  return out.join("\n").trim();
}

/** The first lines' values that stand at the top: a word or a quoted one on its line, or a block below it. What is nested is passed over. */
function frontOf(lines: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z][\w-]*):(?:\s+(.*)|\s*)$/.exec(lines[i]!);
    if (!m) continue;
    const under: string[] = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || !lines[i + 1]!.trim())) under.push(lines[++i]!.trim());
    const v = (m[2] ?? "").trim();
    const block = /^([|>])[+-]?\d?$/.exec(v);
    // Quoted over several lines, or bare: its lines are one.
    const value = block ? under.join(block[1] === "|" ? "\n" : " ") : v ? unquoted([v, ...under].join(" ")) : "";
    out.set(m[1]!.toLowerCase(), value.replace(/[ \t]+/g, " ").trim());
  }
  return out;
}

/** What a SKILL.md says; why it is not one, in words. */
export function parseSkill(raw: string, fallback = ""): SkillMd | string {
  const { text, hidden } = seen(raw);
  if (!text.trim()) return "that file is empty";
  const notes: string[] = [];
  if (hidden) notes.push(`${hidden} hidden ${hidden === 1 ? "character was" : "characters were"} taken out of it.`);
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const head = m ? frontOf(m[1]!.split("\n")) : new Map<string, string>();
  const front = m ? m[1]!.trim() : "";
  const body = (m ? text.slice(m[0].length) : text).trim();
  const title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? "";
  const name = head.get("name") || title || fallback;
  if (!name) return "it has no name: a SKILL.md begins with one";
  const tools = head.get("allowed-tools");
  if (tools !== undefined) notes.push(`It names tools it may use (${tools.slice(0, 120) || "a list"}): that is not followed. What a job may do stays as it is.`);
  const comment = body.indexOf("<!--");
  if (comment >= 0 && body.includes("-->", comment)) notes.push("It holds comments that would not show on a page: they are shown below.");
  if (!m) notes.push("It has no header, so its name is its first heading, and when to use it is yours to say.");
  notes.push(...headerSays(front));
  if (front.length > MAX_FRONT) notes.push(`Its header is ${front.length.toLocaleString("en-US")} characters: only its name and when it is for are kept of it.`);
  return { name, description: head.get("description") ?? "", body, notes, front: front.length > MAX_FRONT ? "" : front };
}

/** A name as the format has it: small letters, digits and single hyphens. */
export const slugOf = (name: string): string =>
  name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "") || "specialty";

/** A specialty as a SKILL.md: its name and when it is for, the rest of the header it came with, then its steps, its notes and why. */
export function formatSkill(s: { name: string; when: readonly string[]; steps: readonly string[]; why?: string; text?: string; front?: string }): string {
  const description = s.when.length ? s.when.join("; ") : `How the user wants "${s.name}" done.`;
  const parts = [
    s.steps.length ? `## Steps\n\n${s.steps.map((x, i) => `${i + 1}. ${x}`).join("\n")}` : "",
    s.text?.trim() ?? "",
    s.why ? `## Why\n\n${s.why}` : "",
  ].filter(Boolean);
  const titled = /^#\s/.test(parts[0] ?? "");
  const rest = s.front ? headerWithout(s.front, ["name", "description"]) : "";
  return `---\nname: ${slugOf(s.name)}\ndescription: ${JSON.stringify(description.replace(/\s+/g, " ").slice(0, 1024))}\n${rest ? `${rest}\n` : ""}---\n\n${titled ? "" : `# ${s.name}\n\n`}${parts.join("\n\n")}\n`;
}
