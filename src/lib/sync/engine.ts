/*
 * Keeping this till and the shop's shared database in step.
 *
 * The till never waits for the network. Selling, editing a product and taking
 * payment all write to IndexedDB as before, and each write drops a small note in
 * the `outbox`; syncing is the separate job of draining that outbox upwards and
 * pulling the other tills' work downwards.
 *
 * Two things decide who wins when both tills touched the same row. The database
 * gives every write one shared, ascending number (`server_seq`) so a pull can
 * ask for "everything since the number I last saw" and never miss a row. And
 * each row carries `client_at`, the moment the till made the change, so an
 * update only overwrites a row whose stored change is older. A till with a
 * wrong clock therefore cannot silently undo the other till's work.
 */
import { db, type Product, type Settings, type SyncState, type SyncTable } from "../db";
import { SyncError, pull as pullApi, push as pushApi, enroll as enrollApi } from "./client";

export type Row = Record<string, unknown>;

export const SYNC_TABLES: SyncTable[] = [
  "products", "sales", "saleItems", "stockMovements", "expenses", "settings",
];

/**
 * The settings fields the whole shop shares. Everything else in Settings is a
 * property of this till, not the shop: the printer, the paper width, the beep,
 * the theme and the till's own name should not change because the other counter
 * changed its printer. The passcode is deliberately absent and never leaves the
 * device.
 */
export const SHARED_SETTINGS = [
  "shopName", "owner", "location", "phone", "kraPin", "vatEnabled",
  "receiptMessage", "setupDone",
] as const;

const STATE_ID = "sync";
const key = (table: SyncTable, id: string) => `${table}:${id}`;

/* ---------------- Local rows, whatever the table ---------------- */

async function getRow(table: SyncTable, id: string): Promise<Row | undefined> {
  switch (table) {
    case "products": return (await db.products.get(id)) as Row | undefined;
    case "sales": return (await db.sales.get(id)) as Row | undefined;
    case "saleItems": return (await db.saleItems.get(id)) as Row | undefined;
    case "stockMovements": return (await db.stockMovements.get(id)) as Row | undefined;
    case "expenses": return (await db.expenses.get(id)) as Row | undefined;
    case "settings": return (await db.settings.get(id)) as Row | undefined;
  }
}

async function putRow(table: SyncTable, row: Row): Promise<void> {
  switch (table) {
    case "products": await db.products.put(row as unknown as Product); return;
    case "sales": await db.sales.put(row as never); return;
    case "saleItems": await db.saleItems.put(row as never); return;
    case "stockMovements": await db.stockMovements.put(row as never); return;
    case "expenses": await db.expenses.put(row as never); return;
    case "settings": await db.settings.put(row as unknown as Settings); return;
  }
}

async function deleteRow(table: SyncTable, id: string): Promise<void> {
  switch (table) {
    case "products": await db.products.delete(id); return;
    case "sales": await db.sales.delete(id); return;
    case "saleItems": await db.saleItems.delete(id); return;
    case "stockMovements": await db.stockMovements.delete(id); return;
    case "expenses": await db.expenses.delete(id); return;
    case "settings": await db.settings.delete(id); return;
  }
}

async function allRows(table: SyncTable): Promise<Row[]> {
  const rows = await ((): Promise<unknown[]> => {
    switch (table) {
      case "products": return db.products.toArray();
      case "sales": return db.sales.toArray();
      case "saleItems": return db.saleItems.toArray();
      case "stockMovements": return db.stockMovements.toArray();
      case "expenses": return db.expenses.toArray();
      case "settings": return db.settings.toArray();
    }
  })();
  return rows as Row[];
}

/* ---------------- The outbox ---------------- */

/** Notes that this row changed and needs to travel. Repeat edits collapse. */
export async function queue(table: SyncTable, id: string, at = Date.now()): Promise<void> {
  await db.outbox.put({ key: key(table, id), table, id, queuedAt: at });
}

/** A removal has to travel too, or the other till keeps showing the row. */
export async function queueDelete(table: SyncTable, id: string, clientAt: number): Promise<void> {
  await db.tombstones.put({ key: key(table, id), table, id, clientAt });
  await db.outbox.put({ key: key(table, id), table, id, queuedAt: clientAt });
}

/** Dropped once the row has actually gone up, so a retry starts clean. */
async function clearQueue(keys: string[]): Promise<void> {
  await db.transaction("rw", [db.outbox, db.tombstones], async () => {
    await db.outbox.bulkDelete(keys);
    await db.tombstones.bulkDelete(keys);
  });
}

