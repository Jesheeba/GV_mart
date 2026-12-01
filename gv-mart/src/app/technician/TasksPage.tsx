import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { ClipboardList, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { useProfile } from "@/hooks/useProfile"
import { useOrgTasks } from "@/hooks/useTasks"
import type { OrgTask } from "@/services/tasks"
// Reused as-is from the admin Tasks module — none of these has any admin-shell coupling (they only use useProfile + the
// shared tasks hooks/RLS, which treat any staff role or technician the same), so a technician copy would only drift.
import { AssignTaskDialog } from "@/app/admin/tasks/AssignTaskDialog"
import { TaskDetailDialog } from "@/app/admin/tasks/TaskDetailDialog"
import { TaskListItem } from "@/app/admin/tasks/TaskListItem"
import { COMPLETED_FILTERS, FilterChip, TASK_TABS } from "@/app/admin/tasks/TaskTabs"
import { type CompletedFilter, type TaskTab, taskTabCounts, tasksForTab } from "@/lib/task-rules"
import { getIstNow } from "@/lib/ist"

// Mobile-simplified sibling of admin's TasksPage: same shared data/RLS and the same tabs, but a single scrollable
// list instead of the calendar grid (no room on a phone), opening on "Assigned to me".
export function TasksPage() {
  const { t } = useTranslation()
  const { data: profile, isLoading, isError, refetch } = useProfile()
  const orgId = profile?.org_id
  const userId = profile?.id

  const { data: tasks, isLoading: tasksLoading, isError: tasksError, refetch: refetchTasks } = useOrgTasks(orgId)

  const [tab, setTab] = useState<TaskTab>("mine")
  const [completedFilter, setCompletedFilter] = useState<CompletedFilter>("all")
  const [assignDialogOpen, setAssignDialogOpen] = useState(false)
  const [selectedTask, setSelectedTask] = useState<OrgTask | null>(null)

  const allTasks = useMemo(() => tasks ?? [], [tasks])
  const counts = useMemo(() => taskTabCounts(allTasks, userId), [allTasks, userId])
  const today = getIstNow().date
  const visibleTasks = useMemo(() => tasksForTab(allTasks, tab, userId, today, Date.now(), completedFilter), [allTasks, tab, userId, today, completedFilter])

  if (isLoading) return <FullPageLoader label={t("common.loading")} />
  if (isError || !profile) {
    return <FullPageError message={t("auth.profileLoadError")} onRetry={() => refetch()} retryLabel={t("common.retry")} />
  }
  const actor = { id: profile.id, role: profile.role }

  return (
    <div className="space-y-4 pt-2">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-text">{t("nav.tasks")}</h1>
        <Button type="button" size="sm" onClick={() => setAssignDialogOpen(true)}>
          <Plus className="size-3.5" />
          {t("tasks.assignTask")}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={t("tasks.tabs.label")}>
        {(["mine", ...TASK_TABS.filter((k) => k !== "mine")] as TaskTab[]).map((k) => (
          <FilterChip key={k} active={tab === k} onClick={() => setTab(k)} highlight={k === "verify" && counts.verify > 0}>
            {t(`tasks.tabs.${k}`)} · {counts[k]}
          </FilterChip>
        ))}
      </div>
      {tab === "completed" ? (
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={t("tasks.completedFilter.label")}>
          {COMPLETED_FILTERS.map((k) => (
            <FilterChip key={k} small active={completedFilter === k} onClick={() => setCompletedFilter(k)}>
              {t(`tasks.completedFilter.${k}`)}
            </FilterChip>
          ))}
        </div>
      ) : null}

      {tasksError ? (
        <Card className="items-center gap-2 py-8 text-center">
          <p className="text-sm text-danger">{t("tasks.loadFailed")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => refetchTasks()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : tasksLoading ? (
        <Card className="items-center py-8 text-center">
          <p className="text-sm text-text-muted">{t("common.loading")}</p>
        </Card>
      ) : visibleTasks.length === 0 ? (
        <Card className="items-center gap-2 py-10 text-center">
          <ClipboardList className="size-6 text-text-muted" />
          <p className="text-sm text-text-muted">{t(`tasks.emptyTab.${tab}`)}</p>
        </Card>
      ) : (
        <div className="space-y-2.5">
          {visibleTasks.map((tsk) => (
            <TaskListItem key={tsk.id} task={tsk} actor={actor} today={today} onOpen={() => setSelectedTask(tsk)} />
          ))}
        </div>
      )}

      {assignDialogOpen && orgId && userId ? <AssignTaskDialog orgId={orgId} userId={userId} onClose={() => setAssignDialogOpen(false)} /> : null}
      {selectedTask && orgId && userId ? (
        <TaskDetailDialog task={allTasks.find((x) => x.id === selectedTask.id) ?? selectedTask} orgId={orgId} userId={userId} onClose={() => setSelectedTask(null)} />
      ) : null}
    </div>
  )
}
