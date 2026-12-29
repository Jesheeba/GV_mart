import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { TechnicianAvailabilityPicker } from "@/app/admin/service/TechnicianAvailabilityPicker"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useRenewalPeople } from "@/hooks/useAmcRenewal"
import { useTechnicians } from "@/hooks/useService"
import { useApproveServiceVisit, useLogServiceCall, useServiceVisit } from "@/hooks/useServiceVisitCall"
import { formatShortDate, formatShortDateTime } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { approvalProblem, serviceCallProblem, serviceChoicesFor, serviceOutcomeAsks, type ApprovalInput, type ServiceCallInput, type ServiceOutcome, type ServiceVisit } from "@/lib/serviceVisitCall"

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** One AMC or warranty visit (task ref_type service_visit): the call before it is booked, the job afterwards. See build-docs/features/amc-booking-gate.md. */
export function ServiceVisitTaskPanel({ commitmentId, orgId, assigneeId, actor, onDone }: {
  commitmentId: string
  orgId: string
  assigneeId: string | null
  actor: { id: string; role: string } | null
  onDone: () => void
}) {
  const { t } = useTranslation()
  const { data: visit, isLoading, isError } = useServiceVisit(commitmentId)
  const [choice, setChoice] = useState<"confirm" | ServiceOutcome | "">("")

  if (isLoading) return <p className="text-sm text-text-muted">{t("common.loading")}</p>
  if (isError) return <p className="text-sm text-danger">{t("serviceCall.loadFailed")}</p>
  if (!visit) return <p className="text-sm text-text-muted">{t("serviceCall.gone")}</p>

  const isOps = actor?.role === "master" || actor?.role === "operation_admin"
  const canAct = isOps || (actor?.role === "sales_admin" && assigneeId === actor.id)
  const choices = canAct ? serviceChoicesFor(visit, isOps) : []
  const booked = visit.booking_status === "confirmed"
  const facts: [string, string | null][] = [
    ["product", visit.product_name],
    ["visit", t("serviceCall.visitOf", { kind: t(`serviceCall.kind.${visit.kind}`), no: visit.visit_no, total: visit.visit_total })],
    ["due", formatShortDate(visit.current_due_date) + (visit.original_due_date === visit.current_due_date ? "" : ` (${t("serviceCall.firstDate", { date: formatShortDate(visit.original_due_date) })})`)],
    ["time", booked && visit.window_from && visit.window_to ? `${visit.window_from} - ${visit.window_to}` : null],
    ["technician", booked ? (visit.technician_name ?? t("serviceCall.noTechnicianYet")) : null],
    ["bookedBy", booked ? visit.confirmed_by : null],
    ["lastCall", visit.last_call_at && `${formatShortDateTime(visit.last_call_at)}${visit.last_outcome ? ` · ${t(`serviceCall.outcome.${visit.last_outcome}`)}` : ""}`],
    ["otherVisits", visit.other_visits.map((o) => `${o.product_name} (${formatShortDate(o.due_date)})`).join(", ")],
  ]

  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-text">{visit.customer_name}</p>
        {visit.customer_mobile ? (
          <a href={`tel:${visit.customer_mobile}`} className="font-semibold text-accent underline">
            {visit.customer_mobile}
          </a>
        ) : null}
      </div>
      {visit.booking_status === "call_ready" ? <p className="font-semibold text-warning">{t("serviceCall.askedToBook")}</p> : null}
      {!booked && visit.customer_confirmed_at ? <p className="font-medium text-success">{t("serviceCall.confirmedOnWhatsapp")}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-muted">{t(`serviceCall.fact.${k}`)}</dt>
            <dd className="break-words text-text">{v}</dd>
          </div>
        ))}
      </dl>
      {visit.proposed_outcome ? (
        <p className="rounded-lg bg-warning/10 px-2.5 py-1.5 text-text">
          {t(`serviceCall.proposed.${visit.proposed_outcome}`, { date: visit.proposed_date ? formatShortDate(visit.proposed_date) : "" })} {visit.proposed_reason}
        </p>
      ) : null}
      {visit.ticket_id && booked && (isOps || actor?.role === "technician") ? (
        <Link to={actor?.role === "technician" ? `/technician/jobs/${visit.ticket_id}` : `/admin/service/${visit.ticket_id}`} className="inline-block font-semibold text-accent underline">
          {t("serviceCall.openJob")}
        </Link>
      ) : null}
      {choices.length > 0 ? (
        <div className="space-y-3 border-t border-border pt-2.5">
          <ChoiceSelect
            id="serviceResult"
            label={t("amcRenewal.result")}
            value={choice}
            options={choices.map((o) => ({ value: o, label: t(`serviceCall.outcome.${o}`) }))}
            onChange={setChoice}
          />
          {choice === "confirm" ? <BookingForm visit={visit} orgId={orgId} onDone={onDone} /> : null}
          {choice && choice !== "confirm" ? <ResultForm key={choice} outcome={choice} visit={visit} assigneeId={assigneeId} orgId={orgId} onDone={onDone} /> : null}
        </div>
      ) : null}
    </div>
  )
}

