import { describe, expect, it } from "vitest"
import { FETCH_MAX_PAGES, fetchAllPages } from "@/lib/fetchAllPages"

/** A fake table of `total` rows served in the ranges asked for, recording every range requested. */
function table(total: number, failOnCall?: number) {
  const ranges: [number, number][] = []
  const page = async (from: number, to: number) => {
    ranges.push([from, to])
    if (failOnCall === ranges.length) return { data: null, error: new Error("page failed") }
    const data = Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => from + i)
    return { data, error: null }
  }
  return { page, ranges }
}

describe("fetchAllPages", () => {
  it("0 rows: one request, empty result", async () => {
    const t = table(0)
    expect(await fetchAllPages(t.page)).toEqual([])
    expect(t.ranges).toEqual([[0, 999]])
  })

  it("null data is treated as an empty page", async () => {
    expect(await fetchAllPages(async () => ({ data: null, error: null }))).toEqual([])
  })

  it("exactly 1000 rows: asks for a 2nd page, which is empty, then stops", async () => {
    const t = table(1000)
    const rows = await fetchAllPages(t.page)
    expect(rows).toHaveLength(1000)
    expect(t.ranges).toEqual([[0, 999], [1000, 1999]])
  })

  it("2500 rows: 3 pages with the right ranges, every row once and in order", async () => {
    const t = table(2500)
    const rows = await fetchAllPages(t.page)
    expect(t.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
    expect(rows).toEqual(Array.from({ length: 2500 }, (_, i) => i))
  })

  it("an error on page 2 is thrown, not swallowed into a partial list", async () => {
    const t = table(2500, 2)
    await expect(fetchAllPages(t.page)).rejects.toThrow("page failed")
    expect(t.ranges).toHaveLength(2)
  })

  it("safety cap: an endless source throws a clear error after the page cap", async () => {
    const t = table(Number.MAX_SAFE_INTEGER)
    await expect(fetchAllPages(t.page)).rejects.toThrow(/refusing to keep paging/)
    expect(t.ranges).toHaveLength(FETCH_MAX_PAGES)
  })
})