export async function pendingCount(): Promise<number> {
  return db.outbox.count();
}

/** Everything currently on this till, for the first push after pairing. */
export async function queueEverything(): Promise<void> {
  // The timestamps climb in table order, so draining the outbox oldest-first
  // always reaches a sale before the items that point at it.
  let at = Date.now();
  for (const table of SYNC_TABLES) {
    const rows = await allRows(table);
    for (const row of rows) await queue(table, String(row.id), at++);
  }
}

/* ---------------- Turn a local row into the row the server wants -------------- */

/**
 * Exported because the strip is the promise: the passcode hash and salt must
 * never leave this device, and the printer, paper width and theme belong to the
 * till rather than the shop.
 */
export function rowForServer(table: SyncTable, row: Row): Row {
  if (table === "settings") {
    const data: Row = {};
    for (const field of SHARED_SETTINGS) {
      if (row[field] !== undefined) data[field] = row[field];
    }
    return { id: "shop", data, clientAt: row.clientAt ?? Date.now() };
  }
  // The picture itself is a local blob; only its URL and hash travel.
  const copy = { ...row };
  delete copy.imageBlob;
  return copy;
}

/* ---------------- Push ---------------- */

/** Rows per table per request. Matches the server's own limit in server/sync.ts;
 *  anything beyond it waits for the next round rather than being dropped. */
const BATCH_LIMIT = 500;

/** One request's worth of the outbox, capped per table.
 *
 * A sale item is only taken when its sale goes in the same request or is
 * already in the shop. The cap can cut a long list of sales in half, and the
 * database refuses a sale item whose sale it has never seen, which would fail
 * the whole request and hold up every row behind it.
 *
 * Exported so the ordering can be tested without a server.
 */
export async function takeBatch() {
  const all = await db.outbox.orderBy("queuedAt").toArray();
  const waiting = new Set(all.map((entry) => entry.key));
  const perTable = new Map<SyncTable, number>();
  const batch: typeof all = [];
  const salesInBatch = new Set<string>();

  const room = (table: SyncTable) => (perTable.get(table) ?? 0) < BATCH_LIMIT;
  const take = (entry: (typeof all)[number]) => {
    perTable.set(entry.table, (perTable.get(entry.table) ?? 0) + 1);
    batch.push(entry);
    if (entry.table === "sales") salesInBatch.add(entry.id);
  };

  // Sales first, then everything else, then the items that belong to them.
  for (const entry of all) if (entry.table === "sales" && room("sales")) take(entry);
  for (const entry of all) {
    if (entry.table !== "sales" && entry.table !== "saleItems" && room(entry.table)) take(entry);
  }
  for (const entry of all) {
    if (entry.table !== "saleItems" || !room("saleItems")) continue;
    // A tombstone carries no sale id, and the server skips one for a row it
    // never had, so it can always go.
    if (await db.tombstones.get(entry.key)) { take(entry); continue; }

    const item = await db.saleItems.get(entry.id);
    if (!item) continue;
    if (salesInBatch.has(item.saleId) || !waiting.has(key("sales", item.saleId))) take(entry);
  }

  return batch;
}

async function pushPending(token: string): Promise<number> {
  const batch = await takeBatch();
  if (!batch.length) return 0;

  const changes: Record<string, Row[]> = {};
  for (const entry of batch) {
    const tombstone = await db.tombstones.get(entry.key);
    if (tombstone) {
      (changes[entry.table] ??= []).push({ id: entry.id, clientAt: tombstone.clientAt, deleted: true });
      continue;
    }
    const row = await getRow(entry.table, entry.id);
    // Deleted without a tombstone means there is nothing left to say about it.
    if (!row) continue;
    (changes[entry.table] ??= []).push(rowForServer(entry.table, row));
  }

  await pushApi(token, changes);
  // Only what actually went up is cleared. A row the server refused as older is
  // one it will hand back on the next pull, so clearing it here is right either
  // way; what is not cleared is the rest of the outbox, waiting its turn.
  await clearQueue(batch.map((entry) => entry.key));
  return batch.length;
}

/* ---------------- Pull ---------------- */

interface ApplyOptions {
  /** Ignore a newer local row. Used when joining an existing shop. */
  force?: boolean;
}

function withoutBookkeeping(row: Row): Row {
  const copy = { ...row };
  delete copy.deleted;
  delete copy.deviceId;
  return copy;
}

