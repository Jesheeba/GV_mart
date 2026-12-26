import { supabase } from "@/lib/supabase"
import type { Enums } from "@/types/database"

/**
 * Customer Data tab (build-docs/features/customer-data-form.md). Every read and write goes through the SECURITY DEFINER
 * RPCs of migration 20270227100000, which check the role (master / operation_admin / sales_admin) and the org.
 */

export type WaterSourceValue = Enums<"water_source_type">
export type UnitSource = "lifecycle" | "sale" | "staff"
export type PurchasedFrom = "gv_mart" | "other_shop" | "online"
export type Odour = "none" | "mild" | "strong"

export type CustomerData = {
  household: {
    family_size: number | null
    water_source: WaterSourceValue | null
    water_source_other: string | null
    external_water_source: WaterSourceValue | null
    address_id: string | null
    address_type: Enums<"address_type"> | null
    ownership: Enums<"ownership_type"> | null
  }
  problems: { reviewed_at: string | null; selected: string[]; earlier_notes: string[] }
  problem_master: { id: string; name: string; kind: "problem" | "want"; is_active: boolean; category_ids: string[] }[]
  categories: { id: string; name: string; is_active: boolean }[]
  answers: {
    category_id: string
    has_it: boolean
    needs_it: boolean | null
    budget: number | null
    expected_date: string | null
    variant: string | null
    notes: string | null
    answered_at: string
  }[]
  units: {
    id: string
    category_id: string | null
    product_id: string | null
    product_name: string | null
    brand_model: string | null
    variant: string | null
    purchase_date: string | null
    purchased_from: PurchasedFrom | null
    want_service: boolean | null
    source: UnitSource
    unit_no: number | null
    invoice_no: string | null
  }[]
  tests: WaterTest[]
  tech_reading: { tested_on: string; tds_ppm: number | null; ph: number | null; total_hardness_ppm: number | null } | null
  test_request: { task_id: string; due_date: string | null } | null
  google_review: { requested_at: string | null; requested_by_name: string | null }
  can_create_problem: boolean
  can_create_category: boolean
}

export type WaterTest = {
  id: string
  tested_on: string
  tds_ppm: number | null
  ph: number | null
  odour: Odour | null
  turbidity_ntu: number | null
  calcium_ppm: number | null
  magnesium_ppm: number | null
  total_hardness_ppm: number | null
  report_path: string | null
  entered_by_name: string | null
  created_at: string
}

/** Variants offered per category name; the DB (_cdf_variant_ok) enforces the same list. */
export function variantOptions(categoryName: string | undefined): readonly string[] {
  switch (categoryName?.trim().toLowerCase()) {
    case "commercial ro":
      return ["25 LPH", "50 LPH", "100 LPH", "250 LPH"]
    case "multi grade filter":
      return ["Manual", "Automatic"]
    default:
      return []
  }
}

/** The newest reading: a staff-entered test or a technician's visit reading (ties go to the staff test). */
export function latestReading(data: Pick<CustomerData, "tests" | "tech_reading">):
  | { kind: "test"; test: WaterTest }
  | { kind: "technician"; reading: NonNullable<CustomerData["tech_reading"]> }
  | null {
  const test = data.tests[0]
  const tech = data.tech_reading
  if (test && (!tech || test.tested_on >= tech.tested_on)) return { kind: "test", test }
  return tech ? { kind: "technician", reading: tech } : null
}

export const REPORT_BUCKET = "water-test-reports"
export const REPORT_MAX_BYTES = 10 * 1024 * 1024
export const REPORT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const

/** i18n key of what is wrong with a report file, or null when it can be uploaded. */
export function reportFileError(file: Pick<File, "size" | "type">): string | null {
  if (!(REPORT_TYPES as readonly string[]).includes(file.type)) return "customers.data.tests.errors.reportType"
  if (file.size > REPORT_MAX_BYTES) return "customers.data.tests.errors.reportSize"
  return null
}

export async function getCustomerData(customerId: string): Promise<CustomerData> {
  const { data, error } = await supabase.rpc("get_customer_data", { p_customer_id: customerId })
  if (error) throw error
  return data as unknown as CustomerData
}

export async function saveHousehold(args: {
  customerId: string
  familySize: number | null
  waterSource: WaterSourceValue | null
  waterSourceOther: string | null
  externalWaterSource: WaterSourceValue | null
  addressType: Enums<"address_type"> | null
  ownership: Enums<"ownership_type"> | null
}) {
  const { error } = await supabase.rpc("save_customer_household", {
    p_customer_id: args.customerId,
    p_family_size: args.familySize,
    p_water_source: args.waterSource,
    p_water_source_other: args.waterSource === "other" ? args.waterSourceOther : null,
    p_external_water_source: args.externalWaterSource,
    p_address_type: args.addressType,
    p_ownership: args.ownership,
  })
  if (error) throw error
}

