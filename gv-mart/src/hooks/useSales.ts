import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ReferrerValue } from "@/lib/referrer"
import { invoiceRef } from "@/lib/docRefs"
import * as sales from "@/services/sales"
import type { Enums } from "@/types/database"
import { triggerWaDispatchNow } from "@/services/whatsapp"

export function useCreateSale() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      orgId: string
      customerId: string
      cart: sales.SaleCart
      quotationId?: string | null
      referredByTechnicianId?: string | null
      amountPaid?: number | null
      referrer?: ReferrerValue | null
    }) =>
      sales.createSale(
        input.orgId,
        input.customerId,
        input.cart,
        input.quotationId,
        input.referredByTechnicianId,
        input.amountPaid,
        input.referrer
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["invoices"] })
      qc.invalidateQueries({ queryKey: ["inventory", "list"] })
      qc.invalidateQueries({ queryKey: ["quotations"] })
      qc.invalidateQueries({ queryKey: ["customers", "referralBalance"] })
      triggerWaDispatchNow()
    },
  })
}

/** Customer's current spendable referral point balance (sum of the referral_points ledger). Used by NewSalePage to show/cap redemption — the authoritative check is still server-side inside create_sale. */
export function useCustomerReferralBalance(customerId: string | undefined) {
  return useQuery({
    queryKey: ["customers", "referralBalance", customerId],
    queryFn: () => sales.getCustomerReferralBalance(customerId!),
    enabled: !!customerId,
  })
}

export function useInvoicesList(orgId: string | undefined) {
  return useQuery({
    queryKey: ["invoices", "list", orgId],
    queryFn: () => sales.listInvoices(orgId!),
    enabled: !!orgId,
  })
}

/** `2026-27/5` per bill id; while loading or if unreadable, invoiceRef falls back to the old code. */
export function useInvoiceRefs(ids: (string | null | undefined)[]): (id: string) => string {
  const list = [...new Set(ids.filter((x): x is string => !!x))].sort()
  const q = useQuery({
    queryKey: ["invoices", "invoice_no", list],
    queryFn: () => sales.getInvoiceNos(list),
    enabled: list.length > 0,
    staleTime: Infinity, // an invoice number never changes
  })
  return (id) => invoiceRef({ id, invoice_no: q.data?.[id] })
}

export function useInvoice(orgId: string | undefined, id: string | undefined) {
  return useQuery({
    queryKey: ["invoices", "detail", id],
    queryFn: () => sales.getInvoice(orgId!, id!),
    enabled: !!orgId && !!id,
  })
}

export function useRecordAdditionalPayment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      orgId: string
      invoiceId: string
      amount: number
      paymentMethod: Enums<"payment_method">
      txnId?: string | null
      paymentDescription?: string | null
    }) =>
      sales.recordAdditionalPayment(input.orgId, input.invoiceId, input.amount, input.paymentMethod, input.txnId, input.paymentDescription),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["invoices", "detail", variables.invoiceId] })
      qc.invalidateQueries({ queryKey: ["invoices", "list"] })
    },
  })
}

export function useOrganization(orgId: string | undefined) {
  return useQuery({
    queryKey: ["organizations", "detail", orgId],
    queryFn: () => sales.getOrganization(orgId!),
    enabled: !!orgId,
    staleTime: 5 * 60_000,
  })
}

export function useUpdateOrganization(orgId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (patch: { gst_no: string | null; address: string | null; phone: string | null; business_hours: string | null }) =>
      sales.updateOrganization(orgId!, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["organizations", "detail", orgId] }),
  })
}

export function useInvoiceExtras(invoiceId: string | undefined) {
  return useQuery({
    queryKey: ["invoices", "extras", invoiceId],
    queryFn: async () => {
      const [warranties, tickets, amcContract] = await Promise.all([
        sales.getWarrantiesForInvoice(invoiceId!),
        sales.getTicketsForInvoice(invoiceId!),
        sales.getAmcContractForInvoice(invoiceId!),
      ])
      return { warranties, tickets, amcContract }
    },
    enabled: !!invoiceId,
  })
}

// payment-modes (2026-12-02)
export function useChequesForInvoice(invoiceId: string | undefined) {
  return useQuery({ queryKey: ["cheques", "invoice", invoiceId], queryFn: () => sales.listChequesForInvoice(invoiceId!), enabled: !!invoiceId })
}
export function useCheque(chequeId: string | undefined) {
  return useQuery({ queryKey: ["cheques", "one", chequeId], queryFn: () => sales.getCheque(chequeId!), enabled: !!chequeId })
}
function useChequeDecision<T>(fn: (input: T) => Promise<void>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cheques"] })
      void qc.invalidateQueries({ queryKey: ["invoices"] })
      void qc.invalidateQueries({ queryKey: ["tasks"] })
    },
  })
}
export const useMarkChequeCleared = () => useChequeDecision(sales.markChequeCleared)
export const useMarkChequeBounced = () => useChequeDecision(sales.markChequeBounced)

// old-unit exchange (2026-12-04)
export function useTradeInForInvoice(invoiceId: string | undefined) {
  return useQuery({ queryKey: ["tradeIns", "invoice", invoiceId], queryFn: () => sales.getTradeInForInvoice(invoiceId!), enabled: !!invoiceId })
}
export function useTradeInForDeliveryTicket(ticketId: string | undefined) {
  return useQuery({ queryKey: ["tradeIns", "delivery", ticketId], queryFn: () => sales.getTradeInForDeliveryTicket(ticketId!), enabled: !!ticketId })
}
export function useRecordOldUnitCollection() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: sales.recordOldUnitCollection, onSuccess: () => void qc.invalidateQueries({ queryKey: ["tradeIns"] }) })
}