function BookingForm({ visit, orgId, onDone }: { visit: ServiceVisit; orgId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const approve = useApproveServiceVisit(visit.commitment_id)
  const { data: technicians } = useTechnicians(orgId)
  const today = getIstNow().date
  // the time is asked, never guessed: the call is made to agree on it
  const [v, setV] = useState<ApprovalInput>({ date: visit.current_due_date < today ? today : visit.current_due_date, from: "", to: "", technicianId: "", reason: "" })
  const [tried, setTried] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const set = (patch: Partial<ApprovalInput>) => {
    setRefused(null)
    setV((old) => ({ ...old, ...patch }))
  }
  const problem = approvalProblem(v, visit.current_due_date, today)
  const message = refused ?? (tried ? problem : null)

  function submit() {
    setTried(true)
    if (problem || approve.isPending) return
    approve.mutate(v, {
      onSuccess: (r) => {
        if (!r.approved) return setRefused(r.reason_key ?? "common.actionFailed")
        toast.success(r.assigned ? t("serviceCall.bookedWith", { name: r.technician_name ?? "" }) : `${t("serviceCall.booked")} ${t(r.reason_key ?? "service.assign.noneAvailable")}`)
        onDone()
      },
      onError: (e) => toast.error(errorText(e, t("common.actionFailed"))),
    })
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="bookDate">{t("amcRenewal.date")}</Label>
          <DatePicker id="bookDate" value={v.date} onChange={(date) => set({ date })} min={today} className="w-44" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bookFrom">{t("serviceCall.from")}</Label>
          <Input id="bookFrom" type="time" value={v.from} onChange={(e) => set({ from: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bookTo">{t("serviceCall.to")}</Label>
          <Input id="bookTo" type="time" value={v.to} onChange={(e) => set({ to: e.target.value })} />
        </div>
      </div>
      {v.date && v.date !== visit.current_due_date ? (
        <div className="space-y-1.5">
          <Label htmlFor="bookReason">{t("serviceCall.whyMoved")}</Label>
          <Input id="bookReason" maxLength={500} value={v.reason} onChange={(e) => set({ reason: e.target.value })} />
        </div>
      ) : null}
      <ChoiceSelect
        id="bookTechnician"
        label={t("serviceCall.fact.technician")}
        value={v.technicianId}
        emptyLabel={t("serviceCall.automatic")}
        options={(technicians ?? []).map((k) => ({ value: k.id, label: k.full_name }))}
        onChange={(technicianId) => set({ technicianId })}
      />
      <TechnicianAvailabilityPicker
        orgId={orgId}
        date={v.date || null}
        technicians={technicians ?? []}
        selectedTechnicianId={v.technicianId || null}
        onSelectTechnician={(technicianId) => set({ technicianId })}
        onSlotSelect={({ technicianId, slot }) => set({ technicianId, from: slot.start, to: slot.end })}
      />
      {message ? <p role="alert" className="text-xs text-danger">{t(message)}</p> : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={submit} disabled={approve.isPending}>
          {approve.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("serviceCall.approve")}
        </Button>
      </div>
    </div>
  )
}

function ResultForm({ outcome, visit, assigneeId, orgId, onDone }: { outcome: ServiceOutcome; visit: ServiceVisit; assigneeId: string | null; orgId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const save = useLogServiceCall(visit.commitment_id)
  const asks = (f: Parameters<typeof serviceOutcomeAsks>[1]) => serviceOutcomeAsks(outcome, f)
  const { data: people } = useRenewalPeople(asks("assignee") ? orgId : undefined)
  const [v, setV] = useState<Omit<ServiceCallInput, "outcome">>({ date: "", time: "", note: "", assigneeId: "" })
  const [tried, setTried] = useState(false)
  const set = (patch: Partial<typeof v>) => setV((old) => ({ ...old, ...patch }))
  const today = getIstNow().date
  const problem = serviceCallProblem({ outcome, ...v }, visit.current_due_date, today)
  const past = outcome === "already_serviced"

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
      <p className="text-xs text-text-muted">{t(`serviceCall.hint.${outcome}`)}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {asks("date") ? (
          <div className="space-y-1.5">
            <Label htmlFor="serviceDate">{t(past ? "serviceCall.doneOn" : "amcRenewal.date")}</Label>
            <DatePicker id="serviceDate" value={v.date} onChange={(date) => set({ date })} min={past ? undefined : today} max={past ? today : undefined} className="w-44" />
          </div>
        ) : null}
        {asks("time") ? (
          <div className="space-y-1.5">
            <Label htmlFor="serviceTime">{t("amcRenewal.time")}</Label>
            <Input id="serviceTime" type="time" value={v.time} onChange={(e) => set({ time: e.target.value })} />
          </div>
        ) : null}
        {asks("assignee") ? (
          <ChoiceSelect
            id="servicePerson"
            label={t("amcRenewal.person")}
            value={v.assigneeId}
            options={(people ?? []).filter((p) => p.id !== assigneeId).map((p) => ({ value: p.id, label: p.full_name }))}
            onChange={(id) => set({ assigneeId: id })}
          />
        ) : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="serviceNote">{t(asks("note") ? "amcRenewal.note" : "amcRenewal.noteOptional")}</Label>
        <textarea
          id="serviceNote"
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
