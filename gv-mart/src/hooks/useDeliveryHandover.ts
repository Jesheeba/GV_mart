import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as dh from "@/services/deliveryHandover"

/** Office side of the delivery hand-over (step F). */
export function useDeliveriesDue(enabled = true) {
  return useQuery({ queryKey: ["deliveryHandover", "due"], queryFn: dh.listDeliveriesDue, enabled, refetchInterval: 60_000 })
}

export function useTicketDeliveryHandover(ticketId: string | undefined) {
  return useQuery({
    queryKey: ["deliveryHandover", "ticket", ticketId],
    queryFn: () => dh.getTicketDeliveryHandover(ticketId!),
    enabled: !!ticketId,
  })
}

export function useDeliveryChoices(ticketId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["deliveryHandover", "choices", ticketId],
    queryFn: () => dh.getDeliveryChoices(ticketId!),
    enabled: !!ticketId && enabled,
  })
}

function useInvalidate() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ["deliveryHandover"] })
    qc.invalidateQueries({ queryKey: ["service_tickets"] })
    qc.invalidateQueries({ queryKey: ["technicianStock"] })
  }
}

export function useCreateDeliveryHandover() {
  const invalidate = useInvalidate()
  // Settled: a refusal (e.g. someone else handed over first) also refreshes the card.
  return useMutation({ mutationFn: dh.createDeliveryHandover, onSettled: invalidate })
}

export function useCancelDeliveryHandover() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: dh.cancelDeliveryHandover, onSettled: invalidate })
}
