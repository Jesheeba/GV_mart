// Share an invoice PDF with the customer (invoice-share, 2026-12-19). Two ways, both with the PDF attached, never a link:
//   channel "phone"    → returns the PDF bytes; the app hands them to the phone's share sheet (staff's own WhatsApp).
//   channel "business" → sends the Meta-approved gvm_invoice_document template from GV Mart's WhatsApp number with the
//                        PDF as its document header (a 1-hour signed URL Meta fetches once).
// action "status" only reports whether the business way is ready (template approved with a document header).
// Who: a technician for the bill of his own job, within 24 h of creating it; master / operation_admin from Service.
// Every share needs the customer's consent and a number they confirmed; each one is logged in invoice_shares.
import { createClient } from "jsr:@supabase/supabase-js@2"
import { corsHeaders, handleCors } from "../_shared/cors.ts"
import { fullProductName } from "../_shared/invoice-pdf-model.ts"
import { buildInvoicePdf } from "../_shared/invoice-pdf.ts"
import {
  businessTemplateReady,
  canShareInvoice,
  INVOICE_TEMPLATE,
  invoiceFileRef,
  invoiceNumber,
  invoiceTemplateParams,
  MAX_SHARES_PER_WINDOW,
  normalizeMobile,
  SHARE_RATE_WINDOW_MS,
} from "../_shared/invoice-share-rules.ts"
import { sendMessage } from "../_shared/whatsapp.ts"

const BUCKET = "invoice-pdfs"
const SIGNED_URL_SECONDS = 60 * 60

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } })
}
const fail = (error: string, status: number, code?: string) => json({ error, code }, status)

type Body = { invoiceId?: string; action?: "status" | "share"; channel?: "phone" | "business"; mobile?: string; consent?: boolean }

