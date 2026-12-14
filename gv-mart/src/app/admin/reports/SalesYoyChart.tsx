import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Skeleton } from "@/components/ui/skeleton"
import { formatRupees, formatRupeesShort, growth, niceTicks, type MonthRevenue } from "@/services/salesManagement"

/** Series colours: last year = info blue, this year = brand accent. Validated (dataviz validator) on light #ffffff and dark #1e1c17. */
const LAST = "var(--info)"
const THIS = "var(--accent)"
/** Drawn at the measured pixel width (not a scaled viewBox) so labels stay 12px on a phone and a wide screen alike. */
const H = 260
const PAD = { top: 22, right: 8, bottom: 28, left: 64 }

/** Bar with a 4px rounded data end; square at the baseline (works for negative values too). */
function bar(x: number, w: number, y0: number, y1: number) {
  const h = Math.abs(y1 - y0)
  if (h < 0.5) return ""
  const r = Math.min(4, h, w / 2)
  const up = y1 < y0
  const top = up ? y1 : y0
  const bot = up ? y0 : y1
  return up
    ? `M${x},${bot}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${bot}Z`
    : `M${x},${top}V${bot - r}Q${x},${bot} ${x + r},${bot}H${x + w - r}Q${x + w},${bot} ${x + w},${bot - r}V${top}Z`
}

/**
 * Revenue per month, this year vs the same months last year (docx §08). A running month is compared to the same date.
 * `textKey` = i18n prefix for the wording (the Service tab passes its own: GST-inclusive service revenue).
 */
export function SalesYoyChart({ months, loading, failed, onRetry, textKey = "reports.salesMgmt.chart" }: {
  months: MonthRevenue[] | undefined; loading: boolean; failed: boolean; onRetry: () => void; textKey?: string
}) {
  const { t, i18n } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`${textKey}.${key}`, opts)
  const [hover, setHover] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(640)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [months, loading])
  const locale = i18n.language === "ta" ? "ta-IN" : "en-IN"
  const monthName = (ym: string) => new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`))

  if (loading) return <Skeleton className="h-56 w-full" />
  if (failed) {
    return (
      <p className="text-sm text-danger">
        {t("reports.loadFailed")}{" "}
        <button type="button" className="underline" onClick={onRetry}>{t("common.retry")}</button>
      </p>
    )
  }
  const data = months ?? []
  if (data.length === 0) return <p className="text-sm text-text-muted">{t("reports.empty")}</p>

  const values = data.flatMap((m) => [m.thisYear, m.lastYear])
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values))
  const max = ticks[ticks.length - 1]
  const min = ticks[0]
  const span = max - min || 1
  const plotH = H - PAD.top - PAD.bottom
  const y = (v: number) => PAD.top + ((max - v) / span) * plotH
  const groupW = (W - PAD.left - PAD.right) / data.length
  const barW = Math.max(6, Math.min(32, (groupW - 16) / 2))
  const noHistory = data.every((m) => m.lastYearBills === 0)
  const running = data.find((m) => m.toDate)
  const tip = hover == null ? null : data[hover]
  const tipGrowth = tip ? growth(tip.thisYear, tip.lastYear, tip.lastYearBills > 0) : null

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-4 text-xs text-text" aria-hidden>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: LAST }} />{k("lastYear")}</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: THIS }} />{k("thisYear")}</span>
      </div>
      <div className="relative" ref={box}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" role="img" aria-label={k("aria")} onMouseLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeDasharray={v === 0 ? undefined : "3 3"} />
              <text x={PAD.left - 6} y={y(v)} dy="0.32em" textAnchor="end" className="fill-text-muted text-xs tabular-nums">{formatRupeesShort(v)}</text>
            </g>
          ))}
          {data.map((m, i) => {
            const gx = PAD.left + i * groupW
            const x0 = gx + (groupW - (barW * 2 + 2)) / 2
            return (
              <g key={m.month}>
                <path d={bar(x0, barW, y(0), y(m.lastYear))} fill={LAST} opacity={hover == null || hover === i ? 1 : 0.45} />
                <path d={bar(x0 + barW + 2, barW, y(0), y(m.thisYear))} fill={THIS} opacity={hover == null || hover === i ? 1 : 0.45} />
                {i === data.length - 1 && m.thisYear !== 0 ? (
                  <text x={Math.min(x0 + barW * 1.5 + 2, W - PAD.right - 26)} y={Math.min(y(m.thisYear), y(0)) - 4} textAnchor="middle" className="fill-text text-xs font-semibold tabular-nums">{formatRupeesShort(m.thisYear)}</text>
                ) : null}
                {/* too narrow for every name: label every other month, always the latest */}
                {groupW >= 36 || (data.length - 1 - i) % 2 === 0 ? (
                  <text x={gx + groupW / 2} y={H - 8} textAnchor="middle" className="fill-text-muted text-xs">{monthName(m.month)}{m.toDate ? "*" : ""}</text>
                ) : null}
                {/* hit target: the whole month column, bigger than the bars */}
                <rect x={gx} y={PAD.top} width={groupW} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0} aria-label={k("tipAria", { month: monthName(m.month), last: formatRupees(m.lastYear), cur: formatRupees(m.thisYear) })} />
              </g>
            )
          })}
        </svg>
        {tip && hover != null ? (
          <div
            className="pointer-events-none absolute bottom-full z-10 mb-1 min-w-40 -translate-x-1/2 rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-md"
            style={{ left: `${((PAD.left + (hover + 0.5) * groupW) / W) * 100}%` }}
          >
            <p className="font-semibold text-text">{monthName(tip.month)}{tip.toDate ? ` · ${k("toDate", { day: Number(tip.through.slice(8, 10)) })}` : ""}</p>
            <p className="flex justify-between gap-3 tabular-nums text-text"><span className="flex items-center gap-1"><span className="size-2 rounded-sm" style={{ background: LAST }} />{k("lastYear")}</span>{tip.lastYearBills > 0 ? formatRupees(tip.lastYear) : k("noData")}</p>
            <p className="flex justify-between gap-3 tabular-nums text-text"><span className="flex items-center gap-1"><span className="size-2 rounded-sm" style={{ background: THIS }} />{k("thisYear")}</span>{formatRupees(tip.thisYear)}</p>
            {tipGrowth?.kind === "pct" ? <p className="tabular-nums text-text-muted">{k("growth", { pct: `${tipGrowth.value > 0 ? "+" : ""}${tipGrowth.value}` })}</p> : null}
          </div>
        ) : null}
      </div>
      {/* sr-only on the wrapper: a <table> ignores the 1px width and stretched the phone page to 514px */}
      <div className="sr-only"><table>
        <caption>{k("aria")}</caption>
        <thead><tr><th>{k("month")}</th><th>{k("lastYear")}</th><th>{k("thisYear")}</th></tr></thead>
        <tbody>
          {data.map((m) => (
            <tr key={m.month}><td>{m.month}</td><td>{m.lastYearBills > 0 ? formatRupees(m.lastYear) : k("noData")}</td><td>{formatRupees(m.thisYear)}</td></tr>
          ))}
        </tbody>
      </table></div>
      <p className="text-xs leading-relaxed text-text-muted">
        {running ? `* ${k("runningNote", { day: Number(running.through.slice(8, 10)) })} ` : ""}
        {noHistory ? k("noHistory") : ""}
      </p>
    </div>
  )
}
