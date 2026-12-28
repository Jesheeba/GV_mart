import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom"
import { Loader2, Plus, Search } from "lucide-react"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { DraftBanner } from "@/components/shared/DraftBanner"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { GstModeToggle } from "@/components/shared/GstModeToggle"
import { ProductPicker, SparePicker } from "@/components/shared/ItemPicker"
import { QuoteAdvanceField } from "@/components/shared/QuoteAdvanceField"
import { QuoteClausesEditor } from "@/components/shared/QuoteClausesEditor"
import { QuotePrintSheet } from "@/components/shared/QuotePrintSheet"
import { QuoteRowsEditor } from "@/components/shared/QuoteRowsEditor"
import { SegButton } from "@/components/shared/SegButton"
import { UnsavedChangesGuard } from "@/components/shared/UnsavedChangesGuard"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { DatePicker } from "@/components/ui/date-picker"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { useLogLeadActivity, useUpdateLeadStatus } from "@/hooks/useAutomation"
import { useCustomerAutocomplete } from "@/hooks/useCustomers"
import { useLocalDraft } from "@/hooks/useLocalDraft"
import { productsHooks, quoteClausesHooks, sparesHooks, useSettings } from "@/hooks/useMasters"
import { useProfile } from "@/hooks/useProfile"
import { useCreateQuotation, useQuotation, useRecentQuoteContents, useUpdateQuotation } from "@/hooks/useQuotations"
import { useOrganization } from "@/hooks/useSales"
import { productSearchLabel } from "@/lib/productSearch"
import {
  addCatalogLine, cartItems, catalogKey, draftFromQuotation, emptyDraft, lineDetails, lineSuggestions, quoteContent, quoteFigures, quoteProblem, removeLine,
  type DraftLine, type QuoteContent, type QuoteDraft,
} from "@/lib/quoteBuilder"
import { parseAdvance, type ClauseKind, type QuoteClause } from "@/lib/quoteTemplate"
import { defaultGstMode, formatCurrency, gstModeParts, type GstMode } from "@/lib/sale-calc"
import { cn, errorMessage } from "@/lib/utils"
import type { QuotationDetail } from "@/services/quotations"
import type { Enums, Json, Tables } from "@/types/database"
import { QuotationDiscountField, QuotationTotals, type DiscountState } from "./QuotationDiscountField"
import { Block, QuoteLineCard } from "./QuoteLineCard"
import { QuoteQuickAdd } from "./QuoteQuickAdd"

const DRAFT_KEY = "gv_mart_draft:admin_new_quotation"

// Set by LeadDetailPanel's "Create Quotation" quick action. `customerId` is null for a lead without a customer record.
type QuotationNavState = {
  leadId?: string
  customerId?: string | null
  name?: string | null
  mobile?: string | null
  status?: Enums<"lead_status">
  /** Every product/spare the enquiry asked for: the quotation starts with them. */
  items?: { productId?: string | null; spareId?: string | null; qty?: number | null }[]
}
type Customer = { id: string | null; name: string; mobile: string | null }
type FormDraft = { customer: Customer | null; validUntil: string; draft: QuoteDraft; discount: DiscountState; gstMode: GstMode | null }
type Products = Awaited<ReturnType<typeof import("@/services/masters").listProducts>>

/** /admin/quotations/new and /admin/quotations/:id/edit. Loads everything first, so the editor starts from complete data. */
export function QuotationFormPage() {
  const { t } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const quotation = useQuotation(orgId, id)
  const products = productsHooks.useList(orgId)
  const spares = sparesHooks.useList(orgId)
  const clauses = quoteClausesHooks.useList(orgId)
  const settings = useSettings(orgId)
  const needed = [products, spares, clauses, settings, ...(id ? [quotation] : [])]

  if (needed.some((q) => q.isError && !q.data)) {
    return <FullPageError message={t("quotations.error.loadFailed")} onRetry={() => needed.forEach((q) => q.isError && q.refetch())} retryLabel={t("common.retry")} />
  }
  if (!orgId || !products.data || !spares.data || !clauses.data || !settings.data || (id && !quotation.data)) return <FullPageLoader label={t("common.loading")} />
  if (quotation.data && quotation.data.status !== "open") return <Navigate to={`/admin/quotations/${id}`} replace />
  return (
    <QuoteEditor key={id ?? "new"} orgId={orgId} isMaster={profile?.role === "master"} quotation={id ? quotation.data : undefined}
      products={products.data} spares={spares.data} clauses={clauses.data} settings={settings.data} />
  )
}

