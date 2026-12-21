import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

/**
 * Customer Data form (build-docs/features/customer-data-form.md, 20270227100000_customer_data_form.sql).
 * The RPC rules (roles, org, ranges, sale units, task close, Incomplete Profile) are tested in SQL (rehearsal, 97 checks).
 * These tests pin the app side: what each save sends, the report upload path and its failure handling, the form
 * validation that mirrors the DB checks, and that every option shown has a label in both languages.
 */
const calls: { kind: string; method: string; args: unknown[] }[] = []
let rpcResult: { data: unknown; error: unknown } = { data: null, error: null }
let uploadResult: { error: unknown } = { error: null }

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      calls.push({ kind: "rpc", method: name, args: [args] })
      return Promise.resolve(rpcResult)
    },
    storage: {
      from: (bucket: string) => ({
        upload: (path: string, _file: unknown, opts: unknown) => {
          calls.push({ kind: `storage:${bucket}`, method: "upload", args: [path, opts] })
          return Promise.resolve(uploadResult)
        },
      }),
    },
  },
}))

import {
  addWaterTest,
  latestReading,
  reportFileError,
  saveHousehold,
  saveProductAnswer,
  variantOptions,
  type CustomerData,
  type WaterTest,
} from "@/services/customerData"
import {
  CUSTOMER_REQUIRED_FIELD_KEYS,
  DEFAULT_CUSTOMER_REQUIRED_FIELDS,
  customerRequiredFieldsSchema,
  productNeedError,
  purchaseDateError,
  waterTestSchema,
} from "@/lib/validation/customerData"
import { ADDRESS_TYPES, WATER_SOURCES } from "@/lib/validation/customer"

const TODAY = "2026-12-21"
const rpc = (name: string) => calls.filter((c) => c.kind === "rpc" && c.method === name).map((c) => c.args[0] as Record<string, unknown>)
const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)

beforeEach(() => {
  calls.length = 0
  rpcResult = { data: null, error: null }
  uploadResult = { error: null }
})

describe("AC2 household: what is sent", () => {
  it("sends the other-source text only when the source is 'other'", async () => {
    await saveHousehold({ customerId: "c", familySize: 4, waterSource: "borewater", waterSourceOther: "lorry", externalWaterSource: "both_mixed", addressType: "apartment", ownership: "rental" })
    expect(rpc("save_customer_household")[0]).toEqual({
      p_customer_id: "c",
      p_family_size: 4,
      p_water_source: "borewater",
      p_water_source_other: null,
      p_external_water_source: "both_mixed",
      p_address_type: "apartment",
      p_ownership: "rental",
    })
    await saveHousehold({ customerId: "c", familySize: null, waterSource: "other", waterSourceOther: "Lorry", externalWaterSource: null, addressType: null, ownership: null })
    expect(rpc("save_customer_household")[1].p_water_source_other).toBe("Lorry")
  })

  it("throws the server error (e.g. no address) instead of silently succeeding", async () => {
    rpcResult = { data: null, error: new Error("customer data: add an address first") }
    await expect(
      saveHousehold({ customerId: "c", familySize: null, waterSource: null, waterSourceOther: null, externalWaterSource: null, addressType: "residential", ownership: null })
    ).rejects.toThrow("add an address first")
  })
})

