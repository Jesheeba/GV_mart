import { supabase } from "@/lib/supabase"
import { fetchAllPages } from "@/lib/fetchAllPages"
import { computeAllowedDurationMinutes, sumItemStandardMinutes } from "@/lib/job-allowance"
import type { DayJobInput, DayVisitInput, RouteTrailPoint } from "@/lib/routeColor"
import { getIstNow, istDayStartIso, istDayEndIso } from "@/lib/ist"
import type { Database, Enums, Tables, TablesInsert } from "@/types/database"
import type { DateRange } from "./reports"
import { addressLine } from "@/lib/address"
import { productSearchLabel } from "@/lib/productSearch"
import { stockItemKey, stockItemNames, type StockItemName } from "./inventory"

// New file — the admin-side counterpart to src/services/technician.ts
// (owned by the mobile technician app, not touched here). Phase 10 scope:
// ADM-14 List, ADM-15 Live Map, ADM-16 Attendance, ADM-17 Spare Handover.
//
// `technicians.zone` / `technicians.is_active` (migration
// 20260702200000_technicians_admin_schema.sql) and the
// create_spare_handover/admin_sign_spare_handover RPCs (migration
// 20260702200100_technicians_admin_functions.sql) all post-date
// src/types/database.ts, which this file must not edit (integrator-owned,
// regenerated centrally — see src/services/service.ts's SettingsWithSla for
// the established precedent of extending a stale generated row type locally
// instead). RPC names aren't in a literal union that can be widened the
// same way, so those few calls go through a minimally-scoped `as never`
// cast on just the method argument, not on the whole client.
//
// Technician Lifecycle Management, Phase 1/2 — address/city/state/pincode
// (migration 20260730140000_technician_profile_fields.sql) widened the same
// way, and the new admin-create-technician Edge Function (holds the
// service_role key server-side — see that function's own file header for
// why account creation can't happen straight from this browser client)
// covers create/reset_password/delete.
export type TechnicianRow = Tables<"technicians"> & {
  zone: string | null
  is_active: boolean
  address: string | null
  city: string | null
  state: string | null
  pincode: string | null
  // Item 1 (2026-09-21) — see 20260921100000_technician_documents.sql; widened
  // locally the same way as address/city/state/pincode above.
  aadhar_document_path: string | null
  driving_licence_document_path: string | null
}
// Requirement 2/11 — `check_out_at` (migration 20260716120000_attendance_checkout.sql)
// post-dates the last database.ts regen too; widened locally the same way
// as TechnicianRow above rather than editing that shared file.
export type AttendanceRow = Tables<"attendance"> & { check_out_at: string | null }
export type TechnicianLocationRow = Tables<"technician_locations">
export type SpareHandoverRow = Tables<"spare_handovers">
export type SpareHandoverItemRow = Tables<"spare_handover_items">

/** Shared with TechnicianDetailPage.tsx's edit panel and TechniciansListPage.tsx's
 * create form — matches products.category's brand_category enum vocabulary
 * exactly (the assignment engine's required_skill match, see Phase 1 of
 * GV_Mart_Technician_Assignment_Logic_Change.md). */
export const TECHNICIAN_SKILL_OPTIONS = ["ro", "ac", "inverter", "battery"] as const

/** Cast helper for RPC names added after the last `database.ts` regen. */
function rpc(name: string, args: Record<string, unknown>) {
  return supabase.rpc(name as never, args as never)
}

// ── ADM-14: Technicians list ──────────────────────────────────────────────

export type TechnicianListItem = TechnicianRow & {
  profiles: { full_name: string; phone: string | null; photo_url: string | null } | null
  /** Job count / revenue within `range` (see listTechnicians below) —
   *  defaults to "today" when no range is passed, preserving the original
   *  "today's" meaning for callers that don't opt into period filtering
   *  (TechnicianDetailPage.tsx's fixed "Today" KPI badges). */
  periodJobCount: number
  periodRevenue: number
  avgRating: number | null
  /** F3: today's open break (kind + start), null when working */
  openBreak: { kind: string; started_at: string } | null
}

/**
 * v2.2 constraint (see build report "known limitation"): provisioning a new
 * technician needs a Supabase Auth user + `profiles` row, which requires
 * the service_role key. This app only ships the anon key to the browser, so
 * "Add Technician" cannot create brand-new auth users here — this list (and
 * updateTechnician below) only ever operate on existing seeded
 * technician/profile rows.
 *
 * Owner request 2026-07-29: `range` is optional and additive — omitting it
 * reproduces exactly the original "today only" behavior (TechnicianDetailPage
 * and TechniciansSpareHandoverPage don't pass one); TechniciansListPage.tsx's
 * KPI row passes the dashboard-style PeriodFilter's selected range instead.
 */
export async function listTechnicians(orgId: string, range?: DateRange): Promise<TechnicianListItem[]> {
  const { data: technicians, error } = await supabase
    .from("technicians")
    .select("*, profiles(full_name, phone, photo_url)")
    .eq("org_id", orgId)
    .order("created_at")
  if (error) throw error
  const rows = (technicians ?? []) as unknown as (TechnicianRow & {
    profiles: { full_name: string; phone: string | null; photo_url: string | null } | null
  })[]
  if (rows.length === 0) return []

  let rangeStartIso: string
  let rangeEndIso: string
  if (range) {
    // new Date("…T00:00:00") (no zone) is LOCAL time; toISOString() makes it an
    // absolute instant. Sending the bare string instead lets Postgres read it as
    // UTC, shifting the window 5.5h late in IST.
    rangeStartIso = istDayStartIso(range.from)
    rangeEndIso = istDayEndIso(range.to)
  } else {
    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)
    rangeStartIso = todayStart.toISOString()
    rangeEndIso = new Date().toISOString()
  }

  const [visits, ratings, attendanceRes, breaksRes] = await Promise.all([
    // paged (audit 2026-12-01): a month/all-time range can exceed max_rows = 1000 and undercount jobs/revenue
    fetchAllPages((from, to) =>
      supabase
        .from("service_visits")
        .select("technician_id, service_charge, timer_end")
        .eq("org_id", orgId)
        .gte("timer_end", rangeStartIso)
        .lte("timer_end", rangeEndIso)
        .order("id")
        .range(from, to)
    ),
    // Every rating ever: paged, or max_rows = 1000 silently skews the average.
    fetchAllPages((from, to) =>
      supabase
        .from("ratings")
        .select("stars, service_visits!inner(technician_id, org_id)")
        .eq("service_visits.org_id", orgId)
        .order("id")
        .range(from, to)
    ),
    // technicians.is_on_duty is a stored column nothing in the live app
    // ever sets true (see 20260731200000_fix_create_sale_installation_gate.sql,
    // which fixed the assignment engine's OWN use of it the same way) — the
    // real "is this technician on duty right now" answer is "checked in
    // today, not checked out yet", same gate the assignment engine uses.
    // date must be IST "today" (see src/lib/ist.ts), not the device's own
    // UTC date, or this reads as yesterday/tomorrow's attendance near
    // midnight IST.
    supabase
      .from("attendance")
      .select("technician_id")
      .eq("org_id", orgId)
      .eq("date", getIstNow().date)
      .not("check_in_at", "is", null)
      .is("check_out_at", null),
    supabase
      .from("technician_breaks")
      .select("technician_id, kind, started_at")
      .eq("org_id", orgId)
      .is("ended_at", null)
      .gte("started_at", istDayStartIso(getIstNow().date)),
  ])
  if (attendanceRes.error) throw attendanceRes.error
  const onDutyTechIds = new Set((attendanceRes.data ?? []).map((a) => a.technician_id))

  const jobCountByTech = new Map<string, number>()
  const revenueByTech = new Map<string, number>()
  for (const v of visits) {
    jobCountByTech.set(v.technician_id, (jobCountByTech.get(v.technician_id) ?? 0) + 1)
    revenueByTech.set(v.technician_id, (revenueByTech.get(v.technician_id) ?? 0) + (v.service_charge ?? 0))
  }

  const ratingSumByTech = new Map<string, number>()
  const ratingCountByTech = new Map<string, number>()
  for (const r of ratings as unknown as { stars: number; service_visits: { technician_id: string } }[]) {
    const techId = r.service_visits.technician_id
    ratingSumByTech.set(techId, (ratingSumByTech.get(techId) ?? 0) + r.stars)
    ratingCountByTech.set(techId, (ratingCountByTech.get(techId) ?? 0) + 1)
  }

  if (breaksRes.error) throw breaksRes.error
  const openBreakByTech = new Map((breaksRes.data ?? []).map((b) => [b.technician_id, { kind: b.kind, started_at: b.started_at }]))

  return rows.map((t) => {
    const count = ratingCountByTech.get(t.id) ?? 0
    return {
      ...t,
      is_on_duty: onDutyTechIds.has(t.id),
      periodJobCount: jobCountByTech.get(t.id) ?? 0,
      periodRevenue: revenueByTech.get(t.id) ?? 0,
      avgRating: count > 0 ? Math.round(((ratingSumByTech.get(t.id) ?? 0) / count) * 10) / 10 : null,
      openBreak: openBreakByTech.get(t.id) ?? null,
    }
  })
}

