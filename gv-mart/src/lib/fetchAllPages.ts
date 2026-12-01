/**
 * PostgREST caps every response at max_rows = 1000 (supabase/config.toml) and says nothing when it does, so an
 * un-ranged list query silently loses everything past row 1000. This reads a query page by page until a short page.
 *
 * `page` must build a FRESH query each call (Supabase builders are mutable) and end in `.range(from, to)`. The query
 * needs a deterministic order (add `.order("id")` as a tiebreaker when the main order column is not unique), or rows
 * can repeat or go missing between pages.
 */
export const FETCH_PAGE_SIZE = 1000
export const FETCH_MAX_PAGES = 50

export async function fetchAllPages<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = []
  for (let i = 0; i < FETCH_MAX_PAGES; i++) {
    const from = i * FETCH_PAGE_SIZE
    const { data, error } = await page(from, from + FETCH_PAGE_SIZE - 1)
    if (error) throw error
    const batch = data ?? []
    rows.push(...batch)
    if (batch.length < FETCH_PAGE_SIZE) return rows
  }
  throw new Error(`fetchAllPages: more than ${FETCH_MAX_PAGES * FETCH_PAGE_SIZE} rows; refusing to keep paging. Narrow the query or aggregate it in SQL.`)
}
