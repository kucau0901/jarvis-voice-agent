/**
 * A question out of hops whose rest may go to a background job (lib/router.ts handOff): the last hop's reply, read
 * back (lib/router-prompt.ts handOffSteps), and what is said once a job has been accepted. Pure, so Node tests it
 * (test/job-handoff.test.ts).
 */

/** Said after the answer, and only once a job has been accepted: true then, and promising nothing about how it ends. */
export const HANDED_OFF = "I've started a background job to look further; it's in Jobs.";

/** A handed-off job's title when what they asked leaves nothing to name it by: never derived from the brief. */
export const HANDOFF_TITLE = "Looking further into your question";

/** A BRIEF label at the start of a line, however it is dressed (bold, a heading, a list mark). */
const LINE_BRIEF = /^[ \t>#*_-]*brief[ \t*_]*:/im;
/** Or anywhere, in capitals: the label put on the answer's own line. */
const ANY_BRIEF = /\bBRIEF\b[ \t*_]*:/;
/**
 * Or on the answer's own line in any case, where it reads as a label rather than words: starting a sentence
 * ("Two. Brief: …") or marked up ("**Brief:**"). "in brief:" inside a sentence is neither.
 */
const INLINE_BRIEF = /(?<=[.!?]["')\]]*[ \t]+)[*_]*brief[ \t*_]*:|(?<!\w)[*_]+[ \t]*brief[ \t*_]*:/i;
const ANSWER_LABEL = /^[ \t>#*_-]*answer[ \t*_]*:[ \t*_]*/i;
const NO_BRIEF = /^(none|nothing|n\/?a|-+)\.?$/i;

/**
 * The last hop's reply: what is said, and the brief for a job only when the reply is in the shape asked for, an
 * answer and then a line starting BRIEF:. Without a label it is said as it is. Whatever follows a BRIEF label is
 * never said, in the shape or not: a brief is for the job, not for the person.
 */
export function handOffOf(text: string): { say: string; brief: string | null } {
  const line = LINE_BRIEF.exec(text);
  const any = ANY_BRIEF.exec(text);
  const inline = INLINE_BRIEF.exec(text);
  const cut = Math.min(line?.index ?? Infinity, any?.index ?? Infinity, inline?.index ?? Infinity);
  const say = (cut === Infinity ? text : text.slice(0, cut)).replace(ANSWER_LABEL, "").replace(/[\s*_#>-]+$/, "").trim();
  if (cut === Infinity) return { say, brief: null };
  const rest = text.slice(cut).replace(/^[ \t>#*_-]*brief[ \t*_]*:[ \t*_]*/i, "").trim();
  const shaped = line?.index === cut && !!say && !!rest && !NO_BRIEF.test(rest) && !LINE_BRIEF.test(rest) && !ANY_BRIEF.test(rest) && !INLINE_BRIEF.test(rest) &&!/^[ \t>#*_-]*answer[ \t*_]*:/im.test(rest);
  return { say, brief: shaped ? rest : null };
}
