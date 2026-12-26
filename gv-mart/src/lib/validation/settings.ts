import { z } from "zod"
import { customerRequiredFieldsSchema } from "./customerData"

/**
 * Mirrors the DB CHECK constraints on `settings` (Phase 1 migration
 * 20260701091100_system.sql) so the form surfaces a friendly error before
 * the request ever reaches Postgres. Messages are i18n keys — see
 * lib/validation/customer.ts for why.
 */
/** Switched on with 0 points would silently credit nothing — require an amount whenever the toggle is on. */
export function customerReferralPointsValid(enabled: boolean, points: number): boolean {
  return !enabled || points > 0
}

export const settingsSchema = z
  .object({
    per_km_minutes: z.coerce.number().positive("settings.errors.positive"),
    geofence_radius_m: z.coerce.number().int().positive("settings.errors.positive"),
    // Group C (technician arrival geofence, 2026-09-15) — separate from
    // geofence_radius_m (office check-in): a customer's house is a much
    // looser real-world target than the office gate.
    geofence_radius_job_m: z.coerce.number().int().positive("settings.errors.positive"),
    office_lat: z.coerce.number().min(-90, "settings.errors.latRange").max(90, "settings.errors.latRange"),
    office_lng: z.coerce.number().min(-180, "settings.errors.lngRange").max(180, "settings.errors.lngRange"),
    work_start: z.string().min(1, "settings.errors.required"),
    work_end: z.string().min(1, "settings.errors.required"),
    late_cutoff: z.string().min(1, "settings.errors.required"),
    very_late_threshold_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    lunch_minutes_allowed: z.coerce.number().int().positive("settings.errors.positive"),
    lunch_minutes_red_threshold: z.coerce.number().int().positive("settings.errors.positive"),
    // Technician leave request in advance (FEATURE_TECHNICIAN_LEAVE_REQUEST.md, 20261106100000):
    // a request's leave days only stay out of the KPI if it was submitted at least this many days
    // before the leave starts.
    leave_notice_days: z.coerce.number().int().min(0, "settings.errors.nonNegative"),
    discount_tech_max: z.coerce.number().min(0).max(100, "settings.errors.percentRange"),
    discount_admin_max: z.coerce.number().min(0).max(100, "settings.errors.percentRange"),
    // old-unit exchange (2026-12-04): sales staff can give at most this % of the product bill; a master can go above
    max_exchange_percent: z.coerce.number().min(0).max(100, "settings.errors.percentRange"),
    amc_book_window_days: z.coerce.number().int().positive("settings.errors.positive"),
    // Customers "Inactive" card / customer reports (20270223100000): no invoice or completed service for this many months
    customer_inactive_months: z.coerce.number().int("settings.errors.wholeNumber").min(1, "settings.errors.inactiveMonthsRange").max(60, "settings.errors.inactiveMonthsRange"),
    // Incomplete Profile card: fields a customer must have (Customer Data form, 20270227100000).
    customer_required_fields: customerRequiredFieldsSchema,
    // Customer interest suggestions (20270316100000): hardness from this -> Scale Remover instead of Softener; TDS from this -> RO
    suggest_scale_remover_hardness_ppm: z.coerce.number().int("settings.errors.wholeNumber").min(1, "settings.errors.hardnessRange").max(10000, "settings.errors.hardnessRange"),
    suggest_ro_tds_ppm: z.coerce.number().int("settings.errors.wholeNumber").min(1, "settings.errors.tdsRange").max(50000, "settings.errors.tdsRange"),
    paid_service_due_window_days: z.coerce.number().int("settings.errors.wholeNumber").min(0, "settings.errors.paidWindowRange").max(60, "settings.errors.paidWindowRange"),
    // Customer reports (20270325100000): 3C value ranges = 4 falling thresholds (5 ranges, no gap or overlap); 4A upgrade age
    customer_value_bands: z
      .array(z.coerce.number().positive("settings.errors.bandPositive").max(1000000000, "settings.errors.bandPositive"))
      .length(4, "settings.errors.bandsOrder")
      .refine((b) => b[0] > b[1] && b[1] > b[2] && b[2] > b[3], "settings.errors.bandsOrder"),
    upgrade_eligible_years: z.coerce.number().int("settings.errors.wholeNumber").min(1, "settings.errors.upgradeYearsRange").max(30, "settings.errors.upgradeYearsRange"),
    referral_point_value: z.coerce.number().min(50, "settings.errors.referralMin"),
    review_link_min_stars: z.coerce.number().min(1).max(5, "settings.errors.starsRange"),
    google_review_url: z.string().trim().url("settings.errors.urlInvalid").optional().or(z.literal("")),
    // Technician KPI review-claim flagging (2026-09-22) — a signal for admins
    // to manually check a technician whose review-claim rate looks
    // implausible, not a hardcoded cutoff. See technician_kpi_summary in
    // 20260922120000_technician_kpi_review_attribution.sql.
    review_flag_threshold_percent: z.coerce.number().min(0).max(100, "settings.errors.percentRange"),
    review_flag_min_visits: z.coerce.number().int().positive("settings.errors.positive"),
    default_min_stock: z.coerce.number().int().min(0, "settings.errors.nonNegative"),
    gst_rate: z.coerce.number().min(0).max(100, "settings.errors.percentRange"),
    prices_include_gst: z.boolean(),
    sla_hours_very_urgent: z.coerce.number().positive("settings.errors.positive"),
    sla_hours_urgent: z.coerce.number().positive("settings.errors.positive"),
    sla_hours_normal: z.coerce.number().positive("settings.errors.positive"),
    default_duration_paid_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    default_duration_warranty_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    default_duration_amc_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    default_duration_installation_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    narrow_window_threshold_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    // Rework (20270102100100, master-only by settings RLS). Empty = not set: no penalty, and each
    // finished rework is flagged to the master (owner Q4).
    rework_window_days: z.coerce.number().int().min(1, "settings.errors.positive").max(3650, "settings.errors.reworkWindowRange"),
    rework_penalty_free_count: z
      .union([z.literal(""), z.coerce.number().int().min(0, "settings.errors.nonNegative")])
      .transform((v) => (v === "" ? null : v))
      .nullable(),
    rework_penalty_amount: z
      .union([z.literal(""), z.coerce.number().min(0, "settings.errors.nonNegative")])
      .transform((v) => (v === "" ? null : v))
      .nullable(),
    po_approval_threshold: z.coerce.number().min(0, "settings.errors.nonNegative"),
    po_requires_approval: z.boolean(),
    technicians_own_stock_only: z.boolean(),
    // Delivery hand-over D5 (20270315100000): Rs per delivery-only job; 0 = off. Same 0..100000 range as the DB check.
    delivery_job_pay: z.coerce.number().min(0, "settings.errors.nonNegative").max(100000, "settings.errors.deliveryPayMax"),
    po_quote_timeout_hours: z.coerce.number().positive("settings.errors.positive"),
    // Supplier Monthly RFQ pipeline (2026-09-01). Empty string = feature
    // off (stored as null) — coerced to null rather than 0, which would be
    // an invalid day-of-month and read as misconfiguration instead of "off".
    po_quote_day_of_month: z
      .union([z.literal(""), z.coerce.number().int().min(1).max(31, "settings.errors.dayOfMonthRange")])
      .transform((v) => (v === "" ? null : v))
      .nullable(),
    // GV.md 1.2: "admin also sets a review time and a new-enquiry time allowance."
    review_time_allowance_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    enquiry_time_allowance_minutes: z.coerce.number().int().positive("settings.errors.positive"),
    // P5 (20261108110000) — previously hard-coded constants: OVERRUN_BUFFER_MINUTES in src/lib/job-overrun.ts,
    // and the 24h window inside report_ops_resolution.
    job_overrun_buffer_minutes: z.coerce.number().int().min(0, "settings.errors.nonNegative"),
    ops_resolution_sla_hours: z.coerce.number().int().positive("settings.errors.positive"),
    // Product Enquiry rebuild (2026-08-04) Phase 2 — EMI is purely
    // illustrative display config (see 20260804100000_product_enquiry_
    // config.sql), not a real financing product: tenures held as a
    // comma-separated string in the form, transformed to a number[] for
    // the jsonb column on submit.
    emi_enabled: z.boolean(),
    review_incentives_enabled: z.boolean(),
    // Referral sources (20261228100000): points a customer earns when someone they referred pays their first invoice.
    customer_referral_points_enabled: z.boolean(),
    customer_referral_points: z.coerce.number().int("settings.errors.wholeNumber").min(0, "settings.errors.nonNegative").max(100000, "settings.errors.customerReferralPointsMax"),
    emi_tenure_months: z
      .string()
      .transform((s) =>
        s
          .split(",")
          .map((x) => Number(x.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      ),
    emi_disclaimer: z.string().optional().or(z.literal("")),
  })
  .refine((v) => v.lunch_minutes_red_threshold > v.lunch_minutes_allowed, {
    message: "settings.errors.lunchRedAfterAllowed",
    path: ["lunch_minutes_red_threshold"],
  })
  .refine((v) => v.late_cutoff >= v.work_start, {
    message: "settings.errors.lateCutoffBeforeWorkStart",
    path: ["late_cutoff"],
  })
  .refine((v) => customerReferralPointsValid(v.customer_referral_points_enabled, v.customer_referral_points), {
    message: "settings.errors.customerReferralPointsNeeded",
    path: ["customer_referral_points"],
  })
  .refine((v) => v.discount_admin_max >= v.discount_tech_max, {
    message: "settings.errors.adminMaxAboveTech",
    path: ["discount_admin_max"],
  })

/** Pre-coercion shape (what the form fields hold — react-hook-form's generic). */
export type SettingsFormInput = z.input<typeof settingsSchema>
/** Post-coercion shape (what gets submitted to the API). */
export type SettingsOutput = z.output<typeof settingsSchema>
