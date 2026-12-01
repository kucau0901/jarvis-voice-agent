/**
 * The command lines in a skill's text (Memory → Specialties, "Commands…"),
 * offered to pin by hand as a Mac command (ui/MacPins.ts): each line in a
 * ``` fence that is a shell's (bash, sh, zsh, shell) or untagged, and any
 * line anywhere that starts "$ ". Comments, empty lines, a command carried
 * over lines by a backslash and a line too long to pin are left out; nothing is cleaned,
 * so a line with something hidden in it is offered as it is and refused when
 * saved. No imports, so Node tests it.
 */

const SHELLS = new Set(["", "bash", "sh", "zsh", "shell"]);
/** The longest a pin may be (src/worker/lib/mac-pins.ts MAX_PIN_TEXT), and how many lines are offered. */
const LINE_MAX = 1000;
const MAX_LINES = 30;

export function commandLines(text: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  /** The line before ended in a backslash: this one is the rest of it, and is left out too. */
  let carried = false;
  const keep = (line: string) => {
    const t = line.trim();
    const part = carried;
    carried = t.endsWith("\\");
    if (part || carried || !t || t.startsWith("#") || line.length > LINE_MAX || out.includes(line)) return;
    out.push(line);
  };
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*```\s*([A-Za-z0-9_-]*)\s*$/.exec(line);
    if (mark) {
      fence = fence === null ? mark[1]!.toLowerCase() : null;
      continue;
    }
    if (fence !== null) {
      if (SHELLS.has(fence)) keep(line.startsWith("$ ") ? line.slice(2) : line);
    } else if (line.startsWith("$ ")) keep(line.slice(2));
    if (out.length >= MAX_LINES) break;
  }
  return out;
}
