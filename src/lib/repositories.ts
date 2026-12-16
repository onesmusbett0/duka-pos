import { db, uid, type Expense, type Product, type Sale, type SaleItem, type SaleWithItems, type Settings } from "./db";
import { seedDemoData } from "./seed";

// The UI only ever talks to these interfaces. Swapping Dexie for a real
// database later means writing new implementations here, nothing more.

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
    await db.products.put(product);
  },
  async remove(id) {
    await db.products.delete(id);
  },
  async adjustStock(id, newStock, reason) {
    const product = await db.products.get(id);
    if (!product) return;
    await db.transaction("rw", [db.products, db.stockMovements], async () => {
      await db.products.update(id, { stock: newStock });
      await db.stockMovements.add({
        id: uid(), productId: id, createdAt: Date.now(), change: newStock - product.stock, reason,
      });
    });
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
    const items: SaleItem[] = lines.map((l) => ({ ...l, id: uid(), saleId: sale.id }));
    await db.transaction("rw", [db.sales, db.saleItems, db.products, db.stockMovements], async () => {
      await db.sales.add(sale);
      await db.saleItems.bulkAdd(items);
      for (const item of items) {
        const product = await db.products.get(item.productId);
        if (!product) continue;
        await db.products.update(product.id, { stock: Math.max(0, product.stock - item.qty) });
        await db.stockMovements.add({
          id: uid(), productId: product.id, createdAt: sale.createdAt, change: -item.qty, reason: "sale",
        });
      }
    });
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
    await db.settings.put(settings);
  },
};

export const expensesRepo = {
  async list(): Promise<Expense[]> { return db.expenses.orderBy("createdAt").reverse().toArray(); },
  async add(label: string, amount: number) { await db.expenses.add({ id: uid(), createdAt: Date.now(), label, amount }); },
};

/* ---------------- Backup: one JSON file, the whole shop ---------------- */

interface BackupFile {
  app: "duka";
  version: 1;
  exportedAt: string;
  products: Omit<Product, "imageBlob">[];
  sales: Sale[];
  saleItems: SaleItem[];
  settings: Settings[];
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
    sales, saleItems, settings,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `duka-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  const current = await settingsRepo.get();
  await settingsRepo.save({ ...current, lastBackupAt: Date.now() });
}

export async function importBackup(file: File): Promise<void> {
  const parsed = JSON.parse(await file.text()) as BackupFile;
  if (parsed.app !== "duka" || !Array.isArray(parsed.products)) {
    throw new Error("That file doesn't look like a Duka backup.");
  }
  await db.transaction("rw", [db.products, db.sales, db.saleItems, db.settings], async () => {
    await Promise.all([db.products.clear(), db.sales.clear(), db.saleItems.clear()]);
    await db.products.bulkAdd(parsed.products as Product[]);
    await db.sales.bulkAdd(parsed.sales);
    await db.saleItems.bulkAdd(parsed.saleItems);
    if (parsed.settings?.[0]) await db.settings.put(parsed.settings[0]);
  });
}

export async function resetDemoData(keep?: Settings) {
  await seedDemoData(keep);
}
