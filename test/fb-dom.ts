// A small stand-in page and a fake Chrome debugging port, for the read-only Facebook proofs' tests
// (test/facebook-hover-proof.test.ts, test/facebook-owner-proof.test.ts). The proofs' own in-page scripts run as
// they are, in a vm, against elements built here; ROUTING_SCRIPT is answered with a canned reading. Nothing here
// reaches a real browser, Facebook or any network.
import { Script } from "node:vm";
import type { BrowserDeps } from "../src/worker/lib/browser.ts";
import { ROUTING_SCRIPT } from "../src/worker/lib/facebook-targets.ts";

export type Kid = El | string;
export type Rect = { left: number; top: number; width: number; height: number };

/** One simple selector: a tag or none, then [attr], [attr="v"] or [attr*="v"]. Anything else is a fault of this file. */
function simple(e: El, s: string): boolean {
  const m = /^([a-z0-9*]*)((?:\[[^\]]+\])*)$/.exec(s);
  if (!m) throw new Error(`a selector this stand-in does not know: ${s}`);
  if (m[1] && m[1] !== "*" && m[1] !== e.tag) return false;
  for (const a of m[2]!.matchAll(/\[([a-z-]+)(?:(\*?=)"([^"]*)")?\]/g)) {
    const v = e.getAttribute(a[1]!);
    if (v === null) return false;
    if (a[2] === "=" && v !== a[3]) return false;
    if (a[2] === "*=" && !v.includes(a[3]!)) return false;
  }
  return true;
}

export class El {
  /** What the pointer is over, as the last mouseMoved left it. */
  static hovered: El | null = null;
  tag: string;
  attrs: Record<string, string>;
  kids: Kid[];
  parentElement: El | null = null;
  rect: Rect = { left: 0, top: 0, width: 0, height: 0 };
  style: Record<string, string> = {};
  constructor(tag: string, attrs: Record<string, string>, kids: Kid[]) {
    this.tag = tag;
    this.attrs = attrs;
    this.kids = kids;
    for (const k of kids) if (k instanceof El) k.parentElement = this;
  }
  get tagName(): string {
    return this.tag.toUpperCase();
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("");
  }
  get innerText(): string {
    return this.textContent;
  }
  getAttribute(name: string): string | null {
    return Object.hasOwn(this.attrs, name) ? this.attrs[name]! : null;
  }
  matches(selector: string): boolean {
    if (selector === ":hover") return El.hovered !== null && this.contains(El.hovered);
    return selector.split(",").some((part) => simple(this, part.trim()));
  }
  closest(selector: string): El | null {
    for (let e: El | null = this; e; e = e.parentElement) if (e.matches(selector)) return e;
    return null;
  }
  contains(o: unknown): boolean {
    for (let e = o instanceof El ? o : null; e; e = e.parentElement) if (e === this) return true;
    return false;
  }
  under(): El[] {
    const out: El[] = [];
    for (const k of this.kids) if (k instanceof El) out.push(k, ...k.under());
    return out;
  }
  querySelectorAll(selector: string): El[] {
    return this.under().filter((e) => e.matches(selector));
  }
  getBoundingClientRect() {
    const r = this.rect;
    return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
  }
  add(...kids: El[]): this {
    for (const k of kids) {
      k.parentElement = this;
      this.kids.push(k);
    }
    return this;
  }
  remove(): void {
    const p = this.parentElement;
    if (p) p.kids = p.kids.filter((k) => k !== this);
    this.parentElement = null;
  }
}

export const h = (tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): El => new El(tag, attrs, kids);
/** `e`, placed on the screen. */
export const at = (e: El, left: number, top: number, width: number, height: number): El => ((e.rect = { left, top, width, height }), e);
export const mid = (e: El) => ({ x: e.rect.left + e.rect.width / 2, y: e.rect.top + e.rect.height / 2 });

export interface Page {
  url: string;
  body: El;
  root: El;
  readyState: string;
  innerWidth: number;
  innerHeight: number;
  /** Not the top frame. */
  framed: boolean;
  /** For a contract that reaches for an element in no document of this page. */
  other: El | null;
  /** Every script run, and how many with each mark. */
  scripts: string[];
  runs: Record<string, number>;
  elementFromPoint(x: number, y: number): El | null;
  run(script: string): string;
}

