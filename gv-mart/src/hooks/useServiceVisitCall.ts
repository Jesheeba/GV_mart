import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import type { ApprovalInput, ServiceCallInput } from "@/lib/serviceVisitCall"
import * as calls from "@/services/serviceVisitCall"

const refresh = (qc: QueryClient) => {
  for (const key of ["service_visit", "tasks", "task_logs", "service_tickets", "appointments", "technician_availability"]) void qc.invalidateQueries({ queryKey: [key] })
}

export function useServiceVisit(commitmentId: string) {
  return useQuery({ queryKey: ["service_visit", commitmentId], queryFn: () => calls.getServiceVisit(commitmentId) })
}

export function useLogServiceCall(commitmentId: string) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (v: ServiceCallInput) => calls.logServiceCall(commitmentId, v), onSuccess: () => refresh(qc) })
}

export function useApproveServiceVisit(commitmentId: string) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (v: ApprovalInput) => calls.approveServiceVisit(commitmentId, v), onSuccess: () => refresh(qc) })
}
