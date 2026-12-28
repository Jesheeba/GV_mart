import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { useRunAmcAutomation } from "@/hooks/useAmcRenewal"
import { useUpdateSettings } from "@/hooks/useMasters"
import { useProfile } from "@/hooks/useProfile"
import { FIELD_W } from "@/lib/fieldWidth"
import type { Tables } from "@/types/database"

// the same limits as the checks on the settings table
const FIELDS = [
  { key: "amc_renewal_task_days", min: 1, max: 60 },
  { key: "amc_service_call_days", min: 0, max: 14 },
  { key: "amc_escalate_days", min: 1, max: 30 },
] as const
type Key = (typeof FIELDS)[number]["key"]

/** Masters > Settings: when the nightly job makes AMC calls, and a button to run it now (master). */
export function AmcAutomationCard({ settings }: { settings: Tables<"settings"> }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { data: profile } = useProfile()
  const update = useUpdateSettings(settings.org_id)
  const run = useRunAmcAutomation()
  const [values, setValues] = useState<Record<Key, string>>({
    amc_renewal_task_days: String(settings.amc_renewal_task_days),
    amc_service_call_days: String(settings.amc_service_call_days),
    amc_escalate_days: String(settings.amc_escalate_days),
  })
  const isValid = (f: (typeof FIELDS)[number]) => {
    const n = Number(values[f.key])
    return values[f.key].trim() !== "" && Number.isInteger(n) && n >= f.min && n <= f.max
  }
  const onError = (e: unknown) => toast.error(e instanceof Error && e.message ? e.message : t("common.actionFailed"))

  return (
    <Card className="gap-3.5 px-5">
      <div>
        <h3 className="text-sm font-semibold text-text">{t("masters.amcAutomation.title")}</h3>
        <p className="text-xs text-text-muted">{t("masters.amcAutomation.hint")}</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {FIELDS.map((f) => (
          <div key={f.key} className="space-y-1.5">
            <Label htmlFor={f.key}>{t(`masters.amcAutomation.${f.key}`)}</Label>
            <Input
              id={f.key}
              type="number"
              inputMode="numeric"
              min={f.min}
              max={f.max}
              step="1"
              className={FIELD_W.qty}
              value={values[f.key]}
              aria-invalid={!isValid(f)}
              aria-describedby={`${f.key}-hint`}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            />
            <p id={`${f.key}-hint`} className={isValid(f) ? "text-xs text-text-muted" : "text-xs text-danger"}>
              {t("masters.amcAutomation.range", { min: f.min, max: f.max })}
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {profile?.role === "master" ? (
          <Button
            variant="outline"
            disabled={run.isPending}
            onClick={() =>
              run.mutate(undefined, {
                onSuccess: (r) =>
                  r.error
                    ? toast.error(t("masters.amcAutomation.ranWithError", { error: r.error }))
                    : toast.success(t("masters.amcAutomation.ran", { renewal: r.renewal ?? 0, service: r.service ?? 0 })),
                onError,
              })
            }
          >
            {run.isPending ? <Loader2 className="size-4 animate-spin" /> : t("masters.amcAutomation.runNow")}
          </Button>
        ) : null}
        <Button
          disabled={!FIELDS.every(isValid) || update.isPending}
          onClick={() =>
            update.mutate(
              {
                amc_renewal_task_days: Number(values.amc_renewal_task_days),
                amc_service_call_days: Number(values.amc_service_call_days),
                amc_escalate_days: Number(values.amc_escalate_days),
              },
              { onSuccess: () => toast.success(t("masters.amcAutomation.saved")), onError }
            )
          }
        >
          {update.isPending ? <Loader2 className="size-4 animate-spin" /> : t("common.save")}
        </Button>
      </div>
    </Card>
  )
}
