import { supabase } from "@/lib/supabase"

// Public, no-login customer rating (build-docs/features/customer-whatsapp-rating.md). Talks only to the rate-visit
// Edge Function; the token from the WhatsApp link is the credential. No table or RPC is reachable from here.

export type RatingLinkView =
  | { status: "invalid" }
  | { status: "expired" }
  | { status: "open"; customer_name: string | null; technician_name: string | null; complaint: string | null }
  | { status: "rated"; stars: number; google_review_url: string | null }

export type RatingSubmitResult =
  | { status: "ok"; google_review_url: string | null }
  | { status: "invalid" | "expired" | "already_rated" | "not_completed" }

export type RatePageState =
  | { kind: "form"; customerName: string | null; technicianName: string | null; complaint: string | null }
  | { kind: "thanks"; googleUrl: string | null }
  | { kind: "rated"; stars: number; googleUrl: string | null }
  | { kind: "invalid" }
  | { kind: "expired" }

/** What the /rate/:token page shows, from the link view and the last submit result (pure, unit-tested). */
export function ratePageState(view: RatingLinkView, result: RatingSubmitResult | null): RatePageState {
  if (result?.status === "ok") return { kind: "thanks", googleUrl: result.google_review_url }
  if (result?.status === "invalid" || result?.status === "not_completed") return { kind: "invalid" }
  if (result?.status === "expired") return { kind: "expired" }
  if (view.status === "invalid" || view.status === "expired") return { kind: view.status }
  if (view.status === "rated") return { kind: "rated", stars: view.stars, googleUrl: view.google_review_url }
  // already_rated: the page refetches the view, which then comes back "rated"; until then keep the form.
  return { kind: "form", customerName: view.customer_name, technicianName: view.technician_name, complaint: view.complaint }
}

export async function getRatingLinkView(token: string): Promise<RatingLinkView> {
  const { data, error } = await supabase.functions.invoke<RatingLinkView>(`rate-visit?t=${encodeURIComponent(token)}`, { method: "GET" })
  if (error || !data) throw error ?? new Error("rate-visit: empty response")
  return data
}

export async function submitRatingViaLink(input: { token: string; stars: number; review: string }): Promise<RatingSubmitResult> {
  const { data, error } = await supabase.functions.invoke<RatingSubmitResult>("rate-visit", {
    body: { t: input.token, stars: input.stars, review: input.review },
  })
  if (error || !data) throw error ?? new Error("rate-visit: empty response")
  return data
}

/** Reporting only — best effort, never blocks opening the Google page. */
export async function markGoogleOpened(token: string): Promise<void> {
  await supabase.functions.invoke("rate-visit", { body: { t: token, action: "google_opened" } })
}
