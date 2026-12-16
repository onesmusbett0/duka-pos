// Deep imports, not the package barrel: the barrel re-exports all sixty-odd
// formats and rollup cannot shake them out, which doubled the download.
import BarcodeFormat from "@zxing/library/esm/core/BarcodeFormat";
import BinaryBitmap from "@zxing/library/esm/core/BinaryBitmap";
import DecodeHintType from "@zxing/library/esm/core/DecodeHintType";
import RGBLuminanceSource from "@zxing/library/esm/core/RGBLuminanceSource";
import HybridBinarizer from "@zxing/library/esm/core/common/HybridBinarizer";
import type Reader from "@zxing/library/esm/core/Reader";
import Code128Reader from "@zxing/library/esm/core/oned/Code128Reader";
import MultiFormatUPCEANReader from "@zxing/library/esm/core/oned/MultiFormatUPCEANReader";
import QRCodeReader from "@zxing/library/esm/core/qrcode/QRCodeReader";

/*
 * Reading a barcode from a camera, without trusting the browser.
 *
 * Chrome only ships the BarcodeDetector API on Android, ChromeOS and macOS. On
 * Windows it is missing entirely, so Chrome and Edge open the camera happily and
 * then decode nothing at all. ZXing does the same work in plain JavaScript, which
 * is slower but works everywhere - including a phone camera shared through Phone
 * Link. Where the native detector exists we still use it, because it is quicker.
 */

type NativeDetector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };

/** Returns the scanned text, or null when this frame simply holds no barcode. */
export type FrameDecoder = (video: HTMLVideoElement) => Promise<string | null>;

/** Reads one already-fetched frame of greyscale pixels. */
export type LuminanceDecoder = (luminances: Uint8ClampedArray, width: number, height: number) => string | null;

/** The formats a shop actually meets on a shelf. */
const FORMATS = [
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.CODE_128,
  BarcodeFormat.QR_CODE,
];

/** Decoding cost is per pixel, so a wide frame is scaled down first. */
const MAX_WIDTH = 800;

function nativeConstructor(): (new (options: { formats: string[] }) => NativeDetector) | null {
  const ctor = (window as unknown as { BarcodeDetector?: new (options: { formats: string[] }) => NativeDetector }).BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

export function createFrameDecoder(): FrameDecoder | null {
  const ctor = nativeConstructor();
  if (ctor) {
    try {
      const detector = new ctor({ formats: ["ean_13", "ean_8", "upc_a", "code_128", "qr_code"] });
      return async (video) => {
        try {
          const found = await detector.detect(video);
          return found[0]?.rawValue?.trim() || null;
        } catch {
          return null; // a blurry frame is normal
        }
      };
    } catch {
      /* the API says it is here but refuses our formats; fall through to ZXing */
    }
  }
  return softwareDecoder();
}

/** ZXing over a canvas copy of the current video frame. */
function softwareDecoder(): FrameDecoder {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const decode = createLuminanceDecoder();

  return async (video) => {
    if (!ctx || !video.videoWidth || !video.videoHeight) return null;

    const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    ctx.drawImage(video, 0, 0, width, height);
    return decode(toLuminance(ctx.getImageData(0, 0, width, height)), width, height);
  };
}

/** The JavaScript decoder on its own, so it can be exercised without a camera. */
export function createLuminanceDecoder(): LuminanceDecoder {
  const hints = new Map<DecodeHintType, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, FORMATS],
    [DecodeHintType.TRY_HARDER, true],
  ]);
  // Only the readers a shop shelf actually needs: the UPC/EAN family, Code 128
  // and QR. Pulling in ZXing's all-formats reader doubled the app's download for
  // symbologies no grocery pack carries.
  const readers: Reader[] = [
    new MultiFormatUPCEANReader(hints as Map<DecodeHintType, never>),
    new Code128Reader(),
    new QRCodeReader(),
  ];

  return (luminances, width, height) => {
    if (!width || !height || luminances.length < width * height) return null;
    const source = new RGBLuminanceSource(luminances, width, height);
    const bitmap = new BinaryBitmap(new HybridBinarizer(source));
    for (const reader of readers) {
      try {
        const text = reader.decode(bitmap, hints).getText().trim();
        if (text) return text;
      } catch {
        /* this reader saw nothing in the frame; the next one may */
      }
    }
    return null;
  };
}

/** Green-weighted grey, one byte per pixel, which is what ZXing wants. */
function toLuminance(frame: ImageData): Uint8ClampedArray {
  const { data } = frame;
  const out = new Uint8ClampedArray(frame.width * frame.height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return out;
}
