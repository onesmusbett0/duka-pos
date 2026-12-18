import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Banknote, Camera, Check, ChevronDown, Download, Flashlight, ImagePlus,
  Printer, RefreshCw, ScanLine, Search, Smartphone, Split, X,
} from "lucide-react";
import { backdropMotion, dialogMotion, drawerMotion, EASE } from "../lib/motion";
import { cartTotals, kes, marginPercent } from "../lib/money";
import { uid, type Category, type PaymentMethod, type Product, type SaleWithItems } from "../lib/db";
import { salesRepo, productsRepo } from "../lib/repositories";
import { beep, compressPhoto, directPrinter, mockMpesa, receiptText, type MpesaSignal } from "../lib/hardware";
import { checkMpesaPayment, isDemoTill, onlineMpesa, shopPayments } from "../lib/payments";
import { formatPhone, isKenyanPhone, normalizePhone } from "../../shared/phone";
import { getState, isPaired } from "../lib/sync/engine";
import { downloadReceiptPdf } from "../lib/receiptPdf";
import { formatReceiptNo, nextReceiptValue } from "../lib/receipts";
import { useBarcodeScanner } from "../hooks/useBarcodeScanner";
import { createFrameDecoder } from "../lib/barcodeCamera";
import { uploadPhoto } from "../lib/sync/photo";
import { searchProductImages, type ProductImageOption } from "../lib/productImages";
import { useCart } from "../stores/cart";
import {
  AnimatedMoney, Primary, Secondary, Thumb, Toggle, hintCls, inputCls, labelCls,
  type AppCtx, type CameraState, type DrawerState,
} from "./shared";

export function Modal({ children, onClose, wide = false, label }: { children: ReactNode; onClose: () => void; wide?: boolean; label: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={label}>
      <motion.button aria-label="Close" {...backdropMotion} onClick={onClose} className="absolute inset-0 bg-black/35" />
      <motion.div
        {...dialogMotion}
        className={`relative max-h-[94dvh] w-full overflow-y-auto rounded-t-2xl bg-paper shadow-[var(--shadow-floating)] sm:rounded-2xl ${wide ? "sm:max-w-[760px]" : "sm:max-w-[600px]"}`}
      >
        {children}
      </motion.div>
    </div>
  );
}

/* ============================== Payment ============================== */

