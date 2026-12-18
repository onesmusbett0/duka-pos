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
| `POST /api/devices/enroll` | Trades the shop setup code for this till's token and unique receipt code |
| `POST /api/recovery/verify` | Checks the shop setup code so a locked-out owner can reset this till's passcode |
| `GET /api/sync/pull?since=N` | Everything changed since cursor N, tombstones included, plus this till's receipt code |
| `POST /api/sync/push` | Rows this till changed while offline |
| `POST /api/photos/upload` | Issues a short-lived token for a browser-to-Blob upload |
| `POST /api/payments/mpesa` | Starts a Safaricom Daraja STK push to the shop's Till |
| `GET /api/payments/mpesa?reference=...` | Asks the provider how that payment ended up |
| `GET/POST/DELETE /api/payments/daraja` | Reads, saves, tests or removes the shop's Daraja keys |
| `POST /api/payments/daraja/callback` | Safaricom's public callback for a finished STK prompt |

Product photos go from the browser straight to Vercel Blob with that token, so
the picture never passes through a function; only its URL and hash travel
through the database. Each till authenticates with its own token, stored only
as a hash, so a lost phone can be revoked on its own. The server's secrets -
`DATABASE_URL`, `SHOP_SETUP_CODE`, `BLOB_READ_WRITE_TOKEN` and `DARAJA_CREDENTIALS_KEY` -
live in `.env.local` (git-ignored) and in the Vercel project's environment. None of them ever reaches the browser, and
`.env.example` lists what the code reads so none of it has to be remembered.

The passcode is a salted SHA-256 hash from the Web Crypto API and stays on the
till: it is stripped before anything leaves the device, including sync and
backup files. If the owner forgets it, the lock screen's "Forgot your
passcode?" flow can reset it after checking the shop's setup code online
(`POST /api/recovery/verify`); the shop's data stays put. Without that code or
a connection, clearing browser storage and restoring a backup is the fallback,
and a restore keeps the till's current lock rather than any old passcode from
the file. Because browser storage can only be cleared by hand - a refresh, a
restart or a power cut all survive - Settings → Backup still exports the whole
shop as JSON, imports it again, and nudges gently when the last backup is over
a week old. A service worker keeps the till itself available offline, and
deliberately never caches `/api/`.

The passcode is only an application screen lock. Local IndexedDB records are
not encrypted at rest, so someone with access to this browser profile may be
able to read the shop data and attempt offline guesses against the six-digit
passcode hash. A fresh page load always asks for the passcode; the app does not
trust a stored “unlocked” flag. Protect the device/browser profile and keep
regular backups.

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
sent to the shared database. They remain in local IndexedDB and are not a
protection against someone who obtains a copy of this till's browser data.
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

Each paired till receives its own server-assigned receipt code. Receipt numbers
include that code (for example `MM-A-1043` and `MM-B-1043`), so both tills can
keep selling offline without issuing the same receipt number. The numeric part
continues from the highest sale number that till knows about. Receipts already
issued before this change keep their original numbers.

## Taking money by M-Pesa

One provider lives behind `POST /api/payments/mpesa`: Safaricom Daraja, which
pays straight into the shop's own Till and shows the shop's registered business
name. With no Daraja keys saved, the M-Pesa tile keeps the manual "customer
paid the Till" button. It is a real STK push, not a hosted payment window: the
till sends the phone number and the amount it already has, the server asks
Safaricom, and the customer gets the ordinary prompt on their own phone.
Nothing is redirected, no popup opens, and the browser never sees a secret. The
sheet opens on M-Pesa, since that is how most of a Kenyan shop is paid. The
sample shop, which is only being looked at, keeps its pretend request so both
outcomes stay demonstrable.

### Safaricom Daraja, straight to the Till

The flow is `server/daraja.ts`:

- `GET https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials`
  (or `https://sandbox.safaricom.co.ke` for Sandbox) trades the shop's Consumer
  Key and Secret for an access token. Tokens are cached in memory until shortly
  before they expire.
