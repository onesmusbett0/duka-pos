import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Barcode, Camera, LayoutGrid, List, Minus, MoreHorizontal, Plus, ScanBarcode, Search, ShoppingBasket, X,
} from "lucide-react";
import { EASE, stagger } from "../lib/motion";
import { cartTotals, kes } from "../lib/money";
import type { Category, Product } from "../lib/db";
import { exportBackup, productsRepo } from "../lib/repositories";
import { useCart } from "../stores/cart";
import { Modal } from "./dialogs";
import {
  AnimatedMoney, PageHead, Primary, Secondary, Segmented, Thumb, greeting, inputCls, labelCls, stockLabel,
  type AppCtx,
} from "./shared";

const CATEGORIES = ["All", "Staples", "Fresh", "Drinks", "Pantry", "Home"] as const;

/* ================================ Sell ================================ */

export function Sell({ ctx }: { ctx: AppCtx }) {
  const cart = useCart();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("All");
  const [view, setView] = useState<"grid" | "list">(() => (localStorage.getItem("duka-sell-view") as "grid" | "list") || "grid");
  const [discountOpen, setDiscountOpen] = useState(false);
  const [discountText, setDiscountText] = useState("");
  const [backupHidden, setBackupHidden] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => localStorage.setItem("duka-sell-view", view), [view]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ctx.products.filter(
      (p) => (category === "All" || p.category === category) &&
        (!q || p.name.toLowerCase().includes(q) || p.barcode.includes(q)),
    );
  }, [ctx.products, category, search]);

  const lines = cart.lines.flatMap((l) => {
    const p = ctx.products.find((x) => x.id === l.productId);
    return p ? [{ product: p, qty: l.qty }] : [];
  });
  const totals = cartTotals(lines.map((l) => ({ price: l.product.price, qty: l.qty, vat: l.product.vat })), cart.discount, ctx.settings.vatEnabled);
  const backupDays = ctx.settings.lastBackupAt ? Math.floor((Date.now() - ctx.settings.lastBackupAt) / 86400000) : null;
  const showBackup = !backupHidden && (backupDays === null || backupDays > 7);

  function submitSearch() {
    const exact = ctx.products.find((p) => p.barcode === search.trim());
    const target = exact ?? visible[0];
    if (target) { ctx.addToSale(target); setSearch(""); }
    else if (search.trim()) ctx.toast(`Nothing matches "${search.trim()}".`, { detail: "Check the spelling, or add it as a new product." });
  }

  function clearWithUndo() {
    const before = { lines: cart.lines, discount: cart.discount };
    cart.clear();
    setDiscountOpen(false);
    ctx.toast("Sale cleared.", { actionLabel: "Undo", onAction: () => useCart.setState(before) });
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-[1320px] flex-col overflow-y-auto px-5 pb-24 sm:px-8 lg:overflow-hidden lg:pb-0">
      <div className="pt-7">
        <PageHead
          title={`${greeting()}, ${ctx.settings.owner}.`}
          helper="Ready to sell? Scan something, or tap it below."
          action={
            <Secondary onClick={() => ctx.openCamera({ title: "Scan with camera", continuous: true, onCode: ctx.handleScannedCode })} className="hidden sm:inline-flex">
              <Camera size={18} /> Scan with camera
            </Secondary>
          }
        />
      </div>

      <AnimatePresence>
        {showBackup && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: EASE }} className="overflow-hidden">
            <div className="mt-5 flex items-center gap-3 rounded-xl bg-surface px-4 py-3 text-sm">
              <p className="flex-1 text-muted">
                <span className="font-medium text-ink">A small housekeeping note:</span>{" "}
                {backupDays ? `your last backup was ${backupDays} days ago.` : "you haven't backed up yet."} Your shop lives in this browser, so a copy is worth having.
              </p>
              <button className="shrink-0 font-semibold text-accent hover:text-accent-hover"
                onClick={async () => { await exportBackup(); await ctx.refresh(); ctx.toast("Backup saved to your downloads.", { tone: "success" }); }}>
                Back up now
              </button>
              <button aria-label="Dismiss" onClick={() => setBackupHidden(true)} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2"><X size={16} /></button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-h-0 flex-1 flex-col gap-7 py-6 lg:flex-row">
        {/* ---- The shelves ---- */}
        <section className="flex min-w-0 flex-1 flex-col" aria-label="Products">
          <form onSubmit={(e) => { e.preventDefault(); submitSearch(); }}
            className="flex h-14 items-center gap-3 rounded-xl border border-line-strong bg-paper pl-4 pr-2 transition-colors focus-within:border-accent">
            <Search size={20} className="shrink-0 text-muted" />
            <input ref={searchRef} id="sell-search" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search the shop, or type a barcode" aria-label="Search products"
              className="h-full min-w-0 flex-1 bg-transparent text-[17px] outline-none" />
            {search && (
              <button type="button" aria-label="Clear search" onClick={() => setSearch("")} className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-surface"><X size={17} /></button>
            )}
            <button type="button" title="Test your scanner in Settings"
              onClick={() => { localStorage.setItem("duka-settings-panel", "hardware"); ctx.go("settings"); }}
              className="flex h-10 shrink-0 items-center gap-2 rounded-lg bg-surface px-3 text-[13px] font-medium text-muted transition-colors hover:text-ink">
              <Barcode size={19} />
              <span className="hidden items-center gap-1.5 xl:flex">
                <span className="h-2 w-2 rounded-full bg-success" /> Scanner ready
              </span>
            </button>
          </form>

          <div className="mt-4 flex items-end justify-between gap-4 border-b border-line">
            <div className="no-scrollbar -mb-px flex gap-1 overflow-x-auto" role="tablist" aria-label="Shelves">
              {CATEGORIES.map((c) => (
                <button key={c} role="tab" aria-selected={category === c} onClick={() => setCategory(c)}
                  className={`relative whitespace-nowrap px-3.5 pb-3 pt-2 text-[15px] transition-colors ${category === c ? "font-semibold text-ink" : "text-muted hover:text-ink"}`}>
                  {c}
                  {category === c && <motion.span layoutId="shelf-underline" transition={{ type: "spring", stiffness: 420, damping: 36 }} className="absolute inset-x-3 bottom-0 h-[2.5px] rounded-full bg-accent" />}
                </button>
              ))}
            </div>
            <div className="mb-2 flex shrink-0 items-center gap-1">
              {([["grid", LayoutGrid, "Grid view"], ["list", List, "List view, faster for scanning"]] as const).map(([v, Icon, label]) => (
                <button key={v} aria-label={label} aria-pressed={view === v} title={label} onClick={() => setView(v)}
                  className={`grid h-9 w-9 place-items-center rounded-lg transition-colors ${view === v ? "bg-surface-2 text-ink" : "text-muted hover:text-ink"}`}>
                  <Icon size={18} />
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 lg:overflow-y-auto lg:pr-2">
            {visible.length === 0 ? (
              <div className="py-20 text-center">
                <p className="text-[18px] font-semibold">Nothing here yet.</p>
                <p className="mx-auto mt-1.5 max-w-[320px] text-muted">
                  {search ? `The shop doesn't have "${search}" - yet.` : "This shelf is empty. Add your first product."}
                </p>
                <Primary className="mt-6" onClick={() => ctx.openDrawer({})}><Plus size={18} /> Add a product</Primary>
              </div>
            ) : view === "grid" ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-6 py-5 sm:grid-cols-3 xl:grid-cols-4">
                {visible.map((p, i) => {
                  const low = p.stock <= p.lowAt;
                  return (
                    <motion.button key={p.id} {...stagger(i)} whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }}
                      onClick={(e) => ctx.addToSale(p, e.currentTarget.querySelector("[data-thumb]") as HTMLElement)}
                      className="group text-left" aria-label={`Add ${p.name}, ${kes(p.price)}`}>
                      <span data-thumb className="relative block overflow-hidden rounded-xl border border-line bg-surface transition-colors group-hover:border-line-strong">
                        <Thumb product={p} className={`aspect-square w-full text-[16px] ${p.stock === 0 ? "opacity-45" : ""}`} />
                        {p.stock === 0 && <span className="absolute bottom-2 left-2 rounded-md bg-paper px-2 py-0.5 text-[12px] font-semibold text-danger">Out of stock</span>}
                      </span>
                      <span className="mt-2.5 block h-10 text-[15px] font-medium leading-5">{p.name}</span>
                      <span className="mt-0.5 flex items-baseline justify-between gap-2">
                        <span className="money">{kes(p.price)}</span>
                        {low && p.stock > 0 && <span className="text-[13px] font-medium text-warning">{p.stock} left</span>}
                      </span>
                    </motion.button>
                  );
                })}
              </div>
            ) : (
              <ul className="divide-y divide-line py-2">
                {visible.map((p) => (
                  <li key={p.id}>
                    <button onClick={(e) => ctx.addToSale(p, e.currentTarget.querySelector("[data-thumb]") as HTMLElement)}
                      className="flex w-full items-center gap-4 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-surface">
                      <span data-thumb className="block shrink-0 overflow-hidden rounded-lg border border-line"><Thumb product={p} className="h-12 w-12 text-[10px]" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{p.name}</span>
                        <span className="block font-mono text-[12px] text-muted">{p.barcode}</span>
                      </span>
                      {p.stock <= p.lowAt && <span className={`text-sm font-medium ${p.stock ? "text-warning" : "text-danger"}`}>{p.stock ? `${p.stock} left` : "Out of stock"}</span>}
                      <span className="money w-24 text-right">{kes(p.price)}</span>
                      <Plus size={18} className="text-muted" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* ---- Current sale ---- */}
        <aside id="current-sale" className="flex w-full shrink-0 flex-col rounded-xl bg-surface lg:w-[340px] xl:w-[390px]" aria-label="Current sale">
          <div className="flex items-baseline justify-between px-6 pb-4 pt-6">
            <h2 className="text-[20px] font-semibold leading-7">Current sale</h2>
            <span className="text-sm text-muted">{totals.itemCount ? `${totals.itemCount} ${totals.itemCount === 1 ? "item" : "items"}` : "New customer"}</span>
          </div>

          {cart.held.length > 0 && (
            <div className="mx-6 mb-4 rounded-xl border border-line bg-paper p-2">
              {cart.held.map((h) => (
                <div key={h.id} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 truncate"><span className="font-medium">On hold</span> <span className="text-muted">· {h.label}</span></span>
                  <button className="font-semibold text-accent" onClick={() => cart.recall(h.id)}>Bring back</button>
                  <button aria-label="Forget held sale" className="text-muted hover:text-ink" onClick={() => cart.dropHeld(h.id)}><X size={15} /></button>
                </div>
              ))}
            </div>
          )}

          <div className="min-h-[180px] flex-1 overflow-y-auto px-3 lg:min-h-0">
            {lines.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-8 py-12 text-center">
                <ShoppingBasket size={52} strokeWidth={1.1} className="text-line-strong" />
                <p className="mt-5 font-semibold">Nothing in the basket yet</p>
                <p className="mt-1.5 text-sm leading-5 text-muted">Scan the first item and it'll appear here. No need to click anything first.</p>
                <button className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-accent hover:text-accent-hover"
                  onClick={() => ctx.handleScannedCode(ctx.products[0]?.barcode ?? "")}>
                  <ScanBarcode size={17} /> Try a pretend scan
                </button>
              </div>
            ) : (
              <ul>
                <AnimatePresence initial={false}>
                  {lines.map(({ product: p, qty }) => (
                    <motion.li key={p.id} layout
                      initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16, height: 0 }}
                      transition={{ duration: 0.22, ease: EASE }}
                      className={`flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors duration-500 ${ctx.highlightId === p.id ? "bg-accent-soft" : "bg-transparent"}`}>
                      <span className="shrink-0 overflow-hidden rounded-lg border border-line"><Thumb product={p} className="h-12 w-12 text-[10px]" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium leading-5">{p.name}</span>
                        <span className="block text-[13px] text-muted">{kes(p.price)} each{p.stock <= p.lowAt ? ` · ${p.stock} on shelf` : ""}</span>
                      </span>
                      <span className="flex items-center rounded-lg border border-line bg-paper">
                        <button aria-label={`One fewer ${p.name}`} onClick={() => cart.setQty(p.id, qty - 1)} className="grid h-9 w-8 place-items-center text-muted hover:text-ink"><Minus size={15} /></button>
                        <motion.span key={qty} initial={{ scale: 1.25 }} animate={{ scale: 1 }} transition={{ duration: 0.16 }}
                          className="tnum w-6 text-center text-[15px] font-semibold">{qty}</motion.span>
                        <button aria-label={`One more ${p.name}`}
                          onClick={() => qty >= p.stock ? ctx.toast(`That's all the ${p.name} you have.`) : cart.setQty(p.id, qty + 1)}
                          className="grid h-9 w-8 place-items-center text-muted hover:text-ink"><Plus size={15} /></button>
                      </span>
                      <span className="money w-[76px] text-right text-[15px]">{kes(p.price * qty)}</span>
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            )}
          </div>

          <div className="border-t border-line px-6 py-5">
            {lines.length > 0 && !discountOpen && !cart.discount && (
              <button onClick={() => setDiscountOpen(true)} className="mb-3 text-sm font-medium text-accent hover:text-accent-hover">Add a discount</button>
            )}
            <AnimatePresence initial={false}>
              {discountOpen && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2, ease: EASE }} className="overflow-hidden">
                  <div className="mb-4 flex items-center gap-2">
                    <input autoFocus inputMode="numeric" value={discountText} aria-label="Discount in shillings"
                      onChange={(e) => setDiscountText(e.target.value.replace(/[^\d]/g, ""))}
                      placeholder="KES off" className="tnum h-11 min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 outline-none focus:border-accent" />
                    {[5, 10].map((pct) => (
                      <button key={pct} onClick={() => setDiscountText(String(Math.round((totals.subtotal * pct) / 100)))}
                        className="h-11 rounded-xl border border-line bg-paper px-3 text-sm font-medium hover:bg-surface">{pct}%</button>
                    ))}
                    <button onClick={() => { cart.setDiscount(Number(discountText) || 0); setDiscountOpen(false); }}
                      className="h-11 shrink-0 rounded-xl bg-ink px-4 text-sm font-semibold text-paper">Apply</button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <dl className="space-y-1.5 text-[15px]">
              <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tnum">{kes(totals.subtotal)}</dd></div>
              {totals.discount > 0 && (
                <div className="flex justify-between">
                  <dt className="text-muted">Discount <button className="ml-1 font-medium text-accent" onClick={() => { cart.setDiscount(0); setDiscountText(""); }}>remove</button></dt>
                  <dd className="tnum">−{kes(totals.discount)}</dd>
                </div>
              )}
              {ctx.settings.vatEnabled && (
                <div className="flex justify-between"><dt className="text-muted">VAT included (16%)</dt><dd className="tnum text-muted">{kes(totals.vatIncluded)}</dd></div>
              )}
              <div className="flex items-baseline justify-between pt-2.5">
                <dt className="font-semibold">Total</dt>
                <dd><AnimatedMoney value={totals.total} className="text-[28px] font-bold leading-8" /></dd>
              </div>
            </dl>

            <Primary className="mt-5 h-14 w-full text-[17px]" disabled={!lines.length} onClick={ctx.openPayment}>
              {lines.length ? `Charge ${kes(totals.total)}` : "Charge"}
            </Primary>
            <div className="mt-2 flex justify-center gap-2">
              <button disabled={!lines.length}
                onClick={() => {
                  cart.hold(`${totals.itemCount} items · ${new Date().toLocaleTimeString("en-KE", { hour: "numeric", minute: "2-digit" })}`);
                  ctx.toast("Sale put on hold. The next customer can come through.");
                }}
                className="h-11 rounded-xl px-4 text-sm font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40">
                Hold sale
              </button>
              <button disabled={!lines.length} onClick={clearWithUndo}
                className="h-11 rounded-xl px-4 text-sm font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40">
                Clear
              </button>
            </div>
            <p className="hidden text-center text-[12px] text-muted xl:block">Press <kbd className="font-mono">/</kbd> to search · <kbd className="font-mono">Ctrl + Enter</kbd> to charge</p>
          </div>
        </aside>
      </div>

      {lines.length > 0 && (
        <div className="fixed inset-x-4 bottom-[82px] z-30 lg:hidden">
          <Primary className="h-14 w-full shadow-[var(--shadow-floating)]" onClick={ctx.openPayment}>
            {totals.itemCount} items · Charge {kes(totals.total)}
          </Primary>
        </div>
      )}
    </div>
  );
}

/* ============================== Products ============================== */

export function Products({ ctx }: { ctx: AppCtx }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "low">("all");
  const [view, setView] = useState<"list" | "grid">(() => (localStorage.getItem("duka-products-view") as "list" | "grid") || "list");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const [newStock, setNewStock] = useState("");
  const [reason, setReason] = useState<"restock" | "adjustment">("restock");

  useEffect(() => localStorage.setItem("duka-products-view", view), [view]);
  const lowCount = ctx.products.filter((p) => p.stock <= p.lowAt).length;
  const visible = ctx.products.filter((p) => {
    const q = search.trim().toLowerCase();
    return (filter === "all" || p.stock <= p.lowAt) && (!q || p.name.toLowerCase().includes(q) || p.barcode.includes(q));
  });

  async function remove(p: Product) {
    await productsRepo.remove(p.id);
    await ctx.refresh();
    ctx.toast(`${p.name} is off the shelf.`, {
      actionLabel: "Undo",
      onAction: async () => { await productsRepo.save(p); await ctx.refresh(); },
    });
  }

  const menu = (p: Product) => (
    <div className="relative">
      <button aria-label={`More for ${p.name}`} aria-haspopup="menu" onClick={() => setMenuId(menuId === p.id ? null : p.id)}
        className="grid h-11 w-11 place-items-center rounded-full text-muted transition-colors hover:bg-surface hover:text-ink">
        <MoreHorizontal size={20} />
      </button>
      <AnimatePresence>
        {menuId === p.id && (
          <>
            <button aria-hidden="true" tabIndex={-1} className="fixed inset-0 z-10 cursor-default" onClick={() => setMenuId(null)} />
            <motion.div role="menu" initial={{ opacity: 0, scale: 0.97, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.15, ease: EASE }}
              className="absolute right-0 top-12 z-20 w-52 rounded-xl border border-line bg-paper p-1.5 shadow-[var(--shadow-floating)]">
              {[
                { label: "Edit", run: () => ctx.openDrawer({ product: p }) },
                { label: "Adjust stock", run: () => { setAdjusting(p); setNewStock(String(p.stock)); setReason("restock"); } },
                { label: "Delete", run: () => remove(p), danger: true },
              ].map((item) => (
                <button key={item.label} role="menuitem" onClick={() => { setMenuId(null); item.run(); }}
                  className={`flex h-11 w-full items-center rounded-lg px-3 text-left text-[15px] font-medium transition-colors hover:bg-surface ${item.danger ? "text-danger" : ""}`}>
                  {item.label}
                </button>
              ))}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-[1320px] px-5 pb-28 pt-7 sm:px-8 lg:pb-16">
      <PageHead
        title="Products"
        helper={`${ctx.products.length} products${lowCount ? ` · ${lowCount} ${lowCount === 1 ? "needs" : "need"} restocking` : " · the shelves look healthy"}`}
        action={<Primary onClick={() => ctx.openDrawer({})}><Plus size={18} /> Add product</Primary>}
      />

      <div className="mt-7 flex flex-wrap items-center gap-3">
        <div className="flex h-12 min-w-[220px] flex-1 items-center gap-3 rounded-xl border border-line-strong px-4 transition-colors focus-within:border-accent sm:max-w-md">
          <Search size={19} className="shrink-0 text-muted" />
          <input id="sell-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or barcode"
            aria-label="Search products" className="h-full min-w-0 flex-1 bg-transparent outline-none" />
        </div>
        <Segmented value={filter} onChange={setFilter} layoutKey="products-filter"
          options={[{ value: "all", label: "All" }, { value: "low", label: <>Low stock{lowCount > 0 && <span className="text-warning">{lowCount}</span>}</> }]} />
        <div className="ml-auto flex items-center gap-1">
          {([["grid", LayoutGrid, "Grid view"], ["list", List, "List view"]] as const).map(([v, Icon, label]) => (
            <button key={v} aria-label={label} aria-pressed={view === v} onClick={() => setView(v)}
              className={`grid h-10 w-10 place-items-center rounded-lg transition-colors ${view === v ? "bg-surface-2" : "text-muted hover:text-ink"}`}>
              <Icon size={18} />
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="py-24 text-center">
          <p className="text-[18px] font-semibold">{filter === "low" && !search ? "Nothing's running low." : "Nothing here yet."}</p>
          <p className="mx-auto mt-1.5 max-w-[340px] text-muted">
            {filter === "low" && !search ? "Every shelf has enough on it. Enjoy it while it lasts." : "Add your first product and it will show up here."}
          </p>
          {filter === "all" && <Primary className="mt-6" onClick={() => ctx.openDrawer({})}><Plus size={18} /> Add a product</Primary>}
        </div>
      ) : view === "list" ? (
        <div className="mt-5">
          <div className="hidden grid-cols-[1fr_130px_130px_170px_44px] gap-4 border-b border-line px-3 pb-2.5 text-[13px] font-medium text-muted md:grid">
            <span>Product</span><span>Shelf</span><span className="text-right">Price</span><span className="text-right">Stock</span><span />
          </div>
          <ul className="divide-y divide-line">
            {visible.map((p, i) => {
              const s = stockLabel(p);
              return (
                <motion.li key={p.id} {...stagger(i)} layout
                  className="grid grid-cols-[1fr_auto_44px] items-center gap-4 px-3 py-3 transition-colors hover:bg-surface md:grid-cols-[1fr_130px_130px_170px_44px]">
                  <button onClick={() => ctx.openDrawer({ product: p })} className="flex min-w-0 items-center gap-4 text-left">
                    <span className="shrink-0 overflow-hidden rounded-xl border border-line"><Thumb product={p} className="h-14 w-14 text-[11px]" /></span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.name}</span>
                      <span className="block truncate font-mono text-[12px] text-muted">{p.barcode || "No barcode yet"}</span>
                    </span>
                  </button>
                  <span className="hidden text-muted md:block">{p.category}</span>
                  <span className="money hidden text-right md:block">{kes(p.price)}</span>
                  <span className="text-right">
                    <span className="money block md:hidden">{kes(p.price)}</span>
                    <span className={`text-[15px] font-medium ${s.cls}`}>{s.text}</span>
                    {p.stock > p.lowAt && <span className="hidden text-[12px] text-muted md:block">warn below {p.lowAt}</span>}
                  </span>
                  {menu(p)}
                </motion.li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {visible.map((p, i) => {
            const s = stockLabel(p);
            return (
              <motion.div key={p.id} {...stagger(i)} layout className="relative">
                <button onClick={() => ctx.openDrawer({ product: p })} className="group block w-full text-left">
                  <span className="block overflow-hidden rounded-xl border border-line transition-colors group-hover:border-line-strong">
                    <Thumb product={p} className="aspect-square w-full text-[16px]" />
                  </span>
                  <span className="mt-3 block h-10 pr-8 text-[15px] font-medium leading-5">{p.name}</span>
                  <span className="mt-0.5 flex items-baseline justify-between">
                    <span className="money">{kes(p.price)}</span>
                    <span className={`text-[13px] font-medium ${s.cls}`}>{s.text}</span>
                  </span>
                </button>
                <span className="absolute -right-1 top-[calc(100%-76px)]">{menu(p)}</span>
              </motion.div>
            );
          })}
        </div>
      )}

      <AnimatePresence>
        {adjusting && (
          <Modal onClose={() => setAdjusting(null)} label="Adjust stock">
            <div className="p-8">
              <div className="flex items-center gap-4">
                <span className="overflow-hidden rounded-xl border border-line"><Thumb product={adjusting} className="h-16 w-16 text-[12px]" /></span>
                <div>
                  <h2 className="text-[20px] font-semibold leading-7">{adjusting.name}</h2>
                  <p className="text-muted">Duka thinks there are {adjusting.stock} on the shelf.</p>
                </div>
              </div>
              <div className="mt-7">
                <label className={labelCls} htmlFor="new-stock">How many are there really?</label>
                <div className="flex items-center gap-2">
                  <button aria-label="One fewer" onClick={() => setNewStock(String(Math.max(0, Number(newStock) - 1)))} className="grid h-14 w-12 place-items-center rounded-xl border border-line hover:bg-surface"><Minus size={18} /></button>
                  <input id="new-stock" autoFocus inputMode="numeric" value={newStock}
                    onChange={(e) => setNewStock(e.target.value.replace(/[^\d]/g, ""))}
                    className={`${inputCls} tnum h-14 flex-1 text-center text-[22px] font-bold`} />
                  <button aria-label="One more" onClick={() => setNewStock(String(Number(newStock) + 1))} className="grid h-14 w-12 place-items-center rounded-xl border border-line hover:bg-surface"><Plus size={18} /></button>
                </div>
                {Number(newStock) !== adjusting.stock && (
                  <p className="mt-2 text-sm text-muted">
                    That's {Number(newStock) > adjusting.stock ? `${Number(newStock) - adjusting.stock} more` : `${adjusting.stock - Number(newStock)} fewer`} than we thought.
                  </p>
                )}
              </div>
              <Segmented value={reason} onChange={setReason} layoutKey="adjust-reason" className="mt-6"
                options={[{ value: "restock", label: "A delivery came in" }, { value: "adjustment", label: "Just correcting the count" }]} />
              <div className="mt-8 flex gap-3">
                <Secondary className="flex-1" onClick={() => setAdjusting(null)}>Cancel</Secondary>
                <Primary className="flex-[2]" onClick={async () => {
                  await productsRepo.adjustStock(adjusting.id, Number(newStock) || 0, reason);
                  await ctx.refresh();
                  ctx.toast(`${adjusting.name}: ${Number(newStock) || 0} on the shelf now.`, { tone: "success" });
                  setAdjusting(null);
                }}>Save stock</Primary>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  );
}

export type { Category };
