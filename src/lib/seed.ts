import { db, uid, type Category, type Product, type Sale, type SaleItem, type Settings } from "./db";
import { cartTotals } from "./money";

// [name, price, cost, stock, lowAt, category, sheet, cell, charges VAT]
type Row = [string, number, number, number, number, Category, string, number, boolean];
const ROWS: Row[] = [
  ["Brookside Milk 500ml", 65, 54, 3, 8, "Fresh", "fresh", 0, false],
  ["Unga Jogoo Maize Flour 2kg", 185, 158, 24, 6, "Staples", "staples", 0, false],
  ["Broadways Bread 400g", 65, 50, 14, 6, "Fresh", "fresh", 1, false],
  ["Coca-Cola 500ml", 70, 52, 36, 10, "Drinks", "fresh", 3, true],
  ["Blue Band 500g", 270, 228, 11, 4, "Staples", "staples", 5, true],
  ["Bidco Cooking Oil 1L", 340, 292, 18, 5, "Staples", "staples", 4, true],
  ["Mumias Sugar 1kg", 165, 138, 20, 6, "Staples", "staples", 2, true],
  ["Kienyeji Eggs (6)", 120, 90, 9, 4, "Fresh", "fresh", 2, false],
  ["Ketepa Tea 250g", 195, 162, 16, 5, "Staples", "staples", 6, true],
  ["Safaricom Airtime KES 100", 100, 94, 60, 10, "Home", "home", 7, false],
  ["Ajab Wheat Flour 2kg", 190, 164, 15, 5, "Staples", "staples", 1, false],
  ["Fanta Orange 500ml", 70, 52, 28, 8, "Drinks", "fresh", 4, true],
  ["Pishori Rice 1kg", 210, 172, 13, 5, "Staples", "staples", 3, false],
  ["Bio Yoghurt Strawberry 150ml", 85, 66, 4, 6, "Fresh", "fresh", 6, true],
  ["Dasani Water 500ml", 40, 26, 48, 12, "Drinks", "fresh", 5, true],
  ["Royco Mchuzi Mix 200g", 175, 140, 19, 5, "Pantry", "", 0, true],
  ["Indomie Chicken Noodles", 45, 32, 54, 12, "Pantry", "", 0, true],
  ["Daawat Spaghetti 400g", 95, 74, 22, 6, "Pantry", "pantry", 0, true],
  ["Kensalt 500g", 35, 24, 40, 8, "Staples", "staples", 8, false],
  ["Dormans Instant Coffee 100g", 420, 352, 7, 3, "Staples", "staples", 7, true],
  ["Brookside Butter 250g", 310, 264, 6, 3, "Fresh", "fresh", 7, true],
  ["Del Monte Mango Juice 1L", 230, 188, 12, 4, "Drinks", "fresh", 8, true],
  ["Kenylon Tomato Paste 400g", 180, 144, 17, 5, "Pantry", "pantry", 1, true],
  ["Rosecoco Beans 1kg", 180, 146, 14, 5, "Pantry", "pantry", 2, false],
  ["Kamande Lentils 1kg", 190, 152, 10, 4, "Pantry", "pantry", 3, false],
  ["Nuteez Peanut Butter 400g", 290, 238, 9, 3, "Pantry", "pantry", 4, true],
  ["Manji Tea Biscuits 200g", 80, 60, 26, 8, "Pantry", "pantry", 5, true],
  ["Weetabix 430g", 385, 326, 8, 3, "Pantry", "pantry", 6, true],
  ["Baringo Honey 500g", 450, 370, 6, 2, "Pantry", "pantry", 7, false],
  ["Zesta Strawberry Jam 450g", 265, 216, 8, 3, "Pantry", "pantry", 8, true],
  ["Geisha Soap 225g", 95, 72, 32, 8, "Home", "home", 0, true],
  ["Omo Washing Powder 1kg", 380, 318, 12, 4, "Home", "home", 1, true],
  ["Sunlight Dish Liquid 750ml", 220, 180, 14, 4, "Home", "home", 2, true],
  ["Toilex Tissue (4 rolls)", 280, 228, 2, 5, "Home", "home", 3, true],
  ["Colgate Toothpaste 140g", 220, 176, 18, 5, "Home", "home", 4, true],
  ["Kifaru Matches (10 boxes)", 80, 55, 24, 6, "Home", "home", 5, true],
  ["Household Candles (6)", 150, 108, 11, 4, "Home", "home", 6, true],
  ["Eveready AA Batteries (4)", 320, 258, 9, 3, "Home", "home", 8, true],
  ["Milo 400g", 520, 448, 5, 2, "Pantry", "", 0, true],
  ["Panadol Extra (strip)", 60, 42, 5, 6, "Home", "", 0, false],
  ["Tropical Heat Pilau Masala", 120, 92, 15, 4, "Pantry", "", 0, true],
  ["Safaricom Airtime KES 50", 50, 47, 70, 10, "Home", "", 0, false],
];

export function demoProducts(): Product[] {
  return ROWS.map(([name, price, cost, stock, lowAt, category, sheet, cell, vat], i) => ({
    id: `p${i + 1}`,
    name,
    price,
    cost,
    stock,
    lowAt,
    category,
    vat,
    barcode: `6161100${String(120000 + i * 1373).padStart(6, "0")}`,
    imageSheet: sheet || undefined,
    imageIndex: sheet ? cell : undefined,
    expiry: category === "Fresh" ? "2026-08-04" : undefined,
    sort: i,
  }));
}

