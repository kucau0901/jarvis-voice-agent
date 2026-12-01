import { api } from "../key";
import { sizeSaid } from "../jobWords";
import { button, el } from "./util";

/**
 * A specialty shared in the family (src/worker/lib/specialty-share.ts): who
 * it is offered to, and one offered to them, read whole before it is kept.
 * Built with textContent: it is someone else's words.
 */

/** One offered to them, as their list has it. */
export interface Offer {
  id: string;
  fromName: string;
  name: string;
  at: number;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A new file's words, to be read before it is kept; null when it is not text. */
export function textOf(data: string): string | null {
  const bin = atob(data.replace(/-/g, "+").replace(/_/g, "/"));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** The header a skill came with, whole, to read before it is kept: it goes wherever the skill is exported. */
export function headerShown(front: string): HTMLElement {
  const box = el("div", "wayfile");
  const seen = el("details", "");
  seen.append(el("summary", "", "Its header, as it came"), el("pre", "", front));
  box.appendChild(seen);
  return box;
}

/** Who to offer one to, chosen under its row: everyone else, or some. `done`: what to say, once shared or not. */
export async function shareBox(key: string, id: string, done: (said: string, bad?: boolean) => void): Promise<HTMLElement> {
  const box = el("div", "rform");
  const { people } = (await api(key, "GET", "/api/memory/specialties/share")) as { people: { person: string; name: string }[] };
  if (!people.length) {
    const btns = el("div", "rowbtns");
    btns.appendChild(button("Close", () => done("")));
    box.append(el("p", "note", "There is no one else in the family to share it with."), btns);
    return box;
  }
  const chosen = new Set<string>();
  const checks = el("div", "checks");
  for (const p of people) {
    const b = button(p.name || "Someone", () => {
      if (chosen.has(p.person)) chosen.delete(p.person);
      else chosen.add(p.person);
      b.classList.toggle("on", chosen.has(p.person));
    }, "check");
    checks.appendChild(b);
  }
  const share = button("Share", async () => {
    if (!chosen.size) return done("Choose who to share it with.", true);
    share.disabled = true;
    try {
      const { to } = (await api(key, "POST", "/api/memory/specialties/share", { id, to: [...chosen] })) as { to: string[] };
      done(`Offered to ${to.join(", ")}: each reads it and keeps it, or not.`);
    } catch (e) {
      share.disabled = false;
      done(why(e), true);
    }
  }, "primary");
  const btns = el("div", "rowbtns");
  btns.append(share, button("Cancel", () => done("")));
  box.append(el("p", "note", "Each is offered it as it is now, and reads it before they keep it. What they keep is theirs: your changes after do not reach it."), checks, btns);
  return box;
}

/** One offered to them, whole, to keep or not. `done`: what to say, once answered or closed. */
export async function offerView(key: string, o: Offer, done: (said: string) => Promise<void>): Promise<HTMLElement> {
  const box = el("div", "rform wayform");
  const { draft } = (await api(key, "GET", `/api/memory/specialties/offer?id=${encodeURIComponent(o.id)}`)) as {
    draft: { name: string; when: string[]; steps: string[]; why?: string; text: string; files: { name: string; data: string }[]; notes: string[]; front?: string };
  };
  box.appendChild(el("h3", "", `Shared with you: ${draft.name}`));
  for (const n of draft.notes) box.appendChild(el("p", "note", n));
  if (draft.front) box.appendChild(headerShown(draft.front));
  if (draft.when.length) box.appendChild(el("div", "rwhen", `For: ${draft.when.join(" · ")}`));
  if (draft.steps.length) {
    const steps = el("ol", "rsteps");
    for (const s of draft.steps) steps.appendChild(el("li", "", s));
    box.appendChild(steps);
  }
  if (draft.text) box.appendChild(el("div", "jobtext", draft.text));
  if (draft.why) box.appendChild(el("div", "rfacts", draft.why));
  if (draft.files.length) {
    const files = el("div", "wayfiles");
    for (const f of draft.files) {
      const one = el("div", "wayfile", `${f.name} (${sizeSaid(Math.floor((f.data.length * 3) / 4))})`);
      const text = textOf(f.data);
      if (text === null) one.appendChild(el("small", "rfacts", "Not text: it cannot be shown here."));
      else {
        const seen = el("details", "");
        seen.append(el("summary", "", "What is in it"), el("pre", "", text));
        one.appendChild(seen);
      }
      files.appendChild(one);
    }
    box.append(el("h4", "", "Files with it"), files);
  }
  const problem = el("small", "rfacts bad");
  const answer = (keep: boolean) => async () => {
    for (const b of btns.querySelectorAll("button")) b.disabled = true;
    try {
      const r = (await api(key, "POST", "/api/memory/specialties/offer", { id: o.id, keep })) as { left?: number };
      await done(keep ? `Kept “${draft.name}”${r.left ? `, without its ${r.left === 1 ? "file" : `${r.left} files`}: files are for whoever may use the workshop` : ""}.` : "Not kept.");
    } catch (e) {
      problem.textContent = why(e);
      for (const b of btns.querySelectorAll("button")) b.disabled = false;
    }
  };
  const btns = el("div", "rowbtns");
  btns.append(button("Keep it", answer(true), "primary"), button("No thanks", answer(false)), button("Close", () => void done("")));
  box.append(problem, btns);
  return box;
}
