// Task accountability UI (build-docs/features/task-accountability.md): stage chip, overdue / on-time tag, the
// Start / Complete / Verify / Send back / Cancel actions, the reason dialog, the time-tracking timeline and proof files.
// Every rule here only mirrors guard_task_transitions; the database is the gate and its message is shown on refusal.
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { BadgeCheck, CheckCircle2, FileText, Loader2, Paperclip, Play, Undo2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { useTaskAction, useTaskProofs, useUploadTaskProof } from "@/hooks/useTasks"
import { formatShortDateTime } from "@/lib/formatDate"
import { cn } from "@/lib/utils"
import {
  type ActorLike,
  type TaskLike,
  type TaskStage,
  canCancelTask,
  canCompleteTask,
  canSendBackTask,
  canStartTask,
  canVerifyTask,
  completeBlockReason,
  completedLateByMs,
  formatDurationShort,
  isTaskOverdue,
  taskDurations,
  taskStage,
} from "@/lib/task-rules"
import { TASK_PROOF_TYPES, TASK_REASON_MAX, taskProofProblem, type OrgTask, type PriorityLevel, type TaskRow } from "@/services/tasks"

const STAGE_CLASS: Record<TaskStage, string> = {
  open: "border-border bg-surface-alt text-text-muted",
  assigned: "border-warning/40 bg-warning/10 text-warning",
  in_progress: "border-info/40 bg-info/10 text-info",
  completed: "border-success/40 bg-success/10 text-success",
  verified: "border-success bg-success text-white",
  cancelled: "border-border bg-surface-alt text-text-muted",
}

/** Left edge of a task row: red very urgent, amber urgent; green once completed, grey once cancelled. */
export function taskRowAccentClass(task: TaskLike & { priority: PriorityLevel }): string {
  if (task.status === "done") return "border-l-4 border-l-success"
  if (task.status === "cancelled") return "border-l-4 border-l-border"
  if (task.priority === "very_urgent") return "border-l-4 border-l-danger"
  if (task.priority === "urgent") return "border-l-4 border-l-warning"
  return "border-l-4 border-l-border"
}

export function TaskStageChip({ task }: { task: TaskLike }) {
  const { t } = useTranslation()
  const stage = taskStage(task)
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold", STAGE_CLASS[stage])}>
      {stage === "verified" ? <BadgeCheck className="size-3" aria-hidden="true" /> : null}
      {t(`tasks.stage.${stage}`)}
    </span>
  )
}

/** Overdue (active, past the deadline) or, once completed, On time / Late by N. Nothing without a deadline. */
export function TaskTimingTag({ task, today }: { task: TaskLike; today: string }) {
  const { t } = useTranslation()
  if (isTaskOverdue(task, today)) {
    return <span className="rounded-full bg-danger px-2 py-0.5 text-[10px] font-bold text-white">{t("tasks.overdue")}</span>
  }
  const late = completedLateByMs(task)
  if (late == null) return null
  return late === 0 ? (
    <span className="rounded-full bg-success/10 px-2 py-0.5 text-[10px] font-bold text-success">{t("tasks.timing.onTime")}</span>
  ) : (
    <span className="rounded-full bg-danger/10 px-2 py-0.5 text-[10px] font-bold text-danger">{t("tasks.timing.lateBy", { duration: formatDurationShort(late) })}</span>
  )
}

