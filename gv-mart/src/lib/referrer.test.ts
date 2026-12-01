import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { DEFAULT_REFERRER_KINDS, EMPTY_REFERRER, REFERRER_KINDS, decodeStaffOption, encodeStaffOption, existingCustomerMatch, kindForChoice, referrerChoice, referrerChoices, isOwnCustomerHidden, isReferrerComplete, nonTechnicianReferrerArgs, quickAddCustomerSchema, switchReferrerKind } from "./referrer"
import { customerReferralPointsValid, settingsSchema } from "./validation/settings"
import type { DuplicateContactMatch } from "./duplicateContactWarning"

const match = (source: "customer" | "lead", id: string): DuplicateContactMatch => ({
  source,
  id,
  name: `n-${id}`,
  mobile: "9876543210",
  email: null,
  created_at: "2026-11-26T00:00:00Z",
  ticket_count: 0,
  invoice_count: 0,
})

describe("AC1/AC2 referrer kinds", () => {
  it("offers technician, staff, customer, other and none", () => {
    expect([...REFERRER_KINDS].sort()).toEqual(["customer", "none", "other", "staff", "technician"])
  })
  it("never offers walk-in or lead as a referrer (they are Sources)", () => {
    expect(REFERRER_KINDS).not.toContain("walk_in" as never)
    expect(REFERRER_KINDS).not.toContain("lead" as never)
  })
  it("has en + ta labels for every kind", () => {
    for (const k of REFERRER_KINDS) {
      expect(en.referrer.kind[k]).toBeTruthy()
      expect(ta.referrer.kind[k]).toBeTruthy()
    }
  })
})

describe("2026-12-01 chooser shows only GV staff and Customer", () => {
  it("default screens offer None, GV staff, Customer — no 'someone else'", () => {
    expect(referrerChoices(DEFAULT_REFERRER_KINDS)).toEqual(["none", "gv_staff", "customer"])
    expect(DEFAULT_REFERRER_KINDS).not.toContain("other")
  })
  it("'other' is never offered even if a screen passes it", () => {
    expect(referrerChoices(REFERRER_KINDS)).toEqual(["none", "gv_staff", "customer"])
  })
  it("lead Referral source: GV staff then Customer, no None; edit card: Customer only", () => {
    expect(referrerChoices(["customer", "technician", "staff"])).toEqual(["gv_staff", "customer"])
    expect(referrerChoices(["customer"])).toEqual(["customer"])
  })
  it("technician and staff are both GV staff; a legacy typed name shows under Customer", () => {
    expect(referrerChoice("technician")).toBe("gv_staff")
    expect(referrerChoice("staff")).toBe("gv_staff")
    expect(referrerChoice("customer")).toBe("customer")
    expect(referrerChoice("other")).toBe("customer")
    expect(referrerChoice("none")).toBe("none")
  })
  it("picking GV staff starts as staff, or technician when the screen has no staff kind", () => {
    expect(kindForChoice("gv_staff", DEFAULT_REFERRER_KINDS)).toBe("staff")
    expect(kindForChoice("gv_staff", ["none", "technician"])).toBe("technician")
    expect(kindForChoice("customer", DEFAULT_REFERRER_KINDS)).toBe("customer")
  })
  it("GV staff option values round-trip the kind (technicians.id vs profile id)", () => {
    expect(decodeStaffOption(encodeStaffOption("technician", "t-1"))).toEqual({ kind: "technician", id: "t-1" })
    expect(decodeStaffOption(encodeStaffOption("staff", "p-1"))).toEqual({ kind: "staff", id: "p-1" })
  })
  it("edge: blank or malformed option values decode to nothing", () => {
    for (const v of ["", "staff:", ":abc", "customer:abc", "abc"]) expect(decodeStaffOption(v)).toBeNull()
  })
  it("has en + ta labels for every choice and both staff groups", () => {
    for (const c of ["none", "gv_staff", "customer"] as const) {
      expect(en.referrer.choice[c]).toBeTruthy()
      expect(ta.referrer.choice[c]).toBeTruthy()
    }
    expect(ta.referrer.group.technicians && ta.referrer.group.staff && ta.referrer.pickGvStaff).toBeTruthy()
  })
})

