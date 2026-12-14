import qrcode from "qrcode-generator";
import { api, authHeaders } from "../key";
import { ago, arm, button, el, esc } from "./util";

/**
 * Minting and killing device credentials.
 *
 * The token exists in readable form exactly once — only its digest is stored —
 * so this panel's real job is that single moment: show it large, make it
 * copyable, and make it scannable, because typing thirty-seven characters into a
 * pair of glasses is not a thing anyone will do twice.
 *
 * The QR is generated in the browser. A QR *service* would mean handing a
 * credential that can unlock a car to a third party, which is not a trade worth
 * making for a picture.
 */

interface Device {
  id: string;
  name: string;
  scopes: string[];
  hint: string;
  createdAt: number;
  lastSeenAt?: number;
  revokedAt?: number;
  /** Whose it is, for an admin's view of everyone's. */
  ownerName?: string | null;
}

/** What each scope actually lets a device do, in the words the panel shows. */
const MEANING: Record<string, string> = {
  "*": "everything, including anything added later",
  ask: "ask questions",
  "memory.read": "read saved facts",
  "memory.write": "save and forget facts",
  "car.read": "battery, range, location",
  "car.control": "operate the car, including unlock",
  home: "the house and cameras",
  hermes: "Hermes, your own agent: it can run commands on its machine",
  workshop: "The workshop: jobs may run code and make files, with no network",
  browser: "a browser Jarvis drives, signed in wherever you signed it in",
  computer: "one of your Macs: Jarvis runs commands and uses its apps there when you ask",
  media: "Spotify",
  screen: "maps on the screen, and its owner's Home panels",
  voice: "live voice sessions",
  alerts: "receive alerts and notifications; send notes",
  routines: "make and change routines; send the events that set them off",
  skills: "add skills in chat, and send requests to them",
  components: "components shared with its owner (Settings → Components)",
};

/** A tick box per scope, with what it means: making a device, changing one, or allowing one (ui/Connect.ts). */
export function scopeLabels(scopes: readonly string[], checked: readonly string[]): HTMLLabelElement[] {
  return scopes.map((s) => {
    const label = el("label", s === "*" ? "scope wild" : "scope");
    const box = el("input");
    box.type = "checkbox";
    box.value = s;
    box.checked = checked.includes(s);
    const text = el("span");
    text.append(el("code", "", s), ` ${MEANING[s] ?? ""}`);
    label.append(box, text);
    return label;
  });
}

export class Devices {
  private el: HTMLElement;
  private list: HTMLElement;
  private key: string;
  private scopes: string[] = [];
  /** For an admin: the family, to make a device for one of them. */
  private people: { id: string; name: string }[] = [];

