import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as customers from "@/services/customers"
import type { CreateCustomerInput, CustomerListFilters, MemberRow } from "@/services/customers"
import { useDebouncedValue } from "@/hooks/useDebouncedValue"
import { getCustomerMeasuredWaterReading, getCustomerTdsSuggestion } from "@/services/waterQuality"
import { shouldLookUpDuplicates } from "@/lib/duplicateContactWarning"

const MOBILE_REGEX = /^[6-9]\d{9}$/

export function useMobileDuplicateCheck(orgId: string | undefined, mobile: string, excludeCustomerId?: string) {
  const debounced = useDebouncedValue(mobile, 400)
  return useQuery({
    queryKey: ["customers", "duplicateCheck", orgId, debounced, excludeCustomerId],
    queryFn: () => customers.checkMobileInUse(orgId!, debounced, excludeCustomerId),
    enabled: !!orgId && MOBILE_REGEX.test(debounced),
  })
}

/**
 * Urgent item (2026-11-02): the richer staff-side duplicate-contact warning
 * (find_duplicate_contacts RPC — 20261204130000_duplicate_contact_warning_rpc.sql,
 * NOT applied yet). Unlike useMobileDuplicateCheck above (customers +
 * customer_members only, a single name), this also searches leads and
 * returns ticket/invoice counts, feeding the DuplicateContactWarning banner
 * used by both CustomerFormPage (Create Customer) and NewLeadForm (Create
 * Lead). Reuses the same useDebouncedValue hook as every other debounced
 * lookup in this file — no second debounce implementation.
 */
export function useDuplicateContactWarning(orgId: string | undefined, mobile: string, email = "") {
  const debouncedMobile = useDebouncedValue(mobile, 400)
  const debouncedEmail = useDebouncedValue(email, 400)
  return useQuery({
    queryKey: ["customers", "duplicateContacts", orgId, debouncedMobile, debouncedEmail],
    queryFn: () => customers.findDuplicateContacts(debouncedMobile, debouncedEmail),
    enabled: !!orgId && shouldLookUpDuplicates(debouncedMobile, debouncedEmail),
  })
}

export function usePincodeLookup(orgId: string | undefined, pincode: string) {
  const debounced = useDebouncedValue(pincode, 300)
  return useQuery({
    queryKey: ["addresses", "pincodeLookup", orgId, debounced],
    queryFn: () => customers.lookupByPincode(orgId!, debounced),
    enabled: !!orgId && /^\d{6}$/.test(debounced),
  })
}

export function useCustomersList(orgId: string | undefined, filters: CustomerListFilters, page: number) {
  return useQuery({
    queryKey: ["customers", "list", orgId, filters, page],
    queryFn: () => customers.listCustomers(orgId!, filters, page),
    enabled: !!orgId,
    placeholderData: (prev) => prev,
  })
}

export function useCustomer(id: string | undefined) {
  return useQuery({
    queryKey: ["customers", "detail", id],
    queryFn: () => customers.getCustomer(id!),
    enabled: !!id,
  })
}

/** Water & household profile + follow-up task in one save — see saveWaterHousehold. */
export function useSaveWaterHousehold() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: customers.saveWaterHousehold,
    onSettled: (_data, _error, vars) => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", vars.customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
      queryClient.invalidateQueries({ queryKey: ["customers", "waterFollowup", vars.customerId] })
      queryClient.invalidateQueries({ queryKey: ["tasks"] })
    },
  })
}

export function useCustomerWaterFollowup(customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "waterFollowup", customerId],
    queryFn: () => customers.getCustomerWaterFollowup(customerId!),
    enabled: !!customerId,
  })
}

/** Anything that moves/closes a follow-up task refreshes both the customer side and every task list. */
export function useInvalidateWaterFollowup() {
  const queryClient = useQueryClient()
  return () => {
    queryClient.invalidateQueries({ queryKey: ["customers", "waterFollowup"] })
    queryClient.invalidateQueries({ queryKey: ["tasks"] })
  }
}

export function usePostponeWaterFollowup() {
  const invalidate = useInvalidateWaterFollowup()
  return useMutation({
    mutationFn: ({ taskId, newDate, reason }: { taskId: string; newDate: string; reason: string }) => customers.postponeWaterFollowup(taskId, newDate, reason),
    onSuccess: invalidate,
  })
}

export function useCloseWaterFollowupAsLead() {
  const invalidate = useInvalidateWaterFollowup()
  return useMutation({
    mutationFn: ({ taskId, leadId }: { taskId: string; leadId: string }) => customers.closeWaterFollowupAsLead(taskId, leadId),
    onSettled: invalidate,
  })
}

export function useCustomerFilterCounts(orgId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "filterCounts", orgId],
    queryFn: () => customers.getCustomerFilterCounts(orgId!),
    enabled: !!orgId,
  })
}

