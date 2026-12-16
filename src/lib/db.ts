import Dexie, { type Table } from "dexie";

// Everything lives in this browser. There is no server and no database
// beyond IndexedDB; the repository layer in ./repositories.ts is the only
// code that touches these tables, so a real backend can replace it later.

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
  /** Seed photography is a cell in a 3x3 sheet under /public/products. */
  imageSheet?: string;
  imageIndex?: number;
  /** Uploaded photos are compressed WebP blobs, max 600px. */
  imageBlob?: Blob;
  sort: number;
}

export type PaymentMethod = "Cash" | "M-Pesa" | "Card" | "Split";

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
}

export interface Expense {
  id: string;
  createdAt: number;
  label: string;
  amount: number;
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
}

class DukaDatabase extends Dexie {
  products!: Table<Product, string>;
  sales!: Table<Sale, string>;
  saleItems!: Table<SaleItem, string>;
  stockMovements!: Table<StockMovement, string>;
  expenses!: Table<Expense, string>;
  settings!: Table<Settings, string>;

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
