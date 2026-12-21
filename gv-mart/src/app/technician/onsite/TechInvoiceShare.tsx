// Technician side of invoice-share: right after "Create invoice". The bill is queued on the phone and reaches the
// server on sync, so this waits (polls) until the ticket is completed with its bill, then offers "Share invoice".
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { ShareInvoiceButton } from "@/components/shared/ShareInvoiceButton"
import { supabase } from "@/lib/supabase"

export function TechInvoiceShare({ ticketId, customerMobile }: { ticketId: string; customerMobile: string | null | undefined }) {
  const { t } = useTranslation()
  const invoice = useQuery({
    queryKey: ["ticket-invoice-id", ticketId],
    queryFn: async () => {
      const { data, error } = await supabase.from("service_tickets").select("invoice_id, status").eq("id", ticketId).single()
      if (error) throw error
      // Only billing completes a ticket; before that, invoice_id may still be the sale bill an installation came from.
      return data.status === "completed" ? (data.invoice_id as string | null) : null
    },
    refetchInterval: (q) => (q.state.data ? false : 5_000),
  })
  if (invoice.data) return <ShareInvoiceButton invoiceId={invoice.data} customerMobile={customerMobile} className="w-full" />
  return (
    <p className="flex items-center gap-1.5 px-1 text-xs text-text-muted">
      <Loader2 className="size-3.5 animate-spin" /> {t("invoiceShare.waitingForSync")}
    </p>
  )
}