describe("edge: switching kind clears the other kinds' fields", () => {
  const picked = { kind: "customer" as const, userId: "", customerId: "c1", name: "Asha", phone: "9876543210" }
  it("customer -> other drops the picked customer", () => {
    expect(switchReferrerKind(picked, "other")).toEqual({ ...EMPTY_REFERRER, kind: "other" })
  })
  it("technician -> staff drops the technician id", () => {
    expect(switchReferrerKind({ ...EMPTY_REFERRER, kind: "technician", userId: "u1" }, "staff").userId).toBe("")
  })
  it("same kind keeps the value", () => {
    expect(switchReferrerKind(picked, "customer")).toBe(picked)
  })
})

describe("isReferrerComplete", () => {
  it("needs the field the kind owns", () => {
    expect(isReferrerComplete({ ...EMPTY_REFERRER, kind: "technician" })).toBe(false)
    expect(isReferrerComplete({ ...EMPTY_REFERRER, kind: "staff", userId: "u1" })).toBe(true)
    expect(isReferrerComplete({ ...EMPTY_REFERRER, kind: "customer", name: "Asha" })).toBe(false)
    expect(isReferrerComplete({ ...EMPTY_REFERRER, kind: "customer", customerId: "c1" })).toBe(true)
    expect(isReferrerComplete({ ...EMPTY_REFERRER, kind: "other", name: "   " })).toBe(false)
    expect(isReferrerComplete({ ...EMPTY_REFERRER, kind: "other", name: "Ravi" })).toBe(true)
    expect(isReferrerComplete(EMPTY_REFERRER)).toBe(false)
  })
})

describe("AC3 quick-add asks name, mobile, optional area", () => {
  it("accepts name + mobile without area", () => {
    expect(quickAddCustomerSchema.safeParse({ name: "Asha Rao", mobile: "9876543210" }).success).toBe(true)
    expect(quickAddCustomerSchema.safeParse({ name: "Asha Rao", mobile: "9876543210", area: "" }).success).toBe(true)
  })
  it("trims and keeps area when given", () => {
    const r = quickAddCustomerSchema.parse({ name: "  Asha Rao ", mobile: " 9876543210 ", area: " Anna Nagar " })
    expect(r).toEqual({ name: "Asha Rao", mobile: "9876543210", area: "Anna Nagar" })
  })
  it("2026-12-01 keeps a trimmed profession; profession is optional", () => {
    expect(quickAddCustomerSchema.parse({ name: "Asha Rao", mobile: "9876543210", profession: " Teacher " }).profession).toBe("Teacher")
    expect(quickAddCustomerSchema.safeParse({ name: "Asha Rao", mobile: "9876543210", profession: "" }).success).toBe(true)
  })
  it("edge: rejects a profession over 80 chars (same cap as the customer form)", () => {
    expect(quickAddCustomerSchema.safeParse({ name: "Asha Rao", mobile: "9876543210", profession: "x".repeat(81) }).success).toBe(false)
  })
  it("rejects a missing/short name", () => {
    expect(quickAddCustomerSchema.safeParse({ name: " A ", mobile: "9876543210" }).success).toBe(false)
  })
  it("rejects invalid mobiles (same rule as the customer form)", () => {
    for (const mobile of ["", "12345", "1234567890", "98765432101", "98765abcde"]) {
      expect(quickAddCustomerSchema.safeParse({ name: "Asha Rao", mobile }).success).toBe(false)
    }
  })
  it("has en + ta strings for the dialog", () => {
    for (const key of Object.keys(en.referrer.quickAdd) as (keyof typeof en.referrer.quickAdd)[]) {
      expect(ta.referrer.quickAdd[key]).toBeTruthy()
    }
  })
})

describe("AC4 existing mobile offers the existing customer", () => {
  it("picks the customer match, ignoring lead matches", () => {
    expect(existingCustomerMatch([match("lead", "l1"), match("customer", "c1")])?.id).toBe("c1")
  })
  it("returns null when only leads or nothing match", () => {
    expect(existingCustomerMatch([match("lead", "l1")])).toBeNull()
    expect(existingCustomerMatch([])).toBeNull()
    expect(existingCustomerMatch(undefined)).toBeNull()
  })
})

