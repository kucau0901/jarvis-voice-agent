import { authHeaders } from "../key";
import { Services } from "./Services";
import { AlertsPanel } from "./AlertsPanel";
import { LOUDNESS, loudness, setLoudness, type Loudness } from "../loud";
import { speakText } from "../alerts";
import { SectionMenu, type NavGroup } from "./sections";
import { ChatGptPlan } from "./ChatGptPlan";
import { exportSection, moveSection } from "./Export";
import { firmwareSection } from "./Firmware";
import { Skills } from "./Skills";
import { Components } from "./Components";

/** The settings menu: groups, and the sections in each, by id. */
const NAV: NavGroup[] = [
  ["Connections", ["chatgpt", "openai", "car", "home", "hermes", "browser", "workshop", "google", "spotify", "maps", "cameras", "mcp", "skills", "components"]],
  ["How Jarvis behaves", ["router", "voice", "screen", "alerts", "locale"]],
  ["Access and advanced", ["usage", "owner", "devices", "firmware", "export", "move", "advanced"]],
];
const SECTION_KEY = "jarvis.settings.section";
const LOUD_LABEL: Record<Loudness, string> = { normal: "Normal", louder: "Louder", loudest: "Loudest" };

/** GET /api/usage, as the panel reads it (src/worker/lib/usage.ts UsageReport). */
interface UsageEntryView { at: number; surface: string; by: string; ms: number; hops?: number; seconds?: number; ask: string }
interface UsageView {
  month: string;
  total: { questions: number; byHouse: number; cost: { router: number; live: number; jobs: number }; liveSeconds: number; jobs: number; unpriced: number };
  today: { questions: number; cost: { router: number; live: number; jobs: number } };
  medianMs: number | null;
  slowest: UsageEntryView[];
  recent: UsageEntryView[];
  pricesAsOf: string;
  /** Each person's part of the month: "owner" is the first person (lib/context.ts). */
  byPerson?: Record<string, { questions: number; cost: { router: number; live: number; jobs: number } }>;
  /** The month's budget in US dollars (Settings → OpenAI), for those who see everyone's; null for none. */
  budget?: number | null;
  /** The year of chat kept, for everyone, and all Jarvis stores in bytes (lib/transcript.ts), for those who see everyone's. */
  chat?: { messages: number; bytes: number };
}

/** Dollars as the panel says them: small amounts are the usual case. */
const money = (d: number) => (d === 0 ? "$0" : d < 0.01 ? "under 1¢" : d < 10 ? `$${d.toFixed(2)}` : `$${d.toFixed(0)}`);
const minutes = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  return e;
}

interface RouterState {
  model: string;
  source: "ui" | "env" | "default";
  default: string;
  envModel: string | null;
  listed: boolean | null;
  candidates: string[];
  candidatesError?: string;
  fallback: { model: string; fellBackTo: string; at: number; status?: number; message: string } | null;
}

interface ProbeResult {
  ok: boolean;
  model: string;
  stage?: "call" | "tool" | "chain";
  status?: number;
  error?: string;
  toolMs?: number;
  chainMs?: number;
}

interface ServerRow {
  label: string;
  url: string;
  headers?: Record<string, string>;
  allowedTools?: string[];
  enabled?: boolean;
  hint?: string;
}

/**
 * The router model and the MCP servers.
 *
 * Meant for a phone or laptop rather than the car: adding a server means typing
 * a URL and a token, which is miserable on the Tesla keyboard. Changes take
 * effect on the next question, with no redeploy.
 */
export class Settings {
  private el: HTMLElement;
  private list: HTMLElement;
  private router: HTMLElement;
  private servers: ServerRow[] = [];
  private routerState: RouterState | null = null;
  private services: Services;
  /** The owner's ChatGPT plan, first among the connections (ui/ChatGptPlan.ts). */
  private plan: ChatGptPlan;
  /** Outside services added in chat, and their keys (ui/Skills.ts). */
  private skills: Skills;
  /** Other systems plugged in, what each offers, and who reaches it (ui/Components.ts). */
  private components: Components;
  /** The version line under the menu, filled by loadVersion(). */
  private versionLine = node("p", "");
  private menu: SectionMenu;

