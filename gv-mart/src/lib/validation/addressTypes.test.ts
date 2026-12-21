import { describe, expect, it } from "vitest"
import { ADDRESS_TYPES, addressStepSchema } from "./customer"
import { customerAddressSchema } from "./customerApp"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

const NEW = ["institutional", "industrial"] as const

describe("address types: institutional + industrial", () => {
  // 'apartment' added by the Customer Data form (20270227100000, build-docs/features/customer-data-form.md).
  it("AC1: list has all types, old ones kept", () => {
    expect([...ADDRESS_TYPES]).toEqual(["residential", "apartment", "commercial", "institutional", "industrial"])
  })

  it.each(NEW)("AC2: admin address step accepts %s", (v) => {
    const r = addressStepSchema.safeParse({ pincode: "600001", area: "Anna Nagar", addressType: v })
    expect(r.success).toBe(true)
  })

  it.each(NEW)("AC2: customer-app address accepts %s", (v) => {
    const base = { fullAddress: "12, 2nd Street", area: "Anna Nagar", pincode: "600040" }
    expect(customerAddressSchema.safeParse({ ...base, addressType: v }).success).toBe(true)
  })

  it("edge: unknown type still rejected", () => {
    expect(addressStepSchema.safeParse({ pincode: "600001", area: "Anna Nagar", addressType: "farm" }).success).toBe(false)
  })

  it.each([["en", en], ["ta", ta]] as const)("AC3: %s has labels in all three places", (_, d) => {
    const dict = d as any
    for (const v of NEW) {
      expect(dict.customers.filters[v]).toBeTruthy()
      expect(dict.customers.form[v]).toBeTruthy()
      expect(dict.customerApp.profile.address[v]).toBeTruthy()
    }
  })
})
