import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useFixedAssets, useRemoveFixedAsset, useUpdateFixedAsset } from "@/hooks/useAccounts"
import { guardReentry } from "@/lib/async-guard"
import { formatDate } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import type { FixedAsset } from "@/services/accounts"
import { errorText, money, moneyExact } from "./accountsFormat"
import { costsThisMonth, type AccountsPanel } from "./accountsLogic"
import { ConfirmDialog, ErrorNote, Field, Loaded, Panel, Term, ViewBillButton } from "./accountsUi"

export function AssetsTab({ orgId, open }: { orgId: string | undefined; open: (p: AccountsPanel) => void }) {
  const { t } = useTranslation()
  const today = getIstNow().date
  const query = useFixedAssets(orgId)
  const remove = useRemoveFixedAsset()
  const update = useUpdateFixedAsset()
  const [dialog, setDialog] = useState<{ kind: "dispose" | "undo" | "remove"; asset: FixedAsset } | null>(null)
  const close = () => setDialog(null)

  return (
    <Loaded query={query} rows={6}>
      {(assets) => (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Total term="bookValue" value={money(assets.reduce((s, a) => s + a.book_value, 0))} />
            <Total term="depreciation" value={money(assets.reduce((s, a) => s + (costsThisMonth(a, today) ? a.monthly : 0), 0))} suffix={t("accounts.perMonth")} />
          </div>
          <Panel
            title={t("accounts.tabs.assets")}
            action={<Button size="sm" onClick={() => open({ kind: "asset" })}><Plus className="size-4" aria-hidden />{t("accounts.addAsset")}</Button>}
          >
            <p className="mb-2 text-xs text-text-muted">{t("accounts.assetsNote")}</p>
            {assets.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-text-muted">{t("accounts.noAssets")}</p>
            ) : (
              <ul className="divide-y divide-border">
                {assets.map((a) => (
                  <li key={a.id} className="space-y-2 py-3 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words font-semibold text-text">{a.name}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-bold tabular-nums text-text">{moneyExact(a.book_value)}</p>
                        <p className="text-xs text-text-muted">{t("accounts.valueNow")}</p>
                      </div>
                    </div>
                    <p className="text-xs text-text-muted">
                      {t(`accounts.assetCategory.${a.category}`)} · {t(`accounts.costCentre.${a.cost_centre}`)} · {t("accounts.boughtFor", { amount: moneyExact(a.cost), date: formatDate(a.purchase_date) })}
                    </p>
                    {a.disposed_on ? (
                      <p className="text-xs font-medium text-text">
                        {t("accounts.disposedLine", { date: formatDate(a.disposed_on), amount: moneyExact(a.disposal_amount ?? 0) })}{a.disposal_reason ? ` · ${a.disposal_reason}` : ""}
                      </p>
                    ) : (
                      <div>
                        <div className="h-2 overflow-hidden rounded-full bg-border" aria-hidden>
                          <div className="h-full rounded-full bg-ink" style={{ width: `${(a.months_used / a.life_months) * 100}%` }} />
                        </div>
                        <p className="mt-1 text-xs text-text-muted">
                          {t("accounts.lifeUsed", { used: a.months_used, total: a.life_months })} · {t("accounts.monthlyCost", { amount: moneyExact(a.monthly) })}
                        </p>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1">
                      <Button size="xs" variant="ghost" onClick={() => open({ kind: "asset", asset: a })}>{t("common.edit")}</Button>
                      <Button size="xs" variant="ghost" onClick={() => setDialog({ kind: a.disposed_on ? "undo" : "dispose", asset: a })}>
                        {t(a.disposed_on ? "accounts.undoDispose" : "accounts.dispose")}
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => setDialog({ kind: "remove", asset: a })}>{t("common.remove")}</Button>
                      {a.bill_path ? <ViewBillButton path={a.bill_path} /> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {dialog?.kind === "dispose" ? <DisposeDialog asset={dialog.asset} today={today} onClose={close} /> : null}
          {dialog?.kind === "undo" ? (
            <ConfirmDialog
              title={t("accounts.undoDispose")} body={t("accounts.undoDisposeBody", { name: dialog.asset.name })} confirmLabel={t("common.confirm")} onClose={close}
              onConfirm={() => update.mutateAsync({ id: dialog.asset.id, patch: { disposed_on: null, disposal_amount: null, disposal_reason: null } })}
            />
          ) : null}
          {dialog?.kind === "remove" ? (
            <ConfirmDialog
              title={t("accounts.removeAsset")} confirmLabel={t("common.remove")} onClose={close} onConfirm={() => remove.mutateAsync(dialog.asset.id)}
              body={t(dialog.asset.source_expense_id ? "accounts.removeAssetConverted" : "accounts.removeAssetBody", { name: dialog.asset.name })}
            />
          ) : null}
        </div>
      )}
    </Loaded>
  )
}

function Total({ term, value, suffix }: { term: "bookValue" | "depreciation"; value: string; suffix?: string }) {
  return (
    <div className="rounded-card border border-border bg-surface p-5">
      <Term term={term} className="text-sm font-medium text-text-muted" />
      <p className="mt-2 text-2xl font-extrabold tabular-nums tracking-tight text-text">{value} {suffix ? <span className="text-sm font-medium text-text-muted">{suffix}</span> : null}</p>
    </div>
  )
}

function DisposeDialog({ asset, today, onClose }: { asset: FixedAsset; today: string; onClose: () => void }) {
  const { t } = useTranslation()
  const update = useUpdateFixedAsset()
  const [date, setDate] = useState(asset.in_use_date > today ? asset.in_use_date : today)
  const [amount, setAmount] = useState("")
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  const save = () =>
    guardReentry(running, async () => {
      if (amount.trim() === "" || !(Number(amount) >= 0)) return setError(t("accounts.errors.disposalAmount"))
      if (!reason.trim()) return setError(t("accounts.errors.reason"))
      setError(null)
      try {
        await update.mutateAsync({ id: asset.id, patch: { disposed_on: date, disposal_amount: Number(amount), disposal_reason: reason.trim() } })
        onClose()
      } catch (e) {
        setError(errorText(e, t))
      }
    })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>{t("accounts.dispose")}: {asset.name}</DialogTitle>
        <DialogDescription>{t("accounts.disposeBody")}</DialogDescription>
        <Field id="dispose-date" label={t("accounts.date")}>
          <DatePicker id="dispose-date" value={date} min={asset.in_use_date} onChange={setDate} />
        </Field>
        <Field id="dispose-amount" label={t("accounts.amountReceived")} hint={t("accounts.amountReceivedHint")}>
          <Input id="dispose-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field id="dispose-reason" label={t("accounts.reason")}>
          <Input id="dispose-reason" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
          <Button onClick={save} disabled={update.isPending}>
            {update.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
