import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { GstSummary } from "@/components/shared/GstSummary"
import { PaymentModeFields } from "@/components/shared/PaymentModeFields"
import { useAmcRenewal, useLogRenewalCall, useRenewalPeople, useRenewAmcContract } from "@/hooks/useAmcRenewal"
import { amcPlansHooks, useSettings } from "@/hooks/useMasters"
import { RENEWAL_DECLINE_REASONS, outcomeAsks, outcomesFor, renewAmcSchema, renewalCallProblem, type RenewalCallInput, type RenewalOutcome } from "@/lib/amcRenewal"
import { planTotalOf } from "@/lib/amc-window"
import { formatShortDate, formatShortDateTime } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { OFFICE_PAYMENT_MODES, paymentDetailPayload, type OfficePaymentMode } from "@/lib/paymentModes"
import { defaultGstMode, formatCurrency, gstModeParts, type GstMode } from "@/lib/sale-calc"
import type { AmcRenewalRow } from "@/services/amcRenewal"

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** AMC renewal call (task ref_type amc_renewal, ref_id = the expiring AMC): facts, then one call result. See build-docs/features/amc-renewal.md. */
export function AmcRenewalTaskPanel({ contractId, orgId, canAct, onDone }: { contractId: string; orgId: string; canAct: boolean; onDone: () => void }) {
  const { t } = useTranslation()
  const { data: renewal, isLoading, isError } = useAmcRenewal(contractId)
  const [result, setResult] = useState<RenewalOutcome | "renew" | "">("")

  if (isLoading) return <p className="text-sm text-text-muted">{t("common.loading")}</p>
  if (isError) return <p className="text-sm text-danger">{t("amcRenewal.loadFailed")}</p>
  if (!renewal) return <p className="text-sm text-text-muted">{t("amcRenewal.cancelled")}</p>

  const facts: [string, string | null][] = [
    ["product", renewal.product_name],
    ["plan", renewal.plan_name],
    ["expiry", formatShortDate(renewal.expiry_date)],
    ["amount", formatCurrency(renewal.renewal_amount)],
    ["lastCall", renewal.last_followup_at && `${formatShortDateTime(renewal.last_followup_at)}${renewal.last_outcome ? ` · ${t(`amcRenewal.outcome.${renewal.last_outcome}`)}` : ""}`],
    ["promised", renewal.promised_amount == null ? null : formatCurrency(renewal.promised_amount)],
    ["reason", renewal.reason && t(`amcRenewal.reason.${renewal.reason}`)],
    ["remarks", renewal.remarks],
  ]

  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-text">{renewal.customer_name}</p>
        {renewal.customer_mobile ? (
          <a href={`tel:${renewal.customer_mobile}`} className="font-semibold text-accent underline">
            {renewal.customer_mobile}
          </a>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-muted">{t(`amcRenewal.fact.${k}`)}</dt>
            <dd className="break-words text-text">{v}</dd>
          </div>
        ))}
      </dl>
      {renewal.renewal_status === "renewed" ? <p className="font-medium text-success">{t("amcRenewal.alreadyRenewed")}</p> : null}
      {canAct && renewal.renewal_status !== "renewed" ? (
        <div className="space-y-3 border-t border-border pt-2.5">
          <ChoiceSelect
            id="renewalResult"
            label={t("amcRenewal.result")}
            value={result}
            options={(["renew", ...outcomesFor(renewal.renewal_status)] as const).map((o) => ({ value: o, label: t(`amcRenewal.outcome.${o}`) }))}
            onChange={setResult}
          />
          {result === "renew" ? <RenewForm renewal={renewal} orgId={orgId} onDone={onDone} /> : null}
          {result && result !== "renew" ? <CallResultForm key={result} outcome={result} contractId={contractId} assigneeId={renewal.assignee_id} orgId={orgId} onDone={onDone} /> : null}
        </div>
      ) : null}
    </div>
  )
}