export function PaymentDialog({ ctx, onClose }: { ctx: AppCtx; onClose: () => void }) {
  const cart = useCart();
  const [snapshot] = useState(() => ({ lines: cart.lines, discount: cart.discount }));
  const [method, setMethod] = useState<"Cash" | "M-Pesa" | "Split">("M-Pesa");
  const [received, setReceived] = useState("");
  const [phone, setPhone] = useState("");
  const [cashPart, setCashPart] = useState("");
  const [mpesa, setMpesa] = useState<"idle" | "waiting" | "failed" | "timeout">("idle");
  const [note, setNote] = useState("");
  const [reference, setReference] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // How this shop can take M-Pesa: online (Safaricom Daraja), the demo, or nothing at all.
  const [payments, setPayments] = useState<"checking" | "live" | "demo" | "off" | "offline" | "unpaired">("checking");
  const [sale, setSale] = useState<SaleWithItems | null>(null);
  const [busy, setBusy] = useState(false);
  const signal = useRef<MpesaSignal>({});

  const lines = useMemo(
    () => snapshot.lines.flatMap((l) => {
      const p = ctx.products.find((x) => x.id === l.productId);
      return p ? [{ product: p, qty: l.qty }] : [];
    }),
    [snapshot, ctx.products],
  );
  const totals = cartTotals(lines.map((l) => ({ price: l.product.price, qty: l.qty, vat: l.product.vat })), snapshot.discount, ctx.settings.vatEnabled);
  const receivedNum = Number(received) || 0;
  const change = Math.max(0, receivedNum - totals.total);
  const phoneOk = isKenyanPhone(phone);
  const cleanPhone = normalizePhone(phone) ?? undefined;
  const canSend = payments === "live" || payments === "demo";
  const mpesaProvider = payments === "live" ? onlineMpesa : mockMpesa;

  // A split charges only what the cash leaves behind. The amount is frozen at
  // the moment the request goes out, so nothing typed afterwards can change
  // what the customer actually approved.
  const cashGiven = Math.max(0, Number(cashPart) || 0);
  const splitRemainder = Math.max(0, totals.total - cashGiven);
  const mpesaAmount = method === "Split" ? splitRemainder : totals.total;
  const splitValid = method !== "Split" || (cashGiven > 0 && splitRemainder > 0);
  const charged = useRef({ amount: 0, cash: 0 });

  // Once the sheet closes, stop waiting: no poll should outlive the sale.
  useEffect(() => () => { signal.current.cancel = true; }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [shop, paired] = await Promise.all([shopPayments(), isPaired()]);
      if (!alive) return;
      if (!shop.configured) {
        // The demo sample has a number ready to go; a real shop must type the
        // customer's own, because a prefilled one could belong to a stranger.
        if (isDemoTill()) { setPayments("demo"); setPhone((current) => current || "0712 345 678"); }
        else setPayments(shop.reachable ? "off" : "offline");
      } else if (!paired) setPayments("unpaired");
      else setPayments("live");
    })();
    return () => { alive = false; };
  }, []);

  async function finish(payment: PaymentMethod, extra: Partial<SaleWithItems> = {}) {
    if (busy) return;
    setBusy(true);
    const syncState = await getState();
    // The shared numeric sequence follows sales already known to this till;
    // the server-assigned till code keeps offline receipts distinct.
    const receiptValue = nextReceiptValue(ctx.sales, ctx.settings.receiptCounter);
    const created = await salesRepo.create(
      {
        id: uid(),
        receiptNo: formatReceiptNo(receiptValue, syncState?.receiptCode),
        createdAt: Date.now(),
        subtotal: totals.subtotal, discount: totals.discount, vatIncluded: totals.vatIncluded, total: totals.total,
        payment, ...extra,
      },
      lines.map((l) => ({
        productId: l.product.id, name: l.product.name, price: l.product.price, cost: l.product.cost, qty: l.qty, vat: l.product.vat,
      })),
    );
    await ctx.saveSettings({ receiptCounter: receiptValue + 1 });
    cart.clear();
    await ctx.refresh();
    setSale(created);
    setBusy(false);
    if (ctx.settings.autoPrint) setTimeout(() => directPrinter.print(created, ctx.settings), 500);
  }

  /** A payment that claims to have succeeded must have taken the right money. */
  function amountNote(paid: number | undefined, expected: number): string | null {
    if (paid === undefined || Math.abs(paid - expected) <= 0.01) return null;
    return `Safaricom M-Pesa recorded ${kes(paid)} for this payment, but ${kes(expected)} was asked for. Check the Safaricom M-Pesa statement before finishing this one by hand.`;
  }

  /** Records the sale once the money is in, whether it was split or not. */
  async function finishMpesa(extra: { mpesaCode?: string; mpesaRef?: string }) {
    const withPhone = { ...extra, phone: cleanPhone };
    if (method === "Split") {
      await finish("Split", { ...withPhone, cashPart: charged.current.cash, mpesaPart: charged.current.amount });
    } else {
      await finish("M-Pesa", withPhone);
    }
  }

  /** Records it without a request, for a Till transfer or a split paid by hand. */
  function confirmByHand() {
    if (method === "Split") {
      finish("Split", { cashPart: cashGiven, mpesaPart: splitRemainder, ...(cleanPhone ? { phone: cleanPhone } : {}) });
    } else {
      finish("M-Pesa", cleanPhone ? { phone: cleanPhone } : {});
    }
  }

  async function sendMpesa() {
    if (!canSend || !splitValid || mpesaAmount <= 0) return;
    charged.current = { amount: mpesaAmount, cash: method === "Split" ? cashGiven : 0 };
    setNote(""); setReference(null); setMpesa("waiting");
    signal.current = {};
    try {
      const result = await mpesaProvider.requestPayment(phone, charged.current.amount, signal.current);
      if (result.outcome === "paid") {
        const mismatch = amountNote(result.amount, charged.current.amount);
        if (mismatch) { setNote(mismatch); setReference(result.reference ?? null); setMpesa("failed"); return; }
        await finishMpesa({ mpesaCode: result.code, mpesaRef: result.reference });
        return;
      }
      if (result.outcome === "cancelled") { setMpesa("idle"); return; }
      setNote(result.message ?? "");
      setReference(result.reference ?? null);
      setMpesa(result.outcome === "timeout" ? "timeout" : "failed");
    } catch (error) {
      // Refused, offline, or not paired: repeat what the till was told.
      setNote((error as Error).message);
      setMpesa("failed");
    }
  }

  /** After a timeout, ask once more: the customer may have approved it late. */
  async function checkAgain() {
    if (!reference || checking) return;
    setChecking(true);
    try {
      const result = await checkMpesaPayment(reference);
      if (result.state === "paid") {
        const mismatch = amountNote(result.amount, charged.current.amount);
        if (mismatch) { setNote(mismatch); setMpesa("failed"); return; }
        await finishMpesa({ mpesaCode: result.code, mpesaRef: reference });
        return;
      }
      setNote(result.message);
      setMpesa(result.state === "failed" ? "failed" : "timeout");
    } catch (error) {
      setNote((error as Error).message);
    } finally { setChecking(false); }
  }

  if (sale) {
    return (
      <Modal onClose={onClose} wide label="Sale paid">
        <div className="grid sm:grid-cols-[1fr_300px]">
          <div className="p-8 sm:p-10">
            <svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
              <motion.circle cx="38" cy="38" r="34" fill="none" stroke="var(--success)" strokeWidth="3"
                initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, ease: EASE }} />
              <motion.path d="M24 39.5 34 49 53 28" fill="none" stroke="var(--success)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"
                initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.35, delay: 0.3, ease: EASE }} />
            </svg>
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35, duration: 0.25, ease: EASE }}>
              <h2 className="mt-6 text-[28px] font-bold leading-9">Paid {kes(sale.total)}</h2>
              <p className="mt-1.5 text-muted">
                {sale.payment}{sale.mpesaCode ? ` · ${sale.mpesaCode}` : ""} · Receipt {sale.receiptNo}
              </p>
              {sale.received ? (
                <p className="mt-6">
                  <span className="block text-sm text-muted">Change to give</span>
                  <AnimatedMoney value={sale.change ?? 0} className="text-[40px] font-bold leading-[48px]" />
                </p>
              ) : (
                <p className="mt-6 text-muted">Stock's updated. Nothing else to do here.</p>
              )}
              <div className="mt-8 flex flex-col gap-3">
                <Primary onClick={onClose} className="h-14 w-full text-[17px]">New sale</Primary>
                <Secondary className="h-12 w-full" onClick={() => directPrinter.print(sale, ctx.settings)}>
                  <Printer size={18} /> Print receipt
                </Secondary>
                {/* A PDF keeps the roll's width, which no printer driver can promise. */}
                <button onClick={() => downloadReceiptPdf(sale, ctx.settings)}
                  className="inline-flex items-center justify-center gap-2 self-center rounded-lg px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:text-ink">
                  <Download size={15} /> Save as PDF
                </button>
              </div>
            </motion.div>
          </div>
          <div className="hidden bg-surface p-7 sm:block" aria-hidden="true">
            <pre className="whitespace-pre-wrap rounded-lg bg-white p-5 font-mono text-[12px] leading-[18px] text-[#111111] shadow-[0_2px_12px_rgb(60_40_20/0.10)]">
              {receiptText(sale, ctx.settings)}
            </pre>
          </div>
        </div>
      </Modal>
    );
  }

  const tiles = [
    { id: "Cash" as const, icon: Banknote, name: "Cash", detail: "Work out the change" },
    { id: "M-Pesa" as const, icon: Smartphone, name: "M-Pesa", detail: ctx.settings.till ? `Till ${ctx.settings.till}` : "Straight to their phone" },
    { id: "Split" as const, icon: Split, name: "Split", detail: "Cash and M-Pesa" },
  ];

  return (
    <Modal onClose={onClose} label="Take payment">
      <div className="p-7 sm:p-9">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[28px] font-bold leading-9">That'll be {kes(totals.total)}</h2>
            <p className="mt-1 text-muted">
              {totals.itemCount} {totals.itemCount === 1 ? "item" : "items"}
              {totals.discount ? ` · ${kes(totals.discount)} discount` : ""}
              {totals.vatIncluded ? ` · VAT of ${kes(totals.vatIncluded)} included` : ""}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close payment" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink">
            <X size={20} />
          </button>
        </div>

        <div className="mt-7 grid grid-cols-3 gap-3" role="radiogroup" aria-label="How are they paying?">
          {tiles.map((t) => (
            <button key={t.id} role="radio" aria-checked={method === t.id}
              onClick={() => { setMethod(t.id); setMpesa("idle"); setNote(""); setReference(null); }}
              disabled={mpesa === "waiting"}
              className={`rounded-xl border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${method === t.id ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong hover:bg-surface"}`}>
              <t.icon size={24} strokeWidth={1.7} className={method === t.id ? "text-accent" : "text-muted"} />
              <span className="mt-3 block font-semibold">{t.name}</span>
              <span className="mt-0.5 block text-[13px] leading-[18px] text-muted">{t.detail}</span>
            </button>
          ))}
        </div>

        <div className="mt-7 min-h-[188px]">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={method + ((method === "M-Pesa" || method === "Split") ? mpesa : "")}
              initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: EASE }}>

              {method === "Cash" && (
                <div>
                  <label className={labelCls} htmlFor="received">Cash received</label>
                  <div className="flex items-center gap-3">
                    <input id="received" inputMode="numeric" autoFocus value={received}
                      onChange={(e) => setReceived(e.target.value.replace(/[^\d]/g, ""))}
                      placeholder={String(totals.total)} className={`${inputCls} tnum h-14 flex-1 text-[20px] font-semibold`} />
                    <div className="text-right">
                      <span className="block text-[13px] text-muted">Change</span>
                      <AnimatedMoney value={change} className="text-[24px] font-bold leading-7" />
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {[{ l: "Exact", v: totals.total }, { l: "500", v: 500 }, { l: "1,000", v: 1000 }, { l: "2,000", v: 2000 }]
                      .filter((q) => q.v >= totals.total || q.l === "Exact")
                      .map((q) => (
                        <button key={q.l} onClick={() => setReceived(String(q.v))}
                          className="h-11 rounded-xl border border-line px-4 font-medium transition-colors hover:border-line-strong hover:bg-surface">
                          {q.l === "Exact" ? "Exact" : `KES ${q.l}`}
                        </button>
                      ))}
                  </div>
                  {receivedNum > 0 && receivedNum < totals.total && (
                    <p className="mt-3 text-sm text-warning">That's {kes(totals.total - receivedNum)} short of the total.</p>
                  )}
                  <Primary className="mt-6 h-14 w-full text-[17px]" disabled={busy || receivedNum < totals.total}
                    onClick={() => finish("Cash", { received: receivedNum, change })}>
                    {change ? `Give ${kes(change)} change · finish sale` : "Finish sale"}
                  </Primary>
                </div>
              )}

              {(method === "M-Pesa" || method === "Split") && mpesa === "idle" && (
                <div>
                  {method === "Split" && (
                    <div className="mb-5 grid grid-cols-2 gap-4">
                      <div>
                        <label className={labelCls} htmlFor="split-cash">Cash part</label>
                        <input id="split-cash" inputMode="numeric" autoFocus value={cashPart}
                          onChange={(e) => setCashPart(e.target.value.replace(/[^\d]/g, ""))}
                          placeholder="0" className={`${inputCls} tnum h-14 text-[20px] font-semibold`} />
                      </div>
                      <div>
                        <span className={labelCls}>M-Pesa covers the rest</span>
                        <p className="flex h-14 items-center rounded-xl bg-surface px-4 text-[20px] font-semibold"><AnimatedMoney value={splitRemainder} /></p>
                      </div>
                    </div>
                  )}

                  {canSend ? (
                    <>
                      <label className={labelCls} htmlFor="mpesa-phone">Customer's phone number</label>
                      <input id="mpesa-phone" inputMode="tel" autoFocus={method === "M-Pesa"} value={phone} onChange={(e) => setPhone(e.target.value)}
                        placeholder="07XX XXX XXX"
                        className={`${inputCls} tnum h-14 text-[20px] font-semibold tracking-wide`} />
                      <p className={hintCls}>
                        {!phoneOk
                          ? "That doesn't look like a Kenyan number yet. 07... or 01..., ten digits."
                          : payments === "live"
                            ? `A request for ${kes(mpesaAmount)} goes to ${formatPhone(phone)}. They enter their M-Pesa PIN.`
                            : "Demo shop: the request is pretend and no money moves."}
                        {payments === "live" && phoneOk ? " It goes straight to the shop's Till." : ""}
                      </p>
                    </>
                  ) : (
                    <div className="rounded-xl bg-surface p-4 text-[14px] leading-6 text-muted">
                      {payments === "unpaired"
                        ? "This till isn't paired yet. Ask the customer to pay the Till and confirm below, or pair it in Settings, then Two tills."
                        : payments === "offline"
                          ? "The shop's server could not be reached, so no request can be sent right now. Ask the customer to pay the Till and confirm below, or try again when the internet is back."
                          : payments === "off"
                            ? "Online M-Pesa is not switched on for this shop's server, so no request can be sent. Ask the customer to pay the Till and confirm it below."
                            : "Checking how this shop takes M-Pesa..."}
                    </div>
                  )}

                  {method === "Split" && cashGiven <= 0 && (
                    <p className={hintCls}>Enter the cash part first. M-Pesa covers the rest.</p>
                  )}
                  {method === "Split" && cashGiven > 0 && splitRemainder <= 0 && (
                    <p className={`${hintCls} text-warning`}>The cash part already covers the sale, so there is nothing left for M-Pesa. Take it as Cash instead.</p>
                  )}

                  <Primary className="mt-5 h-14 w-full text-[17px]" disabled={!canSend || !phoneOk || !splitValid} onClick={sendMpesa}>
                    {payments === "demo"
                      ? "Send a pretend request"
                      : method === "Split" ? `Take ${kes(splitRemainder)} by M-Pesa` : "Send M-Pesa request"}
                  </Primary>
                  <button className="mx-auto mt-4 block text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline"
                    disabled={!splitValid} onClick={confirmByHand}>
                    {method === "Split"
                      ? "Record the split by hand instead"
                      : ctx.settings.till ? `Customer paid Till ${ctx.settings.till} - confirm by hand` : "Customer paid another way - confirm by hand"}
                  </button>
                </div>
              )}

              {(method === "M-Pesa" || method === "Split") && mpesa === "waiting" && (
                <div className="py-2 text-center">
                  <motion.span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-surface"
                    animate={{ scale: [1, 1.06, 1] }} transition={{ repeat: Infinity, duration: 1.4, ease: "easeInOut" }}>
                    <Smartphone size={28} className="text-accent" />
                  </motion.span>
                  <p className="mt-5 text-[18px] font-semibold">Waiting for {formatPhone(phone)}...</p>
                  <p className="mx-auto mt-1.5 max-w-[360px] text-muted">
                    {payments === "live"
                      ? `The request for ${kes(charged.current.amount)} is on their phone. They enter their M-Pesa PIN to approve it, and this till checks every few seconds.`
                      : "The pretend request is on its way. This demo settles in a moment."}
                  </p>
                  {payments === "live" ? (
                    <>
                      <div className="mt-6 flex items-center justify-center gap-5 text-sm">
                        <button className="font-medium text-muted underline-offset-4 hover:text-ink hover:underline"
                          onClick={() => { signal.current.cancel = true; }}>Stop waiting</button>
                      </div>
                      <p className="mt-4 text-[13px] text-muted">
                        The prompt shows the shop's name and pays straight into its Till.
                      </p>
                    </>
                  ) : (
                    <div className="mt-6 flex items-center justify-center gap-5 text-sm">
                      <button className="font-medium text-muted underline-offset-4 hover:text-ink hover:underline" onClick={() => (signal.current.force = "failed")}>Simulate failure</button>
                      <button className="font-medium text-muted underline-offset-4 hover:text-ink hover:underline" onClick={() => (signal.current.force = "timeout")}>Simulate timeout</button>
                    </div>
                  )}
                </div>
              )}

              {(method === "M-Pesa" || method === "Split") && (mpesa === "failed" || mpesa === "timeout") && (
                <div className="py-2">
                  <p className="text-[18px] font-semibold">{mpesa === "failed" ? "That request didn't go through." : "We didn't hear back in time."}</p>
                  <p className="mt-1.5 max-w-[440px] text-muted">
                    {note || (mpesa === "failed"
                      ? "The customer may have cancelled it, or their balance was low. No money has moved."
                      : "Check whether they got an M-Pesa message before sending another request.")}
                  </p>
                  <div className="mt-6 flex gap-3">
                    <Primary className="h-14 flex-1" onClick={sendMpesa} disabled={!canSend || busy || !splitValid}>Send it again</Primary>
                    {reference && (
                      <Secondary className="h-14 flex-1" onClick={checkAgain} disabled={checking}>
                        {checking ? "Checking..." : "Check again"}
                      </Secondary>
                    )}
                  </div>
                  <button className="mx-auto mt-4 block text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline"
                    disabled={!splitValid} onClick={confirmByHand}>
                    They paid another way - confirm by hand
                  </button>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Modal>
  );
}

