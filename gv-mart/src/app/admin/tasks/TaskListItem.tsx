import { useTranslation } from "react-i18next"
import { Paperclip, Repeat, User } from "lucide-react"
import { PriorityBadge } from "@/app/admin/service/TicketBadges"
import { formatShortDate, formatShortDateTime } from "@/lib/formatDate"
import { type ActorLike, isTaskOverdue } from "@/lib/task-rules"
import { userColour } from "@/lib/user-colour"
import { cn } from "@/lib/utils"
import type { OrgTask } from "@/services/tasks"
import { TaskQuickAction, TaskStageChip, TaskTimingTag, taskRowAccentClass } from "./TaskLifecycle"

/** One task in a list (admin Tasks and the technician app). The row opens the task; the button beside it is the
 *  next step (Start / Complete / Verify). They are siblings, never nested, so keyboard and screen readers see two
 *  separate controls (ADMIN-002). */
export function TaskListItem({ task, actor, today, onOpen }: { task: OrgTask; actor: ActorLike | null; today: string; onOpen: () => void }) {
  const { t } = useTranslation()
  const overdue = isTaskOverdue(task, today)
  const finished = task.status === "done" || task.status === "cancelled"
  const dueLabel = task.due_at ? formatShortDateTime(task.due_at) : task.due_date ? formatShortDate(task.due_date) : null

  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-xl border bg-surface px-4 py-3 hover:bg-surface-alt",
        taskRowAccentClass(task),
        overdue ? "border-danger bg-danger/5" : "border-border"
      )}
      data-overdue={overdue ? "true" : undefined}
    >
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 space-y-1 text-left">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className={cn("text-sm font-semibold text-text", overdue && "text-danger", task.status === "cancelled" && "text-text-muted line-through")}>{task.title}</p>
          <TaskStageChip task={task} />
          <TaskTimingTag task={task} today={today} />
          {finished ? null : <PriorityBadge priority={task.priority} />}
          {task.is_recurring ? <Repeat className="size-3.5 text-text-muted" aria-label={t("tasks.recurring")} /> : null}
          {task.proof_required ? <Paperclip className="size-3.5 text-text-muted" aria-label={t("tasks.proof.required")} /> : null}
        </div>
        {task.description ? <p className="truncate text-xs text-text-muted">{task.description}</p> : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
          <span className="flex items-center gap-1">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full border border-border"
              style={task.assignee ? { backgroundColor: userColour(task.assignee.id, task.assignee.task_color) } : undefined}
            />
            <User className="size-3" />
            {task.assignee?.full_name ?? t("tasks.unassigned")}
          </span>
          {task.assigner ? <span>{t("tasks.assignedBy", { name: task.assigner.full_name })}</span> : null}
          {dueLabel ? <span className={cn("whitespace-nowrap", overdue && "font-semibold text-danger")}>{t("tasks.due", { date: dueLabel })}</span> : null}
          {task.status === "cancelled" && task.status_reason ? <span className="truncate">{t("tasks.cancelledBecause", { reason: task.status_reason })}</span> : null}
        </div>
      </button>
      <div className="shrink-0 self-center">
        <TaskQuickAction task={task} actor={actor} onOpen={onOpen} />
      </div>
    </div>
  )
}
