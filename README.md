# Duka

A simple point of sale for one person: the owner of a small shop in Nairobi.
Selling, stock and a few simple numbers, local-first in the browser so the till
keeps working when the internet doesn't, with a small Neon-backed sync service
behind it so two tills see the same shop. The demo shop is Mwangi Mart in
Kilimani, run by Grace - walk straight into it from the first screen, or set up
your own shop in three steps.

## Running it

```bash
pnpm install
pnpm dev         # develop
pnpm build       # production build
pnpm test        # money, VAT, scanning and printing tests
pnpm typecheck   # tsc --noEmit
```

pnpm is the package manager here, and `pnpm-lock.yaml` is the only lockfile.
`pnpm-workspace.yaml` holds the two settings pnpm 11 needs to install this tree:
`minimumReleaseAge` (a version less than a day old is refused, because a
compromised release is usually pulled within the hour) with `lucide-react`
excluded, since that icon set ships a new version most days and the check would
otherwise block every install right after a release; and `allowBuilds`, which
lets esbuild run the install script that puts its platform binary in place.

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
pnpm db:migrate   # apply db/schema.sql
pnpm db:verify    # check the sequence, the write guard and tombstones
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
as a hash, so a lost phone can be revoked on its own. The server's secrets -
`DATABASE_URL`, `SHOP_SETUP_CODE`, `BLOB_READ_WRITE_TOKEN` and, once payments
are connected, `PAYSTACK_SECRET_KEY` - live in `.env.local` (git-ignored) and in
the Vercel project's environment. None of them ever reaches the browser, and
`.env.example` lists what the code reads so none of it has to be remembered.

The passcode is a salted SHA-256 hash from the Web Crypto API and stays on the
till: it is stripped before anything leaves the device. Because browser storage
can only be cleared by hand - a refresh, a restart or a power cut all survive -
Settings → Backup still exports the whole shop as JSON, imports it again, and
nudges gently when the last backup is over a week old. A service worker keeps
the till itself available offline, and deliberately never caches `/api/`.

## Two tills, one shop

None of the above changes when a second counter joins. `src/lib/sync/engine.ts`
is the whole client half, and it sits behind the same repository interfaces:

- every local write stamps the row with `clientAt` and drops a note in an
  `outbox` table, keyed `table:id` so editing one product twice leaves one note;
- a removal writes a tombstone, because a row that never arrived looks exactly
  like a row that was deleted;
- syncing drains the outbox upwards, then pulls everything numbered above the
  stored cursor downwards, and pages until it has caught up;
- an incoming row is skipped when the local copy is newer. The only exception is
  joining an existing shop, which asks for the shop's data to win instead.

Settings are shared by field, not by row: the shop name, KRA PIN, VAT switch and
receipt line travel, while the printer, paper width, theme, beep and this till's
own name stay put. The passcode hash and salt are stripped before anything is
sent, so a stolen database dump cannot be attacked offline for a six-digit code.
Product photos upload straight to Blob and only their URL and hash travel; each
till then caches the picture locally, so browsing the shelves still works with no
internet. Pairing lives in Settings → Two tills, and the sidebar says whether
this till is in step, offline, or waiting to share.

**Selling the last packet on both counters** is the one case a connection cannot
settle - refusing the second sale is impossible when the till is offline. So the
count is allowed to go below zero, and reads as "1 short" rather than being
hidden by a clamp. Both sales exist in `stock_movements`, so the story is
auditable, and counting the shelf and setting the count puts the two tills back
in agreement.

Receipt numbers are derived from the highest number the shop already knows about,
including sales that arrived from the other counter, so the two tills continue
each other's sequence instead of both printing MM-1043. Two sales made while both
are offline can still share a number - nothing can prevent that without a
connection - and the sale's own id stays unique regardless.

## Taking money by M-Pesa

It is a real STK push, not a Paystack window. The till sends the phone number and
the amount it already has to `POST /api/payments/mpesa`; the shop's server -
the only place `PAYSTACK_SECRET_KEY` exists - asks Paystack to charge with
`mobile_money: { provider: "mpesa" }`, and the customer gets the ordinary prompt
on their own phone. Nothing is redirected, no popup opens, and the browser never
sees the key. The sheet opens on M-Pesa, since that is how most of a Kenyan
shop is paid.

