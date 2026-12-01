/**
 * The command lines in a skill's text (Memory → Specialties, "Commands…"),
 * offered to pin by hand as a Mac command (ui/MacPins.ts): each line in a
 * ``` fence that is a shell's (bash, sh, zsh, shell) or untagged, and any
 * line anywhere that starts "$ ". Comments, empty lines, a command carried
 * over lines by a backslash, a heredoc (its first line, what it writes and
 * its end), the lines of an if, for, while, until, case or select block
 * not ended on the line it starts (each runs only within the whole), and
 * a line too long to pin are left out; nothing is cleaned,
 * so a line with something hidden in it is offered as it is and refused when
 * saved. No imports, so Node tests it.
 */

const SHELLS = new Set(["", "bash", "sh", "zsh", "shell"]);
/** The longest a pin may be (src/worker/lib/mac-pins.ts MAX_PIN_TEXT), and how many lines are offered. */
const LINE_MAX = 1000;
const MAX_LINES = 30;
/** A heredoc's start, and the word on a line of its own that ends it (not a here-string's <<<). */
const HEREDOC = /(?<!<)<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;
const OPENS = /^(if|for|while|until|case|select)\b/;
const CLOSES = /(^|[;&|]\s*)(fi|done|esac)\b/;

export function commandLines(text: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  /** The line before ended in a backslash: this one is the rest of it, and is left out too. */
  let carried = false;
  /** Inside a heredoc: the word that ends it. */
  let until: string | null = null;
  /** How deep inside blocks not yet ended. */
  let depth = 0;
  const keep = (line: string) => {
    const t = line.trim();
    if (until !== null) {
      if (t === until) until = null;
      return;
    }
    const part = carried;
    carried = t.endsWith("\\");
    const doc = HEREDOC.exec(t);
    if (doc) until = doc[2]!;
    const opens = OPENS.test(t) && !CLOSES.test(t);
    const closes = CLOSES.test(t) && !OPENS.test(t);
    const inside = depth > 0 || opens;
    depth = Math.max(0, depth + (opens ? 1 : 0) - (closes && depth > 0 ? 1 : 0));
    if (doc || inside || part || carried || !t || t.startsWith("#") || line.length > LINE_MAX || out.includes(line)) return;
    out.push(line);
  };
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*```\s*([A-Za-z0-9_-]*)\s*$/.exec(line);
    if (mark) {
      fence = fence === null ? mark[1]!.toLowerCase() : null;
      until = null;
      depth = 0;
      continue;
    }
    if (fence !== null) {
      if (SHELLS.has(fence)) keep(line.startsWith("$ ") ? line.slice(2) : line);
    } else if (line.startsWith("$ ")) {
      // A line of its own: what follows it is not a command's, so nothing carries on from it.
      keep(line.slice(2));
      until = null;
      depth = 0;
    }
    if (out.length >= MAX_LINES) break;
  }
  return out;
}
