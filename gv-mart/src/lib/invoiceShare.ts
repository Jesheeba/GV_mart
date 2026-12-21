// Client rules for sharing an invoice PDF (invoice-share, 2026-12-19). The server re-checks everything.
import { normalizeIndianMobile } from "@/lib/mobile"

export type ShareChannel = "phone" | "business"

/** null when the form can be sent, else the i18n key of what is missing. */
export function shareFormError(f: { mobile: string; consent: boolean }): string | null {
  if (!normalizeIndianMobile(f.mobile).ok) return "invoiceShare.errors.badMobile"
  if (!f.consent) return "invoiceShare.errors.noConsent"
  return null
}

const SERVER_CODES: Record<string, string> = {
  bad_mobile: "invoiceShare.errors.badMobile",
  no_consent: "invoiceShare.errors.noConsent",
  template_not_ready: "invoiceShare.errors.templateNotReady",
  rate_limited: "invoiceShare.errors.rateLimited",
  not_own_job: "invoiceShare.errors.notAllowed",
  window_closed: "invoiceShare.errors.windowClosed",
  not_allowed: "invoiceShare.errors.notAllowed",
  inactive: "invoiceShare.errors.notAllowed",
  test_mode: "invoiceShare.errors.testMode",
  not_sent: "invoiceShare.errors.notSent",
  cancelled: "invoiceShare.errors.cancelled",
}

/** i18n key for a server error code (unknown codes get the generic "failed"). */
export function shareErrorKey(code: string | null | undefined): string {
  return (code && SERVER_CODES[code]) || "invoiceShare.errors.failed"
}

/** "/" (in 2026-27/5) is not allowed in a file name -> GV-MART-Invoice-2026-27-5.pdf */
export function invoicePdfFileName(invoiceNo: string): string {
  return `GV-MART-Invoice-${invoiceNo.replace(/[^A-Za-z0-9-]/g, "-")}.pdf`
}

/** Hands the PDF to the phone's share sheet (WhatsApp etc.); where files can't be shared, downloads it instead. */
export async function sharePdfFromDevice(blob: Blob, fileName: string, title: string): Promise<"shared" | "downloaded" | "cancelled"> {
  const file = new File([blob], fileName, { type: "application/pdf" })
  if (typeof navigator !== "undefined" && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title })
      return "shared"
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled"
      // Share sheet failed (e.g. permission): fall through to a download so the PDF is never lost.
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement("a")
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return "downloaded"
}
