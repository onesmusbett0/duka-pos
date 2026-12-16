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
import { db } from "./db.js";
import { BadRequest } from "./http.js";
import {
  PUSH_ORDER, TABLES, rowFromDb, rowToDb, type ChangesKey, type TableSpec,
} from "./sync-schema.js";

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

/** Columns the server owns; a till may never set them directly. */
const BOOKKEEPING = new Set(["id", "client_at", "device_id", "deleted"]);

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
      const fields = columns
        .map((column, i) => [column, values[i]] as const)
        .filter(([column]) => !BOOKKEEPING.has(column));

      const clientAt = new Date(Number(row.clientAt ?? Date.now()));
      const deleted = row.deleted === true;
      const id = String(row.id);

      // Update first, only for the columns the till mentioned, and only when the
      // stored row is older. This is the guard that stops a slow till from
      // undoing work done on the other one.
      const assignments = fields.map(([column], i) => `${column} = $${i + 5}`).join(", ");
      const updated = (await sql.query(
        `update ${spec.table} set ${assignments}, client_at = $1, device_id = $2, deleted = $3
         where id = $4 and client_at < $1 returning 1`,
        [clientAt, deviceId, deleted, id, ...fields.map(([, value]) => value)],
      )) as unknown[];

      if (updated.length) {
        applied[key]! += 1;
        continue;
      }

      // Nothing was older, so this is either a row the shop has never seen or
      // one that is already newer here. Try to add it; do nothing covers the
      // second case, and a tombstone for an unknown row is not an error.
      try {
        const inserted = (await sql.query(
          `insert into ${spec.table} (id${fields.length ? ", " + fields.map(([column]) => column).join(", ") : ""}, client_at, device_id, deleted)
           values ($1${fields.map((_, i) => `, $${i + 2}`).join("")}, $${fields.length + 2}, $${fields.length + 3}, $${fields.length + 4})
           on conflict (id) do nothing returning 1`,
          [id, ...fields.map(([, value]) => value), clientAt, deviceId, deleted],
        )) as unknown[];
        if (inserted.length) applied[key]! += 1;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "23502" && deleted) continue; // delete of a row nobody ever pushed
        if (code === "23502") {
          throw new BadRequest(`${spec.table} row ${id} is missing a required column`);
        }
        throw error;
      }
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
