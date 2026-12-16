import { describe, expect, it } from "vitest";
import { createLuminanceDecoder } from "../src/lib/barcodeCamera";

/*
 * Camera scanning used to rely on the browser's BarcodeDetector, which does not
 * exist on Windows at all - the camera opened and nothing ever decoded. These
 * tests drive the replacement JavaScript decoder (ZXing) with a picture of a
 * real EAN-13, so a regression on any platform shows up here.
 */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = L.map((m) => m.replace(/[01]/g, (b) => (b === "0" ? "1" : "0")));
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

function checkDigit(twelve: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

/** 95 modules of black and white, exactly as an EAN-13 roll of bars looks. */
function ean13Modules(code: string): string {
  const digits = code.split("").map(Number);
  const parity = PARITY[digits[0]];
  let out = "101";
  for (let i = 1; i <= 6; i += 1) out += (parity[i - 1] === "L" ? L : G)[digits[i]];
  out += "01010";
  for (let i = 7; i <= 12; i += 1) out += R[digits[i]];
  return out + "101";
}

/** Paints the modules into greyscale pixels, with the quiet zone a scanner needs. */
function render(modules: string, moduleWidth = 3, quiet = 14, height = 120) {
  const width = (modules.length + quiet * 2) * moduleWidth;
  const luminances = new Uint8ClampedArray(width * height).fill(255);
  for (let y = 0; y < height; y += 1) {
    for (let m = 0; m < modules.length; m += 1) {
      if (modules[m] !== "1") continue;
      for (let x = 0; x < moduleWidth; x += 1) {
        luminances[y * width + (quiet + m) * moduleWidth + x] = 0;
      }
    }
  }
  return { luminances, width, height };
}

describe("camera barcode decoding", () => {
  const decode = createLuminanceDecoder();

  it("reads an EAN-13 off the camera frame", () => {
    const twelve = "616110012000";
    const code = twelve + checkDigit(twelve);
    const { luminances, width, height } = render(ean13Modules(code));
    expect(decode(luminances, width, height)).toBe(code);
  });

  it("reads a demo shop barcode", () => {
    const twelve = "616110012137";
    const code = twelve + checkDigit(twelve);
    const { luminances, width, height } = render(ean13Modules(code), 2);
    expect(decode(luminances, width, height)).toBe(code);
  });

  it("stays quiet on an empty frame instead of throwing", () => {
    const blank = new Uint8ClampedArray(320 * 240).fill(255);
    expect(decode(blank, 320, 240)).toBeNull();
  });

  it("gives up politely on a frame that is too small to hold a barcode", () => {
    expect(decode(new Uint8ClampedArray(4), 2, 2)).toBeNull();
  });
});
