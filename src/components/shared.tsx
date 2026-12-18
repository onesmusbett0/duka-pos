import { useEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion } from "motion/react";
import { kes } from "../lib/money";
import type { Expense, Product, SaleWithItems, Settings } from "../lib/db";

export type Screen = "sell" | "products" | "reports" | "settings";
export interface ToastOpts { detail?: string; actionLabel?: string; onAction?: () => void; tone?: "plain" | "success" }
export interface DrawerState { product?: Product; barcode?: string }
export interface CameraState {
  title: string;
  continuous: boolean;
  /** Return a friendly name to float over the frame, or null if unknown. */
  onCode: (code: string) => string | null;
}

export interface AppCtx {
  settings: Settings;
  products: Product[];
  sales: SaleWithItems[];
  expenses: Expense[];
  go: (s: Screen) => void;
  toast: (title: string, opts?: ToastOpts) => void;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
  refresh: () => Promise<void>;
  addToSale: (p: Product, el?: HTMLElement | null, viaScan?: boolean) => void;
  openDrawer: (d: DrawerState) => void;
  openCamera: (c: CameraState) => void;
  openPayment: () => void;
  highlightId: string | null;
  lock: () => void;
  handleScannedCode: (code: string) => string | null;
}

export const inputCls =
  "h-12 w-full rounded-xl border border-line bg-paper px-3.5 text-[16px] outline-none transition-colors placeholder:text-muted focus:border-accent";
export const labelCls = "mb-1.5 block text-sm font-medium text-ink";
export const hintCls = "mt-1.5 text-sm leading-5 text-muted";

export function Primary({ children, className = "", ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={`inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-[16px] font-semibold text-white transition-colors hover:bg-accent-hover active:bg-accent-pressed disabled:bg-surface-2 disabled:text-muted ${className}`}
    >
      {children}
    </button>
  );
}

