import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Bluetooth, Camera, Check, CloudOff, Cloudy, Download, Link2, Lock, Moon, Plus, Printer, RefreshCw, ScanBarcode, Sun, Upload, Unlink, Usb,
} from "lucide-react";
import { EASE, stagger } from "../lib/motion";
import { kes } from "../lib/money";
import { hashPasscode, uid, verifyPasscode, type SaleWithItems } from "../lib/db";
import { expensesRepo, exportBackup, importBackup, resetDemoData } from "../lib/repositories";
import { beep, connectPrinter, directPrinter, hardwareSupport, receiptText } from "../lib/hardware";
import { downloadReceiptPdf } from "../lib/receiptPdf";
import { timeAgo } from "../lib/timeAgo";
import { enrollTill, isPaired, sync, unpair } from "../lib/sync/engine";
import { refreshPaymentCheck, shopPayments, type ShopPayments } from "../lib/payments";
import {
  darajaStatus, removeDarajaKeys, saveDarajaKeys, testDarajaKeys,
  type DarajaInput, type DarajaStatus,
} from "../lib/darajaKeys";
import { useBarcodeScanner, guessFormat, type ScanEvent } from "../hooks/useBarcodeScanner";
import { useSyncStatus } from "../hooks/useSyncStatus";
import { Modal } from "./dialogs";
import {
  AnimatedMoney, PageHead, Primary, Secondary, Segmented, Thumb, Toggle, dayStart, hintCls, inputCls, labelCls, sameDay, stockLabel,
  type AppCtx,
} from "./shared";

/* =============================== Reports =============================== */

type Range = "today" | "week" | "month";

