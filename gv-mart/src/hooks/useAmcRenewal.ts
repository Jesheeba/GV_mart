import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { RenewalCallInput } from "@/lib/amcRenewal"
import * as renewal from "@/services/amcRenewal"

export function useAmcRenewal(contractId: string | undefined) {
  return useQuery({ queryKey: ["amc_renewals", contractId], queryFn: () => renewal.getAmcRenewal(contractId!), enabled: !!contractId })
}

export function useRenewalPeople(orgId: string | undefined) {
  return useQuery({ queryKey: ["amc_renewals", "people", orgId], queryFn: () => renewal.listRenewalPeople(orgId!), enabled: !!orgId })
}

export function useLogRenewalCall(contractId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: RenewalCallInput) => renewal.logRenewalCall(contractId, v),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["amc_renewals"] })
      void qc.invalidateQueries({ queryKey: ["tasks"] })
    },
  })
}

export function useRenewAmcContract() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: renewal.renewAmcContract,
    onSuccess: () => {
      for (const key of ["amc_renewals", "tasks", "amc_contracts", "service_tickets", "appointments", "invoices"]) void qc.invalidateQueries({ queryKey: [key] })
    },
  })
}

export function useRunAmcAutomation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: renewal.runAmcAutomationNow,
    onSuccess: () => {
      for (const key of ["amc_renewals", "tasks", "amc_contracts", "notifications"]) void qc.invalidateQueries({ queryKey: [key] })
    },
  })
}