export async function updateTechnician(
  id: string,
  patch: {
    zone?: string | null
    skills?: string[]
    is_active?: boolean
    /** F6: master-only (DB guard) */
    is_test?: boolean
    is_on_duty?: boolean
    daily_capacity_minutes?: number
    tier_id?: string | null
    address?: string | null
    city?: string | null
    state?: string | null
    pincode?: string | null
    aadhar_document_path?: string | null
    driving_licence_document_path?: string | null
  }
) {
  const { data, error } = await supabase
    .from("technicians")
    .update(patch as never)
    .eq("id", id)
    .select()
    .single()
  if (error) throw error
  return data
}

/** Phone/photo live on `profiles`, not `technicians` — a separate update
 * against the profile row `technicians.profile_id` points at. Full name is
 * intentionally not editable here (kept immutable post-creation, matching
 * how no other role's name is editable in this app either). */
export async function updateTechnicianProfile(profileId: string, patch: { phone?: string | null; photo_url?: string | null }) {
  const { error } = await supabase.from("profiles").update(patch).eq("id", profileId)
  if (error) throw error
}

// ── Create technician (real account, via admin-create-technician Edge Fn) ──
// The piece the old flow was missing: a brand-new Supabase Auth login needs
// the service_role key, which this browser app never ships. The Edge
// Function holds that key server-side instead (see its own file header) —
// this is a thin invoke wrapper, same shape as maps.ts's geocode calls.

export type CreateTechnicianInput = {
  fullName: string
  phone: string
  email: string
  designation: string
  address: string
  /** Typed password, or omitted to have the server generate one. */
  password?: string
  city?: string | null
  state?: string | null
  pincode?: string | null
  skills?: string[]
  zone?: string | null
  dailyCapacityMinutes?: number
  photoUrl?: string | null
  aadharDocumentPath?: string | null
  drivingLicenceDocumentPath?: string | null
}
export type CreateTechnicianResult = { technicianId: string; profileId: string; generated: boolean; password?: string }

async function invokeAdminCreateTechnician<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("admin-create-technician", { body })
  if (error) {
    // supabase-js buries the Edge Function's own JSON error body in
    // error.context — surface it if present so the admin sees the real
    // reason (e.g. "email already registered") instead of a generic
    // "non-2xx status code" message.
    const context = (error as { context?: Response }).context
    if (context) {
      try {
        const body = await context.clone().json()
        if (body?.error) throw new Error(body.error)
      } catch {
        // fall through to the generic error below
      }
    }
    throw error
  }
  return data as T
}

export async function createTechnicianAccount(input: CreateTechnicianInput): Promise<CreateTechnicianResult> {
  return invokeAdminCreateTechnician<CreateTechnicianResult>({ action: "create", ...input })
}

export async function resetTechnicianPassword(technicianId: string, password?: string): Promise<{ generated: boolean; password?: string }> {
  return invokeAdminCreateTechnician<{ generated: boolean; password?: string }>({ action: "reset_password", technicianId, password })
}

export async function deleteTechnicianAccount(technicianId: string): Promise<void> {
  await invokeAdminCreateTechnician<{ success: true }>({ action: "delete", technicianId })
}

// ── Add technician (link an existing login) ───────────────────────────────
// Kept as a secondary path for the edge case of a login created outside this
// app (e.g. directly via the Supabase dashboard) that isn't a technician
// yet — createTechnicianAccount above is the primary flow now.

export type EligibleProfile = { id: string; full_name: string; phone: string | null }

export async function listEligibleTechnicianProfiles(orgId: string): Promise<EligibleProfile[]> {
  const [profilesRes, techniciansRes] = await Promise.all([
    supabase.from("profiles").select("id, full_name, phone").eq("org_id", orgId).eq("role", "technician"),
    supabase.from("technicians").select("profile_id").eq("org_id", orgId),
  ])
  if (profilesRes.error) throw profilesRes.error
  if (techniciansRes.error) throw techniciansRes.error
  const linked = new Set((techniciansRes.data ?? []).map((t) => t.profile_id))
  return (profilesRes.data ?? []).filter((p) => !linked.has(p.id))
}

export async function createTechnician(orgId: string, profileId: string): Promise<TechnicianRow> {
  const { data, error } = await supabase
    .from("technicians")
    .insert({ org_id: orgId, profile_id: profileId } as never)
    .select()
    .single()
  if (error) throw error
  return data as unknown as TechnicianRow
}

// ── Technician detail page ────────────────────────────────────────────────

export type TechnicianCurrentJob = {
  appointmentId: string
  ticketId: string
  status: string
  mode: string
  scheduledAt: string | null
  customerName: string | null
  customerMobile: string | null
  area: string | null
  productName: string | null
  complaintName: string | null
}

