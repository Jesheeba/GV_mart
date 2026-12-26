import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as api from "@/services/customerData"
import * as interestApi from "@/services/customerInterest"
import { getCustomerPaidService } from "@/services/paidService"

const dataKey = (customerId: string | undefined) => ["customers", "data", customerId] as const

export function useCustomerData(customerId: string | undefined) {
  return useQuery({ queryKey: dataKey(customerId), queryFn: () => api.getCustomerData(customerId!), enabled: !!customerId })
}

/**
 * A save on the tab refreshes the tab, the customer header (family counter, water values), the card counts
 * (Incomplete Profile depends on these fields) and, for test requests, the task lists.
 */
function useDataMutation<TArgs, TResult>(customerId: string, fn: (args: TArgs) => Promise<TResult>, extraKeys: readonly (readonly unknown[])[] = []) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: dataKey(customerId) })
      qc.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      qc.invalidateQueries({ queryKey: ["customers", "cardCounts"] })
      qc.invalidateQueries({ queryKey: ["customers", "list"] })
      for (const key of extraKeys) qc.invalidateQueries({ queryKey: key })
    },
  })
}

export function useSaveHousehold(customerId: string) {
  return useDataMutation(customerId, (args: Omit<Parameters<typeof api.saveHousehold>[0], "customerId">) => api.saveHousehold({ ...args, customerId }))
}

export function useSetWaterProblems(customerId: string) {
  return useDataMutation(customerId, (ids: string[]) => api.setWaterProblems(customerId, ids))
}

export function useCreateWaterProblem(customerId: string) {
  return useDataMutation(customerId, api.createWaterProblem)
}

export function useSaveProductAnswer(customerId: string) {
  return useDataMutation(customerId, (args: Omit<Parameters<typeof api.saveProductAnswer>[0], "customerId">) => api.saveProductAnswer({ ...args, customerId }))
}

export function useSaveUnit(customerId: string) {
  return useDataMutation(customerId, (args: Omit<Parameters<typeof api.saveUnit>[0], "customerId">) => api.saveUnit({ ...args, customerId }))
}

/** Units' paid-service status; under the data key, so every Customer Data save refreshes it. */
export function useCustomerPaidService(customerId: string | undefined) {
  return useQuery({
    queryKey: [...dataKey(customerId), "paidService"],
    queryFn: () => getCustomerPaidService(customerId!),
    enabled: !!customerId,
  })
}

export function useRemoveUnit(customerId: string) {
  return useDataMutation(customerId, api.removeUnit)
}

export function useAddWaterTest(customerId: string, orgId: string) {
  return useDataMutation(
    customerId,
    (args: { values: api.WaterTestInput; report: File | null }) => api.addWaterTest({ ...args, customerId, orgId }),
    [["tasks"]]
  )
}

export function useRequestWaterTest(customerId: string) {
  return useDataMutation(customerId, (_: void) => api.requestWaterTest(customerId), [["tasks"]])
}

export function useSetGoogleReviewRequested(customerId: string) {
  return useDataMutation(customerId, (requested: boolean) => api.setGoogleReviewRequested(customerId, requested))
}

// Section 5 + opportunities. The key sits under the tab's key, so every section save above also refreshes the suggestions.
export function useCustomerInterest(customerId: string | undefined) {
  return useQuery({
    queryKey: [...dataKey(customerId), "interest"],
    queryFn: () => interestApi.getCustomerInterest(customerId!),
    enabled: !!customerId,
  })
}

export function useSaveInterest(customerId: string) {
  return useDataMutation(customerId, (args: Omit<Parameters<typeof interestApi.saveInterest>[0], "customerId">) =>
    interestApi.saveInterest({ ...args, customerId })
  )
}

export function useMoveToLead(customerId: string) {
  return useDataMutation(customerId, interestApi.moveToLead, [["leads"]])
}
