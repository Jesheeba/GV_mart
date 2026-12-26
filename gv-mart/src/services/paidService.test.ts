import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

/**
 * Paid service schedule (build-docs/features/paid-service-schedule.md, 20270317100000_paid_service_schedule.sql).
 * The schedule rules (AC7, AC8, AC9, completion, AMC / warranty cover, want service, interval, card window, access) are
 * tested in SQL (rehearsal). These tests pin the app side: what the unit save sends, the first-due check that mirrors
 * the DB range, the due-date tone, the card key, and that every new label exists in both languages.
 */
const calls: { method: string; args: Record<string, unknown> }[] = []
let rpcResult: { data: unknown; error: unknown } = { data: null, error: null }

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ method: name, args })
      return Promise.resolve(rpcResult)
    },
  },
}))

import { saveUnit } from "@/services/customerData"
import { dueTone, getCustomerPaidService, type PaidServiceStatus } from "@/services/paidService"
import { firstServiceDueError } from "@/lib/validation/customerData"
import { settingsSchema } from "@/lib/validation/settings"
import { CUSTOMER_CARDS } from "@/services/customers"

const TODAY = "2026-12-26"
const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)
const unit = { customerId: "c1", unitId: null, categoryId: "cat", brandModel: null, variant: null, purchasedFrom: null }

beforeEach(() => {
  calls.length = 0
  rpcResult = { data: "u1", error: null }
})

describe("rule 2: staff first due when the purchase date is unknown", () => {
  it("sends the first due for want = Yes with no purchase date", async () => {
    await saveUnit({ ...unit, purchaseDate: null, wantService: true, firstServiceDue: "2027-01-05" })
    expect(calls[0].method).toBe("save_customer_unit")
    expect(calls[0].args.p_first_service_due).toBe("2027-01-05")
  })

  it("never sends it when there is a purchase date, or want is No / unanswered", async () => {
    await saveUnit({ ...unit, purchaseDate: "2026-10-10", wantService: true, firstServiceDue: "2027-01-05" })
    await saveUnit({ ...unit, purchaseDate: null, wantService: false, firstServiceDue: "2027-01-05" })
    await saveUnit({ ...unit, purchaseDate: null, wantService: null, firstServiceDue: "2027-01-05" })
    expect(calls.map((c) => c.args.p_first_service_due)).toEqual([null, null, null])
  })

  it("range mirrors the DB: today to 2 years ahead", () => {
    expect(firstServiceDueError(TODAY, TODAY)).toBeNull()
    expect(firstServiceDueError("2028-12-25", TODAY)).toBeNull()
    expect(firstServiceDueError("2028-12-26", TODAY)).toBe("customers.data.products.errors.firstServiceDue")
    expect(firstServiceDueError("2026-12-25", TODAY)).toBe("customers.data.products.errors.firstServiceDue")
    expect(firstServiceDueError(null, TODAY)).toBeNull()
  })
})

describe("card 8 window: overdue, due soon, later", () => {
  it("overdue before today, soon up to today + window, later after it", () => {
    expect(dueTone("2026-12-25", TODAY, 7)).toBe("overdue")
    expect(dueTone(TODAY, TODAY, 7)).toBe("soon")
    expect(dueTone("2027-01-02", TODAY, 7)).toBe("soon")
    expect(dueTone("2027-01-03", TODAY, 7)).toBe("later")
    expect(dueTone("2026-12-27", TODAY, 0)).toBe("later")
  })

  it("settings window accepts 0 to 60 days only", () => {
    const field = settingsSchema.shape.paid_service_due_window_days
    expect(field.safeParse(0).success).toBe(true)
    expect(field.safeParse(60).success).toBe(true)
    expect(field.safeParse(61).success).toBe(false)
    expect(field.safeParse(-1).success).toBe(false)
    expect(field.safeParse(2.5).success).toBe(false)
  })
})

describe("AC1 / AC2: the Paid Service Due card", () => {
  it("paidServiceDue is a card key with a label in en and ta", () => {
    expect(CUSTOMER_CARDS).toContain("paidServiceDue")
    expect(lookup(en, "customers.filters.paidServiceDue")).toBeTruthy()
    expect(lookup(ta, "customers.filters.paidServiceDue")).toBeTruthy()
  })
})

describe("customer's paid service read", () => {
  it("calls get_customer_paid_service and returns its payload", async () => {
    rpcResult = { data: { window_days: 7, units: [] }, error: null }
    await expect(getCustomerPaidService("c9")).resolves.toEqual({ window_days: 7, units: [] })
    expect(calls[0]).toEqual({ method: "get_customer_paid_service", args: { p_customer_id: "c9" } })
  })

  it("throws the RPC error", async () => {
    rpcResult = { data: null, error: { message: "customer data: not allowed" } }
    await expect(getCustomerPaidService("c9")).rejects.toEqual({ message: "customer data: not allowed" })
  })
})

describe("every new label exists in en and ta", () => {
  const statuses: PaidServiceStatus[] = ["off", "amc", "warranty", "due", "needs_first_due"]
  const keys = [
    ...statuses.map((s) => `customers.data.existing.paidStatus.${s}`),
    "customers.data.existing.tone.overdue",
    "customers.data.existing.tone.soon",
    "customers.data.existing.paidService",
    "customers.data.existing.paidServiceError",
    "customers.data.existing.bookService",
    "customers.data.products.firstServiceDue",
    "customers.data.products.firstServiceDueHint",
    "customers.data.products.errors.firstServiceDue",
    "masters.productCategories.serviceInterval",
    "masters.productCategories.errors.interval",
    "settings.paidServiceWindow",
    "settings.paidServiceWindowHint",
    "settings.errors.paidWindowRange",
  ]
  it.each(keys)("%s", (key) => {
    expect(lookup(en, key), `en ${key}`).toBeTruthy()
    expect(lookup(ta, key), `ta ${key}`).toBeTruthy()
  })
})
