import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

// Technician stock step 1.1 (build-docs/features/technician-stock.md) — client side of the accept flow:
// B3/AC4 every pending hand-over of any date is listed; D4 names for product / spare / gift lines;
// accept online = direct RPC with plain refusals, offline / network failure = outbox (server is idempotent).
const enqueue = vi.fn(async (_kind: string, _payload: unknown) => 1)
let rpcResult: { error: { message: string; code?: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
const calls: { table: string; method: string; args: unknown[] }[] = []
const tableData: Record<string, unknown[]> = {}

function builder(table: string) {
  const b: Record<string, unknown> = {}
  for (const m of ["select", "eq", "in", "order", "gt", "limit", "maybeSingle", "single"]) {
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
vi.mock("@/lib/offline/db", () => ({
  db: {
    // getMyStock keeps its last answer on the phone (step C offline My Stock); a no-op store is enough here.
    myStockCache: { put: async () => undefined, get: async () => undefined },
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

import { acceptHandover, getMyStock, listPendingHandovers, queuedHandoverAcceptIds } from "@/services/technician"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"

const setOnline = (v: boolean) => Object.defineProperty(navigator, "onLine", { value: v, configurable: true })
const input = { handoverId: "h1", techSignUrl: "data:image/png;base64,T", lines: [{ itemId: "l1", receivedQty: 3 }, { itemId: "l2", receivedQty: 0 }] }

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  for (const k of Object.keys(tableData)) delete tableData[k]
  rpcResult = { error: null }
  outboxJobs = []
  setOnline(true)
})

const line = (id: string, item_type: string, item_id: string, qty_given = 1) => ({ id, item_type, item_id, qty_given, received_qty: null })

describe("B3/AC4 listPendingHandovers", () => {
  it("B3 reads every pending hand-over of any date (no date filter, no maybeSingle), so two on one day both come back", async () => {
    tableData.spare_handovers = [
      { id: "old", date: "2026-12-10", status: "pending", spare_handover_items: [] },
      { id: "a", date: "2026-12-21", status: "pending", spare_handover_items: [] },
      { id: "b", date: "2026-12-21", status: "pending", spare_handover_items: [] },
    ]
    const rows = await listPendingHandovers("t1")
    expect(rows.map((r) => r.id)).toEqual(["old", "a", "b"])
    const own = calls.filter((c) => c.table === "spare_handovers")
    expect(own).toContainEqual({ table: "spare_handovers", method: "eq", args: ["technician_id", "t1"] })
    expect(own).toContainEqual({ table: "spare_handovers", method: "eq", args: ["status", "pending"] })
    expect(own.some((c) => c.method === "eq" && c.args[0] === "date")).toBe(false)
    expect(own.some((c) => c.method === "maybeSingle" || c.method === "single")).toBe(false)
    expect(own).toContainEqual({ table: "spare_handovers", method: "order", args: ["date"] })
  })

  it("AC4 no pending hand-overs -> empty list, no catalogue lookups", async () => {
    expect(await listPendingHandovers("t1")).toEqual([])
    expect(calls.some((c) => c.table !== "spare_handovers")).toBe(false)
  })

  it("D4 product, spare and gift lines get their names; an unknown item gets null instead of crashing", async () => {
    tableData.spare_handovers = [
      { id: "h", date: "2026-12-21", spare_handover_items: [line("l1", "product", "p1"), line("l2", "spare", "s1"), line("l3", "gift", "g1"), line("l4", "spare", "gone")] },
    ]
    tableData.products = [{ id: "p1", name: "RO unit" }]
    tableData.spares = [{ id: "s1", name: "Filter", sku: "F-1" }]
    tableData.gifts = [{ id: "g1", name: "Bottle" }]
    const [h] = await listPendingHandovers("t1")
    expect(h.spare_handover_items.map((i) => i.item)).toEqual([
      { name: "RO unit", sku: null },
      { name: "Filter", sku: "F-1" },
      { name: "Bottle", sku: null },
      null,
    ])
    // same id under two types must not collide: lookups are per table
    expect(calls).toContainEqual({ table: "products", method: "in", args: ["id", ["p1"]] })
    expect(calls).toContainEqual({ table: "spares", method: "in", args: ["id", ["s1", "gone"]] })
  })
})

describe("D4 getMyStock shows every item type", () => {
  it("does not filter to spares and names products and gifts too", async () => {
    tableData.technician_stock_levels = [
      { id: "x1", item_type: "product", item_id: "p1", stock_qty: 1 },
      { id: "x2", item_type: "gift", item_id: "g1", stock_qty: 2 },
    ]
    tableData.products = [{ id: "p1", name: "RO unit" }]
    tableData.gifts = [{ id: "g1", name: "Bottle" }]
    const rows = await getMyStock("t1")
    expect(rows.map((r) => r.item?.name)).toEqual(["RO unit", "Bottle"])
    expect(calls.some((c) => c.table === "technician_stock_levels" && c.method === "eq" && c.args[0] === "item_type")).toBe(false)
  })
})

describe("AC2/AC3 acceptHandover", () => {
  it("online: calls accept_spare_handover with the per-line received qty (0 kept), nothing queued, reports 'sent'", async () => {
    await expect(acceptHandover(input)).resolves.toBe("sent")
    expect(rpc).toHaveBeenCalledWith("accept_spare_handover", {
      p_handover_id: "h1",
      p_tech_sign_url: "data:image/png;base64,T",
      p_lines: [{ item_id: "l1", received_qty: 3 }, { item_id: "l2", received_qty: 0 }],
    })
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("AC3 never sends an admin signature from the phone", async () => {
    await acceptHandover(input)
    expect(Object.keys(rpc.mock.calls[0][1])).not.toContain("p_admin_sign_url")
  })

  it.each([
    ["accept_spare_handover: the office has not signed this hand-over yet", "technician.spareHandover.blockOfficeNotSigned"],
    ["accept_spare_handover: this hand-over was cancelled by the office", "technician.spareHandover.acceptCancelled"],
    ["accept_spare_handover: received quantity cannot be more than what was handed over", "technician.spareHandover.blockQty"],
    ["accept_spare_handover: your signature is required", "technician.errors.signatureRequired"],
    ["accept_spare_handover: a line does not belong to this hand-over", "technician.spareHandover.acceptFailed"],
  ])("server refusal %s -> %s, shown at once and not queued", async (message, key) => {
    rpcResult = { error: { message, code: "P0001" } }
    await expect(acceptHandover(input)).rejects.toThrow(key)
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("every refusal key exists in en and ta", () => {
    const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o)
    for (const k of [
      "technician.spareHandover.blockOfficeNotSigned",
      "technician.spareHandover.acceptCancelled",
      "technician.spareHandover.blockQty",
      "technician.errors.signatureRequired",
      "technician.spareHandover.acceptFailed",
    ]) {
      expect(typeof get(en, k), `en ${k}`).toBe("string")
      expect(typeof get(ta, k), `ta ${k}`).toBe("string")
    }
  })

  it("network failure while 'online' -> queued as spare_handover.accept with exactly the contract's fields", async () => {
    rpcResult = { error: { message: "TypeError: Failed to fetch" } }
    await expect(acceptHandover(input)).resolves.toBe("queued")
    expect(enqueue).toHaveBeenCalledTimes(1)
    const [kind, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>]
    expect(kind).toBe("spare_handover.accept")
    expect(Object.keys(payload).sort()).toEqual([...OUTBOX_REQUIRED_FIELDS["spare_handover.accept"]].sort())
    expect(payload).toEqual(input)
  })

  it("offline -> queued without trying the network, reports 'queued' (UI must not say the stock moved)", async () => {
    setOnline(false)
    await expect(acceptHandover(input)).resolves.toBe("queued")
    expect(rpc).not.toHaveBeenCalled()
    expect(enqueue).toHaveBeenCalledWith("spare_handover.accept", input)
  })
})

describe("offline accept marker: queuedHandoverAcceptIds", () => {
  it("returns hand-over ids of accept jobs still waiting (pending / failed / syncing)", async () => {
    outboxJobs = [
      { kind: "spare_handover.accept", status: "pending", payload: { handoverId: "h1" } },
      { kind: "spare_handover.accept", status: "failed", payload: { handoverId: "h2" } },
      { kind: "spare_handover.accept", status: "syncing", payload: { handoverId: "h3" } },
      { kind: "break.start", status: "pending", payload: { handoverId: "not-a-handover" } },
    ]
    expect([...(await queuedHandoverAcceptIds())].sort()).toEqual(["h1", "h2", "h3"])
  })

  it("leaves out stuck jobs (shown in the stuck panel; accepting again online gives the server's answer) and bad payloads", async () => {
    outboxJobs = [
      { kind: "spare_handover.accept", status: "stuck", payload: { handoverId: "h1" } },
      { kind: "spare_handover.accept", status: "pending", payload: null },
      { kind: "spare_handover.accept", status: "pending", payload: { handoverId: 5 } },
    ]
    expect((await queuedHandoverAcceptIds()).size).toBe(0)
  })

  it("new screen keys exist in en and ta", () => {
    const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o)
    for (const k of [
      "technician.spareHandover.acceptQueued",
      "technician.spareHandover.acceptQueuedNote",
      "technician.spareHandover.queuedBadge",
      "technician.spareHandover.receivedShortLabel",
      "technician.spareHandover.receivedOf",
      "technician.home.spareReceiptWaiting",
      "notifications.types.warehouse_short_at_handover",
      "notifications.types.handover_qty_difference",
      "notifications.types.spare_handover_disputed",
    ]) {
      expect(typeof get(en, k), `en ${k}`).toBe("string")
      expect(typeof get(ta, k), `ta ${k}`).toBe("string")
    }
  })
})
