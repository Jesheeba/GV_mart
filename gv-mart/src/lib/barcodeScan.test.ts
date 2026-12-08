import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { cameraErrorKey, cameraScanSupported, pickSerial } from "./barcodeScan"

describe("S3 AC1/AC2: which code fills the serial box", () => {
  it("Code 128 serial is used, trimmed", () => {
    expect(pickSerial([{ rawValue: " SN123 \n", format: "code_128" }])).toEqual({ serial: "SN123" })
  })
  it("EAN-13 / UPC alone is the product code: warn, don't fill", () => {
    expect(pickSerial([{ rawValue: "8901234567890", format: "ean_13" }])).toEqual({ productCodeOnly: true })
    expect(pickSerial([{ rawValue: "012345678905", format: "upc_a" }])).toEqual({ productCodeOnly: true })
  })
  it("serial wins when the product code is also in view", () => {
    expect(pickSerial([{ rawValue: "8901234567890", format: "ean_13" }, { rawValue: "A9", format: "qr_code" }])).toEqual({ serial: "A9" })
  })
  it("nothing readable → keep scanning", () => {
    expect(pickSerial([])).toBeNull()
    expect(pickSerial([{ rawValue: "  ", format: "code_128" }])).toBeNull()
  })
})

describe("S3 AC3: no camera / no reader / insecure page hides the button", () => {
  const gum = { mediaDevices: { getUserMedia: () => undefined } }
  class BD {}
  it("supported only with secure page + BarcodeDetector + getUserMedia", () => {
    expect(cameraScanSupported({ isSecureContext: true, BarcodeDetector: BD, navigator: gum })).toBe(true)
    expect(cameraScanSupported({ isSecureContext: false, BarcodeDetector: BD, navigator: gum })).toBe(false)
    expect(cameraScanSupported({ isSecureContext: true, navigator: gum })).toBe(false)
    expect(cameraScanSupported({ isSecureContext: true, BarcodeDetector: BD, navigator: {} })).toBe(false)
  })
  it("camera errors map to a message, never a crash", () => {
    expect(cameraErrorKey(new DOMException("x", "NotAllowedError"))).toBe("scan.permissionDenied")
    expect(cameraErrorKey(new DOMException("x", "NotFoundError"))).toBe("scan.noCamera")
    expect(cameraErrorKey(new DOMException("x", "NotReadableError"))).toBe("scan.cameraInUse")
    expect(cameraErrorKey(new Error("?"))).toBe("scan.permissionDenied")
  })
  it.each([en, ta])("scan messages exist in en and ta", (dict) => {
    const s = (dict as unknown as { scan: Record<string, string> }).scan
    for (const k of ["button", "title", "hint", "productCode", "permissionDenied", "noCamera", "cameraInUse"]) expect(s[k]).toBeTruthy()
  })
})
