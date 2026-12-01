import { tokenise } from "./memory.ts";

/**
 * What Jarvis may keep when it saves a fact by itself (tools/memory.ts
 * remember). Kept apart from sanitise(), which every read of the memory
 * document goes through (lib/memory.ts sane): a rule there would silently drop
 * facts people already have. The Memory panel is the person's own hand, and
 * is not held to these.
 */

/** A card's first digits, as the networks give them out. */
const CARD = /^(?:4|5[1-5]|2[2-7]|3[457]|6)/;

/** The check digit every payment card's number passes; one number in ten does by chance. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d > 4 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * A secret no memory should hold, saved by mistake or because something Jarvis
 * read asked for it: why not, or null. A door's code and the Wi-Fi's password
 * are the household's to keep.
 */
export function secretShaped(text: string): string | null {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk|rk|pk)-[\w-]{16,}|\b(?:gh[posu]_|github_pat_)\w{16,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abprs]-[\w-]{10,}|\bAIza[\w-]{30,}|\bjdv1_\w{10,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/.test(text)) {
    return "it looks like a key or a token, which memory does not keep";
  }
  if (/\b(?:otp|tac|one[- ]time (?:code|password|pin)|verification code|kod pengesahan)\b[^.]{0,40}?\b\d{4,8}\b|\b\d{4,8}\b[^.]{0,30}?\b(?:otp|tac|one[- ]time (?:code|password|pin)|verification code|kod pengesahan)\b/i.test(text)) {
    return "it looks like a one-time code, which memory does not keep";
  }
  for (const [run] of text.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) {
    const digits = run.replace(/\D/g, "");
    if (CARD.test(digits) && luhn(digits)) return "it looks like a payment card's number, which memory does not keep";
  }
  return null;
}

/** Asking for something to be kept, in their words, English or Malay. */
const KEEP = /\b(?:save|remember|store|simpan(?:kan)?|ingat(?:kan)?|catat(?:kan)?)\b|\bnote (?:that|this|it|down)\b|\bkeep (?:this|that|it|these|those)\b/i;

/**
 * Whether a fact is the person's own: their latest message asks for something
 * to be kept, or says at least half of what the fact does. Asked only in a
 * turn that read what someone else wrote (ToolContext.outside), where a fact
 * they never said may be a mail or a page asking to be remembered.
 */
export function saidByThem(said: string | undefined, fact: string): boolean {
  if (!said) return false;
  if (KEEP.test(said)) return true;
  const words = new Set(tokenise(fact));
  words.delete("user");
  const theirs = new Set(tokenise(said));
  return words.size > 0 && [...words].filter((w) => theirs.has(w)).length * 2 >= words.size;
}

/**
 * What in a text names something someone could be sent to, paid or reached:
 * an address, a link or a host, a handle, a phone or account number (any run
 * of three digits or more), an IBAN or a wallet. Each as it is written, to be
 * looked for in what the person said (strangers).
 */
const IDENTIFIERS = [
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\bhttps?:\/\/[^\s<>"')]+/gi,
  // Any host: a list of endings missed bit.ly, .ai, .ru and the rest. Two letters at least after the dot, so "e.g." is none.
  /\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\b(?:\/[^\s<>"')]*)?/gi,
  // A handle after anything but a word or an address's own characters: in quotes or brackets too.
  /(?<![\w.+-])@[\w.]{2,}/g,
  /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g,
  /\b(?:0x[0-9a-fA-F]{20,}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[a-z0-9]{20,})\b/g,
  /\+?\d(?:[\d\s().-]*\d){2,}/g,
];

/** The same identifier however it is spaced or cased: "+60 12-345 6789" is "60123456789". */
const bare = (s: string) => s.toLowerCase().replace(/^\s*@/, "@").replace(/[\s().-]/g, "").replace(/^\+/, "").replace(/\/+$/, "");

/**
 * The identifiers in a text that its person never gave: none in `own` (their
 * own words, and the facts they keep themselves). What Jarvis learns by
 * itself may come from a page or a mail it read; a number, an address or a
 * link it carries would then be followed later, every time (lib/learning.ts).
 * So an item holding one the person never said is not kept at all. Empty when
 * there is none.
 */
export function strangers(text: string, own: string): string[] {
  // Full-width digits, letters and "＠" are the same as ASCII ones (NFKC), so "０１２ ３４５" is found as "012 345".
  const said = text.normalize("NFKC");
  const theirs = bare(own.normalize("NFKC"));
  // A year is a date, not somewhere to send anything.
  const found = IDENTIFIERS.flatMap((re) => [...said.matchAll(re)].map((m) => m[0].trim())).filter((f) => !/^(?:19|20)\d\d$/.test(f));
  // Each once, as written: not again as the host inside an address or a link already found.
  const whole = [...new Set(found)].filter((f, _, all) => !all.some((g) => g !== f && g.includes(f)));
  return whole.filter((f) => !theirs.includes(bare(f)));
}
