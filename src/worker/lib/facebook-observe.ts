/**
 * One scheduled, no-send observation of one exact Facebook post, for the
 * owner: armed by hand, run once by the object's one alarm (state.ts), read
 * back in the owner's status. It drafts, claims, enables and sends nothing,
 * and can't: it has no model, no sender, no ledger and no config of the
 * replies path, and none of their modules is imported here.
 *
 * Arm (the owner's request, the post key given as a lookup only): one reading
 * of the tab already in front, through the source's own in-page script and
 * parser (lib/facebook-source.ts), with no contract run (CONTRACTS: none, so
 * no owner, author, time or comment word is read). The tab must be on one
 * exact thread whose post is that key, with the notifications panel open. The
 * baseline is every comment number any visible notice names, and every
 * structured row on that thread. It shows only what was visible then: it's
 * not freshness evidence, and nothing here treats it as such. Then one row is
 * written, due OBSERVE_AFTER_MS later, and the alarm pointed at it.
 *
 * The alarm, once: the row taken from "armed" to "firing" in one statement,
 * so it is never run twice; no retry, whatever happens; always left "done"
 * with a result (or "cancelled" by the owner, or re-armed, meanwhile: then
 * no result, and the run stops, below). Later than LATE_MS
 * past due and nothing is read. Otherwise one more reading of the same kind,
 * which must still be on that exact thread with the panel open. A candidate
 * is a visible comment notice on that thread naming a comment outside the
 * baseline, named by no other notice. None: "not-observed" (never "no new
 * comment": what the panel covers isn't known). More than one, or one named
 * twice: refused. Exactly one: its structured row on the thread is looked
 * for, in place when already there, or by following its own link in the same
 * tab (browserNavigateFront: one Page.navigate, only if the tab is still the
 * one just read) and reading again a few times, a fixed wait apart.
 *
 * Cancelled or re-armed meanwhile, a run stops: its arming (`gen`, still
 * "firing") is asked again before each reading, after every await, and, for
 * the navigation, synchronously as the very last thing before Page.navigate is
 * sent (browserNavigateFront's `go`). Its browser deps also carry an abort
 * that cancel() and arm() pull the moment they write, so a connection being
 * made for it sends nothing (no Page.enable, no Runtime.evaluate). The one
 * thing not taken back: a Page.navigate already sent before the cancel. Its
 * connection is only hung up, its answer not waited for, and nothing is read
 * or written after it. Such a run writes no result: the row stays as the
 * cancel or the new arming left it.
 *
 * Cut off (the object evicted mid-run), a row would stay "firing" with no
 * run behind it. So a "firing" row has a wake of its own, RUN_MS past the
 * latest a run could have begun (due + LATE_MS); then the alarm marks it
 * "done", refused "interrupted", reading nothing and retrying nothing. A run
 * somehow still going then finds its arming no longer firing, and stops.
 *
 * Arming refuses a baseline with no notice naming any comment
 * ("empty-baseline"): a panel still loading can't be told from an empty one,
 * and an old comment it hid would later look new.
 *
 * The result holds counts, fixed words and the facts this code checked
 * itself (`verified`), kept apart from what it never reads (`unverified`:
 * the post's owner, the comment's author, time and words, the panel's
 * coverage, the page acted as). No comment number, post key, address or page
 * word is ever in it.
 */
import type { Sql } from "./transcript.ts";
import { browserNavigateFront, browserPeekTab, type BrowserDeps } from "./browser.ts";
import { FB_ORIGIN } from "./facebook-targets.ts";
import { landing, namedBy, readSourceAnswer, sourceScript, SOURCE_CONTRACT_NAMES, type SourceContracts } from "./facebook-source.ts";
import { linkOf, postKeyOfThread } from "./facebook-notification-proof.ts";
import { isPostKey } from "./handled.ts";
import { OWNER } from "./context.ts";

