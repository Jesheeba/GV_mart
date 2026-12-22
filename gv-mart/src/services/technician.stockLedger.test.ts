import { beforeEach, describe, expect, it, vi } from "vitest"

// Technician stock 1.4 (step D) — the technician's own ledger (my_stock_ledger): online fetch kept on the phone,
// offline the last kept copy, a clear error when nothing is kept.
let rpcResult: { data: unknown; error: { message: string } | null } = { data: [], error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
const stockCache = new Map<string, { technicianId: string; data: unknown; updatedAt: number }>()
vi.mock("@/lib/offline/outbox", () => ({ enqueue: async () => 1 }))
vi.mock("@/lib/offline/sync", () => ({ flushOutbox: async () => undefined }))
vi.mock("@/lib/offline/db", () => ({
  db: {
    myStockCache: {
      put: async (row: { technicianId: string; data: unknown; updatedAt: number }) => void stockCache.set(row.technicianId, row),
      get: async (key: string) => stockCache.get(key),
    },
  },
}))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a) } }))

import { getMyStockLedger, type MyStockMovement } from "@/services/technician"

const setOnline = (v: boolean) => Object.defineProperty(navigator, "onLine", { value: v, configurable: true })
const rows: MyStockMovement[] = [
  { moved_at: "2026-12-22T05:00:00Z", item_type: "gift", item_id: "g1", item_name: "Bottle", kind: "damaged", qty: -1, ref_id: "r1" },
  { moved_at: "2026-12-21T05:00:00Z", item_type: "spare", item_id: "s1", item_name: "Filter", kind: "handed_over", qty: 3, ref_id: "h1" },
]

beforeEach(() => {
  vi.clearAllMocks()
  stockCache.clear()
  rpcResult = { data: rows, error: null }
  setOnline(true)
})

describe("getMyStockLedger (technician My stock ledger)", () => {
  it("online: calls my_stock_ledger with the server's default range (last 30 days) and keeps the answer", async () => {
    expect(await getMyStockLedger("t1")).toEqual(rows)
    expect(rpc).toHaveBeenCalledWith("my_stock_ledger", {})
    expect(stockCache.get("t1:ledger")?.data).toEqual(rows)
  })

  it("kept under its own key: does not overwrite the stock balance cache", async () => {
    stockCache.set("t1:stock", { technicianId: "t1:stock", data: ["balances"], updatedAt: 1 })
    await getMyStockLedger("t1")
    expect(stockCache.get("t1:stock")?.data).toEqual(["balances"])
  })

  it("offline: the last kept ledger, no network call", async () => {
    await getMyStockLedger("t1")
    rpc.mockClear()
    setOnline(false)
    expect(await getMyStockLedger("t1")).toEqual(rows)
    expect(rpc).not.toHaveBeenCalled()
  })

  it("online but the call fails: the last kept ledger", async () => {
    await getMyStockLedger("t1")
    rpcResult = { data: null, error: { message: "network" } }
    expect(await getMyStockLedger("t1")).toEqual(rows)
  })

  it("edge: offline with nothing kept -> a clear error, not an empty ledger", async () => {
    setOnline(false)
    await expect(getMyStockLedger("t1")).rejects.toThrow("my_stock_unavailable_offline")
  })

  it("edge: no movements -> empty list", async () => {
    rpcResult = { data: null, error: null }
    expect(await getMyStockLedger("t1")).toEqual([])
  })

  it("a refusal (not a technician) with nothing kept is thrown", async () => {
    rpcResult = { data: null, error: { message: "my_stock_ledger: caller is not a technician" } }
    await expect(getMyStockLedger("t1")).rejects.toMatchObject({ message: expect.stringContaining("not a technician") })
  })
})
