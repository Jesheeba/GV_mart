import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

// Technician stock 1.3 (build-docs/features/technician-stock.md, step C) — client side of a return request:
// online = direct request_spare_return with plain refusals; offline / network failure = outbox with a phone-made
// request id (replay-safe); his list of returns with item names; what he can still return.
const enqueue = vi.fn(async (_kind: string, _payload: unknown) => 1)
let rpcResult: { error: { message: string; code?: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
const calls: { table: string; method: string; args: unknown[] }[] = []
const tableData: Record<string, unknown[]> = {}

function builder(table: string) {
  const b: Record<string, unknown> = {}
  for (const m of ["select", "eq", "in", "order", "gt", "limit"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ table, method: m, args })
      return b
    }
  }
  b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
    Promise.resolve({ data: tableData[table] ?? [], error: null }).then(ok, bad)
  return b
}

vi.mock("@/lib/offline/outbox", () => ({ enqueue: (k: string, p: unknown) => enqueue(k, p) }))
vi.mock("@/lib/offline/sync", () => ({ flushOutbox: async () => undefined }))
let outboxJobs: { kind: string; status: string; payload: unknown }[] = []
const stockCache = new Map<string, { technicianId: string; data: unknown; updatedAt: number }>()
vi.mock("@/lib/offline/db", () => ({
  db: {
    myStockCache: {
      put: async (row: { technicianId: string; data: unknown; updatedAt: number }) => void stockCache.set(row.technicianId, row),
      get: async (key: string) => stockCache.get(key),
    },
    outbox: {
      where: (field: string) => ({
        equals: (value: string) => ({ toArray: async () => outboxJobs.filter((j) => (j as Record<string, unknown>)[field] === value) }),
      }),
    },
  },
}))
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a), from: (t: string) => builder(t) },
}))

import { getMyStock, listMyReturns, queuedReturnRequests, requestReturn, returnableQty, type MyReturn, type ReturnRequestItem } from "@/services/technician"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"

const setOnline = (v: boolean) => Object.defineProperty(navigator, "onLine", { value: v, configurable: true })
const items: ReturnRequestItem[] = [
  { item_type: "spare", item_id: "s1", qty: 2, reason: "unused", note: null, photo_url: null },
  { item_type: "gift", item_id: "g1", qty: 1, reason: "damaged", note: null, photo_url: "data:image/jpeg;base64,P" },
]

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  for (const k of Object.keys(tableData)) delete tableData[k]
  rpcResult = { error: null }
  outboxJobs = []
  stockCache.clear()
  setOnline(true)
})

