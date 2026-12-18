import { Workbook } from "exceljs";
import type { SaleWithItems } from "./db";

export type ReportRange = "today" | "week" | "month";

const RANGE_LABELS: Record<ReportRange, string> = {
  today: "Today",
  week: "This week",
  month: "Last four weeks",
};

/** Build an Excel workbook from the already period-filtered sales. */
export async function buildSalesWorkbook(sales: SaleWithItems[], range: ReportRange): Promise<ArrayBuffer> {
  const workbook = new Workbook();
  workbook.creator = "Duka";
  workbook.subject = `Sales report: ${RANGE_LABELS[range]}`;
  const sheet = workbook.addWorksheet(`Sales - ${RANGE_LABELS[range]}`);

  sheet.columns = [
    { header: "Receipt", key: "receipt", width: 20 },
    { header: "Date", key: "date", width: 14 },
    { header: "Time", key: "time", width: 14 },
    { header: "Items", key: "items", width: 48 },
    { header: "Subtotal", key: "subtotal", width: 14 },
    { header: "Discount", key: "discount", width: 14 },
    { header: "VAT included", key: "vatIncluded", width: 16 },
    { header: "Total", key: "total", width: 14 },
    { header: "Paid by", key: "payment", width: 14 },
    { header: "M-Pesa code", key: "mpesaCode", width: 18 },
  ];

  sheet.addRows(sales.map((sale) => [
    sale.receiptNo,
    new Date(sale.createdAt).toISOString().slice(0, 10),
    new Date(sale.createdAt).toLocaleTimeString("en-KE"),
    sale.items.map((item) => `${item.qty} x ${item.name}`).join("; "),
    sale.subtotal,
    sale.discount,
    sale.vatIncluded,
    sale.total,
    sale.payment,
    sale.mpesaCode ?? "",
  ]));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, sales.length + 1), column: 10 },
  };

  const buffer = await workbook.xlsx.writeBuffer();
  const bytes = new Uint8Array(buffer);
  const result = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(result).set(bytes);
  return result;
}
