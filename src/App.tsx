import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Camera, Check, CloudOff, Cloudy, Delete, Lock, Package, Printer, ScanBarcode, Settings as SettingsIcon,
  ShoppingBasket, TrendingUp, X,
} from "lucide-react";
import { EASE, fadeRise } from "./lib/motion";
import { hashPasscode, verifyPasscode, type Expense, type Product, type SaleWithItems, type Settings } from "./lib/db";
import { readShop, settingsRepo } from "./lib/repositories";
import { verifyShopSetupCode } from "./lib/recovery";
import { beep, hardwareSupport } from "./lib/hardware";
import { startAutoSync, status, subscribe } from "./lib/sync/engine";
import { timeAgo } from "./lib/timeAgo";
import { useSyncStatus } from "./hooks/useSyncStatus";
import { useBarcodeScanner } from "./hooks/useBarcodeScanner";
import { useCart } from "./stores/cart";
import {
  Logo, Primary, Secondary, Segmented, Thumb, Toggle, inputCls, labelCls,
  type AppCtx, type CameraState, type DrawerState, type Screen, type ToastOpts,
} from "./components/shared";
import {
  darajaInputFilled, darajaInputReady, EMPTY_DARAJA_INPUT, saveDarajaKeys, type DarajaInput,
} from "./lib/darajaKeys";
import { CameraDialog, PaymentDialog, ProductDrawer } from "./components/dialogs";
import { Products, Sell } from "./components/screens";
import { Reports, SettingsScreen } from "./components/reports";

/* ============================ Passcode pad ============================ */

function PasscodePad({ value, onChange, shakes = 0, compact = false }: {
  value: string; onChange: (v: string) => void; shakes?: number; compact?: boolean;
}) {
  const press = useCallback((key: string) => {
    if (key === "back") onChange(value.slice(0, -1));
    else if (value.length < 6) onChange(value + key);
  }, [value, onChange]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      if (e.key === "Backspace") press("back");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  return (
    <motion.div key={shakes} animate={shakes ? { x: [0, -9, 9, -6, 6, 0] } : { x: 0 }} transition={{ duration: 0.3 }}>
      <div className="flex justify-center gap-3" aria-label={`${value.length} of 6 digits entered`}>
        {Array.from({ length: 6 }).map((_, i) => (
          <motion.span key={i} animate={{ scale: value.length === i + 1 ? [1, 1.35, 1] : 1 }} transition={{ duration: 0.2 }}
            className={`h-3.5 w-3.5 rounded-full border-2 transition-colors ${i < value.length ? "border-accent bg-accent" : "border-line-strong"}`} />
        ))}
      </div>
      <div className={`mx-auto grid w-fit grid-cols-3 ${compact ? "mt-6 gap-2" : "mt-8 gap-3"}`}>
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"].map((key, i) =>
          key === "" ? <span key={i} /> : (
            <motion.button key={key} type="button" whileTap={{ scale: 0.93 }} onClick={() => press(key)}
              aria-label={key === "back" ? "Delete last digit" : key}
              className={`${compact ? "h-14 w-14 text-[20px]" : "h-[68px] w-[68px] text-[24px]"} grid place-items-center rounded-full font-medium transition-colors ${key === "back" ? "text-muted hover:bg-surface" : "bg-surface hover:bg-surface-2"}`}>
              {key === "back" ? <Delete size={22} /> : key}
            </motion.button>
          ),
        )}
      </div>
    </motion.div>
  );
}

function AuthFrame({ children, note }: { children: React.ReactNode; note: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-surface p-4 sm:p-8">
      <motion.div {...fadeRise} className="grid w-full max-w-[1020px] overflow-hidden rounded-2xl border border-line bg-paper shadow-[var(--shadow-floating)] md:grid-cols-[44%_1fr]">
        <div className="relative hidden min-h-[620px] md:block">
          <img src="/images/mwangi-mart.jpg" alt="The shelves at Mwangi Mart, Kilimani" className="absolute inset-0 h-full w-full object-cover" />
          <p className="absolute bottom-5 left-5 right-5 rounded-xl bg-white/95 px-4 py-3 text-[14px] leading-5 text-[#3d3830]">{note}</p>
        </div>
        <div className="flex min-h-[620px] flex-col justify-center px-7 py-10 sm:px-12">{children}</div>
      </motion.div>
    </div>
  );
}