async function applyRow(table: SyncTable, incoming: Row, options: ApplyOptions): Promise<"applied" | "removed" | "skipped"> {
  const id = String(incoming.id);
  const existing = await getRow(table, id);
  const incomingAt = Number(incoming.clientAt ?? 0);

  if (!options.force && existing && Number(existing.clientAt ?? 0) > incomingAt) {
    return "skipped";
  }

  if (incoming.deleted === true) {
    if (!existing) return "skipped";
    await deleteRow(table, id);
    return "removed";
  }

  if (table === "settings") {
    // Only the shop-wide fields are taken; the printer, the passcode and the
    // rest of this till's own preferences stay exactly as they are.
    const shared = (incoming.data ?? {}) as Row;
    const merged: Row = { ...(existing ?? {}), ...withoutBookkeeping(incoming), id: "shop" };
    delete merged.data;
    for (const field of SHARED_SETTINGS) {
      if (shared[field] !== undefined) merged[field] = shared[field];
    }
    merged.clientAt = incomingAt;
    await putRow(table, merged);
    return "applied";
  }

  const merged = withoutBookkeeping(incoming);
  if (table === "products") {
    // The picture never travels as bytes, so keep the local copy if there is one.
    if (existing?.imageBlob) merged.imageBlob = existing.imageBlob;
  }
  await putRow(table, merged);
  return "applied";
}

/** Applying what the shop sent. Exported so the conflict rules can be tested. */
export async function applyRemote(changes: Record<string, Row[]>, options: ApplyOptions = {}) {
  const counts = { applied: 0, removed: 0, skipped: 0 };
  const photos: Product[] = [];

  for (const [table, rows] of Object.entries(changes)) {
    if (!SYNC_TABLES.includes(table as SyncTable)) continue;
    for (const row of rows) {
      const result = await applyRow(table as SyncTable, row, options);
      counts[result] += 1;
      if (result === "applied" && table === "products") {
        const product = row as unknown as Product;
        if (product.photoUrl && !(row as Row).imageBlob) photos.push(product);
      }
    }
  }

  // Imported on demand so the sync engine itself stays free of the upload
  // library: nothing is downloaded until a photo actually needs fetching.
  if (photos.length) void import("./photo").then((module) => module.cachePhotos(photos));
  return counts;
}

/** Pages through the shop's changes until it has caught up. */
async function pullAll(token: string, options: ApplyOptions = {}) {
  let state = await getState();
  let cursor = state?.cursor ?? 0;
  const seen: Partial<Record<SyncTable, Set<string>>> = {};
  const counts = { applied: 0, removed: 0, skipped: 0 };
  let pages = 0;

  for (let page = 0; page < 20; page += 1) {
    const result = await pullApi(token, cursor);
    if (result.receiptCode && (await getState())?.receiptCode !== result.receiptCode) {
      await setState({ receiptCode: result.receiptCode });
    }
    const done = await applyRemote(result.changes, options);
    counts.applied += done.applied;
    counts.removed += done.removed;
    counts.skipped += done.skipped;
    pages += 1;

    for (const [table, rows] of Object.entries(result.changes)) {
      const set = (seen[table as SyncTable] ??= new Set<string>());
      for (const row of rows) set.add(String(row.id));
    }

    const advanced = result.cursor > cursor;
    cursor = Math.max(cursor, result.cursor);
    if (options.force) await setState({ cursor });
    else if (advanced) await setState({ cursor });

    if (!result.more || !advanced) break;
  }

  return { counts, seen, pages, cursor };
}

/* ---------------- Sync state, and telling the screens about it ---------------- */

export type SyncPhase = "unpaired" | "idle" | "syncing" | "offline" | "error";

export interface SyncStatus {
  phase: SyncPhase;
  deviceId: string | null;
  receiptCode: string | null;
  lastSyncAt: number | null;
  error: string | null;
  pending: number;
}

export async function getState(): Promise<SyncState | undefined> {
  return db.syncState.get(STATE_ID);
}

async function setState(patch: Partial<SyncState>): Promise<void> {
  const current = await getState();
  await db.syncState.put({
    id: STATE_ID,
    cursor: 0,
    deviceId: "",
    token: "",
    lastSyncAt: null,
    lastError: null,
    ...current,
    ...patch,
  });
  notify();
}

export async function isPaired(): Promise<boolean> {
  const state = await getState();
  return Boolean(state?.token && state.deviceId);
}

export async function unpair(): Promise<void> {
  await db.syncState.delete(STATE_ID);
  await db.transaction("rw", [db.outbox, db.tombstones], async () => {
    await db.outbox.clear();
    await db.tombstones.clear();
  });
  notify();
}