function QuoteEditor({ orgId, isMaster, quotation, products, spares, clauses, settings }: {
  orgId: string
  isMaster: boolean
  quotation: QuotationDetail | undefined
  products: Products
  spares: Tables<"spares">[]
  clauses: Tables<"quote_clauses">[]
  settings: Tables<"settings">
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const navigate = useNavigate()
  const navState = (useLocation().state as QuotationNavState | null) ?? null
  const leadId = quotation ? null : (navState?.leadId ?? null)
  const { data: org } = useOrganization(orgId)
  // Only a help while typing: until it loads, or if it fails, the products' own lines are suggested.
  const { data: past = [] } = useRecentQuoteContents(orgId)

  const activeClauses = clauses.filter((c) => c.is_active)
  const toClause = (c: Tables<"quote_clauses">): QuoteClause => ({ kind: c.kind as ClauseKind, title: c.title, body: c.body })

  // The starting point; also what "unsaved changes" compares with.
  const [start] = useState<FormDraft>(() => {
    if (quotation) {
      const person = quotation.customers ?? quotation.leads
      return {
        customer: person ? { id: quotation.customer_id, name: person.name, mobile: person.mobile } : null,
        validUntil: quotation.valid_until ?? "",
        draft: draftFromQuotation(quotation),
        discount: { enabled: quotation.discount_amount > 0, amount: quotation.discount_amount > 0 ? String(quotation.discount_amount) : "", reason: quotation.discount_reason ?? "" },
        gstMode: null,
      }
    }
    let draft = emptyDraft(activeClauses.filter((c) => c.is_default).map(toClause))
    for (const item of navState?.items ?? []) {
      const qty = Math.max(1, Math.floor(item.qty ?? 1))
      const p = products.find((x) => x.id === item.productId)
      const s = spares.find((x) => x.id === item.spareId)
      if (p) draft = addCatalogLine(draft, { itemType: "product", itemId: p.id, name: productSearchLabel(p), qty }, p)
      if (s) draft = addCatalogLine(draft, { itemType: "spare", itemId: s.id, name: s.name, qty })
    }
    return {
      customer: navState?.customerId || leadId ? { id: navState?.customerId ?? null, name: navState?.name ?? "", mobile: navState?.mobile ?? null } : null,
      validUntil: "", draft, discount: { enabled: false, amount: "", reason: "" }, gstMode: null,
    }
  })
  const [form, setForm] = useState(start)
  const patch = (p: Partial<FormDraft>) => setForm((f) => ({ ...f, ...p }))
  const { customer, validUntil, draft, discount } = form
  const setDraft = (d: QuoteDraft) => patch({ draft: d })
  const patchLine = (key: string, p: Partial<DraftLine>) => setForm((f) => ({ ...f, draft: { ...f.draft, lines: f.draft.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) } }))
  const setShow = (p: Partial<QuoteDraft["show"]>) => setDraft({ ...draft, show: { ...draft.show, ...p } })

  // Kept on this device while typing, for a plain New Quotation only (not one started from a lead).
  const local = useLocalDraft<FormDraft>(!quotation && !leadId && !navState?.customerId ? DRAFT_KEY : null, form)
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    if (!local.restoredDraft?.draft?.lines?.length) return
    setForm(local.restoredDraft)
    setRestored(true)
  }, [local.restoredDraft])

  const [search, setSearch] = useState(customer && !customer.id ? customer.name || customer.mobile || "" : "")
  const customerResults = useCustomerAutocomplete(orgId, search)
  const [reason, setReason] = useState("")
  const [tried, setTried] = useState(false)
  const [quickAdd, setQuickAdd] = useState(false)
  const [preview, setPreview] = useState(false)
  const [savedId, setSavedId] = useState<string | null>(null)

  const createQuotation = useCreateQuotation()
  const updateQuotation = useUpdateQuotation()
  const logLeadActivity = useLogLeadActivity()
  const updateLeadStatus = useUpdateLeadStatus()
  const updateProduct = productsHooks.useUpdate()
  const updateSpare = sparesHooks.useUpdate()
  const saving = createQuotation.isPending || updateQuotation.isPending
  const saveError = createQuotation.error ?? updateQuotation.error

  const activeProducts = useMemo(() => products.filter((p) => p.is_active), [products])
  const activeSpares = useMemo(() => spares.filter((s) => s.is_active), [spares])
  const prices = useMemo(
    () => new Map([...products.map((p) => [catalogKey("product", p.id), Number(p.price)] as const), ...spares.map((s) => [catalogKey("spare", s.id), Number(s.price)] as const)]),
    [products, spares]
  )

  // GST: chosen on a new quotation, fixed on a saved one.
  const gstMode = form.gstMode ?? defaultGstMode(settings.prices_include_gst)
  const gstRate = Number(settings.gst_rate)
  const chosen = gstModeParts(gstMode, gstRate)
  const gst = quotation ? { inclusive: quotation.gst_inclusive, none: !!quotation.no_gst } : { inclusive: chosen.gstInclusive as boolean | null, none: chosen.noGst }

  const defaultAdvance = parseAdvance(settings.quote_advance_type ?? "", String(settings.quote_advance_value ?? ""))
  const figures = quoteFigures(draft, {
    prices, products, discount, maxPercent: Number(settings.discount_admin_max),
    defaultAdvance: defaultAdvance === "invalid" ? null : defaultAdvance,
    gst: { rate: gst.none ? 0 : gstRate, inclusive: gst.inclusive },
  })
  const content = quoteContent(draft, figures)
  const problem = quoteProblem(draft, figures)
  const noCustomer = !quotation && !customer?.id && !leadId
  const message = noCustomer
    ? t("quotations.builder.errorCustomer")
    : problem
      ? t(problem.key, { ...problem.params, max: problem.params?.max != null ? formatCurrency(Number(problem.params.max)) : undefined })
      : quotation && !reason.trim()
        ? t("quotations.edit.reasonRequired")
        : null
  const dirty = JSON.stringify(form) !== JSON.stringify(start)

  function addItem(itemType: Enums<"item_type">, itemId: string, name: string) {
    // Taken off and added again in the same edit: the server still has the quoted line, so bring that one back.
    const before = start.draft.lines.find((l) => l.id && l.itemType === itemType && l.itemId === itemId)
    if (before && !draft.lines.some((l) => l.itemType === itemType && l.itemId === itemId)) return setDraft({ ...draft, lines: [...draft.lines, { ...before, qty: 1 }] })
    setDraft(addCatalogLine(draft, { itemType, itemId, name }, itemType === "product" ? products.find((p) => p.id === itemId) : undefined))
  }
  function matchLine(key: string, productId: string) {
    if (draft.lines.some((l) => l.itemType === "product" && l.itemId === productId)) return toast.error(t("quotations.builder.alreadyOnQuote"))
    patchLine(key, { itemId: productId, itemType: "product", savedCatalogPrice: undefined })
  }
  async function savePrice(line: DraftLine, price: number) {
    try {
      await (line.itemType === "product" ? updateProduct : updateSpare).mutateAsync({ id: line.itemId!, patch: { price } })
      toast.success(t("quotations.builder.priceSaved"))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  // Navigate from an effect, once the "unsaved changes" guard has seen the save.
  useEffect(() => {
    if (savedId) navigate(`/admin/quotations/${savedId}`, { replace: true })
  }, [savedId, navigate])

  const busy = useRef(false)
  async function save() {
    setTried(true)
    if (message || busy.current) return
    busy.current = true
    const discountReason = figures.discount > 0 ? discount.reason.trim() : null
    const items = cartItems(draft)
    try {
      if (quotation) {
        await updateQuotation.mutateAsync({ id: quotation.id, items, discountAmount: figures.discount, discountReason, validUntil: validUntil || null, reason: reason.trim(), content: content as Json })
        setSavedId(quotation.id)
        return
      }
      const id = await createQuotation.mutateAsync({
        orgId, customerId: customer?.id ?? null, leadId, validUntil: validUntil || null, items,
        gstInclusive: chosen.gstInclusive, noGst: chosen.noGst, discountAmount: figures.discount, discountReason, content: content as Json,
      })
      local.clearDraft()
      if (leadId) {
        // The quotation exists by now, so a failure here must not look like a failed save.
        try {
          await logLeadActivity.mutateAsync({ leadId, type: "quotation_created", note: null })
          if (navState?.status === "new" || navState?.status === "contacted") await updateLeadStatus.mutateAsync({ leadId, status: "quoted" })
        } catch {
          // ignore
        }
      }
      setSavedId(id)
    } catch {
      // shown from saveError below
    } finally {
      busy.current = false
    }
  }

  const advance = figures.advance && figures.advance !== "invalid" ? figures.advance : null
  const advanceAmount = advance ? (advance.type === "amount" ? advance.value : Math.round(figures.payable * advance.value) / 100) : 0

  return (
    <div className="mx-auto max-w-6xl space-y-4 pt-2">
      <UnsavedChangesGuard when={(!!quotation || !!leadId) && dirty && !savedId} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-text">{t(quotation ? "quotations.edit.title" : "quotations.form.title")}</h1>
        <div className="flex gap-[3px] rounded-full border border-border bg-surface-alt p-1 lg:hidden">
          <SegButton active={!preview} onClick={() => setPreview(false)}>{t("common.edit")}</SegButton>
          <SegButton active={preview} onClick={() => setPreview(true)}>{t("quotations.builder.preview")}</SegButton>
        </div>
      </div>
      {!quotation && restored ? (
        <DraftBanner restored autosaveNote="" restoredNote={t("quotations.builder.draftRestored")} discardLabel={t("quotations.builder.draftDiscard")} discardWarning={t("quotations.builder.draftWarning")}
          confirmDiscardLabel={t("quotations.builder.draftDiscard")} cancelLabel={t("common.cancel")}
          onConfirmDiscard={() => { local.discardDraft(); setForm(start); setSearch(""); setRestored(false) }} />
      ) : null}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className={cn("min-w-0 space-y-4", preview && "hidden lg:block")}>
          <Card className="gap-3 px-5">
            {quotation ? (
              <p className="text-sm text-text"><b>{customer?.name}</b> <span className="text-text-muted">{customer?.mobile}</span></p>
            ) : (
              <>
                <Label htmlFor="quote-customer">{t("sales.customer.searchLabel")}</Label>
                <Autocomplete
                  id="quote-customer"
                  value={customer?.id ? [customer.name, customer.mobile].filter(Boolean).join(" — ") : search}
                  onChange={(v) => {
                    setSearch(v)
                    if (customer?.id) patch({ customer: leadId ? { id: null, name: navState?.name ?? "", mobile: navState?.mobile ?? null } : null })
                  }}
                  suggestions={customerResults.data ?? []}
                  loading={customerResults.isFetching}
                  icon={<Search className="size-4" />}
                  placeholder={t("sales.customer.searchPlaceholder")}
                  emptyMessage={t("common.noData")}
                  ariaInvalid={tried && noCustomer}
                  getKey={(c) => c.id}
                  getLabel={(c) => (
                    <span>
                      <span className="font-medium">{c.name}</span> <span className="text-text-muted">{c.mobile}</span>
                    </span>
                  )}
                  onSelect={(c) => patch({ customer: { id: c.id, name: c.name, mobile: c.mobile } })}
                />
                {leadId && !customer?.id ? <p className="px-1 text-xs text-text-muted">{t("quotations.form.leadNoCustomerHint")}</p> : null}
              </>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="validUntil">{t("quotations.form.validUntil")}</Label>
              <DatePicker id="validUntil" value={validUntil} onChange={(v) => patch({ validUntil: v })} className="w-48" />
            </div>
          </Card>

          <Card className="gap-3 px-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-text">{t("quotations.form.itemsTitle")}</h2>
              <Button size="sm" variant="outline" onClick={() => setQuickAdd(true)}><Plus className="size-3.5" />{t("quotations.builder.quick.title")}</Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <ProductPicker products={activeProducts} value="" placeholder={t("sales.items.selectProduct")} renderMeta={(p) => formatCurrency(Number(p.price))}
                onChange={(id) => { const p = products.find((x) => x.id === id); if (p) addItem("product", id, productSearchLabel(p)) }}
                quickAdd={{ orgId, onAdded: (item) => addItem("product", item.id, item.name) }} />
              <SparePicker spares={activeSpares} value="" placeholder={t("sales.items.selectSpare")} renderMeta={(s) => formatCurrency(Number(s.price))}
                onChange={(id) => { const s = spares.find((x) => x.id === id); if (s) addItem("spare", id, s.name) }}
                quickAdd={{ orgId, onAdded: (item) => addItem("spare", item.id, item.name) }} />
            </div>
            {draft.lines.length === 0 ? <p className="text-sm text-text-muted">{t("quotations.builder.noItems")}</p> : null}
            {figures.lines.map((f) => (
              <QuoteLineCard key={f.line.key} figure={f} orgId={orgId} products={activeProducts} onChange={(p) => patchLine(f.line.key, p)} onRemove={() => setDraft(removeLine(draft, f.line.key, products))}
                onMatch={(productId) => matchLine(f.line.key, productId)} onSavePrice={isMaster && f.line.itemId ? (price) => savePrice(f.line, price) : undefined} />
            ))}
          </Card>

          <Card className="gap-4 px-5">
            {(["inclusions", "exclusions"] as const).map((k) => (
              <Block key={k} title={t(`quoteTemplate.${k}`)} show={draft.show[k]} onShow={(v) => setShow({ [k]: v })}>
                <QuoteRowsEditor title={t(`quoteTemplate.${k}`)} hideTitle rows={draft[k]} onChange={(rows) => setDraft({ ...draft, [k]: rows })}
                  suggestions={lineSuggestions(k, activeProducts, past as QuoteContent[], draft)
                    .map((s) => ({ text: s.text, note: s.other ? t(`quoteTemplate.${k === "inclusions" ? "exclusions" : "inclusions"}`) : undefined }))} />
              </Block>
            ))}
          </Card>

          {draft.lines.length ? (
            <Card className="gap-3 px-5">
              <QuotationDiscountField value={discount} onChange={(d) => patch({ discount: d })} max={figures.limitMax} maxPercent={Number(settings.discount_admin_max)} problem={figures.discountProblem} />
              {figures.cut > 0 ? <p className="px-1 text-xs text-text-muted">{t("quotations.builder.limit", { used: formatCurrency(figures.limitUsed), max: formatCurrency(figures.limitMax) })}</p> : null}
              {quotation ? null : <div className="border-t border-border pt-3"><GstModeToggle value={gstMode} onChange={(m) => patch({ gstMode: m })} /></div>}
              <QuotationTotals subtotal={figures.subtotal} discount={figures.discount} gst={figures.gst} total={figures.payable}
                gstLabel={gst.none ? t("sales.gst.notCharged") : gst.inclusive ? t("sales.gst.includedLine", { rate: gstRate }) : t("sales.summary.gst", { rate: gstRate })} />
            </Card>
          ) : null}

          <Card className="gap-4 px-5">
            <Block title={t("quoteTemplate.advance")} show={draft.show.advance} onShow={(advance) => setShow({ advance })}>
              <QuoteAdvanceField id="quote-advance" draft={figures.advanceDraft} onChange={(d) => setDraft({ ...draft, advance: d })} emptyLabel={t("quoteTemplate.noAdvance")} />
              {advance ? <p className="text-sm text-text">{t("quotations.builder.advanceLine", { advance: formatCurrency(advanceAmount), balance: formatCurrency(figures.payable - advanceAmount) })}</p> : null}
              {figures.advanceConflict ? <p role="status" className="text-xs text-warning">{t("quotations.builder.advanceConflict")}</p> : null}
              {advance && advanceAmount > figures.payable && draft.lines.length ? <p role="alert" className="text-xs text-danger">{t("quotations.builder.errorAdvanceTooHigh")}</p> : null}
            </Block>
            <Block title={t("quotations.builder.terms")} show={draft.show.terms} onShow={(terms) => setShow({ terms })}>
              <QuoteClausesEditor clauses={draft.terms} onChange={(terms) => setDraft({ ...draft, terms })} />
              {activeClauses.length ? (
                <select aria-label={t("quotations.builder.addSaved")} value="" className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text"
                  onChange={(e) => { const c = activeClauses.find((x) => x.id === e.target.value); if (c) setDraft({ ...draft, terms: [...draft.terms, toClause(c)] }) }}>
                  <option value="">{t("quotations.builder.addSaved")}</option>
                  {activeClauses.map((c) => <option key={c.id} value={c.id}>{c.title}: {c.body.slice(0, 60)}</option>)}
                </select>
              ) : null}
            </Block>
          </Card>

          {quotation ? (
            <Card className="gap-1.5 px-5">
              <Label htmlFor="quote-edit-reason">{t("quotations.edit.reasonLabel")}</Label>
              <Input id="quote-edit-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("quotations.edit.reasonPlaceholder")} aria-invalid={(tried && !reason.trim()) || undefined} />
            </Card>
          ) : null}

          {tried && message ? <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{message}</p> : null}
          {saveError ? <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{errorMessage(saveError)}</p> : null}
          <div className="flex justify-between">
            <Button variant="outline" onClick={() => navigate(-1)}>{t("common.cancel")}</Button>
            <Button disabled={saving} onClick={save}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {t(quotation ? "common.save" : "quotations.form.create")}
            </Button>
          </div>
        </div>

        <aside aria-label={t("quotations.builder.preview")} className={cn("min-w-0 lg:sticky lg:top-0 lg:block lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto", !preview && "hidden")}>
          <div className="overflow-x-auto rounded-xl border border-border bg-white p-4">
            <div className="min-w-[440px]">
              <QuotePrintSheet org={org} quotationNo={quotation ? quotation.id.slice(0, 8).toUpperCase() : null} date={quotation?.created_at ?? new Date().toISOString()} validUntil={validUntil || null} customer={customer}
                lines={figures.lines.map(({ line, price, priceOk }) => ({ key: line.key, name: line.name, qty: line.qty, price: priceOk ? price : 0, details: lineDetails(line) }))}
                content={content} discount={figures.discount} gst={{ rate: gstRate, ...gst }} />
            </div>
          </div>
        </aside>
      </div>
      {quickAdd ? <QuoteQuickAdd orgId={orgId} draft={draft} onChange={setDraft} onCatalogItem={(item) => addItem("product", item.id, item.name)} onClose={() => setQuickAdd(false)} /> : null}
    </div>
  )
}