/** A technician can hold at most one open appointment at a time (enforced by assign_ticket_technician's conflict check), so this is unambiguously "their current/next job." */
export async function getTechnicianCurrentJob(technicianId: string): Promise<TechnicianCurrentJob | null> {
  const { data, error } = await supabase
    .from("appointments")
    .select(
      "id, ticket_id, status, mode, scheduled_at, service_tickets(name_of_complaint, customers(name, mobile), addresses(area), products(name))"
    )
    .eq("technician_id", technicianId)
    .in("status", ["scheduled", "in_progress"])
    .order("scheduled_at", { ascending: true, nullsFirst: true })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  const row = data as unknown as {
    id: string
    ticket_id: string
    status: string
    mode: string
    scheduled_at: string | null
    service_tickets: {
      name_of_complaint: string | null
      customers: { name: string; mobile: string } | null
      addresses: { area: string | null } | null
      products: { name: string } | null
    } | null
  }
  return {
    appointmentId: row.id,
    ticketId: row.ticket_id,
    status: row.status,
    mode: row.mode,
    scheduledAt: row.scheduled_at,
    customerName: row.service_tickets?.customers?.name ?? null,
    customerMobile: row.service_tickets?.customers?.mobile ?? null,
    area: row.service_tickets?.addresses?.area ?? null,
    productName: row.service_tickets?.products?.name ?? null,
    complaintName: row.service_tickets?.name_of_complaint ?? null,
  }
}

export async function getTechnicianAttendanceHistory(technicianId: string, limit = 30): Promise<AttendanceRow[]> {
  const { data, error } = await supabase
    .from("attendance")
    .select("*")
    .eq("technician_id", technicianId)
    .order("date", { ascending: false })
    .limit(limit)
  if (error) throw error
  // Requirement 7 — same check_out_at widening as the AttendanceRow type
  // above; `select("*")` already returns the real column at runtime once the
  // migration lands, the generated type just doesn't know about it yet.
  return (data ?? []) as unknown as AttendanceRow[]
}

/** Calendar view (TechnicianDetailPage's Attendance tab) — one month's rows
 * at a time, keyed by `date` on the client. `date` is a plain `date` column
 * (no timezone), so plain "YYYY-MM-DD" string bounds are exact — no Date
 * math/timezone drift risk, matching the range-query convention already
 * used in reports.ts (`.gte("date", ...).lte("date", ...)`). */
export async function getTechnicianAttendanceForMonth(technicianId: string, year: number, month: number): Promise<AttendanceRow[]> {
  const pad = (n: number) => String(n).padStart(2, "0")
  const from = `${year}-${pad(month + 1)}-01`
  const lastDay = new Date(year, month + 1, 0).getDate()
  const to = `${year}-${pad(month + 1)}-${pad(lastDay)}`

  const { data, error } = await supabase
    .from("attendance")
    .select("*")
    .eq("technician_id", technicianId)
    .gte("date", from)
    .lte("date", to)
  if (error) throw error
  return (data ?? []) as unknown as AttendanceRow[]
}

/** One calendar day's job/rating detail (clicking a day in the Attendance
 * calendar) — service_visits has no plain `date` column, only `created_at`
 * (timestamptz), so the range is a local-midnight-to-local-midnight bound on
 * that column, same shape as the dayStart/dayEnd range queries already used
 * in technician.ts. A visit's rating is 1:1 (ratings.visit_id unique). */
export type TechnicianVisitForDate = {
  id: string
  timer_start: string | null
  timer_end: string | null
  service_tickets: { name_of_complaint: string | null; type: string } | null
  ratings: { stars: number; review: string | null } | null
}

export async function getTechnicianVisitsForDate(technicianId: string, dateStr: string): Promise<TechnicianVisitForDate[]> {
  const dayStart = new Date(istDayStartIso(dateStr))
  const dayEnd = new Date(istDayEndIso(dateStr))

  const { data, error } = await supabase
    .from("service_visits")
    .select("id, timer_start, timer_end, service_tickets(name_of_complaint, type), ratings(stars, review)")
    .eq("technician_id", technicianId)
    .gte("created_at", dayStart.toISOString())
    .lte("created_at", dayEnd.toISOString())
    .order("created_at", { ascending: true })
  if (error) throw error
  return (data ?? []) as unknown as TechnicianVisitForDate[]
}

export type TechnicianRewardItem = Tables<"rewards">

export async function listTechnicianRewards(technicianId: string, limit = 20): Promise<TechnicianRewardItem[]> {
  const { data, error } = await supabase
    .from("rewards")
    .select("*")
    .eq("winner_id", technicianId)
    .order("given_at", { ascending: false })
    .limit(limit)
  if (error) throw error
  return data ?? []
}

// ── Technician KPI section (2026-09-22) ────────────────────────────────────
// Lifetime-to-date, same horizon as the Referrals/Rewards tabs above.
// avg_call_value only counts visits whose ticket's invoice is fully paid
// (partial/due excluded entirely, per the 2026-09-22 design decision);
// total_reviews only counts photo-verified claims; flagged uses the
// admin-tunable settings.review_flag_threshold_percent/min_visits — see
// 20260922120000_technician_kpi_review_attribution.sql for the full query.
export type TechnicianKpiSummary = {
  avg_call_value: number | null
  total_referrals: number
  total_reviews: number
  // Installation Tracking + Incentive (2026-09-25) — lifetime count, same
  // horizon as total_referrals/total_reviews. See technician_kpi_summary in
  // 20260925112000_technician_kpi_installations.sql.
  total_installations: number
  completed_visit_count: number
  review_claim_rate_percent: number
  flagged: boolean
}

export async function getTechnicianKpiSummary(orgId: string, technicianId: string): Promise<TechnicianKpiSummary | null> {
  const { data, error } = await rpc("technician_kpi_summary", { p_org_id: orgId, p_technician_id: technicianId })
  if (error) throw error
  const rows = data as unknown as TechnicianKpiSummary[]
  return rows?.[0] ?? null
}

// ── Requirement 2/11: History tab enrichment (duration + rating) ──────────
// TechnicianDetailPage's History tab previously reused service.ts's
// listTickets (customer/complaint/product/date/type/priority/status only,
// no duration or rating). This is a separate, technician-scoped query here
// rather than extending listTickets/TicketListItem directly — service.ts
// isn't owned by this pass (see file header), and the extra
// service_visits/ratings embed is only needed on this one admin screen.
// `appointments!inner(technician_id)` mirrors listTickets' client-side "any
// of its appointments belongs to this technician" filter, pushed into the
// query instead of applied after the fetch.
export type TechnicianHistoryTicket = Tables<"service_tickets"> & {
  customers: { name: string; mobile: string } | null
  products: { name: string } | null
  service_visits: {
    timer_start: string | null
    timer_end: string | null
    actual_duration_minutes: number | null
    completed_late: boolean | null
    ratings: { stars: number } | null
  }[]
}

export async function getTechnicianTicketHistory(technicianId: string): Promise<TechnicianHistoryTicket[]> {
  const { data, error } = await supabase
    .from("service_tickets")
    .select(
      "*, customers(name, mobile), products(name), appointments!inner(technician_id), service_visits(timer_start, timer_end, actual_duration_minutes, completed_late, ratings(stars))"
    )
    .eq("appointments.technician_id", technicianId)
    .order("created_at", { ascending: false })
    .limit(200)
  if (error) throw error
  return (data ?? []) as unknown as TechnicianHistoryTicket[]
}

