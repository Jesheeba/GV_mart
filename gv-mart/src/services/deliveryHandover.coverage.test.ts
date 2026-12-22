import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { deliveryHandoverErrorKey } from "@/services/deliveryHandover"

// Tester (step F, 2026-12-22): every i18n key the delivery hand-over screens use exists in en + ta, and every server
// refusal of create / cancel maps to a key that exists. Source read as raw text (Vite glob, no node:fs; see
// leadCustomerEmbed.test.ts).
const sources = import.meta.glob(
  [
    "../app/admin/technicians/DeliveryHandoverPanel.tsx",
    "../app/admin/technicians/TechniciansDeliveriesTab.tsx",
    "../app/technician/components/AcceptDeliveryCard.tsx",
    "../services/deliveryHandover.ts",
    "../services/technician.ts",
  ],
  { query: "?raw", import: "default", eager: true }
) as Record<string, string>
const migration = Object.values(
  import.meta.glob("../../supabase/migrations/20270315100000_delivery_handover.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>
)[0]

const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)

describe("AC1/AC2 i18n: every key the hand-over screens use exists in en and ta", () => {
  it("found the 5 source files and the migration", () => {
    expect(Object.keys(sources)).toHaveLength(5)
    expect(migration).toContain("create_delivery_handover")
  })

  it("literal keys (t(\"...\"), string keys in maps)", () => {
    const keys = new Set<string>()
    for (const src of Object.values(sources)) {
      for (const m of src.matchAll(/"((?:deliveryHandover|technician\.delivery)\.[A-Za-z0-9_.]+)"/g)) keys.add(m[1])
    }
    expect(keys.size).toBeGreaterThan(20)
    for (const k of keys) {
      expect(typeof lookup(en, k), `en ${k}`).toBe("string")
      expect(typeof lookup(ta, k), `ta ${k}`).toBe("string")
    }
  })

  it("template keys: source.<warehouse|technician_stock>, voided.<every void_reason>, status.<pending|none>", () => {
    const dynamic = [
      "deliveryHandover.source.warehouse",
      "deliveryHandover.source.technician_stock",
      "deliveryHandover.voided.reassigned",
      "deliveryHandover.voided.ticket_cancelled",
      "deliveryHandover.voided.office_cancelled",
      "deliveryHandover.status.pending",
      "deliveryHandover.status.none",
    ]
    for (const k of dynamic) {
      expect(typeof lookup(en, k), `en ${k}`).toBe("string")
      expect(typeof lookup(ta, k), `ta ${k}`).toBe("string")
    }
  })

  it("the void reasons in the table check are exactly the ones the panel translates", () => {
    const check = migration.match(/void_reason in \(([^)]+)\)/)?.[1] ?? ""
    const reasons = [...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()
    expect(reasons).toEqual(["office_cancelled", "reassigned", "ticket_cancelled"])
  })
})