  constructor(private key: string) {
    this.el = document.createElement("div");
    this.el.id = "settings";
    this.el.className = "panel";
    this.el.innerHTML = `
      <div class="sheet setsheet">
        <header>
          <button class="back" type="button">‹ All settings</button>
          <h2>Settings</h2>
          <button class="close" aria-label="Close">Done</button>
        </header>
        <div class="setwrap">
        <nav class="setnav" aria-label="Settings sections"></nav>
        <div class="setbody">
        <div class="services"></div>
        <section class="router svc" data-section="router" data-title="Router model" data-state="on">
          <h3>Router model</h3>
          <p class="note">
            Decides what each question needs — which tool, which system. The voice
            is GPT-Live whichever model this is. A model is tested before it is
            used, and if OpenAI later refuses it, questions fall back to the
            default rather than failing.
          </p>
          <div class="now"></div>
          <select class="pick" aria-label="Router model"></select>
          <div class="rowbtns">
            <button class="rtest">Test</button>
            <button class="use primary">Use this model</button>
            <button class="reset">Reset</button>
          </div>
          <div class="res"></div>
        </section>
        <section class="svc usage" data-section="usage" data-title="Usage and cost" data-state="on">
          <h3>Usage and cost</h3>
          <p class="note">
            What Jarvis has cost you this month, and how it answered. Estimates at
            OpenAI's published prices; OpenAI's own usage page is the bill. Hearing
            and speaking (push-to-talk, and alerts said aloud) are not counted yet.
          </p>
          <div class="now usagenow"></div>
          <div class="res usageres"></div>
        </section>
        <section class="svc screen" data-section="screen" data-title="This screen" data-state="on">
          <h3>This screen</h3>
          <p class="note">Kept on this screen only, so the car and your phone can differ.</p>
          <div class="field">
            <div class="fieldtop"><label>Jarvis's voice</label></div>
            <div class="checks loud" role="group" aria-label="How loud Jarvis speaks"></div>
            <p class="note">
              Jarvis's voice is quieter than music, so it is made louder here, and
              Loudest is where it starts. Set the car's volume for your music and
              leave it: the music then comes back at the volume you left it. Choose
              less if Jarvis is too loud on this screen, or if, in a live
              conversation, it starts to hear itself and interrupt.
            </p>
            <div class="rowbtns"><button class="hear" type="button">Hear it</button></div>
            <div class="res loudres"></div>
          </div>
        </section>
        <section class="svc mcp" data-section="mcp" data-title="MCP servers" data-state="off">
        <h3>MCP servers</h3>
        <p class="note">
          Tools Jarvis can call directly. A header written as
          <code>\${NAME}</code> is filled from a Worker secret and never stored here.
        </p>
        <p class="note src"></p>
        <div class="list"></div>
        <div class="actions">
          <button class="add">Add server</button>
          <button class="save primary">Save</button>
        </div>
        <div class="msg"></div>
        </section>
        </div>
        </div>
      </div>`;
    document.body.appendChild(this.el);
    this.list = this.el.querySelector(".list")!;
    this.router = this.el.querySelector(".router")!;
    this.menu = new SectionMenu(this.el.querySelector<HTMLElement>(".sheet")!, SECTION_KEY);
    const alerts = new AlertsPanel(key);
    this.services = new Services(
      key,
      this.el.querySelector<HTMLElement>(".services")!,
      { alerts: () => alerts.render() },
      () => this.buildNav(),
    );
    this.plan = new ChatGptPlan(key, () => this.buildNav());
    this.el.querySelector(".setbody")!.prepend(this.plan.el);
    this.skills = new Skills(key, () => this.buildNav());
    this.components = new Components(key, () => this.buildNav());
    this.el.querySelector(".setbody")!.append(this.skills.el, this.components.el, firmwareSection(key, () => this.buildNav()), exportSection(key), moveSection(key));
    this.renderLoud();
    this.el.querySelector(".hear")!.addEventListener("click", () => void this.hearLoud());
    this.buildNav();
    this.router.querySelector(".rtest")!.addEventListener("click", () => void this.testModel());
    this.router.querySelector(".use")!.addEventListener("click", () => void this.useModel());
    this.router.querySelector(".reset")!.addEventListener("click", () => void this.resetModel());

    this.el.querySelector(".close")!.addEventListener("click", () => this.hide());
    this.el.querySelector(".add")!.addEventListener("click", () => {
      this.servers.push({ label: "", url: "", enabled: true, headers: {} });
      this.render();
    });
    this.el.querySelector(".save")!.addEventListener("click", () => void this.save());
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.hide();
    });
  }

  /**
   * Which version is running, and whether a newer one is out (GET /api/version).
   * A newer release links to its notes, which say whether updating needs
   * anything doing (docs/RELEASING.md).
   */
  private async loadVersion(): Promise<void> {
    const line = this.versionLine;
    line.className = "navver";
    try {
      const r = await fetch("/api/version", { headers: authHeaders(this.key) });
      if (!r.ok) throw new Error(String(r.status));
      const v = (await r.json()) as {
        version: string;
        repo: string | null;
        latest: { version: string; url: string } | null;
        update: boolean;
        error?: string;
      };
      line.replaceChildren(node("span", `Jarvis ${v.version}`));
      if (v.update && v.latest) {
        const a = document.createElement("a");
        a.href = v.latest.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = `${v.latest.version} is out — what changed`;
        line.appendChild(document.createTextNode(" · "));
        line.appendChild(a);
        line.classList.add("update");
      } else if (v.repo && v.latest && !v.error) {
        line.appendChild(document.createTextNode(" · up to date"));
      }
    } catch {
      line.textContent = "";
    }
  }

  /** Settings → Usage and cost (GET /api/usage, src/worker/lib/usage.ts). */
  /** Whose usage is whose: member ids, and "owner" for the first person (lib/context.ts). */
  private async memberNames(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    try {
      const r = await fetch("/api/hub/members", { headers: authHeaders(this.key) });
      if (!r.ok) return out;
      const { members } = (await r.json()) as { members: { id: string; name: string; first?: boolean }[] };
      for (const m of members) out.set(m.first ? "owner" : m.id, m.name);
    } catch {
      // Names are a nicety; the totals stand without them.
    }
    return out;
  }

  private async loadUsage(): Promise<void> {
    const box = this.el.querySelector<HTMLElement>(".usagenow")!;
    const res = this.el.querySelector<HTMLElement>(".usageres")!;
    try {
      const r = await fetch("/api/usage", { headers: authHeaders(this.key) });
      if (!r.ok) throw new Error(`server said ${r.status}`);
      const u = (await r.json()) as UsageView;
      const t = u.total;
      const cost = t.cost.router + t.cost.live + t.cost.jobs;
      const lines: HTMLElement[] = [];
      const line = (label: string, text: string) => {
        const d = node("div", "");
        d.appendChild(node("b", label));
        d.appendChild(document.createTextNode(` ${text}`));
        lines.push(d);
      };
      const month = new Date(`${u.month}-01T12:00:00`).toLocaleDateString([], { month: "long", year: "numeric" });
      line(`${month}:`, t.questions
        ? `${t.questions} question${t.questions === 1 ? "" : "s"}, ${t.byHouse} answered by Home Assistant for nothing (${Math.round((100 * t.byHouse) / t.questions)}%).`
        : "no questions yet.");
      const parts = [`${money(t.cost.router)} answering`];
      if (t.liveSeconds) parts.push(`${money(t.cost.live)} live (${minutes(t.liveSeconds)})`);
      if (t.jobs) parts.push(`${money(t.cost.jobs)} in ${t.jobs} job${t.jobs === 1 ? "" : "s"}`);
      line("Cost so far:", `about ${money(cost)}: ${parts.join(", ")}.` +
        (t.unpriced ? ` Plus ${t.unpriced.toLocaleString()} tokens from a model with no listed price.` : ""));
      if (u.budget) {
        const [y, m] = u.month.split("-").map(Number);
        const resets = new Date(y!, m!, 1).toLocaleDateString([], { day: "numeric", month: "long" });
        line("Budget:", `${Math.floor((100 * cost) / u.budget)}% of ${money(u.budget)} used; it resets on ${resets}. You are told at 80% and at 100%.`);
      }
      // With a family, each person's part, by name.
      const people = Object.entries(u.byPerson ?? {});
      if (people.length > 1 || (people.length === 1 && people[0]![0] !== "owner")) {
        const names = await this.memberNames();
        const each = people
          .map(([who, p]) => ({ who: names.get(who) ?? (who === "owner" ? "you" : "someone removed"), p, c: p.cost.router + p.cost.live + p.cost.jobs }))
          .sort((a, b) => b.c - a.c)
          .map((x) => `${x.who} ${money(x.c)} (${x.p.questions} question${x.p.questions === 1 ? "" : "s"})`);
        line("By person:", `${each.join("; ")}.`);
      }
      const d = u.today;
      line("Today:", `${d.questions} question${d.questions === 1 ? "" : "s"}, about ${money(d.cost.router + d.cost.live + d.cost.jobs)}.`);
      if (u.chat) line("Chat kept:", `${u.chat.messages.toLocaleString()} messages from the past year; all Jarvis keeps takes ${(u.chat.bytes / 1e6).toFixed(1)} MB.`);
      if (u.medianMs !== null) line("Typical answer:", `${(u.medianMs / 1000).toFixed(1)} s, over the last ${u.recent.filter((e) => e.seconds === undefined && e.surface !== "job" && e.surface !== "image" && e.surface !== "learn").length} questions.`);
      if (u.slowest.length) {
        lines.push(node("h4", "Slowest recently"));
        const ul = node("ul", "");
        for (const e of u.slowest) {
          const li = node("li", "");
          const who = e.by === "home-assistant" ? "Home Assistant" : `the AI${e.hops ? `, ${e.hops} step${e.hops === 1 ? "" : "s"}` : ""}`;
          li.textContent = `${(e.ms / 1000).toFixed(1)} s · ${e.surface} · "${e.ask}" · ${who}`;
          ul.appendChild(li);
        }
        lines.push(ul);
      }
      box.replaceChildren(...lines);
      res.textContent = `Prices as of ${u.pricesAsOf}.`;
    } catch (e) {
      box.replaceChildren();
      res.textContent = `Could not load usage: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** This screen's voice level (loud.ts): one button each, the chosen one lit. */
  private renderLoud(): void {
    const box = this.el.querySelector<HTMLElement>(".checks.loud")!;
    const now = loudness();
    box.replaceChildren(
      ...LOUDNESS.map((level) => {
        const b = node("button", LOUD_LABEL[level]);
        b.type = "button";
        b.className = `check${level === now ? " on" : ""}`;
        b.setAttribute("aria-pressed", String(level === now));
        b.addEventListener("click", () => {
          setLoudness(level);
          this.renderLoud();
          void this.hearLoud();
        });
        return b;
      }),
    );
  }

  /** A sentence at the chosen level, through the same path as a spoken alert. */
  private async hearLoud(): Promise<void> {
    const res = this.el.querySelector<HTMLElement>(".loudres")!;
    res.classList.remove("bad");
    res.textContent = "playing…";
    const ok = await speakText(this.key, "This is how loud I will be.");
    res.textContent = ok ? "" : "Could not play it here. Tap Hear it again.";
    res.classList.toggle("bad", !ok);
  }

  /* ---------- the menu of sections ------------------------------------------ */

  /**
   * Every section, grouped, each with its state. Rebuilt whenever the
   * sections are, so a save that sets something up turns its mark green.
   * Opens on something that needs setting up, else OpenAI.
   */
  private buildNav(): void {
    const note = node("p", "Your ChatGPT plan or an OpenAI key is all Jarvis needs. Everything else is optional, and switches its tools on once set up.");
    note.className = "navnote";
    this.menu.build(NAV, (sections) => sections.find((s) => s.dataset.state === "need")?.dataset.section ?? "chatgpt", [note, this.versionLine]);
  }

  /** Opened on the list, or at one section (a skill's pill in the chat opens Skills). */
  async show(section?: string) {
    this.el.classList.add("open");
    // Every screen starts on the list, and a section opens in its place.
    this.menu.toList();
    if (section) this.menu.choose(section, true);
    this.msg("loading…");
    // Independent: a slow MCP server must not hold the other sections hostage.
    void this.services.load();
    void this.plan.load();
    void this.skills.load();
    void this.components.load();
    void this.loadRouter();
    void this.loadVersion();
    void this.loadUsage();
    await this.loadMcp();
  }

  /**
   * The MCP servers: what is saved, and what they offer now. On its own after
   * saving them: showing the whole sheet again went back to the list on a phone
   * and reloaded every section, losing whatever was typed in the others.
   */
  private async loadMcp() {
    try {
      const res = await fetch("/api/mcp", { headers: authHeaders(this.key) });
      const data = (await res.json()) as {
        servers: ServerRow[];
        source?: "saved" | "default";
        liveTools: { name: string }[];
        liveError: string | null;
      };
      this.servers = data.servers ?? [];
      const mcp = this.el.querySelector<HTMLElement>('[data-section="mcp"]')!;
      mcp.dataset.state = this.servers.some((s) => s.enabled !== false && s.url) ? "on" : "off";
      this.buildNav();
      // Said plainly, because an empty save does not remove the defaults and
      // nothing else on this screen would explain why they came back.
      this.el.querySelector<HTMLElement>(".src")!.textContent =
        data.source === "default"
          ? "These are the built-in defaults from the repo; nothing has been saved here. " +
            "To turn a server off, untick enabled and save — removing every server " +
            "brings the defaults back."
          : "";
      this.render();
      this.msg(
        data.liveError
          ? `Could not reach a server: ${data.liveError}`
          : `${data.liveTools.length} tool${data.liveTools.length === 1 ? "" : "s"} available: ` +
            data.liveTools.map((t) => t.name).join(", "),
        !!data.liveError,
      );
    } catch (e) {
      this.msg(e instanceof Error ? e.message : String(e), true);
    }
  }

  hide() {
    this.el.classList.remove("open");
    this.skills.forget();
    this.components.forget();
  }

  /* ---------- router model ------------------------------------------------ */

  private async loadRouter() {
    this.routerMsg("loading…");
    try {
      const res = await fetch("/api/router", { headers: authHeaders(this.key) });
      if (!res.ok) throw new Error(`server said ${res.status}`);
      this.renderRouter((await res.json()) as RouterState);
      this.routerMsg("");
    } catch (e) {
      this.routerMsg(e instanceof Error ? e.message : String(e), true);
    }
  }

  private renderRouter(st: RouterState) {
    this.routerState = st;
    const now = this.router.querySelector(".now") as HTMLElement;
    now.replaceChildren();

    const line = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = st.model;
    line.appendChild(document.createTextNode("In use: "));
    line.appendChild(b);
    line.appendChild(document.createTextNode(` — ${
      st.source === "ui" ? "chosen here" : st.source === "env" ? "set by the ROUTER_MODEL secret" : "the default"
    }`));
    now.appendChild(line);

    if (st.listed === false) {
      now.appendChild(warn(`${st.model} is not on your OpenAI account any more.`));
    }
    if (st.fallback) {
      const f = st.fallback;
      now.appendChild(warn(
        `OpenAI refused ${f.model} on ${new Date(f.at).toLocaleString()}` +
        `${f.status ? ` (${f.status})` : ""}, so questions are going to ${f.fellBackTo} instead. ` +
        `It said: ${f.message}`,
      ));
    }

    // new Option() sets text, never markup: these names come from OpenAI.
    const pick = this.select();
    pick.replaceChildren();
    const ids = st.candidates.includes(st.model) ? st.candidates : [st.model, ...st.candidates];
    for (const id of ids) {
      const tags = [id === st.model ? "in use" : "", id === st.default ? "default" : ""].filter(Boolean);
      pick.add(new Option(tags.length ? `${id} (${tags.join(", ")})` : id, id, false, id === st.model));
    }
    if (st.candidatesError) {
      now.appendChild(warn(`Could not list your OpenAI models: ${st.candidatesError}`));
    }

    const reset = this.router.querySelector<HTMLButtonElement>(".reset")!;
    reset.textContent = `Reset to ${st.envModel ?? st.default}`;
    reset.disabled = st.source !== "ui";
  }

  /**
   * The Worker's HTMLRewriter types merge into the global `Element`, and its
   * `remove()` clashes with the <select>'s `remove(index)`, so a select cannot
   * be named through querySelector's type parameter. Cast once, here.
   */
  private select(): HTMLSelectElement {
    return this.router.querySelector(".pick") as unknown as HTMLSelectElement;
  }

  private chosen(): string {
    return this.select().value;
  }

  private busy(on: boolean) {
    this.router.querySelectorAll<HTMLButtonElement>("button").forEach((el) => {
      el.disabled = on;
    });
    this.select().disabled = on;
    // Re-apply the rule that Reset only means something when a choice exists.
    if (!on && this.routerState) {
      this.router.querySelector<HTMLButtonElement>(".reset")!.disabled =
        this.routerState.source !== "ui";
    }
  }

  private async testModel() {
    const model = this.chosen();
    this.busy(true);
    this.routerMsg(`testing ${model}…`);
    try {
      const res = await fetch("/api/router/test", {
        method: "POST",
        headers: authHeaders(this.key),
        body: JSON.stringify({ model }),
      });
      const p = (await res.json()) as ProbeResult;
      this.routerMsg(describe(p), !p.ok);
    } catch (e) {
      this.routerMsg(e instanceof Error ? e.message : String(e), true);
    } finally {
      this.busy(false);
    }
  }

  private async useModel() {
    const model = this.chosen();
    this.busy(true);
    this.routerMsg(`testing ${model} before switching…`);
    try {
      const res = await fetch("/api/router", {
        method: "PUT",
        headers: authHeaders(this.key),
        body: JSON.stringify({ model }),
      });
      const r = (await res.json()) as RouterState & { saved?: boolean; probe?: ProbeResult; error?: string };
      if (r.error) throw new Error(r.error);
      this.renderRouter(r);
      this.routerMsg(
        r.saved
          ? `Now using ${model}. ${describe(r.probe!)} Takes effect within a minute.`
          : `Not switched. ${describe(r.probe!)}`,
        !r.saved,
      );
    } catch (e) {
      this.routerMsg(e instanceof Error ? e.message : String(e), true);
    } finally {
      this.busy(false);
    }
  }

  private async resetModel() {
    this.busy(true);
    this.routerMsg("resetting…");
    try {
      const res = await fetch("/api/router", { method: "DELETE", headers: authHeaders(this.key) });
      if (!res.ok) throw new Error(`server said ${res.status}`);
      const r = (await res.json()) as RouterState;
      this.renderRouter(r);
      this.routerMsg(`Back to ${r.model}. Takes effect within a minute.`);
    } catch (e) {
      this.routerMsg(e instanceof Error ? e.message : String(e), true);
    } finally {
      this.busy(false);
    }
  }

  private routerMsg(text: string, bad = false) {
    const m = this.router.querySelector(".res") as HTMLElement;
    m.textContent = text;
    m.classList.toggle("bad", bad);
  }

  private msg(text: string, bad = false) {
    const m = this.el.querySelector(".msg") as HTMLElement;
    m.textContent = text;
    m.classList.toggle("bad", bad);
  }

  private render() {
    this.list.innerHTML = "";
    this.servers.forEach((s, i) => {
      const row = document.createElement("div");
      row.className = "srv";
      const auth = s.headers?.["Authorization"] ?? "";
      row.innerHTML = `
        <label class="on">
          <input type="checkbox" ${s.enabled !== false ? "checked" : ""}> enabled
        </label>
        <input class="label" placeholder="name" value="${esc(s.label)}">
        <input class="url" placeholder="https://…/mcp" value="${esc(s.url)}">
        <input class="auth" placeholder="Authorization (optional)" value="${esc(auth)}">
        <div class="rowbtns">
          <button class="test">Test</button>
          <button class="del">Remove</button>
        </div>
        <div class="res"></div>`;

      row.querySelector<HTMLInputElement>(".on input")!.addEventListener("change", (e) => {
        s.enabled = (e.target as HTMLInputElement).checked;
      });
      row.querySelector<HTMLInputElement>(".label")!.addEventListener("input", (e) => {
        s.label = (e.target as HTMLInputElement).value;
      });
      row.querySelector<HTMLInputElement>(".url")!.addEventListener("input", (e) => {
        s.url = (e.target as HTMLInputElement).value;
      });
      row.querySelector<HTMLInputElement>(".auth")!.addEventListener("input", (e) => {
        const v = (e.target as HTMLInputElement).value;
        s.headers = v ? { Authorization: v } : {};
      });
      row.querySelector(".del")!.addEventListener("click", () => {
        this.servers.splice(i, 1);
        this.render();
      });
      row.querySelector(".test")!.addEventListener("click", async (ev) => {
        const btn = ev.target as HTMLButtonElement;
        const out = row.querySelector(".res") as HTMLElement;
        btn.disabled = true;
        out.textContent = "connecting…";
        try {
          // A masked "***" goes as-is, with the label: the Worker fills it from
          // the stored server, because this page never holds the real value.
          const res = await fetch("/api/mcp/test", {
            method: "POST",
            headers: authHeaders(this.key),
            body: JSON.stringify({ label: s.label, url: s.url, headers: s.headers ?? {} }),
          });
          const r = (await res.json()) as {
            ok: boolean; transport?: string; ms?: number; toolCount?: number;
            tools?: string[]; error?: string;
          };
          // What the server OFFERS is not what Jarvis may USE: Home Assistant
          // offers 85 tools and the allowlist admits 11. Saying only "85 tools"
          // under a server whose allowlist exists reads as all 85 being live.
          const allowed = s.allowedTools?.length ?? 0;
          out.textContent = r.ok
            ? `Reachable: ${r.toolCount} tools offered over ${r.transport} in ${r.ms}ms. ` +
              (allowed
                ? `Jarvis is allowed ${allowed} of them: ${s.allowedTools!.join(", ")}.`
                : `No allowlist, so Jarvis may use all of them: ${(r.tools ?? []).join(", ")}.`)
            : `failed: ${r.error}`;
          out.classList.toggle("bad", !r.ok);
        } catch (e) {
          out.textContent = e instanceof Error ? e.message : String(e);
          out.classList.add("bad");
        } finally {
          btn.disabled = false;
        }
      });

      this.list.appendChild(row);
    });
  }

  private async save() {
    this.msg("saving…");
    try {
      // "***" is sent back as-is and means "unchanged": the Worker restores the
      // stored value. Dropping it here instead is what used to erase a pasted
      // token on any save. Only genuinely empty headers are left out.
      const payload = this.servers.map((s) => ({
        ...s,
        headers: Object.fromEntries(Object.entries(s.headers ?? {}).filter(([, v]) => v)),
      }));
      const res = await fetch("/api/mcp", {
        method: "PUT",
        headers: authHeaders(this.key),
        body: JSON.stringify({ servers: payload }),
      });
      const { error, retype } = (await res.json().catch(() => ({}))) as { error?: string; retype?: string[] };
      if (!res.ok) throw new Error(error ?? `server said ${res.status}`);
      await this.loadMcp();
      // A token stays at the address it was saved for (lib/mcp-config.ts).
      if (retype?.length) {
        this.msg(`Saved, but not the token for ${retype.join(", ")}: a saved token is only sent to the address it was saved for, so type it again for the new one.`, true);
      }
    } catch (e) {
      this.msg(e instanceof Error ? e.message : String(e), true);
    }
  }
}

/** One line a person can act on, from a probe result. */
function describe(p: ProbeResult): string {
  const secs = (ms?: number) => (ms === undefined ? "?" : `${(ms / 1000).toFixed(1)}s`);
  if (p.ok) return `${p.model} passed: tool call in ${secs(p.toolMs)}, follow-up in ${secs(p.chainMs)}.`;
  const where =
    p.stage === "tool" ? "calling a tool" : p.stage === "chain" ? "following up after a tool" : "the first call";
  return `${p.model} failed at ${where}${p.status ? ` (${p.status})` : ""}: ${p.error ?? "no detail"}`;
}

function warn(text: string): HTMLElement {
  const d = document.createElement("div");
  d.className = "warn";
  d.textContent = text;
  return d;
}

const esc = (s: string) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
