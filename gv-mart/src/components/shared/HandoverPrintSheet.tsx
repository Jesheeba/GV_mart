import { useTranslation } from "react-i18next"
import { formatDate } from "@/lib/formatDate"

// Same window.print() convention as InvoicePage.tsx / QuotationDetailPage.tsx
// (hidden on screen, `print:block` letterhead table) — no PDF library, no
// server round-trip. Shared between the admin handover/return history and
// the technician's own spare-receipt views so both sides print the identical
// layout. Any item type (product / spare / gift); item.qty is qty_given — a handover
// receipt isn't the place to also show a later, separately-recorded return. receivedQty is
// what the technician accepted (signed for); a Received column prints when any line differs.
export type HandoverPrintItem = { id: string; name: string; sku: string | null; qty: number; receivedQty?: number | null }

/** Print lines for a hand-over; received qty only once accepted (before that nothing was signed for). */
export function handoverPrintItems(h: {
  status: string
  spare_handover_items: { id: string; qty_given: number; received_qty: number | null; item: { name: string; sku?: string | null } | null }[]
}): HandoverPrintItem[] {
  return h.spare_handover_items.map((i) => ({
    id: i.id,
    name: i.item?.name ?? "?",
    sku: i.item?.sku ?? null,
    qty: i.qty_given,
    receivedQty: h.status === "confirmed" ? i.received_qty : null,
  }))
}

export function HandoverPrintSheet({
  orgName,
  orgAddress,
  orgPhone,
  technicianName,
  givenByName,
  date,
  status,
  items,
  adminSignUrl,
  techSignUrl,
}: {
  orgName: string
  orgAddress: string | null
  orgPhone: string | null
  technicianName: string
  /** Who in the office handed it over; omitted when unknown (pre-2026-11-14 rows, technician's own view). */
  givenByName?: string | null
  date: string
  status: string
  items: HandoverPrintItem[]
  adminSignUrl: string | null
  techSignUrl: string | null
}) {
  const { t } = useTranslation()
  const CELL = "border border-[#444] p-2 align-top"
  const showReceived = items.some((i) => i.receivedQty != null && i.receivedQty !== i.qty)
  const cols = showReceived ? 4 : 3

  return (
    <div className="hidden bg-white text-black print:block">
      <table className="w-full border-collapse">
        <tbody>
          <tr>
            <td className="p-2 align-top" />
            <td className="p-2 text-center align-top">
              <h2 className="m-1 text-xl font-bold">{orgName}</h2>
              {orgAddress ? <div>{orgAddress}</div> : null}
              <h3 className="m-1 text-lg font-bold">{t("technicians.spares.printTitle")}</h3>
            </td>
            <td className="p-2 text-right align-top">{orgPhone ?? ""}</td>
          </tr>
        </tbody>
      </table>

      <table className="mt-2 w-full border-collapse">
        <tbody>
          <tr>
            <td className={CELL}>
              <b>{t("technicians.spares.technician")}:</b> {technicianName}
            </td>
            {givenByName ? (
              <td className={CELL}>
                <b>{t("technicians.spares.givenBy")}:</b> {givenByName}
              </td>
            ) : null}
            <td className={CELL}>
              <b>{t("technicians.spares.date")}:</b> {formatDate(date)}
            </td>
            <td className={CELL}>
              <b>{t("technicians.spares.status")}:</b> {t(`technicians.spares.statusValues.${status}`, { defaultValue: status })}
            </td>
          </tr>
        </tbody>
      </table>

      <table className="mt-2 w-full border-collapse">
        <thead>
          <tr>
            <th className={CELL}>{t("sales.invoice.sno")}</th>
            <th className={CELL}>{t("technicians.spares.itemColumn")}</th>
            <th className={CELL}>{showReceived ? t("technicians.spares.givenColumn") : t("technicians.spares.qty")}</th>
            {showReceived ? <th className={CELL}>{t("technicians.spares.receivedColumn")}</th> : null}
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={cols} className={CELL}>
                {t("technician.spareHandover.noItems")}
              </td>
            </tr>
          ) : (
            items.map((item, i) => (
              <tr key={item.id}>
                <td className={CELL}>{i + 1}</td>
                <td className={CELL}>
                  {item.name}
                  {item.sku ? ` (${item.sku})` : ""}
                </td>
                <td className={`${CELL} text-right`}>{item.qty}</td>
                {showReceived ? <td className={`${CELL} text-right`}>{item.receivedQty ?? item.qty}</td> : null}
              </tr>
            ))
          )}
        </tbody>
      </table>

      <table className="mt-2 w-full border-collapse">
        <tbody>
          <tr>
            <td className={`${CELL} w-1/2 text-center`}>
              <div>{t("technicians.spares.adminSign")}</div>
              {adminSignUrl ? (
                <img src={adminSignUrl} alt="" className="mx-auto h-20 object-contain" />
              ) : (
                <div className="h-20" />
              )}
            </td>
            <td className={`${CELL} w-1/2 text-center`}>
              <div>{t("technicians.spares.techSign")}</div>
              {techSignUrl ? (
                <img src={techSignUrl} alt="" className="mx-auto h-20 object-contain" />
              ) : (
                <div className="h-20" />
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
