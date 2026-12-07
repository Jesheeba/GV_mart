import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { CalendarClock, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { usePassJob } from "@/hooks/useTechnician"
import { PASS_REASONS, passNoteRequired, type PassReason } from "@/services/technician"
import { cn } from "@/lib/utils"

/**
 * F2 "Can't finish today" (build-docs/features/tech-pass-job.md): the technician picks a reason (note required for
 * parts short / other); the job moves to his next working day at the top of his list, the office is told, and his
 * next job is assigned. Works offline (outbox).
 */
export function PassJobButton({ appointmentId, ticketId, className }: { appointmentId: string; ticketId: string; className?: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { toast } = useToast()
  const pass = usePassJob()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<PassReason | "">("")
  const [note, setNote] = useState("")
  const noteId = useId()
  const noteRequired = passNoteRequired(reason)
  const valid = reason !== "" && (!noteRequired || note.trim() !== "") && note.trim().length <= 1000

  function submit() {
    if (!valid || !reason) return
    pass.mutate(
      { appointmentId, ticketId, reason, note },
      {
        onSuccess: () => {
          setOpen(false)
          toast.success(t("technician.pass.done"))
          navigate("/technician")
        },
        onError: (e) => toast.error(e instanceof Error && e.message.startsWith("technician.") ? t(e.message) : t("common.actionFailed")),
      }
    )
  }

  return (
    <>
      <Button type="button" variant="outline" className={cn("border-warning/50 text-warning", className)} onClick={() => setOpen(true)}>
        <CalendarClock className="size-4" />
        {t("technician.pass.button")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !pass.isPending && setOpen(o)}>
        <DialogContent>
          <DialogTitle>{t("technician.pass.title")}</DialogTitle>
          <DialogDescription>{t("technician.pass.body")}</DialogDescription>
          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-sm font-medium text-text">{t("technician.pass.reasonLabel")}</legend>
            {PASS_REASONS.map((r) => (
              <label key={r} className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-sm", reason === r ? "border-primary bg-primary/5" : "border-border")}>
                <input type="radio" name="pass-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4 accent-primary" />
                {t(`technician.pass.reasons.${r}`)}
              </label>
            ))}
          </fieldset>
          <div className="space-y-1">
            <Label htmlFor={noteId}>{t(noteRequired ? "technician.pass.noteLabelRequired" : "technician.pass.noteLabel")}</Label>
            <textarea
              id={noteId}
              value={note}
              maxLength={1000}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t(reason === "parts_short" ? "technician.pass.notePlaceholderParts" : "technician.pass.notePlaceholder")}
              aria-invalid={noteRequired && note.trim() === ""}
              className="w-full rounded-xl border border-input bg-surface px-3.5 py-2.5 text-sm text-text outline-none placeholder:text-text-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pass.isPending}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={submit} disabled={!valid || pass.isPending}>
              {pass.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("technician.pass.confirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