/** The one next step for a list row: Start, Complete or Verify. A proof-required Complete opens the task instead. */
export function TaskQuickAction({ task, actor, onOpen }: { task: TaskRow; actor: ActorLike | null; onOpen?: () => void }) {
  const { t } = useTranslation()
  const action = useTaskAction()
  const busy = action.isPending && action.variables?.id === task.id
  const icon = (I: typeof Play) => (busy ? <Loader2 className="size-3.5 animate-spin" /> : <I className="size-3.5" />)

  if (canStartTask(task, actor)) {
    return (
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => action.mutate({ id: task.id, action: { kind: "start" } })}>
        {icon(Play)} {t("tasks.action.start")}
      </Button>
    )
  }
  if (task.status !== "done" && task.status !== "cancelled" && task.started_at && canCompleteTask(task, actor)) {
    const needsProof = task.proof_required
    return (
      <Button
        type="button"
        size="sm"
        disabled={busy || (needsProof && !onOpen)}
        title={needsProof ? t("tasks.proof.requiredHint") : undefined}
        onClick={() => (needsProof ? onOpen?.() : action.mutate({ id: task.id, action: { kind: "complete" } }))}
      >
        {icon(CheckCircle2)} {t("tasks.action.complete")}
      </Button>
    )
  }
  if (canVerifyTask(task, actor)) {
    return (
      <Button type="button" size="sm" disabled={busy} onClick={() => action.mutate({ id: task.id, action: { kind: "verify" } })}>
        {icon(BadgeCheck)} {t("tasks.action.verify")}
      </Button>
    )
  }
  return null
}

type ReasonKind = "cancel" | "sendBack"

/** Every action this person may take on the task, for the detail dialog, plus why Complete is unavailable. */
export function TaskActionsPanel({ task, actor, proofCount, onDone }: { task: OrgTask; actor: ActorLike | null; proofCount: number; onDone?: () => void }) {
  const { t } = useTranslation()
  const action = useTaskAction()
  const [reasonFor, setReasonFor] = useState<ReasonKind | null>(null)
  const busy = action.isPending
  const active = task.status !== "done" && task.status !== "cancelled"
  const blockReason = active ? completeBlockReason(task, actor) : null
  const proofMissing = task.proof_required && proofCount === 0
  const run = (a: Parameters<typeof action.mutate>[0]["action"]) => action.mutate({ id: task.id, action: a }, { onSuccess: () => onDone?.() })

  const buttons = [
    canStartTask(task, actor) && (
      <Button key="start" type="button" size="sm" disabled={busy} onClick={() => run({ kind: "start" })}>
        <Play className="size-3.5" /> {t("tasks.action.start")}
      </Button>
    ),
    active && task.started_at && canCompleteTask(task, actor) && (
      <Button key="complete" type="button" size="sm" disabled={busy || proofMissing} onClick={() => run({ kind: "complete" })}>
        <CheckCircle2 className="size-3.5" /> {t("tasks.action.complete")}
      </Button>
    ),
    canVerifyTask(task, actor) && (
      <Button key="verify" type="button" size="sm" disabled={busy} onClick={() => run({ kind: "verify" })}>
        <BadgeCheck className="size-3.5" /> {t("tasks.action.verify")}
      </Button>
    ),
    canSendBackTask(task, actor) && (
      <Button key="sendBack" type="button" size="sm" variant="outline" disabled={busy} onClick={() => setReasonFor("sendBack")}>
        <Undo2 className="size-3.5" /> {t("tasks.action.sendBack")}
      </Button>
    ),
    canCancelTask(task, actor) && (
      <Button key="cancel" type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setReasonFor("cancel")} className="text-danger hover:text-danger">
        <XCircle className="size-3.5" /> {t("tasks.action.cancelTask")}
      </Button>
    ),
  ].filter(Boolean)

  // Start-first is the expected next step, not a problem worth a warning when the person can press Start right there
  const explain = blockReason && !(blockReason === "not_started" && canStartTask(task, actor))

  return (
    <div className="space-y-2">
      {buttons.length > 0 ? <div className="flex flex-wrap items-center gap-2">{buttons}{busy ? <Loader2 className="size-4 animate-spin text-text-muted" /> : null}</div> : null}
      {active && task.started_at && proofMissing && canCompleteTask(task, actor) ? <p className="text-xs font-medium text-warning">{t("tasks.proof.requiredHint")}</p> : null}
      {explain ? (
        <p className="rounded-xl border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-text">
          {t(`tasks.cannotFinish.${blockReason}`, { name: task.assignee?.full_name ?? t("tasks.unknownUser") })}
        </p>
      ) : null}
      {task.status === "done" && task.verification_required && !task.verified_at && !canVerifyTask(task, actor) ? (
        <p className="text-xs text-text-muted">{t("tasks.awaitingVerificationBy", { name: task.assigner?.full_name ?? t("tasks.unknownUser") })}</p>
      ) : null}
      {reasonFor ? (
        <TaskReasonDialog
          kind={reasonFor}
          isRecurring={task.is_recurring}
          pending={busy}
          onClose={() => setReasonFor(null)}
          onConfirm={(reason, stopRepeating) =>
            action.mutate(
              { id: task.id, action: reasonFor === "cancel" ? { kind: "cancel", reason, stopRepeating } : { kind: "sendBack", reason } },
              { onSuccess: () => { setReasonFor(null); onDone?.() } }
            )
          }
        />
      ) : null}
    </div>
  )
}

