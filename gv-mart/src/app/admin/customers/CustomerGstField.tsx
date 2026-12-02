import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { useSetCustomerGstNo } from "@/hooks/useCustomers"
import { gstinValid, normaliseGstin } from "@/lib/gstin"
import { cn } from "@/lib/utils"

/** customers.gst_no (sale-delivery 2026-12-01): optional GSTIN, prefilled on New Sale and printed on bills.
 * Read-only for roles the customers write policy doesn't cover. */
export function CustomerGstField({ customerId, gstNo, canEdit }: { customerId: string; gstNo: string | null; canEdit: boolean }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const save = useSetCustomerGstNo(customerId)
  const [raw, setRaw] = useState(gstNo ?? "")
  const valid = gstinValid(raw)
  const dirty = valid && normaliseGstin(raw) !== (gstNo ?? "")

  if (!canEdit) {
    return gstNo ? <p className="text-sm text-text-muted">{t("sales.invoice.customerGst", { gst: gstNo })}</p> : null
  }
  return (
    <form
      className="space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!dirty) return
        save.mutate(raw, {
          onSuccess: () => toast.success(t("customers.detail.gstSaved")),
          onError: () => toast.error(t("common.actionFailed")),
        })
      }}
    >
      <Label htmlFor={`customer-gst-${customerId}`}>{t("sales.review.customerGst")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={`customer-gst-${customerId}`}
          maxLength={20}
          autoCapitalize="characters"
          placeholder="33AAAAA0000A1Z5"
          className="max-w-56"
          aria-invalid={!valid}
          aria-describedby={`customer-gst-${customerId}-hint`}
          value={raw}
          onChange={(e) => setRaw(e.target.value.toUpperCase())}
        />
        <Button type="submit" size="sm" variant="outline" disabled={!dirty || save.isPending}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
      </div>
      <p id={`customer-gst-${customerId}-hint`} role={valid ? undefined : "alert"} className={cn("text-xs", valid ? "text-text-muted" : "text-danger")}>
        {t(valid ? "sales.review.customerGstHint" : "sales.review.customerGstInvalid")}
      </p>
    </form>
  )
}
