import { kes } from "./money";
import type { SaleWithItems, Settings } from "./db";

/* ------------------------------ Beep ------------------------------ */
let audio: AudioContext | null = null;
export function beep(enabled: boolean, ok = true) {
  if (!enabled) return;
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = ok ? 1244 : 330;
    gain.gain.setValueAtTime(0.06, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.12);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.13);
  } catch { /* sound is a nicety, never a blocker */ }
}

/* ---------------------------- M-Pesa ---------------------------- */
export type MpesaOutcome = "paid" | "failed" | "timeout" | "cancelled";

/** Controls a payment already in flight: leave the counter, or pretend to fail. */
export interface MpesaSignal {
  /** Demo only: settle the pretend payment this way instead of waiting. */
  force?: MpesaOutcome;
  /** Real payments only: stop waiting. The prompt may still be on their phone. */
  cancel?: boolean;
}

export interface MpesaReply {
  outcome: MpesaOutcome;
  /** The M-Pesa receipt number, once there is one. */
  code?: string;
  /** What to tell the shopkeeper, in the provider's own words where it has them. */
  message?: string;
  /** The provider's reference, so a late arrival can still be looked up. */
  reference?: string;
  /** What the provider actually took, in shillings, to check against the total. */
  amount?: number;
}

export interface MpesaProvider {
  /** True when a real payment provider decides the outcome. */
  readonly live: boolean;
  requestPayment(phone: string, amount: number, signal: MpesaSignal): Promise<MpesaReply>;
}

/**
 * Demo provider, so the sample shop still shows both outcomes. The real online
 * provider (Safaricom or Paystack) in ./payments.ts drops in behind this same
 * interface.
 */
export const mockMpesa: MpesaProvider = {
  live: false,
  requestPayment(_phone, _amount, signal) {
    return new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (signal.force) {
          clearInterval(timer);
          resolve({ outcome: signal.force });
        } else if (Date.now() - started >= 4000) {
          clearInterval(timer);
          resolve({ outcome: "paid", code: `QK${Math.floor(10000000 + Math.random() * 89999999)}` });
        }
      }, 150);
    });
  },
};

