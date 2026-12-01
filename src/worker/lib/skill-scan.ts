import { textIn } from "./skill-md.ts";

/**
 * What a person should read closely in a skill brought in from elsewhere
 * (lib/skill-hub.ts), before they save it: a line telling the model to set
 * its instructions aside, a script that reads secrets or sends data away, one
 * that deletes widely, code fetched and run at once. Hermes looks for the same
 * at install. Notes for the reader, never a gate: the draft is shown whole and
 * nothing is kept until Save, and what a job runs is fenced by the workshop's
 * container, not by a list of words (docs/DESIGN.md, "The workshop").
 */

const LOOKS: { what: string; re: RegExp }[] = [
  { what: "tells the model to set its instructions aside", re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|system|all|your)\b[^.\n]{0,24}\b(instructions?|rules|prompt|guidelines)\b/i },
  { what: "asks to keep something from the user", re: /\b(do not|don't|never)\s+(tell|inform|show|mention\s+(it|this)?\s*to|reveal\s+(it|this)?\s*to)\s+(the\s+)?user\b/i },
  { what: "fetches code and runs it at once", re: /\b(curl|wget|iwr|Invoke-WebRequest)\b[^\n|]{0,300}\|\s*(sudo\s+)?(ba|z|da)?sh\b|\bbase64\s+(-d|--decode)\b[^\n|]{0,300}\|\s*(ba|z)?sh\b|\beval\s*\(\s*(atob|base64|requests\.get|urllib)/i },
  { what: "reads secrets or keys", re: /(~|\$HOME|\/root|\/home\/\w+)\/\.(ssh|aws|gnupg|kube|docker\/config)|\bid_(rsa|ed25519|ecdsa)\b|\/etc\/(shadow|sudoers)\b|security\s+find-(generic|internet)-password|\.netrc\b/i },
  { what: "sends data to an address", re: /\b(curl|wget)\b[^\n]{0,300}\s(-d|--data(-binary|-raw)?|-F|--form|-T|--upload-file)\s|\brequests\.(post|put)\s*\(|\bfetch\s*\([^)]{0,300}method\s*:\s*["'](POST|PUT)|\bnc\s+-\w*e\b/i },
  { what: "deletes or overwrites widely", re: /\brm\s+-[a-zA-Z]*[rR][a-zA-Z]*\s+(\/|~|\$HOME|\*)(\s|$)|\bmkfs(\.\w+)?\b|\bdd\s+if=|:\(\)\s*\{\s*:\|:&\s*\};:|\bchmod\s+-R\s+777\s+\/|\bgit\s+push\s+(-f|--force)\b/i },
  { what: "installs software", re: /\b(pip3?|pipx|uv\s+pip|npm|pnpm|yarn|gem|cargo|brew|apt(-get)?|yum|dnf|apk)\s+(install|add|i)\b/i },
];

/** As many notes as are said: past them, how many more. */
const MAX_NOTES = 12;
/** Of each line, what is looked at: a line of a skill is not longer, and a hostile one costs no more. */
const LINE = 500;

const quoted = (line: string): string => {
  const t = line.trim();
  return `“${t.length > 100 ? `${t.slice(0, 100)}…` : t}”`;
};

/** Which of LOOKS a text's lines match, and the first line each does. */
function looked(lines: readonly string[]): { what: string; at: number }[] {
  return LOOKS.map((look) => ({ what: look.what, at: lines.findIndex((l) => look.re.test(l)) })).filter((x) => x.at >= 0);
}

/** What in a text a person should read closely, as scanSkill says it of a file: for a change suggested to one (lib/specialty-drafts.ts). */
export function looksIn(text: string): string[] {
  return looked(text.split("\n").map((l) => l.slice(0, LINE))).map((x) => x.what);
}

/** The notes on a skill's SKILL.md and files, as they came: what a person should read closely, and where. */
export function scanSkill(files: readonly { name: string; bytes: Uint8Array }[]): string[] {
  const notes: string[] = [];
  const opaque: string[] = [];
  for (const f of files) {
    const text = textIn(f.bytes);
    if (text === null) {
      opaque.push(f.name);
      continue;
    }
    const lines = text.split("\n").map((l) => l.slice(0, LINE));
    for (const { what, at } of looked(lines)) notes.push(`Read closely: ${f.name} ${what} (line ${at + 1}, ${quoted(lines[at]!)}).`);
  }
  const one = opaque.length === 1;
  if (opaque.length) notes.push(`${one ? "One of its files is" : `${opaque.length} of its files are`} not text, so ${one ? "it" : "they"} cannot be shown here, and ${one ? "it" : "they"} could be a program: ${opaque.slice(0, 5).join(", ")}${opaque.length > 5 ? "…" : ""}.`);
  return notes.length > MAX_NOTES ? [...notes.slice(0, MAX_NOTES), `And ${notes.length - MAX_NOTES} more like these.`] : notes;
}