/**
 * Picks the visit to summarize on a History row when a ticket has more than
 * one service_visits row (revisits) — the most recently *completed* one
 * (both timer_start and timer_end set), falling back to the latest visit of
 * any kind so a job that's currently in progress doesn't just show nothing.
 * Rows whose picked visit isn't actually completed render no duration/rating
 * at all (see HistoryTab in TechnicianDetailPage.tsx) — this only decides
 * *which* visit to look at, not whether to display it.
 *
 * Generic over the visit shape (only timer_start/timer_end are required) so
 * getCustomerTimeline (customers.ts) — which has no use for star ratings but
 * does need actual_duration_minutes/completed_late — can reuse this same
 * picker instead of a duplicate, with its own fields preserved on the return.
 */
export function pickHistoryVisit<T extends { timer_start: string | null; timer_end: string | null }>(visits: T[]): T | null {
  const completed = visits.filter((v) => v.timer_start && v.timer_end)
  if (completed.length > 0) return completed[completed.length - 1]
  return visits[visits.length - 1] ?? null
}

// ── ADM-15: Live tracking (map) ───────────────────────────────────────────

export type TechnicianWithLatestLocation = TechnicianRow & {
  profiles: { full_name: string; phone: string | null } | null
  latestLocation: TechnicianLocationRow | null
}

export async function listTechniciansWithLatestLocation(orgId: string): Promise<TechnicianWithLatestLocation[]> {
  const [techRes, locRes] = await Promise.all([
    supabase.from("technicians").select("*, profiles(full_name, phone)").eq("org_id", orgId).eq("is_active" as "is_on_duty", true),
    supabase
      .from("technician_locations")
      .select("*")
      .eq("org_id", orgId)
      .order("recorded_at", { ascending: false })
      .limit(500),
  ])
  if (techRes.error) throw techRes.error
  if (locRes.error) throw locRes.error

  const latestByTech = new Map<string, TechnicianLocationRow>()
  for (const loc of locRes.data ?? []) {
    if (!latestByTech.has(loc.technician_id)) latestByTech.set(loc.technician_id, loc)
  }

  const rows = (techRes.data ?? []) as unknown as (TechnicianRow & {
    profiles: { full_name: string; phone: string | null } | null
  })[]
  return rows.map((t) => ({ ...t, latestLocation: latestByTech.get(t.id) ?? null }))
}

/** Seeds the admin map's idle-detection buffer — Realtime INSERTs append to
 * this after mount, but without an initial window the map would need ~5
 * minutes of fresh events before it could flag anyone as idle. */
export async function listRecentTechnicianLocations(orgId: string, sinceIso: string): Promise<TechnicianLocationRow[]> {
  const { data, error } = await supabase
    .from("technician_locations")
    .select("*")
    .eq("org_id", orgId)
    .gte("recorded_at", sinceIso)
    .order("recorded_at", { ascending: true })
    .limit(2000)
  if (error) throw error
  return data ?? []
}

// ── A5: "Track today's movement" — full-day route trail ──────────────────
// Feeds src/lib/routeColor.ts's mergeDayLegs/buildDayLegs/classifyRouteTrail
// for the admin map's per-technician full-day coloured route. Mirrors
// services/technician.ts's own getTodaysTechnicianTrail/
// listTodaysVisitTimings (the technician-side "customer journey" view) —
// same two-source shape (a technician_locations trail + job/visit timing),
// just admin-scoped (any technician in the org, not just "me") and
// date-parameterized rather than hardcoded to "today".

/** A technician's full-day location trail, ordered ascending. */
export async function getTechnicianTrailForDate(technicianId: string, dateStr: string): Promise<RouteTrailPoint[]> {
  const dayStart = new Date(istDayStartIso(dateStr))
  const dayEnd = new Date(istDayEndIso(dateStr))
  const { data, error } = await supabase
    .from("technician_locations")
    .select("lat, lng, recorded_at")
    .eq("technician_id", technicianId)
    .gte("recorded_at", dayStart.toISOString())
    .lte("recorded_at", dayEnd.toISOString())
    .order("recorded_at", { ascending: true })
  if (error) throw error
  return (data ?? []).map((r) => ({ lat: r.lat, lng: r.lng, recordedAt: r.recorded_at }))
}

/** This technician's currently-active/upcoming jobs (no date filter — same
 * status-only scope listTodaysJobs uses in technician.ts, since a completed
 * job's appointment status has already flipped away from
 * scheduled/in_progress and won't show up here; that half of the picture
 * comes from listTechnicianVisitsForDate below instead). */
export async function listTechnicianActiveAppointments(technicianId: string): Promise<DayJobInput[]> {
  const { data, error } = await supabase
    .from("appointments")
    .select("ticket_id, scheduled_at, service_tickets(addresses(lat,lng), customers(name))")
    .eq("technician_id", technicianId)
    .in("status", ["scheduled", "in_progress"])
  if (error) throw error
  const rows = (data ?? []) as unknown as {
    ticket_id: string
    scheduled_at: string | null
    service_tickets: { addresses: { lat: number | null; lng: number | null } | null; customers: { name: string } | null } | null
  }[]
  return rows.map((r) => ({
    ticketId: r.ticket_id,
    scheduledAt: r.scheduled_at,
    lat: r.service_tickets?.addresses?.lat ?? null,
    lng: r.service_tickets?.addresses?.lng ?? null,
    customerName: r.service_tickets?.customers?.name ?? null,
  }))
}

/** This technician's actual visit timing (timer_start/timer_end) for one
 * calendar date — the completed/in-progress half of the day's legs. */
export async function listTechnicianVisitsForDate(technicianId: string, dateStr: string): Promise<DayVisitInput[]> {
  const dayStart = new Date(istDayStartIso(dateStr))
  const dayEnd = new Date(istDayEndIso(dateStr))
  const { data, error } = await supabase
    .from("service_visits")
    .select("ticket_id, timer_start, timer_end")
    .eq("technician_id", technicianId)
    .gte("created_at", dayStart.toISOString())
    .lte("created_at", dayEnd.toISOString())
  if (error) throw error
  return (data ?? []).map((v) => ({ ticketId: v.ticket_id, timerStart: v.timer_start, timerEnd: v.timer_end }))
}

// ── ETA / off-route (v2.2 §6.6) ───────────────────────────────────────────

export type TechnicianActiveJob = {
  ticketId: string
  lat: number
  lng: number
  scheduledAt: string | null
  customerName: string | null
  addressLabel: string | null
}

/** Each technician's current job-in-progress-or-next-up today, address coordinates included — the destination the live-tracking map compares live position against. */
export async function listTechniciansActiveJobs(orgId: string): Promise<Map<string, TechnicianActiveJob>> {
  const { data, error } = await supabase
    .from("appointments")
    .select("technician_id, scheduled_at, ticket_id, service_tickets!inner(addresses(lat, lng, door_no, full_address, area), customers(name))")
    .eq("org_id", orgId)
    .in("status", ["scheduled", "in_progress"])
    .not("technician_id", "is", null)
    .order("scheduled_at", { ascending: true, nullsFirst: true })
  if (error) throw error
  const rows = (data ?? []) as unknown as {
    technician_id: string
    scheduled_at: string | null
    ticket_id: string
    service_tickets: {
      addresses: { lat: number | null; lng: number | null; door_no: string | null; full_address: string | null; area: string | null } | null
      customers: { name: string } | null
    } | null
  }[]
  const byTech = new Map<string, TechnicianActiveJob>()
  for (const r of rows) {
    if (byTech.has(r.technician_id)) continue
    const addr = r.service_tickets?.addresses
    if (addr?.lat == null || addr?.lng == null) continue
    byTech.set(r.technician_id, {
      ticketId: r.ticket_id,
      lat: addr.lat,
      lng: addr.lng,
      scheduledAt: r.scheduled_at,
      customerName: r.service_tickets?.customers?.name ?? null,
      addressLabel: addressLine(addr) || null,
    })
  }
  return byTech
}

