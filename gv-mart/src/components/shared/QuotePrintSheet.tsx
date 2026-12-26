import { useTranslation } from "react-i18next"
import { amountInWords } from "@/lib/amount-in-words"
import { formatDate } from "@/lib/formatDate"
import { printParts, type LineDetails, type QuoteContent } from "@/lib/quoteBuilder"
import { billBreakdown } from "@/lib/sale-calc"

const CELL = "border border-[#444] p-1.5 align-top"
const NUM = `${CELL} text-right whitespace-nowrap`

export type QuotePrintProps = {
  org: { name: string; gst_no: string | null; address: string | null; phone: string | null } | null | undefined
  /** null while the quotation is not saved yet */
  quotationNo: string | null
  date: string
  validUntil: string | null
  customer: { name?: string | null; mobile?: string | null } | null
  lines: { key: string; name: string; itemCode?: string | null; qty: number; price: number; details: LineDetails }[]
  content: QuoteContent
  discount: number
  gst: { rate: number; inclusive: boolean | null; none: boolean }
}

/** The customer's copy: the same component is the live preview, the quotation page and the printout, so they cannot differ.
 *  Shows no catalogue price, limit or "this quote only" mark. */
export function QuotePrintSheet({ org, quotationNo, date, validUntil, customer, lines, content, discount, gst }: QuotePrintProps) {
  const { t } = useTranslation()
  const subtotal = lines.reduce((s, l) => s + l.qty * l.price, 0)
  const net = subtotal - discount
  // gst.inclusive null = made before the GST switch existed: no GST lines, as then.
  const bill = billBreakdown(net, 0, gst.none || gst.inclusive === null ? 0 : gst.rate, !!gst.inclusive)
  const parts = printParts(lines, content, bill.total, (n) => `₹${n.toFixed(2)}`)
  const total = (label: string, value: string, bold = false) => (
    <tr className="break-inside-avoid">
      <td colSpan={4} className={`${CELL} text-right ${bold ? "font-bold" : ""}`}>{label}</td>
      <td className={`${NUM} ${bold ? "font-bold" : ""}`}>{value}</td>
    </tr>
  )
  const bullets = (items: string[]) => <ul className="list-disc pl-4">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>

  return (
    <div className="bg-white text-[13px] leading-snug text-black">
      <div className="text-center">
        <h2 className="text-xl font-bold">{org?.name ?? t("common.appName")}</h2>
        {org?.address ? <div>{org.address}</div> : null}
        <div className="flex flex-wrap justify-center gap-x-4">
          {org?.phone ? <span>{org.phone}</span> : null}
          {org?.gst_no ? <span><strong>GSTIN:</strong> {org.gst_no}</span> : null}
        </div>
        <h3 className="my-1 text-lg font-bold">{t("quotations.printTitle")}</h3>
      </div>

      <div className="mt-2 flex justify-between gap-3 border border-[#444] p-2">
        <div>
          <b>{t("sales.invoice.billedTo")}:</b> {customer?.name}
          {customer?.mobile ? <div>{customer.mobile}</div> : null}
        </div>
        <div className="shrink-0 text-right">
          {quotationNo ? <div>{t("quotations.quotationNoLabel")}: {quotationNo}</div> : null}
          <div>{t("sales.invoice.dateLabel")}: {formatDate(date)}</div>
          {validUntil ? <div>{t("quotations.table.validUntil")}: {formatDate(validUntil)}</div> : null}
        </div>
      </div>

      <table className="mt-2 w-full border-collapse">
        <thead>
          <tr>
            {["sno", "description", "qty", "price", "value"].map((k) => <th key={k} className={CELL}>{t(`sales.invoice.${k}`)}</th>)}
          </tr>
        </thead>
        {lines.map((l, i) => (
          <tbody key={l.key} className="break-inside-avoid">
            <tr>
              <td className={CELL}>{i + 1}</td>
              <td className={`${CELL} w-full [overflow-wrap:anywhere]`}>
                <b>{l.name}</b>{l.itemCode ? ` (${l.itemCode})` : ""}
                {l.details.description && l.details.show?.description !== false ? <p className="whitespace-pre-line">{l.details.description}</p> : null}
                {l.details.specs?.length && l.details.show?.specs !== false ? bullets(l.details.specs.map((s) => (s.qty ? `${s.text} - ${s.qty}` : s.text))) : null}
              </td>
              <td className={NUM}>{l.qty}</td>
              <td className={NUM}>{l.price.toFixed(2)}</td>
              <td className={NUM}>{(l.qty * l.price).toFixed(2)}</td>
            </tr>
            {/* Additional items: quantity only, part of the product's price. */}
            {(l.details.extras ?? []).map((x, j) => (
              <tr key={j}>
                <td className={CELL} />
                <td className={`${CELL} [overflow-wrap:anywhere]`}>{x.text}</td>
                <td className={NUM}>{x.qty}</td>
                <td className={CELL} />
                <td className={CELL} />
              </tr>
            ))}
          </tbody>
        ))}
        <tbody className="break-inside-avoid">
          {discount > 0 ? total(t("quotations.discount.subtotal"), subtotal.toFixed(2)) : null}
          {discount > 0 ? total(t("quotations.discount.label"), `-${discount.toFixed(2)}`) : null}
          {total(t("sales.invoice.netAmount"), net.toFixed(2), true)}
          {gst.inclusive !== null || gst.none ? total(gst.none ? t("sales.gst.notCharged") : gst.inclusive ? t("sales.gst.includedAmount") : t("sales.summary.gst", { rate: gst.rate }), bill.gst.toFixed(2)) : null}
          {gst.inclusive === false && !gst.none ? total(t("sales.invoice.totalWithGst"), bill.total.toFixed(2), true) : null}
          {parts.advance ? total(t("quotations.builder.advancePayable"), parts.advance.amount.toFixed(2), true) : null}
          {parts.advance ? total(t("quotations.builder.balance"), parts.advance.balance.toFixed(2)) : null}
          <tr><td colSpan={5} className={CELL}><b>{amountInWords(bill.total)}</b></td></tr>
        </tbody>
      </table>

      {parts.inclusions.length || parts.exclusions.length ? (
        <div className="mt-3 flex gap-4 break-inside-avoid">
          {([["inclusions", parts.inclusions], ["exclusions", parts.exclusions]] as const).map(([k, items]) =>
            items.length ? (
              <div key={k} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <h4 className="font-bold">{t(`quoteTemplate.${k}`)}</h4>
                {bullets(items)}
              </div>
            ) : null
          )}
        </div>
      ) : null}

      {parts.terms.length ? (
        <div className="mt-3">
          <h4 className="font-bold">{t("quotations.builder.terms")}</h4>
          <ol className="list-decimal pl-5 [overflow-wrap:anywhere]">
            {parts.terms.map((c, i) => (
              <li key={i} className="break-inside-avoid whitespace-pre-line">{c.title ? <b>{c.title}: </b> : null}{c.body}</li>
            ))}
          </ol>
        </div>
      ) : null}

      <div className="mt-14 flex justify-between break-inside-avoid">
        <span className="border-t border-[#444] px-2 pt-1">{t("quotations.builder.customerSignature")}</span>
        <span className="border-t border-[#444] px-2 pt-1">{t("quotations.builder.authorisedSignature")}</span>
      </div>
    </div>
  )
}
