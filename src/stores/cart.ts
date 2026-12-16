import { create } from "zustand";
import type { Product } from "../lib/db";

export interface CartLine {
  productId: string;
  qty: number;
}

interface CartState {
  lines: CartLine[];
  discount: number;
  held: { id: string; label: string; lines: CartLine[]; discount: number; heldAt: number }[];
  lastAddedId: string | null;
  add: (product: Product, qty?: number) => void;
  setQty: (productId: string, qty: number) => void;
  remove: (productId: string) => void;
  clear: () => void;
  setDiscount: (amount: number) => void;
  hold: (label: string) => void;
  recall: (id: string) => void;
  dropHeld: (id: string) => void;
}

export const useCart = create<CartState>((set) => ({
  lines: [],
  discount: 0,
  held: [],
  lastAddedId: null,
  add: (product, qty = 1) =>
    set((s) => {
      const existing = s.lines.find((l) => l.productId === product.id);
      return {
        lastAddedId: product.id,
        lines: existing
          ? s.lines.map((l) => (l.productId === product.id ? { ...l, qty: l.qty + qty } : l))
          : [...s.lines, { productId: product.id, qty }],
      };
    }),
  setQty: (productId, qty) =>
    set((s) => ({
      lines: qty <= 0
        ? s.lines.filter((l) => l.productId !== productId)
        : s.lines.map((l) => (l.productId === productId ? { ...l, qty } : l)),
    })),
  remove: (productId) => set((s) => ({ lines: s.lines.filter((l) => l.productId !== productId) })),
  clear: () => set({ lines: [], discount: 0, lastAddedId: null }),
  setDiscount: (discount) => set({ discount: Math.max(0, discount) }),
  hold: (label) =>
    set((s) =>
      s.lines.length
        ? {
            held: [...s.held, { id: Math.random().toString(36).slice(2), label, lines: s.lines, discount: s.discount, heldAt: Date.now() }],
            lines: [], discount: 0,
          }
        : s,
    ),
  recall: (id) =>
    set((s) => {
      const found = s.held.find((h) => h.id === id);
      if (!found) return s;
      return { lines: found.lines, discount: found.discount, held: s.held.filter((h) => h.id !== id) };
    }),
  dropHeld: (id) => set((s) => ({ held: s.held.filter((h) => h.id !== id) })),
}));
