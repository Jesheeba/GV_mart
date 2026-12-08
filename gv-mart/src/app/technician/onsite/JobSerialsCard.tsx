import { useState } from "react"
import { useTranslation } from "react-i18next"
import { CheckCircle2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ScanSerialButton } from "@/components/shared/ScanSerialButton"
import { useJobWarranties, useSetWarrantySerialQueued } from "@/hooks/useTechnician"

const SERIAL_MAX = 64

/**
 * serial numbers S5 (owner D5): on a delivery/installation job the technician fills the serials left blank at
 * billing (type or scan). Queued through the outbox so it works offline; the DB only lets them fill an empty one.
 */
export function JobSerialsCard({ ticketId }: { ticketId: string }) {
  const { t } = useTranslation()
  const { data: rows } = useJobWarranties(ticketId)
  const save = useSetWarrantySerialQueued()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [queued, setQueued] = useState<Record<string, string>>({})
  const [error, setError] = useState<Record<string, string>>({})

  if (!rows || rows.length === 0) return null

  function submit(id: string) {
    const v = (draft[id] ?? "").trim()
    const problem = !v ? "technician.serials.required" : v.length > SERIAL_MAX ? "technician.serials.tooLong" : null
    setError((e) => ({ ...e, [id]: problem ?? "" }))
    if (problem) return
    save.mutate({ warrantyId: id, serial: v }, { onSuccess: () => setQueued((q) => ({ ...q, [id]: v })) })
  }

  return (
    <Card size="sm" className="gap-3 px-4">
      <div className="px-1">
        <p className="text-sm font-semibold text-text">{t("technician.serials.title")}</p>
        <p className="text-xs text-text-muted">{t("technician.serials.hint")}</p>
      </div>
      <ul className="space-y-3 px-1">
        {rows.map((w, i) => {
          const done = w.serial_no ?? queued[w.id]
          const id = `job-serial-${w.id}`
          return (
            <li key={w.id} className="space-y-1">
              <label htmlFor={id} className="block text-xs font-medium text-text-muted">
                {t("technician.serials.unit", { product: w.product_name, n: rows.slice(0, i).filter((r) => r.product_name === w.product_name).length + 1 })}
              </label>
              {done ? (
                <p className="flex items-center gap-1.5 text-sm text-text">
                  <CheckCircle2 className="size-4 text-success" aria-hidden />
                  <span className="tabular-nums">{done}</span>
                  {!w.serial_no ? <span className="text-xs text-text-muted">{t("technician.serials.queued")}</span> : null}
                </p>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <Input
                      id={id}
                      value={draft[w.id] ?? ""}
                      maxLength={SERIAL_MAX + 8}
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      onChange={(e) => setDraft((d) => ({ ...d, [w.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault()
                          submit(w.id)
                        }
                      }}
                      aria-invalid={error[w.id] ? true : undefined}
                      aria-describedby={error[w.id] ? `${id}-error` : undefined}
                    />
                    <ScanSerialButton label={t("amc.serial.scan")} onScan={(v) => setDraft((d) => ({ ...d, [w.id]: v }))} />
                    <Button type="button" size="sm" disabled={save.isPending} onClick={() => submit(w.id)}>
                      {t("common.save")}
                    </Button>
                  </div>
                  {error[w.id] ? (
                    <p id={`${id}-error`} role="alert" className="text-xs text-danger">
                      {t(error[w.id], { max: SERIAL_MAX })}
                    </p>
                  ) : null}
                </>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