function CallResultForm({ outcome, contractId, assigneeId, orgId, onDone }: { outcome: RenewalOutcome; contractId: string; assigneeId: string | null; orgId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const save = useLogRenewalCall(contractId)
  const { data: people } = useRenewalPeople(outcomeAsks(outcome, "assignee") ? orgId : undefined)
  const [v, setV] = useState<Omit<RenewalCallInput, "outcome">>({ date: "", time: "", note: "", amount: "", assigneeId: "", reason: "" })
  const [tried, setTried] = useState(false)
  const set = (patch: Partial<typeof v>) => setV((old) => ({ ...old, ...patch }))
  const today = getIstNow().date
  const problem = renewalCallProblem({ outcome, ...v }, today)
  const noteRequired = outcomeAsks(outcome, "note") || v.reason === "other"

  function submit() {
    setTried(true)
    if (problem || save.isPending) return
    save.mutate({ outcome, ...v }, {
      onSuccess: () => {
        toast.success(t("amcRenewal.saved"))
        onDone()
      },
      onError: (e) => toast.error(errorText(e, t("common.actionFailed"))),
    })
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-text-muted">{t(`amcRenewal.hint.${outcome}`)}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {outcomeAsks(outcome, "date") ? (
          <div className="space-y-1.5">
            <Label htmlFor="renewalDate">{t("amcRenewal.date")}</Label>
            <DatePicker id="renewalDate" value={v.date} onChange={(date) => set({ date })} min={today} className="w-44" />
          </div>
        ) : null}
        {outcomeAsks(outcome, "time") ? (
          <div className="space-y-1.5">
            <Label htmlFor="renewalTime">{t("amcRenewal.time")}</Label>
            <Input id="renewalTime" type="time" value={v.time} onChange={(e) => set({ time: e.target.value })} />
          </div>
        ) : null}
        {outcomeAsks(outcome, "amount") ? (
          <div className="space-y-1.5">
            <Label htmlFor="renewalAmount">{t("amcRenewal.amount")}</Label>
            <Input id="renewalAmount" type="number" inputMode="decimal" min={1} value={v.amount} onChange={(e) => set({ amount: e.target.value })} />
          </div>
        ) : null}
        {outcomeAsks(outcome, "assignee") ? (
          <ChoiceSelect
            id="renewalPerson"
            label={t("amcRenewal.person")}
            value={v.assigneeId}
            options={(people ?? []).filter((p) => p.id !== assigneeId).map((p) => ({ value: p.id, label: p.full_name }))}
            onChange={(id) => set({ assigneeId: id })}
          />
        ) : null}
        {outcomeAsks(outcome, "reason") ? (
          <ChoiceSelect
            id="renewalReason"
            label={t("amcRenewal.whyNo")}
            value={v.reason}
            options={RENEWAL_DECLINE_REASONS.map((r) => ({ value: r, label: t(`amcRenewal.reason.${r}`) }))}
            onChange={(reason) => set({ reason })}
          />
        ) : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="renewalNote">{t(noteRequired ? "amcRenewal.note" : "amcRenewal.noteOptional")}</Label>
        <textarea
          id="renewalNote"
          rows={2}
          maxLength={500}
          value={v.note}
          onChange={(e) => set({ note: e.target.value })}
          className="w-full resize-none rounded-xl border border-input bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:border-ring"
        />
      </div>
      {tried && problem ? <p role="alert" className="text-xs text-danger">{t(problem)}</p> : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={submit} disabled={save.isPending}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("amcRenewal.save")}
        </Button>
      </div>
    </div>
  )
}

function RenewForm({ renewal, orgId, onDone }: { renewal: AmcRenewalRow; orgId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const renew = useRenewAmcContract()
  const { data: plans } = amcPlansHooks.useList(orgId)
  const { data: settings } = useSettings(orgId)
  const [planId, setPlanId] = useState(renewal.plan_id)
  const [method, setMethod] = useState<OfficePaymentMode | "">("")
  const [txnId, setTxnId] = useState("")
  const [description, setDescription] = useState("")
  const [gstChoice, setGstChoice] = useState<GstMode | null>(null)
  const [tried, setTried] = useState(false)
  const gstMode = gstChoice ?? defaultGstMode(settings?.prices_include_gst)
  const plan = (plans ?? []).find((p) => p.id === planId)
  const today = getIstNow().date
  const startDate = renewal.expiry_date > today ? renewal.expiry_date : today

  const parsed = renewAmcSchema.safeParse({ planId, paymentMethod: method, txnId, paymentDescription: description })
  const errorOf = (field: string) => {
    const issue = tried && !parsed.success ? parsed.error.issues.find((i) => i.path[0] === field) : undefined
    return issue ? t(issue.message) : undefined
  }

  function submit() {
    setTried(true)
    if (!parsed.success || renew.isPending) return
    const { gstInclusive, noGst } = gstModeParts(gstMode, 0)
    renew.mutate(
      { contractId: renewal.contract_id, planId, paymentMethod: parsed.data.paymentMethod, ...paymentDetailPayload(method, txnId, description), gstInclusive, noGst },
      {
        onSuccess: () => {
          toast.success(t("amcRenewal.renewed"))
          onDone()
        },
        onError: (e) => toast.error(errorText(e, t("common.actionFailed"))),
      }
    )
  }

  return (
    <div className="space-y-3">
      <ChoiceSelect
        id="renewPlan"
        label={t("amc.sellAmc.plan")}
        value={planId}
        options={(plans ?? []).map((p) => ({ value: p.id, label: `${p.name} · ${p.years}y · ${formatCurrency(planTotalOf(p))}` }))}
        onChange={setPlanId}
        error={errorOf("planId")}
      />
      <p className="text-text">{t("amcRenewal.starts", { date: formatShortDate(startDate) })}</p>
      {plan ? <GstSummary net={planTotalOf(plan)} rate={Number(settings?.gst_rate ?? 0)} mode={gstMode} onModeChange={setGstChoice} totalLabel={t("amc.sellAmc.payable")} /> : null}
      <ChoiceSelect
        id="renewPayment"
        label={t("sales.payment.method")}
        value={method}
        options={OFFICE_PAYMENT_MODES.map((m) => ({ value: m, label: t(`sales.payment.${m}`) }))}
        onChange={setMethod}
        error={errorOf("paymentMethod")}
      />
      <PaymentModeFields
        idPrefix="renew"
        mode={method}
        refValue={txnId}
        descValue={description}
        onRefChange={setTxnId}
        onDescChange={setDescription}
        errors={{ ref: errorOf("txnId"), desc: errorOf("paymentDescription") }}
      />
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={submit} disabled={renew.isPending}>
          {renew.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("amcRenewal.renewButton")}
        </Button>
      </div>
    </div>
  )
}
