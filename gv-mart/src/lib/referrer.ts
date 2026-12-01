import { z } from "zod"
import type { DuplicateContactMatch } from "@/lib/duplicateContactWarning"

/**
 * Referral sources everywhere (build-docs/features/referral-sources.md).
 * Pure logic behind ReferrerField / QuickAddCustomerDialog, kept React-free
 * so vitest (plain Node, no jsdom) can exercise it.
 *
 * Walk-in / Lead are deliberately NOT kinds: they are Sources (how the
 * customer reached us), not people who referred them — owner decision 2026-11-26.
 */
export const REFERRER_KINDS = ["none", "technician", "staff", "customer", "other"] as const
export type ReferrerKind = (typeof REFERRER_KINDS)[number]

export type ReferrerValue = {
  kind: ReferrerKind
  /** profiles.id (technician/staff); on Sale/Complaint/AMC a technician is a technicians.id (finder credit). */
  userId: string
  /** customers.id — kind customer. */
  customerId: string
  /** Display name: the picked customer's, or typed (kind other). */
  name: string
  phone: string
}

export const EMPTY_REFERRER: ReferrerValue = { kind: "none", userId: "", customerId: "", name: "", phone: "" }

/**
 * What the "Referred by" chooser offers (owner 2026-12-01): only GV staff or a
 * Customer. "other" (free-text someone else) is no longer offered; it stays a
 * kind only so old leads/drafts that carry a typed name still show and save.
 */
export const DEFAULT_REFERRER_KINDS: readonly ReferrerKind[] = ["none", "technician", "staff", "customer"]

export type ReferrerChoice = "none" | "gv_staff" | "customer"
const CHOICE_ORDER: readonly ReferrerChoice[] = ["none", "gv_staff", "customer"]

/** Technician + staff are one "GV staff" choice; a legacy typed name ("other") shows under Customer. */
export function referrerChoice(kind: ReferrerKind): ReferrerChoice {
  if (kind === "technician" || kind === "staff") return "gv_staff"
  if (kind === "customer" || kind === "other") return "customer"
  return "none"
}

/** Chooser options for a screen's allowed kinds, always in the order None, GV staff, Customer. */
export function referrerChoices(kinds: readonly ReferrerKind[]): ReferrerChoice[] {
  const offered = new Set(kinds.filter((k) => k !== "other").map(referrerChoice))
  return CHOICE_ORDER.filter((c) => offered.has(c))
}

/** The kind a freshly picked choice starts as (GV staff settles on technician/staff once a person is picked). */
export function kindForChoice(choice: ReferrerChoice, kinds: readonly ReferrerKind[]): ReferrerKind {
  if (choice === "gv_staff") return kinds.includes("staff") ? "staff" : "technician"
  return choice
}

/** GV staff <option> values carry the kind, since a technician and a staff id live in different tables on some screens. */
export function encodeStaffOption(kind: "technician" | "staff", id: string): string {
  return `${kind}:${id}`
}
export function decodeStaffOption(value: string): { kind: "technician" | "staff"; id: string } | null {
  const i = value.indexOf(":")
  const kind = value.slice(0, i)
  const id = value.slice(i + 1)
  return i > 0 && id && (kind === "technician" || kind === "staff") ? { kind, id } : null
}

/** Switching kind wipes every field the new kind doesn't own, so stale data from a kind the user backed out of is never submitted. */
export function switchReferrerKind(current: ReferrerValue, kind: ReferrerKind): ReferrerValue {
  if (current.kind === kind) return current
  return { ...EMPTY_REFERRER, kind }
}

/** True when the search matched the form's own customer, which the picker hides (nobody refers themselves) — the UI then says why. */
export function isOwnCustomerHidden(results: readonly { id: string }[], excludeCustomerId?: string | null): boolean {
  return !!excludeCustomerId && results.some((c) => c.id === excludeCustomerId)
}

/** A referrer is only "set" once the chosen kind has its required field. */
export function isReferrerComplete(v: ReferrerValue): boolean {
  switch (v.kind) {
    case "technician":
    case "staff":
      return v.userId !== ""
    case "customer":
      return v.customerId !== ""
    case "other":
      return v.name.trim() !== ""
    default:
      return false
  }
}

// Same rules as lib/validation/customer.ts memberSchema (10-digit Indian mobile, starts 6-9).
export const quickAddCustomerSchema = z.object({
  name: z.string().trim().min(2, "customers.errors.nameRequired").max(120),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, "customers.errors.mobileInvalid"),
  area: z.string().trim().max(120).optional().or(z.literal("")),
  profession: z.string().trim().max(80).optional().or(z.literal("")), // same cap as the customer form
})
export type QuickAddCustomerInput = z.input<typeof quickAddCustomerSchema>

/** The existing customer (not lead) holding this mobile, if any — quick-add offers it instead of creating a duplicate. */
export function existingCustomerMatch(matches: DuplicateContactMatch[] | undefined | null): DuplicateContactMatch | null {
  return (matches ?? []).find((m) => m.source === "customer") ?? null
}

export type ReferrerRpcArgs = {
  p_referred_by_user_id: string | null
  p_referred_by_customer_id: string | null
  p_referred_by_name: string | null
  p_referred_by_phone: string | null
}

/**
 * Args for the *_with_referrer wrapper RPCs (20261228100000), or null when the
 * plain RPC should be called: no referrer, or a technician (who keeps the
 * original finder-credit path via p_referred_by_technician_id).
 */
export function nonTechnicianReferrerArgs(v: ReferrerValue | null | undefined): ReferrerRpcArgs | null {
  if (!v || !isReferrerComplete(v)) return null
  switch (v.kind) {
    case "staff":
      return { p_referred_by_user_id: v.userId, p_referred_by_customer_id: null, p_referred_by_name: null, p_referred_by_phone: null }
    case "customer":
      return { p_referred_by_user_id: null, p_referred_by_customer_id: v.customerId, p_referred_by_name: null, p_referred_by_phone: null }
    case "other":
      return { p_referred_by_user_id: null, p_referred_by_customer_id: null, p_referred_by_name: v.name.trim(), p_referred_by_phone: v.phone.trim() || null }
    default:
      return null
  }
}
