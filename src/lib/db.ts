import Dexie, { type Table } from "dexie";

// The till's own copy of the shop, in IndexedDB. This is what the screens read,
// which is why selling works with no internet. A copy of the same data lives on
// Neon Postgres so two tills can share a shop; ./sync/engine.ts is the only code
// that talks to it, and it never blocks a sale.

export type Category = "Staples" | "Fresh" | "Drinks" | "Pantry" | "Home";

export interface Product {
  id: string;
  name: string;
  price: number;
  cost: number;
  stock: number;
  lowAt: number;
  barcode: string;
  category: Category;
  vat: boolean;
  expiry?: string;
  /** A built-in product photo or illustration is a cell in a 3x3 sheet under /public/products. */
  imageSheet?: string;
  imageIndex?: number;
  /** Uploaded photos are compressed WebP blobs, max 600px. */
  imageBlob?: Blob;
  /** Uploaded photos also live in Vercel Blob; this is the immutable URL. */
  photoUrl?: string;
  photoHash?: string;
  sort: number;
  /** When this row last changed, in epoch ms. The shared database settles
   *  conflicts by comparing this, so a till with a wrong clock cannot
   *  silently overwrite newer work from the other one. */
  clientAt?: number;
}

export type PaymentMethod = "Cash" | "M-Pesa" | "Split";

export interface Sale {
  id: string;
  receiptNo: string;
  createdAt: number;
  subtotal: number;
  discount: number;
  vatIncluded: number;
  total: number;
  payment: PaymentMethod;
  cashPart?: number;
  mpesaPart?: number;
  received?: number;
  change?: number;
  mpesaCode?: string;
  phone?: string;
  /** The provider's reference (Daraja's DK... AccountReference), when the customer paid by online M-Pesa. */
  mpesaRef?: string;
  clientAt?: number;
}

export interface SaleItem {
  id: string;
  saleId: string;
  productId: string;
  name: string;
  price: number;
  cost: number;
  qty: number;
  vat: boolean;
  clientAt?: number;
}

export interface SaleWithItems extends Sale {
  items: SaleItem[];
}

export interface StockMovement {
  id: string;
  productId: string;
  createdAt: number;
  change: number;
  reason: "sale" | "adjustment" | "restock" | "seed";
  clientAt?: number;
}

export interface Expense {
  id: string;
  createdAt: number;
  label: string;
  amount: number;
  clientAt?: number;
}

export interface Settings {
  id: "shop";
  setupDone: boolean;
  shopName: string;
  owner: string;
  location: string;
  phone: string;
  till: string;
  kraPin: string;
  vatEnabled: boolean;
  passcodeHash: string;
  passcodeSalt: string;
  theme: "light" | "dark";
  paperWidth: 58 | 80;
  autoPrint: boolean;
  beep: boolean;
  scannerPrefix: string;
  scannerSuffix: string;
  receiptMessage: string;
  printerName: string;
  lastBackupAt: number | null;
  receiptCounter: number;
  clientAt?: number;
}

/* ---------------- Syncing with the shop's shared database ----------------
 *
 * IndexedDB stays the working copy. Three small tables make the sharing work:
 *
 *   outbox      rows this till changed and has not managed to push yet. It
 *               holds only table names and ids, so editing the same product
 *               twice leaves one entry rather than two.
 *   tombstones  rows this till deleted. They have to travel too, or the other
 *               till keeps showing a product that no longer exists.
 *   syncState   the pull cursor, this till's token, and the last error.
 */

export type SyncTable = "products" | "sales" | "saleItems" | "stockMovements" | "expenses" | "settings";

export interface OutboxEntry {
  /** `${table}:${id}`, so queueing the same row twice is one entry. */
  key: string;
  table: SyncTable;
  id: string;
  queuedAt: number;
}

export interface Tombstone {
  key: string;
  table: SyncTable;
  id: string;
  clientAt: number;
}

export interface SyncState {
  id: "sync";
  /** The highest server_seq this till has seen. */
  cursor: number;
  deviceId: string;
  /** Unique series label assigned by the shop's server. */
  receiptCode?: string;
  token: string;
  lastSyncAt: number | null;
  lastError: string | null;
}

class DukaDatabase extends Dexie {
  products!: Table<Product, string>;
  sales!: Table<Sale, string>;
  saleItems!: Table<SaleItem, string>;
  stockMovements!: Table<StockMovement, string>;
  expenses!: Table<Expense, string>;
  settings!: Table<Settings, string>;
  outbox!: Table<OutboxEntry, string>;
  tombstones!: Table<Tombstone, string>;
  syncState!: Table<SyncState, string>;

  constructor() {
    super("duka");
    this.version(1).stores({
      products: "id, barcode, category, sort",
      sales: "id, createdAt, receiptNo",
      saleItems: "id, saleId, productId",
      stockMovements: "id, productId, createdAt",
      expenses: "id, createdAt",
      settings: "id",
    });
    this.version(2).stores({
      products: "id, barcode, category, sort, clientAt",
      sales: "id, createdAt, receiptNo, clientAt",
      saleItems: "id, saleId, productId, clientAt",
      stockMovements: "id, productId, createdAt, clientAt",
      expenses: "id, createdAt, clientAt",
      settings: "id, clientAt",
      outbox: "key, queuedAt",
      tombstones: "key, clientAt",
      syncState: "id",
    });
  }
}

export const db = new DukaDatabase();

export const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

/* ---------------- Passcode: salted hash via Web Crypto ---------------- */

export async function hashPasscode(passcode: string, salt?: string) {
  const useSalt =
    salt ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  const bytes = new TextEncoder().encode(`${useSalt}:${passcode}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { hash, salt: useSalt };
}

export async function verifyPasscode(passcode: string, settings: Settings): Promise<boolean> {
  if (!settings.passcodeHash) return false;
  const { hash } = await hashPasscode(passcode, settings.passcodeSalt);
  return hash === settings.passcodeHash;
}