describe("requestReturn (technician Return)", () => {
  it("online: calls request_spare_return once with a request id, the items as-is and his signature; nothing queued", async () => {
    expect(await requestReturn({ items, techSignUrl: "data:T" })).toBe("sent")
    expect(rpc).toHaveBeenCalledTimes(1)
    const [fn, args] = rpc.mock.calls[0]
    expect(fn).toBe("request_spare_return")
    expect(args).toMatchObject({ p_items: items, p_tech_sign_url: "data:T" })
    expect(args.p_request_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("a new request id every time (two separate requests are two returns)", async () => {
    await requestReturn({ items, techSignUrl: "data:T" })
    await requestReturn({ items, techSignUrl: "data:T" })
    expect(rpc.mock.calls[0][1].p_request_id).not.toBe(rpc.mock.calls[1][1].p_request_id)
  })

  it("offline: queued as spare_return.request with exactly the contract's fields, no network call", async () => {
    setOnline(false)
    expect(await requestReturn({ items, techSignUrl: "data:T" })).toBe("queued")
    expect(rpc).not.toHaveBeenCalled()
    const [kind, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>]
    expect(kind).toBe("spare_return.request")
    expect(Object.keys(payload).sort()).toEqual([...OUTBOX_REQUIRED_FIELDS["spare_return.request"]].sort())
    expect(payload.items).toEqual(items)
  })

  it("replay: a network failure while online queues the SAME request id that was just tried", async () => {
    rpcResult = { error: { message: "TypeError: Failed to fetch" } }
    expect(await requestReturn({ items, techSignUrl: "data:T" })).toBe("queued")
    const payload = enqueue.mock.calls[0][1] as { requestId: string }
    expect(payload.requestId).toBe(rpc.mock.calls[0][1].p_request_id)
  })

  it.each([
    ["request_spare_return: cannot return 9 of Filter (held 8, already in open return requests 0)", "technician.returnStock.block.overHeld"],
    ["request_spare_return: a damaged item needs a photo or a note", "technician.returnStock.block.damaged"],
    ["request_spare_return: an item is listed twice with the same reason", "technician.returnStock.block.duplicate"],
    ["request_spare_return: photo is too large", "technician.returnStock.photoTooLarge"],
    ["request_spare_return: your signature is required", "technician.errors.signatureRequired"],
    ["request_spare_return: photo must be taken in the app", "technician.returnStock.photoInvalid"],
    ["request_spare_return: signature must be drawn in the app", "technician.errors.signatureRequired"],
    ["something else", "technician.returnStock.failed"],
  ])("refusal %s -> plain key %s, not queued", async (message, key) => {
    rpcResult = { error: { message, code: "P0001" } }
    await expect(requestReturn({ items, techSignUrl: "data:T" })).rejects.toThrow(key)
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("every refusal key exists in en and ta", () => {
    const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o)
    for (const k of ["technician.returnStock.block.overHeld", "technician.returnStock.block.damaged", "technician.returnStock.block.duplicate",
      "technician.returnStock.photoTooLarge", "technician.returnStock.photoInvalid", "technician.returnStock.failed", "technician.errors.signatureRequired",
      // a refused queued return shows in the stuck panel by its job name, and on My Stock as a notice
      "technician.sync.jobKind.spare_return.request", "technician.sync.jobKind.spare_handover.accept", "technician.returnStock.stuckNotice",
      "technician.returnStock.offlineNote", "technician.returnStock.nothingFree", "technician.returnStock.receivedOnly"]) {
      expect(typeof get(en, k), `en ${k}`).toBe("string")
      expect(typeof get(ta, k), `ta ${k}`).toBe("string")
    }
  })
})

describe("listMyReturns", () => {
  it("reads only his returns, newest first, and names product / spare / gift lines", async () => {
    tableData.spare_returns = [
      { id: "r1", status: "requested", spare_return_items: [{ id: "i1", item_type: "gift", item_id: "g1", qty_returned: 1 }, { id: "i2", item_type: "spare", item_id: "s1", qty_returned: 2 }] },
    ]
    tableData.gifts = [{ id: "g1", name: "Bottle" }]
    tableData.spares = [{ id: "s1", name: "Filter", sku: "F1" }]
    const rows = await listMyReturns("t1")
    expect(calls).toContainEqual({ table: "spare_returns", method: "eq", args: ["technician_id", "t1"] })
    expect(calls).toContainEqual({ table: "spare_returns", method: "order", args: ["created_at", { ascending: false }] })
    expect(rows[0].spare_return_items.map((i) => i.item?.name)).toEqual(["Bottle", "Filter"])
  })

  it("every open request is read on its own (no limit), the history is capped at 30, and damage photos are not downloaded", async () => {
    tableData.spare_returns = [{ id: "r1", status: "requested", created_at: "2026-12-22", spare_return_items: [] }]
    const rows = await listMyReturns("t1")
    expect(rows).toHaveLength(1) // the same row from both reads appears once
    expect(calls).toContainEqual({ table: "spare_returns", method: "eq", args: ["status", "requested"] })
    expect(calls).toContainEqual({ table: "spare_returns", method: "limit", args: [30] })
    const selects = calls.filter((c) => c.table === "spare_returns" && c.method === "select").map((c) => String(c.args[0]))
    expect(selects.every((sel) => !sel.includes("photo_url") && !sel.includes("(*)"))).toBe(true)
  })

  it("offline: his last known returns and stock come from the phone, so a return can still be queued", async () => {
    tableData.spare_returns = [{ id: "r1", status: "requested", created_at: "2026-12-22", spare_return_items: [] }]
    tableData.technician_stock_levels = [{ id: "a", item_type: "spare", item_id: "s1", stock_qty: 4 }]
    tableData.spares = [{ id: "s1", name: "Filter", sku: "F1" }]
    await listMyReturns("t1")
    await getMyStock("t1")
    delete tableData.spare_returns
    delete tableData.technician_stock_levels
    setOnline(false)
    expect((await listMyReturns("t1")).map((r) => r.id)).toEqual(["r1"])
    expect((await getMyStock("t1")).map((r) => r.stock_qty)).toEqual([4])
  })

  it("offline with nothing kept on the phone: a clear error, not an empty list", async () => {
    setOnline(false)
    await expect(getMyStock("t1")).rejects.toThrow("my_stock_unavailable_offline")
    await expect(listMyReturns("t1")).rejects.toThrow("my_stock_unavailable_offline")
  })
})

describe("what he can still return (double request guard on the phone)", () => {
  const stock = [
    { item_type: "spare", item_id: "s1", stock_qty: 8 },
    { item_type: "gift", item_id: "g1", stock_qty: 1 },
  ]
  const ret = (status: MyReturn["status"], qty: number) =>
    ({ status, spare_return_items: [{ item_type: "spare", item_id: "s1", qty_returned: qty }] }) as unknown as MyReturn

  it("held minus open (requested) server requests; received / rejected ones do not count", () => {
    const free = returnableQty(stock, [ret("requested", 3), ret("received", 5), ret("rejected", 2)], [])
    expect(free.get("spare:s1")).toBe(5)
    expect(free.get("gift:g1")).toBe(1)
  })

  it("requests still waiting in the outbox count too, and nothing goes below 0", () => {
    const free = returnableQty(stock, [ret("requested", 6)], [[{ ...items[0], qty: 4 }]])
    expect(free.get("spare:s1")).toBe(0)
  })

  // [tester] edge cases
  it("a request for an item he no longer holds adds no entry (never offered, never negative)", () => {
    const free = returnableQty(stock, [({ status: "requested", spare_return_items: [{ item_type: "product", item_id: "p9", qty_returned: 2 }] }) as unknown as MyReturn], [])
    expect(free.has("product:p9")).toBe(false)
    expect(free.get("spare:s1")).toBe(8)
  })

  it("double request guard: an open server request and a queued one for the same item both count", () => {
    const free = returnableQty(stock, [ret("requested", 3)], [[{ ...items[0], qty: 2 }]])
    expect(free.get("spare:s1")).toBe(3)
  })

  it("queuedReturnRequests: stuck jobs are not counted as waiting, but are counted as stuck (never vanish quietly)", async () => {
    outboxJobs = [
      { kind: "spare_return.request", status: "pending", payload: { requestId: "a", items, techSignUrl: "x" } },
      { kind: "spare_return.request", status: "stuck", payload: { requestId: "b", items, techSignUrl: "x" } },
      { kind: "spare_handover.accept", status: "pending", payload: {} },
    ]
    expect(await queuedReturnRequests()).toEqual({ queued: [items], stuck: 1 })
  })
})
