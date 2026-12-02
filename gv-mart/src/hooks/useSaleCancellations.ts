import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import * as svc from "@/services/saleCancellations"

// A cancellation touches bills, the sales list, returns, tasks, stock and reports: refresh all of them after any write.
function refreshAll(qc: QueryClient) {
  for (const key of ["saleCancellations", "invoices", "sales", "returns", "tasks", "inventory", "reports", "kpi", "customers"]) {
    void qc.invalidateQueries({ queryKey: [key] })
  }
}

export function useSaleBills(orgId: string | undefined, customerId: string | undefined, createdAt: string | undefined) {
  return useQuery({
    queryKey: ["saleCancellations", "bills", customerId, createdAt],
    queryFn: () => svc.listSaleBills(orgId!, customerId!, createdAt!),
    enabled: !!orgId && !!customerId && !!createdAt,
  })
}

export function useCancellationForBill(invoiceId: string | undefined) {
  return useQuery({
    queryKey: ["saleCancellations", "forBill", invoiceId],
    queryFn: () => svc.getCancellationForBill(invoiceId!),
    enabled: !!invoiceId,
  })
}

export function useCancellation(orgId: string | undefined, id: string | undefined) {
  return useQuery({
    queryKey: ["saleCancellations", "detail", id],
    queryFn: () => svc.getCancellation(orgId!, id!),
    enabled: !!orgId && !!id,
  })
}

export function useCancellations(orgId: string | undefined) {
  return useQuery({
    queryKey: ["saleCancellations", "list", orgId],
    queryFn: () => svc.listCancellations(orgId!),
    enabled: !!orgId,
  })
}

export function useRequestSaleCancellation() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: svc.requestSaleCancellation, onSettled: () => refreshAll(qc) })
}

export function useApproveSaleCancellation() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: svc.approveSaleCancellation, onSettled: () => refreshAll(qc) })
}

export function useRejectSaleCancellation() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => svc.rejectSaleCancellation(id, reason), onSettled: () => refreshAll(qc) })
}

export function useMarkReturnCollected() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: svc.markReturnCollected, onSettled: () => refreshAll(qc) })
}

export function useDecideReturnedStock() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: svc.decideReturnedStock, onSettled: () => refreshAll(qc) })
}

export function useCustomerAddressOptions(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["saleCancellations", "addresses", customerId],
    queryFn: () => svc.listCustomerAddressOptions(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
  })
}
