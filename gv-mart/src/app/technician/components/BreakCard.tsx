import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { Coffee, Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useToast } from "@/components/ui/toast-context"
import { useEndBreak, useOpenBreak, useStartBreak } from "@/hooks/useTechnician"
import { BREAK_KINDS, breakNoteRequired, type BreakKind } from "@/services/technician"
import { cn } from "@/lib/utils"

function useMinuteTick() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/**
 * F3 "On break" (build-docs/features/tech-breaks.md): while on a break the technician gets no new jobs; a job already
 * given to him waits, and past the red limit it goes to another technician. Lunch is one kind (still once a day).
 * `compact` = the home-screen banner (only shown while on a break).
 */
export function BreakCard({
  technicianId,
  lunchTaken,
  redMinutes,
  compact = false,
}: {
  technicianId: string | undefined
  lunchTaken: boolean
  redMinutes: number
  compact?: boolean
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const now = useMinuteTick()
  const openBreak = useOpenBreak(technicianId)
  const start = useStartBreak(technicianId)
  const end = useEndBreak(technicianId)
  const [kind, setKind] = useState<BreakKind | "">("")
  const [note, setNote] = useState("")
  const noteId = useId()

  const current = openBreak.data ?? null
  const minutes = current ? Math.max(0, Math.round((now - Date.parse(current.started_at)) / 60_000)) : 0
  const red = !!current && minutes > redMinutes
  const fail = (e: unknown) => toast.error(t(e instanceof Error && /^(technician|common)\./.test(e.message) ? e.message : "common.actionFailed"))

  if (compact && !current) return null

  if (current) {
    return (
      <Card className={cn("gap-2", red ? "border-danger/50 bg-danger/5" : "border-warning/50 bg-warning/5")}>
        <div className="flex items-center justify-between gap-2 px-1">
          <p className={cn("flex items-center gap-1.5 text-sm font-semibold", red ? "text-danger" : "text-text")}>
            <Coffee className="size-4" />
            {t("technician.break.onBreak", { kind: t(`technician.break.kinds.${current.kind}`), minutes })}
          </p>
          <Button type="button" size="sm" disabled={end.isPending} onClick={() => end.mutate(current.id, { onError: fail })}>
            {end.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("technician.break.end")}
          </Button>
        </div>
        <p className="px-1 text-xs text-text-muted">{t("technician.break.onBreakHint", { red: redMinutes })}</p>
        {red ? (
          <p className="flex items-center gap-1.5 px-1 text-xs text-danger">
            <TriangleAlert className="size-3.5" /> {t("technician.break.overLimit")}
          </p>
        ) : null}
      </Card>
    )
  }

  const options = BREAK_KINDS.filter((k) => k !== "lunch" || !lunchTaken).map((k) => ({ value: k, label: t(`technician.break.kinds.${k}`) }))
  const noteRequired = breakNoteRequired(kind)
  const valid = kind !== "" && (!noteRequired || note.trim() !== "")

  return (
    <Card className="gap-2.5">
      <div className="flex items-center gap-2 px-1">
        <Coffee className="size-4 text-text-muted" />
        <p className="text-sm font-semibold text-text">{t("technician.break.title")}</p>
      </div>
      <p className="px-1 text-xs text-text-muted">{t("technician.break.hint")}</p>
      <ChoiceSelect id="break-kind" className="space-y-1" label={t("technician.break.kindLabel")} value={kind} options={options} onChange={setKind} />
      {kind !== "" ? (
        <div className="space-y-1">
          <Label htmlFor={noteId}>{t(noteRequired ? "technician.break.noteLabelRequired" : "technician.break.noteLabel")}</Label>
          <Input id={noteId} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} aria-invalid={noteRequired && note.trim() === ""} />
        </div>
      ) : null}
      {kind === "vehicle_issue" ? <p className="px-1 text-xs text-warning">{t("technician.break.vehicleHint")}</p> : null}
      <Button
        type="button"
        variant="outline"
        disabled={!valid || start.isPending}
        onClick={() => {
          if (!kind) return
          start.mutate({ kind, note }, { onSuccess: () => { setKind(""); setNote("") }, onError: fail })
        }}
      >
        {start.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
        {t("technician.break.start")}
      </Button>
    </Card>
  )
}
