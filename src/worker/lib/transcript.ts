import type { Said } from "./conversation.ts";

/**
 * Each person's conversation with Jarvis, as rows in the Durable Object's own
 * SQLite (it is SQLite-backed: wrangler.example.jsonc), with a full-text index
 * (FTS5) over what was said, so a word said months ago is found in
 * milliseconds (lib/conversation.ts, tools/conversation.ts look_back). Kept a
 * year, then gone: HOLD_MS. What mattered in it lasts as memory and
 * specialties.
 *
 * Every row is written here, and its index row by the same call, never by a
 * trigger. A row goes from the index first (FTS5's 'delete', which needs the
 * words it was indexed with), then from the table, in batches.
 *
 * The SQL is the object's `ctx.storage.sql`; tests hand it node:sqlite
 * (test/sql.ts). One statement a call, never BEGIN or COMMIT: the object
 * commits each call's writes as one.
 */

/** As much of ctx.storage.sql as is used here. Every result is read with toArray(), which also runs a write. */
export interface Sql {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
  /** The whole database's size, in bytes. */
  readonly databaseSize: number;
}

/** A year: older is deleted. */
export const HOLD_MS = 365 * 24 * 3_600_000;
/** At most this many go in one batch, so a long-quiet person's year never takes one long write. */
const BATCH = 500;
/** As many words of a search as are looked for. */
const MAX_WORDS = 12;
/** As many found by the index as are weighed in code for how many words each holds. */
const WEIGHED = 60;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS chat_said (
     n INTEGER PRIMARY KEY,
     person TEXT NOT NULL,
     id TEXT NOT NULL,
     at INTEGER NOT NULL,
     role TEXT NOT NULL,
     text TEXT NOT NULL,
     rest TEXT NOT NULL,
     UNIQUE (person, id)
   )`,
  `CREATE INDEX IF NOT EXISTS chat_said_person_at ON chat_said (person, at)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS chat_said_fts USING fts5 (text, content='chat_said', content_rowid='n', tokenize='unicode61 remove_diacritics 2')`,
];

/** Words as the index reads them: lower case, without their accents ("Kafé" is "kafe"), as unicode61 remove_diacritics does. */
const wordsOf = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words looked for: two letters at least, each once. */
export const asked = (words: string) => [...new Set(wordsOf(words).filter((w) => w.length >= 2))];

/**
 * A search's words as FTS5 is asked them: each the start of a word said
 * ("insur" finds "insurance"), any of them. Built here from the words alone,
 * so nothing a person or a model types is read by FTS5 as its own syntax
 * (NEAR, AND, a column, a quote). Null when there is no word to look for.
 */
export function matchOf(words: string): string | null {
  const ws = asked(words).slice(0, MAX_WORDS);
  return ws.length ? ws.map((w) => `"${w.replace(/"/g, '""')}"*`).join(" OR ") : null;
}

/** How many of the words asked are in a text: each the start of a word in it. */
export function holds(text: string, words: string): number {
  const said = wordsOf(text);
  return asked(words).filter((w) => said.some((t) => t.startsWith(w))).length;
}

/** A row as kept: its words in `text`, for the index; the rest of what it was, as JSON. */
function rowOf(person: string, s: Said): (string | number)[] {
  const { id, at, role, text, ...rest } = s;
  return [person, id, at, role, text, JSON.stringify(rest)];
}

function saidOf(r: Record<string, unknown>): Said {
  let rest: Partial<Said> = {};
  try {
    rest = JSON.parse(String(r.rest)) as Partial<Said>;
  } catch {
    // Written by this file only: never unreadable, but a row is better shown bare than lost.
  }
  return { id: String(r.id), at: Number(r.at), role: r.role === "user" ? "user" : "assistant", text: String(r.text), ...rest };
}

/** A row and its place: `n` orders one person's rows as they were kept. */
export interface Row {
  n: number;
  s: Said;
}

const COLUMNS = "n, id, at, role, text, rest";

export class Transcript {
  private sql: Sql;
  private made = false;

  constructor(sql: Sql) {
    this.sql = sql;
  }

  private q(query: string, ...bindings: (string | number | null)[]): Record<string, unknown>[] {
    if (!this.made) {
      for (const s of SCHEMA) this.sql.exec(s).toArray();
      this.made = true;
    }
    return this.sql.exec(query, ...bindings).toArray();
  }

  private rows(query: string, ...bindings: (string | number | null)[]): Row[] {
    return this.q(query, ...bindings).map((r) => ({ n: Number(r.n), s: saidOf(r) }));
  }

