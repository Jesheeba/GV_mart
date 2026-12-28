import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as hr from "@/services/hr"
import type { LogRewardInput } from "@/services/hr"

export function useActiveTechnicians(orgId: string | undefined) {
  return useQuery({
    queryKey: ["technicians", "active", orgId],
    queryFn: () => hr.listActiveTechnicians(orgId!),
    enabled: !!orgId,
  })
}

export function useNonTechnicianStaff(orgId: string | undefined) {
  return useQuery({
    queryKey: ["profiles", "nonTechnicianStaff", orgId],
    queryFn: () => hr.listNonTechnicianStaff(orgId!),
    enabled: !!orgId,
  })
}

// Every place in the app that lists "who can this go to" off profiles/role —
// adding, activating or deactivating a staff member must refresh all of
// them, not just the Staff Salary table itself (owner-reported 2026-11-11:
// a brand-new sales_admin didn't show up in the Assign Lead dropdown because
// only nonTechnicianStaff was being invalidated).
function invalidateStaffDerivedLists(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["profiles", "nonTechnicianStaff"] })
  qc.invalidateQueries({ queryKey: ["lead_assignees"] }) // Assign Lead dialog (Leads list, My Day, dashboard)
  qc.invalidateQueries({ queryKey: ["referrals", "activeReferrers"] }) // Referred-by technician/staff picker
  qc.invalidateQueries({ queryKey: ["tasks", "assignableProfiles"] }) // Task assignment picker
  qc.invalidateQueries({ queryKey: ["tasks", "people"] }) // Task/huddle name lookups
  qc.invalidateQueries({ queryKey: ["leadAssign"] }) // round-robin receiver count
}

export function useSetStaffActive() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ profileId, isActive }: { profileId: string; isActive: boolean }) => hr.setStaffActive(profileId, isActive),
    onSuccess: () => invalidateStaffDerivedLists(qc),
  })
}

export function useCreateStaff() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: hr.CreateStaffInput) => hr.createStaff(input),
    onSuccess: () => invalidateStaffDerivedLists(qc),
  })
}

export function useResetStaffPassword() {
  return useMutation({ mutationFn: ({ profileId, password }: { profileId: string; password?: string }) => hr.resetStaffPassword(profileId, password) })
}

export function useSetStaffRoleKey() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ profileId, staffRoleKey }: { profileId: string; staffRoleKey: string | null }) => hr.setStaffRoleKey(profileId, staffRoleKey),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["profiles", "nonTechnicianStaff"] }),
  })
}

// ── Salary ─────────────────────────────────────────────────────────────────

export function useSalaries(orgId: string | undefined, period: string) {
  return useQuery({
    queryKey: ["salaries", "list", orgId, period],
    queryFn: () => hr.listSalaries(orgId!, period),
    enabled: !!orgId && !!period,
  })
}

export function useComputeSalary() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orgId, technicianId, period }: { orgId: string; technicianId: string; period: string }) =>
      hr.computeSalary(orgId, technicianId, period),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["salaries"] }),
  })
}

// Incentive audit, Findings H-01/H-03 — replaces the plain useCreateExpense()
// call SalaryTab/StaffSalaryTab used to make for category='salary' rows. Both
// `salaries` (locked_at) and the salary-spend report depend on this, so both
// query keys are invalidated on success.
export function useLogSalaryToAccounts() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof hr.logSalaryToAccounts>[0]) => hr.logSalaryToAccounts(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["salaries"] })
      qc.invalidateQueries({ queryKey: ["reports", "salaryByStaff"] })
      qc.invalidateQueries({ queryKey: ["accounts"] })
      qc.invalidateQueries({ queryKey: ["reports", "pnl"] })
      qc.invalidateQueries({ queryKey: ["reports", "expensesList"] })
      qc.invalidateQueries({ queryKey: ["reports", "expensesYoY"] })
    },
  })
}

export function useReopenSalaryPosting() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ salaryId, reason }: { salaryId: string; reason: string }) => hr.reopenSalaryPosting(salaryId, reason),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["salaries"] })
      qc.invalidateQueries({ queryKey: ["reports", "salaryByStaff"] })
      qc.invalidateQueries({ queryKey: ["accounts"] })
      qc.invalidateQueries({ queryKey: ["reports", "pnl"] })
      qc.invalidateQueries({ queryKey: ["reports", "expensesList"] })
      qc.invalidateQueries({ queryKey: ["reports", "expensesYoY"] })
    },
  })
}

// ── Incentives ─────────────────────────────────────────────────────────────

export function useIncentivesEarned(orgId: string | undefined, period: string) {
  return useQuery({
    queryKey: ["incentives_earned", "list", orgId, period],
    queryFn: () => hr.listIncentivesEarned(orgId!, period),
    enabled: !!orgId && !!period,
  })
}

export function useComputeIncentives() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orgId, period }: { orgId: string; period: string }) => hr.computeIncentives(orgId, period),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["incentives_earned"] }),
  })
}

// ── Rewards ────────────────────────────────────────────────────────────────

export function useRewardCandidates(orgId: string | undefined, period: string) {
  return useQuery({
    queryKey: ["rewards", "candidates", orgId, period],
    queryFn: () => hr.getRewardCandidates(orgId!, period),
    enabled: !!orgId && !!period,
  })
}

export function useRewards(orgId: string | undefined, period: string) {
  return useQuery({
    queryKey: ["rewards", "list", orgId, period],
    queryFn: () => hr.listRewards(orgId!, period),
    enabled: !!orgId && !!period,
  })
}

export function useLogReward() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: LogRewardInput) => hr.logReward(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rewards"] }),
  })
}

// ── Installation-ticket credits ────────────────────────────────────────────

export function useInstallationCredits(orgId: string | undefined, status?: hr.InstallationCreditRow["status"]) {
  return useQuery({
    queryKey: ["installation_credits", "list", orgId, status ?? "all"],
    queryFn: () => hr.listInstallationCredits(orgId!, status),
    enabled: !!orgId,
  })
}

export function useApproveInstallationCredit() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (creditId: string) => hr.approveInstallationCredit(creditId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["installation_credits"] }),
  })
}

export function useVoidInstallationCredit() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ creditId, reason }: { creditId: string; reason: string }) => hr.voidInstallationCredit(creditId, reason),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["installation_credits"] })
      qc.invalidateQueries({ queryKey: ["incentives_earned"] })
    },
  })
}

export function useSetTicketInstallationCharge() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ ticketId, amount }: { ticketId: string; amount: number | null }) => hr.setTicketInstallationCharge(ticketId, amount),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["service_tickets"] }),
  })
}
