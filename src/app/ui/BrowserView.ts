import { api } from "../key";
import { button, el } from "./util";
import { BrowserInputQueue, type ViewEvent } from "./browser-input.ts";
export type { ViewEvent } from "./browser-input.ts";

/**
 * The browser's screen as a picture that takes a hand (src/worker/routes/browser.ts):
 * fetched a few times a second while it can be seen, with taps, drags, the
 * wheel and keys sent back as real input. The Browser panel is built round
 * one (ui/Browser.ts); so is the card Jarvis puts in a conversation when it
 * hands the page over (browserCard, below).
 */

export interface Screen {
  jpeg: string;
  width: number;
  height: number;
  url: string;
  title: string;
}

/** The keys passed on as keys; anything else typed is text. */
const KEYS = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]);

export class BrowserView {
  readonly el: HTMLImageElement;
  private key: string;
  private screen: Screen | null = null;
  private timer = 0;
  private on = false;
  private pointer: number | null = null;
  private queue: BrowserInputQueue;
  private reading = false;
  private generation = 0;
  /** A down was sent but we have not yet confirmed its release. */
  private remoteHeld = false;
  private activeUntil = 0;
  private refresh = false;
  private seen: (s: Screen) => void;
  private say: (text: string, bad?: boolean) => void;
  private inputStatus(): void {
    const paused = this.queue.typingPaused;
    this.say(paused ? "The browser didn't confirm that input. Check the page, then click the field again to resume typing." : "", paused);
  }

  /** `calm`: in a conversation, the wheel scrolls the conversation until the picture has been pressed. */
  constructor(key: string, seen: (s: Screen) => void, say: (text: string, bad?: boolean) => void, calm = false) {
    this.key = key;
    this.seen = seen;
    this.say = say;
    const post = (events: ViewEvent[]) => api(this.key, "POST", "/api/browser/input", { events }, AbortSignal.timeout(25_000));
    this.queue = new BrowserInputQueue(async (events) => {
      if (events.some((e) => e.kind === "mouse" && e.type === "down")) this.remoteHeld = true;
      await post(events);
      for (const e of events) {
        if (e.kind === "mouse" && (e.type === "down" || e.type === "up")) this.remoteHeld = e.type === "down";
      }
    }, async (failed) => {
      if (this.on) {
        this.inputStatus();
        this.activeUntil = performance.now() + 1000;
        this.refresh = true;
        this.schedule(0);
      }
      if (failed) {
        this.pointer = null;
        if (this.remoteHeld) {
          this.remoteHeld = false;
          // Only release the button, once. Never resend keys or text.
          await post(this.cornerRelease()).catch(() => {});
        }
      }
    });
    this.el = el("img", "bscreen");
    this.el.alt = "The browser's screen";
    this.el.tabIndex = 0;
    this.el.draggable = false;

    this.el.addEventListener("pointerdown", (e) => {
      if (!this.on || !this.inSight() || this.pointer !== null || e.button !== 0) return;
      const at = this.at(e);
      if (!at) return;
      if (this.queue.typingPaused) {
        this.queue.rearm();
        this.inputStatus();
      }
      e.preventDefault();
      // Without moving the page under the finger: the next tap must land where it was aimed.
      this.el.focus({ preventScroll: true });
      this.el.setPointerCapture(e.pointerId);
      this.pointer = e.pointerId;
      this.send([{ kind: "mouse", type: "down", ...at }]);
    });
    this.el.addEventListener("pointermove", (e) => {
      const at = this.pointer === e.pointerId ? this.at(e) : null;
      if (at) this.send([{ kind: "mouse", type: "move", ...at }]);
    });
    this.el.addEventListener("pointerup", (e) => {
      if (this.pointer !== e.pointerId) return;
      this.pointer = null;
      const at = this.at(e);
      this.queue.add([{ kind: "mouse", type: "up", ...(at ?? { x: 0, y: 0 }) }]);
    });
    // A touch that turned into a pinch (zooming in to see): let go in a corner, so nothing on the page is pressed.
    const cancel = (e: PointerEvent) => { if (this.pointer === e.pointerId) this.release(); };
    this.el.addEventListener("pointercancel", cancel);
    this.el.addEventListener("lostpointercapture", cancel);
    this.el.addEventListener("wheel", (e) => {
      if (!this.on || (calm && document.activeElement !== this.el)) return;
      e.preventDefault();
      this.wheel(e.deltaY, this.at(e) ?? undefined);
    }, { passive: false });
    // With a keyboard: keys pressed while the picture has focus go straight to the browser.
    this.el.addEventListener("keydown", (e) => {
      if (!this.on || !this.inSight() || e.metaKey || e.ctrlKey || e.altKey) return;
      if (KEYS.has(e.key)) this.send([{ kind: "key", key: e.key }]);
      else if (e.key.length === 1) this.send([{ kind: "text", text: e.key }]);
      else return;
      e.preventDefault();
    });
  }

