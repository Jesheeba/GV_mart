import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router-dom"
import { Loader2, Trash2 } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { useToast } from "@/components/ui/toast-context"
import { useAssignableProfiles, useDeleteTask, useSetOrgTaskStatus, useUpdateTask } from "@/hooks/useTasks"
import { useCustomerOutstandingDetail } from "@/hooks/useAccountsFollowup"
import { useCustomer, useDuplicateContactWarning } from "@/hooks/useCustomers"
import { useProfile } from "@/hooks/useProfile"
import { formatCurrency } from "@/lib/sale-calc"
import type { OrgTask, PriorityLevel } from "@/services/tasks"
import { cn, focusChoice } from "@/lib/utils"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { canCompleteTask, completeBlockReason } from "@/lib/task-rules"
import { hasLookupableContact, isCustomerNeedsReviewTask } from "@/lib/customerNeedsReviewTask"
import { TaskWorkLog } from "@/app/admin/tasks/TaskWorkLog"
import { WaterFollowupTaskPanel } from "@/app/admin/tasks/WaterFollowupTaskPanel"
import { isWaterFollowupTask } from "@/lib/waterFollowup"

const PRIORITIES: PriorityLevel[] = ["normal", "urgent", "very_urgent"]

function toDateOnly(iso: string) {
  return iso.slice(0, 10)
}
function toTimeOnly(iso: string) {
  return new Date(iso).toTimeString().slice(0, 5)
}

