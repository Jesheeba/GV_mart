import { supabase } from "@/lib/supabase"
import type { ShareChannel } from "@/lib/invoiceShare"

/** Error carrying the invoice-share function's own code (bad_mobile, template_not_ready, ...). */
export class InvoiceShareError extends Error {
  readonly code: string | null
  constructor(message: string, code: string | null) {
    super(message)
    this.code = code
  }
}

async function invokeInvoiceShare<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("invoice-share", { body })
  if (error) {
    // supabase-js keeps the function's JSON body in error.context (a Response).
    let parsed: { error?: string; code?: string } | null = null
    try {
      const ctx = (error as { context?: Response }).context
      if (ctx && typeof ctx.clone === "function") parsed = await ctx.clone().json()
    } catch {
      // unreadable body: generic error below
    }
    throw new InvoiceShareError(parsed?.error || error.message, parsed?.code ?? null)
  }
  return data as T
}

export function getInvoiceShareStatus(invoiceId: string) {
  return invokeInvoiceShare<{ businessReady: boolean; customerMobile: string | null; invoiceNo?: string }>({ invoiceId, action: "status" })
}

/** phone → the PDF as a Blob for the share sheet; business → sent from GV Mart's WhatsApp number. */
export async function shareInvoice(input: { invoiceId: string; channel: ShareChannel; mobile: string; consent: boolean }) {
  return invokeInvoiceShare<Blob | { sent: boolean; error: string | null }>({ action: "share", ...input })
}
