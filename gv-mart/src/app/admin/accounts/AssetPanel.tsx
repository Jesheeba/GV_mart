import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/toast-context"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useConvertExpenseToAsset, useCreateFixedAsset, useUpdateFixedAsset } from "@/hooks/useAccounts"
import { guardReentry } from "@/lib/async-guard"
import { formatDate } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { ASSET_CATEGORIES, BILL_TYPES, COST_CENTRES, monthlyDepreciation, type AccountsExpenseLine, type FixedAsset } from "@/services/accounts"
import { errorText, moneyExact } from "./accountsFormat"
import { assetErrors, lifeInMonths, suggestAsset, SUGGESTED_LIFE_YEARS, type AssetDraft, type AssetPrefill } from "./accountsLogic"
import { ErrorNote, Field, SidePanel, Term, ViewBillButton } from "./accountsUi"
import { useBillUpload } from "./useBillUpload"

function startDraft(today: string, asset?: FixedAsset, line?: AccountsExpenseLine, prefill?: AssetPrefill): AssetDraft {
  if (asset) {
    const inYears = asset.life_months % 12 === 0
    return {
      category: asset.category, name: asset.name, cost: String(asset.cost), purchaseDate: asset.purchase_date, inUseDate: asset.in_use_date,
      life: String(inYears ? asset.life_months / 12 : asset.life_months), lifeUnit: inYears ? "years" : "months",
      residual: String(asset.residual_value), costCentre: asset.cost_centre, note: asset.note ?? "",
    }
  }
  const from = line
    ? {
        name: line.note ?? line.category_name ?? "", cost: line.amount, date: line.date, costCentre: line.cost_centre, note: line.note ?? "",
        category: suggestAsset({ note: line.note ?? "", categoryName: line.category_name ?? "", mainGroup: line.main_group, amount: line.amount })?.category ?? null,
      }
    : prefill
  return {
    category: from?.category ?? "", name: from?.name.slice(0, 200) ?? "", cost: from?.cost ? String(from.cost) : "", purchaseDate: from?.date ?? today, inUseDate: from?.date ?? today,
    life: "", lifeUnit: "years", residual: "", costCentre: from?.costCentre ?? "", note: from?.note.slice(0, 500) ?? "",
  }
}