// ── Build Order A4: job-overrun detection (elapsed vs estimate) ───────────
// `service_tickets.estimated_duration_minutes` was added directly to
// database.ts alongside migration 20260724120000_job_overrun_estimate.sql.
// The join shape below still needs the same manual `as unknown as {...}[]`
// cast listTechniciansActiveJobs above uses — supabase-js can't infer nested
// relationship selects from the generated types either way.

export type TechnicianOpenVisit = {
  visitId: string
  ticketId: string
  timerStart: string | null
  timerEnd: string | null
  estimatedDurationMinutes: number | null
  // GV.md 1.2: the same admin-set-item-times + conditional-allowances figure
  // job-allowance.ts computes elsewhere — precomputed here (rather than in
  // TechniciansMapPage) so both its call sites (the live badge and the
  // admin-popup notify effect) agree. Note the review allowance can never
  // actually apply to a row from this query specifically — every row here
  // is, by definition, still OPEN (timer_end is null), and a rating can only
  // exist once the customer rates after the visit closes — see job-allowance.ts's
  // `reviewCollected` doc for why that's the literal, intended reading.
  allowedDurationMinutes: number | null
  customerName: string | null
  addressLabel: string | null
}

/** Each technician's currently-open visit (timer started, not yet ended) with its
 *  ticket's admin-set estimate — the input src/lib/job-overrun.ts#computeJobOverrun
 *  needs. Distinct from listTechniciansActiveJobs above: that one tracks travel
 *  toward the *next* destination (v2.2 §6.6 idle/off-route); this tracks time
 *  spent *inside* a job already started. */
export async function listTechniciansOpenVisits(orgId: string): Promise<Map<string, TechnicianOpenVisit>> {
  const [{ data, error }, settingsRes] = await Promise.all([
    supabase
      .from("service_visits")
      .select(
        "id, technician_id, ticket_id, timer_start, timer_end, service_tickets(estimated_duration_minutes, customers(name), addresses(door_no, full_address, area)), service_spares_used(qty, spares(standard_time_minutes)), ratings(google_review_clicked), leads(id)"
      )
      .eq("org_id", orgId)
      .not("timer_start", "is", null)
      .is("timer_end", null),
    supabase.from("settings").select("review_time_allowance_minutes, enquiry_time_allowance_minutes").eq("org_id", orgId).maybeSingle(),
  ])
  if (error) throw error
  const rows = (data ?? []) as unknown as {
    id: string
    technician_id: string
    ticket_id: string
    timer_start: string | null
    timer_end: string | null
    service_tickets: {
      estimated_duration_minutes: number | null
      customers: { name: string } | null
      addresses: { door_no: string | null; full_address: string | null; area: string | null } | null
    } | null
    service_spares_used: { qty: number; spares: { standard_time_minutes: number | null } | null }[]
    ratings: { google_review_clicked: boolean } | null
    leads: { id: string }[]
  }[]
  const settings = settingsRes.data
  const byTech = new Map<string, TechnicianOpenVisit>()
  for (const r of rows) {
    const addr = r.service_tickets?.addresses
    const allowedDurationMinutes = computeAllowedDurationMinutes({
      itemsStandardMinutesSum: sumItemStandardMinutes(
        (r.service_spares_used ?? []).map((s) => ({ qty: s.qty, standardTimeMinutes: s.spares?.standard_time_minutes }))
      ),
      ticketEstimatedDurationMinutes: r.service_tickets?.estimated_duration_minutes ?? null,
      reviewAllowanceMinutes: settings?.review_time_allowance_minutes ?? 0,
      enquiryAllowanceMinutes: settings?.enquiry_time_allowance_minutes ?? 0,
      reviewCollected: r.ratings?.google_review_clicked ?? false,
      enquiryLoggedThisVisit: (r.leads?.length ?? 0) > 0,
    })
    byTech.set(r.technician_id, {
      visitId: r.id,
      ticketId: r.ticket_id,
      timerStart: r.timer_start,
      timerEnd: r.timer_end,
      estimatedDurationMinutes: r.service_tickets?.estimated_duration_minutes ?? null,
      allowedDurationMinutes,
      customerName: r.service_tickets?.customers?.name ?? null,
      addressLabel: addressLine(addr) || null,
    })
  }
  return byTech
}

/**
 * Admin-side alert for an overrunning job (Build Order A4 "admin popup").
 * Chosen mechanism: a `notifications` row, same "reuse the existing polling
 * system" pattern as the header bell (useUnreadNotificationCount, 30s poll)
 * and refresh_operational_alerts' sla_breach/low_stock/handover_pending rows
 * (20260715300000_operational_alerts.sql) — not a new push mechanism. Unlike
 * that migration's scan-on-dashboard-load functions, detection here runs
 * entirely client-side on TechniciansMapPage (see that page's `now` tick),
 * which is already the same live-tracking screen `technician_locations`
 * belongs to — no DB trigger needed per the task's own "prefer client-side
 * unless there's a concrete reason" guidance.
 *
 * `notifications_insert_ops` (20260701091300_rls.sql) lets any ops-staff
 * client insert directly — no SECURITY DEFINER RPC required. Dedup mirrors
 * every other notification writer in this codebase: skip if a row for
 * (org_id, type, ref_id) already exists, regardless of read status, so
 * re-visiting the map page doesn't spam a fresh notification for a job
 * that's still overrunning from an earlier visit.
 */
export async function notifyJobOverrunAlert(
  orgId: string,
  visit: TechnicianOpenVisit,
  overrunByMinutes: number,
  location: { lat: number; lng: number; recordedAt: string } | null
): Promise<void> {
  const { data: existing, error: checkError } = await supabase
    .from("notifications")
    .select("id")
    .eq("org_id", orgId)
    .eq("type", "job_overrun")
    .eq("ref_id", visit.visitId)
    .limit(1)
  if (checkError) {
    console.error("Failed to check for an existing job_overrun notification:", checkError)
    return
  }
  if (existing && existing.length > 0) return

  const locationText = location
    ? ` Last known location: ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)} (as of ${new Date(location.recordedAt).toLocaleTimeString()}).`
    : " No recent location ping for this technician yet."
  const { error } = await supabase.from("notifications").insert({
    org_id: orgId,
    role: "operation_admin",
    type: "job_overrun",
    title: "Job running over its estimated time",
    body:
      `${visit.customerName ?? "Customer"}${visit.addressLabel ? ` (${visit.addressLabel})` : ""} — ` +
      `running ${Math.round(overrunByMinutes)} min over the ${visit.estimatedDurationMinutes ?? "—"} min estimate.` +
      locationText,
    ref_id: visit.visitId,
  })
  if (error) console.error("Failed to create job_overrun notification:", error)
}

