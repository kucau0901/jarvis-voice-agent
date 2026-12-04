// The reports this component has tried to send, kept in SQLite (node:sqlite,
// Node 22.13 or newer) so a webhook redelivered on a later day is not told
// again. Jarvis's own dedup is same-day only.
//
//   openLedger(path)  { claim(id), accept(id), close() }
//
// A row has one of two statuses:
//   unconfirmed  claimed, and a send began; Jarvis's acknowledgement was not
//                seen (not acknowledged, an exception, or the process stopped
//                before it was recorded). Whether Jarvis has it is unknown.
//   accepted     Jarvis acknowledged it.
//
// Nothing here sends, retries, resolves an unconfirmed row or deletes one.
// Rows are never pruned. Resolving an unconfirmed row is a person's job
// (README.md, "Reconciling").

import { DatabaseSync } from "node:sqlite";

export function openLedger(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;");
  db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('unconfirmed', 'accepted')),
    claimed_at TEXT NOT NULL,
    accepted_at TEXT
  )`);
  const insert = db.prepare("INSERT OR IGNORE INTO deliveries (id, status, claimed_at) VALUES (?, 'unconfirmed', ?)");
  const select = db.prepare("SELECT status FROM deliveries WHERE id = ?");
  const update = db.prepare("UPDATE deliveries SET status = 'accepted', accepted_at = ? WHERE id = ? AND status = 'unconfirmed'");

  return {
    /**
     * Claims `id` for one send. "claimed": this caller made the row and
     * should send. Otherwise the existing row's status, "unconfirmed" or
     * "accepted", and the caller must not send.
     */
    claim(id) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const { changes } = insert.run(id, new Date().toISOString());
        const result = changes === 1 ? "claimed" : select.get(id).status;
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    /** Records that Jarvis acknowledged `id`. Only an unconfirmed claim can become accepted. */
    accept(id) {
      const { changes } = update.run(new Date().toISOString(), id);
      if (changes !== 1) throw new Error("no unconfirmed claim for this id");
    },
    close() {
      db.close();
    },
  };
}
