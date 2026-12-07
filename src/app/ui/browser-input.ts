export type ViewEvent = Record<string, unknown>;

const BATCH_MS = 24;
// Stay under the route's 80 events / 32 KiB limits even for escaped typed text.
const BATCH_BYTES = 30_000;

/** The hands never wait on a screenshot. Keep one ordered POST in flight,
 * sharing it between nearby events instead of building a backlog of POSTs. */
export class BrowserInputQueue {
  private pending: ViewEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private needsRearm = false;
  private post: (events: ViewEvent[]) => Promise<void>;
  private finished: (failed: boolean) => void | Promise<void>;

  constructor(
    post: (events: ViewEvent[]) => Promise<void>,
    finished: (failed: boolean) => void | Promise<void>,
  ) {
    this.post = post;
    this.finished = finished;
  }

  add(events: ViewEvent[]): void {
    for (const event of events) {
      if (this.needsRearm && (event.kind === "text" || event.kind === "key")) continue;
      const last = this.pending.at(-1);
      if (last?.kind === "mouse" && last.type === "move" && event.kind === "mouse" && event.type === "move") {
        this.pending[this.pending.length - 1] = event;
      } else if (last?.kind === "wheel" && event.kind === "wheel" && last.x === event.x && last.y === event.y &&
        Math.sign(Number(last.dy)) === Math.sign(Number(event.dy)) && Math.abs(Number(last.dy) + Number(event.dy)) <= 2000) {
        last.dy = Number(last.dy) + Number(event.dy);
      } else this.pending.push({ ...event });
    }
    if (!this.busy && this.timer === undefined && this.pending.length) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, BATCH_MS);
    }
  }

  /** Deliberate refocus of the remote picture re-enables typing. */
  rearm(): void { this.needsRearm = false; }

  get typingPaused(): boolean { return this.needsRearm; }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
  }

  private async flush(): Promise<void> {
    this.busy = true;
    try {
      while (this.pending.length) {
        let bytes = 16;
        const batch: ViewEvent[] = [];
        while (this.pending.length && batch.length < 80) {
          const next = this.pending[0];
          const size = new TextEncoder().encode(JSON.stringify(next)).length + 1;
          if (batch.length && bytes + size > BATCH_BYTES) break;
          bytes += size;
          batch.push(this.pending.shift()!);
        }
        await this.post(batch);
        this.finished(false);
      }
    } catch {
      // A submission/key must not follow text that might not have arrived.
      this.clear();
      this.needsRearm = true;
      await this.finished(true);
    } finally {
      this.busy = false;
      // A deliberate new gesture while failure cleanup was in flight can now go.
      if (this.pending.length) this.add([]);
    }
  }
}