// ── ADM-16: Attendance ─────────────────────────────────────────────────────

export type AttendanceListItem = AttendanceRow & {
  technicians: { id: string; profiles: { full_name: string } | null } | null
}

export async function listAttendanceForDate(orgId: string, date: string): Promise<AttendanceListItem[]> {
  const { data, error } = await supabase
    .from("attendance")
    .select("*, technicians(id, profiles(full_name))")
    .eq("org_id", orgId)
    .eq("date", date)
    .order("check_in_at")
  if (error) throw error
  return (data ?? []) as unknown as AttendanceListItem[]
}

// ── ADM-17: Spare handover ────────────────────────────────────────────────

export type SpareHandoverListItem = SpareHandoverRow & {
  technicians: { id: string; profiles: { full_name: string } | null } | null
  // Requirement 2 (2026-11-14 gap fix) — "who gave it." Aliased to disambiguate from the
  // RECEIVING technician's own profiles(full_name) embed above: both are FKs into
  // `profiles`, so PostgREST needs the explicit FK name to pick the right one.
  given_by_profile: { full_name: string } | null
  spare_handover_items: (SpareHandoverItemRow & { item: StockItemName | null })[]
}

export async function listSpareHandovers(orgId: string): Promise<SpareHandoverListItem[]> {
  const { data, error } = await supabase
    .from("spare_handovers")
    .select("*, technicians(id, profiles(full_name)), given_by_profile:profiles!spare_handovers_given_by_fkey(full_name), spare_handover_items(*)")
    .eq("org_id", orgId)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(100)
  if (error) throw error
  const rows = (data ?? []) as unknown as (Omit<SpareHandoverListItem, "spare_handover_items"> & { spare_handover_items: SpareHandoverItemRow[] })[]
  const names = await stockItemNames(rows.flatMap((h) => h.spare_handover_items))
  return rows.map((h) => ({ ...h, spare_handover_items: h.spare_handover_items.map((i) => ({ ...i, item: names.get(stockItemKey(i)) ?? null })) }))
}

export type HandoverItemType = "spare" | "product" | "gift"
export type HandoverItemOption = { id: string; name: string; warehouseQty: number }

/** Active products, spares and gifts with their warehouse count, for the hand-over item picker (D4: any item). */
export async function listHandoverItemOptions(orgId: string): Promise<Record<HandoverItemType, HandoverItemOption[]>> {
  const [products, spares, gifts, stock] = await Promise.all([
    supabase.from("products").select("id, name, brands(name), models(name)").eq("org_id", orgId).eq("is_active", true).order("name"),
    supabase.from("spares").select("id, name, sku").eq("org_id", orgId).eq("is_active", true).order("name"),
    supabase.from("gifts").select("id, name").eq("org_id", orgId).eq("is_active", true).order("name"),
    supabase.from("inventory").select("item_type, item_id, stock_qty").eq("org_id", orgId).eq("location", "warehouse"),
  ])
  for (const res of [products, spares, gifts, stock]) if (res.error) throw res.error
  const qty = new Map((stock.data ?? []).map((r) => [stockItemKey(r), r.stock_qty]))
  const opt = (item_type: HandoverItemType, id: string, name: string) => ({ id, name, warehouseQty: qty.get(stockItemKey({ item_type, item_id: id })) ?? 0 })
  return {
    product: (products.data ?? []).map((p) => opt("product", p.id, productSearchLabel(p))),
    spare: (spares.data ?? []).map((s) => opt("spare", s.id, s.sku ? `${s.name} (${s.sku})` : s.name)),
    gift: (gifts.data ?? []).map((g) => opt("gift", g.id, g.name)),
  }
}

export type CreateSpareHandoverInput = {
  orgId: string
  technicianId: string
  date: string
  items: { itemType: HandoverItemType; itemId: string; qty: number }[]
  adminSignUrl: string
}

export async function createSpareHandover(input: CreateSpareHandoverInput) {
  const { data, error } = await rpc("create_spare_handover", {
    p_org_id: input.orgId,
    p_technician_id: input.technicianId,
    p_date: input.date,
    p_items: input.items.map((i) => ({ item_type: i.itemType, item_id: i.itemId, qty: i.qty })),
    p_admin_sign_url: input.adminSignUrl,
  })
  if (error) throw error
  return data as string
}

export async function cancelSpareHandover(handoverId: string) {
  const { error } = await rpc("cancel_spare_handover", { p_handover_id: handoverId })
  if (error) throw error
}

export async function adminSignSpareHandover(handoverId: string, adminSignUrl: string) {
  const { error } = await rpc("admin_sign_spare_handover", {
    p_handover_id: handoverId,
    p_admin_sign_url: adminSignUrl,
  })
  if (error) throw error
}

/** Technician stock 1.4: ops staff close a line the technician accepted short (moves no stock). */
export async function resolveHandoverDispute(input: { itemId: string; note: string }) {
  const { error } = await rpc("resolve_handover_dispute", { p_item_id: input.itemId, p_note: input.note })
  if (error) throw error
}

export type HandoverSuggestion = Database["public"]["Functions"]["suggest_handover_qty"]["Returns"][number]

/** Technician stock 1.5: per active spare, his last-30-days use minus what he holds (> 0 only), biggest first. */
export async function suggestHandoverQty(technicianId: string): Promise<HandoverSuggestion[]> {
  const { data, error } = await supabase.rpc("suggest_handover_qty", { p_technician_id: technicianId })
  if (error) throw error
  return data ?? []
}

/**
 * Adds the suggested spares to the hand-over draft: lines the office already filled stay as they are (a spare already
 * on the form keeps its typed qty), blank lines go, each other suggestion becomes an editable spare line.
 */
export function mergeSuggestedLines<L extends { itemType: string; itemId: string; qty: number }>(
  lines: L[],
  suggestions: Pick<HandoverSuggestion, "spare_id" | "suggested_qty">[]
): { lines: (L | { itemType: "spare"; itemId: string; qty: number })[]; added: number } {
  const filled = lines.filter((l) => l.itemId)
  const onForm = new Set(filled.filter((l) => l.itemType === "spare").map((l) => l.itemId))
  const extra = suggestions
    .filter((s) => s.suggested_qty > 0 && !onForm.has(s.spare_id))
    .map((s) => ({ itemType: "spare" as const, itemId: s.spare_id, qty: s.suggested_qty }))
  return { lines: [...filled, ...extra], added: extra.length }
}

/** A line accepted short and not closed yet (closed lines keep their figures but are no longer flagged). */
export const isOpenDifference = (i: Pick<SpareHandoverItemRow, "received_qty" | "qty_given" | "resolved_at">) =>
  i.received_qty != null && i.received_qty < i.qty_given && !i.resolved_at

