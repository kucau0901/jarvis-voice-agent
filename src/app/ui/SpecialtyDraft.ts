import { api } from "../key";
import { button, el } from "./util";

/**
 * A change Jarvis suggests to a specialty (src/worker/lib/specialty-drafts.ts):
 * the way as it is, with what the change adds or puts right marked over it,
 * and what code found in it to watch for. Kept only as it was read here: Keep
 * sends the two hashes this view was given, and the Worker applies the change
 * it holds. Built with textContent: it may carry what a page or a mail said.
 */

/** One waiting, as the list has it. */
export interface Suggested {
  id: string;
  target: string | null;
  name: string;
  held: boolean;
  flags: number;
  at: number;
}

interface Patch {
  steps: { at: number | null; text: string }[];
  when: string[];
  notes: string[];
}
interface Read {
  draft: { id: string; name: string; baseHash: string; draftHash: string; patch: Patch; held: boolean; flags: { kind: string; text: string }[] };
  way: { name: string; when: string[]; steps: string[]; why?: string; text: string; source: string } | null;
  stale: boolean;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One in the list: read it, or not wanted. */
export function draftRow(d: Suggested, open: () => void, drop: () => void): HTMLElement {
  const row = el("div", "routine");
  const top = el("div", "rtop");
  top.append(el("b", "", d.name), el("span", d.flags ? "chip" : "chip off", d.target ? (d.flags ? `${d.flags} to watch for` : "a change") : "a new way"));
  const btns = el("div", "rowbtns");
  btns.append(button("Read it", open), button("Not this", drop));
  row.append(top, btns);
  return row;
}

/** One, whole, to keep or not. `done`: what to say, once answered or closed. */
export async function draftView(key: string, id: string, done: (said: string) => Promise<void>): Promise<HTMLElement> {
  const { draft, way, stale } = (await api(key, "GET", `/api/memory/specialties/suggested?id=${encodeURIComponent(id)}`)) as Read;
  const p = draft.patch;
  const box = el("div", "rform wayform");
  box.appendChild(el("h3", "", `Suggested by Jarvis: ${way?.name ?? draft.name}`));
  box.appendChild(el("p", "note", way ? "A change to this way. It only adds or puts right: nothing in it is taken out. Nothing in it is followed until you keep it." : "A new way. Nothing in it is followed until you keep it; kept, it is yours."));
  if (way?.source === "self") box.appendChild(el("p", "note", "Jarvis learned this way by itself: keeping this makes all of this way yours, not only the change."));
  if (draft.held) box.appendChild(el("p", "note", "It uses your Mac or carries a command: keeping it needs the Mac permission."));

  const card = el("div", "routine waydiff");
  const when = el("div", "rwhen", `For: ${(way?.when ?? []).join(" · ")}`);
  p.when.forEach((w, i) => when.append(i || way?.when.length ? " · " : "", el("ins", "", w)));
  if (way?.when.length || p.when.length) card.appendChild(when);
  const steps = el("ol", "rsteps");
  (way?.steps ?? []).forEach((s, i) => {
    const put = p.steps.find((x) => x.at === i);
    const li = el("li", "");
    if (put) li.append(el("del", "", s), " ", el("ins", "", put.text));
    else li.textContent = s;
    steps.appendChild(li);
  });
  for (const s of p.steps.filter((x) => x.at === null)) {
    const li = el("li", "");
    li.appendChild(el("ins", "", s.text));
    steps.appendChild(li);
  }
  if (steps.childElementCount) card.appendChild(steps);
  if (way?.text) {
    const notes = el("details", "");
    notes.append(el("summary", "", "Its notes, as they are"), el("div", "jobtext", way.text));
    card.appendChild(notes);
  }
  if (p.notes.length) {
    const added = el("div", "jobtext");
    added.appendChild(el("ins", "", p.notes.join("\n")));
    card.appendChild(added);
  }
  if (way?.why) card.appendChild(el("div", "rfacts", way.why));
  card.appendChild(el("h4", "", "What to watch for"));
  if (!draft.flags.length) card.appendChild(el("div", "rfacts", "Code found nothing to watch for in it."));
  for (const f of draft.flags) card.appendChild(el("div", "rfacts bad", f.text));
  const problem = el("div", "rfacts bad");
  card.appendChild(problem);
  box.appendChild(card);

  const answer = (keep: boolean) => async () => {
    for (const b of btns.querySelectorAll("button")) b.disabled = true;
    try {
      await api(key, "POST", "/api/memory/specialties/suggested", { id: draft.id, baseHash: draft.baseHash, draftHash: draft.draftHash, keep });
      await done(!keep ? "Not kept." : way ? `Kept the change to “${way.name}”. What it was is under Earlier.` : `Kept “${draft.name}”.`);
    } catch (e) {
      problem.textContent = why(e);
      for (const b of btns.querySelectorAll("button")) b.disabled = false;
      keepIt.disabled = stale;
    }
  };
  const keepIt = button("Keep it", answer(true), "primary");
  keepIt.disabled = stale;
  if (stale) problem.textContent = "The way changed since Jarvis suggested this: it cannot be kept. Not this lets it go.";
  const btns = el("div", "rowbtns");
  btns.append(keepIt, button("Not this", answer(false)), button("Close", () => void done("")));
  box.appendChild(btns);
  return box;
}
