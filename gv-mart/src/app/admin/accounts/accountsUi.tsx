// Small pieces shared by the Accounts tabs.
import { useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { CircleHelp, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { useToast } from "@/components/ui/toast-context"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { InlineErrorState } from "@/components/shared/InlineErrorState"
import { guardReentry } from "@/lib/async-guard"
import { cn } from "@/lib/utils"
import { BEHAVIOURS, COST_CENTRES, getAccountsBillUrl, NATURES, type ExpenseClass } from "@/services/accounts"
import type { ClassOverride } from "./accountsLogic"
import { errorText } from "./accountsFormat"

export type TermKey =
  | "revenue" | "collected" | "totalCost" | "grossProfit" | "netProfit" | "itemCost" | "directExpenses" | "indirectExpenses"
  | "depreciation" | "breakeven" | "bookValue" | "commonShare" | "margin" | "residual" | "class"

/** An accounting word with its one-line meaning behind a tap (or Enter). */
export function Term({ term, label, className }: { term: TermKey; label?: string; className?: string }) {
  const { t } = useTranslation()
  const text = label ?? t(`accounts.terms.${term}.label`)
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={t("accounts.whatIs", { term: text })}
        className={cn("inline-flex items-center gap-1 rounded text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/30", className)}
      >
        {text}
        <CircleHelp className="size-3.5 shrink-0 opacity-60" aria-hidden />
      </PopoverTrigger>
      <PopoverContent className="max-w-72 text-sm">{t(`accounts.terms.${term}.help`)}</PopoverContent>
    </Popover>
  )
}

/** White card with a heading; every block on every tab uses it. */
export function Panel({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-card border border-border bg-surface p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold tracking-tight text-text">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** Loading, failed (with retry) or the content. */
export function Loaded<T>({ query, rows = 3, children }: {
  query: { data: T | undefined; isError: boolean; refetch: () => unknown }
  rows?: number
  children: (data: T) => ReactNode
}) {
  const { t } = useTranslation()
  if (query.isError) return <InlineErrorState message={t("reports.loadFailed")} retryLabel={t("common.retry")} onRetry={() => query.refetch()} />
  if (query.data === undefined)
    return (
      <div className="space-y-3" role="status" aria-label={t("common.loading")}>
        {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-9 w-full" />)}
      </div>
    )
  return <>{children(query.data)}</>
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{children}</p> : null
}

/** Label, control and its error, tied together. */
export function Field({ id, label, hint, error, children }: { id: string; label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <div className="text-xs text-text-muted">{hint}</div> : null}
      {error ? <p id={`${id}-error`} role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  )
}

/** Side panel, full screen on a phone. A tap outside does not close it, so typed data is not lost. */
export function SidePanel({ title, description, onClose, children, footer }: { title: string; description: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  return (
    <Dialog open disablePointerDismissal onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="inset-y-0 right-0 left-auto h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 gap-0 rounded-none p-0 sm:max-w-md">
        <div className="border-b border-border px-5 py-4">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>
      </DialogContent>
    </Dialog>
  )
}

/** Confirms a removal, with a required reason when `withReason`. Shows the server's own message when it refuses. */
export function ConfirmDialog({ title, body, confirmLabel, withReason = false, onConfirm, onClose }: {
  title: string; body: string; confirmLabel: string; withReason?: boolean; onConfirm: (reason: string) => Promise<unknown>; onClose: () => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const confirm = () =>
    guardReentry(running, async () => {
      if (withReason && !reason.trim()) return setError(t("accounts.errors.reason"))
      setError(null)
      setBusy(true)
      try {
        await onConfirm(reason.trim())
        onClose()
      } catch (e) {
        setError(errorText(e, t))
      } finally {
        setBusy(false)
      }
    })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{body}</DialogDescription>
        {withReason ? (
          <Field id="accounts-reason" label={t("accounts.reason")}>
            <Input id="accounts-reason" autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        ) : null}
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="destructive" onClick={confirm} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Three dropdowns for the class. With `base`, the first option keeps the category's own value and names it. */
export function ClassFields({ idPrefix, base, value, onChange }: { idPrefix: string; base?: ExpenseClass; value: ClassOverride; onChange: (v: ClassOverride) => void }) {
  const { t } = useTranslation()
  const same = (key: string) => (base ? t("accounts.sameAsCategory", { value: t(key) }) : undefined)
  return (
    <div className="grid gap-3">
      <ChoiceSelect
        id={`${idPrefix}-centre`} label={t("accounts.classSide")} value={value.cost_centre} emptyLabel={same(`accounts.costCentre.${base?.cost_centre}`)}
        options={COST_CENTRES.map((v) => ({ value: v, label: t(`accounts.costCentre.${v}`) }))}
        onChange={(v) => onChange({ ...value, cost_centre: v || null })}
      />
      <ChoiceSelect
        id={`${idPrefix}-nature`} label={t("accounts.classNature")} value={value.nature} emptyLabel={same(`accounts.nature.${base?.nature}`)}
        options={NATURES.map((v) => ({ value: v, label: t(`accounts.nature.${v}`) }))}
        onChange={(v) => onChange({ ...value, nature: v || null })}
      />
      <ChoiceSelect
        id={`${idPrefix}-behaviour`} label={t("accounts.classBehaviour")} value={value.behaviour} emptyLabel={same(`accounts.behaviour.${base?.behaviour}`)}
        options={BEHAVIOURS.map((v) => ({ value: v, label: t(`accounts.behaviour.${v}`) }))}
        onChange={(v) => onChange({ ...value, behaviour: v || null })}
      />
    </div>
  )
}

export function ViewBillButton({ path }: { path: string }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  async function open() {
    // open the tab first (synchronously) so popup blockers allow it, then point it at the signed URL
    const tab = window.open("", "_blank")
    if (tab) tab.opener = null
    try {
      const url = await getAccountsBillUrl(path)
      if (tab) tab.location.href = url
      else toast.error(t("accounts.errors.popupBlocked"))
    } catch (e) {
      tab?.close()
      toast.error(errorText(e, t))
    }
  }
  return <Button type="button" size="xs" variant="ghost" onClick={open}>{t("accounts.viewBill")}</Button>
}

/** Label, figure and a bar whose length is this row's share of the biggest. */
export function BarRow({ label, value, share, muted = false }: { label: ReactNode; value: string; share: number; muted?: boolean }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
        <span className="min-w-0 font-medium text-text">{label}</span>
        <span className="shrink-0 font-bold tabular-nums text-text">{value}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-border" aria-hidden>
        <div className={cn("h-full rounded-full", muted ? "bg-ink" : "bg-accent")} style={{ width: `${Math.min(100, Math.max(0, share * 100))}%` }} />
      </div>
    </div>
  )
}
