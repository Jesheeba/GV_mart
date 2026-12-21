import { afterEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { invoicePdfFileName, shareErrorKey, shareFormError, sharePdfFromDevice } from "./invoiceShare"

const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)

describe("invoice share dialog: number + consent (owner: auto-fill, retype if different, consent first)", () => {
  it("accepts the auto-filled 10-digit number once consent is ticked", () => {
    expect(shareFormError({ mobile: "9876543210", consent: true })).toBeNull()
  })
  it("accepts a retyped number with +91 or spaces", () => {
    expect(shareFormError({ mobile: "+91 98765 43210", consent: true })).toBeNull()
  })
  it("blocks a blank or wrong number", () => {
    expect(shareFormError({ mobile: "", consent: true })).toBe("invoiceShare.errors.badMobile")
    expect(shareFormError({ mobile: "12345", consent: true })).toBe("invoiceShare.errors.badMobile")
  })
  it("blocks sending without the customer's consent", () => {
    expect(shareFormError({ mobile: "9876543210", consent: false })).toBe("invoiceShare.errors.noConsent")
  })
})

describe("invoice share: server errors shown in the user's language", () => {
  const codes = ["bad_mobile", "no_consent", "template_not_ready", "rate_limited", "not_own_job", "window_closed", "not_allowed", "inactive", "test_mode", "not_sent", "cancelled", null, "something_new"]
  it("every server code maps to a key present in English and Tamil", () => {
    for (const code of codes) {
      const key = shareErrorKey(code)
      expect(typeof lookup(en, key), `${key} (en)`).toBe("string")
      expect(typeof lookup(ta, key), `${key} (ta)`).toBe("string")
    }
  })
  it("unknown codes fall back to the generic message", () => {
    expect(shareErrorKey("something_new")).toBe("invoiceShare.errors.failed")
  })
  it("every invoiceShare key exists in both languages", () => {
    const keys = (o: Record<string, unknown>, p = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]))
    expect(keys((ta as Record<string, Record<string, unknown>>).invoiceShare).sort()).toEqual(keys((en as Record<string, Record<string, unknown>>).invoiceShare).sort())
  })
})

describe("invoice share from phone: PDF file, never a link", () => {
  afterEach(() => vi.unstubAllGlobals())
  const pdf = new Blob(["%PDF-1.7"], { type: "application/octet-stream" })

  it("invoice-numbers: the GST number's / never reaches the file name", () => {
    expect(invoicePdfFileName("2026-27/5")).toBe("GV-MART-Invoice-2026-27-5.pdf")
    expect(invoicePdfFileName("TEST/3")).toBe("GV-MART-Invoice-TEST-3.pdf")
  })

  it("hands a .pdf file to the phone's share sheet when files can be shared", async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("navigator", { canShare: () => true, share })
    expect(await sharePdfFromDevice(pdf, invoicePdfFileName("92933253"), "t")).toBe("shared")
    const file = share.mock.calls[0][0].files[0] as File
    expect(file.name).toBe("GV-MART-Invoice-92933253.pdf")
    expect(file.type).toBe("application/pdf")
    expect(share.mock.calls[0][0].url).toBeUndefined()
  })
  it("treats closing the share sheet as cancelled, not an error", async () => {
    vi.stubGlobal("navigator", { canShare: () => true, share: vi.fn().mockRejectedValue(new DOMException("x", "AbortError")) })
    expect(await sharePdfFromDevice(pdf, "a.pdf", "t")).toBe("cancelled")
  })
  it("downloads the PDF where the browser can't share files", async () => {
    const click = vi.fn()
    vi.stubGlobal("navigator", {})
    vi.stubGlobal("document", { createElement: () => ({ click, set href(_v: string) {}, set download(_v: string) {} }) })
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() })
    expect(await sharePdfFromDevice(pdf, "a.pdf", "t")).toBe("downloaded")
    expect(click).toHaveBeenCalled()
  })
})
