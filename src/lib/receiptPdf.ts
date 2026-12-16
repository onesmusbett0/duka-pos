/*
 * A receipt as a PDF file, with the page cut to the roll.
 *
 * The browser's print dialog takes its paper size from the printer driver, and
 * drivers only offer standard sheets: Microsoft Print to PDF knows Letter and A4
 * but not 80mm, so a receipt printed to it lands small in the middle of a big
 * page. Writing the PDF here instead makes the page exactly as wide as the paper
 * the shop really uses, whatever printer is installed.
 *
 * No PDF library is involved. A receipt is plain monospace text, and every PDF
 * reader ships Courier as one of its fourteen standard fonts, so a few hundred
 * bytes of PDF syntax is all it takes.
 */
import type { SaleWithItems, Settings } from "./db";
import { receiptText } from "./hardware";

const PT_PER_MM = 72 / 25.4;
/** Courier is 0.6 em wide per character, in every reader. */
const COURIER_ADVANCE = 0.6;
const LINE_HEIGHT = 1.45;

interface Roll {
  widthMm: number;
  /** What the print head can reach: 72mm of an 80mm roll, 48mm of a 58mm one. */
  printableMm: number;
  padMm: number;
  columns: number;
}

const ROLLS: Record<58 | 80, Roll> = {
  80: { widthMm: 80, printableMm: 72, padMm: 4, columns: 42 },
  58: { widthMm: 58, printableMm: 48, padMm: 5, columns: 32 },
};

const rollFor = (shop: Settings): Roll => ROLLS[shop.paperWidth === 58 ? 58 : 80];

/** Text strings in a PDF are Latin-1, with three characters that need a backslash. */
function pdfString(text: string) {
  return text.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, "?");
}

/** Every byte written here is ASCII, so one character is one byte. */
function asciiBytes(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

/** A single-page PDF whose page is the width of the roll. */
export function receiptPdf(sale: SaleWithItems, shop: Settings): Uint8Array {
  const roll = rollFor(shop);
  const lines = receiptText(sale, shop).split("\n");

  // The type size is whatever makes the column count fill the printable width,
  // so a 42-column receipt and a 32-column one both end up flush with the edge.
  // Rounded down, never up: the page box is the paper, and text may not poke past it.
  const size = Math.floor(((roll.printableMm * PT_PER_MM) / (roll.columns * COURIER_ADVANCE)) * 100) / 100;
  const leading = size * LINE_HEIGHT;
  const pad = roll.padMm * PT_PER_MM;
  const width = roll.widthMm * PT_PER_MM;
  // Two millimetres of slack at the foot, the same as the print stylesheet leaves.
  const height = pad * 2 + lines.length * leading + 2 * PT_PER_MM;

  const stream = [
    "BT",
    `/F1 ${size.toFixed(2)} Tf`,
    ...lines.map((line, i) => {
      const top = height - pad - i * leading;
      // Centre the glyphs in their line box instead of hanging them off the top.
      const baseline = top - (leading - size) / 2 - size * 0.75;
      return `1 0 0 1 ${pad.toFixed(2)} ${baseline.toFixed(2)} Tm (${pdfString(line)}) Tj`;
    }),
    "ET",
  ].join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width.toFixed(2)} ${height.toFixed(2)}] ` +
      "/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
  ];

  // The cross-reference table lists the byte offset each object starts at.
  const header = "%PDF-1.4\n";
  let body = "";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(header.length + body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });

  let file = `${header}${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) file += `${String(offset).padStart(10, "0")} 00000 n \n`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${header.length + body.length}\n%%EOF\n`;

  return asciiBytes(file);
}

/** Hands the receipt to the browser as a download, named after the sale. */
export function downloadReceiptPdf(sale: SaleWithItems, shop: Settings) {
  const bytes = new Uint8Array([...receiptPdf(sale, shop)]);
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${shop.shopName} ${sale.receiptNo}.pdf`.replace(/[\\/:*?"<>|]/g, "-");
  link.click();
  // The download has started by now, so the blob can be released.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
