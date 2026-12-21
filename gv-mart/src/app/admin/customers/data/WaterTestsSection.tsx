import { useState } from "react"
import { useTranslation } from "react-i18next"
import { FileText, Loader2, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useToast } from "@/components/ui/toast-context"
import { useAddWaterTest, useRequestWaterTest } from "@/hooks/useCustomerData"
import { getIstNow } from "@/lib/ist"
import { formatDate } from "@/lib/formatDate"
import { FIELD_W, NO_SPINNER } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"
import { ODOURS, waterTestSchema } from "@/lib/validation/customerData"
import { REPORT_TYPES, getReportUrl, latestReading, reportFileError, type CustomerData, type Odour, type WaterTest } from "@/services/customerData"
import { DataSection } from "./shared"
import { errorText, numOrNull } from "./helpers"

const READINGS = [
  { key: "tdsPpm", col: "tds_ppm", step: "1" },
  { key: "ph", col: "ph", step: "0.1" },
  { key: "turbidityNtu", col: "turbidity_ntu", step: "0.1" },
  { key: "calciumPpm", col: "calcium_ppm", step: "1" },
  { key: "magnesiumPpm", col: "magnesium_ppm", step: "1" },
  { key: "totalHardnessPpm", col: "total_hardness_ppm", step: "1" },
] as const
type ReadingKey = (typeof READINGS)[number]["key"]