export const defaultSettings = (): Settings => ({
  id: "shop",
  setupDone: false,
  shopName: "Mwangi Mart",
  owner: "Grace",
  location: "Kilimani, Nairobi",
  phone: "0712 345 678",
  till: "567891",
  kraPin: "",
  vatEnabled: true,
  passcodeHash: "",
  passcodeSalt: "",
  theme: "light",
  paperWidth: 80,
  autoPrint: false,
  beep: true,
  scannerPrefix: "",
  scannerSuffix: "",
  receiptMessage: "Asante sana. Karibu tena!",
  printerName: "",
  lastBackupAt: Date.now() - 9 * 86400000,
  receiptCounter: 1042,
});

/** Deterministic little random source, so the demo shop feels the same each reset. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export async function seedDemoData(keepSettings?: Settings) {
  const products = demoProducts();
  const rand = rng(20260728);
  const sales: Sale[] = [];
  const items: SaleItem[] = [];
  const now = new Date();
  let counter = 640;

  for (let day = 27; day >= 0; day--) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day);
    const weekday = date.getDay();
    const weekendLift = weekday === 6 ? 7 : weekday === 0 ? 4 : 0;
    const monthEndLift = date.getDate() >= 27 || date.getDate() <= 3 ? 5 : 0;
    let count = 13 + weekendLift + monthEndLift + Math.floor(rand() * 6);
    if (day === 0) count = 16; // today, still going
    if (day === 1) count = 21;

    for (let n = 0; n < count; n++) {
      const at = new Date(date);
      // Morning and evening rush, quieter in between.
      const slot = rand();
      const hour = slot < 0.35 ? 7 + rand() * 3 : slot < 0.65 ? 11 + rand() * 5 : 16 + rand() * 4;
      at.setHours(Math.floor(hour), Math.floor(rand() * 60), 0, 0);
      if (day === 0) {
        at.setTime(Date.now() - (count - n) * 22 * 60000 - Math.floor(rand() * 8) * 60000);
        if (at < date) at.setTime(date.getTime() + (n + 1) * 9 * 60000); // keep today in today
      }

      const lineCount = 1 + Math.floor(rand() * rand() * 5);
      const picked = new Map<string, number>();
      for (let l = 0; l < lineCount; l++) {
        // Weighted towards the everyday things at the front of the shop.
        const idx = Math.min(products.length - 1, Math.floor(Math.pow(rand(), 1.7) * products.length));
        const p = products[idx];
        picked.set(p.id, (picked.get(p.id) ?? 0) + (rand() < 0.22 ? 2 : 1));
      }
      const saleId = uid();
      const lines = [...picked.entries()].map(([id, qty]) => {
        const p = products.find((x) => x.id === id)!;
        items.push({ id: uid(), saleId, productId: p.id, name: p.name, price: p.price, cost: p.cost, qty, vat: p.vat });
        return { price: p.price, qty, vat: p.vat };
      });
      const totals = cartTotals(lines, 0, true);
      const roll = rand();
      const payment = roll < 0.55 ? "M-Pesa" : roll < 0.9 ? "Cash" : "Split";
      // A split reports both halves, so the Reports breakdown adds up honestly.
      const cashPart = payment === "Split" ? Math.round(totals.total * 0.4) : undefined;
      sales.push({
        id: saleId,
        receiptNo: `MM-${String(counter++).padStart(4, "0")}`,
        createdAt: at.getTime(),
        subtotal: totals.subtotal,
        discount: 0,
        vatIncluded: totals.vatIncluded,
        total: totals.total,
        payment,
        cashPart,
        mpesaPart: cashPart === undefined ? undefined : totals.total - cashPart,
        mpesaCode: payment === "M-Pesa" ? `QK${Math.floor(10000000 + rand() * 89999999)}` : undefined,
      });
    }
  }

  await db.transaction("rw", [db.products, db.sales, db.saleItems, db.stockMovements, db.expenses, db.settings], async () => {
    await Promise.all([db.products.clear(), db.sales.clear(), db.saleItems.clear(), db.stockMovements.clear(), db.expenses.clear()]);
    await db.products.bulkAdd(products);
    await db.sales.bulkAdd(sales);
    await db.saleItems.bulkAdd(items);
    await db.stockMovements.bulkAdd(
      products.map((p) => ({ id: uid(), productId: p.id, createdAt: Date.now() - 27 * 86400000, change: p.stock, reason: "seed" as const })),
    );
    await db.expenses.bulkAdd([
      { id: uid(), createdAt: Date.now() - 2 * 86400000, label: "Boda delivery from Gikomba", amount: 400 },
      { id: uid(), createdAt: Date.now() - 6 * 86400000, label: "KPLC tokens", amount: 1500 },
      { id: uid(), createdAt: Date.now() - 9 * 86400000, label: "Carrier bags", amount: 650 },
    ]);
    const settings = keepSettings ?? defaultSettings();
    await db.settings.put({ ...settings, receiptCounter: counter });
  });
}