/** Click-to-view/edit surface opened from both the list row and calendar event click — reassignment, priority, due date/time, status, and (ops-only) delete, all on the one task. */
export function TaskDetailDialog({
  task,
  orgId,
  userId,
  canDelete,
  onClose,
}: {
  task: OrgTask
  orgId: string
  userId: string
  canDelete: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const navigate = useNavigate()
  const { data: profile } = useProfile()
  const { data: assignableProfiles } = useAssignableProfiles(orgId)
  const updateTask = useUpdateTask()
  const setStatus = useSetOrgTaskStatus()
  const deleteTask = useDeleteTask()

  const isCustomerOutstandingTask = task.ref_type === "customer_outstanding"
  // Arrival Location Mismatch Alerts (build-docs/features/arrival-location-mismatch-alerts.md):
  // ref_id is the customer whose pin a technician couldn't reach, same ref_id-is-a-customer
  // shape as isCustomerNeedsReviewTask below.
  const isArrivalLocationMismatchTask = task.ref_type === "arrival_location_mismatch"
  // Water solution follow-up: its date moves only through Postpone (later date + reason), so the free date/recurring
  // fields are hidden for it. See build-docs/features/water-solution-followup.md.
  const isWaterFollowup = isWaterFollowupTask(task.ref_type)
  const { data: outstandingDetail } = useCustomerOutstandingDetail(
    isCustomerOutstandingTask && profile?.role === "master" ? (task.ref_id ?? undefined) : undefined
  )

  // Item 5(c): "Customer needs account review" task (customer_auto_onboard() / the phone-OTP
  // merge-on-verify RPC flagged this customer because a sign-in matched multiple existing
  // records, or one already linked elsewhere, and the system deliberately did not guess).
  // Shows the matching records (reusing find_duplicate_contacts, same as the create-flow
  // warning) plus the existing MergeAutoCustomerPanel action -- via a link to that customer's
  // detail page, not a re-implementation of the merge flow here.
  const isCustomerNeedsReview = isCustomerNeedsReviewTask(task.ref_type)
  const { data: needsReviewCustomer } = useCustomer(isCustomerNeedsReview ? (task.ref_id ?? undefined) : undefined)
  const needsReviewHasContact = hasLookupableContact(needsReviewCustomer?.mobile, needsReviewCustomer?.email)
  const needsReviewMatches = useDuplicateContactWarning(
    isCustomerNeedsReview && needsReviewHasContact ? orgId : undefined,
    needsReviewCustomer?.mobile ?? "",
    needsReviewCustomer?.email ?? ""
  )

  const [title, setTitle] = useState(task.title)
  const [description, setDescription] = useState(task.description ?? "")
  const [assigneeId, setAssigneeId] = useState(task.assignee_id ?? "")
  const [priority, setPriority] = useState<PriorityLevel | "">(task.priority)
  const [priorityError, setPriorityError] = useState(false)
  const [dueDate, setDueDate] = useState(task.due_at ? toDateOnly(task.due_at) : (task.due_date ?? ""))
  const [dueTime, setDueTime] = useState(task.due_at ? toTimeOnly(task.due_at) : "")
  const [isRecurring, setIsRecurring] = useState(task.is_recurring)

  const isDone = task.status === "done"
  const { data: me } = useProfile()
  const canFinish = canCompleteTask(task, me ? { id: me.id, role: me.role } : null)
  const blockReason = completeBlockReason(task, me ? { id: me.id, role: me.role } : null)
  // mirrors tasks_update_assign: operations, the assignee or the assigner may edit; anyone else sees it read-only
  const canEdit = !!me && (me.role === "master" || me.role === "operation_admin" || task.assignee_id === me.id || task.assigned_by === me.id)
  const canSubmit = canEdit && title.trim().length > 0 && assigneeId.length > 0 && !updateTask.isPending

  function handleSave() {
    if (!canSubmit) return
    if (!priority) {
      setPriorityError(true)
      focusChoice("detailPriority")
      return
    }
    const dueAt = dueDate && dueTime ? new Date(`${dueDate}T${dueTime}`).toISOString() : null
    updateTask.mutate(
      {
        id: task.id,
        title: title.trim(),
        description: description.trim() || null,
        assigneeId,
        // only a reassignment changes who assigned it; omitted (not resent) otherwise, so an unrelated edit can
        // never move tasks_update_assign's assigned_by-based update right off the original assigner
        ...(assigneeId !== (task.assignee_id ?? "") ? { assignedBy: userId } : {}),
        priority,
        dueDate: dueDate || null,
        dueAt,
        isRecurring: isRecurring && !!dueDate,
      },
      { onSuccess: () => onClose(), onError: () => toast.error(t("common.actionFailed")) }
    )
  }

  function handleDelete() {
    if (!window.confirm(t("tasks.detailDialog.confirmDelete"))) return
    deleteTask.mutate(task.id, { onSuccess: () => onClose(), onError: () => toast.error(t("common.actionFailed")) })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t("tasks.detailDialog.title")}</DialogTitle>
        <DialogDescription>{t("tasks.detailDialog.subtitle")}</DialogDescription>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setStatus.mutate({ id: task.id, status: isDone ? "open" : "done" })}
            disabled={setStatus.isPending || (!isDone && !canFinish)}
            title={!isDone && !canFinish ? t(`tasks.cannotFinish.${blockReason ?? "not_assignee"}`, { name: task.assignee?.full_name ?? t("tasks.unknownUser") }) : undefined}
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-full border transition-colors",
              isDone ? "border-success bg-success text-white" : "border-border text-transparent hover:border-ink"
            )}
            aria-label={t(isDone ? "workspace.markOpen" : "workspace.markDone")}
          >
            {setStatus.isPending ? <Loader2 className="size-3 animate-spin" /> : "✓"}
          </button>
          <span className="text-xs font-medium text-text-muted">{t(isDone ? "tasks.detailDialog.statusDone" : "tasks.detailDialog.statusOpen")}</span>
        </div>

        {!isDone && blockReason ? (
          <p className="rounded-xl border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-text">
            {t(`tasks.cannotFinish.${blockReason}`, { name: task.assignee?.full_name ?? t("tasks.unknownUser") })}
          </p>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="detailTitle">{t("tasks.assignDialog.taskTitle")}</Label>
          <Input id="detailTitle" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="detailDescription">{t("tasks.assignDialog.description")}</Label>
          <Input id="detailDescription" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="detailAssignee">{t("tasks.assignDialog.assignTo")}</Label>
            <button type="button" onClick={() => setAssigneeId(userId)} className="text-xs font-semibold text-accent hover:underline">
              {t("tasks.assignDialog.assignToMe")}
            </button>
          </div>
          <select
            id="detailAssignee"
            value={assigneeId}
            onChange={(e) => setAssigneeId(e.target.value)}
            className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
          >
            {/* a deactivated current assignee isn't in the pick list — keep them shown so the select never silently displays someone else */}
            {task.assignee && task.assignee_id && !(assignableProfiles ?? []).some((p) => p.id === task.assignee_id) ? (
              <option value={task.assignee_id}>{task.assignee.full_name}</option>
            ) : null}
            {(assignableProfiles ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name} · {t(`tasks.roleLabel.${p.role}`)}
              </option>
            ))}
          </select>
          {task.assigner ? <p className="text-xs text-text-muted">{t("tasks.assignedBy", { name: task.assigner.full_name })}</p> : null}
        </div>

        {isCustomerOutstandingTask ? (
          <div className="rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.outstandingLinkTitle")}</p>
            {profile?.role === "master" ? (
              outstandingDetail ? (
                <>
                  <p className="text-text-muted">
                    {t("tasks.outstandingLinkAmount", { amount: formatCurrency(outstandingDetail.outstanding_amount) })}
                  </p>
                  {outstandingDetail.outstanding_amount <= 0 ? (
                    <span className="mt-1 inline-block rounded-full bg-success/10 px-2 py-0.5 text-xs font-semibold text-success">
                      {t("tasks.outstandingBadgePaymentReceived")}
                    </span>
                  ) : null}
                </>
              ) : (
                <p className="text-text-muted">{t("common.loading")}</p>
              )
            ) : (
              <p className="text-text-muted">{t("tasks.outstandingLinkStaffNote")}</p>
            )}
          </div>
        ) : null}

        {isCustomerNeedsReview ? (
          <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.needsReviewLinkTitle")}</p>
            {!needsReviewHasContact ? (
              <p className="text-text-muted">{t("tasks.needsReviewLinkNoContact")}</p>
            ) : needsReviewMatches.isLoading ? (
              <p className="text-text-muted">{t("common.loading")}</p>
            ) : (
              <ul className="space-y-1.5">
                {(needsReviewMatches.data ?? [])
                  .filter((m) => m.id !== task.ref_id)
                  .map((m) => (
                    <li key={`${m.source}-${m.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-text-muted">
                      <span className="text-text">{m.name}</span>
                      <span>{m.source === "customer" ? t("customers.duplicateContactWarning.sourceCustomer") : t("customers.duplicateContactWarning.sourceLead")}</span>
                      {m.mobile ? <span>{m.mobile}</span> : null}
                      <Link to={m.source === "customer" ? `/admin/customers/${m.id}` : `/admin/leads/${m.id}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent hover:underline">
                        {t("customers.duplicateContactWarning.openExisting")}
                      </Link>
                    </li>
                  ))}
              </ul>
            )}
            {profile?.role === "master" && task.ref_id ? (
              <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/admin/customers/${task.ref_id}`)}>
                {t("tasks.needsReviewLinkViewCustomer")}
              </Button>
            ) : null}
          </div>
        ) : null}

        {isArrivalLocationMismatchTask && task.ref_id ? (
          <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.arrivalMismatchLinkTitle")}</p>
            <p className="text-text-muted">{t("tasks.arrivalMismatchLinkBody")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/admin/customers/${task.ref_id}`)}>
              {t("tasks.arrivalMismatchLinkViewCustomer")}
            </Button>
          </div>
        ) : null}

        {isWaterFollowup ? <WaterFollowupTaskPanel task={task} canAct={canEdit} onDone={onClose} /> : null}

        <ChoiceSelect
          id="detailPriority"
          label={t("tasks.assignDialog.priority")}
          value={priority}
          options={PRIORITIES.map((p) => ({ value: p, label: t(`service.priority.${p}`) }))}
          onChange={(v) => {
            setPriority(v)
            setPriorityError(false)
          }}
          error={priorityError ? t("common.chooseOption") : undefined}
          className="w-56"
        />

        {isWaterFollowup ? null : (
        <>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="detailDueDate">{t("tasks.assignDialog.dueDate")}</Label>
            <DatePicker
              id="detailDueDate"
              className="w-44"
              value={dueDate}
              onChange={(value) => {
                setDueDate(value)
                if (!value) setIsRecurring(false)
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="detailDueTime">{t("tasks.assignDialog.dueTime")}</Label>
            <Input id="detailDueTime" type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)} disabled={!dueDate} />
          </div>
        </div>

        <label className={cn("flex items-center gap-2.5 rounded-xl border border-border bg-surface-alt px-3.5 py-2.5 text-sm text-text", !dueDate && "opacity-50")}>
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={isRecurring}
            disabled={!dueDate}
            onChange={(e) => setIsRecurring(e.target.checked)}
          />
          <span className="font-medium">{t("tasks.assignDialog.repeatMonthly")}</span>
        </label>
        {!dueDate ? <p className="text-xs text-text-muted">{t("tasks.assignDialog.repeatMonthlyHint")}</p> : null}
        </>
        )}

        <TaskWorkLog orgId={orgId} taskId={task.id} />

        <div className="flex items-center justify-between gap-2 pt-1">
          {canDelete ? (
            <Button type="button" variant="ghost" onClick={handleDelete} disabled={deleteTask.isPending} className="text-danger hover:text-danger">
              {deleteTask.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              {t("common.delete")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            {!canEdit ? <span className="mr-auto text-xs text-text-muted">{t("tasks.detailDialog.readOnly")}</span> : null}
            <Button type="button" onClick={handleSave} disabled={!canSubmit}>
              {updateTask.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
