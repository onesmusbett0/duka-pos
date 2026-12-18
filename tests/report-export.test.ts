import { Workbook } from "exceljs";
import { describe, expect, it } from "vitest";
import type { SaleWithItems } from "../src/lib/db";
import { buildSalesWorkbook } from "../src/lib/reportExport";

function sale(id: string, receiptNo: string): SaleWithItems {
  return {
    id,
    receiptNo,
    createdAt: new Date("2026-12-18T08:30:00Z").getTime(),
    subtotal: 250,
    discount: 10,
    vatIncluded: 30,
    total: 240,
    payment: "Cash",
    items: [{
      id: `${id}-item`,
      saleId: id,
      productId: "product-1",
      name: "Unga 2kg",
      price: 250,
      cost: 200,
      qty: 1,
      vat: true,
    }],
  };
}

describe("Excel sales report export", () => {
  it("writes only the selected-period sales into a readable Excel workbook", async () => {
    const bytes = await buildSalesWorkbook([sale("sale-1", "MM-A-1043")], "week");
    const workbook = new Workbook();
    await workbook.xlsx.load(Buffer.from(bytes));

    const sheet = workbook.getWorksheet("Sales - This week");
    expect(sheet).toBeDefined();
    expect(sheet?.actualRowCount).toBe(2);
    expect(sheet?.getCell("A2").value).toBe("MM-A-1043");
    expect(sheet?.getCell("D2").value).toBe("1 x Unga 2kg");
    expect(sheet?.getCell("H2").value).toBe(240);
  });
});