A mobile money payment finishes on the customer's phone rather than in the
request that starts it, so the first answer only means the prompt was sent. The
till then asks `GET /api/payments/mpesa?reference=...`, which is Paystack's
verify call behind the till's own token, every four seconds for about three
minutes - Paystack's own window. A payment that is still being approved is never
treated as lost: only `success` is paid, only `failed` and `reversed` are failed,
and everything else stays open. When the answer comes back paid, the sale keeps
the M-Pesa code and the Paystack reference (`mpesa_ref`), so it can be traced in
the dashboard afterwards. Confirmation is by verify rather than a webhook, since
a counter needs the answer now and verify is the authoritative one; a webhook is
only a notification and would add a dashboard step for no immediate gain.

The amount is checked, not assumed: if Paystack recorded a different figure from
the sale total, the till refuses to finish and says so. Every attempt gets a fresh
reference, so "Send it again" is a new charge rather than a duplicate.

**A split gets its own request.** The cashier enters the cash part and the
customer's number, and only the remainder is charged by STK. The amount is
frozen when the request goes out, so nothing typed afterwards can change what
the phone approved, and the sale and its receipt record both halves with the
M-Pesa code.

With no key set the till does not pretend. The M-Pesa tile says online M-Pesa is
not set up and keeps the manual "customer paid the Till" button, which is how it
worked before. The sample shop, which is only being looked at, keeps its pretend
request so both outcomes stay demonstrable. Settings → Online payments says which
mode the server is in. Two honest details: Paystack's prompt shows Paystack's
name rather than the shop's, and the money settles into the shop's Paystack
account rather than straight to M-Pesa.

To connect it, add `PAYSTACK_SECRET_KEY` (an `sk_test_...` key first) to the
Vercel project's environment and redeploy. `PAYSTACK_EMAIL` is optional, for the
address a charge is filed under when a customer has none.

Only the secret key is read. The public key sitting next to it on Paystack's
dashboard belongs to their browser popup, and this app opens no popup: the
request goes from the server to the phone directly. A public key pasted here
would do nothing, so there is no field for it.

Test mode approves `+254 710 000 000` without asking for a PIN. Paying by card
was removed rather than half-done: the tile only asked the cashier to confirm a
card reader by hand, which is a button pretending to be an integration. Paystack
Checkout would be the route if card payments are wanted later, and that is the
one thing that would genuinely need the public key.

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
  switching where the device allows. Chrome on Windows has no detector, so the
  same dialog falls back to `@zxing/library`, imported through its deep module
  paths so only the decoders in use are bundled. Tracks always stop on close.
- **Receipts.** One `ReceiptPrinter` interface, three paths: browser print
  with 58mm/80mm `@page` styles (always available), and ESC/POS bytes over
  Web Serial, USB or Bluetooth where Chrome and Edge offer them. Safari and
  Firefox fall back to the browser dialog, and Settings says so in plain
  words. WhatsApp sharing is a `wa.me` link with a text receipt.
- **M-Pesa** is a real STK push through Paystack (`server/paystack.ts`,
  `api/payments/mpesa.ts`), waited on until the customer answers, with manual
  Till confirmation always available. The sample shop keeps the mock provider so
  the failure and timeout states can still be seen, and `src/lib/payments.ts`
  chooses between them from the server's own health answer rather than guessing.

## The shape of the code

```
src/lib/        money (shelf prices already include VAT), motion tokens,
                Dexie schema, repositories, seed shop, hardware, receipts,
                payments (M-Pesa STK through Paystack), sync
src/hooks/      the keyboard-wedge scanner listener, sync status
src/stores/     the cart, in Zustand
src/components/ shared pieces, dialogs, Sell/Products, Reports/Settings
shared/         Kenyan phone rules, used by both the till and the server
server/         Neon schema and sync, device tokens, Paystack
api/            the functions Vercel serves: sync, photos, payments
tests/          Vitest for money, VAT, barcodes, ESC/POS, sync, payments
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