export function makePage(url: string, body: El[]): Page {
  const b = h("body", {}, ...body);
  const root = h("html", {}, b);
  const page: Page = {
    url,
    body: b,
    root,
    readyState: "complete",
    innerWidth: 1280,
    innerHeight: 900,
    framed: false,
    other: null,
    scripts: [],
    runs: {},
    elementFromPoint(x, y) {
      const all = [root, ...root.under()];
      const here = all.filter((e) => e.style.display !== "none" && e.rect.width > 0 && e.rect.height > 0 && x >= e.rect.left && x < e.rect.left + e.rect.width && y >= e.rect.top && y < e.rect.top + e.rect.height);
      return here[here.length - 1] ?? null;
    },
    run(script) {
      page.scripts.push(script);
      const mark = /\/\*proof:(\w+)\*\//.exec(script)?.[1] ?? "?";
      page.runs[mark] = (page.runs[mark] ?? 0) + 1;
      const u = new URL(page.url);
      const location = Object.freeze({ href: u.href, origin: u.origin, pathname: u.pathname, protocol: u.protocol });
      const window: Record<string, unknown> = {};
      window.top = page.framed ? {} : window;
      const document = {
        readyState: page.readyState,
        body: b,
        documentElement: root,
        other: page.other,
        querySelectorAll: (s: string) => root.querySelectorAll(s),
        elementFromPoint: (x: number, y: number) => page.elementFromPoint(x, y),
      };
      const getComputedStyle = (e: El) => ({ pointerEvents: "auto", display: "block", visibility: "visible", opacity: "1", ...e.style });
      return String(new Script(script).runInNewContext({ window, location, document, URL, getComputedStyle, innerWidth: page.innerWidth, innerHeight: page.innerHeight }));
    },
  };
  return page;
}

export interface Chrome {
  /** The tab as /json/list shows it. */
  tab: { id: string; url: string; socket?: string };
  /** Each list after the first shows this instead, when given. */
  laterTab?: { id: string; url: string };
  /** What ROUTING_SCRIPT finds structured. */
  structured: string[];
  /** After each mouseMoved has moved the pointer. */
  onHover?: (x: number, y: number) => void;
  /** Before each reading with this mark is run. */
  beforeRun?: (mark: string, n: number) => void;
  /** A message box comes up instead of an answer. */
  boxOn?: (method: string, params: Record<string, unknown>) => boolean;
  /** The input lands, then the connection goes without an answer. */
  dropOn?: (method: string, params: Record<string, unknown>) => boolean;
}

export function fakeChrome(page: Page, over: Partial<Chrome> = {}) {
  const c: Chrome = { tab: { id: "A", url: page.url }, structured: [], ...over };
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const fetched: string[] = [];
  let lists = 0;
  let dialled = 0;
  let closed = 0;
  const deps: BrowserDeps = {
    base: "http://127.0.0.1:9222",
    fetch: async (url, init) => {
      fetched.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/json/list")) {
        const t = lists++ > 0 && c.laterTab ? c.laterTab : c.tab;
        return { ok: true, status: 200, text: async () => JSON.stringify([{ id: t.id, type: "page", url: t.url, webSocketDebuggerUrl: c.tab.socket ?? `ws://127.0.0.1:9222/devtools/page/${t.id}` }]) };
      }
      return { ok: false, status: 404, text: async () => "" };
    },
    dial: async (_url, onText, onClose) => {
      dialled++;
      let open = true;
      return {
        send: (text) => {
          const m = JSON.parse(text) as { id: number; method: string; params: Record<string, unknown> };
          sent.push({ method: m.method, params: m.params ?? {} });
          if (!open) return;
          const say = (o: unknown) => queueMicrotask(() => open && onText(JSON.stringify(o)));
          if (c.boxOn?.(m.method, m.params ?? {})) return say({ method: "Page.javascriptDialogOpening", params: { type: "alert", message: "Hello" } });
          if (m.method === "Runtime.evaluate") {
            const x = String(m.params.expression);
            let value: string;
            if (x === ROUTING_SCRIPT) {
              const n = c.structured.length;
              value = JSON.stringify({ v: 1, ok: true, candidates: n, structured: n, rejected: {}, ids: c.structured });
            } else {
              const mark = /\/\*proof:(\w+)\*\//.exec(x)?.[1] ?? "?";
              c.beforeRun?.(mark, (page.runs[mark] ?? 0) + 1);
              value = page.run(x);
            }
            return say({ id: m.id, result: { result: { type: "string", value } } });
          }
          if (m.method === "Input.dispatchMouseEvent" && m.params.type === "mouseMoved") {
            const x = Number(m.params.x);
            const y = Number(m.params.y);
            El.hovered = page.elementFromPoint(x, y);
            c.onHover?.(x, y);
          }
          if (c.dropOn?.(m.method, m.params ?? {})) {
            open = false;
            return void queueMicrotask(() => onClose("gone"));
          }
          say({ id: m.id, result: {} });
        },
        close: () => {
          open = false;
          closed++;
        },
      };
    },
    sleep: async () => {},
  };
  const methods = () => sent.map((s) => s.method);
  const inputs = () => sent.filter((s) => s.method.startsWith("Input."));
  return { c, deps, sent, fetched, methods, inputs, dialled: () => dialled, closed: () => closed };
}