  /** Kept, each once: one sent again is not kept twice. How many were new. Rows over a year old go, a batch at a time. */
  add(person: string, said: readonly Said[], now: number): number {
    let fresh = 0;
    for (const s of said) {
      const [made] = this.q(`INSERT OR IGNORE INTO chat_said (person, id, at, role, text, rest) VALUES (?, ?, ?, ?, ?, ?) RETURNING n`, ...rowOf(person, s));
      if (!made) continue;
      this.q(`INSERT INTO chat_said_fts (rowid, text) VALUES (?, ?)`, Number(made.n), s.text);
      fresh += 1;
    }
    this.drop(person, `at < ?`, now - HOLD_MS);
    return fresh;
  }

  /** Whether one with this id is kept. */
  has(person: string, id: string): boolean {
    return this.q(`SELECT 1 FROM chat_said WHERE person = ? AND id = ?`, person, id).length > 0;
  }

  /** The newest `limit` said at or after `since`, oldest first. */
  recent(person: string, since: number, limit: number): Row[] {
    return this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND at >= ? ORDER BY n DESC LIMIT ?`, person, since, limit).reverse();
  }

  /** Between two times, newest first, at most `limit`. */
  between(person: string, from: number, to: number, limit: number): Row[] {
    return this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND at >= ? AND at < ? ORDER BY n DESC LIMIT ?`, person, from, to, limit);
  }

  /**
   * What holds any of the words, between two times: by the index's rank
   * (BM25), then those with more of the words first, then the newest, at most
   * `limit`. Each with how many of the words it holds.
   */
  find(person: string, words: string, from: number, to: number, limit: number): (Row & { holds: number })[] {
    const match = matchOf(words);
    if (!match) return [];
    const found = this.q(
      `SELECT s.n AS n, s.id AS id, s.at AS at, s.role AS role, s.text AS text, s.rest AS rest
         FROM chat_said_fts JOIN chat_said s ON s.n = chat_said_fts.rowid
        WHERE chat_said_fts MATCH ? AND s.person = ? AND s.at >= ? AND s.at < ?
        ORDER BY bm25(chat_said_fts), s.n DESC LIMIT ?`,
      match,
      person,
      from,
      to,
      WEIGHED,
    ).map((r, rank) => ({ n: Number(r.n), s: saidOf(r), rank, holds: holds(String(r.text), words) }));
    return found
      .sort((a, b) => b.holds - a.holds || a.rank - b.rank)
      .slice(0, limit)
      .map((r) => ({ n: r.n, s: r.s, holds: r.holds }));
  }

  /** The one said just before (`-1`) or after (`1`) the row at `n`, of the same person. */
  beside(person: string, n: number, way: -1 | 1): Row | null {
    const [r] = way < 0
      ? this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND n < ? ORDER BY n DESC LIMIT 1`, person, n)
      : this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND n > ? ORDER BY n LIMIT 1`, person, n);
    return r ?? null;
  }

  /** The row with this id, and `k` either side of it, oldest first; empty when there is none. */
  around(person: string, id: string, k: number): Row[] {
    const [mid] = this.q(`SELECT n FROM chat_said WHERE person = ? AND id = ?`, person, id);
    if (!mid) return [];
    const n = Number(mid.n);
    const before = this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND n < ? ORDER BY n DESC LIMIT ?`, person, n, k).reverse();
    const after = this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND n >= ? ORDER BY n LIMIT ?`, person, n, k + 1);
    return [...before, ...after];
  }

  /** A person's rows in the order kept, after the row at `after`, `limit` at a time (the export). */
  page(person: string, after: number, limit: number): Row[] {
    return this.rows(`SELECT ${COLUMNS} FROM chat_said WHERE person = ? AND n > ? ORDER BY n LIMIT ?`, person, after, limit);
  }

  /** All of a person's rows, gone. */
  forget(person: string): void {
    this.drop(person, `1 = 1`);
  }

  /** How many rows are kept for everyone, and the database's size in bytes (Settings → Usage). */
  size(): { messages: number; bytes: number } {
    const [r] = this.q(`SELECT COUNT(*) AS c FROM chat_said`);
    return { messages: Number(r?.c ?? 0), bytes: this.sql.databaseSize };
  }

  /** A person's rows matching `where`, out of the index and then the table, a batch at a time until none is left. */
  private drop(person: string, where: string, ...bindings: number[]): void {
    for (;;) {
      const batch = `SELECT n FROM chat_said WHERE person = ? AND ${where} ORDER BY n LIMIT ${BATCH}`;
      const gone = this.q(`SELECT COUNT(*) AS c FROM (${batch})`, person, ...bindings)[0];
      if (!Number(gone?.c)) return;
      this.q(`INSERT INTO chat_said_fts (chat_said_fts, rowid, text) SELECT 'delete', n, text FROM chat_said WHERE n IN (${batch})`, person, ...bindings);
      this.q(`DELETE FROM chat_said WHERE n IN (${batch})`, person, ...bindings);
    }
  }
}
