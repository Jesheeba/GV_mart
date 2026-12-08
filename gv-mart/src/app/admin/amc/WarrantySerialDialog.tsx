import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScanSerialButton } from "@/components/shared/ScanSerialButton"
import { useSetWarrantySerial } from "@/hooks/useAmc"
import { serialErrorText } from "@/lib/warrantySerial"

/** serial numbers S4: office adds, changes or clears one warranty's serial (set_warranty_serial checks role + duplicates). */
export function WarrantySerialDialog({
  warranty,
  onClose,
}: {
  warranty: { id: string; serial_no: string | null; productName: string; customerName: string }
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState(warranty.serial_no ?? "")
  const save = useSetWarrantySerial()
  const id = `warranty-serial-${warranty.id}`

  function submit(serial: string) {
    save.mutate({ warrantyId: warranty.id, serial }, { onSuccess: onClose })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t(warranty.serial_no ? "amc.serial.editTitle" : "amc.serial.addTitle")}</DialogTitle>
        <DialogDescription>{t("amc.serial.for", { product: warranty.productName, customer: warranty.customerName })}</DialogDescription>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            submit(value)
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor={id} className="block text-xs font-medium text-text-muted">
              {t("amc.list.serialNo")}
            </label>
            <div className="flex items-center gap-2">
              <Input
                id={id}
                value={value}
                maxLength={72}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                autoFocus
                onChange={(e) => setValue(e.target.value)}
                aria-invalid={save.isError ? true : undefined}
                aria-describedby={save.isError ? `${id}-error` : undefined}
              />
              <ScanSerialButton label={t("amc.serial.scan")} onScan={setValue} />
            </div>
            {save.isError ? (
              <p id={`${id}-error`} role="alert" className="text-xs text-danger">
                {serialErrorText(save.error, t("common.actionFailed"))}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {warranty.serial_no ? (
              <Button type="button" variant="outline" disabled={save.isPending} onClick={() => submit("")}>
                {t("amc.serial.clear")}
              </Button>
            ) : null}
            <Button type="submit" disabled={save.isPending || !value.trim()}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