export function Secondary({ children, className = "", ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={`inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-line-strong bg-paper px-5 text-[16px] font-medium text-ink transition-colors hover:bg-surface disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

export function TextButton({ children, className = "", ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className={`inline-flex items-center gap-1.5 font-medium text-accent transition-colors hover:text-accent-hover ${className}`}>
      {children}
    </button>
  );
}

/** The duka mark: a terracotta awning over a simple shopfront. */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
      <path d="M7 14.5 10 6h28l3 8.5c0 3-2.2 5-5.2 5-2.4 0-4.3-1.3-5.1-3.2-.8 1.9-2.7 3.2-5.1 3.2h-3.2c-2.4 0-4.3-1.3-5.1-3.2-.8 1.9-2.7 3.2-5.1 3.2C9.2 19.5 7 17.5 7 14.5Z" fill="var(--accent)" />
      <path d="M11 23v16a3 3 0 0 0 3 3h20a3 3 0 0 0 3-3V23" fill="none" stroke="var(--ink)" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M19 42V30.5A2.5 2.5 0 0 1 21.5 28h5A2.5 2.5 0 0 1 29 30.5V42" fill="none" stroke="var(--ink)" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="26.6" cy="35.4" r="1.3" fill="var(--accent)" />
    </svg>
  );
}

const TILE_TONES = [
  ["#f4e7d7", "#9a6530"], ["#e8ede1", "#5d7350"], ["#f8e8de", "#b05a34"],
  ["#efe8d6", "#8a7434"], ["#f1e5e0", "#9a5b52"], ["#e6ebe4", "#52706a"],
];

/**
 * A product picture, in order of preference: the owner's own photo (a blob
 * from IndexedDB), a photo taken on the other till (shown from storage until it
 * is cached locally), the built-in photo or illustration, then a soft letter tile. There's
 * never a broken-image icon.
 */
export function Thumb({ product, className = "" }: { product: Pick<Product, "name" | "imageSheet" | "imageIndex" | "imageBlob" | "photoUrl">; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!product.imageBlob) { setUrl(null); return; }
    const u = URL.createObjectURL(product.imageBlob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [product.imageBlob]);

  if (url) return <img src={url} alt="" className={`object-cover ${className}`} />;
  if (product.photoUrl) return <img src={product.photoUrl} alt="" className={`object-cover ${className}`} />;
  if (product.imageSheet) {
    const i = product.imageIndex ?? 0;
    const extension = product.imageSheet.startsWith("illustration-") ? "svg" : "jpg";
    return (
      <div
        role="img" aria-label={product.name} className={className}
        style={{
          backgroundImage: `url(/products/${product.imageSheet}.${extension})`,
          backgroundSize: "307% 307%",
          backgroundPosition: `${(i % 3) * 50}% ${Math.floor(i / 3) * 50}%`,
          backgroundColor: "#faf8f5",
        }}
      />
    );
  }
  const [bg, fg] = TILE_TONES[[...product.name].reduce((a, c) => a + c.charCodeAt(0), 0) % TILE_TONES.length];
  return (
    <div role="img" aria-label={product.name} className={`relative flex items-center justify-center overflow-hidden ${className}`} style={{ background: bg }}>
      <span className="text-[2.2em] font-bold leading-none" style={{ color: fg }}>{product.name.trim().charAt(0).toUpperCase()}</span>
      <span className="absolute bottom-[10%] flex h-[9%] items-stretch gap-[2px] opacity-30" aria-hidden="true">
        {[2, 1, 3, 1, 2, 4, 1, 2, 1, 3].map((w, i) => (
          <span key={i} style={{ width: w, background: fg }} />
        ))}
      </span>
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 ${checked ? "bg-accent" : "bg-line-strong"}`}
    >
      <motion.span
        layout transition={{ type: "spring", stiffness: 500, damping: 32 }}
        className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow-sm ${checked ? "right-1" : "left-1"}`}
      />
    </button>
  );
}

export function Segmented<T extends string>({
  value, onChange, options, layoutKey, className = "",
}: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; layoutKey: string; className?: string;
}) {
  return (
    <div className={`inline-flex rounded-xl bg-surface-2 p-1 ${className}`} role="tablist">
      {options.map((o) => (
        <button
          key={o.value} role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)}
          className={`relative h-9 rounded-lg px-3.5 text-sm font-medium transition-colors ${value === o.value ? "text-ink" : "text-muted hover:text-ink"}`}
        >
          {value === o.value && (
            <motion.span layoutId={layoutKey} transition={{ type: "spring", stiffness: 420, damping: 34 }}
              className="absolute inset-0 rounded-lg bg-paper shadow-[0_1px_4px_rgb(60_40_20/0.12)]" />
          )}
          <span className="relative flex items-center gap-1.5">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Money that rolls to its new value instead of jumping. 250ms, tops. */
export function AnimatedMoney({ value, className = "" }: { value: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const previous = useRef(value);
  useEffect(() => {
    const controls = animate(previous.current, value, {
      duration: 0.25, ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => setShown(v),
    });
    previous.current = value;
    return () => controls.stop();
  }, [value]);
  return <span className={`tnum ${className}`}>{kes(Math.round(shown))}</span>;
}

export function PageHead({ title, helper, action }: { title: string; helper?: string; action?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em]">{title}</h1>
        {helper && <p className="mt-1 text-[16px] leading-6 text-muted">{helper}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-3">{action}</div>}
    </header>
  );
}

/**
 * How a shelf count reads.
 *
 * A count below zero is not a bug to hide: it means both tills sold the same
 * packet while they were apart, and the number is exactly how many short the
 * shelf is. Saying so is more useful than rounding it up to "out of stock".
 */
export const stockLabel = (p: Product) =>
  p.stock < 0 ? { text: `${-p.stock} short`, cls: "text-danger" }
  : p.stock === 0 ? { text: "Out of stock", cls: "text-danger" }
  : p.stock <= p.lowAt ? { text: `${p.stock} left`, cls: "text-warning" }
  : { text: `${p.stock} in stock`, cls: "text-muted" };

export const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

export const sameDay = (a: number, b: Date) => {
  const d = new Date(a);
  return d.getFullYear() === b.getFullYear() && d.getMonth() === b.getMonth() && d.getDate() === b.getDate();
};

export const dayStart = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  d.setHours(0, 0, 0, 0);
  return d;
};
