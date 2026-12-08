import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as amc from "@/services/amc"
import type { SellAmcInput } from "@/services/amc"

export function useAmcContracts(orgId: string | undefined, opts: { excludeTest?: boolean } = {}) {
  return useQuery({
    queryKey: ["amc_contracts", "list", orgId, opts],
    queryFn: () => amc.listAmcContracts(orgId!, opts),
    enabled: !!orgId,
  })
}

export function useWarranties(orgId: string | undefined) {
  return useQuery({
    queryKey: ["warranties", "list", orgId],
    queryFn: () => amc.listWarranties(orgId!),
    enabled: !!orgId,
  })
}

export function useAmcContract(id: string | undefined) {
  return useQuery({
    queryKey: ["amc_contracts", "detail", id],
    queryFn: () => amc.getAmcContract(id!),
    enabled: !!id,
  })
}

export function useAmcContractVisits(contractId: string | undefined) {
  return useQuery({
    queryKey: ["amc_contracts", "visits", contractId],
    queryFn: () => amc.listAmcContractVisits(contractId!),
    enabled: !!contractId,
  })
}

export function useRoProducts(orgId: string | undefined) {
  return useQuery({
    queryKey: ["products", "ro", orgId],
    queryFn: () => amc.listRoProducts(orgId!),
    enabled: !!orgId,
  })
}

export function useSellAmcPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: SellAmcInput) => amc.sellAmcPlan(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["amc_contracts"] })
      qc.invalidateQueries({ queryKey: ["service_tickets"] })
      qc.invalidateQueries({ queryKey: ["appointments"] })
    },
  })
}

export function useRefreshAmcStatuses(orgId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => amc.refreshAmcStatuses(orgId!),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["amc_contracts"] }),
  })
}

/** serial numbers S4: office add/edit serial on a warranty (list, invoice and customer pages all read warranties). */
export function useSetWarrantySerial() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: amc.setWarrantySerial,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["warranties"] })
      void qc.invalidateQueries({ queryKey: ["invoices", "extras"] })
    },
  })
}