function Unlock({ settings, onUnlock, onResetPasscode }: {
  settings: Settings;
  onUnlock: () => void;
  onResetPasscode: (patch: Pick<Settings, "passcodeHash" | "passcodeSalt">) => Promise<void>;
}) {
  const [code, setCode] = useState("");
  const [shakes, setShakes] = useState(0);
  const [forgot, setForgot] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [setupCode, setSetupCode] = useState("");
  const [nextCode, setNextCode] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [resetNote, setResetNote] = useState("");
  const [checking, setChecking] = useState(false);
  const demo = localStorage.getItem("duka-demo-passcode");

  useEffect(() => {
    if (code.length !== 6) return;
    (async () => {
      if (await verifyPasscode(code, settings)) onUnlock();
      else { setShakes((n) => n + 1); setTimeout(() => setCode(""), 320); }
    })();
  }, [code, settings, onUnlock]);

  async function resetPasscode(e: React.FormEvent) {
    e.preventDefault();
    if (checking) return;
    if (!setupCode.trim()) { setResetNote("Type the shop setup code first."); return; }
    if (nextCode.length !== 6) { setResetNote("The new passcode needs six digits."); return; }
    if (nextCode !== confirmCode) { setResetNote("The two new passcodes don't match."); return; }

    setChecking(true);
    setResetNote("");
    try {
      await verifyShopSetupCode(setupCode);
      const { hash, salt } = await hashPasscode(nextCode);
      await onResetPasscode({ passcodeHash: hash, passcodeSalt: salt });
      setSetupCode("");
      setNextCode("");
      setConfirmCode("");
      onUnlock();
    } catch (error) {
      setResetNote((error as Error).message);
    } finally {
      setChecking(false);
    }
  }

  function leaveRecovery() {
    setRecovering(false);
    setResetNote("");
    setSetupCode("");
    setNextCode("");
    setConfirmCode("");
  }

  return (
    <AuthFrame note="Everything's on this device, so the shop works even when the internet doesn't.">
      {recovering ? (
        <div className="mx-auto w-full max-w-[360px]">
          <span className="flex justify-center"><Logo size={58} /></span>
          <h1 className="mt-5 text-center text-[32px] font-bold leading-10 tracking-[-0.01em]">Reset passcode</h1>
          <p className="mt-1.5 text-center text-muted">{settings.shopName}</p>
          <p className="mt-5 text-sm leading-6 text-muted">
            Enter the shop setup code you use to pair another till, then choose a new six-digit passcode.
            We check the code with the shop's server once; your products and sales stay on this device.
          </p>
          <form className="mt-6 space-y-4" onSubmit={resetPasscode}>
            <div>
              <label className={labelCls} htmlFor="reset-setup-code">Shop setup code</label>
              <input id="reset-setup-code" type="password" autoComplete="off" spellCheck={false} value={setupCode}
                onChange={(e) => { setSetupCode(e.target.value); setResetNote(""); }}
                placeholder="Sometimes called the store code" className={`${inputCls} font-mono`} autoFocus />
            </div>
            <div>
              <label className={labelCls} htmlFor="reset-new">New passcode</label>
              <input id="reset-new" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={nextCode}
                onChange={(e) => { setNextCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6)); setResetNote(""); }}
                className={`${inputCls} tnum tracking-[0.4em]`} />
            </div>
            <div>
              <label className={labelCls} htmlFor="reset-again">New passcode again</label>
              <input id="reset-again" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={confirmCode}
                onChange={(e) => { setConfirmCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6)); setResetNote(""); }}
                className={`${inputCls} tnum tracking-[0.4em]`} />
            </div>
            <p className="min-h-6 text-sm font-medium text-danger" role="alert">{resetNote}</p>
            <div className="flex gap-3">
              <Secondary type="button" disabled={checking} onClick={leaveRecovery}>Back</Secondary>
              <Primary type="submit" className="flex-1" disabled={checking}>
                {checking ? "Checking..." : "Reset passcode"}
              </Primary>
            </div>
          </form>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-[360px] text-center">
          <span className="flex justify-center"><Logo size={58} /></span>
          <h1 className="mt-5 text-[32px] font-bold leading-10 tracking-[-0.01em]">Welcome back, {settings.owner}</h1>
          <p className="mt-1.5 text-muted">{settings.shopName} · {settings.location}</p>
          <div className="mt-9">
            <PasscodePad value={code} onChange={setCode} shakes={shakes} />
          </div>
          <p className="mt-6 h-6 text-sm" aria-live="polite">
            {shakes > 0 && code.length === 0
              ? <span className="font-medium text-danger">That passcode isn't right. Try again.</span>
              : demo ? <span className="text-muted">Demo passcode: <button className="font-mono font-semibold text-accent" onClick={() => setCode(demo)}>{demo}</button> - tap it to walk in.</span>
              : <span className="text-muted">Your six digits, and we're open.</span>}
          </p>
          <button onClick={() => setForgot(!forgot)} aria-expanded={forgot}
            className="mt-2 text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline">
            Forgot your passcode?
          </button>
          <AnimatePresence initial={false}>
            {forgot && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden text-left text-sm leading-6 text-muted">
                <div className="mt-4 rounded-xl bg-surface p-4">
                  <p>
                    The shop setup code can reset the passcode without deleting the data. The passcode is only a
                    screen lock: shop records in this browser are not encrypted.
                  </p>
                  <button type="button" onClick={() => setRecovering(true)}
                    className="mt-3 font-semibold text-accent hover:text-accent-hover">
                    Reset passcode with shop setup code
                  </button>
                  <p className="mt-3">
                    Without the code or an internet connection, resetting means clearing this browser's data - keep a
                    backup file close if you do.
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </AuthFrame>
  );
}

