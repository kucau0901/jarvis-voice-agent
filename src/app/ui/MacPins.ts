import { api } from "../key";
import { arm, button, el } from "./util";

/**
 * Routines → Mac commands: a person's pinned commands for their own Macs
 * (src/worker/lib/mac-pins.ts), which routines run by code at a time they
 * set, with no model. Each is shown whole; one that changes things is not
 * routines' until they allow it here, after a confirmation. Drawn only for
 * someone with a Mac to pin for: everyone else gets nothing at all.
 *
 * Built with textContent throughout: a command may have come from a skill
 * someone else wrote.
 */

export interface PinView {
  id: string;
  name: string;
  mac: string;
  macName: string;
  text: string;
  effect: "reads" | "changes";
  routines: boolean;
  gapMin: number;
}
interface Mac { id: string; name: string }

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
let radios = 0;

export class MacPins {
  /** The section, filled only once a Mac of theirs is known. */
  readonly el = el("div", "");
  private key: string;
  private pins: PinView[] = [];
  private macs: Mac[] = [];
  /** Told the pins whenever they are loaded (ui/Routines.ts offers those routines may run). */
  onLoad: (pins: PinView[]) => void = () => {};

  constructor(key: string) {
    this.key = key;
  }

  /** Whether there is anything to show: some Mac of theirs, and the computer scope. */
  async load(): Promise<boolean> {
    try {
      ({ pins: this.pins, macs: this.macs } = (await api(this.key, "GET", "/api/hub/macpins")) as { pins: PinView[]; macs: Mac[] });
    } catch {
      this.pins = [];
      this.macs = [];
    }
    this.onLoad(this.pins);
    if (!this.macs.length) {
      this.el.replaceChildren();
      return false;
    }
    this.draw();
    return true;
  }

  private draw(): void {
    const msg = el("div", "msg");
    const list = el("div", "rlist");
    list.append(...(this.pins.length ? this.pins.map((p) => this.row(p, msg)) : [el("p", "note", "None yet.")]));
    const add = button("Pin a command…", () => {
      add.replaceWith(this.form(undefined, () => void this.load()));
    });
    this.el.replaceChildren(
      el("h3", "", "Mac commands"),
      el("p", "note",
        "Exact commands for your Macs, which a routine runs at a time you set, by itself, with no model: it says only when one fails, unless you ask to hear every time. " +
        "What a command calls (a script, an ssh to another machine, your shell's settings) runs as it is when it runs."),
      list,
      add,
      msg,
    );
  }

  private row(p: PinView, msg: HTMLElement): HTMLElement {
    const row = el("div", "routine");
    const top = el("div", "rtop");
    top.append(el("b", "", p.name), el("span", "chip off", p.macName));
    row.append(top, el("pre", "pintext", p.text));
    row.appendChild(el("div", "rfacts", `${p.effect === "reads" ? "Only reads" : "Changes things"} · at most every ${p.gapMin} min · ${p.routines ? "routines may run it" : "routines may not run it"}`));
    const act = (body: Record<string, unknown>, done: string) => async () => {
      try {
        await api(this.key, "PATCH", "/api/hub/macpins", { id: p.id, ...body });
        await this.load();
        this.el.querySelector<HTMLElement>(".msg")!.textContent = done;
      } catch (e) {
        msg.textContent = why(e);
      }
    };
    const btns = el("div", "rowbtns");
    if (p.routines) btns.appendChild(button("Stop routines running it", () => void act({ routines: false }, "Routines no longer run it.")()));
    else if (p.effect === "reads") btns.appendChild(button("Let routines run it", () => void act({ routines: true }, "Routines may run it.")()));
    else {
      // One that changes things, run with nobody watching: asked twice.
      const allow = button("Let routines run it", () => {});
      arm(allow, "It changes things, with nobody watching: sure?", act({ routines: true }, "Routines may run it."));
      btns.appendChild(allow);
    }
    const remove = button("Remove", () => {});
    arm(remove, "Remove it? Its routines will fail", async () => {
      try {
        await api(this.key, "DELETE", `/api/hub/macpins?id=${encodeURIComponent(p.id)}`);
        await this.load();
      } catch (e) {
        msg.textContent = why(e);
      }
    });
    btns.appendChild(remove);
    row.appendChild(btns);
    return row;
  }

  /** A command to pin, typed or brought from a skill (ui/Specialties.ts); null when they have no Mac to pin it for. */
  async formFor(prefill: { text: string; name: string }, saved: () => void): Promise<HTMLElement | null> {
    if (!this.macs.length) await this.load();
    return this.macs.length ? this.form(prefill, saved) : null;
  }

  private form(prefill: { text: string; name: string } | undefined, saved: () => void): HTMLElement {
    const f = el("div", "rform");
    const mac = document.createElement("select");
    for (const m of this.macs) mac.add(new Option(m.name, m.id));
    mac.setAttribute("aria-label", "Which Mac");
    const name = document.createElement("input");
    name.placeholder = "name, e.g. Disk space";
    name.value = prefill?.name ?? "";
    const text = document.createElement("textarea");
    text.rows = 3;
    text.spellcheck = false;
    text.autocapitalize = "off";
    text.placeholder = "df -h /";
    text.value = prefill?.text ?? "";
    // No default: whether it changes things is theirs to say.
    const group = `pineffect${++radios}`;
    const effect = (value: string, label: string) => {
      const l = el("label", "on");
      const r = document.createElement("input");
      r.type = "radio";
      r.name = group;
      r.value = value;
      l.append(r, document.createTextNode(` ${label}`));
      return { l, r };
    };
    const reads = effect("reads", "It only reads");
    const changes = effect("changes", "It changes things");
    const gap = document.createElement("input");
    Object.assign(gap, { type: "number", min: "15", max: "1440", value: "60" });
    const gapRow = el("label", "on");
    gapRow.append(gap, document.createTextNode(" minutes at least between two runs"));
    const msg = el("div", "msg");
    const save = button("Pin it", () =>
      void (async () => {
        const chosen = reads.r.checked ? "reads" : changes.r.checked ? "changes" : null;
        if (!chosen) {
          msg.textContent = "Say whether it only reads or changes things.";
          return;
        }
        try {
          await api(this.key, "POST", "/api/hub/macpins", { mac: mac.value, name: name.value, text: text.value, effect: chosen, gapMin: Number(gap.value) });
          f.replaceChildren(el("p", "note", chosen === "reads" ? "Pinned: a routine can run it now." : "Pinned. It changes things, so no routine runs it until you allow that in Routines → Mac commands."));
          saved();
        } catch (e) {
          // The server's words, as they are: a hidden character, too long, already pinned.
          msg.textContent = why(e);
        }
      })(), "primary");
    f.append(mac, name, text, reads.l, changes.l, gapRow, save, msg);
    return f;
  }
}
