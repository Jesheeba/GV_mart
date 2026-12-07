import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { LifeBuoy, Loader2, Phone } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useToast } from "@/components/ui/toast-context"
import { useLogCall, useReportIssue } from "@/hooks/useTechnician"
import { PhotoCapture } from "./PhotoCapture"
import {
  ISSUE_KINDS_BEFORE,
  ISSUE_KINDS_ONSITE,
  ISSUE_MINUTES,
  ISSUE_TAKES_PHOTO,
  issueNoteRequired,
  type IssueKind,
} from "@/services/technician"
import { cn } from "@/lib/utils"

/**
 * F7 "Problem?" (build-docs/features/tech-onsite-problems.md): one entry for everything that can go wrong on the way or on
 * site. Each choice asks only what it needs; the server records it, tells the office, and moves the job when needed.
 */
export function ProblemButton({
  stage,
  appointmentId,
  orgId,
  technicianId,
  ticketId,
  customer,
  className,
}: {
  stage: "before" | "onsite"
  appointmentId: string
  orgId: string
  technicianId: string | null
  ticketId: string
  customer: { id: string; mobile: string | null } | null
  className?: string
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { toast } = useToast()
  const report = useReportIssue()
  const logCall = useLogCall()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<IssueKind | "">("")
  const [note, setNote] = useState("")
  const [minutes, setMinutes] = useState("")
  const [photo, setPhoto] = useState<string | null>(null)
  const [calls, setCalls] = useState(0)
  const noteId = useId()

  const kinds = stage === "onsite" ? ISSUE_KINDS_ONSITE : ISSUE_KINDS_BEFORE
  const minuteOptions = kind ? ISSUE_MINUTES[kind] : undefined
  const noteRequired = issueNoteRequired(kind)
  const valid = kind !== "" && (!noteRequired || note.trim() !== "") && (!minuteOptions || minutes !== "")

  function reset() {
    setKind("")
    setNote("")
    setMinutes("")
    setPhoto(null)
  }

  function submit() {
    if (!kind || !valid) return
    report.mutate(
      { appointmentId: kind === "emergency" && !appointmentId ? null : appointmentId, kind, note, photoUrl: photo, minutes: minuteOptions ? Number(minutes) : null },
      {
        onSuccess: (res) => {
          toast.success(t(`technician.issue.done.${kind}`))
          setOpen(false)
          reset()
          if (res.leavesJob) navigate("/technician")
        },
        onError: (e) => toast.error(t(e instanceof Error && /^(technician|common)\./.test(e.message) ? e.message : "common.actionFailed")),
      }
    )
  }

  return (
    <>
      <Button type="button" variant="outline" className={cn("border-danger/40 text-danger", className)} onClick={() => setOpen(true)}>
        <LifeBuoy className="size-4" />
        {t("technician.issue.button")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !report.isPending && setOpen(o)}>
        <DialogContent>
          <DialogTitle>{t("technician.issue.title")}</DialogTitle>
          <DialogDescription>{t("technician.issue.body")}</DialogDescription>
          <ChoiceSelect
            id="issue-kind"
            className="space-y-1"
            label={t("technician.issue.kindLabel")}
            value={kind}
            options={kinds.map((k) => ({ value: k, label: t(`technician.issue.kinds.${k}`) }))}
            onChange={(v) => {
              setKind(v)
              setMinutes("")
            }}
          />
          {kind ? <p className="text-xs text-text-muted">{t(`technician.issue.hints.${kind}`)}</p> : null}

          {kind === "customer_unavailable" && customer?.mobile ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  logCall.mutate({ orgId, technicianId, customerId: customer.id, ticketId })
                  setCalls((c) => c + 1)
                  window.location.href = `tel:${customer.mobile}`
                }}
              >
                <Phone className="size-4" />
                {t("technician.issue.callCustomer")}
              </Button>
              <span className="text-xs text-text-muted">{t("technician.issue.callsMade", { count: calls })}</span>
            </div>
          ) : null}

          {minuteOptions ? (
            <ChoiceSelect
              id="issue-minutes"
              className="space-y-1"
              label={t(kind === "running_late" ? "technician.issue.minutesLate" : "technician.issue.minutesMore")}
              value={minutes}
              options={minuteOptions.map((m) => ({ value: String(m), label: t("technician.issue.minutes", { minutes: m }) }))}
              onChange={setMinutes}
            />
          ) : null}

          {kind ? (
            <div className="space-y-1">
              <Label htmlFor={noteId}>{t(noteRequired ? "technician.issue.noteRequired" : "technician.issue.noteOptional")}</Label>
              <textarea
                id={noteId}
                value={note}
                maxLength={1000}
                rows={3}
                onChange={(e) => setNote(e.target.value)}
                aria-invalid={noteRequired && note.trim() === ""}
                className="w-full rounded-xl border border-input bg-surface px-3.5 py-2.5 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
              />
            </div>
          ) : null}

          {kind && ISSUE_TAKES_PHOTO.includes(kind) ? (
            <PhotoCapture label={t("technician.issue.photo")} dataUrl={photo} onCaptured={setPhoto} />
          ) : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={report.isPending}>
              {t("common.cancel")}
            </Button>
            <Button type="button" variant={kind === "safety" || kind === "emergency" ? "destructive" : "default"} onClick={submit} disabled={!valid || report.isPending}>
              {report.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("technician.issue.send")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
