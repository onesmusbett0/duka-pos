/*
 * The shape of the shared tables, in one place.
 *
 * The client speaks camelCase (it is the same objects the app already uses) and
 * Postgres speaks snake_case, so this file is the translation layer plus the
 * type of each column. It is deliberately pure: no database, no framework, so
 * the mapping can be tested without a server.
 *
 * Every table also carries the sync bookkeeping from db/schema.sql: client_at,
 * device_id and deleted. server_seq is the database's own business and never
 * travels.
 */

/** How a column is carried over the wire and what Postgres calls it. */
export type ColumnType = "text" | "number" | "int" | "bool" | "time";

export interface TableSpec {
  /** Postgres table name. */
  table: string;
  /** camelCase key on the wire -> column type. */
  columns: Record<string, ColumnType>;
  /** Column name overrides where camelCase would guess wrong. */
  renames?: Record<string, string>;
}

export const TABLES = {
  products: {
    table: "products",
    columns: {
      id: "text", name: "text", price: "number", cost: "number", stock: "number",
      lowAt: "number", barcode: "text", category: "text", vat: "bool",
      expiry: "text", imageSheet: "text", imageIndex: "int",
      photoUrl: "text", photoHash: "text", sort: "int",
    },
  },
  sales: {
    table: "sales",
    columns: {
      id: "text", receiptNo: "text", createdAt: "time", subtotal: "number",
      discount: "number", vatIncluded: "number", total: "number", payment: "text",
      cashPart: "number", mpesaPart: "number", received: "number", change: "number",
      mpesaCode: "text", phone: "text", mpesaRef: "text",
    },
    // `change` is a reserved-ish word and would read badly in a query, so the
    // column is change_given while the app keeps calling it change.
    renames: { change: "change_given" },
  },
  saleItems: {
    table: "sale_items",
    columns: {
      id: "text", saleId: "text", productId: "text", name: "text", price: "number",
      cost: "number", qty: "number", vat: "bool",
    },
  },
  stockMovements: {
    table: "stock_movements",
    columns: { id: "text", productId: "text", createdAt: "time", change: "number", reason: "text" },
    renames: { change: "change_qty" },
  },
  expenses: {
    table: "expenses",
    columns: { id: "text", createdAt: "time", label: "text", amount: "number" },
  },
  settings: {
    // Settings is a jsonb document, so `data` is not a column of its own keys.
    table: "settings",
    columns: { id: "text", data: "text" },
  },
} as const satisfies Record<string, TableSpec>;

export type ChangesKey = keyof typeof TABLES;

/** Parents before children, so a foreign key never arrives before its row. */
export const PUSH_ORDER: ChangesKey[] = [
  "settings", "products", "sales", "saleItems", "stockMovements", "expenses",
];

export const camelToSnake = (key: string) =>
  key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export const snakeToCamel = (key: string) =>
  key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function columnName(key: string, spec: TableSpec): string {
  return (spec.renames as Record<string, string> | undefined)?.[key] ?? camelToSnake(key);
}

/** Wire value -> the value to bind into a query. */
export function toDb(value: unknown, type: ColumnType): unknown {
  if (value === undefined) return null;
  switch (type) {
    case "time": return new Date(Number(value));
    case "number": return Number(value);
    case "int": return Math.round(Number(value));
    case "bool": return Boolean(value);
    default: return value === null ? null : String(value);
  }
}

/** Postgres value -> the value the app expects. numeric arrives as a string. */
export function fromDb(value: unknown, type: ColumnType): unknown {
  if (value === null || value === undefined) return undefined;
  switch (type) {
    case "time": return new Date(value as string).getTime();
    case "number": case "int": return Number(value);
    case "bool": return value === true || value === "t" || value === "true";
    default: return String(value);
  }
}

/** One row as the app has it -> one row as Postgres wants it.
 *
 * A field the app did not mention is left out of the statement entirely, so it
 * keeps its existing value on an update and falls back to its column default on
 * an insert. Sending an explicit null instead would trip the NOT NULL columns.
 * The sync bookkeeping always travels.
 */
export function rowToDb(spec: TableSpec, row: Record<string, unknown>, deviceId: string) {
  if (row.id === undefined || row.id === null || row.id === "") {
    throw new Error(`${spec.table} row has no id`);
  }

  const columns: string[] = [];
  const values: unknown[] = [];
  for (const [key, type] of Object.entries(spec.columns)) {
    const raw = row[key];
    if (raw === undefined) continue;
    columns.push(columnName(key, spec));
    // settings.data travels as an object but is stored as jsonb.
    values.push(spec.table === "settings" && key === "data" ? (raw ?? {}) : toDb(raw, type));
  }

  columns.push("client_at", "device_id", "deleted");
  values.push(new Date(Number(row.clientAt ?? Date.now())), deviceId, row.deleted === true);
  return { columns, values };
}

/** One row from Postgres -> one row as the app wants it.
 *
 * The settings document comes back from a jsonb column already parsed, so it is
 * handed back untouched; running it through the text branch would turn it into
 * the string "[object Object]".
 */
export function rowFromDb(spec: TableSpec, row: Record<string, unknown>) {
  const out: Record<string, unknown> = { id: String(row.id) };
  for (const [key, type] of Object.entries(spec.columns)) {
    if (key === "id") continue;
    const raw = row[columnName(key, spec)];
    out[key] = spec.table === "settings" && key === "data" ? raw ?? undefined : fromDb(raw, type);
  }
  out.clientAt = fromDb(row.client_at, "time");
  out.deviceId = row.device_id ? String(row.device_id) : undefined;
  out.deleted = row.deleted === true;
  return out;
}
