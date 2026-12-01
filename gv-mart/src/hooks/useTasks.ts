import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as tasksService from "@/services/tasks"
import type { AssignTaskInput, TaskAction, UpdateTaskInput } from "@/services/tasks"
import { useToast } from "@/components/ui/toast-context"

export function useOrgTasks(orgId: string | undefined) {
  return useQuery({
    queryKey: ["tasks", "org", orgId],
    queryFn: () => tasksService.listOrgTasks(orgId!),
    enabled: !!orgId,
  })
}

export function usePersonMinuteTotals(orgId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["tasks", "personMinuteTotals", orgId],
    queryFn: () => tasksService.listPersonMinuteTotals(),
    enabled: !!orgId && enabled,
  })
}

// Active people only — for "assign to" pickers.
export function useAssignableProfiles(orgId: string | undefined) {
  return useQuery({
    queryKey: ["tasks", "assignableProfiles", orgId],
    queryFn: () => tasksService.listAssignableProfiles(),
    enabled: !!orgId,
  })
}

// Everyone incl. deactivated — for showing names on existing records.
export function useTaskPeople(orgId: string | undefined) {
  return useQuery({
    queryKey: ["tasks", "people", orgId],
    queryFn: () => tasksService.listTaskPeople(),
    enabled: !!orgId,
  })
}

export function useAssignTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: AssignTaskInput) => tasksService.assignTask(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] })
    },
  })
}

export function useUpdateTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdateTaskInput) => tasksService.updateTask(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tasks"] }),
  })
}

// One mutation for Start / Complete / Verify / Send back / Cancel. Invalidates the whole ["tasks", ...] key space (the org
// list, My Day, the work log) and ["notifications"] (completing or cancelling notifies someone).
export function useTaskAction() {
  const qc = useQueryClient()
  const { toast } = useToast()
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: TaskAction }) => tasksService.runTaskAction(id, action),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] })
      qc.invalidateQueries({ queryKey: ["notifications"] })
    },
    // the database says why (press Start first, only the assigner can verify, upload a proof, ...)
    onError: (e) => toast.error(e instanceof Error && e.message ? e.message.replace(/^tasks: /, "") : "Could not update the task"),
  })
}

export function useTaskProofs(orgId: string | undefined, taskId: string) {
  return useQuery({
    queryKey: ["tasks", "proofs", orgId, taskId],
    queryFn: () => tasksService.listTaskProofs(orgId!, taskId),
    enabled: !!orgId,
    staleTime: 30 * 60_000, // signed URLs last an hour
  })
}

export function useUploadTaskProof() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orgId, taskId, file }: { orgId: string; taskId: string; file: File }) => tasksService.uploadTaskProof(orgId, taskId, file),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ["tasks", "proofs", v.orgId, v.taskId] }),
  })
}
