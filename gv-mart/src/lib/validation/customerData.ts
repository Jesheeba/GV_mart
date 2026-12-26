import { z } from "zod"

/**
 * Customer Data form inputs (build-docs/features/customer-data-form.md). Limits mirror the DB checks of migration
 * 20270227100000, so the form stops a bad value before the RPC refuses it. Messages are i18n keys.
 */

/** Section 4 readings: blank = not measured. NaN (an emptied number box) also counts as blank. */
const reading = (max: number) =>
  z
    .preprocess((v) => (typeof v === "number" && Number.isNaN(v) ? undefined : v), z.number().optional())
    .transform((v) => v ?? null)
    .refine((v) => v == null || (v >= 0 && v <= max), { message: "customers.data.tests.errors.range" })

export const ODOURS = ["none", "mild", "strong"] as const

export const waterTestSchema = (todayIst: string) =>
  z
    .object({
      testedOn: z
        .string()
        .min(1, "customers.data.tests.errors.dateRequired")
        .refine((d) => d >= "2000-01-01" && d <= todayIst, { message: "customers.data.tests.errors.dateRange" }),
      tdsPpm: reading(50000),
      ph: reading(14),
      odour: z.union([z.enum(ODOURS), z.literal("")]).transform((v) => (v === "" ? null : v)),
      turbidityNtu: reading(4000),
      calciumPpm: reading(10000),
      magnesiumPpm: reading(10000),
      totalHardnessPpm: reading(10000),
      hasReport: z.boolean(),
    })
    .refine(
      (v) =>
        v.hasReport ||
        [v.tdsPpm, v.ph, v.odour, v.turbidityNtu, v.calciumPpm, v.magnesiumPpm, v.totalHardnessPpm].some((x) => x != null),
      { message: "customers.data.tests.errors.empty", path: ["tdsPpm"] }
    )

export type WaterTestFormInput = z.input<ReturnType<typeof waterTestSchema>>

/** Section 3 "needs it" details; null = fine, else the i18n key of the first problem. */
export function productNeedError(v: { budget: number | null; expectedDate: string | null; savedDate: string | null }, todayIst: string): string | null {
  if (v.budget != null && (Number.isNaN(v.budget) || v.budget < 0 || v.budget > 100000000)) return "customers.data.products.errors.budget"
  if (v.expectedDate && v.expectedDate !== v.savedDate && v.expectedDate < todayIst) return "customers.data.products.errors.datePast"
  return null
}

/**
 * Section 5 answer (customer interest); null = fine, else the i18n key of the first problem. The reason is mandatory for
 * Yes and No; Yes needs a date that is not in the past (a saved date may stay). The DB (save_customer_interest) checks the same.
 */
export function interestError(
  v: { wants: boolean | null; reason: string; budget: number | null; expectedDate: string | null; savedDate: string | null },
  todayIst: string
): string | null {
  if (v.wants === null) return "customers.data.interest.errors.answer"
  const reason = v.reason.trim()
  if (reason.length < 3) return "customers.data.interest.errors.reason"
  if (reason.length > 500) return "customers.data.interest.errors.reasonLong"
  if (v.budget != null && (Number.isNaN(v.budget) || v.budget < 0 || v.budget > 100000000)) return "customers.data.products.errors.budget"
  if (!v.wants) return null
  if (!v.expectedDate) return "customers.data.interest.errors.date"
  if (v.expectedDate !== v.savedDate && v.expectedDate < todayIst) return "customers.data.products.errors.datePast"
  return null
}

/** Unit purchase date: 1990 .. today. */
export function purchaseDateError(date: string | null, todayIst: string): string | null {
  if (!date) return null
  return date < "1990-01-01" || date > todayIst ? "customers.data.products.errors.purchaseDate" : null
}

/** Staff first paid-service due (purchase date unknown): today to 2 years ahead (DB: save_customer_unit). */
export function firstServiceDueError(date: string | null, todayIst: string): string | null {
  if (!date) return null
  const max = new Date(`${todayIst}T00:00:00Z`)
  max.setUTCDate(max.getUTCDate() + 730)
  return date < todayIst || date > max.toISOString().slice(0, 10) ? "customers.data.products.errors.firstServiceDue" : null
}

/** Settings → required profile fields (DB: settings_customer_required_fields_chk). Order = display order. */
export const CUSTOMER_REQUIRED_FIELD_KEYS = [
  "mobile",
  "area",
  "location",
  "family_size",
  "property_type",
  "ownership",
  "drinking_water_source",
  "external_water_source",
  "water_problems",
  "products",
  "water_test",
] as const
export type CustomerRequiredField = (typeof CUSTOMER_REQUIRED_FIELD_KEYS)[number]

/** The settings form's checkbox group: one ticked box arrives as a string, none as false — both become a list. */
export const customerRequiredFieldsSchema = z.preprocess(
  (v) => (v === false || v == null ? [] : Array.isArray(v) ? v : [v]),
  z.array(z.enum(CUSTOMER_REQUIRED_FIELD_KEYS))
)

export const DEFAULT_CUSTOMER_REQUIRED_FIELDS: CustomerRequiredField[] = [
  "mobile",
  "area",
  "family_size",
  "property_type",
  "ownership",
  "drinking_water_source",
  "water_problems",
  "products",
]
