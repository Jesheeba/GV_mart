import type { TFunction } from "i18next"
import { formatCurrency } from "@/lib/sale-calc"

export { formatRupees as money } from "@/services/salesManagement"
/** With paise, for statements and single expenses. */
export const moneyExact = (n: number) => `${n < 0 ? "−" : ""}${formatCurrency(Math.abs(n))}`
export const percent = (n: number | null) => (n == null ? "—" : `${n}%`)

/** Our own errors are i18n keys; anything else is the server's message, shown as it is. */
export function errorText(e: unknown, t: TFunction): string {
  const msg = (e as Error)?.message ?? ""
  return msg.startsWith("accounts.") ? t(msg) : msg || t("common.actionFailed")
}
