import { DatabaseSync } from "node:sqlite";
import type { Sql } from "../src/worker/lib/transcript.ts";

/**
 * The Durable Object's SQLite (ctx.storage.sql), as tests stand it in: Node's
 * own SQLite, in memory. One statement a call, run at once, as the object
 * runs them; every result read with toArray().
 */
export function memorySql(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...bindings) {
      const rows = db.prepare(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
    get databaseSize() {
      const r = db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get() as { b: number };
      return Number(r.b);
    },
  };
}