const listeners = new Set<() => void>();
let cachedStatus: SyncStatus = { phase: "unpaired", deviceId: null, receiptCode: null, lastSyncAt: null, error: null, pending: 0 };
/** Kept beside the stored state, because neither is written down. */
let syncing = false;
let offline = false;

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function status(): SyncStatus {
  return cachedStatus;
}

/** Reads the stored state into the status the screens show. */
export function refreshStatus(): Promise<void> {
  return notify();
}

async function notify(): Promise<void> {
  const state = await getState();
  const paired = Boolean(state?.token);
  cachedStatus = {
    phase: !paired ? "unpaired" : syncing ? "syncing" : offline ? "offline" : state?.lastError ? "error" : "idle",
    deviceId: state?.deviceId || null,
    receiptCode: state?.receiptCode || null,
    lastSyncAt: state?.lastSyncAt ?? null,
    error: state?.lastError ?? null,
    pending: await pendingCount(),
  };
  listeners.forEach((listener) => listener());
}

/* ---------------- The two things the app asks for ---------------- */

export interface SyncSummary {
  pushed: number;
  pulled: number;
  more: boolean;
}

let inFlight: Promise<SyncSummary> | null = null;

/** Push what this till changed, then pull what the others changed. */
export function sync(): Promise<SyncSummary> {
  if (inFlight) return inFlight;
  inFlight = runSync().finally(() => { inFlight = null; });
  return inFlight;
}

async function runSync(): Promise<SyncSummary> {
  const state = await getState();
  if (!state?.token) throw new SyncError("This till is not paired with the shop yet");

  syncing = true;
  await notify();

  try {
    // Drains in rounds, because one request only carries so much. A shop that
    // has just been paired can have hundreds of rows waiting.
    let pushed = 0;
    for (let round = 0; round < 20; round += 1) {
      const count = await pushPending(state.token);
      pushed += count;
      if (count === 0) break;
    }

    const { counts, pages } = await pullAll(state.token);
    await setState({ lastSyncAt: Date.now(), lastError: null });
    offline = false;
    return { pushed, pulled: counts.applied + counts.removed, more: pages >= 20 };
  } catch (error) {
    offline = error instanceof SyncError && error.message === "No internet";
    await setState({ lastError: offline ? null : (error as Error).message });
    throw error;
  } finally {
    syncing = false;
    await notify();
  }
}

/**
 * Pairs this till with the shop.
 *
 * `adopt` is for a second counter joining a shop that already exists: it takes
 * the shop's data as the truth instead of pushing this till's own copy up. The
 * pull happens first and the local rows it does not mention are dropped only
 * afterwards, so a failed connection leaves the till as it was.
 */
export async function enrollTill(code: string, name: string, options: { adopt?: boolean } = {}): Promise<SyncSummary> {
  const trimmed = code.trim();
  if (!trimmed) throw new SyncError("Type the shop's setup code first");
  const { deviceId, token, receiptCode } = await enrollApi(trimmed, name.trim() || "Till");
  offline = false;
  await setState({ deviceId, token, receiptCode, cursor: 0, lastError: null, lastSyncAt: null });

  if (options.adopt) {
    const { seen } = await pullAll(token, { force: true });
    await pruneToShop(seen);
    return sync();
  }

  await queueEverything();
  return sync();
}

/** Removes local rows the shop's data never mentioned. */
async function pruneToShop(seen: Partial<Record<SyncTable, Set<string>>>): Promise<void> {
  for (const table of SYNC_TABLES) {
    const keep = seen[table] ?? new Set<string>();
    for (const row of await allRows(table)) {
      const entry = await db.outbox.get(key(table, String(row.id)));
      if (!keep.has(String(row.id)) && !entry) await deleteRow(table, String(row.id));
    }
  }
}

/* ---------------- Working on its own ---------------- */

let timer: ReturnType<typeof setInterval> | null = null;

/** Syncs at start-up, when the network returns, every minute, and after edits. */
export function startAutoSync(): () => void {
  const run = () => { void sync().catch(() => {}); };
  const onOnline = () => run();

  void notify();
  run();
  window.addEventListener("online", onOnline);
  timer = setInterval(run, 60_000);

  return () => {
    window.removeEventListener("online", onOnline);
    if (timer) clearInterval(timer);
    timer = null;
  };
}

/** Debounced nudge used after a local write, so a sale goes up within seconds. */
let nudge: ReturnType<typeof setTimeout> | null = null;
export function syncSoon(delay = 2500): void {
  if (nudge) clearTimeout(nudge);
  nudge = setTimeout(() => { void sync().catch(() => {}); }, delay);
}