Deno.serve(async (req) => {
  const preflight = handleCors(req)
  if (preflight) return preflight
  if (req.method !== "POST") return fail("Method not allowed", 405)

  const supabaseUrl = Deno.env.get("SUPABASE_URL")
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  if (!supabaseUrl || !serviceRoleKey) return fail("Server is not configured", 500)
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })

  const token = req.headers.get("Authorization")?.replace(/^Bearer /i, "")
  if (!token) return fail("Missing Authorization header", 401)
  const { data: userRes, error: userErr } = await admin.auth.getUser(token)
  if (userErr || !userRes?.user) return fail("Invalid or expired session", 401)
  const userId = userRes.user.id
  const { data: profile } = await admin.from("profiles").select("org_id, role, is_active").eq("id", userId).maybeSingle()
  if (!profile) return fail("Profile not found", 403)
  const orgId = profile.org_id as string

  let body: Body
  try {
    body = await req.json()
  } catch {
    return fail("Invalid JSON body", 400)
  }
  const invoiceId = body.invoiceId
  if (!invoiceId || !/^[0-9a-f-]{36}$/i.test(invoiceId)) return fail("invoiceId is required", 400)
  const action = body.action ?? "share"
  if (action !== "status" && action !== "share") return fail("Unknown action", 400)

  const { data: invoice, error: invErr } = await admin
    .from("invoices")
    .select("*, customers(name, mobile, addresses(full_address, is_primary)), invoice_items(item_type, item_id, qty, price, discount)")
    .eq("id", invoiceId)
    .eq("org_id", orgId)
    .maybeSingle()
  if (invErr) return fail("Could not load the invoice", 500)
  if (!invoice) return fail("Invoice not found", 404)
  if (invoice.cancelled_at) return fail("This invoice was cancelled", 409, "cancelled")

  // The bill's service ticket (if any): marks it a service bill and tells whose job it was.
  const { data: ticket } = await admin.from("service_tickets").select("id").eq("invoice_id", invoiceId).eq("org_id", orgId).maybeSingle()
  // invoice_id on an installation ticket can be the sale bill it came from; only a 'spare' bill is the visit's own bill.
  const isServiceBill = !!ticket && invoice.type === "spare"
  let isOwnJob = false
  if (profile.role === "technician" && isServiceBill && ticket) {
    const { data: tech } = await admin.from("technicians").select("id").eq("profile_id", userId).eq("is_active", true).maybeSingle()
    if (tech) {
      const { count } = await admin.from("appointments").select("id", { count: "exact", head: true }).eq("ticket_id", ticket.id).eq("technician_id", tech.id)
      isOwnJob = (count ?? 0) > 0
    }
  }
  const access = canShareInvoice({ role: profile.role, isActive: profile.is_active, isOwnJob, invoiceCreatedAt: invoice.created_at, now: Date.now() })
  if (!access.ok) return fail("You can't share this invoice", 403, access.reason)

  const { data: templateRows } = await admin
    .from("whatsapp_wasi_templates")
    .select("wasi_name, status, header_type, synced_at")
    .eq("org_id", orgId)
    .eq("wasi_name", INVOICE_TEMPLATE)
  const businessReady = businessTemplateReady(templateRows ?? [], Date.now())
  const customer = invoice.customers as { name: string; mobile: string | null; addresses: { full_address: string | null; is_primary: boolean }[] } | null

  if (action === "status") return json({ businessReady, customerMobile: normalizeMobile(customer?.mobile), invoiceNo: invoiceNumber(invoice) })

  // ── share ──
  const channel = body.channel
  if (channel !== "phone" && channel !== "business") return fail("channel must be phone or business", 400)
  if (body.consent !== true) return fail("The customer's consent is required", 400, "no_consent")
  const to = normalizeMobile(body.mobile)
  if (!to) return fail("Enter a valid 10-digit mobile number", 400, "bad_mobile")
  if (channel === "business" && !businessReady) return fail("GV Mart WhatsApp can't send invoices yet", 409, "template_not_ready")

  const since = new Date(Date.now() - SHARE_RATE_WINDOW_MS).toISOString()
  const { count: recent } = await admin.from("invoice_shares").select("id", { count: "exact", head: true }).eq("invoice_id", invoiceId).gte("created_at", since)
  if ((recent ?? 0) >= MAX_SHARES_PER_WINDOW) return fail("This invoice was shared several times just now. Try again in a few minutes.", 429, "rate_limited")

  // ── build the PDF from the stored bill ──
  const items = (invoice.invoice_items ?? []) as { item_type: string; item_id: string; qty: number; price: number; discount: number }[]
  const names = new Map<string, string>()
  const productIds = [...new Set(items.filter((i) => i.item_type === "product").map((i) => i.item_id))]
  const spareIds = [...new Set(items.filter((i) => i.item_type === "spare").map((i) => i.item_id))]
  if (productIds.length) {
    const { data } = await admin.from("products").select("id, name, brands(name), models(name)").eq("org_id", orgId).in("id", productIds)
    for (const p of (data ?? []) as unknown as { id: string; name: string; brands: { name: string } | null; models: { name: string } | null }[])
      names.set(p.id, fullProductName(p.name, p.brands?.name, p.models?.name))
  }
  if (spareIds.length) {
    const { data } = await admin.from("spares").select("id, name").eq("org_id", orgId).in("id", spareIds)
    for (const s of (data ?? []) as { id: string; name: string }[]) names.set(s.id, s.name)
  }
  const { data: org } = await admin.from("organizations").select("name, address, phone, gst_no").eq("id", orgId).single()
  if (!org) return fail("Could not load organization details", 500)
  const address = customer?.addresses?.find((a) => a.is_primary) ?? customer?.addresses?.[0]

  let pdf: Uint8Array
  try {
    pdf = await buildInvoicePdf({
      orgName: org.name,
      orgAddress: org.address,
      orgPhone: org.phone,
      orgGstNo: org.gst_no,
      invoiceNo: invoiceNumber(invoice),
      invoiceDate: invoice.created_at,
      customerName: customer?.name ?? "Customer",
      customerMobile: customer?.mobile ?? null,
      customerAddress: address?.full_address ?? null,
      customerGstNo: invoice.customer_gst_no,
      lines: items.map((i) => ({ name: names.get(i.item_id) ?? i.item_type, qty: Number(i.qty), price: Number(i.price), discount: Number(i.discount) })),
      isServiceBill,
      deliveryCharge: Number(invoice.delivery_charge ?? 0),
      subtotal: Number(invoice.subtotal),
      discount: Number(invoice.discount),
      gst: Number(invoice.gst),
      gstInclusive: invoice.gst_inclusive,
      total: Number(invoice.total),
      exchangeValue: Number(invoice.exchange_value ?? 0),
      amountPaid: Number(invoice.amount_paid),
      paymentMethod: invoice.payment_method,
    })
  } catch (e) {
    console.error("invoice-share: PDF build failed", e)
    return fail("Could not build the PDF", 500)
  }

  // Kept so office can re-share later without a rebuild; private bucket, never a public link.
  const path = `${orgId}/${invoice.id}.pdf`
  const { error: upErr } = await admin.storage.from(BUCKET).upload(path, pdf, { contentType: "application/pdf", upsert: true })
  if (upErr) {
    console.error("invoice-share: upload failed", upErr.message)
    return fail("Could not store the PDF", 500)
  }
  await admin.from("invoices").update({ pdf_path: path, pdf_generated_at: new Date().toISOString() }).eq("id", invoice.id).eq("org_id", orgId)

  const logShare = (outboxId: string | null) =>
    admin.from("invoice_shares").insert({ org_id: orgId, invoice_id: invoice.id, to_mobile: to, channel, consent_confirmed: true, shared_by: userId, outbox_id: outboxId })

  if (channel === "phone") {
    const { error: logErr } = await logShare(null)
    if (logErr) return fail("Could not record the share", 500)
    // octet-stream so supabase-js hands the client a Blob (it reads other types as text).
    return new Response(new Blob([pdf as BlobPart], { type: "application/octet-stream" }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="GV-MART-Invoice-${invoiceFileRef(invoiceNumber(invoice))}.pdf"` },
    })
  }

  const { data: signed, error: signErr } = await admin.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS)
  if (signErr || !signed?.signedUrl) return fail("Could not prepare the PDF for sending", 500)
  const params = invoiceTemplateParams({ id: invoice.id, invoiceNo: invoice.invoice_no, createdAt: invoice.created_at, total: Number(invoice.total), customerName: customer?.name ?? "" })
  let result
  try {
    result = await sendMessage(admin, {
      orgId,
      to,
      customerId: invoice.customer_id,
      template: "invoice.share",
      body: `Invoice ${params.invoice_number} for Rs. ${params.amount} (PDF attached)`,
      type: "template",
      refType: "invoice",
      refId: invoice.id,
      purpose: "notification",
      templateSend: { templateName: INVOICE_TEMPLATE, headerMediaUrl: signed.signedUrl, params },
    })
  } catch (e) {
    console.error("invoice-share: send threw", e instanceof Error ? e.message : String(e))
    return fail("WhatsApp send failed", 502)
  }
  await logShare(result.outboxId)
  // The outbox row is the truth (a test-mode block or a stub run returns dispatched=false without an error field).
  const { data: row } = await admin.from("whatsapp_outbox").select("status, error, wa_message_id").eq("id", result.outboxId).maybeSingle()
  if (row?.wa_message_id) return json({ sent: true, error: null })
  const detail = row?.error ?? result.error ?? "not_dispatched"
  const code = detail.includes("test_mode") ? "test_mode" : "not_sent"
  return json({ sent: false, error: "GV Mart WhatsApp did not send it", code, detail }, 502)
})
