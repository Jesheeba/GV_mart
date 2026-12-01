import { useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { CalendarDays, ClipboardList, List, Plus, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useProfile } from "@/hooks/useProfile"
import { useOrgTasks, usePersonMinuteTotals } from "@/hooks/useTasks"
import type { OrgTask } from "@/services/tasks"
import { cn } from "@/lib/utils"
import { type CompletedFilter, type TaskTab, isOpsActor, taskTabCounts, tasksForTab } from "@/lib/task-rules"
import { getIstNow } from "@/lib/ist"
import { AssignTaskDialog } from "./AssignTaskDialog"
import { TaskDetailDialog } from "./TaskDetailDialog"
import { TaskCalendar } from "./TaskCalendar"
import { MyDayTab } from "./MyDayTab"
import { TaskListItem } from "./TaskListItem"
import { COMPLETED_FILTERS, FilterChip, TASK_TABS } from "./TaskTabs"

type ViewMode = "list" | "calendar" | "myDay"

// Team time totals are an operations view (person_minute_totals is security_invoker; others would see only their own).
const OPS_ROLES = new Set(["master", "operation_admin"])

/** Master/office Tasks page; the technician app renders the same page (calendar, My Day, tabs), opening on its own tasks. */
export function TasksPage({ initialTab = "active" }: { initialTab?: TaskTab } = {}) {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const userId = profile?.id

  const { data: tasks, isLoading, isError, refetch } = useOrgTasks(orgId)

  // /admin/workspace (the old "My Workspace" screen) redirects to /admin/tasks?view=myDay — client item 4:
  // one place, not two. The query param only sets the initial tab; switching tabs afterwards doesn't rewrite it.
  const [searchParams] = useSearchParams()
  const initialView: ViewMode = searchParams.get("view") === "myDay" ? "myDay" : "list"
  const [tab, setTab] = useState<TaskTab>(initialTab)
  const [completedFilter, setCompletedFilter] = useState<CompletedFilter>("all")
  const [view, setView] = useState<ViewMode>(initialView)
  const [assignDialogOpen, setAssignDialogOpen] = useState(false)
  const [selectedTask, setSelectedTask] = useState<OrgTask | null>(null)

  const allTasks = useMemo(() => tasks ?? [], [tasks])
  const actorIsOps = isOpsActor(profile ? { id: profile.id, role: profile.role } : null)
  const counts = useMemo(() => taskTabCounts(allTasks, userId, actorIsOps), [allTasks, userId, actorIsOps])
  const today = getIstNow().date
  // completed and cancelled tasks never sit in the working list; each has its own tab (owner 2026-11-30)
  const visibleTasks = useMemo(() => tasksForTab(allTasks, tab, userId, today, Date.now(), completedFilter, actorIsOps), [allTasks, tab, userId, today, completedFilter, actorIsOps])
  const actor = profile ? { id: profile.id, role: profile.role } : null

  const canSeeTeamTime = !!profile && OPS_ROLES.has(profile.role)
  const personMinuteTotals = usePersonMinuteTotals(orgId, canSeeTeamTime)
  const personNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const tsk of allTasks) if (tsk.assignee) m.set(tsk.assignee.id, tsk.assignee.full_name)
    return m
  }, [allTasks])
  const teamTimeRows = useMemo(
    () =>
      (personMinuteTotals.data ?? [])
        .filter((r) => r.profile_id && r.total_minutes)
        .map((r) => ({ id: r.profile_id as string, name: personNames.get(r.profile_id as string) ?? t("tasks.unknownUser"), minutes: r.total_minutes as number }))
        .sort((a, b) => b.minutes - a.minutes),
    [personMinuteTotals.data, personNames, t]
  )

  return (
    <div className="space-y-4 pt-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-text">{t("nav.tasks")}</h1>
          <p className="text-sm text-text-muted">{t("tasks.subtitle")}</p>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="flex gap-[3px] rounded-full border border-border bg-surface p-1">
            <ViewToggleButton active={view === "myDay"} onClick={() => setView("myDay")} icon={Sun} label={t("tasks.view.myDay")} />
            <ViewToggleButton active={view === "list"} onClick={() => setView("list")} icon={List} label={t("tasks.view.list")} />
            <ViewToggleButton active={view === "calendar"} onClick={() => setView("calendar")} icon={CalendarDays} label={t("tasks.view.calendar")} />
          </div>
          <Button onClick={() => setAssignDialogOpen(true)}>
            <Plus className="size-3.5" />
            {t("tasks.assignTask")}
          </Button>
        </div>
      </div>

      {view === "myDay" ? (
        <MyDayTab
          onOpenTask={(id) => {
            // audit 2026-12-01: a proof-required task's Complete opens the detail (proof upload) instead of staying disabled
            const found = allTasks.find((x) => x.id === id)
            if (found) setSelectedTask(found)
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2.5" role="tablist" aria-label={t("tasks.tabs.label")}>
            {TASK_TABS.map((k) => (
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

          {canSeeTeamTime && teamTimeRows.length > 0 ? (
            <Card className="gap-2 px-4 py-3">
              <p className="text-xs font-semibold text-text-muted">{t("tasks.teamTime.title")}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {teamTimeRows.map((row) => (
                  <p key={row.id} className="text-sm text-text">
                    <span className="font-medium">{row.name}</span>{" "}
                    <span className="text-text-muted">{t("tasks.teamTime.minutes", { count: row.minutes })}</span>
                  </p>
                ))}
              </div>
            </Card>
          ) : null}

          {isError ? (
            <Card className="items-center gap-2 py-8 text-center">
              <p className="text-sm text-danger">{t("tasks.loadFailed")}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
                {t("common.retry")}
              </Button>
            </Card>
          ) : isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-16 w-full rounded-xl" />
              ))}
            </div>
          ) : view === "calendar" ? (
            <TaskCalendar tasks={visibleTasks} today={today} onTaskClick={setSelectedTask} />
          ) : visibleTasks.length === 0 ? (
            <Card className="items-center gap-2 py-10 text-center">
              <ClipboardList className="size-6 text-text-muted" />
              <p className="text-sm text-text-muted">{t(`tasks.emptyTab.${tab}`)}</p>
            </Card>
          ) : (
            <div className="space-y-2">
              {visibleTasks.map((tsk) => (
                <TaskListItem key={tsk.id} task={tsk} actor={actor} today={today} onOpen={() => setSelectedTask(tsk)} />
              ))}
            </div>
          )}
        </>
      )}

      {assignDialogOpen && orgId && userId ? <AssignTaskDialog orgId={orgId} userId={userId} onClose={() => setAssignDialogOpen(false)} /> : null}
      {selectedTask && orgId && userId ? (
        <TaskDetailDialog task={allTasks.find((x) => x.id === selectedTask.id) ?? selectedTask} orgId={orgId} userId={userId} onClose={() => setSelectedTask(null)} />
      ) : null}
    </div>
  )
}

function ViewToggleButton({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: typeof List; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={label}
      className={cn(
        "flex items-center gap-1.5 rounded-full px-3.5 py-[7px] text-xs font-semibold transition-colors",
        active ? "bg-ink text-white" : "text-text-muted"
      )}
    >
      <Icon className="size-3.5" /> {label}
    </button>
  )
}
