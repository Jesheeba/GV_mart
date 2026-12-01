import { supabase } from "@/lib/supabase"
import type { Enums, Tables, Views } from "@/types/database"

export type TaskRow = Tables<"tasks">
export type PriorityLevel = Enums<"priority_level">
export type PersonMinuteTotal = Views<"person_minute_totals">

// Cumulative minutes logged across every task a person is assigned to, visible to master/operation_admin
// (tasks_select_internal/task_logs_select already decide what each caller sees — the view is security_invoker,
// so this is never more than what the caller could already see task by task, just summed). No org_id column
// to filter on: the view joins tasks, whose RLS already scopes every row to the caller's organisation.
export async function listPersonMinuteTotals(): Promise<PersonMinuteTotal[]> {
  const { data, error } = await supabase
    .from("person_minute_totals")
    .select("profile_id, total_minutes")
    .not("profile_id", "is", null)
  if (error) throw error
  return (data ?? []).filter((r) => r.total_minutes != null)
}

export type TaskPerson = { id: string; full_name: string; role: Enums<"user_role">; task_color: string | null; is_active: boolean }
export type AssignableProfile = Pick<TaskPerson, "id" | "full_name" | "role">

// Every staff role + technician in the caller's org (active and inactive), via list_task_people (20270112100000).
// Not a direct `profiles` read: profiles RLS hides other people from technicians, which left their picker with only
// themself and other people's names as "Unknown user". Customers are excluded — this is an internal task tool.
export async function listTaskPeople(): Promise<TaskPerson[]> {
  const { data, error } = await supabase.rpc("list_task_people")
  if (error) throw error
  return data ?? []
}

// The assignment pool: only people who can still log in. A deactivated person stays in listTaskPeople so their
// name still shows on old tasks, but cannot be picked for new work.
export async function listAssignableProfiles(): Promise<AssignableProfile[]> {
  return (await listTaskPeople()).filter((p) => p.is_active).map(({ id, full_name, role }) => ({ id, full_name, role }))
}

// The task list embeds assignee/assigner from `profiles`, which RLS returns as null to a technician for anyone but
// themself. Fill those gaps from the task people directory so every role sees real names.
export function fillTaskPeople<T extends { assignee_id: string | null; assigned_by: string | null; assignee: unknown; assigner: unknown }>(
  rows: T[],
  people: TaskPerson[]
): T[] {
  const byId = new Map(people.map((p) => [p.id, p]))
  const find = (id: string | null) => (id ? (byId.get(id) ?? null) : null)
  return rows.map((r) => ({ ...r, assignee: r.assignee ?? find(r.assignee_id), assigner: r.assigner ?? find(r.assigned_by) }))
}

export type OrgTask = TaskRow & {
  assignee: { id: string; full_name: string; role: Enums<"user_role">; task_color: string | null } | null
  assigner: { id: string; full_name: string } | null
}

// Org-wide task list for the admin Tasks section — every staff role and
// technician can see every task in the org (tasks_select_internal RLS),
// which is what makes this a shared calendar/board rather than a personal
// list. Two FKs point at `profiles` (assignee_id, assigned_by), so each
// embed must be disambiguated by constraint name.
export async function listOrgTasks(orgId: string): Promise<OrgTask[]> {
  const [{ data, error }, people] = await Promise.all([
    supabase
      .from("tasks")
      .select("*, assignee:profiles!tasks_assignee_id_fkey(id, full_name, role, task_color), assigner:profiles!tasks_assigned_by_fkey(id, full_name)")
      .eq("org_id", orgId)
      .order("due_date", { ascending: true, nullsFirst: false }),
    // names only — a directory failure must not hide the task list itself (falls back to the embedded names)
    listTaskPeople().catch(() => [] as TaskPerson[]),
  ])
  if (error) throw error
  return fillTaskPeople((data ?? []) as unknown as OrgTask[], people)
}

export type AssignTaskInput = {
  orgId: string
  assignedBy: string
  assigneeId: string
  title: string
  description: string | null
  priority: PriorityLevel
  dueDate: string | null
  dueAt: string | null
  // Requires dueDate — advance_recurring_tasks (20260922110000) advances
  // this same due_date by 1 month each cycle, so there's no base date to
  // advance from without one. Enforced client-side (dialog disables the
  // checkbox with no due date) and server-side (tasks_recurring_needs_due_date).
  isRecurring: boolean
  // Optional back-link to the thing this task came from (e.g. a daily-huddle
  // issue: refType 'meeting_issue').
  refType?: string | null
  refId?: string | null
}

export async function assignTask(input: AssignTaskInput): Promise<TaskRow> {
  const { data, error } = await supabase
    .from("tasks")
    .insert({
      org_id: input.orgId,
      assignee_id: input.assigneeId,
      assigned_by: input.assignedBy,
      title: input.title,
      description: input.description,
      priority: input.priority,
      due_date: input.dueDate,
      due_at: input.dueAt,
      is_recurring: input.isRecurring,
      ref_type: input.refType ?? null,
      ref_id: input.refId ?? null,
      source: "assigned",
    })
    .select()
    .single()
  if (error) throw error
  return data
}

export type UpdateTaskInput = {
  id: string
  title: string
  description: string | null
  assigneeId: string
  // Pass ONLY when assigneeId is actually changing (reassignment), so the tasks_notify_assigned trigger
  // (UPDATE OF assignee_id) attributes the reassignment to whoever made it and skips the notification if they
  // reassigned it to themselves. Omitted, assigned_by is left untouched by the UPDATE entirely.
  //
  // This isn't only an attribution label: tasks_update_assign (20261101100000) grants UPDATE to
  // `assignee_id = auth.uid() or assigned_by = auth.uid()`. Writing assignedBy on every save — even to the
  // same value — used to mean any edit to an unrelated field (priority, due date, ...) silently moved update
  // rights from the task's original assigner to whoever last saved it. Making this optional, and never writing
  // it except on a real reassignment, keeps that permission with the person who actually holds it.
  assignedBy?: string
  priority: PriorityLevel
  dueDate: string | null
  dueAt: string | null
  isRecurring: boolean
}

export async function updateTask(input: UpdateTaskInput): Promise<TaskRow> {
  const { data, error } = await supabase
    .from("tasks")
    .update({
      title: input.title,
      description: input.description,
      assignee_id: input.assigneeId,
      ...(input.assignedBy !== undefined ? { assigned_by: input.assignedBy } : {}),
      priority: input.priority,
      due_date: input.dueDate,
      due_at: input.dueAt,
      is_recurring: input.isRecurring,
    })
    .eq("id", input.id)
    .select()
    .single()
  if (error) throw error
  return data
}

// Ops-only under RLS (tasks_delete_ops) — the UI also hides the delete
// action for anyone else, but the database is the real gate.
export async function deleteTask(id: string): Promise<void> {
  const { error } = await supabase.from("tasks").delete().eq("id", id)
  if (error) throw error
}