// Server refusals (create / cancel / admin sign / dispute close) -> plain i18n keys; the raw text has function names and ids.
const HANDOVER_ERRORS: readonly [string, string][] = [
  ["already closed", "technicians.spares.disputeErrors.alreadyClosed"],
  ["no difference to close", "technicians.spares.disputeErrors.noDifference"],
  ["a note is required", "technicians.spares.disputeErrors.noteRequired"],
  ["note is too long", "technicians.spares.disputeErrors.noteTooLong"],
  ["can see suggestions", "technicians.spares.suggest.notAllowed"],
  ["only master or operation_admin", "technicians.spares.disputeErrors.notAllowed"],
  ["older hand-over moved the full quantity", "technicians.spares.disputeErrors.legacyFullMove"],
  ["hand-over line", "technicians.spares.disputeErrors.notFound"],
  ["signature is required", "technicians.spares.errors.signRequired"],
  ["only spares", "technicians.spares.errors.sparesOnly"],
  ["not an active", "technicians.spares.errors.itemInactive"],
  ["technician not found", "technicians.spares.errors.technicianNotFound"],
  ["already accepted", "technicians.spares.errors.alreadyAccepted"],
  ["already signed", "technicians.spares.errors.notWaiting"],
  ["is already", "technicians.spares.errors.notWaiting"],
  ["not found", "technicians.spares.errors.notWaiting"],
]
export function handoverErrorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message : ""
  return HANDOVER_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "technicians.spares.errors.saveFailed"
}

export type SpareHandoverItemInsert = TablesInsert<"spare_handover_items">

// ── Group 5 (2026-09-21): technician van stock, returns, manager visibility ──
// technician_stock_levels/spare_returns/spare_return_items post-date
// src/types/database.ts's last real codegen (Docker/`supabase gen types` is
// unavailable on this machine — see 20260921110000_technician_van_stock_
// schema.sql's header), but were hand-added there as full Row/Insert/Update
// stubs (same approach 20260915170000's technician_arrival_blocks used),
// so plain `.from("technician_stock_levels")` etc. below type-check without
// the `as never` widening technicians.zone/is_active needed at the top of
// this file for columns added the same way to an *existing* typed table.

export type TechnicianStockLevelRow = Tables<"technician_stock_levels">
export type SpareReturnRow = Tables<"spare_returns">
export type SpareReturnItemRow = Tables<"spare_return_items">

export type TechnicianStockLevelItem = TechnicianStockLevelRow & {
  technicians: { id: string; profiles: { full_name: string } | null } | null
  spares: { name: string; sku: string | null; min_stock: number | null } | null
}

/** Every technician's current van balance, org-wide — the "who holds what"
 * view (Group 5). Also looks up the warehouse `inventory` row for the same
 * spare for its `min_stock`, reused as the low-stock threshold so a
 * technician's van balance is flagged "low" by the same yardstick
 * InventoryPage already uses for warehouse stock (`stock_qty <= min_stock`,
 * `stock_qty > 0`) — no separate per-technician threshold config invented. */
export async function listAllTechnicianStock(orgId: string): Promise<TechnicianStockLevelItem[]> {
  const { data, error } = await supabase
    .from("technician_stock_levels")
    .select("*, technicians(id, profiles(full_name))")
    .eq("org_id", orgId)
    .gt("stock_qty", 0)
    .order("stock_qty")
  if (error) throw error
  const rows = (data ?? []) as unknown as (TechnicianStockLevelRow & { technicians: TechnicianStockLevelItem["technicians"] })[]

  // Hand-overs carry any item type since technician stock 1.1, so names come from products / spares / gifts.
  const [names, { data: warehouseRows, error: whError }] = await Promise.all([
    stockItemNames(rows),
    supabase.from("inventory").select("item_type, item_id, min_stock").eq("org_id", orgId).eq("location", "warehouse"),
  ])
  if (whError) throw whError
  const minStockByItem = new Map((warehouseRows ?? []).map((r) => [stockItemKey(r), r.min_stock]))

  return rows.map((row) => {
    const info = names.get(stockItemKey(row))
    return { ...row, spares: info ? { ...info, min_stock: minStockByItem.get(stockItemKey(row)) ?? null } : null }
  })
}

/** One technician's current holdings, any item type (technician stock 1.3) — feeds the direct-entry Return form. */
export async function listTechnicianStock(orgId: string, technicianId: string): Promise<TechnicianStockLevelItem[]> {
  const { data, error } = await supabase
    .from("technician_stock_levels")
    .select("*, technicians(id, profiles(full_name))")
    .eq("org_id", orgId)
    .eq("technician_id", technicianId)
    .gt("stock_qty", 0)
    .order("updated_at", { ascending: false })
  if (error) throw error
  const rows = (data ?? []) as unknown as (TechnicianStockLevelRow & { technicians: TechnicianStockLevelItem["technicians"] })[]
  const names = await stockItemNames(rows)
  return rows.map((row) => {
    const info = names.get(stockItemKey(row))
    return { ...row, spares: info ? { ...info, min_stock: null } : null }
  })
}

export type SpareReturnListItem = SpareReturnRow & {
  technicians: { id: string; profiles: { full_name: string } | null } | null
  spare_return_items: (SpareReturnItemRow & { item: StockItemName | null })[]
}

// Return line columns without photo_url (a damage photo is an inline image, up to 3 MB each).
const RETURN_ITEM_COLUMNS = "id,org_id,return_id,spare_id,item_type,item_id,qty_returned,reason,note,qty_received,created_at"

/** Every open request (any age, with its damage photo: the office judges it before receiving) plus the 100 newest
 * returns of any status for the history (no photos), newest first. Open requests are fetched on their own so an old
 * one never drops off the list while it still holds the technician's stock back. */
