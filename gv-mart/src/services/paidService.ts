import { supabase } from "@/lib/supabase"

// Paid service schedule (build-docs/features/paid-service-schedule.md). Every rule lives in SQL (_paid_service_units);
// this file only reads one customer's units and places a due date against today.
export type PaidServiceStatus = "off" | "amc" | "warranty" | "due" | "needs_first_due"

export type PaidServiceUnit = {
  unit_id: string
  status: PaidServiceStatus
  due_date: string | null
  last_service_date: string | null
  interval_months: number
  first_service_due: string | null
}

export type CustomerPaidService = { window_days: number; units: PaidServiceUnit[] }

export async function getCustomerPaidService(customerId: string): Promise<CustomerPaidService> {
  const { data, error } = await supabase.rpc("get_customer_paid_service", { p_customer_id: customerId })
  if (error) throw error
  return data as unknown as CustomerPaidService
}

/** overdue: before today; soon: today .. today + window (the Paid Service Due card); later: after the window. */
export function dueTone(dueDate: string, todayIst: string, windowDays: number): "overdue" | "soon" | "later" {
  if (dueDate < todayIst) return "overdue"
  const end = new Date(`${todayIst}T00:00:00Z`)
  end.setUTCDate(end.getUTCDate() + windowDays)
  return dueDate <= end.toISOString().slice(0, 10) ? "soon" : "later"
}
