import { db, uid, type Expense, type Product, type Sale, type SaleItem, type SaleWithItems, type Settings } from "./db";
import { seedDemoData } from "./seed";
import { queue, queueDelete, queueEverything, syncSoon } from "./sync/engine";

// The UI only ever talks to these interfaces. Every write also stamps the row
// with the moment it changed and drops a note in the sync outbox, which is what
// lets two tills share one shop without the screens knowing anything about it.

export interface ProductRepository {
  list(): Promise<Product[]>;
  byBarcode(code: string): Promise<Product | undefined>;
  save(product: Product): Promise<void>;
  remove(id: string): Promise<void>;
  adjustStock(id: string, newStock: number, reason: "adjustment" | "restock"): Promise<void>;
}

export interface SaleRepository {
  list(): Promise<SaleWithItems[]>;
  create(sale: Sale, items: Omit<SaleItem, "id" | "saleId">[]): Promise<SaleWithItems>;
}

export interface SettingsRepository {
  get(): Promise<Settings>;
  save(settings: Settings): Promise<void>;
}

export const productsRepo: ProductRepository = {
  async list() {
    return (await db.products.toArray()).sort((a, b) => a.sort - b.sort);
  },
  async byBarcode(code) {
    return db.products.where("barcode").equals(code.trim()).first();
  },
  async save(product) {
    const stamped = { ...product, clientAt: Date.now() };
    await db.products.put(stamped);
    await queue("products", stamped.id);
    syncSoon();
  },
  async remove(id) {
    const at = Date.now();
    await db.products.delete(id);
    await queueDelete("products", id, at);
    syncSoon();
  },
  async adjustStock(id, newStock, reason) {
    const product = await db.products.get(id);
    if (!product) return;
    const at = Date.now();
    const movementId = uid();
    await db.transaction("rw", [db.products, db.stockMovements], async () => {
      await db.products.update(id, { stock: newStock, clientAt: at });
      await db.stockMovements.add({
        id: movementId, productId: id, createdAt: at, change: newStock - product.stock, reason, clientAt: at,
      });
    });
    await queue("products", id);
    await queue("stockMovements", movementId);
    syncSoon();
  },
};

export const salesRepo: SaleRepository = {
  async list() {
    const [sales, items] = await Promise.all([
      db.sales.orderBy("createdAt").reverse().toArray(),
      db.saleItems.toArray(),
    ]);
    const bySale = new Map<string, SaleItem[]>();
    for (const item of items) bySale.set(item.saleId, [...(bySale.get(item.saleId) ?? []), item]);
    return sales.map((s) => ({ ...s, items: bySale.get(s.id) ?? [] }));
  },
  async create(sale, lines) {
    const at = Date.now();
    const items: SaleItem[] = lines.map((l) => ({ ...l, id: uid(), saleId: sale.id, clientAt: at }));
    const movementIds: string[] = [];
    await db.transaction("rw", [db.sales, db.saleItems, db.products, db.stockMovements], async () => {
      await db.sales.add({ ...sale, clientAt: at });
      await db.saleItems.bulkAdd(items);
      for (const item of items) {
        const product = await db.products.get(item.productId);
        if (!product) continue;
        // Deliberately not clamped at zero. If both tills sell the same last
        // packet, the count goes to -1, which says plainly that the shelf is one
        // short. A clamp would hide exactly the thing worth knowing.
        await db.products.update(product.id, { stock: product.stock - item.qty, clientAt: at });
        const movementId = uid();
        movementIds.push(movementId);
        await db.stockMovements.add({
          id: movementId, productId: product.id, createdAt: sale.createdAt, change: -item.qty, reason: "sale", clientAt: at,
        });
      }
    });

    // One sale touches four tables, and every line of it has to reach the other
    // till: the sale, its items, the stock it took, and the products whose
    // shelf count just moved.
    await queue("sales", sale.id);
    for (const item of items) {
      await queue("saleItems", item.id);
      await queue("products", item.productId);
    }
    for (const id of movementIds) await queue("stockMovements", id);
    syncSoon();

    return { ...sale, items };
  },
};

export const settingsRepo: SettingsRepository = {
  async get() {
    let settings = await db.settings.get("shop");
    if (!settings) {
      await seedDemoData();
      settings = await db.settings.get("shop");
    }
    return settings!;
  },
  async save(settings) {
    const stamped = { ...settings, clientAt: Date.now() };
    await db.settings.put(stamped);
    await queue("settings", "shop");
    syncSoon();
  },
};