- `POST /mpesa/stkpush/v1/processrequest` sends the prompt with
  `TransactionType: CustomerBuyGoodsOnline` (Buy Goods / Till), the shop's Store
  / Head Office shortcode as `BusinessShortCode`, the Till number customers pay
  as `PartyB`, the customer's phone as `PartyA` and `PhoneNumber`, a
  whole-shilling `Amount`, a public HTTPS `CallBackURL`, a fresh `DK...`
  reference as `AccountReference` (12 characters, Safaricom's limit), and
  `Password = base64(BusinessShortCode + Passkey + Timestamp)` with the
  timestamp in Nairobi time. For Sandbox, Safaricom's shared test shortcode
  `174379` is used for both numbers along with its public test passkey, so a
  shop testing only needs its Consumer Key and Secret. For Live, the Store /
  Head Office shortcode and the Till number are usually different numbers; both
  come from the Safaricom go-live details.
- Every attempt is written to `mpesa_charges` before the prompt goes out. The
  row holds the reference, phone, amount, Store shortcode and Till number,
  request timestamp and later Safaricom's `CheckoutRequestID`. The till polls
  `GET /api/payments/mpesa?reference=...`, which checks the row and, while it
  is still pending, asks `POST /mpesa/stkpushquery/v1/query` using the same
  timestamp, password and `CheckoutRequestID`. "Being processed" stays pending;
  only `ResultCode: "0"` is paid, and a real failure code is failed.
- Safaricom calls `POST /api/payments/daraja/callback` when the customer
  answers. That public endpoint has no till token, so it only touches a row
  whose unguessable `CheckoutRequestID` it matches. A success must also carry an
  M-Pesa receipt number, the same amount the till asked for, and (when given)
  the same phone. A different amount or phone is recorded as failed rather than
  quietly counted as paid. The callback supplies the M-Pesa receipt number; the
  till's own sale keeps it as `mpesa_code` and stores the `DK...` reference in
  `mpesa_ref`. Unknown or malformed callbacks are acknowledged and ignored so
  Safaricom does not retry them forever.

**Where the keys live.** The shop types its Consumer Key, Consumer Secret,
Passkey, Store / Head Office shortcode, Till number and Sandbox/Live choice
either in the optional M-Pesa step of onboarding or later in Settings -> Online
payments. In Sandbox the shared test shortcode and passkey are filled in for
the shop. The browser sends the values once over HTTPS, directly to the server, and never stores them in localStorage,
IndexedDB, settings, sync or a backup file. The server seals each secret with
AES-256-GCM (`server/secrets.ts`) using `DARAJA_CREDENTIALS_KEY` (32 random
bytes, base64) from the deployment's environment and stores the sealed text in
`payment_credentials`, a table that is deliberately not part of sync. A database
dump alone therefore does not reveal a usable key, and a stolen master key
without the database reveals nothing either. No API ever returns a key: `GET
/api/payments/daraja` returns only whether keys exist, the mode, the Till
number and when they were last changed; `/api/health` returns only booleans.
Changing the keys in Settings replaces the row; removing them deletes it and
the shop confirms M-Pesa by hand again.

**Who may change them.** A paired till proves itself with its device token.
Onboarding happens before pairing, so it sends the shop's setup code in an
`x-shop-setup-code` header instead; `server/auth.ts` checks that with the same
constant-time comparison as enrolment. Either credential can read the status,
save, test or remove keys; nothing else can. In Settings -> Online payments,
saving with the setup code on an unpaired till also pairs that till with the
shop in the same step.

**Setting it up.** Create an app in the Safaricom Daraja developer portal with
Lipa na M-Pesa Online, note its Consumer Key, Consumer Secret, Passkey, Store /
Head Office shortcode and Till number, start in Sandbox, then apply for go-live
for real payments. Generate
`DARAJA_CREDENTIALS_KEY` with the one-line command in `.env.example`, add it to
the Vercel project's environment (and `.env.local` for local scripts), run
`pnpm db:migrate`, and deploy. Enter the keys at onboarding or in Settings ->
Online payments. "Test with Safaricom" only checks the Consumer Key and Secret
against OAuth; the Till and Passkey are proven by the first real prompt, so
testing never sends a charge. Leave `DARAJA_CALLBACK_URL` unset unless a custom
callback URL is needed; it defaults to
`https://<deployment>/api/payments/daraja/callback`. Rotating
`DARAJA_CREDENTIALS_KEY` locks any saved keys until they are entered again.

The amount is checked, not assumed: if Safaricom recorded a different figure
from the sale total, the till refuses to finish and says so. Every attempt gets
a fresh reference, so "Send it again" is a new charge rather than a duplicate.

**A split gets its own request.** The cashier enters the cash part and the
customer's number, and only the remainder is charged by STK. The amount is
frozen when the request goes out, so nothing typed afterwards can change what
the phone approved, and the sale and its receipt record both halves with the
M-Pesa code.

With no Daraja keys saved the till does not pretend. The M-Pesa tile says online
M-Pesa is not set up and keeps the manual "customer paid the Till" button, which
is how it worked before. The sample shop, which is only being looked at, keeps
its pretend request so both outcomes stay demonstrable. Settings -> Online
payments says whether Safaricom is connected and in which mode.

Paying by card was removed rather than half-done: the tile only asked the
cashier to confirm a card reader by hand, which is a button pretending to be an
integration.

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
  words.
- **M-Pesa** is a real STK push straight to the customer's phone: Safaricom
  Daraja to the shop's Till when keys are saved (`server/daraja.ts`,
  `api/payments/daraja/`) through `api/payments/mpesa.ts`. The till waits until
  the customer answers, with manual Till confirmation always available. The
  sample shop keeps the mock provider so the failure and timeout states can
  still be seen, and `src/lib/payments.ts` reads the server's own health answer
  rather than guessing.

## The shape of the code

```
src/lib/        money (shelf prices already include VAT), motion tokens,
                Dexie schema, repositories, seed shop, hardware, receipts,
                payments (M-Pesa flow), darajaKeys (key entry API), sync
src/hooks/      the keyboard-wedge scanner listener, sync status
src/stores/     the cart, in Zustand
src/components/ shared pieces, dialogs, Sell/Products, Reports/Settings
shared/         Kenyan phone rules, used by both the till and the server
server/         Neon schema and sync, device tokens, Daraja, secrets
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