/** Section 4: latest result, history, add a result (+ report), or request a test when there is none. */
export function WaterTestsSection({ customerId, orgId, data }: { customerId: string; orgId: string; data: CustomerData }) {
  const { t } = useTranslation()
  const [adding, setAdding] = useState(false)
  const request = useRequestWaterTest(customerId)
  const latest = latestReading(data)

  const summary = (r: { tds_ppm: number | null; ph: number | null; total_hardness_ppm: number | null }) =>
    [
      r.tds_ppm != null ? `${t("customers.data.tests.tds")} ${r.tds_ppm}` : null,
      r.ph != null ? `${t("customers.data.tests.ph")} ${r.ph}` : null,
      r.total_hardness_ppm != null ? `${t("customers.data.tests.hardness")} ${r.total_hardness_ppm}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || "—"

  return (
    <DataSection
      n={4}
      title={t("customers.data.tests.title")}
      actions={
        adding ? null : (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" />
            {t("customers.data.tests.add")}
          </Button>
        )
      }
    >
      {latest ? (
        <div className="rounded-xl bg-surface-alt px-3 py-2.5 text-sm">
          <p className="text-xs font-semibold text-text">
            {latest.kind === "test"
              ? t("customers.data.tests.latestStaff", { date: formatDate(latest.test.tested_on) })
              : t("customers.data.tests.latestTechnician", { date: formatDate(latest.reading.tested_on) })}
          </p>
          <p className="text-text">{summary(latest.kind === "test" ? latest.test : latest.reading)}</p>
        </div>
      ) : (
        <div className="space-y-2 rounded-xl border border-dashed border-border px-3 py-3 text-sm">
          <p className="text-text">{t("customers.data.tests.noResult")}</p>
          {data.test_request ? (
            <p className="text-xs text-text-muted">
              {t("customers.data.tests.requested", { date: data.test_request.due_date ? formatDate(data.test_request.due_date) : "—" })}
            </p>
          ) : (
            <Button size="sm" variant="outline" onClick={() => request.mutate()} disabled={request.isPending}>
              {request.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("customers.data.tests.request")}
            </Button>
          )}
          {request.isError ? (
            <p role="alert" className="text-xs text-danger">
              {errorText(request.error)}
            </p>
          ) : null}
        </div>
      )}
      {adding ? <AddTestForm customerId={customerId} orgId={orgId} onDone={() => setAdding(false)} /> : null}
      {data.tests.length ? (
        <ul className="space-y-1.5" aria-label={t("customers.data.tests.history")}>
          {data.tests.map((test) => (
            <TestLine key={test.id} test={test} />
          ))}
        </ul>
      ) : null}
    </DataSection>
  )
}

function TestLine({ test }: { test: WaterTest }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [opening, setOpening] = useState(false)
  const values = [
    ...READINGS.map((r) => (test[r.col] != null ? `${t(`customers.data.tests.fields.${r.key}`)} ${test[r.col]}` : null)),
    test.odour ? `${t("customers.data.tests.fields.odour")}: ${t(`customers.data.tests.odourOptions.${test.odour}`)}` : null,
  ].filter(Boolean)
  const openReport = async () => {
    if (!test.report_path) return
    setOpening(true)
    try {
      window.open(await getReportUrl(test.report_path), "_blank", "noopener")
    } catch (e) {
      toast.error(errorText(e))
    } finally {
      setOpening(false)
    }
  }
  return (
    <li className="flex items-start justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm">
      <div className="min-w-0">
        <p className="font-medium text-text">{formatDate(test.tested_on)}</p>
        <p className="text-xs text-text-muted">{values.join(" · ") || "—"}</p>
        {test.entered_by_name ? <p className="text-[11px] text-text-muted">{t("customers.data.tests.enteredBy", { name: test.entered_by_name })}</p> : null}
      </div>
      {test.report_path ? (
        <Button size="sm" variant="ghost" onClick={openReport} disabled={opening}>
          {opening ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}
          {t("customers.data.tests.report")}
        </Button>
      ) : null}
    </li>
  )
}

function AddTestForm({ customerId, orgId, onDone }: { customerId: string; orgId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const add = useAddWaterTest(customerId, orgId)
  const today = getIstNow().date
  const [testedOn, setTestedOn] = useState(today)
  const [readings, setReadings] = useState<Record<ReadingKey, string>>({ tdsPpm: "", ph: "", turbidityNtu: "", calciumPpm: "", magnesiumPpm: "", totalHardnessPpm: "" })
  const [odour, setOdour] = useState<Odour | "">("")
  const [report, setReport] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const submit = async () => {
    const parsed = waterTestSchema(today).safeParse({
      testedOn,
      ...Object.fromEntries(READINGS.map((r) => [r.key, numOrNull(readings[r.key]) ?? undefined])),
      odour,
      hasReport: !!report,
    })
    const fileError = report ? reportFileError(report) : null
    if (!parsed.success || fileError) {
      const next: Record<string, string> = {}
      for (const issue of parsed.success ? [] : parsed.error.issues) next[String(issue.path[0])] ??= issue.message
      if (fileError) next.report = fileError
      setErrors(next)
      return
    }
    setErrors({})
    const v = parsed.data
    await add.mutateAsync({
      values: {
        testedOn: v.testedOn,
        tdsPpm: v.tdsPpm,
        ph: v.ph,
        odour: v.odour,
        turbidityNtu: v.turbidityNtu,
        calciumPpm: v.calciumPpm,
        magnesiumPpm: v.magnesiumPpm,
        totalHardnessPpm: v.totalHardnessPpm,
      },
      report,
    })
    onDone()
  }

  const fieldError = (key: string) =>
    errors[key] ? (
      <p id={`cdf-test-${key}-error`} role="alert" className="text-xs text-danger">
        {t(errors[key])}
      </p>
    ) : null

  return (
    <div className="space-y-3 rounded-xl border border-border p-3">
      <div className="space-y-1.5">
        <Label htmlFor="cdf-test-date">{t("customers.data.tests.date")}</Label>
        <DatePicker id="cdf-test-date" value={testedOn} max={today} aria-invalid={!!errors.testedOn} onChange={setTestedOn} />
        {fieldError("testedOn")}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {READINGS.map((r) => (
          <div key={r.key} className="space-y-1.5">
            <Label htmlFor={`cdf-test-${r.key}`}>{t(`customers.data.tests.fields.${r.key}`)}</Label>
            <Input
              id={`cdf-test-${r.key}`}
              type="number"
              inputMode="decimal"
              min={0}
              step={r.step}
              className={cn(FIELD_W.reading, NO_SPINNER)}
              value={readings[r.key]}
              aria-invalid={!!errors[r.key] || undefined}
              aria-describedby={errors[r.key] ? `cdf-test-${r.key}-error` : undefined}
              onChange={(e) => setReadings((s) => ({ ...s, [r.key]: e.target.value }))}
            />
            {fieldError(r.key)}
          </div>
        ))}
        <ChoiceSelect
          id="cdf-test-odour"
          label={t("customers.data.tests.fields.odour")}
          value={odour}
          options={ODOURS.map((o) => ({ value: o, label: t(`customers.data.tests.odourOptions.${o}`) }))}
          onChange={setOdour}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="cdf-test-report">{t("customers.data.tests.reportUpload")}</Label>
        <input
          id="cdf-test-report"
          type="file"
          accept={REPORT_TYPES.join(",")}
          className="block w-full text-sm text-text file:mr-3 file:rounded-lg file:border file:border-border file:bg-surface file:px-3 file:py-1.5 file:text-sm"
          onChange={(e) => setReport(e.target.files?.[0] ?? null)}
        />
        <p className="text-xs text-text-muted">{t("customers.data.tests.reportHint")}</p>
        {fieldError("report")}
      </div>
      {add.isError ? (
        <p role="alert" className="text-xs text-danger">
          {errorText(add.error)}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone} disabled={add.isPending}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" onClick={submit} disabled={add.isPending}>
          {add.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
      </div>
    </div>
  )
}