function TaskReasonDialog({
  kind,
  isRecurring,
  pending,
  onClose,
  onConfirm,
}: {
  kind: ReasonKind
  isRecurring: boolean
  pending: boolean
  onClose: () => void
  onConfirm: (reason: string, stopRepeating: boolean) => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] = useState("")
  const [stopRepeating, setStopRepeating] = useState(false)
  const trimmed = reason.trim()
  const valid = trimmed.length > 0 && trimmed.length <= TASK_REASON_MAX
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t(`tasks.reasonDialog.${kind}.title`)}</DialogTitle>
        <DialogDescription>{t(`tasks.reasonDialog.${kind}.subtitle`)}</DialogDescription>
        <div className="space-y-1.5">
          <Label htmlFor="taskReason">{t("tasks.reasonDialog.reason")}</Label>
          <textarea
            id="taskReason"
            value={reason}
            maxLength={TASK_REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            aria-required="true"
            className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none focus:border-ink"
          />
        </div>
        {kind === "cancel" && isRecurring ? (
          <label className="flex items-center gap-2.5 text-sm text-text">
            <input type="checkbox" className="size-4 accent-accent" checked={stopRepeating} onChange={(e) => setStopRepeating(e.target.checked)} />
            {t("tasks.reasonDialog.stopRepeating")}
          </label>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={!valid || pending} onClick={() => onConfirm(trimmed, stopRepeating)} className={cn(kind === "cancel" && "bg-danger hover:bg-danger/90")}>
            {pending ? <Loader2 className="size-3.5 animate-spin" /> : t(`tasks.reasonDialog.${kind}.confirm`)}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Assigned -> Started (waited) -> Completed (worked, on time / late) -> Verified (after), or Cancelled with its reason. */
export function TaskTimeline({ task, today }: { task: OrgTask; today: string }) {
  const { t } = useTranslation()
  const d = taskDurations(task)
  const rows: { key: string; label: string; at: string | null; extra?: string | null }[] = [
    { key: "assigned", label: t("tasks.timeline.assigned", { name: task.assigner?.full_name ?? t("tasks.log.system") }), at: task.assigned_at },
    { key: "started", label: t("tasks.timeline.started"), at: task.started_at, extra: d.waitMs != null ? t("tasks.timeline.waited", { duration: formatDurationShort(d.waitMs) }) : null },
    { key: "completed", label: t("tasks.timeline.completed"), at: task.completed_at, extra: d.workMs != null ? t("tasks.timeline.worked", { duration: formatDurationShort(d.workMs) }) : null },
  ]
  if (task.verified_at) {
    rows.push({ key: "verified", label: t("tasks.timeline.verified", { name: task.verifier?.full_name ?? t("tasks.unknownUser") }), at: task.verified_at, extra: d.verifyLagMs != null ? t("tasks.timeline.after", { duration: formatDurationShort(d.verifyLagMs) }) : null })
  }
  if (task.status === "cancelled") {
    rows.push({ key: "cancelled", label: t("tasks.timeline.cancelled", { name: task.canceller?.full_name ?? t("tasks.unknownUser") }), at: task.cancelled_at, extra: task.status_reason })
  }
  return (
    <div className="rounded-xl border border-border bg-surface-alt px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-text-muted">{t("tasks.timeline.title")}</p>
        <TaskTimingTag task={task} today={today} />
      </div>
      <ol className="space-y-1">
        {rows.map((r) => (
          <li key={r.key} className={cn("flex flex-wrap items-baseline gap-x-2 text-xs", r.at ? "text-text" : "text-text-muted")}>
            <span className="font-medium">{r.label}</span>
            <span>{r.at ? formatShortDateTime(r.at) : t("tasks.timeline.notYet")}</span>
            {r.at && r.extra ? <span className="text-text-muted">· {r.extra}</span> : null}
          </li>
        ))}
      </ol>
    </div>
  )
}

/** Proof files (photos or PDF). The assignee can add files while the task is open; nobody can remove one. */
export function TaskProofsSection({ task, orgId, canUpload }: { task: OrgTask; orgId: string; canUpload: boolean }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const proofs = useTaskProofs(orgId, task.id)
  const upload = useUploadTaskProof()
  const inputRef = useRef<HTMLInputElement>(null)
  const files = proofs.data ?? []
  if (!task.proof_required && files.length === 0 && !canUpload) return null

  function onPick(fileList: FileList | null) {
    const file = fileList?.[0]
    if (inputRef.current) inputRef.current.value = ""
    if (!file) return
    const problem = taskProofProblem(file)
    if (problem) {
      toast.error(t(`tasks.proof.problem.${problem}`))
      return
    }
    upload.mutate({ orgId, taskId: task.id, file }, { onError: (e) => toast.error(e instanceof Error ? e.message : t("common.actionFailed")) })
  }

  return (
    <div className="space-y-2 rounded-xl border border-border px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-text-muted">
          {t("tasks.proof.title")}
          {task.proof_required ? <span className="ml-1.5 text-warning">· {t("tasks.proof.required")}</span> : null}
        </p>
        {canUpload ? (
          <>
            <input ref={inputRef} type="file" accept={TASK_PROOF_TYPES.join(",")} className="sr-only" id={`proof-${task.id}`} onChange={(e) => onPick(e.target.files)} />
            <Button type="button" size="sm" variant="outline" disabled={upload.isPending} onClick={() => inputRef.current?.click()}>
              {upload.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Paperclip className="size-3.5" />}
              {t("tasks.proof.add")}
            </Button>
          </>
        ) : null}
      </div>
      {proofs.isError ? (
        <p className="text-xs text-danger">{t("tasks.proof.loadFailed")}</p>
      ) : proofs.isLoading ? (
        <p className="text-xs text-text-muted">{t("common.loading")}</p>
      ) : files.length === 0 ? (
        <p className="text-xs text-text-muted">{t("tasks.proof.none")}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {files.map((f, i) =>
            f.url ? (
              <li key={f.path}>
                <a href={f.url} target="_blank" rel="noopener noreferrer" className="block" aria-label={t("tasks.proof.open", { n: i + 1 })}>
                  {f.isPdf ? (
                    <span className="flex size-16 items-center justify-center rounded-lg border border-border bg-surface-alt"><FileText className="size-6 text-text-muted" /></span>
                  ) : (
                    <img src={f.url} alt={t("tasks.proof.open", { n: i + 1 })} className="size-16 rounded-lg border border-border object-cover" />
                  )}
                </a>
              </li>
            ) : null
          )}
        </ul>
      )}
    </div>
  )
}

/** Proof count for the Complete gate, shared with the panel without loading the files twice (same query key). */
export function useProofCount(orgId: string, taskId: string): number {
  return useTaskProofs(orgId, taskId).data?.length ?? 0
}