describe("AC4 products: answers and variants", () => {
  it("'has it' never sends need details; 'needs it' sends them", async () => {
    await saveProductAnswer({ customerId: "c", categoryId: "k", hasIt: true, needsIt: true, budget: 9000, expectedDate: "2027-01-01", variant: "Manual", notes: "n" })
    expect(rpc("save_customer_product_answer")[0]).toMatchObject({ p_has_it: true, p_needs_it: null, p_budget: null, p_expected_date: null, p_variant: null, p_notes: "n" })
    await saveProductAnswer({ customerId: "c", categoryId: "k", hasIt: false, needsIt: true, budget: 9000, expectedDate: "2027-01-01", variant: "Manual", notes: null })
    expect(rpc("save_customer_product_answer")[1]).toMatchObject({ p_has_it: false, p_needs_it: true, p_budget: 9000, p_expected_date: "2027-01-01", p_variant: "Manual" })
    await saveProductAnswer({ customerId: "c", categoryId: "k", hasIt: false, needsIt: false, budget: 9000, expectedDate: "2027-01-01", variant: "Manual", notes: null })
    expect(rpc("save_customer_product_answer")[2]).toMatchObject({ p_needs_it: false, p_budget: null, p_expected_date: null, p_variant: null })
  })

  it("offers the spec's variants (same list as the DB) and none elsewhere", () => {
    expect(variantOptions("Commercial RO")).toEqual(["25 LPH", "50 LPH", "100 LPH", "250 LPH"])
    expect(variantOptions(" multi grade filter ")).toEqual(["Manual", "Automatic"])
    expect(variantOptions("Softener")).toEqual([])
    expect(variantOptions(undefined)).toEqual([])
  })

  it("need details: budget range and no new past date (an unchanged saved date may stay)", () => {
    expect(productNeedError({ budget: -1, expectedDate: null, savedDate: null }, TODAY)).toBe("customers.data.products.errors.budget")
    expect(productNeedError({ budget: Number.NaN, expectedDate: null, savedDate: null }, TODAY)).toBe("customers.data.products.errors.budget")
    expect(productNeedError({ budget: 5000, expectedDate: "2026-12-20", savedDate: null }, TODAY)).toBe("customers.data.products.errors.datePast")
    expect(productNeedError({ budget: 5000, expectedDate: "2026-12-20", savedDate: "2026-12-20" }, TODAY)).toBeNull()
    expect(productNeedError({ budget: null, expectedDate: TODAY, savedDate: null }, TODAY)).toBeNull()
  })

  it("unit purchase date between 1990 and today", () => {
    expect(purchaseDateError("2026-12-22", TODAY)).toBe("customers.data.products.errors.purchaseDate")
    expect(purchaseDateError("1989-12-31", TODAY)).toBe("customers.data.products.errors.purchaseDate")
    expect(purchaseDateError(TODAY, TODAY)).toBeNull()
    expect(purchaseDateError(null, TODAY)).toBeNull()
  })
})