export function useIsTestCustomerCount(orgId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "isTestCount", orgId],
    queryFn: () => customers.getIsTestCustomerCount(orgId!),
    enabled: !!orgId,
  })
}

export function useCustomerListEnrichment(orgId: string | undefined, customerIds: string[]) {
  const key = [...customerIds].sort()
  return useQuery({
    queryKey: ["customers", "listEnrichment", orgId, key],
    queryFn: () => customers.getCustomerListEnrichment(orgId!, customerIds),
    enabled: !!orgId && customerIds.length > 0,
  })
}

export function useCustomerProducts(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "products", customerId],
    queryFn: () => customers.getCustomerProducts(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
  })
}

export function useCustomerServiceHistory(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "serviceHistory", customerId],
    queryFn: () => customers.getCustomerServiceHistory(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
  })
}

/**
 * Merged chronological timeline (service tickets + AMC contract events +
 * standalone invoices) for the customer detail page's Service History tab.
 * Kept alongside useCustomerServiceHistory (ticket-only) rather than
 * replacing it — see getCustomerTimeline's doc comment in services/customers.ts.
 */
export function useCustomerTimeline(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "timeline", customerId],
    queryFn: () => customers.getCustomerTimeline(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
  })
}

export function useCustomerSpares(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "spares", customerId],
    queryFn: () => customers.getCustomerSpares(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
  })
}

export function useSetCustomerGstNo(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (gstNo: string) => customers.updateCustomerGstNo(customerId, gstNo),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] }),
  })
}

export function useSetCustomerFamilySize(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (familySize: number | null) => customers.updateCustomerFamilySize(customerId, familySize),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
    },
  })
}

export function useCustomerLifetimeSummary(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "lifetimeSummary", customerId],
    queryFn: () => customers.getCustomerLifetimeSummary(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
  })
}

export function useCustomerAutocomplete(orgId: string | undefined, term: string) {
  // Debounced here (not left to callers) so every one of this hook's many
  // callers (New Complaint, New Sale, rentals, quotations, leads, merge,
  // AMC, the admin header search, the customers list) gets the same
  // keystroke-coalescing and request-cancellation instead of each firing
  // 3 Supabase queries per keystroke -- that fan-out, uncancelled, is what
  // queued the shared-table search into the ground under concurrent load.
  const debouncedTerm = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["customers", "autocomplete", orgId, debouncedTerm],
    queryFn: ({ signal }) => customers.autocompleteCustomers(orgId!, debouncedTerm, signal),
    enabled: !!orgId && debouncedTerm.trim().length > 0,
    staleTime: 10_000,
  })
}

// "Recently used" (mandatory, 2026-11-12) needs these enabled with an empty
// term too -- that's what shows the org's recent values on focus, before
// anything is typed, instead of only ever filtering as you type. `enabled`
// defaults to true but every caller on the address form passes a
// "has this field been focused yet" flag -- all 5 of these fields firing
// their recent-values query the instant the Address step mounts (before
// anyone has even looked at that field) was 5 extra DB round-trips on every
// page load; now each one only fires once its own field is actually opened.
export function useAreaAutocomplete(orgId: string | undefined, term: string, enabled = true) {
  // Was firing an unindexed ILIKE query on every keystroke -- debounced here
  // the same way useCustomerAutocomplete above already is.
  const debouncedTerm = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["addresses", "areaAutocomplete", orgId, debouncedTerm],
    queryFn: () => customers.searchAreas(orgId!, debouncedTerm),
    enabled: !!orgId && enabled,
    staleTime: 30_000,
  })
}

export function useLandmarkAutocomplete(orgId: string | undefined, term: string, enabled = true) {
  const debouncedTerm = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["addresses", "landmarkAutocomplete", orgId, debouncedTerm],
    queryFn: () => customers.searchLandmarks(orgId!, debouncedTerm),
    enabled: !!orgId && enabled,
    staleTime: 30_000,
  })
}

export function useStreetCrossAutocomplete(orgId: string | undefined, term: string, enabled = true) {
  const debouncedTerm = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["addresses", "streetCrossAutocomplete", orgId, debouncedTerm],
    queryFn: () => customers.searchStreetCrossValues(orgId!, debouncedTerm),
    enabled: !!orgId && enabled,
    staleTime: 30_000,
  })
}

export function useSubAreaAutocomplete(orgId: string | undefined, term: string, enabled = true) {
  const debouncedTerm = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["addresses", "subAreaAutocomplete", orgId, debouncedTerm],
    queryFn: () => customers.searchSubAreas(orgId!, debouncedTerm),
    enabled: !!orgId && enabled,
    staleTime: 30_000,
  })
}

