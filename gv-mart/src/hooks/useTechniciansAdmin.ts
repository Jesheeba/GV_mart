import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as techniciansAdmin from "@/services/techniciansAdmin"
import type { CreateSpareHandoverInput, CreateSpareReturnInput } from "@/services/techniciansAdmin"
import type { DateRange } from "@/services/reports"

export function useTechniciansList(orgId: string | undefined, range?: DateRange) {
  return useQuery({
    queryKey: ["technicians", "adminList", orgId, range],
    queryFn: () => techniciansAdmin.listTechnicians(orgId!, range),
    enabled: !!orgId,
  })
}

export function useUpdateTechnician() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof techniciansAdmin.updateTechnician>[1] }) =>
      techniciansAdmin.updateTechnician(id, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["technicians"] })
    },
  })
}

export function useEligibleTechnicianProfiles(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "eligibleProfiles", orgId],
    queryFn: () => techniciansAdmin.listEligibleTechnicianProfiles(orgId!),
    enabled: !!orgId,
  })
}

export function useCreateTechnician() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orgId, profileId }: { orgId: string; profileId: string }) => techniciansAdmin.createTechnician(orgId, profileId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["technicians"] }),
  })
}

// ── Technician Lifecycle Management: real account creation/reset/delete ──

export function useCreateTechnicianAccount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: techniciansAdmin.CreateTechnicianInput) => techniciansAdmin.createTechnicianAccount(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["technicians"] }),
  })
}

export function useResetTechnicianPassword() {
  return useMutation({
    mutationFn: ({ technicianId, password }: { technicianId: string; password?: string }) =>
      techniciansAdmin.resetTechnicianPassword(technicianId, password),
  })
}

export function useDeleteTechnicianAccount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (technicianId: string) => techniciansAdmin.deleteTechnicianAccount(technicianId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["technicians"] }),
  })
}

export function useUpdateTechnicianProfile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ profileId, patch }: { profileId: string; patch: Parameters<typeof techniciansAdmin.updateTechnicianProfile>[1] }) =>
      techniciansAdmin.updateTechnicianProfile(profileId, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["technicians"] }),
  })
}

export function useTechnicianCurrentJob(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "currentJob", technicianId],
    queryFn: () => techniciansAdmin.getTechnicianCurrentJob(technicianId!),
    enabled: !!technicianId,
  })
}

export function useTechnicianAttendanceHistory(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["attendance", "history", technicianId],
    queryFn: () => techniciansAdmin.getTechnicianAttendanceHistory(technicianId!),
    enabled: !!technicianId,
  })
}

export function useTechnicianAttendanceForMonth(technicianId: string | undefined, year: number, month: number) {
  return useQuery({
    queryKey: ["attendance", "byMonth", technicianId, year, month],
    queryFn: () => techniciansAdmin.getTechnicianAttendanceForMonth(technicianId!, year, month),
    enabled: !!technicianId,
  })
}

/** Only fires once a calendar day is actually clicked (`dateStr` set) —
 * there's no reason to fetch every visible day's visits/ratings up front. */
export function useTechnicianVisitsForDate(technicianId: string | undefined, dateStr: string | null) {
  return useQuery({
    queryKey: ["attendance", "visitsForDate", technicianId, dateStr],
    queryFn: () => techniciansAdmin.getTechnicianVisitsForDate(technicianId!, dateStr!),
    enabled: !!technicianId && !!dateStr,
  })
}

export function useTechnicianRewards(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["rewards", "byTechnician", technicianId],
    queryFn: () => techniciansAdmin.listTechnicianRewards(technicianId!),
    enabled: !!technicianId,
  })
}

export function useTechnicianKpiSummary(orgId: string | undefined, technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "kpiSummary", orgId, technicianId],
    queryFn: () => techniciansAdmin.getTechnicianKpiSummary(orgId!, technicianId!),
    enabled: !!orgId && !!technicianId,
  })
}

/** Requirement 2/11 — History tab's per-job duration + rating enrichment (see getTechnicianTicketHistory doc comment). */
export function useTechnicianTicketHistory(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "ticketHistory", technicianId],
    queryFn: () => techniciansAdmin.getTechnicianTicketHistory(technicianId!),
    enabled: !!technicianId,
  })
}

export function useTechniciansWithLocation(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "withLocation", orgId],
    queryFn: () => techniciansAdmin.listTechniciansWithLatestLocation(orgId!),
    enabled: !!orgId,
    refetchInterval: 30_000,
  })
}

/** Each technician's current/next job today + destination coords, for the live-tracking ETA/off-route logic (v2.2 §6.6). */
export function useTechniciansActiveJobs(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "activeJobs", orgId],
    queryFn: () => techniciansAdmin.listTechniciansActiveJobs(orgId!),
    enabled: !!orgId,
    refetchInterval: 60_000,
  })
}

// ── A5: "Track today's movement" — full-day route trail ──────────────────

export function useTechnicianTrailForDate(technicianId: string | undefined, dateStr: string) {
  return useQuery({
    queryKey: ["technicians", "trailForDate", technicianId, dateStr],
    queryFn: () => techniciansAdmin.getTechnicianTrailForDate(technicianId!, dateStr),
    enabled: !!technicianId,
  })
}

export function useTechnicianActiveAppointments(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "activeAppointments", technicianId],
    queryFn: () => techniciansAdmin.listTechnicianActiveAppointments(technicianId!),
    enabled: !!technicianId,
  })
}

/** Distinct from useTechnicianVisitsForDate above (that one's the Attendance
 * calendar's per-day job/rating detail) — this is just the raw
 * timer_start/timer_end timing routeColor.ts's mergeDayLegs needs. */