describe("AC5 water tests", () => {
  const schema = waterTestSchema(TODAY)
  const base = { testedOn: TODAY, odour: "" as const, hasReport: false }

  it("rejects impossible values, a future date and an empty test", () => {
    expect(schema.safeParse({ ...base, ph: 15 }).success).toBe(false)
    expect(schema.safeParse({ ...base, tdsPpm: -1 }).success).toBe(false)
    expect(schema.safeParse({ ...base, testedOn: "2026-12-22", tdsPpm: 100 }).success).toBe(false)
    expect(schema.safeParse({ ...base, testedOn: "1999-12-31", tdsPpm: 100 }).success).toBe(false)
    const empty = schema.safeParse(base)
    expect(empty.success).toBe(false)
    expect(empty.error?.issues[0].message).toBe("customers.data.tests.errors.empty")
  })

  it("accepts a report-only test, and an emptied number box counts as not measured", () => {
    expect(schema.safeParse({ ...base, hasReport: true }).success).toBe(true)
    const r = schema.parse({ ...base, tdsPpm: 450, ph: Number.NaN, odour: "mild" })
    expect(r).toMatchObject({ tdsPpm: 450, ph: null, odour: "mild", calciumPpm: null })
  })

  it("uploads the report under <org>/<customer>/ before saving, and passes that path", async () => {
    const file = new File(["%PDF"], "Lab Report.PDF", { type: "application/pdf" })
    await addWaterTest({ orgId: "o1", customerId: "c1", values: { testedOn: TODAY, tdsPpm: 400, ph: null, odour: null, turbidityNtu: null, calciumPpm: null, magnesiumPpm: null, totalHardnessPpm: null }, report: file })
    const upload = calls.find((c) => c.method === "upload")!
    expect(upload.kind).toBe("storage:water-test-reports")
    expect(upload.args[0]).toMatch(/^o1\/c1\/[0-9a-f-]{36}\.pdf$/)
    expect(upload.args[1]).toEqual({ contentType: "application/pdf" })
    expect(rpc("add_customer_water_test")[0]).toMatchObject({ p_customer_id: "c1", p_tds_ppm: 400, p_report_path: upload.args[0] })
    expect(calls.findIndex((c) => c.method === "upload")).toBeLessThan(calls.findIndex((c) => c.method === "add_customer_water_test"))
  })

  it("a failed upload saves nothing; a wrong file type is refused before uploading", async () => {
    uploadResult = { error: new Error("network") }
    const values = { testedOn: TODAY, tdsPpm: 1, ph: null, odour: null, turbidityNtu: null, calciumPpm: null, magnesiumPpm: null, totalHardnessPpm: null }
    await expect(addWaterTest({ orgId: "o", customerId: "c", values, report: new File(["x"], "r.png", { type: "image/png" }) })).rejects.toThrow("network")
    expect(rpc("add_customer_water_test")).toHaveLength(0)
    calls.length = 0
    await expect(addWaterTest({ orgId: "o", customerId: "c", values, report: new File(["x"], "r.exe", { type: "application/x-msdownload" }) })).rejects.toThrow(
      "customers.data.tests.errors.reportType"
    )
    expect(calls).toHaveLength(0)
  })

  it("report file checks: type and the 10 MB limit", () => {
    expect(reportFileError({ type: "image/webp", size: 10 * 1024 * 1024 })).toBeNull()
    expect(reportFileError({ type: "image/webp", size: 10 * 1024 * 1024 + 1 })).toBe("customers.data.tests.errors.reportSize")
    expect(reportFileError({ type: "text/plain", size: 1 })).toBe("customers.data.tests.errors.reportType")
  })

  it("latest result = newest of staff test and technician reading (tie -> staff test); none -> null", () => {
    const test = { id: "t", tested_on: "2026-12-10" } as WaterTest
    const tech = { tested_on: "2026-12-15", tds_ppm: 300, ph: null, total_hardness_ppm: null }
    expect(latestReading({ tests: [test], tech_reading: tech } as Pick<CustomerData, "tests" | "tech_reading">)?.kind).toBe("technician")
    expect(latestReading({ tests: [{ ...test, tested_on: "2026-12-15" }], tech_reading: tech })?.kind).toBe("test")
    expect(latestReading({ tests: [test], tech_reading: null })?.kind).toBe("test")
    expect(latestReading({ tests: [], tech_reading: null })).toBeNull()
  })
})

describe("AC7 required profile fields setting", () => {
  it("matches the DB allow-list and default", () => {
    expect([...CUSTOMER_REQUIRED_FIELD_KEYS].sort()).toEqual(
      ["mobile", "area", "location", "family_size", "property_type", "ownership", "drinking_water_source", "external_water_source", "water_problems", "products", "water_test"].sort()
    )
    expect(DEFAULT_CUSTOMER_REQUIRED_FIELDS).toEqual(["mobile", "area", "family_size", "property_type", "ownership", "drinking_water_source", "water_problems", "products"])
  })

  it("settings form: one ticked box becomes a list, none becomes empty, unknown keys refused", () => {
    expect(customerRequiredFieldsSchema.parse("mobile")).toEqual(["mobile"])
    expect(customerRequiredFieldsSchema.parse(false)).toEqual([])
    expect(customerRequiredFieldsSchema.parse(["area", "products"])).toEqual(["area", "products"])
    expect(customerRequiredFieldsSchema.safeParse(["bogus"]).success).toBe(false)
  })
})

describe("every option shown has a label (en + ta)", () => {
  it.each([
    ...ADDRESS_TYPES.map((v) => `customers.form.${v}`),
    ...ADDRESS_TYPES.map((v) => `customers.filters.${v}`),
    ...ADDRESS_TYPES.map((v) => `customerApp.profile.address.${v}`),
    ...WATER_SOURCES.map((v) => `customers.detail.waterSourceOptions.${v}`),
    ...CUSTOMER_REQUIRED_FIELD_KEYS.map((v) => `settings.customerRequiredFields.${v}`),
    "customers.detail.tabs.customerData",
  ])("%s", (key) => {
    expect(typeof lookup(en, key)).toBe("string")
    expect(typeof lookup(ta, key)).toBe("string")
  })

  it("Residential is shown as Individual House", () => {
    expect(lookup(en, "customers.form.residential")).toBe("Individual House")
  })
})
