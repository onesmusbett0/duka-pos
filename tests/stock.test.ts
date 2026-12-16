import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, type Product } from "../src/lib/db";
import { productsRepo, salesRepo } from "../src/lib/repositories";
import { stockLabel } from "../src/components/shared";

/*
 * The rule for the awkward case: both tills sell the last packet while they are
 * apart. Refusing the second sale is impossible without a connection, so the
 * count is allowed to go below zero - which is the honest answer, and stays
 * readable as "1 short" rather than being hidden by a clamp.
 */

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "p1", name: "Unga 2kg", price: 145, cost: 120, stock: 1, lowAt: 2,
    barcode: "6161100120006", category: "Staples", vat: true, sort: 0, ...overrides,
  };
}

beforeEach(async () => {
  await Promise.all([db.products.clear(), db.sales.clear(), db.saleItems.clear(), db.stockMovements.clear(), db.outbox.clear()]);
});

describe("selling the last packet on both tills", () => {
  it("goes to minus one and says how short the shelf is", async () => {
    await db.products.put(product({ stock: 1 }));

    const sale = (id: string) => ({
      sale: {
        id, receiptNo: `MM-${id}`, createdAt: Date.now(), subtotal: 145, discount: 0,
        vatIncluded: 0, total: 145, payment: "Cash" as const,
      },
      lines: [{ productId: "p1", name: "Unga 2kg", price: 145, cost: 120, qty: 1, vat: true }],
    });

    await salesRepo.create(sale("s1").sale, sale("s1").lines);
    expect((await db.products.get("p1"))?.stock).toBe(0);

    // The other till sold it too, and its sale arrives through the same path.
    await salesRepo.create(sale("s2").sale, sale("s2").lines);
    const after = (await db.products.get("p1"))!;
    expect(after.stock).toBe(-1);
    expect(stockLabel(after).text).toBe("1 short");
    expect(stockLabel(after).cls).toBe("text-danger");
  });

  it("still reads plainly when there is stock", () => {
    expect(stockLabel(product({ stock: 12, lowAt: 2 })).text).toBe("12 in stock");
    expect(stockLabel(product({ stock: 2, lowAt: 2 })).text).toBe("2 left");
    expect(stockLabel(product({ stock: 0, lowAt: 2 })).text).toBe("Out of stock");
  });

  it("counts every sale as a stock movement, so the story is auditable", async () => {
    await db.products.put(product({ stock: 5 }));
    await salesRepo.create(
      { id: "s1", receiptNo: "MM-1", createdAt: Date.now(), subtotal: 145, discount: 0, vatIncluded: 0, total: 145, payment: "Cash" },
      [{ productId: "p1", name: "Unga 2kg", price: 145, cost: 120, qty: 2, vat: true }],
    );
    const movements = await db.stockMovements.toArray();
    expect(movements).toHaveLength(1);
    expect(movements[0].change).toBe(-2);
    expect(movements[0].reason).toBe("sale");
  });

  it("stamps what changed, so a slow till cannot undo it", async () => {
    await productsRepo.save(product({ id: "p9" }));
    const stored = (await db.products.get("p9"))!;
    expect(stored.clientAt).toBeTypeOf("number");
    expect(await db.outbox.count()).toBeGreaterThan(0);
  });
});
