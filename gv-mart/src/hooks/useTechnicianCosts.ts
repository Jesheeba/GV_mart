import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as costs from "@/services/technicianCosts"
import type { CostProfileInput, MonthCostsInput } from "@/lib/validation/technicianCosts"

const KEY = "technician_costs"

export function useCostProfiles(technicianId: string | undefined) {
  return useQuery({ queryKey: [KEY, "profiles", technicianId], queryFn: () => costs.listCostProfiles(technicianId!), enabled: !!technicianId })
}

export function useMonthCosts(technicianId: string | undefined, period: string) {
  return useQuery({ queryKey: [KEY, "month", technicianId, period], queryFn: () => costs.getMonthCosts(technicianId!, period), enabled: !!technicianId })
}

export function useEmployeeCost(technicianId: string | undefined, period: string) {
  return useQuery({ queryKey: [KEY, "total", technicianId, period], queryFn: () => costs.getEmployeeCost(technicianId!, period), enabled: !!technicianId })
}

/** Every save changes the breakdown (and the scorecard), so invalidate the whole key plus the scorecard report. */
export function useTechnicianCostMutations(orgId: string | undefined, technicianId: string | undefined) {
  const qc = useQueryClient()
  const onSuccess = () => {
    qc.invalidateQueries({ queryKey: [KEY] })
    qc.invalidateQueries({ queryKey: ["technician_scorecard"] })
  }
  return {
    saveProfile: useMutation({ mutationFn: (input: CostProfileInput) => costs.saveCostProfile(orgId!, technicianId!, input), onSuccess }),
    deleteProfile: useMutation({ mutationFn: costs.deleteCostProfile, onSuccess }),
    saveMonth: useMutation({ mutationFn: (input: MonthCostsInput) => costs.saveMonthCosts(orgId!, technicianId!, input), onSuccess }),
  }
}