describe("server refusals of create / cancel -> a translated message", () => {
  const messages = [...migration.matchAll(/raise exception '((?:create|cancel)_delivery_handover: [^']*(?:''[^']*)*)'/g)].map((m) =>
    m[1].replace(/''/g, "'")
  )

  it("found the refusals", () => {
    expect(messages.length).toBeGreaterThan(10)
  })

  it.each(messages)("%s -> key exists in en and ta", (message) => {
    const key = deliveryHandoverErrorKey(new Error(message))
    expect(typeof lookup(en, key), `en ${key}`).toBe("string")
    expect(typeof lookup(ta, key), `ta ${key}`).toBe("string")
  })

  it.each([
    ["create_delivery_handover: your signature is required", "deliveryHandover.errors.signRequired"],
    ["create_delivery_handover: signature must be drawn in the app", "deliveryHandover.errors.signRequired"],
    ["create_delivery_handover: serial number already set (SN-OLD) - ask the master or sales to change it", "deliveryHandover.errors.serialLocked"],
    ["create_delivery_handover: serial number X is already on another warranty", "deliveryHandover.errors.serialTaken"],
    ["create_delivery_handover: the technician holds only 1 of Stand (1 already promised to other deliveries) - hand it over from the warehouse", "deliveryHandover.errors.notHeld"],
    ["cancel_delivery_handover: the technician already accepted these products", "deliveryHandover.errors.alreadyAccepted"],
    ["create_delivery_handover: this delivery job is already cancelled", "deliveryHandover.errors.jobClosed"],
    ["create_delivery_handover: the sale for this delivery is missing or cancelled", "deliveryHandover.errors.saleCancelled"],
    ["create_delivery_handover: a unit is not on this delivery's sale", "deliveryHandover.errors.notOnSale"],
    ["create_delivery_handover: a unit is listed twice", "deliveryHandover.errors.listedTwice"],
    ["create_delivery_handover: a unit's warranty was cancelled with its sale", "deliveryHandover.errors.warrantyCancelled"],
  ])("AC1/AC4/AC5 %s -> %s", (message, key) => {
    expect(deliveryHandoverErrorKey(new Error(message))).toBe(key)
  })
})

describe("labels for what step F adds outside the hand-over screens (en + ta)", () => {
  it.each([
    // my_stock_ledger kind for delivery_from_technician (MySparesPage: technician.myStock.kinds.<kind>)
    "technician.myStock.kinds.delivered",
    // outbox kind delivery_handover.accept (StuckJobsPanel: technician.sync.jobKind.<kind>)
    "technician.sync.jobKind.delivery_handover.accept",
    // notification types the migration inserts (NotificationsPage: notifications.types.<type>)
    "notifications.types.delivery_handover_voided",
    "notifications.types.installation_credit_pending",
    // admin panel: legacy pick-up, locked serial hint, unassigned row link; settings subheading
    "deliveryHandover.legacyPickedUp",
    "deliveryHandover.serialMasterOnly",
    "deliveryHandover.assignTechnician",
    "settings.technicianPayHeading",
  ])("%s", (key) => {
    expect(typeof lookup(en, key), `en ${key}`).toBe("string")
    expect(typeof lookup(ta, key), `ta ${key}`).toBe("string")
  })

  it("every kind my_stock_ledger can return has a label", () => {
    const fn = migration.slice(migration.indexOf("create or replace function public.my_stock_ledger"))
    const kinds = new Set([...fn.matchAll(/then '([a-z_]+)'/g), ...fn.matchAll(/else '([a-z_]+)' end/g)].map((m) => m[1]))
    expect([...kinds].sort()).toEqual(["damaged", "delivered", "handed_over", "returned", "used"])
    for (const k of kinds) {
      expect(typeof lookup(en, `technician.myStock.kinds.${k}`), `en ${k}`).toBe("string")
      expect(typeof lookup(ta, `technician.myStock.kinds.${k}`), `ta ${k}`).toBe("string")
    }
  })

  it("every notification type the migration inserts has a label", () => {
    const types = new Set([...migration.matchAll(/'([a-z_]+)', '(?:Delivery|Warehouse)[^']*'/g)].map((m) => m[1]))
    expect(types.size).toBeGreaterThanOrEqual(2)
    for (const k of types) {
      expect(typeof lookup(en, `notifications.types.${k}`), `en ${k}`).toBe("string")
      expect(typeof lookup(ta, `notifications.types.${k}`), `ta ${k}`).toBe("string")
    }
  })

  it("D5 pay notice goes to both operation_admin and master", () => {
    const fn = migration.slice(migration.indexOf("create function public._trg_delivery_job_pay"), migration.indexOf("create trigger service_tickets_delivery_job_pay"))
    expect(fn).toContain("unnest(array['operation_admin', 'master']::public.user_role[])")
  })

  it("AC5: a reassignment void moves no stock (no stock-back movement left in the migration)", () => {
    expect(migration).not.toContain("delivery_back_to_technician")
    expect(migration).toContain("create function public._delivery_handover_void(p_id uuid, p_reason text)")
  })
})
