/** Sales staff may date a sale this many days back; a master may go to the start of the financial year. create_sale re-checks both. */
export const SALE_DATE_STAFF_DAYS = 30

/** Earliest sale date allowed on `today` (both yyyy-mm-dd, IST). Never before 1 April of the current financial year. */
export function minSaleDate(today: string, isMaster: boolean): string {
  const year = Number(today.slice(0, 4)) - (today.slice(5) < "04-01" ? 1 : 0)
  const fyStart = `${year}-04-01`
  if (isMaster) return fyStart
  const back = new Date(Date.parse(today) - SALE_DATE_STAFF_DAYS * 86_400_000).toISOString().slice(0, 10)
  return back > fyStart ? back : fyStart
}

/** i18n key of what is wrong with the sale date, or null. "" = untouched = today. */
export function saleDateError(saleDate: string, today: string, isMaster: boolean): string | null {
  if (!saleDate) return null
  if (saleDate > today) return "sales.saleDate.future"
  if (saleDate < minSaleDate(today, true)) return "sales.saleDate.earlierYear"
  if (saleDate < minSaleDate(today, isMaster)) return "sales.saleDate.tooOld"
  return null
}