export function usePincodeSuggestions(orgId: string | undefined, term: string, enabled = true) {
  const debouncedTerm = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["addresses", "pincodeSuggestions", orgId, debouncedTerm],
    queryFn: () => customers.searchPincodes(orgId!, debouncedTerm),
    enabled: !!orgId && enabled,
    staleTime: 30_000,
  })
}

export function useCreateCustomer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateCustomerInput) => customers.createCustomerWithDetails(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "list"] }),
  })
}

export function useUpdateCustomerProfession(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (profession: string) => customers.updateCustomerProfession(customerId, profession),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useUpdateCustomerEmail(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (email: string) => customers.updateCustomerEmail(customerId, email),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useCustomerDeleteImpact(customerId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["customers", "deleteImpact", customerId],
    queryFn: () => customers.getCustomerDeleteImpact(customerId!),
    enabled: !!customerId && enabled,
    gcTime: 0,
  })
}

export function useDeleteCustomer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ customerId, confirmName }: { customerId: string; confirmName: string }) => customers.deleteCustomer(customerId, confirmName),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers"] }),
  })
}

export function useClearCustomerNeedsSetup(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => customers.clearCustomerNeedsSetup(customerId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useAdminLinkCustomerGoogleAccount(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (googleEmail: string) => customers.adminLinkCustomerGoogleAccount(customerId, googleEmail),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] }),
  })
}

export function useAdminUnlinkCustomerGoogleAccount(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (reason: string) => customers.adminUnlinkCustomerGoogleAccount(customerId, reason),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] }),
  })
}

export function useAdminMergeAutoCustomer(fromCustomerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ toCustomerId, reason }: { toCustomerId: string; reason: string }) => customers.adminMergeAutoCustomer(fromCustomerId, toCustomerId, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", fromCustomerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useAddMember(orgId: string | undefined, customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (member: Parameters<typeof customers.addMember>[2]) => customers.addMember(orgId!, customerId, member),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useUpdateMember(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ memberId, member }: { memberId: string; member: Parameters<typeof customers.updateMember>[1] }) => customers.updateMember(memberId, member),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useRemoveMember(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (memberId: string) => customers.removeMember(memberId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useLogMemberGoogleReview(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ memberId, stars, invoiceId }: { memberId: string; stars: number; invoiceId?: string | null }) =>
      customers.logMemberGoogleReview(memberId, stars, invoiceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
    },
  })
}

export function useSetPrimaryMember(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (memberId: string) => customers.setPrimaryMember(customerId, memberId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useMoveMemberOut(orgId: string | undefined, customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (member: MemberRow) => customers.moveMemberOut(orgId!, member),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

// ── Exemption windows (B4, Build Order Step 4) ────────────────────────────

export function useCustomerExemptionWindows(customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "exemptionWindows", customerId],
    queryFn: () => customers.listExemptionWindows(customerId!),
    enabled: !!customerId,
  })
}

export function useAddExemptionWindow(orgId: string | undefined, customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof customers.addExemptionWindow>[2]) => customers.addExemptionWindow(orgId!, customerId, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "exemptionWindows", customerId] }),
  })
}

export function useSetExemptionWindowActive(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => customers.updateExemptionWindowActive(id, isActive),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "exemptionWindows", customerId] }),
  })
}

export function useRemoveExemptionWindow(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => customers.removeExemptionWindow(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers", "exemptionWindows", customerId] }),
  })
}

// ── TDS-based RO suggestion (customer profile "Next Best Action") ────────

export function useCustomerTdsSuggestion(orgId: string | undefined, district: string | null | undefined) {
  return useQuery({
    queryKey: ["customers", "tdsSuggestion", orgId, district],
    queryFn: () => getCustomerTdsSuggestion(orgId!, district!),
    enabled: !!orgId && !!district,
    staleTime: 5 * 60_000,
  })
}

export function useCustomerMeasuredWaterReading(orgId: string | undefined, customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "measuredWaterReading", orgId, customerId],
    queryFn: () => getCustomerMeasuredWaterReading(orgId!, customerId!),
    enabled: !!orgId && !!customerId,
    staleTime: 5 * 60_000,
  })
}

export function useUpsertPrimaryAddress(orgId: string | undefined, customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { existingAddressId: string | null; patch: Parameters<typeof customers.upsertPrimaryAddress>[3] }) =>
      customers.upsertPrimaryAddress(orgId!, customerId, input.existingAddressId, input.patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["customers", "detail", customerId] })
      queryClient.invalidateQueries({ queryKey: ["customers", "list"] })
    },
  })
}

export function useSetCustomerPreferredLanguage(customerId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (language: "en" | "ta" | null) => customers.setCustomerPreferredLanguage(customerId!, language),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["customers"] }),
  })
}