export const expensesRepo = {
  async list(): Promise<Expense[]> { return db.expenses.orderBy("createdAt").reverse().toArray(); },
  async add(label: string, amount: number) {
    const at = Date.now();
    const expense: Expense = { id: uid(), createdAt: at, label, amount, clientAt: at };
    await db.expenses.add(expense);
    await queue("expenses", expense.id);
    syncSoon();
  },
};

export interface ShopContents {
  settings: Settings;
  products: Product[];
  sales: SaleWithItems[];
  expenses: Expense[];
}

/**
 * Everything the screens need, read in one go.
 *
 * Settings go first, on their own, and that ordering is load bearing. On a brand
 * new till `settingsRepo.get()` is the call that stocks the sample shop, and the
 * shelves used to be read at the same moment: they came back empty while the
 * settings arrived fine, so the very first launch showed a shop with no products
 * (and no sales or expenses in Reports) until the page was refreshed, by which
 * point the seeding had finished. Reading in sequence means the shop is already
 * stocked when the shelves are read.
 */
export async function readShop(): Promise<ShopContents> {
  const settings = await settingsRepo.get();
  const [products, sales, expenses] = await Promise.all([
    productsRepo.list(), salesRepo.list(), expensesRepo.list(),
  ]);
  return { settings, products, sales, expenses };
}

/* ---------------- Backup: one JSON file, the whole shop ---------------- */

type BackupSettings = Omit<Settings, "passcodeHash" | "passcodeSalt">;

interface BackupFile {
  app: "duka";
  version: 1;
  exportedAt: string;
  products: Omit<Product, "imageBlob">[];
  sales: Sale[];
  saleItems: SaleItem[];
  settings: BackupSettings[];
}

/** The lock stays on this till: backups never carry the passcode hash or salt. */
export function settingsForBackup(settings: Settings[]): BackupSettings[] {
  return settings.map(({ passcodeHash: _hash, passcodeSalt: _salt, ...rest }) => rest);
}

export async function exportBackup(): Promise<void> {
  const [products, sales, saleItems, settings] = await Promise.all([
    db.products.toArray(), db.sales.toArray(), db.saleItems.toArray(), db.settings.toArray(),
  ]);
  const file: BackupFile = {
    app: "duka",
    version: 1,
    exportedAt: new Date().toISOString(),
    // Photo blobs don't belong in JSON; the letter tile covers them on restore.
    products: products.map(({ imageBlob: _blob, ...rest }) => rest),
    sales, saleItems, settings: settingsForBackup(settings),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `duka-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  const current = await settingsRepo.get();
  // Written straight to the till's own copy: noting when a backup was taken is
  // this device's business and should not make the shop's shared settings look
  // changed to the other counter.
  await db.settings.put({ ...current, lastBackupAt: Date.now() });
}

export async function importBackup(file: File): Promise<void> {
  const parsed = JSON.parse(await file.text()) as BackupFile & { settings?: Partial<Settings>[] };
  if (parsed.app !== "duka" || !Array.isArray(parsed.products)) {
    throw new Error("That file doesn't look like a Duka backup.");
  }
  await db.transaction("rw", [db.products, db.sales, db.saleItems, db.settings], async () => {
    await Promise.all([db.products.clear(), db.sales.clear(), db.saleItems.clear()]);
    await db.products.bulkAdd(parsed.products as Product[]);
    await db.sales.bulkAdd(parsed.sales);
    await db.saleItems.bulkAdd(parsed.saleItems);
    if (parsed.settings?.[0]) {
      // Older backups may carry passcode fields. Restoring data must not bring
      // back a forgotten passcode, so this till keeps its own lock.
      const local = await db.settings.get("shop");
      const incoming = parsed.settings[0];
      await db.settings.put({
        ...incoming,
        id: "shop",
        passcodeHash: local?.passcodeHash ?? "",
        passcodeSalt: local?.passcodeSalt ?? "",
      } as Settings);
    }
  });
  // A restore is an explicit request for this shop to look like the file, so
  // the whole thing is offered to the shared database rather than left local.
  await queueEverything();
  syncSoon();
}

export async function resetDemoData(keep?: Settings) {
  await seedDemoData(keep);
}