/* =========================== Camera scanner =========================== */

/** The camera a shopkeeper picked is remembered per machine, not per shop. */
const CAMERA_KEY = "duka.camera";
function readStoredCamera(): string | null {
  try { return localStorage.getItem(CAMERA_KEY) || null; } catch { return null; }
}
function storeCamera(deviceId: string | null) {
  try { deviceId ? localStorage.setItem(CAMERA_KEY, deviceId) : localStorage.removeItem(CAMERA_KEY); } catch { /* private mode */ }
}

export function CameraDialog({ ctx, camera, onClose }: { ctx: AppCtx; camera: CameraState; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recent = useRef(new Map<string, number>());
  const [state, setState] = useState<"asking" | "ready" | "denied" | "none">("asking");
  const [canDecode, setCanDecode] = useState(true);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  // Which camera this machine should use. It's a property of the device, not of
  // the shop, so it lives in localStorage rather than the shop settings.
  const [chosenCamera, setChosenCamera] = useState<string | null>(readStoredCamera);
  const [cameras, setCameras] = useState<{ deviceId: string; label: string }[]>([]);
  const [torch, setTorch] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [flash, setFlash] = useState(false);
  const [floated, setFloated] = useState<string | null>(null);
  const [manual, setManual] = useState("");

  const accept = useRef((_code: string) => {});
  accept.current = (code: string) => {
    const clean = code.trim();
    if (!clean) return;
    const now = Date.now();
    if (now - (recent.current.get(clean) ?? 0) < 1500) return; // the same pack, seen twice
    recent.current.set(clean, now);
    const name = camera.onCode(clean);
    beep(ctx.settings.beep, Boolean(name));
    setFlash(true);
    setFloated(name ?? "That barcode isn't in your products");
    setTimeout(() => setFlash(false), 200);
    setTimeout(() => setFloated(null), 1400);
    if (!camera.continuous && name) setTimeout(onClose, 420);
  };

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setState("none"); return; }
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: chosenCamera ? { deviceId: { exact: chosenCamera } } : { facingMode: facing },
          audio: false,
        });
        if (stopped) { s.getTracks().forEach((t) => t.stop()); return; }
        stream.current = s;
        if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => {}); }
        const capabilities = s.getVideoTracks()[0].getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
        setHasTorch(Boolean(capabilities.torch));
        setState("ready");

        const decode = createFrameDecoder();
        if (!decode) { setCanDecode(false); return; }
        const element = video.current;
        if (!element) return;
        timer = window.setInterval(async () => {
          if (element.readyState < 2) return;
          const code = await decode(element);
          if (code) accept.current(code);
        }, 140);
      } catch (err) {
        const name = (err as Error).name;
        // The remembered camera has gone away (unplugged, or the phone dropped
        // off): forget it and let the browser pick again.
        if (chosenCamera && (name === "OverconstrainedError" || name === "NotFoundError")) {
          storeCamera(null);
          setChosenCamera(null);
          return;
        }
        if (!stopped) setState(name === "NotAllowedError" ? "denied" : "none");
      }
    })();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream.current?.getTracks().forEach((t) => t.stop()); // never leave the camera on
      stream.current = null;
    };
  }, [facing, chosenCamera]);

  // Camera names are only revealed once permission has been granted, so this
  // re-lists whenever the stream changes and on plug/unplug.
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const list = () => {
      navigator.mediaDevices.enumerateDevices()
        .then((all) => setCameras(all.filter((d) => d.kind === "videoinput")
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }))))
        .catch(() => setCameras([]));
    };
    list();
    navigator.mediaDevices.addEventListener("devicechange", list);
    return () => navigator.mediaDevices.removeEventListener("devicechange", list);
  }, [state]);

  async function flipTorch() {
    const track = stream.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch { setHasTorch(false); }
  }

  const corner = "absolute h-9 w-9 border-[3px] transition-colors duration-150";
  const cornerColour = flash ? "#3db873" : "rgba(255,255,255,.95)";

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={camera.title}>
      <motion.button aria-label="Close scanner" {...backdropMotion} onClick={onClose} className="absolute inset-0 bg-black/50" />
      <motion.div {...dialogMotion} className="relative w-full overflow-hidden rounded-t-2xl bg-paper shadow-[var(--shadow-floating)] sm:max-w-[560px] sm:rounded-2xl">
        <div className="flex items-center justify-between px-6 py-4">
          <div>
            <h2 className="text-[20px] font-semibold leading-7">{camera.title}</h2>
            <p className="text-sm text-muted">{camera.continuous ? "Keep scanning - items join the sale as you go." : "Point the camera at the barcode."}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink"><X size={20} /></button>
        </div>

        <div className="relative aspect-[4/3] bg-[#17150f]">
          <video ref={video} playsInline muted className="h-full w-full object-cover" />
          {state === "ready" && (
            <>
              <motion.div className="absolute left-1/2 top-1/2 h-[46%] w-[74%] -translate-x-1/2 -translate-y-1/2"
                animate={{ scale: flash ? 1.02 : [1, 1.012, 1] }} transition={flash ? { duration: 0.15 } : { repeat: Infinity, duration: 2.4, ease: "easeInOut" }}>
                <span className={`${corner} left-0 top-0 rounded-tl-2xl border-b-0 border-r-0`} style={{ borderColor: cornerColour }} />
                <span className={`${corner} right-0 top-0 rounded-tr-2xl border-b-0 border-l-0`} style={{ borderColor: cornerColour }} />
                <span className={`${corner} bottom-0 left-0 rounded-bl-2xl border-r-0 border-t-0`} style={{ borderColor: cornerColour }} />
                <span className={`${corner} bottom-0 right-0 rounded-br-2xl border-l-0 border-t-0`} style={{ borderColor: cornerColour }} />
                <motion.span className="absolute left-3 right-3 h-[2px] rounded bg-accent/90"
                  animate={{ top: ["12%", "88%", "12%"] }} transition={{ repeat: Infinity, duration: 2.8, ease: "easeInOut" }} />
              </motion.div>
              <div className="absolute bottom-4 right-4 flex gap-2">
                {hasTorch && (
                  <button onClick={flipTorch} aria-label="Toggle torch" aria-pressed={torch}
                    className={`grid h-11 w-11 place-items-center rounded-full ${torch ? "bg-white text-black" : "bg-black/45 text-white"}`}><Flashlight size={19} /></button>
                )}
                {!chosenCamera && (
                  <button onClick={() => setFacing(facing === "environment" ? "user" : "environment")} aria-label="Switch camera"
                    className="grid h-11 w-11 place-items-center rounded-full bg-black/45 text-white"><RefreshCw size={19} /></button>
                )}
              </div>
              <AnimatePresence>
                {floated && (
                  <motion.p key={floated + String(Date.now()).slice(0, -3)} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
                    className="absolute left-1/2 top-5 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-white px-4 py-2 text-sm font-semibold text-[#111111] shadow-lg">
                    <Check size={16} className="text-success" /> {floated}
                  </motion.p>
                )}
              </AnimatePresence>
            </>
          )}
          {state !== "ready" && (
            <div className="absolute inset-0 grid place-items-center bg-surface p-8 text-center">
              <div className="max-w-[360px]">
                <Camera size={34} className="mx-auto text-muted" strokeWidth={1.5} />
                <p className="mt-4 font-semibold">
                  {state === "asking" ? "Asking for the camera…" : state === "denied" ? "The camera's switched off for Duka." : "No camera here."}
                </p>
                <p className="mt-1.5 text-sm leading-5 text-muted">
                  {state === "asking"
                    ? "Your browser should show a small prompt in a moment."
                    : state === "denied"
                      ? "Click the camera icon in your browser's address bar, allow it, then open the scanner again. You can also type the barcode below."
                      : "This device doesn't have a camera we can use. A USB scanner will work just as well, or type the barcode below."}
                </p>
              </div>
            </div>
          )}
        </div>

        {cameras.length > 1 && (
          <div className="flex items-center gap-3 border-t border-line px-6 py-3">
            <label htmlFor="camera-pick" className="shrink-0 text-sm font-medium text-muted">Camera</label>
            <select id="camera-pick" value={chosenCamera ?? ""} className={`${inputCls} flex-1`}
              onChange={(e) => { const next = e.target.value || null; storeCamera(next); setChosenCamera(next); }}>
              <option value="">Let the browser choose</option>
              {cameras.map((c) => <option key={c.deviceId} value={c.deviceId}>{c.label}</option>)}
            </select>
          </div>
        )}

        <div className="px-6 py-5">
          {state === "ready" && !canDecode && (
            <p className="mb-4 rounded-xl bg-surface px-4 py-3 text-sm leading-5 text-muted">
              This camera opened, but this device can't read barcodes from it. Type the number under the barcode and you're away.
            </p>
          )}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); accept.current(manual); setManual(""); }}>
            <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Or type the barcode"
              aria-label="Type the barcode" className={`${inputCls} tnum flex-1 font-mono text-[15px]`} />
            <Secondary type="submit">Add</Secondary>
          </form>
          <button className="mt-3.5 text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline"
            onClick={() => accept.current(ctx.products[0]?.barcode ?? "")}>
            No pack handy? Pretend-scan the Brookside milk
          </button>
          {state === "ready" && canDecode && <p className="mt-2 text-[13px] text-muted">A bit dark in here? The torch button on the preview helps.</p>}
        </div>
      </motion.div>
    </div>
  );
}

