# Duka

A simple point of sale for one person: the owner of a small shop in Nairobi.
Selling, stock and a few simple numbers, in a browser, with nothing on a
server. The demo shop is Mwangi Mart in Kilimani, run by Grace - walk
straight into it from the first screen, or set up your own shop in three
steps.

## Running it

```bash
npm install
npm run dev      # develop
npm run build    # production build
npx vitest run   # money, VAT, scanning and printing tests
npx tsc --noEmit # typecheck
```

A note on the stack: the brief asked for Next.js, but this environment ships
React with Vite, so Duka is a Vite single-page app instead. That costs
nothing here - every API the app uses (IndexedDB, camera, USB, Bluetooth) is
a browser API, and there was never going to be a server. Moving to Next.js
later would mean client components and the same `lib/` unchanged.

## Where the data lives

There is no database and no auth service. Dexie stores products, sales, sale
items, stock movements, expenses and settings in IndexedDB, and the UI only
ever talks to the interfaces in `src/lib/repositories.ts`, so a real backend
can replace the Dexie implementation without touching a screen. The passcode
is a salted SHA-256 hash from the Web Crypto API. Because browser storage
can be cleared, Settings → Backup exports the whole shop as JSON, imports it
again, and nudges gently when the last backup is over a week old. A service
worker keeps the till itself available offline.

## Hardware

- **Barcode scanners.** Most scanners are keyboards in disguise, so
  `src/hooks/useBarcodeScanner.ts` listens globally and recognises one by
  speed: eight or more characters with under 35ms between keys, ending in
  Enter. It works when the search field isn't focused, and it puts any field
  it typed into back the way it found it. Pair a Bluetooth scanner like a
  keyboard, or set a USB one to HID mode, then try Settings → Hardware →
  "Test your scanner", which shows what arrived, how fast, and what it meant.
- **Camera.** `getUserMedia` plus the native `BarcodeDetector`, feature-
  detected, decoding every 130ms with 1.5s de-duplication, torch and camera
  switching where the device allows. Browsers without the detector get a
  plain explanation and manual entry rather than a dead button; the ZXing
  polyfill can slot in behind the same dialog. Tracks always stop on close.
- **Receipts.** One `ReceiptPrinter` interface, three paths: browser print
  with 58mm/80mm `@page` styles (always available), and ESC/POS bytes over
  Web Serial, USB or Bluetooth where Chrome and Edge offer them. Safari and
  Firefox fall back to the browser dialog, and Settings says so in plain
  words. WhatsApp sharing is a `wa.me` link with a text receipt.
- **M-Pesa** is a mock behind `MpesaProvider`: success after four seconds,
  with buttons to simulate failure and timeout, plus manual Till
  confirmation. Daraja drops in behind the same interface.

## The shape of the code

```
src/lib/        money (shelf prices already include VAT), motion tokens,
                Dexie schema, repositories, seed shop, hardware + M-Pesa
src/hooks/      the keyboard-wedge scanner listener
src/stores/     the cart, in Zustand
src/components/ shared pieces, dialogs, Sell/Products, Reports/Settings
tests/          Vitest for money, VAT, barcode formats, ESC/POS, seed data
```

## Audit against the brief

Chivo everywhere with Chivo Mono reserved for receipts and barcodes, tabular
figures for money, and "KES 1,250" formatting. The colour tokens are the
exact ones specified, in a properly designed dark mode too; there's no
gradient, glass, purple or blue anywhere, no stat-card dashboard, no
uppercase eyebrows, and the product drawer asks for three things before a
"More details" link. Animation uses one easing curve, stays inside 300ms, and
respects reduced motion. The layout is designed at 1440×900 with a 240px
sidebar, collapses to icons, and puts scanning in the middle of the phone's
bottom bar.

Deliberate gaps, so they're not mistaken for oversights: Next.js (see above),
the camera polyfill, Radix/shadcn (the dialogs are hand-built to the same
design), PDF download beyond the print dialog, and Playwright. The seed
covers four weeks of sales rather than one, because the Month report needed
something honest to draw.
