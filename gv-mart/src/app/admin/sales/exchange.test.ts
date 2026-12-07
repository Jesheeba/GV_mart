import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { billBreakdown } from "@/lib/sale-calc"
import { EMPTY_EXCHANGE, exchangeBillError, exchangeErrors, exchangePayload, exchangeValue, payableTotal, productBillSubtotal, type CartProductLine, type SaleCartState, type SaleExchange } from "./types"

const ro: CartProductLine = { productId: "p", name: "RO", brandName: "B", modelName: "M", category: "ro", price: 10000, qty: 1, warranty: false, warrantyMonths: 12, installation: false }
const ex = (o: Partial<SaleExchange> = {}): SaleExchange => ({ enabled: true, description: " Kent Grand ", serial: "", condition: "not_working", value: "2000", ...o })
const cart = (o: Partial<SaleCartState> = {}): SaleCartState => ({ productLines: [ro], spareLines: [], amc: null, ...o })

describe("AC1 exchange on the bill — same maths as create_sale", () => {
  it("off / no product -> nothing taken off, nothing sent", () => {
    expect(exchangeValue(cart({ exchange: { ...ex(), enabled: false } }))).toBe(0)
    expect(exchangeValue(cart({ productLines: [], exchange: ex() }))).toBe(0)
    expect(exchangePayload(cart())).toBeNull()
  })
  it("GST on the full price, exchange off after tax: 10000 + 18% = 11800 − 2000 = 9800 to pay", () => {
    const c = cart({ exchange: ex() })
    expect(billBreakdown(productBillSubtotal(c), 0, 18).total).toBe(11800)
    expect(payableTotal(c, 0, 18, 0)).toBe(9800)
  })
  it("payload trims and sends the number", () => {
    expect(exchangePayload(cart({ exchange: ex({ serial: " SN1 " }) }))).toEqual({ description: "Kent Grand", serial: "SN1", condition: "not_working", value: 2000 })
  })
})

describe("Items-step checks (Next blocked)", () => {
  it("description, condition and a value above 0 are required; serial optional", () => {
    expect(exchangeErrors(cart({ exchange: ex() }))).toEqual({})
    expect(Object.keys(exchangeErrors(cart({ exchange: ex({ description: " ", condition: "", value: "0" }) }))).sort()).toEqual(["condition", "description", "value"])
  })
  it("edge: over-long serial refused; a switched-off exchange never blocks", () => {
    expect(exchangeErrors(cart({ exchange: ex({ serial: "x".repeat(61) }) })).serial).toBeTruthy()
    expect(exchangeErrors(cart({ exchange: { ...EMPTY_EXCHANGE } }))).toEqual({})
  })
})

describe("AC1 cap + bill limit at Generate", () => {
  it("sales staff: up to the % cap of the product bill (30% of 11800 = 3540)", () => {
    expect(exchangeBillError(3540, 11800, 30, false)).toBeNull()
    expect(exchangeBillError(4000, 11800, 30, false)).toEqual({ key: "exchange.errors.aboveCap", cap: 3540 })
  })
  it("a master can go above the cap, but never to the full bill", () => {
    expect(exchangeBillError(4000, 11800, 30, true)).toBeNull()
    expect(exchangeBillError(11800, 11800, 30, true)).toEqual({ key: "exchange.errors.notBelowBill" })
  })
})

describe("en + ta", () => {
  it("every exchange key + the setting labels exist in both", () => {
    const flat = (o: object, p = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]))
    const get = (o: unknown, path: string) => path.split(".").reduce((n: unknown, k) => (n as Record<string, unknown>)?.[k], o)
    for (const key of flat(en.exchange)) expect(get(ta.exchange, key), key).toBeTruthy()
    expect(ta.settings.groups.exchange && ta.settings.maxExchangePercent && ta.settings.maxExchangePercentHint).toBeTruthy()
  })
})
