import type { Behaviour, CostCentre, MainGroup, Nature } from "./accounts"
import { supabase } from "@/lib/supabase"

/** Customer Outstanding <-> Reminders/Tasks (Feature B) and owner-managed
 * expense categories (Feature A). database.ts was not regenerated (no
 * Docker on this machine, same constraint as every other hand-patched
 * migration here) -- these new tables/RPCs are typed by hand below rather
 * than through the generated Tables<>/Enums<> helpers. */

export type CustomerOutstandingRow = {
  customer_id: string
  customer_name: string
  outstanding_amount: number
  oldest_invoice_date: string | null
  open_reminder_count: number
  next_reminder_at: string | null
  open_task_count: number
  task_assignee_name: string | null
  task_status: string | null
}

export type CustomerOutstandingDetail = {
  customer_id: string
  customer_name: string
  outstanding_amount: number
  oldest_invoice_date: string | null
  open_reminder_count: number
  next_reminder_at: string | null
  open_task_count: number
}

export async function listCustomerOutstanding(cursor: string | null, limit = 50) {
  const { data, error } = await supabase.rpc("report_customer_outstanding", { p_cursor: cursor, p_limit: limit })
  if (error) throw error
  return (data ?? []) as CustomerOutstandingRow[]
}

export async function getCustomerOutstandingDetail(customerId: string) {
  const { data, error } = await supabase.rpc("report_customer_outstanding_detail", { p_customer: customerId })
  if (error) throw error
  const row = (data ?? [])[0] as CustomerOutstandingDetail | undefined
  return row ?? null
}

export async function createOutstandingReminder(input: {
  customerId: string
  dueAt: string
  note?: string | null
  invoiceId?: string | null
  amount: number
}) {
  const { data, error } = await supabase.rpc("create_customer_outstanding_reminder", {
    p_customer: input.customerId,
    p_due_at: input.dueAt,
    p_note: input.note ?? null,
    p_invoice: input.invoiceId ?? null,
    p_amount: input.amount,
  })
  if (error) throw error
  return data
}

export async function rescheduleOutstandingReminder(id: string, dueAt: string, note?: string | null) {
  const { data, error } = await supabase.rpc("reschedule_customer_outstanding_reminder", {
    p_reminder: id,
    p_due_at: dueAt,
    p_note: note ?? null,
  })
  if (error) throw error
  return data
}

export async function closeOutstandingReminder(id: string) {
  const { data, error } = await supabase.rpc("close_customer_outstanding_reminder", { p_reminder: id })
  if (error) throw error
  return data
}

export async function cancelOutstandingReminder(id: string, reason?: string | null) {
  const { data, error } = await supabase.rpc("cancel_customer_outstanding_reminder", { p_reminder: id, p_reason: reason ?? null })
  if (error) throw error
  return data
}

export async function createOutstandingTask(input: {
  customerId: string
  assigneeId: string | null
  title: string
  dueDate: string
  invoiceId?: string | null
  amount: number
}) {
  const { data, error } = await supabase.rpc("create_customer_outstanding_task", {
    p_customer: input.customerId,
    p_assignee: input.assigneeId,
    p_title: input.title,
    p_due_date: input.dueDate,
    p_invoice: input.invoiceId ?? null,
    p_amount: input.amount,
  })
  if (error) throw error
  return data
}

/** Best-effort, read-triggered reconciliation (owner's condition 2: never a
 * trigger on a money table). Called when the Customer Outstanding detail
 * view loads; silently a no-op for anyone but master. */
export async function closeOutstandingRemindersIfZero(customerId: string) {
  const { error } = await supabase.rpc("close_outstanding_reminders_if_zero", { p_customer: customerId })
  if (error) {
    // not master, or nothing to close -- never surface this as a user-facing error
    return 0
  }
}

/** Reminder-management batch, item 2 -- the same reconciliation as above, but
 * for every customer with an open reminder at once (migration 20261116100000),
 * called whenever the Customer Outstanding list or the Reminders view loads
 * (still computed on read, still no trigger, still no background job). */
export async function closeOutstandingRemindersIfZeroBulk() {
  const { error } = await supabase.rpc("close_outstanding_reminders_if_zero_bulk")
  if (error) {
    // not master -- never surface this as a user-facing error
    return 0
  }
}

export type OutstandingReminderRow = {
  id: string
  customer_id: string
  customer_name: string
  due_at: string
  note: string | null
  status: "open" | "done" | "cancelled"
  source: "manual" | "system"
  closed_at: string | null
  close_reason: string | null
}

/** Reminder-management batch, item 1 -- lists every reminder (any status)
 * for the Reminders view, newest-due first. The table's own
 * customer_outstanding_reminders_select_master RLS policy already scopes
 * this to master + the caller's org; no new RPC or migration needed for a
 * plain read. */
export async function listOutstandingReminders(): Promise<OutstandingReminderRow[]> {
  const { data, error } = await supabase
    .from("customer_outstanding_reminders")
    .select("id, customer_id, due_at, note, status, source, closed_at, close_reason, customers(name)")
    .order("due_at", { ascending: true })
  if (error) throw error
  return (data ?? []).map((r) => ({
    id: r.id,
    customer_id: r.customer_id,
    customer_name: (r.customers as { name: string } | null)?.name ?? "—",
    due_at: r.due_at,
    note: r.note,
    status: r.status,
    source: r.source as "manual" | "system",
    closed_at: r.closed_at,
    close_reason: r.close_reason,
  }))
}

export type ExpenseCategoryRow = {
  id: string
  org_id: string
  name: string
  is_system: boolean
  enum_value: string | null
  is_active: boolean
  main_group: MainGroup
  cost_centre: CostCentre
  nature: Nature
  behaviour: Behaviour
  is_classified: boolean
  created_at: string
  updated_at: string
}

export async function listExpenseCategories(orgId: string) {
  const { data, error } = await supabase
    .from("expense_categories")
    .select("*")
    .eq("org_id", orgId)
    .order("is_system", { ascending: false })
    .order("name", { ascending: true })
  if (error) throw error
  return (data ?? []) as ExpenseCategoryRow[]
}

export async function createExpenseCategory(name: string) {
  const { data, error } = await supabase.rpc("create_expense_category", { p_name: name })
  if (error) throw error
  return data as ExpenseCategoryRow
}

export async function renameExpenseCategory(id: string, name: string) {
  const { data, error } = await supabase.rpc("rename_expense_category", { p_id: id, p_name: name })
  if (error) throw error
  return data as ExpenseCategoryRow
}

export async function deactivateExpenseCategory(id: string) {
  const { data, error } = await supabase.rpc("deactivate_expense_category", { p_id: id })
  if (error) throw error
  return data as ExpenseCategoryRow
}

export async function deleteExpenseCategory(id: string) {
  const { error } = await supabase.rpc("delete_expense_category", { p_id: id })
  if (error) throw error
}

/** Master-only. Creates/refreshes/closes customer_outstanding tasks for the
 * caller's own org (server derives org_id, never from a param here) and
 * returns how many tasks it created, updated or closed. */
export async function refreshOutstandingTasks() {
  const { data, error } = await supabase.rpc("refresh_outstanding_tasks")
  if (error) throw error
  return data as number
}
