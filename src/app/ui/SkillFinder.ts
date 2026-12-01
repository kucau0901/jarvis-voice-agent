import { api } from "../key";
import { button, el } from "./util";

/** Where a specialty brought in from elsewhere came from (src/worker/lib/specialty-more.ts Provenance), signed by the Worker. */
export interface WayFrom {
  kind: "file" | "github" | "skills-sh" | "clawhub" | "url" | "well-known" | "shared";
  identifier: string;
  trust: "official" | "trusted" | "community" | "family";
  sha256: string;
  at: number;
  url?: string;
}

/** One found (src/worker/lib/skill-hub.ts Found): `id` opens it. */
interface Found {
  id: string;
  name: string;
  about: string;
  where: string;
  trust: WayFrom["trust"];
  installs?: number;
  url: string;
}

export const TRUST: Record<WayFrom["trust"], string> = { official: "official", trusted: "trusted", community: "community", family: "family" };

/** Where one came from, in a few words, for its row. */
export function fromSaid(f: WayFrom): string {
  if (f.kind === "file") return `from ${f.identifier}`;
  if (f.kind === "shared") return `shared by ${f.identifier}`;
  if (f.kind === "github") return `from ${f.identifier.split("/").slice(0, 2).join("/")}`;
  if (f.kind === "skills-sh") return "from skills.sh";
  if (f.kind === "clawhub") return "from ClawHub";
  return `from ${URL.canParse(f.identifier) ? new URL(f.identifier).host : "elsewhere"}`;
}

/** Whether there is somewhere to look for a newer one: not a file, and not someone in the family. */
export const updatable = (f: WayFrom): boolean => f.kind !== "file" && f.kind !== "shared";

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Memory → Specialties → Find a skill: skills other agents share
 * (src/worker/lib/skill-hub.ts), looked for by words or opened from an
 * address. For admins. What is found is someone else's words, shown as text;
 * nothing is kept until it is read whole in the form and saved.
 */
export class SkillFinder {
  readonly el = el("div", "rform skillfind");
  private key: string;
  private read: (id: string) => Promise<void>;
  private q = el("input");
  private said = el("p", "note");
  private out = el("div", "rlist");

  /** `read`: one found, brought and put in the form; throws why not. */
  constructor(key: string, read: (id: string) => Promise<void>) {
    this.key = key;
    this.read = read;
    this.el.hidden = true;
    this.q.type = "search";
    this.q.placeholder = "pdf, weather, or a skill's address";
    this.q.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void this.look();
    });
    this.said.setAttribute("role", "status");
    const row = el("div", "rowbtns");
    row.append(this.q, button("Look", () => void this.look(), "primary"), button("Close", () => (this.el.hidden = true)));
    this.el.append(
      el("h3", "", "Find a skill"),
      el("p", "note", "Skills other agents share: from Hermes's makers, the repositories Hermes trusts (OpenAI, Anthropic, Hugging Face, NVIDIA), skills.sh and ClawHub. Or paste a GitHub folder, a SKILL.md's address, or a site that shares its skills. Nothing is kept until you have read it and saved it."),
      row,
      this.said,
      this.out,
    );
  }

  show(): void {
    this.el.hidden = false;
    this.q.focus();
  }

  private async look(): Promise<void> {
    const q = this.q.value.trim();
    if (q.length < 2) return;
    this.said.textContent = "Looking…";
    this.out.replaceChildren();
    try {
      const { found, notes } = (await api(this.key, "GET", `/api/memory/specialties/hub?q=${encodeURIComponent(q)}`)) as { found: Found[]; notes: string[] };
      this.said.textContent = [found.length ? "" : "Nothing found.", ...notes].filter(Boolean).join(" ");
      this.out.replaceChildren(...found.map((f) => this.row(f)));
    } catch (e) {
      this.said.textContent = why(e);
    }
  }

  private row(f: Found): HTMLElement {
    const row = el("div", "routine");
    const top = el("div", "rtop");
    top.append(el("b", "", f.name), el("span", f.trust === "community" ? "chip" : "chip on", TRUST[f.trust]));
    const where = el("div", "rwhen", [f.where, f.installs ? `${f.installs.toLocaleString()} installs` : ""].filter(Boolean).join(" · "));
    // Where it lives, to read there: a link only to an https page.
    if (f.url.startsWith("https://")) {
      const link = el("a", "", "where it lives");
      link.href = f.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      where.append(" · ", link);
    }
    row.append(top, where);
    if (f.about) row.appendChild(el("div", "rfacts", f.about));
    const btns = el("div", "rowbtns");
    const open = button("Read it", async () => {
      open.disabled = true;
      this.said.textContent = `Bringing “${f.name}”…`;
      try {
        await this.read(f.id);
        this.said.textContent = "";
        this.el.hidden = true;
      } catch (e) {
        this.said.textContent = `Not brought: ${why(e)}`;
      }
      open.disabled = false;
    });
    btns.appendChild(open);
    row.appendChild(btns);
    return row;
  }
}