export function useTechnicianVisitTimingsForDate(technicianId: string | undefined, dateStr: string) {
  return useQuery({
    queryKey: ["technicians", "visitTimingsForDate", technicianId, dateStr],
    queryFn: () => techniciansAdmin.listTechnicianVisitsForDate(technicianId!, dateStr),
    enabled: !!technicianId,
  })
}

/** Build Order A4: each technician's currently-open visit + its ticket's estimated
 *  duration, for the job-overrun alert on TechniciansMapPage. Same 30s cadence as
 *  the "now" tick that page already runs for idle/off-route, since an overrun
 *  reads late but is otherwise low-urgency. */
export function useTechniciansOpenVisits(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "openVisits", orgId],
    queryFn: () => techniciansAdmin.listTechniciansOpenVisits(orgId!),
    enabled: !!orgId,
    refetchInterval: 30_000,
  })
}

export function useAttendanceForDate(orgId: string | undefined, date: string) {
  return useQuery({
    queryKey: ["attendance", "byDate", orgId, date],
    queryFn: () => techniciansAdmin.listAttendanceForDate(orgId!, date),
    enabled: !!orgId && !!date,
  })
}

export function useSpareHandovers(orgId: string | undefined) {
  return useQuery({
    queryKey: ["spare_handovers", "list", orgId],
    queryFn: () => techniciansAdmin.listSpareHandovers(orgId!),
    enabled: !!orgId,
  })
}

export function useHandoverItemOptions(orgId: string | undefined) {
  return useQuery({
    queryKey: ["inventory", "handoverOptions", orgId],
    queryFn: () => techniciansAdmin.listHandoverItemOptions(orgId!),
    enabled: !!orgId,
  })
}

export function useCancelSpareHandover() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (handoverId: string) => techniciansAdmin.cancelSpareHandover(handoverId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["spare_handovers"] }),
  })
}

export function useCreateSpareHandover() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateSpareHandoverInput) => techniciansAdmin.createSpareHandover(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["spare_handovers"] })
      qc.invalidateQueries({ queryKey: ["technician_stock_levels"] })
    },
  })
}

export function useAdminSignSpareHandover() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ handoverId, adminSignUrl }: { handoverId: string; adminSignUrl: string }) =>
      techniciansAdmin.adminSignSpareHandover(handoverId, adminSignUrl),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["spare_handovers"] }),
  })
}

/** Technician stock 1.4: close a line accepted short. Settled: a refusal (closed by someone else) refreshes too. */
export function useResolveHandoverDispute() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: techniciansAdmin.resolveHandoverDispute,
    onSettled: () => qc.invalidateQueries({ queryKey: ["spare_handovers"] }),
  })
}

/** Technician stock 1.5: on demand from the hand-over form's Suggest button (reads only, nothing to invalidate). */
export function useSuggestHandoverQty() {
  return useMutation({ mutationFn: techniciansAdmin.suggestHandoverQty })
}

// ── Group 5 (2026-09-21): technician van stock, returns, manager visibility ──

export function useAllTechnicianStock(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technician_stock_levels", "all", orgId],
    queryFn: () => techniciansAdmin.listAllTechnicianStock(orgId!),
    enabled: !!orgId,
  })
}

export function useTechnicianStock(orgId: string | undefined, technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technician_stock_levels", "byTechnician", orgId, technicianId],
    queryFn: () => techniciansAdmin.listTechnicianStock(orgId!, technicianId!),
    enabled: !!orgId && !!technicianId,
  })
}

/** Requirement 7 (2026-11-14 gap fix) — staff ledger: handed over / used / returned / balance. */
export function useTechnicianSpareLedger(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technician_spare_ledger", orgId],
    queryFn: () => techniciansAdmin.listTechnicianSpareLedger(orgId!),
    enabled: !!orgId,
  })
}

export function useSpareReturns(orgId: string | undefined) {
  return useQuery({
    queryKey: ["spare_returns", "list", orgId],
    queryFn: () => techniciansAdmin.listSpareReturns(orgId!),
    enabled: !!orgId,
  })
}

function useReturnMutation<T>(fn: (input: T) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    // Settled: after a refusal (e.g. already handled by someone else) the list refreshes too.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["spare_returns"] })
      qc.invalidateQueries({ queryKey: ["technician_stock_levels"] })
      qc.invalidateQueries({ queryKey: ["technician_spare_ledger"] })
      qc.invalidateQueries({ queryKey: ["inventory"] })
    },
  })
}

export const useCreateSpareReturn = () => useReturnMutation((input: CreateSpareReturnInput) => techniciansAdmin.createSpareReturn(input))
export const useReceiveSpareReturn = () => useReturnMutation(techniciansAdmin.receiveSpareReturn)
export const useRejectSpareReturn = () => useReturnMutation(techniciansAdmin.rejectSpareReturn)

// ── Phase 1 assignment-engine data: technician_availability ───────────────

export function useTechnicianAvailability(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technician-availability", technicianId],
    queryFn: () => techniciansAdmin.listTechnicianAvailability(technicianId!),
    enabled: !!technicianId,
  })
}

export function useUpsertTechnicianAvailability() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof techniciansAdmin.upsertTechnicianAvailability>[0]) =>
      techniciansAdmin.upsertTechnicianAvailability(input),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["technician-availability", variables.technician_id] })
    },
  })
}

export function useDeleteTechnicianAvailability() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id }: { id: string; technicianId: string }) => techniciansAdmin.deleteTechnicianAvailability(id),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["technician-availability", variables.technicianId] })
    },
  })
}
