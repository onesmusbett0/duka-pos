# Duka

A simple point of sale for one person: the owner of a small shop in Nairobi.
Selling, stock and a few simple numbers, local-first in the browser so the till
keeps working when the internet doesn't, with a small Neon-backed sync service
behind it so two tills see the same shop. The demo shop is Mwangi Mart in
Kilimani, run by Grace - walk straight into it from the first screen, or set up
your own shop in three steps.

## Running it

```bash
npm install
npm run dev      # develop
npm run build    # production build
npx vitest run   # money, VAT, scanning and printing tests
npx tsc --noEmit # typecheck
```

A note on the stack: the brief asked for Next.js, but this environment ships
React with Vite, so the screen is a Vite single-page app while the server side
is plain Vercel functions under `api/`, with shared server code in `server/`.
Both build from this one repository: `vercel.json` points Vercel at the Vite
build for the app and picks up `api/` as functions automatically.

## Where the data lives

The till is local-first. Dexie keeps products, sales, sale items, stock
movements, expenses and settings in IndexedDB, and the UI only ever talks to the
interfaces in `src/lib/repositories.ts`. That is what lets it sell with no
internet, and it is also the seam where the shared database attaches.

Behind it sits a Neon Postgres database (created through Vercel's Neon
integration) holding the same six tables plus `devices`. The schema is
`db/schema.sql`, and every synced row carries what a two-till shop needs:

- `server_seq`, one number from a shared sequence, so a till pulls "everything
  after the cursor I stored" and cannot miss a row the way a timestamp
  comparison can;
- `client_at`, which decides last-write-wins, so a till with a wrong clock
  cannot silently overwrite newer work;
- `device_id` and a `deleted` tombstone, because a removal has to travel to the
  other till and a row that never arrived looks identical otherwise.

```bash
npm run db:migrate   # apply db/schema.sql
npm run db:verify    # check the sequence, the write guard and tombstones
```

Both read `DATABASE_URL` from `.env.local`, which Vercel's integration fills in.
The API itself:

| Endpoint | What it does |
| --- | --- |
| `GET /api/health` | Reports the tables it can see and whether the environment is wired up |
| `POST /api/devices/enroll` | Trades the shop setup code for this till's own token |
| `GET /api/sync/pull?since=N` | Everything changed since cursor N, tombstones included |
| `POST /api/sync/push` | Rows this till changed while offline |
| `POST /api/photos/upload` | Issues a short-lived token for a browser-to-Blob upload |

Product photos go from the browser straight to Vercel Blob with that token, so
the picture never passes through a function; only its URL and hash travel
through the database. Each till authenticates with its own token, stored only
as a hash, so a lost phone can be revoked on its own. `DATABASE_URL`,
`SHOP_SETUP_CODE` and `BLOB_READ_WRITE_TOKEN` live in `.env.local` (git-ignored)
and in the Vercel project's environment.

The passcode is a salted SHA-256 hash from the Web Crypto API and stays on the
till: it is stripped before anything leaves the device. Because browser storage
can only be cleared by hand - a refresh, a restart or a power cut all survive -
Settings → Backup still exports the whole shop as JSON, imports it again, and
nudges gently when the last backup is over a week old. A service worker keeps
the till itself available offline, and deliberately never caches `/api/`.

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