function Setup({ onDone }: { onDone: (patch: Partial<Settings>) => Promise<void> }) {
  const [step, setStep] = useState(0);
  const [shopName, setShopName] = useState("Mwangi Mart");
  const [owner, setOwner] = useState("Grace");
  const [location, setLocation] = useState("Kilimani, Nairobi");
  const [code, setCode] = useState("");
  const [vat, setVat] = useState(true);
  const [kraPin, setKraPin] = useState("");
  const [mpesa, setMpesa] = useState<DarajaInput>(EMPTY_DARAJA_INPUT);
  const [setupCode, setSetupCode] = useState("");
  const [mpesaNote, setMpesaNote] = useState("");
  const [savingMpesa, setSavingMpesa] = useState(false);
  const [busy, setBusy] = useState(false);

  const mpesaFilled = darajaInputFilled(mpesa);
  const mpesaReady = darajaInputReady(mpesa) && Boolean(setupCode.trim());

  async function finish(demo = false) {
    setBusy(true);
    const passcode = demo ? "123456" : code;
    const { hash, salt } = await hashPasscode(passcode);
    if (demo) localStorage.setItem("duka-demo-passcode", "123456");
    else localStorage.removeItem("duka-demo-passcode");
    await onDone({
      setupDone: true, shopName: shopName.trim() || "My Duka", owner: owner.trim() || "Friend", location,
      passcodeHash: hash, passcodeSalt: salt, vatEnabled: vat, kraPin: kraPin.trim().toUpperCase(),
    });
  }

  /** Sends the Safaricom keys to the shop's server once, then opens the shop. */
  async function finishWithKeys() {
    if (!mpesaReady || savingMpesa || busy) return;
    setSavingMpesa(true);
    setMpesaNote("");
    try {
      await saveDarajaKeys({
        environment: mpesa.environment,
        businessShortcode: mpesa.businessShortcode.trim(),
        tillNumber: mpesa.tillNumber.trim(),
        consumerKey: mpesa.consumerKey.trim(),
        consumerSecret: mpesa.consumerSecret.trim(),
        passkey: mpesa.passkey.trim(),
      }, setupCode.trim());
      // The keys live on the shop's server now; nothing secret stays in memory here.
      setMpesa(EMPTY_DARAJA_INPUT);
      setSetupCode("");
      setSavingMpesa(false);
      await finish(false);
    } catch (error) {
      setSavingMpesa(false);
      setMpesaNote((error as Error).message);
    }
  }

  const steps = ["Your shop", "Passcode", "VAT", "M-Pesa"];
  return (
    <AuthFrame note="Four small steps, then you're selling. Your products and sales stay on this device.">
      <div className="mx-auto w-full max-w-[400px]">
        <div className="flex items-center gap-3.5">
          <Logo size={46} />
          <div>
            <p className="text-[20px] font-bold leading-6">Duka</p>
            <p className="text-sm text-muted">A till that feels like home</p>
          </div>
        </div>

        <div className="mt-9 flex items-center gap-2" aria-label={`Step ${step + 1} of ${steps.length}: ${steps[step]}`}>
          {steps.map((label, i) => (
            <div key={label} className="flex-1">
              <span className={`block h-1.5 rounded-full transition-colors duration-300 ${i <= step ? "bg-accent" : "bg-line"}`} />
              <span className={`mt-2 block text-[13px] ${i === step ? "font-semibold" : "text-muted"}`}>{label}</span>
            </div>
          ))}
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={step} initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }}
            transition={{ duration: 0.22, ease: EASE }} className="mt-8 min-h-[330px]">
            {step === 0 && (
              <div>
                <h1 className="text-[28px] font-bold leading-9">Karibu. What's the shop called?</h1>
                <div className="mt-7 space-y-5">
                  <div><label className={labelCls} htmlFor="s-shop">Shop name</label>
                    <input id="s-shop" autoFocus value={shopName} onChange={(e) => setShopName(e.target.value)} className={`${inputCls} h-14 text-[18px] font-medium`} /></div>
                  <div className="grid grid-cols-2 gap-4">
                    <div><label className={labelCls} htmlFor="s-owner">Your name</label>
                      <input id="s-owner" value={owner} onChange={(e) => setOwner(e.target.value)} className={inputCls} /></div>
                    <div><label className={labelCls} htmlFor="s-where">Where</label>
                      <input id="s-where" value={location} onChange={(e) => setLocation(e.target.value)} className={inputCls} /></div>
                  </div>
                </div>
                <p className="mt-5 text-sm text-muted">We've filled in Grace's shop to show you around. Change anything you like.</p>
              </div>
            )}
            {step === 1 && (
              <div className="text-center">
                <h1 className="text-left text-[28px] font-bold leading-9">Choose a passcode</h1>
                <p className="mb-7 mt-2 text-left text-muted">Six digits to open the shop. It never leaves this device.</p>
                <PasscodePad value={code} onChange={setCode} compact />
                <button onClick={() => setCode("123456")} className="mt-5 text-sm font-medium text-accent">Use 123456 for now</button>
              </div>
            )}
            {step === 2 && (
              <div>
                <h1 className="text-[28px] font-bold leading-9">Do you charge VAT?</h1>
                <p className="mt-2 text-muted">Prices on the shelf already include it, so customers never see the total grow.</p>
                <div className="mt-7 flex items-center justify-between gap-4 rounded-xl border border-line p-5">
                  <div>
                    <p className="font-semibold">Yes - 16%</p>
                    <p className="mt-0.5 text-sm text-muted">Shown quietly on each receipt.</p>
                  </div>
                  <Toggle checked={vat} onChange={setVat} label="I charge VAT" />
                </div>
                {vat && (
                  <div className="mt-5">
                    <label className={labelCls} htmlFor="s-kra">KRA PIN, if you have it handy</label>
                    <input id="s-kra" value={kraPin} onChange={(e) => setKraPin(e.target.value)} placeholder="You can add this later" className={`${inputCls} font-mono`} />
                  </div>
                )}
                <p className="mt-5 text-sm text-muted">Money is in KES, always. No settings safari required.</p>
              </div>
            )}
            {step === 3 && (
              <div>
                <h1 className="text-[28px] font-bold leading-9">Get paid straight to your Till</h1>
                <div className="mt-5 space-y-4">
                  <div>
                    <span className={labelCls}>Are these keys for testing or real payments?</span>
                    <Segmented value={mpesa.environment} onChange={(v) => setMpesa({ ...mpesa, environment: v })} layoutKey="setup-daraja-env"
                      options={[{ value: "sandbox", label: "Sandbox (testing)" }, { value: "live", label: "Live (real money)" }]} />
                  </div>
                  {mpesa.environment === "live" && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className={labelCls} htmlFor="s-store">Store number</label>
                          <input id="s-store" inputMode="numeric" autoComplete="off" value={mpesa.businessShortcode}
                            onChange={(e) => setMpesa({ ...mpesa, businessShortcode: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                            placeholder="From go-live details" className={`${inputCls} tnum font-mono`} />
                        </div>
                        <div>
                          <label className={labelCls} htmlFor="s-till">Till number</label>
                          <input id="s-till" inputMode="numeric" autoComplete="off" value={mpesa.tillNumber}
                            onChange={(e) => setMpesa({ ...mpesa, tillNumber: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                            placeholder="e.g. 4399469" className={`${inputCls} tnum font-mono`} />
                        </div>
                      </div>
                      <div>
                        <label className={labelCls} htmlFor="s-passkey">Passkey</label>
                        <input id="s-passkey" type="password" autoComplete="off" spellCheck={false} value={mpesa.passkey}
                          onChange={(e) => setMpesa({ ...mpesa, passkey: e.target.value })}
                          placeholder="From Safaricom's go-live email" className={`${inputCls} font-mono text-sm`} />
                      </div>
                    </>
                  )}
                  <div>
                    <label className={labelCls} htmlFor="s-consumer-key">Consumer key</label>
                    <input id="s-consumer-key" autoComplete="off" spellCheck={false} value={mpesa.consumerKey}
                      onChange={(e) => setMpesa({ ...mpesa, consumerKey: e.target.value })}
                      placeholder="Paste from the Daraja portal" className={`${inputCls} font-mono text-sm`} />
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="s-consumer-secret">Consumer secret</label>
                    <input id="s-consumer-secret" type="password" autoComplete="off" spellCheck={false} value={mpesa.consumerSecret}
                      onChange={(e) => setMpesa({ ...mpesa, consumerSecret: e.target.value })}
                      placeholder="Paste from the Daraja portal" className={`${inputCls} font-mono text-sm`} />
                  </div>
                  {mpesa.environment === "sandbox" && (
                    <p className="text-[13px] text-muted">Sandbox uses the shared test Till 174379 and test passkey. Only the Consumer Key and Secret are needed.</p>
                  )}
                  <div>
                    <label className={labelCls} htmlFor="s-setup-code">Shop setup code</label>
                    <input id="s-setup-code" type="password" autoComplete="off" spellCheck={false} value={setupCode}
                      onChange={(e) => setSetupCode(e.target.value)}
                      placeholder="Only needed to save keys now" className={`${inputCls} font-mono`} />
                  </div>
                </div>
        
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        {mpesaNote && <p className="mt-4 text-sm font-medium text-danger" role="alert">{mpesaNote}</p>}
        <div className="mt-6 flex gap-3">
          {step > 0 && <Secondary onClick={() => { setMpesaNote(""); setStep(step - 1); }} disabled={savingMpesa}>Back</Secondary>}
          {step < 3 ? (
            <Primary className="h-14 flex-1 text-[17px]" disabled={step === 1 && code.length !== 6} onClick={() => setStep(step + 1)}>
              Continue
            </Primary>
          ) : mpesaFilled ? (
            <Primary className="h-14 flex-1 text-[17px]" disabled={!mpesaReady || busy || savingMpesa} onClick={finishWithKeys}>
              {savingMpesa ? "Saving keys..." : "Save keys and open my shop"}
            </Primary>
          ) : (
            <Primary className="h-14 flex-1 text-[17px]" disabled={busy} onClick={() => finish(false)}>Open my shop</Primary>
          )}
        </div>
        {step === 3 && mpesaFilled && !mpesaReady && (
          <p className="mt-4 text-center text-sm text-muted">Fill in every field and the shop setup code, or skip for now and add them in Settings.</p>
        )}
        {step === 3 && mpesaFilled && (
          <button onClick={() => finish(false)} disabled={busy || savingMpesa}
            className="mx-auto mt-4 block text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline">
            Skip M-Pesa - open my shop without it
          </button>
        )}
        {step === 3 && !mpesaFilled && (
          <p className="mt-4 text-center text-sm text-muted">No keys handy? Skip this and add them later in Settings, then Online payments.</p>
        )}
        {step === 0 && (
          <button onClick={() => finish(true)} disabled={busy}
            className="mx-auto mt-6 block text-[15px] font-semibold text-accent hover:text-accent-hover">
            Just looking? Walk straight into the demo shop →
          </button>
        )}
      </div>
    </AuthFrame>
  );
}

/* ================================ The app ================================ */

const NAV: { id: Screen; label: string; icon: typeof ShoppingBasket }[] = [
  { id: "sell", label: "Sell", icon: ShoppingBasket },
  { id: "products", label: "Products", icon: Package },
  { id: "reports", label: "Reports", icon: TrendingUp },
  { id: "settings", label: "Settings", icon: SettingsIcon },
];

interface Toast { id: number; title: string; opts?: ToastOpts }
interface Flying { id: number; product: Product; from: DOMRect; dx: number; dy: number }

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<SaleWithItems[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [unlocked, setUnlocked] = useState(false);
  const [screen, setScreen] = useState<Screen>("sell");
  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [camera, setCamera] = useState<CameraState | null>(null);
  const [paying, setPaying] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [flying, setFlying] = useState<Flying[]>([]);
  const settingsRef = useRef<Settings | null>(null);
  const highlightTimer = useRef<number>(undefined);
  const reduced = useReducedMotion();
  const support = useRef(hardwareSupport()).current;
  const syncState = useSyncStatus();

  const refresh = useCallback(async () => {
    // One call, because the order matters: reading settings is what stocks a
    // brand new till, so the shelves must be read only after it has finished.
    const { settings: s, products: p, sales: allSales, expenses: e } = await readShop();
    settingsRef.current = s;
    setSettings(s); setProducts(p); setSales(allSales); setExpenses(e);
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { if (settings) document.documentElement.dataset.theme = settings.theme; }, [settings?.theme]);
  // The tab title carries the shop's name so it's honest wherever you are:
  // DukaOS - Njeri Mall, DukaOS - Mwangi Mart, etc.
  useEffect(() => {
    if (settings?.shopName) document.title = `DukaOS - ${settings.shopName}`;
    else document.title = "DukaOS";
  }, [settings?.shopName]);

  // The till keeps selling whether or not this ever reaches the shop. When a
  // sync does bring something back, the screens are told to re-read.
  useEffect(() => {
    let lastSeen = status().lastSyncAt;
    const stop = startAutoSync();
    const unsubscribe = subscribe(() => {
      const current = status();
      if (current.lastSyncAt && current.lastSyncAt !== lastSeen) {
        lastSeen = current.lastSyncAt;
        void refresh();
      }
    });
    return () => { stop(); unsubscribe(); };
  }, [refresh]);

  const toast = useCallback((title: string, opts?: ToastOpts) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, title, opts }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), opts?.onAction ? 7000 : 4500);
  }, []);

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    const current = settingsRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    await settingsRepo.save(next);
  }, []);

  const addToSale = useCallback((p: Product, el?: HTMLElement | null, viaScan = false) => {
    const cart = useCart.getState();
    const inBasket = cart.lines.find((l) => l.productId === p.id)?.qty ?? 0;
    if (p.stock <= 0) { toast(`You're out of ${p.name}.`, { detail: "It's on the restocking list in Reports." }); beep(settingsRef.current?.beep ?? true, false); return; }
    if (inBasket >= p.stock) { toast(`That's all the ${p.name} you have.`); return; }

    if (el && !reduced) {
      const from = el.getBoundingClientRect();
      const basket = document.getElementById("current-sale")?.getBoundingClientRect();
      if (basket && basket.left > from.left) {
        const id = Date.now() + Math.random();
        setFlying((f) => [...f, { id, product: p, from, dx: basket.left + 56 - from.left, dy: basket.top + 90 - from.top }]);
        setTimeout(() => setFlying((f) => f.filter((x) => x.id !== id)), 340);
      }
    }
    cart.add(p);
    if (viaScan) beep(settingsRef.current?.beep ?? true);
    setHighlightId(p.id);
    window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlightId(null), 650);
  }, [toast, reduced]);

  const productsRef = useRef(products);
  productsRef.current = products;
  const handleScannedCode = useCallback((code: string): string | null => {
    const clean = code.trim();
    if (!clean) return null;
    const found = productsRef.current.find((p) => p.barcode === clean);
    if (found) { addToSale(found, null, true); return found.name; }
    beep(settingsRef.current?.beep ?? true, false);
    toast(`Barcode ${clean} isn't in your products.`, {
      detail: "Add it now and it'll scan properly next time.",
      actionLabel: "Add it",
      onAction: () => setDrawer({ barcode: clean }),
    });
    return null;
  }, [addToSale, toast]);

  useBarcodeScanner(
    (scan) => handleScannedCode(scan.code),
    {
      enabled: Boolean(unlocked && settings?.setupDone && screen === "sell" && !drawer && !paying && !camera),
      prefix: settings?.scannerPrefix ?? "", suffix: settings?.scannerSuffix ?? "",
    },
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
      if (e.key === "/" && !typing) { e.preventDefault(); document.getElementById("sell-search")?.focus(); }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && useCart.getState().lines.length && screen === "sell") {
        e.preventDefault(); setPaying(true);
      }
      if (e.key === "Escape") { if (camera) setCamera(null); else if (drawer) setDrawer(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, camera, drawer]);

  if (!settings) {
    return (
      <div className="flex h-dvh bg-paper" aria-busy="true" aria-label="Opening the shop">
        <div className="hidden w-60 border-r border-line p-6 md:block">
          <div className="skeleton h-11 w-40 rounded-xl" />
          <div className="mt-10 space-y-3">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-12 rounded-xl" />)}</div>
        </div>
        <div className="flex-1 p-8">
          <div className="skeleton h-9 w-80 rounded-xl" />
          <div className="skeleton mt-4 h-5 w-64 rounded-lg" />
          <div className="mt-10 grid grid-cols-2 gap-5 sm:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => <div key={i} className="skeleton aspect-square rounded-xl" />)}
          </div>
        </div>
      </div>
    );
  }

  if (!settings.setupDone) {
    return <Setup onDone={async (patch) => {
      await saveSettings(patch);
      setUnlocked(true);
      toast(`Karibu, ${patch.owner ?? settings.owner}. The shelves are stocked.`, { tone: "success" });
    }} />;
  }
  if (!unlocked) {
    return (
      <Unlock
        settings={settings}
        onUnlock={() => setUnlocked(true)}
        onResetPasscode={async (patch) => {
          await saveSettings(patch);
          localStorage.removeItem("duka-demo-passcode");
          toast("Passcode reset. Welcome back.", { tone: "success" });
        }}
      />
    );
  }

  const ctx: AppCtx = {
    settings, products, sales, expenses,
    go: setScreen, toast, saveSettings, refresh, addToSale,
    openDrawer: setDrawer, openCamera: setCamera,
    openPayment: () => setPaying(true),
    highlightId,
    lock: () => setUnlocked(false),
    handleScannedCode,
  };

  const lowCount = products.filter((p) => p.stock <= p.lowAt).length;
  const sharing: { label: string; ok: boolean } = !syncState.deviceId
    ? { label: "Not paired with a shop", ok: false }
    : syncState.phase === "offline"
      ? { label: syncState.pending ? `${syncState.pending} waiting to share` : "Offline, selling normally", ok: false }
      : syncState.phase === "error"
        ? { label: "The shop's server said no", ok: false }
        : syncState.phase === "syncing"
          ? { label: "Sharing with the shop...", ok: true }
          : { label: syncState.lastSyncAt ? `Shared ${timeAgo(syncState.lastSyncAt)}` : "Paired, first share pending", ok: true };

  const hardware = [
    { icon: ScanBarcode, label: "Scanner ready", ok: true },
    { icon: Camera, label: support.camera ? "Camera available" : "No camera here", ok: support.camera },
    { icon: Printer, label: settings.printerName || "Browser print", ok: true },
    { icon: sharing.ok ? Cloudy : CloudOff, label: sharing.label, ok: sharing.ok },
  ];

  return (
    <div className="flex h-dvh overflow-hidden bg-paper">
      {/* ---- Sidebar ---- */}
      <aside className="hidden w-[76px] shrink-0 flex-col border-r border-line bg-paper md:flex xl:w-60">
        <div className="flex items-center gap-3 px-5 pb-7 pt-6 xl:px-6">
          <Logo size={40} />
          <div className="hidden min-w-0 xl:block">
            <p className="truncate text-[17px] font-bold leading-6">{settings.shopName}</p>
            <p className="truncate text-[13px] leading-[18px] text-muted">{settings.location}</p>
          </div>
        </div>
        <nav className="space-y-1 px-3" aria-label="Main">
          {NAV.map((item) => (
            <button key={item.id} onClick={() => setScreen(item.id)} aria-current={screen === item.id ? "page" : undefined}
              title={item.label}
              className={`relative flex h-12 w-full items-center gap-3 rounded-xl px-3.5 text-[15.5px] transition-colors xl:px-4 ${screen === item.id ? "font-semibold text-ink" : "text-muted hover:text-ink"}`}>
              {screen === item.id && (
                <>
                  <motion.span layoutId="nav-surface" transition={{ type: "spring", stiffness: 420, damping: 36 }} className="absolute inset-0 rounded-xl bg-surface-2" />
                  <motion.span layoutId="nav-marker" transition={{ type: "spring", stiffness: 420, damping: 36 }} className="absolute -left-3 top-1/2 h-6 w-[3.5px] -translate-y-1/2 rounded-full bg-accent" />
                </>
              )}
              <item.icon size={21} strokeWidth={screen === item.id ? 2.1 : 1.8} className="relative shrink-0" />
              <span className="relative hidden flex-1 text-left xl:block">{item.label}</span>
              {item.id === "products" && lowCount > 0 && (
                <span className="relative ml-auto hidden text-[13px] font-semibold text-warning xl:block" title={`${lowCount} running low`}>{lowCount}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="mt-auto px-5 pb-5 xl:px-6">
          <div className="hidden xl:block" aria-label="Hardware status">
            {hardware.map((h) => (
              <p key={h.label} className="flex items-center gap-2.5 py-1 text-[13px] text-muted">
                <h.icon size={15} />
                <span className="min-w-0 flex-1 truncate">{h.label}</span>
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${h.ok ? "bg-success" : "bg-line-strong"}`} />
              </p>
            ))}
          </div>
          <div className="mt-4 flex items-center gap-3 border-t border-line pt-4">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-bold text-accent">
              {settings.owner.charAt(0).toUpperCase()}
            </span>
            <span className="hidden min-w-0 flex-1 xl:block">
              <span className="block truncate text-sm font-semibold leading-5">{settings.owner}</span>
              <span className="block text-[12px] leading-4 text-muted">Works offline</span>
            </span>
            <button onClick={ctx.lock} aria-label="Lock the shop" title="Lock the shop"
              className="hidden h-9 w-9 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink xl:grid"><Lock size={16} /></button>
          </div>
          <div className="mt-3 hidden border-t border-line pt-3 text-center xl:block">
            <a href="https://zetustack.co.ke" target="_blank" rel="noopener noreferrer"
              className="text-[11px] leading-4 text-muted underline-offset-2 hover:text-accent hover:underline">
              Powered by Zetustack
            </a>
          </div>
        </div>
      </aside>

      {/* ---- Content ---- */}
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-line px-5 py-3 md:hidden">
          <Logo size={32} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold leading-5">{settings.shopName}</p>
            <p className="truncate text-[12px] text-muted">{settings.location}</p>
          </div>
          <span className="flex items-center gap-1.5 text-[12px] font-medium text-muted"><span className="h-2 w-2 rounded-full bg-success" /> Scanner ready</span>
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={screen} {...fadeRise} className="min-h-0 flex-1">
            {screen === "sell" ? <Sell ctx={ctx} /> : (
              <div className="h-full overflow-y-auto">
                {screen === "products" && <Products ctx={ctx} />}
                {screen === "reports" && <Reports ctx={ctx} />}
                {screen === "settings" && <SettingsScreen ctx={ctx} />}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* ---- Phone bottom bar, with scanning in the middle ---- */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex items-end justify-around border-t border-line bg-paper px-2 pb-[env(safe-area-inset-bottom)] pt-1.5 md:hidden" aria-label="Main">
        {NAV.slice(0, 2).map((item) => (
          <button key={item.id} onClick={() => setScreen(item.id)} aria-current={screen === item.id}
            className={`flex h-14 w-16 flex-col items-center justify-center gap-0.5 rounded-xl text-[12px] font-medium ${screen === item.id ? "text-accent" : "text-muted"}`}>
            <item.icon size={22} />{item.label}
          </button>
        ))}
        <button aria-label="Scan with camera"
          onClick={() => { setScreen("sell"); setCamera({ title: "Scan with camera", continuous: true, onCode: handleScannedCode }); }}
          className="-mt-5 grid h-14 w-14 place-items-center rounded-full bg-accent text-white shadow-[var(--shadow-floating)]">
          <ScanBarcode size={24} />
        </button>
        {NAV.slice(2).map((item) => (
          <button key={item.id} onClick={() => setScreen(item.id)} aria-current={screen === item.id}
            className={`flex h-14 w-16 flex-col items-center justify-center gap-0.5 rounded-xl text-[12px] font-medium ${screen === item.id ? "text-accent" : "text-muted"}`}>
            <item.icon size={22} />{item.label}
          </button>
        ))}
      </nav>

      {/* ---- Product flying to the basket ---- */}
      {flying.map((f) => (
        <motion.div key={f.id} className="pointer-events-none fixed z-[60] overflow-hidden rounded-xl border border-line-strong shadow-[var(--shadow-floating)]"
          style={{ left: f.from.left, top: f.from.top, width: f.from.width, height: f.from.height }}
          initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
          animate={{ x: f.dx, y: f.dy, scale: 0.24, opacity: 0.55, borderRadius: 28 }}
          transition={{ duration: 0.3, ease: EASE }}>
          <Thumb product={f.product} className="h-full w-full text-[16px]" />
        </motion.div>
      ))}

      <AnimatePresence>
        {drawer && <ProductDrawer key="drawer" ctx={ctx} drawer={drawer} onClose={() => setDrawer(null)} />}
        {paying && <PaymentDialog key="pay" ctx={ctx} onClose={() => setPaying(false)} />}
        {camera && <CameraDialog key="camera" ctx={ctx} camera={camera} onClose={() => setCamera(null)} />}
      </AnimatePresence>

      {/* ---- Toasts ---- */}
      <div className="pointer-events-none fixed bottom-24 right-4 z-[80] flex w-[min(380px,calc(100vw-32px))] flex-col gap-2.5 md:bottom-6 md:right-6" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} layout initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }}
              transition={{ duration: 0.22, ease: EASE }}
              className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-line bg-paper p-4 shadow-[var(--shadow-floating)]">
              {t.opts?.tone === "success" && <Check size={19} className="mt-0.5 shrink-0 text-success" />}
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-semibold leading-5">{t.title}</p>
                {t.opts?.detail && <p className="mt-0.5 text-sm leading-5 text-muted">{t.opts.detail}</p>}
                {t.opts?.onAction && (
                  <button className="mt-2 text-sm font-semibold text-accent hover:text-accent-hover"
                    onClick={() => { t.opts?.onAction?.(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>
                    {t.opts.actionLabel ?? "Undo"}
                  </button>
                )}
              </div>
              <button aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-surface"><X size={15} /></button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
