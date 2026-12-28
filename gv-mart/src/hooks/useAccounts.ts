import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import * as accounts from "@/services/accounts"
import type { DateRange } from "@/services/reports"

export function useAccountsReport(orgId: string | undefined, range: DateRange | null) {
  return useQuery({ queryKey: ["accounts", "report", orgId, range], queryFn: () => accounts.getAccountsReport(range!), enabled: !!orgId && !!range })
}
export function useAccountsExpenses(orgId: string | undefined, range: DateRange) {
  return useQuery({ queryKey: ["accounts", "expenses", orgId, range], queryFn: () => accounts.getAccountsExpenses(range), enabled: !!orgId })
}
export function useFixedAssets(orgId: string | undefined) {
  return useQuery({ queryKey: ["accounts", "assets", orgId], queryFn: accounts.getFixedAssets, enabled: !!orgId })
}

/** Any change to an expense, class or asset moves profit and break-even, so everything under Accounts and Reports refetches. */
export function invalidateAccounts(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ["accounts"] })
  qc.invalidateQueries({ queryKey: ["reports"] })
}
function useAccountsMutation<I, O>(mutationFn: (input: I) => Promise<O>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn, onSuccess: () => invalidateAccounts(qc) })
}
export const useUpdateExpense = () => useAccountsMutation(accounts.updateExpense)
export const useVoidExpense = () => useAccountsMutation((i: { id: string; reason: string }) => accounts.voidExpense(i.id, i.reason))
export const useSetExpenseCategoryClass = () => useAccountsMutation(accounts.setExpenseCategoryClass)
export const useConvertExpenseToAsset = () => useAccountsMutation(accounts.convertExpenseToAsset)
export const useCreateFixedAsset = () => useAccountsMutation((i: { orgId: string; input: accounts.FixedAssetInput }) => accounts.createFixedAsset(i.orgId, i.input))
export const useUpdateFixedAsset = () => useAccountsMutation((i: { id: string; patch: Parameters<typeof accounts.updateFixedAsset>[1] }) => accounts.updateFixedAsset(i.id, i.patch))
export const useRemoveFixedAsset = () => useAccountsMutation(accounts.removeFixedAsset)