/** How long after arming it looks. Fixed: nothing to choose, nothing to check. */
export const OBSERVE_AFTER_MS = 10 * 60_000;
/** Woken later than this past due (the object was away), it reads nothing. */
export const LATE_MS = 10 * 60_000;
/** After following the link: this many readings, at most, this far apart. */
export const LAND_TRIES = 4;
export const LAND_WAIT_MS = 1500;
/**
 * Beyond the latest a run could begin (due + LATE_MS), how long it may still
 * be "firing" before it's taken as cut off. A run takes about two minutes at
 * most: one reading, one navigation, LAND_TRIES readings LAND_WAIT_MS apart,
 * each bounded by its deps' 20 s. Overshooting is safe all the same: a run
 * whose row has been marked interrupted stops at its next check.
 */
export const RUN_MS = 5 * 60_000;

/** The runs going in this isolate, by arming: pulled by cancel(), arm() and an interruption, so a connection being made sends nothing. */
const running = new Map<number, AbortController>();

/** No contract runs here, whatever the replies path is given: only links and structured rows are read. */
const CONTRACTS: SourceContracts = Object.freeze({ actingPage: null, postOwner: null, commentAuthor: null, commentTime: null, commentText: null, coverage: null });

/** How the owner stops it. Said in every status. */
export const OBSERVE_STOP = Object.freeze({ method: "POST", path: "/api/facebook/replies", body: Object.freeze({ action: "observe-cancel" }) });

export interface ObserveDeps {
  sql: Sql;
  clock: () => number;
  /** Fresh BrowserDeps for one reading or one navigation, made when called; null without a browser. */
  browser: (() => BrowserDeps) | null;
}

export interface ObserveCounts {
  baselineNotices: number;
  baselineRows: number;
  notices: number;
  onThread: number;
  offThread: number;
  replies: number;
  unsafe: number;
  candidates: number;
}

export interface ObserveResult {
  mode: "observe";
  noSend: true;
  drafted: 0;
  claimed: 0;
  sent: 0;
  eligibleForPosting: 0;
  at: number;
  outcome: "observed-new" | "not-observed" | "refused";
  /** A fixed word, or null when observed or not. */
  reason: string | null;
  counts: ObserveCounts | null;
  /** The one candidate's structured row: found in place, found after following its link, or not (landedReason). */
  landed: { followed: boolean; structured: boolean } | null;
  landedReason: string | null;
  /** Facts this code checked itself, by fixed name. */
  verified: string[];
  /** Never read here. */
  unverified: string[];
  owner: "unverified";
  commentTime: "unverified";
  freshness: "relative-to-visible-baseline-only";
}

export type ArmResult = { ok: true; status: 200; dueAt: number; counts: { baselineNotices: number; baselineRows: number } } | { ok: false; status: 400 | 409; reason: string };

type Answer = Extract<ReturnType<typeof readSourceAnswer>, { ok: true }>["a"];
type Reading = { ok: true; a: Answer; tab: { id: string; url: string } } | { ok: false; reason: string };

/** One reading of the front tab: the source's script with no contract, its answer read strictly, its address the tab's. */
async function readFront(deps: BrowserDeps, kind: "list" | "recheck", only: string | null): Promise<Reading> {
  const peek = await browserPeekTab(deps, FB_ORIGIN, sourceScript(kind, CONTRACTS, only));
  if ("refused" in peek) return { ok: false, reason: peek.refused };
  const got = readSourceAnswer(peek.value, kind);
  if (!got.ok) return { ok: false, reason: got.reason };
  if (got.a.href !== peek.tab.url) return { ok: false, reason: "navigated" };
  return { ok: true, a: got.a, tab: peek.tab };
}

const safely = async (f: () => Promise<Reading>): Promise<Reading> => {
  try {
    return await f();
  } catch {
    return { ok: false, reason: "unreadable" };
  }
};

interface Row {
  gen: number;
  thread: string;
  dueAt: number;
  baseline: { notices: string[]; rows: string[] };
}

export interface FacebookObserve {
  /** When the alarm should run it (armed: due; firing: when it's taken as cut off), or null: never armed, done or cancelled. Never creates a table. */
  wake(): number | null;
  /** The one run, if due; else null and nothing touched. Its row is taken before anything is awaited. */
  tick(): Promise<ObserveResult | null>;
  arm(input: { postId: unknown }): Promise<ArmResult>;
  cancel(): { ok: true; state: string | null };
  status(): Record<string, unknown>;
}