export async function listSpareReturns(orgId: string): Promise<SpareReturnListItem[]> {
  const query = (itemColumns: string) =>
    supabase
      .from("spare_returns")
      .select(`*, technicians(id, profiles(full_name)), spare_return_items(${itemColumns})`)
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
  const [open, recent] = await Promise.all([query(`${RETURN_ITEM_COLUMNS},photo_url`).eq("status", "requested"), query(RETURN_ITEM_COLUMNS).limit(100)])
  if (open.error) throw open.error
  if (recent.error) throw recent.error
  type Row = Omit<SpareReturnListItem, "spare_return_items"> & { spare_return_items: (Omit<SpareReturnItemRow, "photo_url"> & { photo_url?: string | null })[] }
  const byId = new Map<string, Row>()
  for (const r of (recent.data ?? []) as unknown as Row[]) byId.set(r.id, r)
  for (const r of (open.data ?? []) as unknown as Row[]) byId.set(r.id, r) // the open copy carries the photos
  const rows = [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
  const names = await stockItemNames(rows.flatMap((r) => r.spare_return_items))
  return rows.map((r) => ({
    ...r,
    spare_return_items: r.spare_return_items.map((i) => ({ ...i, photo_url: i.photo_url ?? null, item: names.get(stockItemKey(i)) ?? null })),
  }))
}

export type ReturnReason = "unused" | "damaged"

export type CreateSpareReturnInput = {
  orgId: string
  technicianId: string
  date: string
  items: { itemType: HandoverItemType; itemId: string; qty: number; reason: ReturnReason; note: string | null }[]
}

/** Staff direct entry: stock moves at once (no technician request). */
export async function createSpareReturn(input: CreateSpareReturnInput) {
  const { data, error } = await rpc("create_spare_return", {
    p_org_id: input.orgId,
    p_technician_id: input.technicianId,
    p_date: input.date,
    p_items: input.items.map((i) => ({ item_type: i.itemType, item_id: i.itemId, qty: i.qty, reason: i.reason, note: i.note })),
  })
  if (error) throw error
  return data as string
}

/** Office receives a technician's request: per line what actually came back (0..asked). */
export async function receiveSpareReturn(input: { returnId: string; staffSignUrl: string; lines: { lineId: string; qtyReceived: number }[] }) {
  const { error } = await rpc("receive_spare_return", {
    p_return_id: input.returnId,
    p_staff_sign_url: input.staffSignUrl,
    p_lines: input.lines.map((l) => ({ item_id: l.lineId, qty_received: l.qtyReceived })),
  })
  if (error) throw error
}

export async function rejectSpareReturn(input: { returnId: string; reason: string }) {
  const { error } = await rpc("reject_spare_return", { p_return_id: input.returnId, p_reason: input.reason })
  if (error) throw error
}

// Server refusals for returns -> plain i18n keys.
const RETURN_ERRORS: readonly [string, string][] = [
  ["signature is required", "technicians.spares.errors.signRequired"],
  ["cannot return", "technicians.spares.returnErrors.overHeld"],
  ["holds only", "technicians.spares.returnErrors.heldChanged"],
  ["needs a photo or a note", "technicians.spares.returnErrors.damagedNote"],
  ["listed twice", "technicians.spares.returnErrors.duplicate"],
  ["reason is required", "technicians.spares.returnErrors.rejectReason"],
  ["reject the request instead", "technicians.spares.returnErrors.nothingReceived"],
  ["was rejected", "technicians.spares.returnErrors.notWaiting"],
  ["already received", "technicians.spares.returnErrors.notWaiting"],
  // "receive_spare_return: return <id> not found" only; create_spare_return's "technician not found" is its own case.
  ["_spare_return: return ", "technicians.spares.returnErrors.notWaiting"],
  ["technician not found", "technicians.spares.errors.technicianNotFound"],
  ["must be drawn in the app", "technicians.spares.errors.signRequired"],
  ["is not a product, spare or gift", "technicians.spares.errors.itemInactive"],
]
export function returnErrorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message : ""
  return RETURN_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "technicians.spares.errors.saveFailed"
}

/** Daily handover/return log (Group 5) — the two flows merged into one
 * chronological feed, tagged by kind so the UI can render either row shape.
 * Deliberately combines two already-fetched lists client-side rather than a
 * new RPC/view: both lists are already capped at 100 most-recent rows and
 * already fetched for their own tabs, so there's no extra round-trip. */
export type StockLogEntry =
  | { kind: "handover"; id: string; date: string; technicianName: string; givenByName: string | null; disputed: boolean; items: { name: string; qty: number }[] }
  | { kind: "return"; id: string; date: string; technicianName: string; givenByName: null; disputed: false; items: { name: string; qty: number }[] }

export function buildStockLog(handovers: SpareHandoverListItem[], returns: SpareReturnListItem[]): StockLogEntry[] {
  // Only an accepted hand-over moved stock (step 1.1: stock moves on accept); pending and cancelled ones are left out.
  const handoverEntries: StockLogEntry[] = handovers.filter((h) => h.status === "confirmed").map((h) => ({
    kind: "handover",
    id: h.id,
    date: h.date,
    technicianName: h.technicians?.profiles?.full_name ?? "—",
    // Requirement 2 (2026-11-14 gap fix): who gave it, and whether the technician flagged
    // any line's received quantity as different from what this row says was given.
    givenByName: h.given_by_profile?.full_name ?? null,
    disputed: h.spare_handover_items.some(isOpenDifference),
    items: h.spare_handover_items.map((i) => ({ name: i.item?.name ?? "?", qty: i.received_qty ?? i.qty_given })),
  }))
  // Only a received return moved stock; requested / rejected ones are left out.
  const returnEntries: StockLogEntry[] = returns.filter((r) => r.status === "received").map((r) => ({
    kind: "return",
    id: r.id,
    date: r.date,
    technicianName: r.technicians?.profiles?.full_name ?? "—",
    givenByName: null,
    disputed: false,
    items: r.spare_return_items.flatMap((i) => ((i.qty_received ?? i.qty_returned) > 0 ? [{ name: i.item?.name ?? "?", qty: i.qty_received ?? i.qty_returned }] : [])),
  }))
  return [...handoverEntries, ...returnEntries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}

// ── Requirement 7 (2026-11-14 gap fix): full per-technician ledger ─────────────────────────
// technician_spare_ledger (new VIEW, 20261114100000_spare_handover_completion_gaps.sql) adds
// the "used" figure the Log table above never had — handed-over and returned were already
// visible in some form, used never was. security_invoker + no RLS of its own: visibility is
// entirely inherited from inventory_movements' staff-only policy, so this is naturally
// staff-only without any extra filtering here.
export type TechnicianSpareLedgerRow = {
  org_id: string
  technician_id: string
  profile_id: string | null
  technician_name: string | null
  spare_id: string
  spare_name: string | null
  spare_sku: string | null
  qty_handed_over: number
  qty_used: number
  /** Unused + damaged (handed over - used - returned = balance). */
  qty_returned: number
  balance: number
  /** Technician stock 1.4: the view covers every item type; spare_id / spare_name hold the item's id / name. */
  item_type: Enums<"item_type">
  /** Part of qty_returned that was damaged and written off (D3). */
  qty_damaged: number
}

export async function listTechnicianSpareLedger(orgId: string): Promise<TechnicianSpareLedgerRow[]> {
  const { data, error } = await supabase
    .from("technician_spare_ledger")
    .select("*")
    .eq("org_id", orgId)
    .order("technician_name")
    .order("spare_name")
  if (error) throw error
  return data ?? []
}

// ── Phase 1 assignment-engine data: technician_availability ───────────────
// Turns on real per-technician working/leave + shift data for the
// assignment engine (see GV_Mart_Technician_Assignment_Logic_Change.md
// Phase 1) — no assignment-logic behavior change in this pass, this just
// makes the rows editable from TechnicianDetailPage's Availability tab.

export type TechnicianAvailabilityRow = Tables<"technician_availability">

/** "Upcoming" = today onward, local calendar date (the column is a plain
 * `date`, no timezone) — same local-date-string convention already used by
 * TechnicianDetailPage's Attendance tab (`todayStr` there). */
export async function listTechnicianAvailability(technicianId: string): Promise<TechnicianAvailabilityRow[]> {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

  const { data, error } = await supabase
    .from("technician_availability")
    .select("*")
    .eq("technician_id", technicianId)
    .gte("date", todayStr)
    .order("date", { ascending: true })
  if (error) throw error
  return data ?? []
}

/** technician_availability has a unique(technician_id, date) constraint —
 * upsert on that pair so re-submitting the same date edits it in place
 * instead of erroring. */
export async function upsertTechnicianAvailability(
  input: TablesInsert<"technician_availability">
): Promise<TechnicianAvailabilityRow> {
  const { data, error } = await supabase
    .from("technician_availability")
    .upsert(input, { onConflict: "technician_id,date" })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteTechnicianAvailability(id: string): Promise<void> {
  const { error } = await supabase.from("technician_availability").delete().eq("id", id)
  if (error) throw error
}
