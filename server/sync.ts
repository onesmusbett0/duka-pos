/*
 * The sync protocol, in two halves.
 *
 * PULL asks for everything numbered higher than the cursor the till stored last
 * time. The database stamps one shared ascending number (server_seq) on every
 * write, so "higher than my cursor" cannot miss a row, which a timestamp
 * comparison can when two tills commit at the same moment.
 *
 * PUSH sends rows the till changed while it was offline. Each row carries the
 * device's own client_at, and an upsert only overwrites a row when the incoming
 * client_at is newer. A till with a wrong clock therefore cannot silently undo
 * work done on the other one, and re-sending the same batch changes nothing.
 */
import { db } from "./db";
import {
  PUSH_ORDER, TABLES, rowFromDb, rowToDb, type ChangesKey, type TableSpec,
} from "./sync-schema";

/** Rows per table per batch. Small enough for one serverless invocation. */
export const BATCH_LIMIT = 500;

export type Row = Record<string, unknown>;
export type Changes = Partial<Record<ChangesKey, Row[]>>;

export interface PullResult {
  cursor: number;
  /** True when a table hit the batch limit and another pull is needed. */
  more: boolean;
  changes: Changes;
}

export async function pull(since: number, limit = BATCH_LIMIT): Promise<PullResult> {
  const sql = db();
  const changes: Changes = {};
  let cursor = since;
  let more = false;

  for (const key of Object.keys(TABLES) as ChangesKey[]) {
    const spec = TABLES[key] as TableSpec;
    const rows = (await sql.query(
      `select * from ${spec.table} where server_seq > $1 order by server_seq asc limit $2`,
      [since, limit],
    )) as Row[];

    if (rows.length === limit) more = true;
    if (!rows.length) continue;
    changes[key] = rows.map((row) => rowFromDb(spec, row));
    cursor = Math.max(cursor, Number(rows[rows.length - 1].server_seq));
  }

  return { cursor, more, changes };
}

export interface PushResult {
  applied: Partial<Record<ChangesKey, number>>;
  cursor: number;
}

export async function push(deviceId: string, changes: Changes): Promise<PushResult> {
  const sql = db();
  const applied: Partial<Record<ChangesKey, number>> = {};

  // Parents before children: a sale item may not arrive before its sale.
  for (const key of PUSH_ORDER) {
    const rows = changes[key];
    if (!rows?.length) continue;

    const spec = TABLES[key] as TableSpec;
    applied[key] = 0;

    for (const row of rows.slice(0, BATCH_LIMIT)) {
      const { columns, values } = rowToDb(spec, row, deviceId);
      const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
      const assignments = columns
        .filter((column) => column !== "id")
        .map((column) => `${column} = excluded.${column}`)
        .join(", ");

      // The guard is the whole point: an older edit never overwrites a newer one.
      await sql.query(
        `insert into ${spec.table} (${columns.join(", ")}) values (${placeholders})
         on conflict (id) do update set ${assignments}
         where excluded.client_at > ${spec.table}.client_at`,
        values,
      );
      applied[key]! += 1;
    }
  }

  return { applied, cursor: await currentCursor() };
}

/** The highest number handed out so far, for a till to start from. */
export async function currentCursor(): Promise<number> {
  const sql = db();
  const rows = (await sql`select coalesce(max(server_seq), 0) as seq from (
    select max(server_seq) as server_seq from products
    union all select max(server_seq) from sales
    union all select max(server_seq) from sale_items
    union all select max(server_seq) from stock_movements
    union all select max(server_seq) from expenses
    union all select max(server_seq) from settings
  ) as latest`) as { seq: string | number }[];
  return Number(rows[0]?.seq ?? 0);
}
