import { useProfile } from "@/hooks/useProfile"
import { canQuickAddItem } from "@/lib/quickAddItem"
import type { Enums } from "@/types/database"

export type QuickAddItemOptions = {
  orgId: string | undefined
  /** Set on screens that can't use a 0-stock item (New Sale, Rent out): asks opening stock, prefilled with this qty. Owner only. */
  stockQty?: string
  /** Product line is fixed by the screen (e.g. AMC is RO only), so it isn't asked. */
  category?: Enums<"brand_category">
}

/** Whether the signed-in user gets the "+ Add" button here (the server checks the same). */
export function useCanQuickAddItem(options: QuickAddItemOptions | undefined): boolean {
  const { data: profile } = useProfile()
  return !!options?.orgId && canQuickAddItem(profile?.role, options.stockQty !== undefined)
}