describe("AC5/AC1 wrapper args: technician keeps the plain RPC, others use *_with_referrer", () => {
  it("technician or nothing -> null (plain RPC, finder credit unchanged)", () => {
    expect(nonTechnicianReferrerArgs({ ...EMPTY_REFERRER, kind: "technician", userId: "t1" })).toBeNull()
    expect(nonTechnicianReferrerArgs(EMPTY_REFERRER)).toBeNull()
    expect(nonTechnicianReferrerArgs(undefined)).toBeNull()
  })
  it("incomplete referrer -> null (nothing half-picked is sent)", () => {
    expect(nonTechnicianReferrerArgs({ ...EMPTY_REFERRER, kind: "customer" })).toBeNull()
    expect(nonTechnicianReferrerArgs({ ...EMPTY_REFERRER, kind: "other", name: "  " })).toBeNull()
  })
  it("staff -> user id only", () => {
    expect(nonTechnicianReferrerArgs({ ...EMPTY_REFERRER, kind: "staff", userId: "u1" })).toEqual({
      p_referred_by_user_id: "u1", p_referred_by_customer_id: null, p_referred_by_name: null, p_referred_by_phone: null,
    })
  })
  it("customer -> customer id only (name/phone copies are not sent)", () => {
    expect(nonTechnicianReferrerArgs({ kind: "customer", userId: "", customerId: "c1", name: "Asha", phone: "9876543210" })).toEqual({
      p_referred_by_user_id: null, p_referred_by_customer_id: "c1", p_referred_by_name: null, p_referred_by_phone: null,
    })
  })
  it("someone else -> trimmed name, phone optional", () => {
    expect(nonTechnicianReferrerArgs({ ...EMPTY_REFERRER, kind: "other", name: " Ravi ", phone: " " })).toEqual({
      p_referred_by_user_id: null, p_referred_by_customer_id: null, p_referred_by_name: "Ravi", p_referred_by_phone: null,
    })
  })
})

describe("AC7 points setting (master toggle, OFF by default)", () => {
  it("toggle on requires points > 0; off accepts 0", () => {
    expect(customerReferralPointsValid(false, 0)).toBe(true)
    expect(customerReferralPointsValid(true, 0)).toBe(false)
    expect(customerReferralPointsValid(true, 50)).toBe(true)
  })
  it("amount must be a whole number between 0 and 100000", () => {
    const f = settingsSchema.shape.customer_referral_points
    expect(f.safeParse("50").success).toBe(true)
    expect(f.safeParse(0).success).toBe(true)
    expect(f.safeParse(-1).success).toBe(false)
    expect(f.safeParse(2.5).success).toBe(false)
    expect(f.safeParse(100001).success).toBe(false)
  })
  it("has en + ta strings for the setting and its errors", () => {
    for (const k of ["customerReferralPointsEnabled", "customerReferralPointsEnabledHint", "customerReferralPoints"] as const) {
      expect(en.settings[k]).toBeTruthy()
      expect(ta.settings[k]).toBeTruthy()
    }
    for (const k of ["wholeNumber", "customerReferralPointsMax", "customerReferralPointsNeeded"] as const) {
      expect(en.settings.errors[k]).toBeTruthy()
      expect(ta.settings.errors[k]).toBeTruthy()
    }
  })
})

// complaint-product-first (2026-11-30): the referrer search hides the form's own customer; the UI must say so.
describe("isOwnCustomerHidden", () => {
  const results = [{ id: "c-self" }, { id: "c-other" }]
  it("AC5 true when the search matched the form's own customer", () => {
    expect(isOwnCustomerHidden([{ id: "c-self" }], "c-self")).toBe(true)
    expect(isOwnCustomerHidden(results, "c-self")).toBe(true)
  })
  it("AC5 false when the own customer is not among the results", () => {
    expect(isOwnCustomerHidden([{ id: "c-other" }], "c-self")).toBe(false)
    expect(isOwnCustomerHidden([], "c-self")).toBe(false)
  })
  it("AC5 false when the screen has no customer to exclude yet", () => {
    expect(isOwnCustomerHidden(results, null)).toBe(false)
    expect(isOwnCustomerHidden(results, undefined)).toBe(false)
    expect(isOwnCustomerHidden(results, "")).toBe(false)
  })
})