function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length < 3) return points.map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`).join(" ");
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
    d += ` C${p1.x + (p2.x - p0.x) / 6},${p1.y + (p2.y - p0.y) / 6} ${p2.x - (p3.x - p1.x) / 6},${p2.y - (p3.y - p1.y) / 6} ${p2.x},${p2.y}`;
  }
  return d;
}

function Chart({ data, range }: { data: { label: string; full: string; value: number }[]; range: Range }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 920, H = 300, PAD = { l: 66, r: 16, t: 18, b: 34 };
  const max = Math.max(1000, ...data.map((d) => d.value)) * 1.15;
  const points = data.map((d, i) => ({
    x: PAD.l + (i / Math.max(1, data.length - 1)) * (W - PAD.l - PAD.r),
    y: PAD.t + (1 - d.value / max) * (H - PAD.t - PAD.b),
  }));
  const line = smoothPath(points);
  const step = range === "month" ? 4 : range === "today" ? 3 : 1;
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Sales chart">
        {[0, 0.5, 1].map((f) => {
          const y = PAD.t + f * (H - PAD.t - PAD.b);
          return (
            <g key={f}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke="var(--line)" strokeWidth="1" />
              <text x={PAD.l - 10} y={y + 4} textAnchor="end" fontSize="12" fill="var(--muted)" className="tnum">
                {Math.round(max * (1 - f)).toLocaleString("en-KE")}
              </text>
            </g>
          );
        })}
        <motion.path key={`fill-${range}`} d={`${line} L${points[points.length - 1].x},${H - PAD.b} L${points[0].x},${H - PAD.b} Z`}
          fill="var(--accent)" initial={{ opacity: 0 }} animate={{ opacity: 0.07 }} transition={{ duration: 0.3, delay: 0.1 }} />
        <motion.path key={range} d={line} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round"
          initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.3, ease: EASE }} />
        {data.map((d, i) => (
          <g key={i}>
            {(range === "week" || hover === i) && (
              <circle cx={points[i].x} cy={points[i].y} r={hover === i ? 5.5 : 3.5} fill="var(--paper)" stroke="var(--accent)" strokeWidth="2.5" />
            )}
            {i % step === 0 && (
              <text x={points[i].x} y={H - 10} textAnchor="middle" fontSize="12.5" fill="var(--muted)">{d.label}</text>
            )}
            <rect x={points[i].x - 18} y={0} width="36" height={H} fill="transparent"
              onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
          </g>
        ))}
        {hover !== null && <line x1={points[hover].x} x2={points[hover].x} y1={PAD.t} y2={H - PAD.b} stroke="var(--line-strong)" strokeDasharray="3 4" />}
      </svg>
      <AnimatePresence>
        {hover !== null && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}
            className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-xl border border-line bg-paper px-3.5 py-2.5 shadow-[var(--shadow-floating)]"
            style={{ left: `${Math.min(90, Math.max(10, (points[hover].x / W) * 100))}%`, top: 0 }}>
            <p className="money whitespace-nowrap">{kes(data[hover].value)}</p>
            <p className="whitespace-nowrap text-[12px] text-muted">{data[hover].full}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Reports({ ctx }: { ctx: AppCtx }) {
  const [range, setRange] = useState<Range>("today");
  const [closing, setClosing] = useState(false);
  const [counted, setCounted] = useState("");
  const [closed, setClosed] = useState(() => localStorage.getItem("duka-closed") === new Date().toDateString());
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [expenseLabel, setExpenseLabel] = useState("");
  const [expenseAmount, setExpenseAmount] = useState("");

  const from = range === "today" ? dayStart(0).getTime() : range === "week" ? dayStart(6).getTime() : dayStart(27).getTime();
  const period = ctx.sales.filter((s) => s.createdAt >= from);
  const total = period.reduce((a, s) => a + s.total, 0);
  const yesterday = ctx.sales.filter((s) => sameDay(s.createdAt, dayStart(1)));
  const lastWeek = ctx.sales.filter((s) => s.createdAt >= dayStart(13).getTime() && s.createdAt < dayStart(6).getTime());

  const chart = useMemo(() => {
    if (range === "today") {
      return Array.from({ length: 18 }, (_, i) => {
        const hour = i + 5;
        const value = period.filter((s) => new Date(s.createdAt).getHours() === hour).reduce((a, s) => a + s.total, 0);
        const label = hour === 12 ? "12pm" : hour > 12 ? `${hour - 12}pm` : `${hour}am`;
        return { label, full: `Today, ${label} - ${hour + 1 > 12 ? `${hour + 1 - 12}pm` : `${hour + 1}am`}`, value };
      });
    }
    const days = range === "week" ? 7 : 28;
    return Array.from({ length: days }, (_, i) => {
      const date = dayStart(days - 1 - i);
      return {
        label: range === "week" ? date.toLocaleDateString("en-KE", { weekday: "short" }) : date.toLocaleDateString("en-KE", { day: "numeric", month: "short" }),
        full: date.toLocaleDateString("en-KE", { weekday: "long", day: "numeric", month: "long" }),
        value: ctx.sales.filter((s) => sameDay(s.createdAt, date)).reduce((a, s) => a + s.total, 0),
      };
    });
  }, [range, period, ctx.sales]);

  const bestDay = [...chart].sort((a, b) => b.value - a.value)[0];
  const comparison =
    range === "today"
      ? `${period.length} sales so far. Yesterday closed at ${kes(yesterday.reduce((a, s) => a + s.total, 0))} across ${yesterday.length} sales.`
      : range === "week"
        ? (() => {
            const before = lastWeek.reduce((a, s) => a + s.total, 0);
            const diff = total - before;
            return diff >= 0
              ? `${kes(diff)} more than the week before, across ${period.length} sales. ${bestDay?.full.split(",")[0]} was your best day.`
              : `${kes(-diff)} quieter than the week before. ${bestDay?.full.split(",")[0]} still did well, at ${kes(bestDay?.value ?? 0)}.`;
          })()
        : `${period.length} sales in four weeks. Your best day was ${bestDay?.full}, at ${kes(bestDay?.value ?? 0)}.`;

  const payments = [
    { name: "M-Pesa", value: period.reduce((a, s) => a + (s.payment === "M-Pesa" ? s.total : s.mpesaPart ?? 0), 0), colour: "var(--success)" },
    { name: "Cash", value: period.reduce((a, s) => a + (s.payment === "Cash" ? s.total : s.cashPart ?? 0), 0), colour: "var(--accent)" },
  ];
  const items = period.flatMap((s) => s.items);
  const stockCost = items.reduce((a, i) => a + i.cost * i.qty, 0);
  const expenses = ctx.expenses.filter((e) => e.createdAt >= from);
  const expenseTotal = expenses.reduce((a, e) => a + e.amount, 0);
  const profit = total - stockCost - expenseTotal;
  const best = [...items.reduce((map, i) => {
    const row = map.get(i.productId) ?? { id: i.productId, name: i.name, qty: 0, revenue: 0 };
    row.qty += i.qty; row.revenue += i.price * i.qty;
    return map.set(i.productId, row);
  }, new Map<string, { id: string; name: string; qty: number; revenue: number }>()).values()]
    .sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  const low = ctx.products.filter((p) => p.stock <= p.lowAt).sort((a, b) => a.stock - b.stock);
  const expectedCash = ctx.sales.filter((s) => s.createdAt >= dayStart(0).getTime())
    .reduce((a, s) => a + (s.payment === "Cash" ? s.total : s.cashPart ?? 0), 0);

  function exportCsv() {
    const rows = [["Receipt", "Date", "Time", "Items", "Subtotal", "Discount", "VAT included", "Total", "Paid by", "M-Pesa code"],
      ...period.map((s) => [s.receiptNo, new Date(s.createdAt).toISOString().slice(0, 10),
        new Date(s.createdAt).toLocaleTimeString("en-KE"), s.items.map((i) => `${i.qty} x ${i.name}`).join("; "),
        s.subtotal, s.discount, s.vatIncluded, s.total, s.payment, s.mpesaCode ?? ""])];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `duka-sales-${range}.csv`; a.click();
    URL.revokeObjectURL(url);
    ctx.toast("CSV saved. Excel and Sheets will both open it.", { tone: "success" });
  }

  return (
    <div className="mx-auto w-full max-w-[1320px] px-5 pb-28 pt-7 sm:px-8 lg:pb-16">
      <PageHead title="Reports" helper="The simple numbers, in plain words."
        action={<>
          <Secondary onClick={exportCsv}><Download size={17} /> Export CSV</Secondary>
          <Primary onClick={() => { setCounted(""); setClosing(true); }}>Close the day</Primary>
        </>} />

      <section className="mt-10" aria-label="Sales">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div>
            <h2 className="text-[20px] font-semibold leading-7">
              {range === "today" ? "How is today going?" : range === "week" ? "How was the week?" : "How were the last four weeks?"}
            </h2>
            <p className="mt-2"><AnimatedMoney value={total} className="text-[52px] font-bold leading-[58px] tracking-[-0.02em]" /></p>
            <p className="mt-2 max-w-[560px] text-muted">{comparison}</p>
          </div>
          <Segmented value={range} onChange={setRange} layoutKey="reports-range"
            options={[{ value: "today", label: "Today" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
        </div>
        <div className="mt-6 border-y border-line py-4">
          <Chart data={chart} range={range} />
        </div>
        {closed && <p className="mt-4 flex items-center gap-2 text-sm font-medium text-success"><Check size={16} /> Today is closed and counted. See you tomorrow, {ctx.settings.owner}.</p>}
      </section>

      <div className="mt-12 grid gap-12 lg:grid-cols-3">
        <section aria-label="Best sellers">
          <h3 className="text-[18px] font-semibold">Best sellers</h3>
          <p className="mt-1 text-sm text-muted">What's earning its shelf space.</p>
          <ul className="mt-5 space-y-1">
            {best.map((b, i) => {
              const p = ctx.products.find((x) => x.id === b.id);
              return (
                <motion.li key={b.id} {...stagger(i)} className="flex items-center gap-3.5 rounded-xl px-2 py-2 hover:bg-surface">
                  <span className="w-4 text-sm font-semibold text-muted">{i + 1}</span>
                  <span className="overflow-hidden rounded-lg border border-line"><Thumb product={p ?? { name: b.name }} className="h-12 w-12 text-[10px]" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{b.name}</span>
                    <span className="block text-[13px] text-muted">{b.qty} sold</span>
                  </span>
                  <span className="money text-[15px]">{kes(b.revenue)}</span>
                </motion.li>
              );
            })}
            {!best.length && <li className="text-muted">No sales in this stretch yet.</li>}
          </ul>
        </section>

        <section aria-label="Payments and profit">
          <h3 className="text-[18px] font-semibold">How people paid</h3>
          <p className="mt-1 text-sm text-muted">M-Pesa does most of the heavy lifting.</p>
          <div className="mt-6 flex h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
            {payments.map((p) => (
              <motion.span key={p.name} animate={{ width: `${total ? (p.value / total) * 100 : 0}%` }}
                transition={{ duration: 0.3, ease: EASE }} style={{ background: p.colour }} />
            ))}
          </div>
          <ul className="mt-4 divide-y divide-line">
            {payments.map((p) => (
              <li key={p.name} className="flex items-center gap-2.5 py-3 text-[15px]">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.colour }} />
                <span className="flex-1">{p.name}</span>
                <span className="text-muted">{total ? Math.round((p.value / total) * 100) : 0}%</span>
                <span className="money w-28 text-right">{kes(p.value)}</span>
              </li>
            ))}
          </ul>

          <h3 className="mt-9 text-[18px] font-semibold">What's left over</h3>
          <dl className="mt-3 space-y-2 text-[15px]">
            <div className="flex justify-between"><dt className="text-muted">Sales</dt><dd className="tnum">{kes(total)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">What the stock cost you</dt><dd className="tnum">−{kes(stockCost)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Expenses</dt><dd className="tnum">−{kes(expenseTotal)}</dd></div>
            <div className="flex items-baseline justify-between border-t border-line pt-3">
              <dt className="font-semibold">Estimated profit</dt>
              <dd><AnimatedMoney value={profit} className={`text-[22px] font-bold ${profit < 0 ? "text-danger" : ""}`} /></dd>
            </div>
          </dl>
          {expenses.length > 0 && (
            <ul className="mt-3 space-y-1 text-[13px] text-muted">
              {expenses.slice(0, 3).map((e) => <li key={e.id}>{e.label} · {kes(e.amount)}</li>)}
            </ul>
          )}
          {expenseOpen ? (
            <form className="mt-4 space-y-2" onSubmit={async (e) => {
              e.preventDefault();
              if (!expenseLabel.trim() || !Number(expenseAmount)) return;
              await expensesRepo.add(expenseLabel.trim(), Number(expenseAmount));
              await ctx.refresh(); setExpenseOpen(false); setExpenseLabel(""); setExpenseAmount("");
              ctx.toast("Expense noted down.", { tone: "success" });
            }}>
              <input autoFocus value={expenseLabel} onChange={(e) => setExpenseLabel(e.target.value)} placeholder="Boda delivery, KPLC tokens…" className={inputCls} aria-label="What was it for?" />
              <div className="flex gap-2">
                <input inputMode="numeric" value={expenseAmount} onChange={(e) => setExpenseAmount(e.target.value.replace(/[^\d]/g, ""))} placeholder="KES" className={`${inputCls} tnum flex-1`} aria-label="Amount" />
                <Primary type="submit" className="h-12">Save</Primary>
              </div>
            </form>
          ) : (
            <button onClick={() => setExpenseOpen(true)} className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-accent"><Plus size={16} /> Note an expense</button>
          )}
        </section>

        <section aria-label="Needs restocking">
          <h3 className="text-[18px] font-semibold">Needs restocking</h3>
          <p className="mt-1 text-sm text-muted">Worth a call to your supplier.</p>
          <ul className="mt-5 space-y-1">
            {low.map((p, i) => (
              <motion.li key={p.id} {...stagger(i)}>
                <button onClick={() => ctx.openDrawer({ product: p })} className="flex w-full items-center gap-3.5 rounded-xl px-2 py-2 text-left hover:bg-surface">
                  <span className="overflow-hidden rounded-lg border border-line"><Thumb product={p} className="h-12 w-12 text-[10px]" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{p.name}</span>
                    <span className={`block text-[13px] font-medium ${stockLabel(p).cls}`}>{stockLabel(p).text} · warn below {p.lowAt}</span>
                  </span>
                </button>
              </motion.li>
            ))}
            {!low.length && <li className="text-muted">Nothing's running low. The shelves are happy.</li>}
          </ul>
          {low.some((p) => p.stock < 0) && (
            <p className="mt-4 rounded-xl bg-surface p-4 text-[15px] leading-6 text-muted">
              Anything marked "short" was sold on both tills at the same time, while they were apart. The number
              is exactly how many you are over - count the shelf and set the count, and the two tills agree again.
            </p>
          )}

          <h3 className="mt-9 text-[18px] font-semibold">Recent sales</h3>
          <ul className="mt-3 divide-y divide-line">
            {ctx.sales.slice(0, 5).map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-3 text-[15px]">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{kes(s.total)} <span className="font-normal text-muted">· {s.payment}</span></span>
                  <span className="block truncate text-[13px] text-muted">
                    {new Date(s.createdAt).toLocaleTimeString("en-KE", { hour: "numeric", minute: "2-digit" })} · {s.items.map((i) => i.name).join(", ")}
                  </span>
                </span>
                <button aria-label={`Print receipt ${s.receiptNo}`} title="Print this receipt again"
                  onClick={() => directPrinter.print(s, ctx.settings)}
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted hover:bg-surface hover:text-ink"><Printer size={17} /></button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <AnimatePresence>
        {closing && (
          <Modal onClose={() => setClosing(false)} label="Close the day">
            <div className="p-8 sm:p-9">
              <h2 className="text-[24px] font-bold leading-8">Let's close the day</h2>
              <p className="mt-1.5 text-muted">Count the cash in the drawer. Duka will do the comparing - no judgement either way.</p>
              <dl className="mt-7 space-y-2.5 rounded-xl bg-surface p-5 text-[15px]">
                <div className="flex justify-between"><dt className="text-muted">Cash sales today</dt><dd className="money">{kes(expectedCash)}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Paid by M-Pesa</dt><dd className="tnum">{kes(ctx.sales.filter((s) => s.createdAt >= dayStart(0).getTime()).reduce((a, s) => a + s.total, 0) - expectedCash)}</dd></div>
                <div className="flex justify-between border-t border-line pt-2.5"><dt className="font-semibold">The drawer should hold</dt><dd className="money text-[18px]">{kes(expectedCash)}</dd></div>
              </dl>
              <div className="mt-6">
                <label className={labelCls} htmlFor="counted">What did you count?</label>
                <input id="counted" autoFocus inputMode="numeric" value={counted}
                  onChange={(e) => setCounted(e.target.value.replace(/[^\d]/g, ""))}
                  placeholder={String(expectedCash)} className={`${inputCls} tnum h-14 text-[22px] font-bold`} />
                {counted !== "" && (
                  <p className={`mt-2.5 font-medium ${Number(counted) === expectedCash ? "text-success" : Number(counted) > expectedCash ? "text-success" : "text-warning"}`}>
                    {Number(counted) === expectedCash
                      ? "Spot on. Every shilling accounted for."
                      : Number(counted) > expectedCash
                        ? `${kes(Number(counted) - expectedCash)} over - someone may have left their change.`
                        : `${kes(expectedCash - Number(counted))} short. It happens; check for an unrecorded boda fare.`}
                  </p>
                )}
              </div>
              <div className="mt-8 flex gap-3">
                <Secondary className="flex-1" onClick={() => setClosing(false)}>Not yet</Secondary>
                <Primary className="flex-[2]" onClick={() => {
                  localStorage.setItem("duka-closed", new Date().toDateString());
                  setClosed(true); setClosing(false);
                  ctx.toast("Day closed. Asante for today, " + ctx.settings.owner + ".", { tone: "success" });
                }}>Close the day</Primary>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  );
}

/* =============================== Settings =============================== */

const PANELS = [
  ["shop", "Shop details"], ["receipts", "Receipts"], ["vat", "VAT and eTIMS"],
  ["hardware", "Hardware"], ["sync", "Two tills"], ["payments", "Online payments"], ["backup", "Backup and restore"], ["passcode", "Passcode and theme"],
] as const;
type Panel = (typeof PANELS)[number][0];

/** Pairing a till with the shop, and the state of the shared copy. */
function SyncPanel({ ctx }: { ctx: AppCtx }) {
  const sync_ = useSyncStatus();
  const [code, setCode] = useState("");
  const [name, setName] = useState(ctx.settings.till ? `Till ${ctx.settings.till}` : "Counter");
  const [adopt, setAdopt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function pair() {
    setBusy(true); setNote("");
    try {
      const result = await enrollTill(code, name, { adopt });
      await ctx.refresh();
      ctx.toast("This till is now part of the shop.", {
        tone: "success",
        detail: `Sent ${result.pushed} ${result.pushed === 1 ? "change" : "changes"} up and brought ${result.pulled} back.`,
      });
      setCode("");
    } catch (error) {
      setNote((error as Error).message);
    } finally { setBusy(false); }
  }

  async function now() {
    setBusy(true); setNote("");
    try {
      const result = await sync();
      await ctx.refresh();
      ctx.toast(result.pushed || result.pulled ? "Shop brought up to date." : "Already up to date.", { tone: "success" });
    } catch (error) {
      setNote((error as Error).message);
    } finally { setBusy(false); }
  }

  const paired = Boolean(sync_.deviceId);
  const waiting = sync_.pending;

  return (
    <div className="max-w-2xl">
      <h2 className="text-[20px] font-semibold">Two tills, one shop</h2>
      <p className="mt-3 leading-6 text-muted">
        This till keeps working with no internet, exactly as it always has. Pair it with the shop and it will
        quietly share products, sales and stock with your other counter whenever there is a connection.
      </p>

      {paired ? (
        <>
          <div className="mt-7 rounded-2xl bg-surface p-6">
            <div className="flex items-center gap-3">
              {sync_.phase === "offline" ? <CloudOff size={22} className="text-warning" /> : <Cloudy size={22} className="text-success" />}
              <p className="font-semibold">
                {sync_.phase === "syncing" ? "Syncing now..."
                  : sync_.phase === "offline" ? "No internet - this till is carrying on by itself."
                  : sync_.phase === "error" ? "The shop's server said no." : "Paired with the shop."}
              </p>
            </div>
            <p className="mt-2 text-[15px] leading-6 text-muted">
              {sync_.lastSyncAt ? `Last shared ${timeAgo(sync_.lastSyncAt)}.` : "Not shared yet - the first sync is still to come."}
              {waiting > 0
                ? ` ${waiting} ${waiting === 1 ? "change is" : "changes are"} waiting to go up.`
                : " Everything here has been shared."}
            </p>
            {sync_.error && <p className="mt-2 text-sm font-medium text-danger">{sync_.error}</p>}
            <div className="mt-5 flex flex-wrap gap-3">
              <Primary disabled={busy} onClick={now}><RefreshCw size={17} /> {busy ? "Working..." : "Sync now"}</Primary>
              <Secondary disabled={busy} onClick={async () => { await unpair(); ctx.toast("This till stands alone again.", { detail: "It keeps its own data; nothing is deleted from the shop." }); }}>
                <Unlink size={17} /> Unpair
              </Secondary>
            </div>
          </div>
          <p className="mt-4 text-sm leading-6 text-muted">
            Unpairing stops the sharing. Nothing is deleted, here or on the shop's copy, and you can pair again
            later with the setup code.
          </p>
        </>
      ) : (
        <>
          <div className="mt-7 space-y-5">
            <div>
              <label className={labelCls} htmlFor="sync-code">The shop's setup code</label>
              <input id="sync-code" value={code} onChange={(e) => { setCode(e.target.value); setNote(""); }}
                placeholder="Paste the code from the shop's setup" className={`${inputCls} font-mono`} autoComplete="off" />
              <p className={hintCls}>It lives in the deployment's settings, not in the database, so it can be changed without disturbing tills that already work.</p>
            </div>
            <div className="max-w-[280px]">
              <label className={labelCls} htmlFor="sync-name">What should we call this till?</label>
              <input id="sync-name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <Row title="This till is joining an existing shop"
              detail="Take the shop's data as the truth, instead of sending this till's products and sales up as the shop's. Leave it off for the counter that is setting the shop up.">
              <Toggle checked={adopt} onChange={setAdopt} label="This till is joining an existing shop" />
            </Row>
          </div>
          {note && <p className="mt-4 text-sm font-medium text-danger">{note}</p>}
          <Primary className="mt-6" disabled={busy || !code.trim()} onClick={pair}>
            <Link2 size={17} /> {busy ? "Pairing..." : "Pair this till"}
          </Primary>
        </>
      )}
    </div>
  );
}

const EMPTY_DARAJA_FORM: DarajaInput = {
  environment: "sandbox", shortcode: "", consumerKey: "", consumerSecret: "", passkey: "",
};

/** How this shop takes online M-Pesa, and where its Safaricom Daraja keys live. */
function PaymentsPanel() {
  const [shop, setShop] = useState<ShopPayments | null>(null);
  const [keys, setKeys] = useState<DarajaStatus | null>(null);
  const [paired, setPaired] = useState(false);
  const [form, setForm] = useState<DarajaInput>(EMPTY_DARAJA_FORM);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | "remove" | null>(null);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const formHasKeys = Boolean(form.shortcode || form.consumerKey || form.consumerSecret || form.passkey);
  const formReady = /^\d{5,8}$/.test(form.shortcode)
    && Boolean(form.consumerKey.trim() && form.consumerSecret.trim() && form.passkey.trim());

  async function check() {
    setChecking(true);
    setNote(null);
    refreshPaymentCheck();
    const [payments, connected] = await Promise.all([shopPayments(), isPaired()]);
    setShop(payments);
    setPaired(connected);
    if (connected) {
      try { setKeys(await darajaStatus()); }
      catch (error) { setKeys(null); setNote({ text: (error as Error).message, ok: false }); }
    } else {
      setKeys(null);
    }
    setChecking(false);
  }
  useEffect(() => { void check(); }, []);

  async function refreshSummary() {
    refreshPaymentCheck();
    setShop(await shopPayments());
  }

  async function saveKeys() {
    if (!formReady || busy) return;
    setBusy("save");
    setNote(null);
    try {
      const result = await saveDarajaKeys({
        environment: form.environment,
        shortcode: form.shortcode.trim(),
        consumerKey: form.consumerKey.trim(),
        consumerSecret: form.consumerSecret.trim(),
        passkey: form.passkey.trim(),
      });
      setKeys(result.status);
      setForm(EMPTY_DARAJA_FORM);
      setConfirmRemove(false);
      setNote({ text: result.message, ok: true });
      await refreshSummary();
    } catch (error) {
      setNote({ text: (error as Error).message, ok: false });
    } finally {
      setBusy(null);
    }
  }

  async function testKeys() {
    if (busy) return;
    if (formHasKeys && !formReady) {
      setNote({ text: "Fill in every Safaricom field to test these keys, or clear them to test the saved ones.", ok: false });
      return;
    }
    if (!formHasKeys && !keys?.stored) {
      setNote({ text: "No Safaricom keys are saved yet.", ok: false });
      return;
    }
    setBusy("test");
    setNote(null);
    try {
      const result = await testDarajaKeys(formHasKeys ? {
        environment: form.environment,
        shortcode: form.shortcode.trim(),
        consumerKey: form.consumerKey.trim(),
        consumerSecret: form.consumerSecret.trim(),
        passkey: form.passkey.trim(),
      } : undefined);
      setNote({ text: result.message, ok: true });
    } catch (error) {
      setNote({ text: (error as Error).message, ok: false });
    } finally {
      setBusy(null);
    }
  }

  async function removeKeys() {
    if (busy) return;
    setBusy("remove");
    setNote(null);
    try {
      const result = await removeDarajaKeys();
      setKeys(result.status);
      setConfirmRemove(false);
      setNote({ text: result.message, ok: true });
      await refreshSummary();
    } catch (error) {
      setNote({ text: (error as Error).message, ok: false });
    } finally {
      setBusy(null);
    }
  }

  const provider = shop?.provider ?? null;
  const statusTitle = !shop
    ? "Checking..."
    : !shop.reachable
      ? "Could not reach the shop's server"
      : !shop.configured
        ? "Not connected"
        : provider === "daraja"
          ? (shop.mode === "live" ? "Safaricom M-Pesa is live" : "Safaricom M-Pesa is in sandbox mode")
          : (shop.mode === "live" ? "Paystack is live" : "Paystack is in test mode");

  return (
    <div className="max-w-2xl">
      <h2 className="text-[20px] font-semibold">Online payments</h2>
      <p className="mt-3 leading-6 text-muted">
        When M-Pesa is connected, the customer gets the usual prompt on their own phone and enters their PIN. No payment
        window opens on the till and this browser never sees an account key - the shop's server holds it and asks the
        provider to send the request.
      </p>

      {shop && (
        <div className="mt-7 rounded-2xl bg-surface p-6">
          <div className="flex items-center gap-3">
            {shop.configured ? <Check size={22} className="text-success" /> : <CloudOff size={22} className="text-warning" />}
            <p className="font-semibold">{statusTitle}</p>
          </div>
          <p className="mt-2 text-[15px] leading-6 text-muted">
            {!shop.reachable
              ? "Check this till's internet connection and try again. Nothing is lost: the till still sells, and M-Pesa can be confirmed by hand."
              : !shop.configured
                ? "No Safaricom Daraja keys are saved and the shop's server has no Paystack key, so the M-Pesa tile asks you to confirm the Till payment by hand. Everything else works exactly as before."
                : provider === "daraja"
                  ? (shop.mode === "live"
                    ? "Real money moves. The prompt shows the shop's registered business name and pays straight into its Till. Each online M-Pesa sale keeps the M-Pesa code and the Daraja reference."
                    : "Safaricom's sandbox does not move real money. Use the test phone number from the Daraja portal to try it safely.")
                  : (shop.mode === "live"
                    ? "Real money moves through Paystack because no Safaricom keys are saved. Each online M-Pesa sale stores the M-Pesa code and the Paystack reference, so it can be traced later."
                    : "No real money moves while Paystack is in test mode. Try it with 0710 000 000, which Paystack approves without asking for a PIN.")}
          </p>
          <Secondary className="mt-5" onClick={check} disabled={checking}>
            <RefreshCw size={16} /> {checking ? "Checking..." : "Check again"}
          </Secondary>
        </div>
      )}

      <div className="mt-7 rounded-2xl border border-line bg-paper p-6">
        <div className="flex items-center gap-3">
          <Lock size={20} className={keys?.configured ? "text-success" : "text-muted"} />
          <h3 className="text-[18px] font-semibold">Safaricom Daraja (straight to your Till)</h3>
        </div>
        <p className="mt-2 text-[15px] leading-6 text-muted">
          With your own Daraja keys, customers get Safaricom's normal M-Pesa prompt with your shop's name on it, and the
          money goes into your Till. No Paystack in between.
        </p>

        {!paired ? (
          <p className="mt-4 rounded-xl bg-surface p-4 text-[15px] leading-6 text-muted">
            Pair this till first in Settings, then Two tills. After that you can add or change the shop's Safaricom keys
            here. A paired till is needed because only the shop's server may hold these keys.
          </p>
        ) : (
          <>
            {keys && (
              <div className="mt-5 rounded-xl bg-surface p-4">
                <p className="flex items-center gap-2 font-medium">
                  {keys.stored
                    ? <Check size={18} className={keys.configured ? "text-success" : "text-warning"} />
                    : <CloudOff size={18} className="text-muted" />}
                  {keys.stored
                    ? `Keys saved for Till ${keys.shortcode ?? ""} (${keys.environment === "live" ? "Live" : "Sandbox"})`
                    : "No Safaricom keys saved yet"}
                </p>
                {keys.stored && !keys.credentialsKey && (
                  <p className="mt-2 text-sm leading-5 text-warning">
                    This deployment is missing DARAJA_CREDENTIALS_KEY, so the saved keys cannot be opened. Add that value
                    on Vercel, redeploy, and enter the keys again.
                  </p>
                )}
                {keys.stored && keys.configured && (
                  <p className="mt-1 text-sm text-muted">These keys are locked on the shop's server and are never shown again.</p>
                )}
              </div>
            )}

            <div className="mt-5">
              <h4 className="font-semibold">{keys?.stored ? "Replace the saved keys" : "Add Safaricom keys"}</h4>
              <p className="mt-1 text-sm leading-5 text-muted">
                Fill these in only when you are adding or replacing them. They are sent once to the shop's server, sealed
                there, and never kept in this browser, backups or sync.
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <span className={labelCls}>Environment</span>
                  <Segmented value={form.environment} onChange={(v) => setForm({ ...form, environment: v })} layoutKey="daraja-env"
                    options={[{ value: "sandbox", label: "Sandbox" }, { value: "live", label: "Live" }]} />
                </div>
                <div>
                  <label className={labelCls} htmlFor="daraja-till">Till number</label>
                  <input id="daraja-till" inputMode="numeric" autoComplete="off" value={form.shortcode}
                    onChange={(e) => setForm({ ...form, shortcode: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                    placeholder="e.g. 174379" className={`${inputCls} tnum font-mono`} />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls} htmlFor="daraja-key">Consumer key</label>
                  <input id="daraja-key" autoComplete="off" spellCheck={false} value={form.consumerKey}
                    onChange={(e) => setForm({ ...form, consumerKey: e.target.value })}
                    placeholder="From Safaricom's Daraja portal" className={`${inputCls} font-mono text-sm`} />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls} htmlFor="daraja-secret">Consumer secret</label>
                  <input id="daraja-secret" type="password" autoComplete="off" spellCheck={false} value={form.consumerSecret}
                    onChange={(e) => setForm({ ...form, consumerSecret: e.target.value })}
                    placeholder="From Safaricom's Daraja portal" className={`${inputCls} font-mono text-sm`} />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls} htmlFor="daraja-passkey">Passkey</label>
                  <input id="daraja-passkey" type="password" autoComplete="off" spellCheck={false} value={form.passkey}
                    onChange={(e) => setForm({ ...form, passkey: e.target.value })}
                    placeholder="From Safaricom's Daraja portal" className={`${inputCls} font-mono text-sm`} />
                </div>
              </div>
              {note && <p className={`mt-4 text-sm font-medium ${note.ok ? "text-success" : "text-danger"}`} role="status">{note.text}</p>}
              <div className="mt-5 flex flex-wrap gap-3">
                <Primary onClick={saveKeys} disabled={!formReady || busy !== null}>
                  <Lock size={16} /> {busy === "save" ? "Saving..." : keys?.stored ? "Replace keys" : "Save keys"}
                </Primary>
                <Secondary onClick={testKeys} disabled={busy !== null || (!formHasKeys && !keys?.stored)}>
                  <RefreshCw size={16} /> {busy === "test" ? "Testing..." : "Test with Safaricom"}
                </Secondary>
              </div>
              {keys?.stored && (
                confirmRemove ? (
                  <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl bg-surface p-4">
                    <p className="text-sm font-medium">Remove the Safaricom keys? The shop will fall back to Paystack if it has a key.</p>
                    <Primary onClick={removeKeys} disabled={busy !== null}>{busy === "remove" ? "Removing..." : "Yes, remove them"}</Primary>
                    <Secondary onClick={() => setConfirmRemove(false)} disabled={busy !== null}>Keep them</Secondary>
                  </div>
                ) : (
                  <button className="mt-5 text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline"
                    onClick={() => setConfirmRemove(true)}>
                    Remove Safaricom keys
                  </button>
                )
              )}
              <p className="mt-5 text-[13px] leading-5 text-muted">
                Testing checks the Consumer Key and Secret with Safaricom. The Till number and Passkey are proven when the
                first real prompt is sent, so testing never charges anyone. Your keys are sealed with a private value that
                only this shop's server holds; a backup file or another till never includes them.
              </p>
            </div>
          </>
        )}
      </div>

      <p className="mt-6 text-[13px] leading-5 text-muted">
        Paystack is still available on the shop's server. When Safaricom keys are saved they are used first; Paystack is
        the fallback. Paystack's prompt shows Paystack's name rather than the shop's, and the money settles into the
        shop's Paystack account rather than straight to the Till. A customer who would rather pay the Till directly can
        always be confirmed by hand.
      </p>
      {shop?.reachable && !shop.configured && (
        <p className="mt-3 text-[15px] leading-6 text-muted">
          Add PAYSTACK_SECRET_KEY to this project's environment on Vercel and redeploy if you want Paystack as the
          fallback. It is a server value, so it never reaches a browser.
        </p>
      )}
    </div>
  );
}

function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-4 border-b border-line py-5 last:border-0">
      <div className="min-w-[220px] flex-1">
        <p className="font-medium">{title}</p>
        {detail && <p className="mt-0.5 max-w-[440px] text-sm leading-5 text-muted">{detail}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function SettingsScreen({ ctx }: { ctx: AppCtx }) {
  const [panel, setPanel] = useState<Panel>(() => {
    const wanted = localStorage.getItem("duka-settings-panel") as Panel | null;
    localStorage.removeItem("duka-settings-panel");
    return wanted ?? "shop";
  });
  const s = ctx.settings;
  const [form, setForm] = useState({ shopName: s.shopName, owner: s.owner, location: s.location, phone: s.phone, till: s.till, kraPin: s.kraPin, receiptMessage: s.receiptMessage, scannerPrefix: s.scannerPrefix, scannerSuffix: s.scannerSuffix });
  const [scanTest, setScanTest] = useState<ScanEvent | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pin, setPin] = useState({ current: "", next: "", again: "", note: "" });
  const importInput = useRef<HTMLInputElement>(null);
  const support = hardwareSupport();
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  useBarcodeScanner((scan) => { setScanTest(scan); beep(s.beep); },
    { enabled: panel === "hardware", prefix: s.scannerPrefix, suffix: s.scannerSuffix });

  const scannedProduct = scanTest ? ctx.products.find((p) => p.barcode === scanTest.code) : undefined;
  const backupDays = s.lastBackupAt ? Math.floor((Date.now() - s.lastBackupAt) / 86400000) : null;
  const sampleSale: SaleWithItems = ctx.sales[0] ?? {
    id: uid(), receiptNo: "MM-0001", createdAt: Date.now(), subtotal: 250, discount: 0, vatIncluded: 12.41, total: 250,
    payment: "M-Pesa", items: ctx.products.slice(0, 2).map((p) => ({ id: uid(), saleId: "", productId: p.id, name: p.name, price: p.price, cost: p.cost, qty: 1, vat: p.vat })),
  };

  async function connect(kind: "usb" | "serial" | "bluetooth") {
    try {
      const name = await connectPrinter(kind);
      await ctx.saveSettings({ printerName: name });
      ctx.toast(`${name} is connected.`, { tone: "success", detail: "Receipts will print directly, no dialog in between." });
    } catch (err) {
      ctx.toast("No printer connected.", { detail: (err as Error).message === "Direct printing works in Chrome or Edge." ? (err as Error).message : "The picker was cancelled. Browser printing still works fine." });
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1180px] px-5 pb-28 pt-7 sm:px-8 lg:pb-16">
      <PageHead title="Settings" helper="Set the shop up the way you like it. Everything saves on this device." />
      <div className="mt-9 flex flex-col gap-10 md:flex-row">
        <nav className="no-scrollbar flex shrink-0 gap-1 overflow-x-auto md:w-56 md:flex-col" aria-label="Settings sections">
          {PANELS.map(([id, label]) => (
            <button key={id} onClick={() => setPanel(id)} aria-current={panel === id}
              className={`relative whitespace-nowrap rounded-xl px-4 py-3 text-left text-[15px] transition-colors ${panel === id ? "font-semibold text-ink" : "text-muted hover:text-ink"}`}>
              {panel === id && <motion.span layoutId="settings-nav" transition={{ type: "spring", stiffness: 420, damping: 36 }} className="absolute inset-0 rounded-xl bg-surface-2" />}
              <span className="relative">{label}</span>
            </button>
          ))}
        </nav>

        <motion.section key={panel} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: EASE }}
          className="min-w-0 flex-1" aria-label={PANELS.find((p) => p[0] === panel)?.[1]}>

          {panel === "shop" && (
            <div className="max-w-xl">
              <h2 className="text-[20px] font-semibold">Your shop</h2>
              <div className="mt-6 space-y-5">
                <div><label className={labelCls} htmlFor="shop-name">Shop name</label><input id="shop-name" value={form.shopName} onChange={set("shopName")} className={`${inputCls} h-14 text-[17px]`} /></div>
                <div className="grid grid-cols-2 gap-4">
                  <div><label className={labelCls} htmlFor="owner">Your name</label><input id="owner" value={form.owner} onChange={set("owner")} className={inputCls} /></div>
                  <div><label className={labelCls} htmlFor="location">Where you are</label><input id="location" value={form.location} onChange={set("location")} className={inputCls} /></div>
                </div>
                <div><label className={labelCls} htmlFor="shop-phone">Phone number</label><input id="shop-phone" value={form.phone} onChange={set("phone")} className={`${inputCls} tnum`} /></div>
              </div>
              <h3 className="mt-10 text-[18px] font-semibold">M-Pesa</h3>
              <div className="mt-5">
                <label className={labelCls} htmlFor="till">Till number</label>
                <input id="till" value={form.till} onChange={set("till")} className={`${inputCls} tnum max-w-[220px]`} />
                <p className={hintCls}>Shown at payment, for customers who'd rather pay the Till themselves. Currency is fixed to KES.</p>
              </div>
              <Primary className="mt-9" onClick={async () => {
                await ctx.saveSettings({ shopName: form.shopName.trim() || s.shopName, owner: form.owner.trim() || s.owner, location: form.location, phone: form.phone, till: form.till });
                ctx.toast("Shop details saved.", { tone: "success" });
              }}>Save shop details</Primary>
            </div>
          )}

          {panel === "receipts" && (
            <div className="grid gap-10 lg:grid-cols-[1fr_300px]">
              <div>
                <h2 className="text-[20px] font-semibold">Receipts</h2>
                <div className="mt-6">
                  <label className={labelCls} htmlFor="receipt-message">A line at the bottom</label>
                  <input id="receipt-message" value={form.receiptMessage} onChange={set("receiptMessage")} className={inputCls} />
                  <p className={hintCls}>The preview updates as you type.</p>
                </div>
                <div className="mt-4">
                  <Row title="Paper width" detail="Most counter printers take 80mm; the little Bluetooth ones are usually 58mm.">
                    <Segmented value={String(s.paperWidth)} onChange={(v) => ctx.saveSettings({ paperWidth: Number(v) as 58 | 80 })} layoutKey="paper"
                      options={[{ value: "58", label: "58 mm" }, { value: "80", label: "80 mm" }]} />
                  </Row>
                  <Row title="Print after each sale" detail="No tapping needed - the receipt comes out as the customer pays.">
                    <Toggle checked={s.autoPrint} onChange={(v) => ctx.saveSettings({ autoPrint: v })} label="Auto-print after each sale" />
                  </Row>
                </div>
                <div className="mt-7 flex flex-wrap gap-3">
                  <Primary onClick={async () => { await ctx.saveSettings({ receiptMessage: form.receiptMessage }); ctx.toast("Receipt saved.", { tone: "success" }); }}>Save receipt</Primary>
                  <Secondary onClick={() => directPrinter.print(sampleSale, { ...s, receiptMessage: form.receiptMessage })}><Printer size={17} /> Print a test</Secondary>
                </div>
              </div>
              <div className="rounded-2xl bg-surface p-6" aria-label="Receipt preview">
                <pre className="mx-auto w-fit max-w-full whitespace-pre-wrap rounded-lg bg-white p-5 font-mono text-[12px] leading-[18px] text-[#111111] shadow-[0_2px_12px_rgb(60_40_20/0.10)]">
                  {receiptText(sampleSale, { ...s, receiptMessage: form.receiptMessage })}
                </pre>
              </div>
            </div>
          )}

          {panel === "vat" && (
            <div className="max-w-xl">
              <h2 className="text-[20px] font-semibold">VAT and eTIMS</h2>
              <div className="mt-4">
                <Row title="I charge VAT (16%)" detail="Shelf prices already include it, so the total never grows at the till. Duka just works out how much of each sale is VAT.">
                  <Toggle checked={s.vatEnabled} onChange={(v) => ctx.saveSettings({ vatEnabled: v })} label="I charge VAT" />
                </Row>
              </div>
              {s.vatEnabled && (
                <div className="mt-6">
                  <label className={labelCls} htmlFor="kra">KRA PIN</label>
                  <input id="kra" value={form.kraPin} onChange={set("kraPin")} placeholder="A012345678Z" className={`${inputCls} max-w-[280px] font-mono`} />
                  <p className={hintCls}>Optional. It appears on receipts when you add it.</p>
                  <Primary className="mt-6" onClick={async () => { await ctx.saveSettings({ kraPin: form.kraPin.trim().toUpperCase() }); ctx.toast("KRA PIN saved.", { tone: "success" }); }}>Save PIN</Primary>
                </div>
              )}
              <div className="mt-10 rounded-2xl bg-surface p-6">
                <h3 className="font-semibold">eTIMS isn't connected yet</h3>
                <p className="mt-1.5 text-[15px] leading-6 text-muted">
                  When Duka connects to KRA's eTIMS, each sale will get its invoice number and QR code automatically, right here. Nothing you do day to day will change.
                </p>
                <Secondary className="mt-5" disabled>Connect eTIMS - coming soon</Secondary>
              </div>
            </div>
          )}

          {panel === "hardware" && (
            <div className="max-w-2xl">
              <h2 className="text-[20px] font-semibold">Scanner, camera and printer</h2>

              <h3 className="mt-8 font-semibold">Test your scanner</h3>
              <div className={`mt-3 rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${scanTest ? "border-success/50 bg-surface" : "border-line-strong"}`}>
                {scanTest ? (
                  <motion.div key={scanTest.code + scanTest.avgGapMs} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
                    <Check size={28} className="mx-auto text-success" />
                    <p className="mt-3 font-mono text-[20px] font-semibold tracking-wider">{scanTest.code}</p>
                    <p className="mt-1.5 text-sm text-muted">
                      {scanTest.format} · typed itself in about {scanTest.avgGapMs}ms a key ·{" "}
                      {scannedProduct ? <span className="font-medium text-success">that's the {scannedProduct.name}</span> : "not in your products yet"}
                    </p>
                    {!scannedProduct && (
                      <button className="mt-3 text-sm font-semibold text-accent" onClick={() => ctx.openDrawer({ barcode: scanTest.code })}>
                        Add it as a product
                      </button>
                    )}
                  </motion.div>
                ) : (
                  <>
                    <ScanBarcode size={34} strokeWidth={1.4} className="mx-auto text-muted" />
                    <p className="mt-3 font-semibold">Scan any barcode now</p>
                    <p className="mx-auto mt-1 max-w-[400px] text-sm leading-5 text-muted">You don't need to click anything first. Duka recognises a scanner by how fast it types.</p>
                  </>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-5 text-sm">
                <button className="font-semibold text-accent" onClick={() => { const code = ctx.products[0]?.barcode ?? ""; setScanTest({ code, avgGapMs: 11, format: guessFormat(code) }); beep(s.beep); }}>
                  No scanner handy? Pretend-scan the milk
                </button>
                <button className="font-medium text-muted hover:text-ink" onClick={() => { setScanTest({ code: "6161100999999", avgGapMs: 13, format: "EAN-13" }); beep(s.beep, false); }}>
                  Try an unknown barcode
                </button>
              </div>
              <p className="mt-5 max-w-[560px] text-[15px] leading-6 text-muted">
                Setting one up is simple: pair a Bluetooth scanner the way you'd pair a keyboard, or set a USB scanner to keyboard (HID) mode. EAN-13, UPC-A, Code 128 and QR all work.
              </p>
              <div className="mt-3">
                <Row title="Beep when something scans" detail="A soft tick of confirmation. Easy to switch off.">
                  <Toggle checked={s.beep} onChange={(v) => ctx.saveSettings({ beep: v })} label="Scanner beep" />
                </Row>
              </div>
              <div className="grid max-w-md grid-cols-2 gap-4">
                <div><label className={labelCls} htmlFor="prefix">Scanner prefix</label><input id="prefix" value={form.scannerPrefix} onChange={set("scannerPrefix")} onBlur={() => ctx.saveSettings({ scannerPrefix: form.scannerPrefix })} placeholder="Usually empty" className={`${inputCls} font-mono`} /></div>
                <div><label className={labelCls} htmlFor="suffix">Scanner suffix</label><input id="suffix" value={form.scannerSuffix} onChange={set("scannerSuffix")} onBlur={() => ctx.saveSettings({ scannerSuffix: form.scannerSuffix })} placeholder="Enter" className={`${inputCls} font-mono`} /></div>
              </div>

              <h3 className="mt-12 font-semibold">Camera</h3>
              <Row title={support.camera ? "Camera available" : "No camera on this device"}
                detail={support.camera
                  ? "Point it at the pack and the code is read on this device. Nothing leaves the machine."
                  : "No camera here. A USB scanner, or typing the number, always works."}>
                <Secondary onClick={() => ctx.openCamera({
                  title: "Test the camera", continuous: false,
                  onCode: (code) => { setScanTest({ code, avgGapMs: 0, format: guessFormat(code) }); return code; },
                })}><Camera size={17} /> Try it</Secondary>
              </Row>

              <h3 className="mt-12 font-semibold">Printer</h3>
              <p className="mt-1.5 max-w-[560px] text-[15px] leading-6 text-muted">
                {s.printerName
                  ? `${s.printerName} is your receipt printer, printing directly over ESC/POS.`
                  : "Right now receipts go through your browser's print dialog, which works everywhere."}{" "}
                {!support.usb && !support.serial && !support.bluetooth && "Direct printing works in Chrome or Edge, so we'll keep using the browser here."}{" "}
                The receipt asks for {s.paperWidth}mm paper, so pick that roll in the dialog. Making a file?
                Choose "Save as PDF" - Windows' "Microsoft Print to PDF" only knows Letter and A4, so the
                receipt ends up small in the corner of a full sheet.
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                {support.usb && <Secondary onClick={() => connect("usb")}><Usb size={17} /> Connect USB printer</Secondary>}
                {support.serial && <Secondary onClick={() => connect("serial")}><Printer size={17} /> Connect serial</Secondary>}
                {support.bluetooth && <Secondary onClick={() => connect("bluetooth")}><Bluetooth size={17} /> Bluetooth printer</Secondary>}
                <Secondary onClick={() => directPrinter.print(sampleSale, s)}><Printer size={17} /> Print test receipt</Secondary>
                <Secondary onClick={() => downloadReceiptPdf(sampleSale, s)}><Download size={17} /> Save test as PDF</Secondary>
                {s.printerName && (
                  <button className="px-2 text-sm font-medium text-muted hover:text-ink"
                    onClick={() => ctx.saveSettings({ printerName: "" })}>Disconnect</button>
                )}
              </div>
              <div className="mt-4">
                <Row title="Paper width">
                  <Segmented value={String(s.paperWidth)} onChange={(v) => ctx.saveSettings({ paperWidth: Number(v) as 58 | 80 })} layoutKey="paper-hardware"
                    options={[{ value: "58", label: "58 mm" }, { value: "80", label: "80 mm" }]} />
                </Row>
                <Row title="Auto-print after each sale">
                  <Toggle checked={s.autoPrint} onChange={(v) => ctx.saveSettings({ autoPrint: v })} label="Auto-print after each sale" />
                </Row>
              </div>
            </div>
          )}

          {panel === "sync" && <SyncPanel ctx={ctx} />}
          {panel === "payments" && <PaymentsPanel />}

          {panel === "backup" && (
            <div className="max-w-xl">
              <h2 className="text-[20px] font-semibold">Backup and restore</h2>
              <p className="mt-3 leading-6 text-muted">
                Your whole shop - products, sales, stock - lives in this browser, which is why Duka works without
                internet. If this till is paired with the shop, the same data is shared with your other counter
                too, but a backup file is still worth keeping: clearing this browser's data would clear this
                till's copy.
              </p>
              <p className={`mt-5 font-medium ${backupDays === null || backupDays > 7 ? "text-warning" : "text-success"}`}>
                {backupDays === null ? "No backup yet." : backupDays === 0 ? "Backed up today. Nicely done." : `Last backup: ${backupDays} ${backupDays === 1 ? "day" : "days"} ago.`}
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Primary onClick={async () => { await exportBackup(); await ctx.refresh(); ctx.toast("Backup saved to your downloads.", { tone: "success" }); }}>
                  <Download size={17} /> Export backup (JSON)
                </Primary>
                <Secondary onClick={() => importInput.current?.click()}><Upload size={17} /> Import backup</Secondary>
                <input ref={importInput} type="file" accept="application/json,.json" className="hidden" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try { await importBackup(file); await ctx.refresh(); ctx.toast("Your shop is back, just as you left it.", { tone: "success" }); }
                  catch (err) { ctx.toast((err as Error).message); }
                  e.target.value = "";
                }} />
              </div>

              <h3 className="mt-14 font-semibold">Start over with the demo shop</h3>
              <p className="mt-1.5 text-[15px] leading-6 text-muted">Replaces products and sales with the original Mwangi Mart demo. Your passcode and shop name stay.</p>
              {confirmReset ? (
                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <p className="text-[15px] font-medium">Sure? This replaces the current products and sales.</p>
                  <Primary onClick={async () => { await resetDemoData(ctx.settings); await ctx.refresh(); setConfirmReset(false); ctx.toast("Demo shop restored.", { tone: "success" }); }}>Yes, reset it</Primary>
                  <Secondary onClick={() => setConfirmReset(false)}>Keep my shop</Secondary>
                </div>
              ) : (
                <Secondary className="mt-5" onClick={() => setConfirmReset(true)}>Reset demo data</Secondary>
              )}
            </div>
          )}

          {panel === "passcode" && (
            <div className="max-w-xl">
              <h2 className="text-[20px] font-semibold">Passcode and theme</h2>
              <div className="mt-4">
                <Row title="How Duka looks" detail="Dark mode is designed properly - warm, not just inverted.">
                  <Segmented value={s.theme} onChange={(v) => ctx.saveSettings({ theme: v })} layoutKey="theme"
                    options={[{ value: "light", label: <><Sun size={15} /> Light</> }, { value: "dark", label: <><Moon size={15} /> Dark</> }]} />
                </Row>
              </div>
              <h3 className="mt-10 font-semibold">Change your passcode</h3>
              <p className="mt-1.5 text-[15px] leading-6 text-muted">Six digits, kept only as a salted hash on this device. It never travels to the shop's shared copy, so even a stolen database dump cannot be attacked offline.</p>
              <div className="mt-6 max-w-[280px] space-y-4">
                {([["current", "Current passcode"], ["next", "New passcode"], ["again", "New passcode again"]] as const).map(([key, label]) => (
                  <div key={key}>
                    <label className={labelCls} htmlFor={`pin-${key}`}>{label}</label>
                    <input id={`pin-${key}`} type="password" inputMode="numeric" maxLength={6} value={pin[key]}
                      onChange={(e) => setPin({ ...pin, [key]: e.target.value.replace(/[^\d]/g, "").slice(0, 6), note: "" })}
                      className={`${inputCls} tnum tracking-[0.4em]`} />
                  </div>
                ))}
              </div>
              {pin.note && <p className="mt-3 text-sm font-medium text-danger">{pin.note}</p>}
              <div className="mt-7 flex flex-wrap gap-3">
                <Primary onClick={async () => {
                  if (!(await verifyPasscode(pin.current, s))) { setPin({ ...pin, note: "That's not your current passcode." }); return; }
                  if (pin.next.length !== 6) { setPin({ ...pin, note: "The new one needs six digits." }); return; }
                  if (pin.next !== pin.again) { setPin({ ...pin, note: "The two new passcodes don't match." }); return; }
                  const { hash, salt } = await hashPasscode(pin.next);
                  await ctx.saveSettings({ passcodeHash: hash, passcodeSalt: salt });
                  localStorage.removeItem("duka-demo-passcode");
                  setPin({ current: "", next: "", again: "", note: "" });
                  ctx.toast("Passcode changed.", { tone: "success" });
                }}>Change passcode</Primary>
                <Secondary onClick={ctx.lock}><Lock size={16} /> Lock the shop</Secondary>
              </div>
            </div>
          )}
        </motion.section>
      </div>
    </div>
  );
}