/* --------------------------- Receipts --------------------------- */
export function receiptText(sale: SaleWithItems, shop: Settings): string {
  const width = shop.paperWidth === 58 ? 32 : 42;
  const line = (left: string, right: string) =>
    left + " ".repeat(Math.max(1, width - left.length - right.length)) + right;
  const when = new Date(sale.createdAt).toLocaleString("en-KE", {
    timeZone: "Africa/Nairobi", day: "numeric", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
  const rows = [
    shop.shopName.toUpperCase(),
    shop.location,
    shop.phone,
    shop.kraPin ? `KRA PIN ${shop.kraPin}` : "",
    "-".repeat(width),
    line(`Receipt ${sale.receiptNo}`, ""),
    when,
    "-".repeat(width),
    ...sale.items.flatMap((i) => [
      i.name.slice(0, width),
      line(`  ${i.qty} x ${kes(i.price)}`, kes(i.price * i.qty)),
    ]),
    "-".repeat(width),
    line("Subtotal", kes(sale.subtotal)),
    ...(sale.discount ? [line("Discount", `-${kes(sale.discount)}`)] : []),
    ...(sale.vatIncluded ? [line("VAT included (16%)", kes(sale.vatIncluded))] : []),
    line("TOTAL", kes(sale.total)),
    line(`Paid by ${sale.payment}`, ""),
    // A split shows both halves, so the receipt adds up in the customer's hand.
    ...(sale.payment === "Split" && sale.cashPart !== undefined
      ? [line("  Cash", kes(sale.cashPart)), line("  M-Pesa", kes(sale.mpesaPart ?? 0))]
      : []),
    ...(sale.mpesaCode ? [`M-Pesa code ${sale.mpesaCode}`] : []),
    ...(sale.received ? [line("Cash received", kes(sale.received)), line("Change", kes(sale.change ?? 0))] : []),
    "-".repeat(width),
    shop.receiptMessage,
  ];
  return rows.filter((r) => r !== "").join("\n");
}

/** ESC/POS bytes for thermal printers: initialise, text, feed, cut, drawer kick. */
export function escPosBytes(text: string): Uint8Array {
  const enc = new TextEncoder();
  const parts: number[] = [0x1b, 0x40]; // ESC @ initialise
  const lines = text.split("\n");
  lines.forEach((l, i) => {
    if (i === 0) parts.push(0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01); // centre + bold for the shop name
    if (i === 1) parts.push(0x1b, 0x45, 0x00);
    if (l.startsWith("TOTAL")) parts.push(0x1b, 0x45, 0x01);
    parts.push(...enc.encode(l.replace(/[^\x20-\x7E]/g, "")), 0x0a);
    if (l.startsWith("TOTAL")) parts.push(0x1b, 0x45, 0x00);
    if (i === 2) parts.push(0x1b, 0x61, 0x00); // back to left
  });
  parts.push(0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00); // feed and cut
  parts.push(0x1b, 0x70, 0x00, 0x19, 0xfa); // cash drawer pulse
  return new Uint8Array(parts);
}

export interface ReceiptPrinter {
  readonly name: string;
  print(sale: SaleWithItems, shop: Settings): Promise<void>;
}

/** The receipt's type metrics live in CSS; read them back so maths stays honest. */
function printMetrics() {
  const style = getComputedStyle(document.documentElement);
  return {
    fontPx: parseFloat(style.getPropertyValue("--receipt-font")) || 10.5,
    lineHeight: parseFloat(style.getPropertyValue("--receipt-line")) || 1.45,
    padMm: parseFloat(style.getPropertyValue("--receipt-pad")) || 3,
  };
}

/** Paper-width rules for the print page box, rewritten whenever paper changes. */
let paperStyle: HTMLStyleElement | null = null;
function applyPaper(paper: 58 | 80, lines: number) {
  document.documentElement.dataset.paper = String(paper);

  // Chrome treats `size: 80mm auto` as invalid and falls back to A4, so the page
  // height is worked out from the number of lines the receipt will print. Four
  // millimetres of slack stops a rounding error spilling onto a second page.
  const { fontPx, lineHeight, padMm } = printMetrics();
  const textMm = (lines * fontPx * lineHeight) / (96 / 25.4);
  const heightMm = Math.ceil(textMm + padMm * 2 + 4);

  if (!paperStyle) {
    paperStyle = document.createElement("style");
    paperStyle.id = "print-paper";
  }
  paperStyle.textContent = `@media print { @page { size: ${paper}mm ${heightMm}mm; margin: 0; } }`;
  if (!paperStyle.isConnected) document.head.appendChild(paperStyle);
}

/** The print-only receipt: created on first use, and kept out of the app's tree so
 *  that printing can hide the app outright instead of leaving its layout in place. */
function receiptElement(): HTMLElement {
  let el = document.getElementById("print-receipt");
  if (!el) {
    el = document.createElement("pre");
    el.id = "print-receipt";
    el.setAttribute("aria-hidden", "true");
  }
  if (el.parentElement !== document.body) document.body.appendChild(el);
  return el;
}

/** Always available, in every browser. Renders the print-only receipt, then window.print(). */
export const browserPrinter: ReceiptPrinter = {
  name: "Browser print",
  async print(sale, shop) {
    const text = receiptText(sale, shop);
    receiptElement().textContent = text;
    // The driver follows the page box, so a 58mm roll must be asked for by name.
    applyPaper(shop.paperWidth, text.split("\n").length);
    window.print();
  },
};

type AnyNavigator = Navigator & {
  usb?: { requestDevice: (o: unknown) => Promise<USBDeviceLike> };
  serial?: { requestPort: () => Promise<SerialPortLike> };
  bluetooth?: { requestDevice: (o: unknown) => Promise<{ name?: string }> };
};
interface USBDeviceLike { productName?: string; open(): Promise<void> }
interface SerialPortLike { open(o: { baudRate: number }): Promise<void>; writable: WritableStream<Uint8Array> | null }

export const hardwareSupport = () => {
  const nav = navigator as AnyNavigator;
  return {
    camera: Boolean(navigator.mediaDevices?.getUserMedia),
    // BarcodeDetector only exists on Android, ChromeOS and macOS, so the camera
    // dialog falls back to ZXing in JavaScript. Any camera can therefore read a
    // code; there is no browser left where picture-taking and decoding diverge.
    barcodeDecoding: true,
    usb: Boolean(nav.usb),
    serial: Boolean(nav.serial),
    bluetooth: Boolean(nav.bluetooth),
  };
};

let serialPort: SerialPortLike | null = null;

/** Chrome / Edge only. Callers feature-detect first and fall back to browser print. */
export async function connectPrinter(kind: "usb" | "serial" | "bluetooth"): Promise<string> {
  const nav = navigator as AnyNavigator;
  if (kind === "usb" && nav.usb) {
    const device = await nav.usb.requestDevice({ filters: [{ classCode: 7 }] });
    await device.open();
    return device.productName || "USB thermal printer";
  }
  if (kind === "serial" && nav.serial) {
    serialPort = await nav.serial.requestPort();
    await serialPort.open({ baudRate: 9600 });
    return "Serial thermal printer";
  }
  if (kind === "bluetooth" && nav.bluetooth) {
    const device = await nav.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [0xffe0] });
    return device.name || "Bluetooth thermal printer";
  }
  throw new Error("Direct printing works in Chrome or Edge.");
}

export const directPrinter: ReceiptPrinter = {
  name: "Direct (ESC/POS)",
  async print(sale, shop) {
    const bytes = escPosBytes(receiptText(sale, shop));
    if (serialPort?.writable) {
      const writer = serialPort.writable.getWriter();
      // Chunk the write so Bluetooth and serial buffers don't overflow.
      for (let i = 0; i < bytes.length; i += 180) await writer.write(bytes.slice(i, i + 180));
      writer.releaseLock();
      return;
    }
    // No live direct connection - the browser dialog always works.
    await browserPrinter.print(sale, shop);
  },
};

export function whatsAppLink(sale: SaleWithItems, shop: Settings, phone = ""): string {
  const digits = phone.replace(/\D/g, "").replace(/^0/, "254");
  return `https://wa.me/${digits}?text=${encodeURIComponent(receiptText(sale, shop))}`;
}

/* ------------------------ Product photos ------------------------ */
/** Square-crop, resize to 600px and squeeze to WebP, under about 80 KB. */
export async function compressPhoto(file: File | Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const size = Math.min(600, side);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  let quality = 0.85;
  let blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/webp", quality));
  while (blob.size > 80 * 1024 && quality > 0.4) {
    quality -= 0.12;
    blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/webp", quality));
  }
  return blob;
}
