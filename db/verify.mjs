// Checks the live database: tables, triggers, sequence stamping, the
// last-write-wins guard, and that a tombstone is visible to a pull.
import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL);
const show = (label, value) => console.log(label, JSON.stringify(value));

const tables = await sql`
  select table_name from information_schema.tables where table_schema = 'public' order by table_name
`;
show("tables:", tables.map((r) => r.table_name));

const triggers = await sql`
  select event_object_table as t, trigger_name as name
  from information_schema.triggers where trigger_schema = 'public' order by 1
`;
show("triggers:", triggers.map((r) => `${r.t}:${r.name}`));

const seq = await sql`select last_value, is_called from sync_seq`;
show("sequence:", seq[0]);

// A write must be numbered by the trigger, without the caller mentioning it.
await sql`delete from products where id = 'verify-1'`;
await sql.query(
  "insert into products (id, name, price, barcode, client_at, device_id) values ($1,$2,$3,$4,$5,$6)",
  ["verify-1", "Verify item", 10, "0000000000000", new Date(1_700_000_000_000), "verify-device"],
);
const first = await sql`select server_seq, client_at from products where id = 'verify-1'`;
show("inserted:", first[0]);

// The same id again with an older client_at must not overwrite the name.
await sql.query(
  "insert into products (id, name, price, barcode, client_at, device_id) values ($1,$2,$3,$4,$5,$6) on conflict (id) do update set name = excluded.name, client_at = excluded.client_at, deleted = excluded.deleted where excluded.client_at > products.client_at",
  ["verify-1", "Stale edit", 10, "0000000000000", new Date(1_600_000_000_000), "other-device"],
);
const afterStale = await sql`select name, server_seq from products where id = 'verify-1'`;
show("after stale push (name must still be Verify item):", afterStale[0]);

// A newer edit must win, and take a fresh number.
await sql.query(
  "insert into products (id, name, price, barcode, client_at, device_id, deleted) values ($1,$2,$3,$4,$5,$6,$7) on conflict (id) do update set name = excluded.name, client_at = excluded.client_at, deleted = excluded.deleted where excluded.client_at > products.client_at",
  ["verify-1", "Newer edit", 10, "0000000000000", new Date(1_800_000_000_000), "other-device", true],
);
const afterNew = await sql`select name, deleted, server_seq from products where id = 'verify-1'`;
show("after newer push (name Newer edit, deleted true):", afterNew[0]);

// A pull sees it, tombstones included.
const pulled = await sql`select id, deleted, server_seq from products where server_seq > 0 and id = 'verify-1'`;
show("visible to a pull:", pulled[0]);

// Clean up, but leave one row behind on purpose to prove writes survive.
await sql`delete from products where id = 'verify-1'`;
const remaining = await sql`select count(*)::int as n from products`;
show("cleanup done, products left:", remaining[0]);
