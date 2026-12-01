import { TasksPage as SharedTasksPage } from "@/app/admin/tasks/TasksPage"

// The technician app shows the same Tasks page as the master (My Day, list, calendar, Pending / To verify / Completed /
// Cancelled tabs, Start / Complete / Verify), opening on the technician's own tasks. One page, so the two can't drift.
export function TasksPage() {
  return <SharedTasksPage initialTab="mine" />
}