export async function setWaterProblems(customerId: string, problemIds: string[]) {
  const { error } = await supabase.rpc("set_customer_water_problems", { p_customer_id: customerId, p_problem_ids: problemIds })
  if (error) throw error
}

export async function createWaterProblem(args: { name: string; kind: "problem" | "want"; categoryIds: string[] }) {
  const { data, error } = await supabase.rpc("create_water_problem", { p_name: args.name, p_kind: args.kind, p_category_ids: args.categoryIds })
  if (error) throw error
  return data as string
}

export async function saveProductAnswer(args: {
  customerId: string
  categoryId: string
  hasIt: boolean
  needsIt: boolean | null
  budget: number | null
  expectedDate: string | null
  variant: string | null
  notes: string | null
}) {
  const needs = !args.hasIt && args.needsIt === true
  const { error } = await supabase.rpc("save_customer_product_answer", {
    p_customer_id: args.customerId,
    p_category_id: args.categoryId,
    p_has_it: args.hasIt,
    p_needs_it: args.hasIt ? null : args.needsIt,
    p_budget: needs ? args.budget : null,
    p_expected_date: needs ? args.expectedDate : null,
    p_variant: needs ? args.variant : null,
    p_notes: args.notes,
  })
  if (error) throw error
}

export async function saveUnit(args: {
  customerId: string
  unitId: string | null
  categoryId: string
  brandModel: string | null
  variant: string | null
  purchaseDate: string | null
  purchasedFrom: PurchasedFrom | null
  wantService: boolean | null
  /** Only kept by the server for want = Yes with no purchase date (paid-service-schedule.md). */
  firstServiceDue?: string | null
}) {
  const { data, error } = await supabase.rpc("save_customer_unit", {
    p_customer_id: args.customerId,
    p_unit_id: args.unitId,
    p_category_id: args.categoryId,
    p_brand_model: args.brandModel,
    p_variant: args.variant,
    p_purchase_date: args.purchaseDate,
    p_purchased_from: args.purchasedFrom,
    p_want_service: args.wantService,
    p_first_service_due: args.wantService === true && !args.purchaseDate ? (args.firstServiceDue ?? null) : null,
  })
  if (error) throw error
  return data as string
}

export async function removeUnit(unitId: string) {
  const { error } = await supabase.rpc("remove_customer_unit", { p_unit_id: unitId })
  if (error) throw error
}

export type WaterTestInput = {
  testedOn: string
  tdsPpm: number | null
  ph: number | null
  odour: Odour | null
  turbidityNtu: number | null
  calciumPpm: number | null
  magnesiumPpm: number | null
  totalHardnessPpm: number | null
}

/** Uploads the report (if any) under <org>/<customer>/, then saves the test. A failed upload saves nothing. */
export async function addWaterTest(args: { orgId: string; customerId: string; values: WaterTestInput; report: File | null }) {
  let reportPath: string | null = null
  if (args.report) {
    const fileError = reportFileError(args.report)
    if (fileError) throw new Error(fileError)
    const ext = args.report.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin"
    reportPath = `${args.orgId}/${args.customerId}/${crypto.randomUUID()}.${ext}`
    const { error: uploadError } = await supabase.storage.from(REPORT_BUCKET).upload(reportPath, args.report, { contentType: args.report.type })
    if (uploadError) throw uploadError
  }
  const v = args.values
  const { data, error } = await supabase.rpc("add_customer_water_test", {
    p_customer_id: args.customerId,
    p_tested_on: v.testedOn,
    p_tds_ppm: v.tdsPpm,
    p_ph: v.ph,
    p_odour: v.odour,
    p_turbidity_ntu: v.turbidityNtu,
    p_calcium_ppm: v.calciumPpm,
    p_magnesium_ppm: v.magnesiumPpm,
    p_total_hardness_ppm: v.totalHardnessPpm,
    p_report_path: reportPath,
  })
  if (error) throw error
  return data as string
}

/** Short-lived link to open a stored report. */
export async function getReportUrl(path: string) {
  const { data, error } = await supabase.storage.from(REPORT_BUCKET).createSignedUrl(path, 300)
  if (error) throw error
  return data.signedUrl
}

export async function requestWaterTest(customerId: string) {
  const { data, error } = await supabase.rpc("request_customer_water_test", { p_customer_id: customerId })
  if (error) throw error
  return data as string
}

export async function setGoogleReviewRequested(customerId: string, requested: boolean) {
  const { error } = await supabase.rpc("set_google_review_requested", { p_customer_id: customerId, p_requested: requested })
  if (error) throw error
}
