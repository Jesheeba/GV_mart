// "Share invoice" button + dialog (invoice-share, 2026-12-19). The customer's number is filled in and can be retyped;
// nothing is sent without the consent tick. Both ways attach the PDF itself, never a link.
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Loader2, Send, Share2, Smartphone } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { invoicePdfFileName, shareErrorKey, shareFormError, sharePdfFromDevice, type ShareChannel } from "@/lib/invoiceShare"
import { normalizeIndianMobile } from "@/lib/mobile"
import { getInvoiceShareStatus, InvoiceShareError, shareInvoice } from "@/services/invoiceShare"

type Props = { invoiceId: string; customerMobile: string | null | undefined; className?: string }

export function ShareInvoiceButton({ invoiceId, customerMobile, className }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant="outline" className={className} onClick={() => setOpen(true)}>
        <Share2 className="size-4" /> {t("invoiceShare.button")}
      </Button>
      {open ? <ShareInvoiceDialog invoiceId={invoiceId} customerMobile={customerMobile} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function ShareInvoiceDialog({ invoiceId, customerMobile, onClose }: { invoiceId: string; customerMobile: string | null | undefined; onClose: () => void }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const prefill = normalizeIndianMobile(customerMobile)
  const [mobile, setMobile] = useState(prefill.ok ? prefill.value : "")
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState<ShareChannel | null>(null)
  const [error, setError] = useState<string | null>(null)
  const status = useQuery({ queryKey: ["invoice-share-status", invoiceId], queryFn: () => getInvoiceShareStatus(invoiceId), staleTime: 60_000 })
  const formError = shareFormError({ mobile, consent })
  // GST number from the share function (technicians cannot read invoices directly); old code until it loads
  const invoiceNo = status.data?.invoiceNo ?? invoiceId.slice(0, 8).toUpperCase()

  async function send(channel: ShareChannel) {
    if (formError) return setError(t(formError))
    const normalized = normalizeIndianMobile(mobile)
    if (!normalized.ok) return
    setBusy(channel)
    setError(null)
    try {
      const result = await shareInvoice({ invoiceId, channel, mobile: normalized.value, consent })
      if (channel === "phone") {
        const outcome = await sharePdfFromDevice(result as Blob, invoicePdfFileName(invoiceNo), t("invoiceShare.shareTitle", { number: invoiceNo }))
        if (outcome === "cancelled") return
        toast.success(t(outcome === "shared" ? "invoiceShare.sharedFromPhone" : "invoiceShare.downloaded"))
      } else {
        toast.success(t("invoiceShare.sentFromBusiness", { mobile: normalized.value }))
      }
      onClose()
    } catch (e) {
      setError(t(shareErrorKey(e instanceof InvoiceShareError ? e.code : null)))
    } finally {
      setBusy(null)
    }
  }

  const businessReady = status.data?.businessReady === true
  return (
    <Dialog open onOpenChange={(o) => (!o && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogTitle>{t("invoiceShare.title", { number: invoiceNo })}</DialogTitle>
        <DialogDescription>{t("invoiceShare.subtitle")}</DialogDescription>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="invoice-share-mobile">{t("invoiceShare.mobile")}</Label>
            <Input
              id="invoice-share-mobile"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value)
                setError(null)
              }}
              aria-invalid={!normalizeIndianMobile(mobile).ok}
            />
            <p className="text-xs text-text-muted">{t("invoiceShare.mobileHint")}</p>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{t("invoiceShare.consent")}</span>
          </label>
          {error ? (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex flex-col gap-2">
            <Button type="button" onClick={() => send("phone")} disabled={!!busy}>
              {busy === "phone" ? <Loader2 className="size-4 animate-spin" /> : <Smartphone className="size-4" />} {t("invoiceShare.fromPhone")}
            </Button>
            <Button type="button" variant="outline" onClick={() => send("business")} disabled={!!busy || !businessReady}>
              {busy === "business" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} {t("invoiceShare.fromBusiness")}
            </Button>
            {status.isSuccess && !businessReady ? <p className="text-xs text-text-muted">{t("invoiceShare.businessNotReady")}</p> : null}
            {status.isError ? (
              <p className="text-xs text-danger" role="alert">
                {t(shareErrorKey(status.error instanceof InvoiceShareError ? status.error.code : null))}
              </p>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
