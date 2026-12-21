import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { useToast } from "@/components/ui/toast-context"
import { useSalesKpi, useSetSalesTarget } from "@/hooks/useReports"
import { formatDateTime } from "@/lib/formatDate"
import { periodToRange } from "@/services/reports"
import { monthStart, parseTarget, type GstBasis, type SalesTarget } from "@/services/salesKpi"

/** Master: set, change or remove one month's total-sales target (owner 2026-12-21). */
export function SalesTargetDialog({ open, onClose, orgId, initialMonth }: {
  open: boolean
  onClose: () => void
  orgId: string | undefined
  /** "2026-12" */
  initialMonth: string
}) {
  const { t } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.salesMgmt.kpi.${key}`, opts)
  const [month, setMonth] = useState(initialMonth)
  const valid = /^\d{4}-\d{2}$/.test(month)
  const existing = useSalesKpi(open && valid ? orgId : undefined, periodToRange({ mode: "month", month: valid ? month : initialMonth }))
  const current = existing.data?.targets.find((x) => x.month === monthStart(month)) ?? null

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setMonth(initialMonth); onClose() } }}>
      <DialogContent className="max-w-md">
        <DialogTitle>{k("dialog.title")}</DialogTitle>
        <DialogDescription>{k("dialog.desc")}</DialogDescription>
        <div className="space-y-1.5">
          <Label htmlFor="sales-target-month">{k("dialog.month")}</Label>
          <Input id="sales-target-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        {!valid ? null : existing.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : existing.isError ? (
          <p className="text-sm text-danger">
            {t("reports.loadFailed")}{" "}
            <button type="button" className="underline" onClick={() => existing.refetch()}>{t("common.retry")}</button>
          </p>
        ) : (
          // re-mounts per month / saved version, so the fields start from what is stored
          <TargetForm key={`${month}-${current?.updatedAt ?? "none"}`} month={month} current={current} onDone={onClose} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function TargetForm({ month, current, onDone }: { month: string; current: SalesTarget | null; onDone: () => void }) {
  const { t } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.salesMgmt.kpi.${key}`, opts)
  const { toast } = useToast()
  const save = useSetSalesTarget()
  const [amount, setAmount] = useState(current ? String(current.amount) : "")
  const [basis, setBasis] = useState<GstBasis | "">(current?.basis ?? "")
  const [tried, setTried] = useState(false)
  const parsed = parseTarget(amount)
  const amountError = tried && parsed == null ? k("dialog.amountError") : undefined
  const basisError = tried && !basis ? k("dialog.basisError") : undefined

  const submit = (value: number | null, b: GstBasis | null) =>
    save.mutate(
      { month: monthStart(month), amount: value, basis: b },
      {
        onSuccess: () => { toast.success(value == null ? k("dialog.removed") : k("dialog.saved")); onDone() },
        onError: () => toast.error(t("common.actionFailed")),
      },
    )

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        setTried(true)
        if (parsed != null && basis) submit(parsed, basis)
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="sales-target-amount">{k("dialog.amount")}</Label>
        <Input
          id="sales-target-amount" inputMode="decimal" autoComplete="off" placeholder="10,00,000" value={amount}
          onChange={(e) => setAmount(e.target.value)} aria-invalid={amountError ? true : undefined} aria-describedby={amountError ? "sales-target-amount-error" : undefined}
        />
        {amountError ? <p id="sales-target-amount-error" role="alert" className="text-xs text-danger">{amountError}</p> : null}
      </div>
      <ChoiceSelect
        id="sales-target-basis" label={k("dialog.basis")} value={basis} onChange={setBasis} error={basisError}
        options={[{ value: "incl", label: k("basis.incl") }, { value: "excl", label: k("basis.excl") }]}
      />
      {current ? (
        <p className="text-xs text-text-muted">{k("dialog.lastSet", { name: current.setByName ?? "—", at: formatDateTime(current.updatedAt) })}</p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {current ? (
          <Button type="button" variant="outline" className="mr-auto text-danger" disabled={save.isPending} onClick={() => submit(null, null)}>
            {k("dialog.remove")}
          </Button>
        ) : null}
        <Button type="button" variant="outline" disabled={save.isPending} onClick={onDone}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={save.isPending}>{t("common.save")}</Button>
      </div>
    </form>
  )
}
