// serial numbers S3 (2026-12-08): camera scan of the serial barcode — build-docs/features/barcode-scan.md.
// Uses the browser's own BarcodeDetector (Android Chrome + the Android app's WebView); no library. Where it is
// missing (desktop Windows Chrome, iOS) the Scan button is hidden and typing / the handheld scanner still work.

/** Retail product codes — on the box, but they identify the model, not the unit. */
const PRODUCT_CODE_FORMATS = new Set(["ean_13", "ean_8", "upc_a", "upc_e"])
export const SERIAL_FORMATS = ["code_128", "code_39", "qr_code", "data_matrix", "ean_13", "ean_8", "upc_a", "upc_e"]

export type DetectedCode = { rawValue: string; format: string }
export type ScanPick = { serial: string } | { productCodeOnly: true } | null

/** First non-product code with a value; "product code only" when that is all the camera sees. */
export function pickSerial(codes: readonly DetectedCode[]): ScanPick {
  const withValue = codes.filter((c) => c.rawValue.trim())
  const serial = withValue.find((c) => !PRODUCT_CODE_FORMATS.has(c.format))
  if (serial) return { serial: serial.rawValue.trim() }
  return withValue.length > 0 ? { productCodeOnly: true } : null
}

type Env = { isSecureContext?: boolean; BarcodeDetector?: unknown; navigator?: { mediaDevices?: { getUserMedia?: unknown } } }

/** Camera scanning is possible here (secure page, camera API, native barcode reader). */
export function cameraScanSupported(env: Env = globalThis as unknown as Env): boolean {
  return !!env.isSecureContext && typeof env.BarcodeDetector === "function" && typeof env.navigator?.mediaDevices?.getUserMedia === "function"
}

/** i18n key for a getUserMedia failure (same split as VoiceNoteRecorder). */
export function cameraErrorKey(err: unknown): string {
  const name = err instanceof DOMException ? err.name : undefined
  if (name === "NotFoundError" || name === "OverconstrainedError") return "scan.noCamera"
  if (name === "NotReadableError") return "scan.cameraInUse"
  return "scan.permissionDenied"
}