/** Add an asset, correct one (`asset`), or turn a logged expense into one (`line`: its amount, date, note and bill move across). */
export function AssetPanel({ orgId, asset, line, prefill, onClose }: {
  orgId: string | undefined; asset?: FixedAsset; line?: AccountsExpenseLine; prefill?: AssetPrefill; onClose: () => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const create = useCreateFixedAsset()
  const update = useUpdateFixedAsset()
  const convert = useConvertExpenseToAsset()
  const uploadBill = useBillUpload(orgId)
  const [d, setD] = useState<AssetDraft>(() => startDraft(getIstNow().date, asset, line, prefill))
  const [file, setFile] = useState<File | null>(prefill?.file ?? null)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const running = useRef(false)
  const set = (patch: Partial<AssetDraft>) => setD((prev) => ({ ...prev, ...patch }))

  const errs = assetErrors(d, asset?.disposed_on)
  const err = (k: keyof AssetDraft) => (tried && errs[k] ? t(errs[k]) : undefined)
  const invalid = (k: keyof AssetDraft, id: string) => (err(k) ? { "aria-invalid": true as const, "aria-describedby": `${id}-error` } : {})
  const months = lifeInMonths(d.life, d.lifeUnit)
  const monthly = months == null ? null : monthlyDepreciation(Number(d.cost), Number(d.residual || 0), months)
  const suggested = d.category ? SUGGESTED_LIFE_YEARS[d.category] : null

  const save = () =>
    guardReentry(running, async () => {
      setTried(true)
      if (!orgId || Object.keys(errs).length > 0 || !d.category || !d.costCentre || months == null) return
      setError(null)
      setSaving(true)
      try {
        if (line) {
          await convert.mutateAsync({
            expenseId: line.id, category: d.category, name: d.name.trim(), inUseDate: d.inUseDate, lifeMonths: months,
            residualValue: Number(d.residual || 0), costCentre: d.costCentre,
          })
        } else {
          const billPath = (await uploadBill(file)) ?? asset?.bill_path ?? null
          const input = {
            category: d.category, name: d.name.trim(), purchase_date: d.purchaseDate, in_use_date: d.inUseDate, cost: Number(d.cost), life_months: months,
            residual_value: Number(d.residual || 0), cost_centre: d.costCentre, bill_path: billPath, note: d.note.trim() || null,
          }
          if (asset) await update.mutateAsync({ id: asset.id, patch: input })
          else await create.mutateAsync({ orgId, input })
        }
        toast.success(t("accounts.assetSaved"))
        onClose()
      } catch (e) {
        setError(errorText(e, t))
      } finally {
        setSaving(false)
      }
    })

  return (
    <SidePanel
      title={t(asset ? "accounts.editAsset" : "accounts.addAsset")}
      description={t(line ? "accounts.convertHint" : "accounts.assetPanelHint")}
      onClose={onClose}
      footer={
        <Button onClick={save} disabled={saving || !orgId}>
          {saving ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("common.save")}
        </Button>
      }
    >
      <Field id="asset-name" label={t("accounts.assetName")} error={err("name")}>
        <Input id="asset-name" autoFocus maxLength={200} placeholder={t("accounts.assetNamePlaceholder")} value={d.name} onChange={(e) => set({ name: e.target.value })} {...invalid("name", "asset-name")} />
      </Field>
      <ChoiceSelect
        id="asset-category" label={t("accounts.assetType")} value={d.category} error={err("category")}
        options={ASSET_CATEGORIES.map((c) => ({ value: c, label: t(`accounts.assetCategory.${c}`) }))} onChange={(category) => set({ category })}
      />
      {line ? (
        <p className="rounded-xl bg-surface-alt px-3.5 py-2.5 text-sm text-text">{t("accounts.convertFrom", { amount: moneyExact(line.amount), date: formatDate(line.date) })}</p>
      ) : (
        <Field id="asset-cost" label={t("accounts.assetCost")} error={err("cost")}>
          <Input id="asset-cost" type="number" inputMode="decimal" min={0} step="0.01" value={d.cost} onChange={(e) => set({ cost: e.target.value })} {...invalid("cost", "asset-cost")} />
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {line ? null : (
          <Field id="asset-bought" label={t("accounts.purchaseDate")} error={err("purchaseDate")}>
            <DatePicker
              id="asset-bought" value={d.purchaseDate} {...(err("purchaseDate") ? { "aria-invalid": true } : {})}
              // Most things are used from the day they are bought: the second date follows until it is set apart.
              onChange={(v) => set({ purchaseDate: v, inUseDate: d.inUseDate === d.purchaseDate || d.inUseDate < v ? v : d.inUseDate })}
            />
          </Field>
        )}
        <Field id="asset-in-use" label={t("accounts.inUseDate")} error={err("inUseDate")}>
          <DatePicker id="asset-in-use" value={d.inUseDate} min={d.purchaseDate} onChange={(v) => set({ inUseDate: v })} {...(err("inUseDate") ? { "aria-invalid": true } : {})} />
        </Field>
      </div>
      <Field
        id="asset-life" label={t("accounts.life")} error={err("life")}
        hint={suggested ? (
          <span>
            {t("accounts.lifeSuggestion", { count: suggested })}{" "}
            <button type="button" className="font-medium text-accent underline" onClick={() => set({ life: String(suggested), lifeUnit: "years" })}>{t("accounts.useSuggestion")}</button>
          </span>
        ) : null}
      >
        <div className="flex gap-2">
          <Input id="asset-life" type="number" inputMode="decimal" min={0} className="w-24" value={d.life} onChange={(e) => set({ life: e.target.value })} {...invalid("life", "asset-life")} />
          <select
            aria-label={t("accounts.lifeUnit")} value={d.lifeUnit} onChange={(e) => set({ lifeUnit: e.target.value as AssetDraft["lifeUnit"] })}
            className="h-10 rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
          >
            <option value="years">{t("accounts.years")}</option>
            <option value="months">{t("accounts.months")}</option>
          </select>
        </div>
      </Field>
      <Field id="asset-residual" label={t("accounts.residual")} hint={t("accounts.terms.residual.help")} error={err("residual")}>
        <Input id="asset-residual" type="number" inputMode="decimal" min={0} step="0.01" placeholder="0" value={d.residual} onChange={(e) => set({ residual: e.target.value })} {...invalid("residual", "asset-residual")} />
      </Field>
      <div aria-live="polite" className="rounded-xl bg-primary/10 px-3.5 py-3 text-sm text-text">
        {monthly == null || months == null ? t("accounts.monthlyEmpty") : <p className="font-semibold">{t("accounts.monthlyPreview", { amount: moneyExact(monthly), count: months })}</p>}
        <Term term="depreciation" className="mt-1 text-xs text-text-muted" />
      </div>
      <ChoiceSelect
        id="asset-side" label={t("accounts.classSide")} value={d.costCentre} error={err("costCentre")}
        options={COST_CENTRES.map((c) => ({ value: c, label: t(`accounts.costCentre.${c}`) }))} onChange={(costCentre) => set({ costCentre })}
      />
      {line ? null : (
        <>
          <Field id="asset-note" label={t("accounts.note")}>
            <Input id="asset-note" maxLength={500} value={d.note} onChange={(e) => set({ note: e.target.value })} />
          </Field>
          <Field id="asset-bill" label={t("accounts.billPhoto")} hint={file ? file.name : null}>
            {asset?.bill_path && !file ? <ViewBillButton path={asset.bill_path} /> : null}
            <Input id="asset-bill" type="file" accept={BILL_TYPES} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
        </>
      )}
      <ErrorNote>{error}</ErrorNote>
    </SidePanel>
  )
}