export function facebookObserve(d: ObserveDeps): FacebookObserve {
  const { sql, clock } = d;
  const exists = (): boolean => sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fb_observe'").toArray().length > 0;
  const create = (): void => {
    sql.exec("CREATE TABLE IF NOT EXISTS fb_observe (person TEXT PRIMARY KEY, gen INTEGER NOT NULL, thread TEXT NOT NULL, armed_at INTEGER NOT NULL, due_at INTEGER NOT NULL, state TEXT NOT NULL, baseline TEXT NOT NULL, result TEXT)").toArray();
  };
  const row = () => (exists() ? sql.exec("SELECT gen, state, armed_at, due_at, result FROM fb_observe WHERE person = ?", OWNER).toArray()[0] : undefined);
  /** Whether arming `gen` is still the one running: its row still "firing". Any failure is no. Synchronous. */
  const firing = (gen: number): boolean => {
    try {
      return exists() && sql.exec("SELECT 1 FROM fb_observe WHERE person = ? AND gen = ? AND state = 'firing'", OWNER, gen).toArray().length > 0;
    } catch {
      return false;
    }
  };
  /** Every run going here whose arming no longer is: its abort pulled. Called the moment a cancel, arming or interruption is written. */
  const halt = (): void => {
    for (const [g, stop] of running) if (!firing(g)) stop.abort();
  };

  const result = (at: number, outcome: ObserveResult["outcome"], reason: string | null, counts: ObserveCounts | null, verified: string[], landed: ObserveResult["landed"] = null, landedReason: string | null = null): ObserveResult => ({
    mode: "observe",
    noSend: true,
    drafted: 0,
    claimed: 0,
    sent: 0,
    eligibleForPosting: 0,
    at,
    outcome,
    reason,
    counts,
    landed,
    landedReason,
    verified,
    unverified: [...SOURCE_CONTRACT_NAMES],
    owner: "unverified",
    commentTime: "unverified",
    freshness: "relative-to-visible-baseline-only",
  });

  /**
   * The one observation, of an armed row taken for it. `still` is asked before each reading and after every await;
   * false, and it ends "cancelled" with nothing more asked of the browser (its result is never written: tick()).
   */
  const observe = async (r: Row, at: number, still: () => boolean, browser: (() => BrowserDeps) | null): Promise<ObserveResult> => {
    if (!browser) return result(at, "refused", "browser-unreachable", null, []);
    const stopped = (): ObserveResult => result(at, "refused", "cancelled", null, []);
    if (!still()) return stopped();
    const got = await safely(() => readFront(browser(), "list", null));
    if (!still()) return stopped();
    if (!got.ok) return result(at, "refused", got.reason, null, []);
    const { a, tab } = got;
    const land = landing(a.href);
    if ("off" in land) return result(at, "refused", land.off, null, []);
    if (land.thread !== r.thread) return result(at, "refused", "wrong-thread", null, []);
    const verified = ["front-tab-on-scoped-thread"];
    const hrefs = a.notices ?? [];
    const links = hrefs.map(linkOf);
    const counts: ObserveCounts = { baselineNotices: r.baseline.notices.length, baselineRows: r.baseline.rows.length, notices: links.length, onThread: 0, offThread: 0, replies: 0, unsafe: 0, candidates: 0 };
    for (const l of links) {
      if (l.kind === "unsafe") counts.unsafe++;
      else if (l.kind === "reply") counts.replies++;
      else if (l.kind === "malformed") counts.offThread++;
      else if (l.kind === "comment" && l.thread === r.thread) counts.onThread++;
      else if (l.kind === "comment") counts.offThread++;
    }
    if (links.some((l) => l.kind === "challenge")) return result(at, "refused", "challenge-notice", counts, verified);
    const seen = new Set([...r.baseline.notices, ...r.baseline.rows]);
    const times = new Map<string, number>();
    for (const l of links) for (const n of namedBy(l)) times.set(n, (times.get(n) ?? 0) + 1);
    const picked: { id: string; href: string }[] = [];
    links.forEach((l, i) => {
      if (l.kind === "comment" && l.thread === r.thread && !seen.has(l.id)) picked.push({ id: l.id, href: hrefs[i]! });
    });
    counts.candidates = picked.length;
    if (picked.some((c) => times.get(c.id) !== 1)) return result(at, "refused", "ambiguous-comment", counts, verified);
    if (picked.length === 0) return result(at, "not-observed", null, counts, verified);
    if (picked.length > 1) return result(at, "refused", "many-candidates", counts, verified);
    const c = picked[0]!;
    verified.push("notice-names-comment-on-scoped-thread", "comment-outside-visible-baseline", "comment-named-by-one-notice");

    if (a.ids.includes(c.id)) {
      return result(at, "observed-new", null, counts, [...verified, "landed-on-scoped-thread", "landed-comment-structured"], { followed: false, structured: true });
    }
    // Followed in the same tab, only if it is still the tab just read, and only if this arming still runs at the very
    // moment Page.navigate is sent (`still`, asked synchronously before the send); then read again, a fixed wait apart.
    if (!still()) return stopped();
    const nav = await browserNavigateFront(browser(), FB_ORIGIN, tab, c.href, still).catch(() => ({ refused: "no-answer" as const }));
    // Cancelled while it was sent: that navigation is not taken back (its connection is already hung up); nothing more.
    if (!still()) return stopped();
    if ("refused" in nav) return result(at, "observed-new", null, counts, verified, { followed: false, structured: false }, nav.refused);
    let why = "unreadable";
    for (let i = 0; i < LAND_TRIES; i++) {
      if (!still()) return stopped();
      const deps = browser();
      await deps.sleep(LAND_WAIT_MS);
      if (!still()) return stopped();
      const g = await safely(() => readFront(deps, "recheck", c.id));
      if (!still()) return stopped();
      if (!g.ok) {
        why = g.reason;
        continue;
      }
      // Pinned: only the very tab that was navigated can show the landing, never another brought in front meanwhile.
      if (g.tab.id !== tab.id) {
        why = "tab-changed";
        break;
      }
      const l = landing(g.a.href);
      if ("off" in l) {
        why = l.off;
        break;
      }
      if (l.thread !== r.thread) {
        why = "wrong-thread";
        break;
      }
      if (l.link.kind === "comment" && l.link.id !== c.id) {
        why = "wrong-comment";
        break;
      }
      if (!g.a.ids.includes(c.id)) {
        why = "not-structured";
        continue;
      }
      return result(at, "observed-new", null, counts, [...verified, "landed-on-scoped-thread", "landed-comment-structured"], { followed: true, structured: true });
    }
    return result(at, "observed-new", null, counts, verified, { followed: true, structured: false }, why);
  };

  return {
    wake() {
      const r = row();
      if (!r) return null;
      if (r.state === "armed") return Number(r.due_at);
      // A run cut off would leave this forever: woken once it can no longer be running, to be marked interrupted.
      if (r.state === "firing") return Number(r.due_at) + LATE_MS + RUN_MS;
      return null;
    },

    async tick() {
      if (!exists()) return null;
      const now = clock();
      // Cut off (evicted mid-run): done, "interrupted", in one statement; nothing read, nothing retried.
      const gone = result(now, "refused", "interrupted", null, []);
      const cut = sql.exec("UPDATE fb_observe SET state = 'done', result = ? WHERE person = ? AND state = 'firing' AND due_at <= ? RETURNING gen", JSON.stringify(gone), OWNER, now - LATE_MS - RUN_MS).toArray()[0];
      if (cut) {
        halt();
        return gone;
      }
      // Taken in one statement, before anything is awaited: one run per arming, never two.
      const taken = sql.exec("UPDATE fb_observe SET state = 'firing' WHERE person = ? AND state = 'armed' AND due_at <= ? RETURNING gen, thread, due_at, baseline", OWNER, now).toArray()[0];
      if (!taken) return null;
      const gen = Number(taken.gen);
      // This run's abort, beside each reading's own time limit: pulled by a cancel, a new arming or an interruption.
      const stop = new AbortController();
      running.set(gen, stop);
      const base = d.browser;
      const browser = base
        ? (): BrowserDeps => {
            const b = base();
            return { ...b, signal: b.signal ? AbortSignal.any([b.signal, stop.signal]) : stop.signal };
          }
        : null;
      let out: ObserveResult;
      try {
        const r: Row = { gen, thread: String(taken.thread), dueAt: Number(taken.due_at), baseline: JSON.parse(String(taken.baseline)) as Row["baseline"] };
        out = now > r.dueAt + LATE_MS ? result(now, "refused", "late", null, []) : await observe(r, now, () => !stop.signal.aborted && firing(gen), browser);
      } catch {
        out = result(now, "refused", "error", null, []);
      } finally {
        running.delete(gen);
      }
      // Only this arming's run: a newer arming, or a cancel meanwhile, is left as it is.
      sql.exec("UPDATE fb_observe SET state = 'done', result = ? WHERE person = ? AND gen = ? AND state = 'firing'", JSON.stringify(out), OWNER, gen).toArray();
      return out;
    },

    async arm(input) {
      const postId = input?.postId;
      if (!isPostKey(postId)) return { ok: false, status: 400, reason: "bad-post-id" };
      const browser = d.browser;
      if (!browser) return { ok: false, status: 409, reason: "browser-unreachable" };
      const got = await safely(() => readFront(browser(), "list", null));
      if (!got.ok) return { ok: false, status: 409, reason: got.reason };
      const land = landing(got.a.href);
      if ("off" in land) return { ok: false, status: 409, reason: land.off };
      if (postKeyOfThread(land.thread) !== postId) return { ok: false, status: 409, reason: "wrong-thread" };
      const links = (got.a.notices ?? []).map(linkOf);
      if (links.some((l) => l.kind === "challenge")) return { ok: false, status: 409, reason: "challenge-notice" };
      const notices = [...new Set(links.flatMap(namedBy))];
      // No notice naming any comment: no evidence of what was already there (a panel still loading looks the same).
      if (notices.length === 0) return { ok: false, status: 409, reason: "empty-baseline" };
      const rows = [...new Set(got.a.ids)];
      const now = clock();
      const dueAt = now + OBSERVE_AFTER_MS;
      create();
      sql
        .exec(
          "INSERT INTO fb_observe (person, gen, thread, armed_at, due_at, state, baseline, result) VALUES (?, 1, ?, ?, ?, 'armed', ?, NULL) ON CONFLICT (person) DO UPDATE SET gen = gen + 1, thread = excluded.thread, armed_at = excluded.armed_at, due_at = excluded.due_at, state = 'armed', baseline = excluded.baseline, result = NULL",
          OWNER,
          land.thread,
          now,
          dueAt,
          JSON.stringify({ notices, rows }),
        )
        .toArray();
      // A run of the arming this replaced stops now: its next check fails, and a connection it is making sends nothing.
      halt();
      return { ok: true, status: 200, dueAt, counts: { baselineNotices: notices.length, baselineRows: rows.length } };
    },

    cancel() {
      if (!exists()) return { ok: true, state: null };
      sql.exec("UPDATE fb_observe SET state = 'cancelled' WHERE person = ? AND state IN ('armed', 'firing')", OWNER).toArray();
      // A run going stops now (see halt): only a Page.navigate already sent is not taken back.
      halt();
      const r = row();
      return { ok: true, state: r ? String(r.state) : null };
    },

    status() {
      const r = row();
      return {
        state: r ? String(r.state) : null,
        armedAt: r ? Number(r.armed_at) : null,
        dueAt: r ? Number(r.due_at) : null,
        afterMs: OBSERVE_AFTER_MS,
        result: r && typeof r.result === "string" ? (JSON.parse(r.result) as ObserveResult) : null,
        stop: OBSERVE_STOP,
      };
    },
  };
}