  constructor(key: string) {
    this.key = key;
    this.el = document.createElement("div");
    this.el.id = "devices";
    this.el.className = "panel";
    this.el.innerHTML = `
      <div class="sheet">
        <header>
          <h2>Devices</h2>
          <button class="close" aria-label="Close">Done</button>
        </header>
        <p class="note">
          Anything that is not the car: a microcontroller, a pair of glasses, a script.
          Each gets its own token and its own reach, and can be revoked on its own. A device
          acts as whoever it belongs to — their memory, their mail, their alerts — and never
          reaches further than they may.
          See <code>docs/api.md</code>, and for Even Realities G2 glasses,
          <code>docs/even-g2.md</code>.
        </p>

        <div class="mint">
          <input class="dname" type="text" placeholder="what is it? e.g. garage esp32">
          <select class="dfor" hidden></select>
          <div class="scopes"></div>
          <button class="add primary">Create token</button>
        </div>

        <div class="reveal"></div>
        <div class="list"></div>
        <div class="msg"></div>
      </div>`;
    document.body.appendChild(this.el);
    this.list = this.el.querySelector(".list")!;

    this.el.querySelector(".close")!.addEventListener("click", () => this.hide());
    this.el.querySelector(".add")!.addEventListener("click", () => void this.create());
    // Click the backdrop to dismiss, as the settings sheet does.
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.hide();
    });
  }

  async show(): Promise<void> {
    this.el.classList.add("open");
    this.msg("");
    this.el.querySelector<HTMLElement>(".reveal")!.innerHTML = "";
    await this.load();
  }

  hide(): void {
    this.el.classList.remove("open");
    // Never leave a token sitting on screen in a parked car.
    this.el.querySelector<HTMLElement>(".reveal")!.innerHTML = "";
  }

  private msg(text: string, bad = false): void {
    const m = this.el.querySelector<HTMLElement>(".msg")!;
    m.textContent = text;
    m.classList.toggle("bad", bad);
    // It sits under the list: a refused Edit further up would otherwise seem to do nothing.
    if (bad) m.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch("/api/v1/devices", { headers: authHeaders(this.key) });
      if (!res.ok) throw new Error(`devices ${res.status}`);
      const body = (await res.json()) as { devices: Device[]; scopes: string[]; people?: { id: string; name: string }[] };
      this.scopes = body.scopes ?? [];
      this.people = body.people ?? [];
      this.renderScopes();
      // An admin may make one for someone else in the family: a child's ESP32, say.
      const dfor = this.el.querySelector(".dfor") as unknown as HTMLSelectElement;
      dfor.hidden = this.people.length < 2;
      if (!dfor.options.length) {
        dfor.innerHTML = `<option value="">for me</option>` + this.people.map((p) => `<option value="${esc(p.id)}">for ${esc(p.name)}</option>`).join("");
      }
      this.render(body.devices ?? []);
    } catch (e) {
      this.msg(`Could not load devices: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }

  private renderScopes(): void {
    const box = this.el.querySelector<HTMLElement>(".scopes")!;
    if (box.children.length) return;
    box.replaceChildren(...scopeLabels(this.scopes, ["ask"]));
  }

  private chosen(): string[] {
    return [...this.el.querySelectorAll<HTMLInputElement>(".scopes input:checked")].map(
      (i) => i.value,
    );
  }

  private async create(): Promise<void> {
    const nameEl = this.el.querySelector<HTMLInputElement>(".dname")!;
    const name = nameEl.value.trim();
    if (!name) {
      this.msg("Give it a name, so you know which one to revoke later.", true);
      return;
    }
    const scopes = this.chosen();
    if (!scopes.length) {
      this.msg("Pick at least one thing it may do.", true);
      return;
    }

    this.msg("Creating…");
    try {
      const res = await fetch("/api/v1/devices", {
        method: "POST",
        headers: authHeaders(this.key),
        body: JSON.stringify({ name, scopes, ...((this.el.querySelector(".dfor") as unknown as HTMLSelectElement).value ? { owner: (this.el.querySelector(".dfor") as unknown as HTMLSelectElement).value } : {}) }),
      });
      const body = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !body.token) throw new Error(body.error ?? `status ${res.status}`);

      nameEl.value = "";
      this.reveal(body.token, name);
      this.msg("");
      await this.load();
    } catch (e) {
      this.msg(`Could not create it: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }

  /**
   * The one moment the token exists in readable form.
   *
   * The QR encodes the app URL with the token in the fragment, which is the same
   * `#key=…` route the car already uses — so a pair of glasses can scan it and
   * arrive already authenticated, rather than being typed into.
   */
  private reveal(token: string, name: string): void {
    const url = `${location.origin}/#key=${token}`;
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();

    const box = this.el.querySelector<HTMLElement>(".reveal")!;
    box.innerHTML = `
      <div class="token">
        <strong>${esc(name)} — copy this now</strong>
        <p>This is the only time it is shown. Only a digest is stored, so it cannot
           be recovered; if you lose it, delete this device and make another.</p>
        <div class="tok"><code>${esc(token)}</code><button class="copy">Copy</button></div>
        <div class="qr">${qr.createSvgTag({ cellSize: 4, margin: 2 })}</div>
        <p class="dim">Scan to open Jarvis already signed in — for glasses or a phone.
           For firmware, copy the token and send it as
           <code>Authorization: Bearer …</code>.</p>
      </div>`;

    box.querySelector(".copy")!.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(token);
        this.msg("Copied.");
      } catch {
        // Clipboard needs a secure context and permission; selecting is the fallback.
        const r = document.createRange();
        r.selectNodeContents(box.querySelector(".tok code")!);
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        this.msg("Select and copy it manually.");
      }
    });
  }

  private render(devices: Device[]): void {
    if (!devices.length) {
      this.list.innerHTML = `<p class="note">Nothing connected yet.</p>`;
      return;
    }
    this.list.innerHTML = devices
      .map(
        (d) => `
        <div class="dev${d.revokedAt ? " dead" : ""}" data-id="${esc(d.id)}">
          <div class="who">
            <strong>${esc(d.name)}</strong>
            <span class="dim">${d.ownerName ? `${esc(d.ownerName)}'s · ` : ""}${esc(d.hint)} · seen ${ago(d.lastSeenAt)}</span>
          </div>
          <div class="grants">${d.scopes.map((s) => `<code>${esc(s)}</code>`).join(" ")}</div>
          <div class="rowbtns">
            ${d.revokedAt ? `<span class="dim">revoked</span>` : `<button class="edit">Edit</button><button class="revoke">Revoke</button>`}
            <button class="del">Delete</button>
          </div>
        </div>`,
      )
      .join("");

    const byId = new Map(devices.map((d) => [d.id, d]));
    for (const row of this.list.querySelectorAll<HTMLElement>(".dev")) {
      const id = row.dataset.id!;
      const name = row.querySelector("strong")!.textContent ?? id;
      row.querySelector(".edit")?.addEventListener("click", () => this.edit(row, byId.get(id)!));
      const rev = row.querySelector<HTMLButtonElement>(".revoke");
      const del = row.querySelector<HTMLButtonElement>(".del");
      if (rev) {
        arm(rev, "Revoke for good?", () =>
          this.mutate("PATCH", { id, revoked: true }, `Revoked ${name}.`),
        );
      }
      if (del) arm(del, "Delete for good?", () => this.mutate("DELETE", { id }, `Deleted ${name}.`));
    }
  }

  /** Its name and what it may do, changed in place: the same token, so nothing needs reflashing or reconnecting. */
  private edit(row: HTMLElement, d: Device): void {
    const name = el("input", "rename");
    name.type = "text";
    name.value = d.name;
    name.maxLength = 64;
    name.setAttribute("aria-label", "Name");
    // What a new one may be given, and anything this one already has beyond that.
    const offer = [...new Set([...this.scopes, ...d.scopes])];
    const form = el("div", "scopes");
    form.append(...scopeLabels(offer, d.scopes));
    const bar = el("div", "rowbtns");
    bar.append(button("Save", () => void this.save(d, name, form), "primary"), button("Cancel", () => void this.load()));
    row.querySelector(".who strong")!.replaceWith(name);
    row.querySelector(".grants")!.replaceWith(form);
    row.querySelector(".rowbtns")!.replaceWith(bar);
    name.focus();
  }

  private async save(d: Device, nameEl: HTMLInputElement, form: HTMLElement): Promise<void> {
    const name = nameEl.value.trim();
    if (!name) {
      this.msg("Give it a name, so you can tell it from the others.", true);
      return;
    }
    const scopes = [...form.querySelectorAll<HTMLInputElement>("input:checked")].map((i) => i.value);
    if (!scopes.length) {
      this.msg("Pick at least one thing it may do.", true);
      return;
    }
    try {
      await api(this.key, "PATCH", "/api/v1/devices", { id: d.id, name, scopes });
      this.msg(`Saved ${name}. What it may do takes up to a minute to reach it.`);
      await this.load();
    } catch (e) {
      this.msg(`That did not work: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }

  private async mutate(method: string, body: unknown, ok: string): Promise<void> {
    try {
      const res = await fetch("/api/v1/devices", {
        method,
        headers: authHeaders(this.key),
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      this.msg(ok);
      await this.load();
    } catch (e) {
      this.msg(`That did not work: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }
}
