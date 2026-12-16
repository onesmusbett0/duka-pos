import { useEffect, useRef } from "react";

export interface ScanEvent {
  code: string;
  /** Average gap between keys, in milliseconds. Scanners are very fast. */
  avgGapMs: number;
  format: string;
}

export function guessFormat(code: string): string {
  if (/^\d{13}$/.test(code)) return "EAN-13";
  if (/^\d{12}$/.test(code)) return "UPC-A";
  if (/^\d{8}$/.test(code)) return "EAN-8";
  if (/^https?:/i.test(code)) return "QR";
  return "Code 128";
}

/**
 * Most shop scanners are keyboards in disguise (USB or Bluetooth HID): they
 * type the whole code, then press Enter. A person can't type 8+ characters
 * with under 35ms between keys, so speed is how we tell them apart. The
 * listener never steals focus - if Grace is typing a discount slowly, it
 * simply stays out of the way - and the Sell screen doesn't need its search
 * field focused for a scan to land.
 */
export function useBarcodeScanner(
  onScan: (scan: ScanEvent) => void,
  options: { enabled?: boolean; prefix?: string; suffix?: string } = {},
) {
  const handler = useRef(onScan);
  handler.current = onScan;
  const { enabled = true, prefix = "", suffix = "" } = options;

  useEffect(() => {
    if (!enabled) return;
    let buffer = "";
    let lastAt = 0;
    let gaps: number[] = [];
    let field: HTMLInputElement | HTMLTextAreaElement | null = null;
    let fieldBefore = "";

    const onKey = (e: KeyboardEvent) => {
      const now = performance.now();
      const gap = now - lastAt;
      lastAt = now;

      if (e.key === "Enter" || e.key === "Tab") {
        const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 999;
        let code = buffer;
        if (prefix && code.startsWith(prefix)) code = code.slice(prefix.length);
        if (suffix && code.endsWith(suffix)) code = code.slice(0, -suffix.length);
        if (code.length >= 8 && avg < 35) {
          e.preventDefault();
          e.stopPropagation();
          // The wedge typed into whatever had focus. Put that field back the
          // way she left it, so a scan never scribbles over a discount.
          if (field && field.value !== fieldBefore) {
            const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, fieldBefore);
            field.dispatchEvent(new Event("input", { bubbles: true }));
          }
          handler.current({ code, avgGapMs: Math.round(avg), format: guessFormat(code) });
        }
        buffer = "";
        gaps = [];
        field = null;
        return;
      }
      if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
      // A slow keystroke means a person is typing. Start over.
      if (gap > 60 && buffer) { buffer = ""; gaps = []; field = null; }
      if (!buffer && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        field = e.target;
        fieldBefore = field.value;
      }
      if (buffer) gaps.push(gap);
      buffer += e.key;
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, prefix, suffix]);
}
