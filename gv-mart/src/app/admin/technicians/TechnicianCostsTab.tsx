import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Trash2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { useToast } from "@/components/ui/toast-context"
import { useCostProfiles, useEmployeeCost, useMonthCosts, useTechnicianCostMutations } from "@/hooks/useTechnicianCosts"
import { toLocalMonthString } from "@/lib/local-date"
import { formatCurrency } from "@/lib/sale-calc"
import { FIELD_W, NO_SPINNER } from "@/lib/fieldWidth"
import { costProfileSchema, EMPLOYEE_COST_LINES, monthCostsSchema } from "@/lib/validation/technicianCosts"
import type { CostProfileRow } from "@/services/technicianCosts"
import type { ZodType } from "zod"

const PROFILE_FIELDS = ["accommodation", "food", "esiPf", "other"] as const
const MONTH_FIELDS = ["overtime", "travel", "rewards"] as const
const asText = (n: number | null | undefined) => (n ? String(n) : "")
const monthLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "numeric" })

/** Technician scorecard feature 1 — the client's "Technician Total Employee Cost" sheet for one technician and month.
 *  Master only (the tab is only rendered for the master; RLS and the RPC refuse everyone else anyway). */
export function TechnicianCostsTab({ technicianId, orgId }: { technicianId: string | undefined; orgId: string | undefined }) {
  const { t } = useTranslation()
  const [month, setMonth] = useState(toLocalMonthString(new Date()))
  const period = `${month}-01`
  const total = useEmployeeCost(technicianId, period)
  const monthCosts = useMonthCosts(technicianId, period)
  const profiles = useCostProfiles(technicianId)
  const m = useTechnicianCostMutations(orgId, technicianId)
  const { toast } = useToast()

  // Profile row in force for the chosen month = latest effective_month <= period (same rule as the DB).
  const current = (profiles.data ?? []).find((p) => p.effective_month <= period) ?? null

  const [monthForm, setMonthForm] = useState<Record<(typeof MONTH_FIELDS)[number], string>>({ overtime: "", travel: "", rewards: "" })
  const [profileForm, setProfileForm] = useState<Record<(typeof PROFILE_FIELDS)[number], string>>({ accommodation: "", food: "", esiPf: "", other: "" })
  const [effectiveMonth, setEffectiveMonth] = useState(month)
  const [error, setError] = useState<{ form: "month" | "profile"; key: string } | null>(null)

  useEffect(() => {
    const r = monthCosts.data
    setMonthForm({ overtime: asText(r?.overtime), travel: asText(r?.travel), rewards: asText(r?.rewards) })
  }, [monthCosts.data])
  useEffect(() => {
    setProfileForm({ accommodation: asText(current?.accommodation), food: asText(current?.food), esiPf: asText(current?.esi_pf), other: asText(current?.other) })
    setEffectiveMonth(month)
  }, [current, month])

  function parse<T>(schema: ZodType<T>, raw: unknown, form: "month" | "profile"): T | null {
    const r = schema.safeParse(raw)
    if (r.success) {
      setError(null)
      return r.data
    }
    setError({ form, key: r.error.issues[0]?.message ?? "technicians.costs.errors.amount" })
    return null
  }

  function saveMonth() {
    const input = parse(monthCostsSchema, { period, ...monthForm }, "month")
    if (!input) return
    m.saveMonth.mutate(input, {
      onSuccess: () => toast.success(t("technicians.costs.saved")),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("technicians.costs.saveFailed")),
    })
  }

  function saveProfile() {
    const input = parse(costProfileSchema, { effectiveMonth: `${effectiveMonth}-01`, ...profileForm }, "profile")
    if (!input) return
    m.saveProfile.mutate(input, {
      onSuccess: () => toast.success(t("technicians.costs.saved")),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("technicians.costs.saveFailed")),
    })
  }

  function removeProfile(row: CostProfileRow) {
    if (!window.confirm(t("technicians.costs.confirmRemove", { month: monthLabel(row.effective_month) }))) return
    m.deleteProfile.mutate(row.id, {
      onSuccess: () => toast.success(t("technicians.costs.removed")),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("technicians.costs.saveFailed")),
    })
  }

  const amountInput = (id: string, label: string, value: string, onChange: (v: string) => void) => (
    <div className="space-y-1" key={id}>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" inputMode="decimal" min={0} step="1" className={`${FIELD_W.amount} ${NO_SPINNER}`} value={value} placeholder="0" onChange={(e) => onChange(e.target.value)} />
    </div>
  )

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="costs-month">{t("technicians.costs.month")}</Label>
        <Input id="costs-month" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-9 max-w-44" />
      </div>

      <Card className="gap-2.5 px-5">
        <p className="text-sm font-semibold text-text">{t("technicians.costs.breakdownTitle", { month: monthLabel(period) })}</p>
        {total.isLoading ? (
          <Skeleton className="h-48 w-full" />
        ) : total.error ? (
          <p className="text-sm text-danger">{t("technicians.costs.loadFailed")}</p>
        ) : total.data ? (
          <>
            {!total.data.payroll_computed ? (
              <p className="flex items-start gap-1.5 rounded-lg bg-warning/10 p-2 text-xs text-text">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                {t("technicians.costs.payrollNotComputed")}
              </p>
            ) : null}
            <table className="w-full text-sm">
              <caption className="sr-only">{t("technicians.costs.breakdownTitle", { month: monthLabel(period) })}</caption>
              <thead>
                <tr className="text-left text-xs text-text-muted">
                  <th scope="col" className="py-1 font-medium">{t("technicians.costs.item")}</th>
                  <th scope="col" className="hidden py-1 font-medium sm:table-cell">{t("technicians.costs.source")}</th>
                  <th scope="col" className="py-1 text-right font-medium">{t("technicians.costs.amount")}</th>
                </tr>
              </thead>
              <tbody>
                {EMPLOYEE_COST_LINES.map(([key, source]) => (
                  <tr key={key} className="border-t border-border">
                    <th scope="row" className="py-1.5 text-left font-normal text-text">{t(`technicians.costs.lines.${key}`)}</th>
                    <td className="hidden py-1.5 text-xs text-text-muted sm:table-cell">{t(`technicians.costs.sources.${source}`)}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatCurrency(total.data[key])}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-border font-semibold">
                  <th scope="row" colSpan={2} className="py-1.5 text-left">{t("technicians.costs.total")}</th>
                  <td className="py-1.5 text-right tabular-nums">{formatCurrency(total.data.total)}</td>
                </tr>
              </tfoot>
            </table>
          </>
        ) : null}
      </Card>

      <Card className="gap-2.5 px-5">
        <p className="text-sm font-semibold text-text">{t("technicians.costs.monthTitle", { month: monthLabel(period) })}</p>
        <p className="text-xs text-text-muted">{t("technicians.costs.monthHint")}</p>
        <div className="flex flex-wrap gap-3">
          {MONTH_FIELDS.map((f) => amountInput(`costs-${f}`, t(`technicians.costs.lines.${f}`), monthForm[f], (v) => setMonthForm((s) => ({ ...s, [f]: v }))))}
        </div>
        {error?.form === "month" ? <p role="alert" className="text-xs text-danger">{t(error.key)}</p> : null}
        <Button type="button" size="sm" className="w-fit" disabled={m.saveMonth.isPending || monthCosts.isLoading} onClick={saveMonth}>
          {m.saveMonth.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {t("technicians.costs.save")}
        </Button>
      </Card>

      <Card className="gap-2.5 px-5">
        <p className="text-sm font-semibold text-text">{t("technicians.costs.fixedTitle")}</p>
        <p className="text-xs text-text-muted">{t("technicians.costs.fixedHint")}</p>
        <div className="flex flex-wrap gap-3">
          <div className="space-y-1">
            <Label htmlFor="costs-effective">{t("technicians.costs.effectiveFrom")}</Label>
            <Input id="costs-effective" type="month" value={effectiveMonth} onChange={(e) => e.target.value && setEffectiveMonth(e.target.value)} className="h-10 max-w-44" />
          </div>
          {PROFILE_FIELDS.map((f) =>
            amountInput(`costs-${f}`, t(`technicians.costs.lines.${f === "esiPf" ? "esi_pf" : f}`), profileForm[f], (v) => setProfileForm((s) => ({ ...s, [f]: v }))),
          )}
        </div>
        {error?.form === "profile" ? <p role="alert" className="text-xs text-danger">{t(error.key)}</p> : null}
        <Button type="button" size="sm" className="w-fit" disabled={m.saveProfile.isPending || profiles.isLoading} onClick={saveProfile}>
          {m.saveProfile.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {t("technicians.costs.save")}
        </Button>

        {(profiles.data ?? []).length > 0 ? (
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="mt-1 w-full min-w-[30rem] text-sm">
              <caption className="py-1 text-left text-xs font-medium text-text-muted">{t("technicians.costs.history")}</caption>
              <thead>
                <tr className="text-left text-xs text-text-muted">
                  <th scope="col" className="py-1 font-medium">{t("technicians.costs.effectiveFrom")}</th>
                  {PROFILE_FIELDS.map((f) => (
                    <th key={f} scope="col" className="py-1 text-right font-medium">{t(`technicians.costs.lines.${f === "esiPf" ? "esi_pf" : f}`)}</th>
                  ))}
                  <th scope="col"><span className="sr-only">{t("technicians.costs.remove")}</span></th>
                </tr>
              </thead>
              <tbody>
                {(profiles.data ?? []).map((p) => (
                  <tr key={p.id} className="border-t border-border">
                    <td className="py-1.5">{monthLabel(p.effective_month)}</td>
                    {[p.accommodation, p.food, p.esi_pf, p.other].map((v, i) => (
                      <td key={i} className="py-1.5 text-right tabular-nums">{formatCurrency(v)}</td>
                    ))}
                    <td className="py-1.5 text-right">
                      <Button type="button" variant="ghost" size="icon" aria-label={t("technicians.costs.removeRow", { month: monthLabel(p.effective_month) })} disabled={m.deleteProfile.isPending} onClick={() => removeProfile(p)}>
                        <Trash2 className="size-3.5" aria-hidden />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : profiles.isLoading ? null : (
          <p className="text-xs text-text-muted">{t("technicians.costs.notSet")}</p>
        )}
      </Card>
    </div>
  )
}
