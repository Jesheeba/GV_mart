import { describe, expect, it, vi } from "vitest"

// Tester (technician stock 1.2, AC6): Inventory shows Warehouse / With technicians / Total per item, and the inert
// pooled "van" row is no longer listed. Supabase is faked with a tiny query builder that applies .eq() filters.
const tables: Record<string, Record<string, unknown>[]> = {
  inventory: [
    { id: "w1", org_id: "o", item_type: "spare", item_id: "s1", location: "warehouse", stock_qty: 5 },
    { id: "v1", org_id: "o", item_type: "spare", item_id: "s1", location: "van", stock_qty: 99 },
    { id: "w2", org_id: "o", item_type: "spare", item_id: "s3", location: "warehouse", stock_qty: 0 },
    { id: "w9", org_id: "other", item_type: "spare", item_id: "s1", location: "warehouse", stock_qty: 7 },
  ],
  technician_stock_levels: [
    { org_id: "o", technician_id: "t1", item_type: "spare", item_id: "s1", stock_qty: 2 },
    { org_id: "o", technician_id: "t2", item_type: "spare", item_id: "s1", stock_qty: 3 },
    { org_id: "o", technician_id: "t1", item_type: "spare", item_id: "s3", stock_qty: 4 },
    { org_id: "o", technician_id: "t1", item_type: "product", item_id: "s1", stock_qty: 50 },
  ],
  spares: [
    { id: "s1", org_id: "o", name: "Filter", standard_time_minutes: null },
    { id: "s3", org_id: "o", name: "Tap", standard_time_minutes: null },
  ],
}

vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    const filters: [string, unknown][] = []
    const builder = {
      select: () => builder,
      eq: (col: string, val: unknown) => (filters.push([col, val]), builder),
      order: () => builder,
      then: (resolve: (r: { data: unknown[]; error: null }) => unknown) =>
        resolve({ data: (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v)), error: null }),
    }
    return builder
  }
  return { supabase: { from } }
})

import { listInventory } from "./inventory"

describe("AC6 Inventory Warehouse / With technicians / Total", () => {
  it("per item: warehouse qty, sum over technicians, and the total of both", async () => {
    const rows = await listInventory("o", "spare")
    const filter = rows.find((r) => r.item_id === "s1")!
    expect(filter.stock_qty).toBe(5)
    expect(filter.withTechnicians).toBe(5)
    expect(filter.total).toBe(10)
    expect(filter.itemName).toBe("Filter")
  })
  it("the inert pooled 'van' row is no longer listed (one row per item)", async () => {
    const rows = await listInventory("o", "spare")
    expect(rows.every((r) => r.location === "warehouse")).toBe(true)
    expect(rows.filter((r) => r.item_id === "s1")).toHaveLength(1)
  })
  it("edge: warehouse empty but technicians hold some -> total is what technicians hold", async () => {
    const tap = (await listInventory("o", "spare")).find((r) => r.item_id === "s3")!
    expect([tap.stock_qty, tap.withTechnicians, tap.total]).toEqual([0, 4, 4])
  })
  it("edge: technician stock of another item type or another org is not counted", async () => {
    const filter = (await listInventory("o", "spare")).find((r) => r.item_id === "s1")!
    expect(filter.withTechnicians).toBe(5)
  })
  it("AC6: after a bill uses 1 from a technician, Total drops by exactly 1", async () => {
    const before = (await listInventory("o", "spare")).find((r) => r.item_id === "s1")!.total
    tables.technician_stock_levels[0].stock_qty = 1
    const after = (await listInventory("o", "spare")).find((r) => r.item_id === "s1")!.total
    expect(before - after).toBe(1)
  })
})

describe("AC6 items only technicians hold (fix round)", () => {
  it("Inventory page lists them with warehouse 0, their technician stock and Total, and no warehouse controls", async () => {
    tables.technician_stock_levels.push({ org_id: "o", technician_id: "t2", item_type: "spare", item_id: "s7", stock_qty: 3 })
    tables.spares.push({ id: "s7", org_id: "o", name: "Clip", standard_time_minutes: null })
    const row = (await listInventory("o", "spare", { includeTechnicianOnly: true })).find((r) => r.item_id === "s7")!
    expect([row.stock_qty, row.withTechnicians, row.total, row.hasWarehouseRow, row.itemName]).toEqual([0, 3, 3, false, "Clip"])
  })
  it("other screens (sale stock gate, dashboard) still get warehouse rows only", async () => {
    const rows = await listInventory("o", "spare")
    expect(rows.find((r) => r.item_id === "s7")).toBeUndefined()
    expect(rows.every((r) => r.hasWarehouseRow)).toBe(true)
  })
  it("an item technicians held but now hold 0 of is not listed", async () => {
    tables.technician_stock_levels.push({ org_id: "o", technician_id: "t2", item_type: "spare", item_id: "s8", stock_qty: 0 })
    const rows = await listInventory("o", "spare", { includeTechnicianOnly: true })
    expect(rows.find((r) => r.item_id === "s8")).toBeUndefined()
  })
})