  start(): void {
    if (this.on) return;
    this.on = true;
    this.refresh = true;
    this.schedule(0);
  }

  stop(): void {
    this.queue.clear();
    this.pointer = null;
    if (this.remoteHeld) this.releaseRemote();
    this.on = false;
    this.generation++;
    this.screen = null;
    this.el.removeAttribute("src");
    clearTimeout(this.timer);
  }

  private release(): void {
    if (this.pointer === null) return;
    this.pointer = null;
    this.releaseRemote();
  }

  private releaseRemote(): void {
    this.queue.add(this.cornerRelease());
  }

  private cornerRelease(): ViewEvent[] {
    return [{ kind: "mouse", type: "move", x: 0, y: 0 }, { kind: "mouse", type: "up", x: 0, y: 0 }];
  }

  /** Where on the browser's own screen a point on the picture is. */
  private at(e: MouseEvent): { x: number; y: number } | null {
    const r = this.el.getBoundingClientRect();
    if (!this.screen || !r.width || !r.height) return null;
    const to = (ratio: number, size: number) => Math.round(Math.max(0, Math.min(1, ratio)) * Math.max(0, size - 1));
    return { x: to((e.clientX - r.left) / r.width, this.screen.width), y: to((e.clientY - r.top) / r.height, this.screen.height) };
  }

  wheel(dy: number, at?: { x: number; y: number }): void {
    if (!this.screen) return;
    this.send([{ kind: "wheel", x: at?.x ?? Math.round(this.screen.width / 2), y: at?.y ?? Math.round(this.screen.height / 2), dy }]);
  }

  send(events: ViewEvent[]): void {
    if (this.on) this.queue.add(events);
  }

  /** Whether the picture is on the page and where it can be seen: nothing is fetched for one that is not. */
  private inSight(): boolean {
    if (document.hidden || !this.el.isConnected) return false;
    // A card in the conversation rests while a panel is open over it.
    if (!this.el.closest(".panel") && document.querySelector(".panel.open")) return false;
    const r = this.el.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
  }

  private schedule(ms: number): void {
    if (!this.on || this.reading) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.tick(), ms);
  }

  /** One screenshot request at a time; input and painting do not block one another. */
  private async tick(): Promise<void> {
    if (!this.on || this.reading) return;
    if (!this.inSight()) return this.schedule(500);
    this.reading = true;
    this.refresh = false;
    const generation = this.generation;
    let failed = false;
    try {
      const s = (await api(this.key, "GET", "/api/browser/screen")) as Screen;
      // A stale snapshot can still advance the picture during sustained input;
      // a fresh request immediately follows it, never the other way around.
      if (this.on && generation === this.generation && this.inSight()) {
        this.screen = s;
        this.el.src = `data:image/jpeg;base64,${s.jpeg}`;
        this.seen(s);
      }
    } catch (e) {
      failed = true;
      if (this.on && generation === this.generation && !this.queue.typingPaused) this.say(e instanceof Error ? e.message : String(e), true);
    } finally {
      this.reading = false;
      this.schedule(generation !== this.generation ? 0 : failed ? 1500 : this.refresh ? 0 :
        this.pointer !== null || performance.now() < this.activeUntil ? 120 : 500);
    }
  }
}

/** The one card that is live: a newer one takes over from it. */
let live: BrowserView | null = null;

/**
 * The browser, handed over in the conversation (the browser_show tool): its
 * screen to watch and to press and type on, Enlarge for the whole panel with
 * its address bar and its box for a phone's typing, and Close.
 */
export function browserCard(key: string, enlarge: () => void): HTMLElement {
  const card = el("div", "pagecard bcard");
  card.appendChild(el("div", "doctag", "Browser"));
  const where = el("div", "pagesaid");
  const msg = el("div", "msg");
  const view = new BrowserView(key, (s) => (where.textContent = s.title || s.url), (text, bad) => {
    msg.textContent = text;
    msg.classList.toggle("bad", !!bad);
  }, true);
  const done = () => {
    view.stop();
    view.el.replaceWith(el("div", "note", "Closed. Ask to see the browser again, or open Browser in the menu."));
    row.remove();
  };
  const row = el("div", "mdbtns");
  row.append(button("Enlarge", enlarge, "docopen primary"), button("Close", done, "docopen"));
  // The buttons above the picture: a tall page must not push them out of reach.
  card.append(row, where, view.el, msg);
  live?.stop();
  live = view;
  view.start();
  return card;
}