/* ========================= Add / edit product ========================= */

const CATEGORIES: Category[] = ["Staples", "Fresh", "Drinks", "Pantry", "Home"];

function ProductImagePicker({ onClose, onSelect, onImport }: {
  onClose: () => void;
  onSelect: (image: ProductImageOption) => void;
  onImport: (file: File) => void;
}) {
  const [query, setQuery] = useState("");
  const images = useMemo(() => searchProductImages(query), [query]);
  const importInput = useRef<HTMLInputElement>(null);

  return (
    <Modal onClose={onClose} wide label="Choose a product image">
      <div className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[24px] font-bold leading-8">Choose a product image</h2>
            <p className="mt-1 text-sm text-muted">Choose a photo or an unbranded illustration.</p>
          </div>
          <button onClick={onClose} aria-label="Close image picker" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink">
            <X size={19} />
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">Photos are generic; import a photo of the exact item when needed.</p>
          <button type="button" onClick={() => importInput.current?.click()}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-line-strong bg-paper px-3.5 text-sm font-medium hover:bg-surface">
            <ImagePlus size={16} /> Import image
          </button>
          <input ref={importInput} type="file" accept="image/*" className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onImport(file);
              event.currentTarget.value = "";
            }} />
        </div>

        <label className="relative mt-3 block">
          <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted" />
          <input
            autoFocus
            aria-label="Search product images"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search soap, milk, flour..."
            className={`${inputCls} h-12 pl-11`}
          />
        </label>

        <p className="mt-3 text-xs text-muted" aria-live="polite">
          {images.length} {images.length === 1 ? "image" : "images"}
        </p>
        {images.length ? (
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {images.map((image) => (
              <button
                key={image.id}
                type="button"
                onClick={() => onSelect(image)}
                className="min-w-0 overflow-hidden rounded-xl border border-line bg-paper text-left transition-colors hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <Thumb product={image} className="aspect-square w-full bg-surface" />
                <span className="flex items-center justify-between gap-2 px-3 py-2.5">
                  <span className="truncate text-sm font-medium">{image.name}</span>
                  <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[10px] text-muted">
                    {image.imageSheet.startsWith("illustration-") ? "Illustration" : "Photo"}
                  </span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="mt-5 rounded-xl bg-surface px-4 py-6 text-center text-sm text-muted">
            No matching pictures. Try another search or add your own photo.
          </p>
        )}
      </div>
    </Modal>
  );
}

function ProductPhotoCapture({ onClose, onCapture }: {
  onClose: () => void;
  onCapture: (photo: Blob) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [cameraState, setCameraState] = useState<"opening" | "ready" | "unavailable">("opening");
  const [cameraMessage, setCameraMessage] = useState("");
  const [captureError, setCaptureError] = useState("");

  useEffect(() => {
    let active = true;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState("unavailable");
        setCameraMessage("This browser can't open a camera. Choose a file or use a preset image instead.");
        return;
      }

      try {
        const cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (!active) {
          cameraStream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream.current = cameraStream;
        if (!video.current) throw new Error("The camera preview could not be opened.");
        video.current.srcObject = cameraStream;
        await video.current.play();
        setCameraState("ready");
      } catch (error) {
        if (!active) return;
        const name = (error as Error).name;
        setCameraMessage(
          name === "NotAllowedError" || name === "PermissionDeniedError"
            ? "Camera access is blocked. Allow camera access in your browser settings, then try again."
            : name === "NotFoundError" || name === "DevicesNotFoundError"
              ? "No camera was found. Choose a file or use a preset image instead."
              : "The camera couldn't be opened. Check your browser permissions and try again.",
        );
        setCameraState("unavailable");
      }
    })();

    return () => {
      active = false;
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
    };
  }, []);

  function capture() {
    const frame = video.current;
    if (!frame || frame.videoWidth === 0 || frame.videoHeight === 0) {
      setCaptureError("The camera isn't ready yet. Try again in a moment.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = frame.videoWidth;
    canvas.height = frame.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      setCaptureError("This browser couldn't capture the photo. Please try again.");
      return;
    }
    context.drawImage(frame, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((photo) => {
      if (photo) onCapture(photo);
      else setCaptureError("This browser couldn't capture the photo. Please try again.");
    }, "image/jpeg", 0.92);
  }

  return (
    <Modal onClose={onClose} wide label="Take a product photo">
      <div className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[24px] font-bold leading-8">Take a photo</h2>
            <p className="mt-1 text-sm text-muted">Frame the product, then take its picture.</p>
          </div>
          <button onClick={onClose} aria-label="Close camera" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink">
            <X size={19} />
          </button>
        </div>
        <div className="relative mt-5 aspect-[4/3] overflow-hidden rounded-2xl bg-[#17150f]">
          <video ref={video} playsInline muted className="h-full w-full object-cover" />
          {cameraState !== "ready" && (
            <div className="absolute inset-0 grid place-items-center bg-surface p-6 text-center">
              <p className="max-w-sm text-sm leading-6 text-muted">
                {cameraState === "opening" ? "Opening the camera…" : cameraMessage}
              </p>
            </div>
          )}
        </div>
        {captureError && <p className="mt-3 text-sm font-medium text-danger" role="alert">{captureError}</p>}
        <div className="mt-5 flex justify-end gap-3">
          <Secondary type="button" onClick={onClose}>Cancel</Secondary>
          <Primary type="button" onClick={capture} disabled={cameraState !== "ready"}>
            <Camera size={17} /> Take photo
          </Primary>
        </div>
      </div>
    </Modal>
  );
}

export function ProductDrawer({ ctx, drawer, onClose }: { ctx: AppCtx; drawer: DrawerState; onClose: () => void }) {
  const editing = drawer.product;
  const [name, setName] = useState(editing?.name ?? "");
  const [price, setPrice] = useState(editing ? String(editing.price) : "");
  const [stock, setStock] = useState(editing ? String(editing.stock) : "12");
  const [cost, setCost] = useState(editing?.cost ? String(editing.cost) : "");
  const [barcode, setBarcode] = useState(editing?.barcode ?? drawer.barcode ?? "");
  const [category, setCategory] = useState<Category>(editing?.category ?? "Staples");
  const [lowAt, setLowAt] = useState(String(editing?.lowAt ?? 5));
  const [expiry, setExpiry] = useState(editing?.expiry ?? "");
  const [vat, setVat] = useState(editing?.vat ?? true);
  const [more, setMore] = useState(Boolean(drawer.barcode) || false);
  const [photo, setPhoto] = useState<Blob | undefined>(editing?.imageBlob);
  const [imageSheet, setImageSheet] = useState(editing?.imageSheet);
  const [imageIndex, setImageIndex] = useState(editing?.imageIndex);
  const [photoUrl, setPhotoUrl] = useState(editing?.photoUrl);
  const [photoHash, setPhotoHash] = useState(editing?.photoHash);
  const [photoNote, setPhotoNote] = useState("");
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const [photoCameraOpen, setPhotoCameraOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The pack in her hand can fill this in: the field listens for the scanner.
  useBarcodeScanner((scan) => { setBarcode(scan.code); setMore(true); setError(""); beep(ctx.settings.beep); },
    { prefix: ctx.settings.scannerPrefix, suffix: ctx.settings.scannerSuffix });

  const code = barcode.trim();
  const duplicate = code
    ? ctx.products.find((p) => p.barcode === code && p.id !== editing?.id)
    : undefined;
  const margin = marginPercent(Number(price), Number(cost));

  async function takePhoto(file?: File | Blob) {
    if (!file) return;
    try {
      const blob = await compressPhoto(file);
      setPhoto(blob);
      setPhotoUrl(undefined);
      setPhotoHash(undefined);
      setPhotoNote(`Cropped square and tidied up - ${Math.max(1, Math.round(blob.size / 1024))} KB, so it won't slow anything down.`);
    } catch { setPhotoNote("That picture didn't work. Try another one?"); }
  }

  async function save() {
    if (!name.trim()) { setError("Give it a name first."); return; }
    if (!Number(price)) { setError("What do you sell it for?"); return; }
    // One barcode, one product. Two products sharing a code means a scan can
    // quietly charge for the wrong thing, so this is a hard stop.
    if (duplicate) {
      setError(`That barcode already belongs to ${duplicate.name}. Give this one a different code, or leave it empty.`);
      return;
    }

    // Only a picture that is new or has been replaced needs to go up. The
    // upload is skipped when the photo is unchanged, and a failure here is not
    // fatal: the picture still lives on this till either way.
    let nextPhotoUrl = photoUrl;
    let nextPhotoHash = photoHash;
    let note = "";
    if (photo && photo !== editing?.imageBlob) {
      setSaving(true);
      try {
        const uploaded = await uploadPhoto(photo);
        nextPhotoUrl = uploaded.url;
        nextPhotoHash = uploaded.hash;
      } catch {
        note = " The photo is saved on this till, but not shared with the shop yet.";
      } finally {
        setSaving(false);
      }
    }

    const product: Product = {
      id: editing?.id ?? uid(),
      name: name.trim(), price: Number(price), stock: Number(stock) || 0,
      cost: Number(cost) || 0, barcode: barcode.trim(), category,
      lowAt: Number(lowAt) || 5, expiry: expiry || undefined, vat,
      imageSheet, imageIndex, imageBlob: photo,
      photoUrl: nextPhotoUrl, photoHash: nextPhotoHash,
      sort: editing?.sort ?? ctx.products.length,
    };
    await productsRepo.save(product);
    await ctx.refresh();
    ctx.toast((editing ? `${product.name} is updated.` : `${product.name} is on the shelf.`) + note, { tone: "success" });
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={editing ? "Edit product" : "Add product"}>
      <motion.button aria-label="Close" {...backdropMotion} onClick={onClose} className="absolute inset-0 bg-black/35" />
      <motion.aside {...drawerMotion} className="absolute right-0 top-0 flex h-full w-full max-w-[480px] flex-col bg-paper shadow-[var(--shadow-floating)]">
        <div className="flex items-center justify-between px-7 py-5">
          <h2 className="text-[22px] font-bold leading-7">{editing ? "Edit product" : "Add a product"}</h2>
          <button onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink"><X size={20} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-7 pb-7">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); takePhoto(e.dataTransfer.files[0]); }}
            className={`flex gap-5 rounded-2xl border p-4 transition-colors ${dragging ? "border-accent bg-accent-soft" : "border-line bg-surface"}`}
          >
            <div className="w-full">
              <div className="flex items-center gap-4">
                <Thumb product={{ name: name || "?", imageSheet, imageIndex, imageBlob: photo, photoUrl }}
                  className="h-24 w-24 shrink-0 rounded-xl text-[18px]" />
                <div className="min-w-0">
                  <p className="font-semibold leading-6">Product image</p>
                  <p className="mt-1 text-sm leading-5 text-muted">Drop a photo here, take one, or choose an image.</p>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <button type="button" onClick={() => setPhotoCameraOpen(true)}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line-strong bg-paper px-3 text-sm font-medium transition-colors hover:bg-surface">
                  <Camera size={17} /> Take photo
                </button>
                <button type="button" onClick={() => setImagePickerOpen(true)}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line-strong bg-paper px-3 text-sm font-medium transition-colors hover:bg-surface">
                  <ImagePlus size={17} /> Choose a file
                </button>
              </div>
            </div>
          </div>
          {photoNote && <p className="mt-2 text-sm text-muted">{photoNote}</p>}

          <div className="mt-7 space-y-5">
            <div>
              <label className={labelCls} htmlFor="p-name">Name</label>
              <input id="p-name" autoFocus={!editing} value={name} onChange={(e) => setName(e.target.value)}
                placeholder="Brookside Milk 500ml" className={`${inputCls} h-14 text-[17px]`} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={labelCls} htmlFor="p-price">Price (KES)</label>
                <input id="p-price" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))}
                  placeholder="65" className={`${inputCls} tnum h-14 text-[17px] font-semibold`} />
              </div>
              <div>
                <label className={labelCls} htmlFor="p-stock">On the shelf now</label>
                <input id="p-stock" inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value.replace(/[^\d]/g, ""))}
                  className={`${inputCls} tnum h-14 text-[17px]`} />
              </div>
            </div>
          </div>

          <button onClick={() => setMore(!more)} aria-expanded={more} className="mt-7 inline-flex items-center gap-1.5 font-medium text-accent hover:text-accent-hover">
            More details
            <motion.span animate={{ rotate: more ? 180 : 0 }} transition={{ duration: 0.2 }}><ChevronDown size={17} /></motion.span>
          </button>

          <AnimatePresence initial={false}>
            {more && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
                <div className="space-y-5 pt-5">
                  <div>
                    <label className={labelCls} htmlFor="p-cost">What it costs you (KES)</label>
                    <input id="p-cost" inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d.]/g, ""))}
                      placeholder="54" className={`${inputCls} tnum`} />
                    {margin !== null && (
                      <p className="mt-1.5 text-sm text-muted">You keep <span className="money text-ink">{kes(Number(price) - Number(cost))}</span> a piece - that's {margin}%.</p>
                    )}
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="p-barcode">Barcode</label>
                    <div className="flex gap-2">
                      <input id="p-barcode" value={barcode} aria-invalid={Boolean(duplicate)} onChange={(e) => { setBarcode(e.target.value.trim()); setError(""); }}
                        placeholder="Scan the pack, or type it" className={`${inputCls} flex-1 font-mono text-[15px] ${duplicate ? "border-warning" : ""}`} />
                      <Secondary type="button" className="shrink-0 px-3.5"
                        onClick={() => ctx.openCamera({ title: "Scan the barcode", continuous: false, onCode: (value) => { setBarcode(value); setError(""); return value; } })}>
                        <ScanLine size={18} /> Camera
                      </Secondary>
                    </div>
                    <p className={hintCls}>A USB or Bluetooth scanner works here too - just scan the pack.</p>
                    {duplicate && <p className="mt-1.5 text-sm font-medium text-warning">Heads up: {duplicate.name} already has this barcode. Change it before saving.</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className={labelCls} htmlFor="p-cat">Shelf</label>
                      <select id="p-cat" value={category} onChange={(e) => setCategory(e.target.value as Category)} className={inputCls}>
                        {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls} htmlFor="p-low">Warn me below</label>
                      <input id="p-low" inputMode="numeric" value={lowAt} onChange={(e) => setLowAt(e.target.value.replace(/[^\d]/g, ""))} className={`${inputCls} tnum`} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 items-end gap-4">
                    <div>
                      <label className={labelCls} htmlFor="p-expiry">Expiry, if it matters</label>
                      <input id="p-expiry" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} className={inputCls} />
                    </div>
                    <label className="flex h-12 items-center justify-between gap-3">
                      <span className="text-sm font-medium">Price includes VAT</span>
                      <Toggle checked={vat} onChange={setVat} label="Price includes VAT" />
                    </label>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {error && <p className="mt-5 text-sm font-medium text-danger">{error}</p>}
        </div>

        <div className="flex gap-3 border-t border-line px-7 py-5">
          <Secondary className="flex-1" onClick={onClose}>Cancel</Secondary>
          <Primary className="flex-[2]" disabled={saving} onClick={save}>
            {saving ? "Saving..." : editing ? "Save changes" : "Add to the shop"}
          </Primary>
        </div>
      </motion.aside>
      {imagePickerOpen && (
        <ProductImagePicker
          onClose={() => setImagePickerOpen(false)}
          onImport={(file) => {
            setImagePickerOpen(false);
            void takePhoto(file);
          }}
          onSelect={(image) => {
            setImageSheet(image.imageSheet);
            setImageIndex(image.imageIndex);
            setPhoto(undefined);
            setPhotoUrl(undefined);
            setPhotoHash(undefined);
            setPhotoNote(`${image.name} image selected.`);
            setImagePickerOpen(false);
          }}
        />
      )}
      {photoCameraOpen && (
        <ProductPhotoCapture
          onClose={() => setPhotoCameraOpen(false)}
          onCapture={(captured) => {
            setPhotoCameraOpen(false);
            void takePhoto(captured);
          }}
        />
      )}
    </div>
  );
}

