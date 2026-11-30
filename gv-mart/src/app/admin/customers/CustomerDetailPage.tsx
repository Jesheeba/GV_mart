import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { useNavigate, useParams } from "react-router-dom"
import { BatteryCharging, ChevronLeft, Cog, Droplet, FlaskConical, History, MapPin, MessageCircle, Package, Pencil, Phone, ShieldCheck, Star, Trash2, UserPlus, Users, Wind, Wrench, Zap } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { StatusDot, type StatusTone } from "@/components/shared/StatusDot"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { PreferredLanguageSelect } from "@/components/shared/PreferredLanguageSelect"
import { AddressPinPreview } from "@/components/shared/AddressPinDialog"
import { useToast } from "@/components/ui/toast-context"
import {
  useCustomer,
  useCustomerExemptionWindows,
  useCustomerLifetimeSummary,
  useCustomerMeasuredWaterReading,
  useCustomerProducts,
  useCustomerSpares,
  useCustomerTdsSuggestion,
  useCustomerTimeline,
  useSetCustomerPreferredLanguage,
} from "@/hooks/useCustomers"
import { useWhatsappOutboxForCustomer } from "@/hooks/useAutomation"
import { useReferrersForCustomers } from "@/hooks/useReferrals"
import { useProfile } from "@/hooks/useProfile"
import { useCustomerRentalContracts, useMarkRentalReturned } from "@/hooks/useRentals"
import { avatarPalette, initials } from "@/lib/avatar"
import { addressLocalityText, pinStatus } from "@/lib/address"
import { getCustomerName, getLatestAddressLocationEvent } from "@/services/customers"
import { formatDate, formatDateTime } from "@/lib/formatDate"
import { formatCurrency } from "@/lib/sale-calc"
import { formatDurationMinutes } from "@/lib/visit-duration"
import { cn } from "@/lib/utils"
import type { Enums } from "@/types/database"
import type { CustomerTimelineEntry } from "@/services/customers"
import { canEditCustomerRecord, canEditWaterHousehold, familyRatio } from "@/lib/validation/customer"
import { ExemptionWindowsPanel } from "./ExemptionWindowsPanel"
import { FamilyMembersPanel } from "./FamilyMembersPanel"
import { GoogleAccountLinkPanel } from "./GoogleAccountLinkPanel"
import { MergeAutoCustomerPanel } from "./MergeAutoCustomerPanel"
import { WaterHouseholdPanel, waterValuesFromCustomer } from "./WaterHouseholdPanel"
import { TdsSuggestionDialog } from "./TdsSuggestionDialog"
import { DeleteCustomerDialog } from "./DeleteCustomerDialog"
import { productExtraParts } from "@/lib/productSearch"

const AMC_STATUS_TONE: Record<string, StatusTone> = { active: "success", due_soon: "warning", expired: "danger" }

const CATEGORY_STYLE: Record<Enums<"brand_category">, { icon: typeof Droplet; bg: string; fg: string }> = {
  ro: { icon: Droplet, bg: "#E6EEFC", fg: "#2E6BE6" },
  ac: { icon: Wind, bg: "#FDE7DD", fg: "#F5612C" },
  inverter: { icon: BatteryCharging, bg: "#F0EBE3", fg: "#1A1A1A" },
  battery: { icon: BatteryCharging, bg: "#E2F3EA", fg: "#16855B" },
}

function EmptyTab({ icon: Icon, label }: { icon: typeof Package; label: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-surface-alt text-text-muted">
        <Icon className="size-5" />
      </span>
      <p className="text-sm text-text-muted">{label}</p>
    </div>
  )
}

function ProductCard({
  icon: Icon,
  iconBg,
  iconFg,
  title,
  subtitle,
  coverage,
}: {
  icon: typeof Package
  iconBg: string
  iconFg: string
  title: string
  subtitle: string
  coverage: { tone: StatusTone; label: string } | { plain: string }
}) {
  return (
    <div className="flex items-center gap-3.5 rounded-[18px] border border-border bg-surface p-4.5 shadow-[0_1px_2px_rgba(26,26,26,.04)]">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-[13px]" style={{ background: iconBg, color: iconFg }}>
        <Icon className="size-5.5" strokeWidth={1.6} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-bold text-text">{title}</div>
        <div className="truncate text-xs font-medium text-text-muted">{subtitle}</div>
      </div>
      {"tone" in coverage ? (
        <StatusDot tone={coverage.tone} label={coverage.label} className="shrink-0" />
      ) : (
        <span className="shrink-0 text-xs font-medium text-text-muted">{coverage.plain}</span>
      )}
    </div>
  )
}

export function CustomerDetailPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const { data: customer, isLoading, isError, refetch } = useCustomer(id)
  const [tdsDialogOpen, setTdsDialogOpen] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)

  // These only need the route's own `id`, not the resolved `customer` row --
  // keyed off `id` directly (instead of `customer?.id`) so they fire
  // alongside useCustomer above instead of waiting for it to resolve first.
  const products = useCustomerProducts(orgId, id)
  const timeline = useCustomerTimeline(orgId, id)
  const spares = useCustomerSpares(orgId, id)
  const lifetime = useCustomerLifetimeSummary(orgId, id)
  const exemptionWindows = useCustomerExemptionWindows(id)
  const rentals = useCustomerRentalContracts(id)
  const markRentalReturned = useMarkRentalReturned()
  const { toast } = useToast()
  const setPreferredLanguage = useSetCustomerPreferredLanguage(customer?.id)
  const whatsappHistory = useWhatsappOutboxForCustomer(orgId, customer?.mobile ?? undefined)
  // Package 5: resolved referrer (customers.referred_by_user_id first, else the legacy
  // source='referral' lead owner -- see get_referrers_for_customers). Replaces an earlier,
  // technician-only, legacy-lead-only lookup that couldn't see a staff referrer or the newer
  // direct referred_by_user_id field at all.
  const customerReferrers = useReferrersForCustomers(id ? [id] : [])
  const referrer = customerReferrers.data?.[0] ?? null
  // Referral sources (20261228100000): an existing customer as referrer (mutually exclusive with the user referrer above).
  const referrerCustomerId = customer?.referred_by_customer_id ?? null
  const referrerCustomerName = useQuery({
    queryKey: ["customers", "name", referrerCustomerId],
    queryFn: () => getCustomerName(referrerCustomerId!),
    enabled: !!referrerCustomerId,
  })
  const primaryDistrict = (customer?.addresses.find((a) => a.is_primary) ?? customer?.addresses[0])?.district ?? null
  const primaryAddressId = (customer?.addresses.find((a) => a.is_primary) ?? customer?.addresses[0])?.id
  const latestPinEvent = useQuery({
    queryKey: ["address-location-event", primaryAddressId],
    queryFn: () => getLatestAddressLocationEvent(primaryAddressId!),
    enabled: !!primaryAddressId,
  })
  const tdsSuggestion = useCustomerTdsSuggestion(orgId, primaryDistrict)
  const measuredWater = useCustomerMeasuredWaterReading(orgId, customer?.id)

  if (isLoading) return <FullPageLoader label={t("common.loading")} />
  if (isError || !customer) {
    return <FullPageError message={t("customers.error.loadFailed")} onRetry={() => refetch()} retryLabel={t("common.retry")} />
  }

  const primaryAddress = customer.addresses.find((a) => a.is_primary) ?? customer.addresses[0]
  const waNumber = (customer.mobile ?? "").replace(/\D/g, "")
  const palette = avatarPalette(customer.name)
  const subtitleParts = [
    customer.profession || null,
    t("customers.detail.customerSince", { date: formatDate(customer.created_at) }),
  ].filter(Boolean)

  const nextAmcAction = lifetime.data?.nextAmcAction ?? null

  // "Next best action" — a short, priority-ordered list, not a single slot:
  // AMC renewal (time-sensitive, revenue-at-risk) first, then a water-test
  // flag (only when the TDS estimate is High-band or a lower-confidence
  // proxy — see getCustomerTdsSuggestion), then the passive RO/TDS product
  // nudge. Falls back to the old single "no upcoming renewals" line when
  // nothing applies.
  const tds = tdsSuggestion.data
  const measured = measuredWater.data ?? null
  const nextActionItems: { icon: typeof Zap; label: string; title?: string }[] = []
  if (nextAmcAction) {
    nextActionItems.push({
      icon: Zap,
      label: nextAmcAction.daysUntil <= 0 ? t("customers.detail.amcRenewsToday") : t("customers.detail.amcRenewsIn", { days: nextAmcAction.daysUntil }),
    })
  }
  if (measured?.tdsPpm != null) {
    nextActionItems.push({
      icon: Droplet,
      label: t("customers.detail.waterMeasured", { ppm: measured.tdsPpm, date: formatDate(measured.measuredAt) }),
    })
  }
  if (tds?.recommendWaterTest) {
    nextActionItems.push({
      icon: FlaskConical,
      label: t("customers.detail.waterTestRecommended"),
      title: tds.isProxy ? (tds.proxyNote ?? undefined) : undefined,
    })
  }
  if (tds && tds.products.length > 0) {
    const productLabel =
      tds.products.length > 1
        ? t("customers.detail.tdsSuggestionMoreCount", { name: tds.products[0].name, count: tds.products.length - 1 })
        : tds.products[0].name
    nextActionItems.push({
      icon: Droplet,
      label:
        t("customers.detail.tdsSuggestion", { product: productLabel, district: tds.matchedDistrict, ppm: Math.round(tds.typicalTdsPpm), year: tds.dataYear }) +
        (tds.isProxy ? t("customers.detail.tdsSuggestionProxySuffix") : ""),
      title: `${tds.dataSource}, ${tds.dataYear}`,
    })
  }

  // Products and Service History are separate tabs (see TabsList below) and
  // must render distinct content — they previously both called the same
  // combined renderer, which made switching tabs a visual no-op.
  function renderProducts() {
    return (
      <div className="flex flex-col gap-3.5">
        {products.isLoading ? (
          <>
            <Skeleton className="h-19 w-full rounded-[18px]" />
            <Skeleton className="h-19 w-full rounded-[18px]" />
          </>
        ) : (products.data ?? []).length === 0 ? (
          <div className="rounded-[18px] border border-border bg-surface">
            <EmptyTab icon={Package} label={t("customers.detail.emptyTabs.products")} />
          </div>
        ) : (
          (products.data ?? []).map((p) => {
            const style = p.category ? CATEGORY_STYLE[p.category] : null
            const Icon = style?.icon ?? Package
            // Brand · Model as before; if either is a spreadsheet-import placeholder or repeats the name, fall back to the product name.
            const extra = productExtraParts(p.productName ?? "", p.brandName, p.modelName)
            const title = extra.length === 2 ? extra.join(" · ") : [p.productName, ...extra].filter(Boolean).join(" · ")
            const subtitle =
              [
                p.boughtAt ? t("customers.detail.productCard.bought", { date: formatDate(p.boughtAt) }) : null,
                p.serialNo ? t("customers.detail.productCard.serial", { serial: p.serialNo }) : null,
              ]
                .filter(Boolean)
                .join(" · ") || "—"
            const coverage: { tone: StatusTone; label: string } | { plain: string } = p.amcStatus
              ? { tone: AMC_STATUS_TONE[p.amcStatus] ?? "neutral", label: `${p.amcPlanName ?? "—"} · ${t(`amc.status.${p.amcStatus}`)}` }
              : p.warrantyExpiry
                ? new Date(p.warrantyExpiry) >= new Date()
                  ? { tone: "success", label: t("customers.detail.productCard.warrantyTo", { date: formatDate(p.warrantyExpiry) }) }
                  : { tone: "danger", label: t("customers.detail.productCard.warrantyExpired") }
                : { plain: t("customers.detail.productCard.noCoverage") }
            return <ProductCard key={p.productId} icon={Icon} iconBg={style?.bg ?? "#F0EBE3"} iconFg={style?.fg ?? "#1A1A1A"} title={title} subtitle={subtitle} coverage={coverage} />
          })
        )}
      </div>
    )
  }

  // Members on record / total family; Google reviews logged / total family. No total -> "Not set".
  // Shown in the header and at the top of the History tab.
  function renderFamilyCounters(c: NonNullable<typeof customer>) {
    const chip = "flex items-center gap-1 rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold text-text"
    return (
      <>
        <span title={c.customer_members.map((m) => m.name).join(", ") || undefined} className={chip}>
          <Users className="size-3" />
          {t("customers.detail.familyCounter", {
            value: familyRatio(c.customer_members.length, c.family_size) ?? t("common.notSet"),
          })}
        </span>
        <span className={chip}>
          <Star className="size-3" />
          {t("customers.detail.reviewCounter", {
            value: familyRatio(c.customer_members.filter((m) => m.google_review_stars != null).length, c.family_size) ?? t("common.notSet"),
          })}
        </span>
      </>
    )
  }

  // History = every timeline kind (plus the family counters); Service / AMC = the same list filtered to one kind.
  function renderTimeline(kind: CustomerTimelineEntry["kind"] | null, emptyIcon: typeof Package, emptyKey: string) {
    const entries = (timeline.data ?? []).filter((e) => kind == null || e.kind === kind)
    return (
      <div className="rounded-card border border-border bg-surface p-5.5 shadow-[0_1px_2px_rgba(26,26,26,.04),0_14px_30px_-22px_rgba(26,26,26,.16)]">
        {kind == null && customer ? <div className="mb-4.5 flex flex-wrap items-center gap-2">{renderFamilyCounters(customer)}</div> : null}
        {timeline.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : entries.length === 0 ? (
          <EmptyTab icon={emptyIcon} label={t(emptyKey)} />
        ) : (
          <div className="flex flex-col">
            {entries.map((entry, i, arr) => {
              // Dot is "lit" (success) for a completed ticket, an active AMC
              // contract, or any invoice (invoices are always a completed event).
              const dotOn = entry.kind === "ticket" ? entry.status === "completed" : entry.kind === "amc" ? entry.status === "active" : true
              let title: string
              let metaParts: (string | null | false)[]
              if (entry.kind === "ticket") {
                title = entry.title
                metaParts = [
                  entry.technicianName,
                  formatDate(entry.date),
                  entry.ticketType ? t(`service.type.${entry.ticketType}`) : t(`service.status.${entry.status}`),
                  entry.durationMinutes != null ? formatDurationMinutes(entry.durationMinutes) : null,
                  entry.completedLate === true ? t("customers.detail.timeline.wasLate") : null,
                  formatCurrency(entry.amount),
                ]
              } else if (entry.kind === "amc") {
                title = t(entry.isRenewal ? "customers.detail.timeline.amcRenewed" : "customers.detail.timeline.amcSold", {
                  defaultValue: entry.isRenewal ? "AMC renewed — {{plan}}" : "AMC sold — {{plan}}",
                  plan: entry.planName,
                })
                metaParts = [entry.productName, formatDate(entry.date), t(`amc.status.${entry.status}`), formatCurrency(entry.amount)]
              } else {
                title = t("customers.detail.timeline.invoiceTitle", {
                  defaultValue: "{{type}} invoice",
                  type: t(`reports.invoiceType.${entry.invoiceType}`),
                })
                metaParts = [entry.itemsLabel, formatDate(entry.date), formatCurrency(entry.amount)]
              }
              return (
                <div key={`${entry.kind}-${entry.id}`} className="flex gap-3.25">
                  <div className="flex flex-col items-center">
                    <span className={cn("size-2.75 shrink-0 rounded-full", dotOn ? "border-2.5 border-success/20 bg-success" : "bg-border")} />
                    {i < arr.length - 1 ? <span className="w-0.5 flex-1 bg-border" /> : null}
                  </div>
                  <div className={cn("min-w-0", i < arr.length - 1 && "pb-4.5")}>
                    <div className="text-sm font-semibold text-text">{title}</div>
                    <div className="text-[11px] font-medium text-text-muted">{metaParts.filter(Boolean).join(" · ")}</div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  function renderSpares() {
    return (
      <div className="overflow-hidden rounded-card border border-border bg-surface shadow-[0_1px_2px_rgba(26,26,26,.04),0_14px_30px_-22px_rgba(26,26,26,.16)]">
        {spares.isLoading ? (
          <div className="p-5.5">
            <Skeleton className="h-4 w-full" />
          </div>
        ) : (spares.data ?? []).length === 0 ? (
          <EmptyTab icon={Cog} label={t("customers.detail.emptyTabs.spares")} />
        ) : (
          (spares.data ?? []).map((sp, i, arr) => (
            <div key={sp.id} className={cn("flex items-center gap-3 px-5.5 py-3.25", i < arr.length - 1 && "border-b border-border")}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-text">{sp.name}</div>
                <div className="text-[11px] font-medium text-text-muted">
                  {t("customers.detail.spareQty", { qty: sp.qty })} · {formatDate(sp.date)}
                </div>
              </div>
              <span className="gv-tnum shrink-0 text-sm font-bold text-text">{formatCurrency(sp.amount)}</span>
            </div>
          ))
        )}
      </div>
    )
  }

  function renderWhatsappHistory() {
    return (
      <div className="rounded-card border border-border bg-surface p-5.5 shadow-[0_1px_2px_rgba(26,26,26,.04),0_14px_30px_-22px_rgba(26,26,26,.16)]">
        {whatsappHistory.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (whatsappHistory.data ?? []).length === 0 ? (
          <EmptyTab icon={MessageCircle} label={t("customers.detail.emptyTabs.whatsapp")} />
        ) : (
          <div className="flex flex-col gap-2">
            {(whatsappHistory.data ?? []).map((m) => (
              <div
                key={m.id}
                className={cn(
                  "max-w-[80%] rounded-2xl px-3.5 py-2 text-sm",
                  m.direction === "inbound" ? "self-start bg-surface-alt text-text" : "self-end bg-accent/15 text-text"
                )}
              >
                <p>{(m.payload as { body?: string } | null)?.body ?? m.template}</p>
                <p className="mt-1 text-[10px] text-text-muted">{formatDateTime(m.created_at)}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4 pt-2">
      <div className="flex items-center gap-2 text-sm">
        <button
          type="button"
          onClick={() => navigate("/admin/customers")}
          title={t("customers.detail.backToList")}
          className="flex items-center gap-1 font-semibold text-text-muted hover:text-text"
        >
          <ChevronLeft className="size-4" />
          {t("customers.detail.breadcrumbList")}
        </button>
        <span className="text-[#C9C4BA]">/</span>
        <span className="font-semibold text-text">{customer.name}</span>
      </div>

      <div className="grid grid-cols-1 gap-4.5 lg:grid-cols-[2fr_1fr]">
        <Card className="gap-5">
          <div className="flex flex-col gap-3 px-1 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-4.5">
              <span
                className="flex size-16 shrink-0 items-center justify-center rounded-[18px] text-[22px] font-extrabold"
                style={{ background: palette.bg, color: palette.fg }}
              >
                {initials(customer.name)}
              </span>
              <div className="min-w-0">
                <h1 className="mb-1 text-[23px] font-extrabold tracking-tight text-text">{customer.name}</h1>
                <p className="mb-2.5 text-sm font-medium text-text-muted">{subtitleParts.join(" · ")}</p>
                {primaryAddress ? (
                  <p className="mb-2.5 flex items-start gap-1.5 text-[15px] font-semibold leading-snug text-text">
                    <MapPin className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
                    {[addressLocalityText(primaryAddress), primaryAddress.area, primaryAddress.district, primaryAddress.state, primaryAddress.pincode]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {primaryAddress ? (
                    <>
                      {primaryAddress.address_type || primaryAddress.ownership ? (
                        <span className="rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold text-text">
                          {[primaryAddress.address_type, primaryAddress.ownership]
                            .filter(Boolean)
                            .map((v) => t(`customers.form.${v}`))
                            .join(" · ")}
                        </span>
                      ) : null}
                      <span className="rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold">
                        {(() => {
                          const status = pinStatus(primaryAddress, latestPinEvent.data)
                          const tone = status === "verified" || status === "pinned" ? "success" : "warning"
                          const key = { verified: "verifiedChip", corrected: "correctedChip", pinned: "pinned", notPinned: "notPinned" }[status]
                          return <StatusDot tone={tone} label={t(`customers.form.map.${key}`)} />
                        })()}
                      </span>
                      {primaryAddress.lat != null && primaryAddress.lng != null ? (
                        <AddressPinPreview lat={primaryAddress.lat} lng={primaryAddress.lng} />
                      ) : null}
                    </>
                  ) : (
                    <span className="text-sm text-text-muted">{t("customers.detail.noAddress")}</span>
                  )}
                  {customer.needs_setup ? (
                    <span
                      title={t("customers.detail.needsSetupHint")}
                      className="flex items-center gap-1.5 rounded-full border border-[#F97316]/40 bg-[#F97316]/15 px-2.75 py-1 text-[11px] font-semibold text-text"
                    >
                      <span className="size-2 shrink-0 rounded-full bg-[#F97316]" aria-hidden="true" />
                      <span className="text-sm text-text">{t("customers.detail.needsSetup")}</span>
                    </span>
                  ) : null}
                  {referrer ? (
                    <span className="flex items-center gap-1 rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold text-text">
                      <UserPlus className="size-3" />
                      {t("customers.detail.referredBy", {
                        name: referrer.referrer_name,
                        source: referrer.source_label === "direct" ? t("customers.detail.referrerSourceDirect") : t("customers.detail.referrerSourceLegacy"),
                      })}
                    </span>
                  ) : referrerCustomerId && referrerCustomerName.data ? (
                    <button
                      type="button"
                      onClick={() => navigate(`/admin/customers/${referrerCustomerId}`)}
                      className="flex items-center gap-1 rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold text-text hover:underline"
                    >
                      <UserPlus className="size-3" />
                      {t("customers.detail.referredBy", { name: referrerCustomerName.data, source: t("referrer.kind.customer") })}
                    </button>
                  ) : null}
                  {renderFamilyCounters(customer)}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 flex-col gap-2 sm:items-end">
              <div className="flex items-center gap-1.5">
                {customer.mobile ? (
                  <Button variant="outline" size="icon" title={t("customers.detail.call")} nativeButton={false} render={<a href={`tel:${customer.mobile}`} />}>
                    <Phone className="size-4" />
                  </Button>
                ) : null}
                <Button variant="outline" size="icon" title={t("customers.detail.actions.edit")} onClick={() => navigate(`/admin/customers/${customer.id}/edit`)}>
                  <Pencil className="size-4" />
                </Button>
                {profile?.role === "master" ? (
                  <Button
                    variant="outline"
                    size="icon"
                    title={t("customers.detail.actions.delete")}
                    className="text-danger hover:bg-danger/10"
                    onClick={() => setDeleteDialogOpen(true)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                ) : null}
              </div>
              <div className="w-44">
                <PreferredLanguageSelect
                  id="customer-preferred-language"
                  i18nPrefix="customers.form"
                  compact
                  value={(customer.preferred_language as "en" | "ta" | null | undefined) ?? null}
                  disabled={setPreferredLanguage.isPending}
                  onChange={(next) => setPreferredLanguage.mutate(next, { onError: () => toast.error(t("common.actionFailed")) })}
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.25 border-t border-border px-1 pt-4">
            <Button onClick={() => navigate(`/admin/sales/new?customerId=${customer.id}`)}>{t("customers.detail.actions.newSale")}</Button>
            <Button variant="outline" onClick={() => navigate(`/admin/service/new?customerId=${customer.id}`)}>
              {t("customers.detail.actions.newTicket")}
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                navigate("/admin/leads", { state: { newLeadForCustomer: { id: customer.id, name: customer.name, mobile: customer.mobile ?? null } } })
              }
            >
              {t("customers.detail.actions.newLead")}
            </Button>
            <Button variant="ghost" className="bg-accent-soft text-accent hover:bg-accent-soft/80" onClick={() => navigate("/admin/amc")}>
              {t("customers.detail.actions.sellAmc")}
            </Button>
            {waNumber ? (
              <Button
                variant="ghost"
                className="bg-success/15 text-success hover:bg-success/25"
                nativeButton={false}
                render={<a href={`https://wa.me/91${waNumber}`} target="_blank" rel="noreferrer" />}
              >
                <MessageCircle className="size-3.5" />
                {t("customers.detail.whatsapp")}
              </Button>
            ) : null}
          </div>
        </Card>

        <div className="relative flex flex-col justify-between overflow-hidden rounded-card bg-gradient-to-br from-ink to-[#33302C] p-5.5 text-white shadow-[0_14px_30px_-18px_rgba(26,26,26,.6)]">
          <div className="absolute -top-6 -right-6 size-27.5 rounded-full bg-accent/20" />
          <div className="relative">
            <span className="text-xs font-semibold text-white/70">{t("customers.detail.lifetimeValue")}</span>
            <div className="gv-tnum my-2 text-[30px] leading-none font-extrabold tracking-tight">
              {lifetime.isLoading ? "—" : formatCurrency(lifetime.data?.total ?? 0)}
            </div>
            <span className="text-xs font-medium text-white/70">{t("customers.detail.acrossInvoices", { count: lifetime.data?.invoiceCount ?? 0 })}</span>
            {!lifetime.isLoading && lifetime.data ? (
              <>
                <div className="mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] font-medium text-white/70">
                  <span>
                    {t("customers.detail.revenueSales")} {formatCurrency(lifetime.data.sales)}
                  </span>
                  <span>
                    {t("customers.detail.revenueProduct")} {formatCurrency(lifetime.data.revenueByType.product)}
                  </span>
                  <span>
                    {t("customers.detail.revenueSpare")} {formatCurrency(lifetime.data.revenueByType.spare)}
                  </span>
                  <span>
                    {t("customers.detail.revenueAmc")} {formatCurrency(lifetime.data.revenueByType.amc)}
                  </span>
                  <span>
                    {t("customers.detail.revenueRent")} {formatCurrency(lifetime.data.revenueByType.rent)}
                  </span>
                </div>
                <div className="mt-1.5 text-[11px] font-medium text-white/70">
                  {t("customers.detail.rewardPoints", { balance: lifetime.data.rewardPoints.balance, earned: lifetime.data.rewardPoints.lifetimeEarned })}
                </div>
              </>
            ) : null}
          </div>
          {(() => {
            const hasWaterDialog = (!!tds && tds.products.length > 0) || !!measured
            const Wrapper = hasWaterDialog ? "button" : "div"
            return (
              <Wrapper
                type={hasWaterDialog ? "button" : undefined}
                onClick={hasWaterDialog ? () => setTdsDialogOpen(true) : undefined}
                className={cn(
                  "relative mt-4.5 flex flex-col gap-2.25 rounded-[14px] bg-white/10 p-3.25 text-left",
                  hasWaterDialog && "cursor-pointer transition-colors hover:bg-white/15"
                )}
              >
                <div className="text-xs font-bold">{t("customers.detail.nextBestAction")}</div>
                {nextActionItems.length === 0 ? (
                  <div className="truncate text-[11px] font-medium text-white/75">{t("customers.detail.noUpcomingRenewals")}</div>
                ) : (
                  nextActionItems.slice(0, 3).map((item, i) => {
                    const Icon = item.icon
                    return (
                      <div key={i} className="flex items-center gap-2.5" title={item.title}>
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-[8px] bg-accent">
                          <Icon className="size-3.5 text-white" />
                        </span>
                        <div className="min-w-0 truncate text-[11px] font-medium text-white/85">{item.label}</div>
                      </div>
                    )
                  })
                )}
              </Wrapper>
            )
          })()}
        </div>
      </div>

      <DeleteCustomerDialog customer={customer} open={deleteDialogOpen} onClose={() => setDeleteDialogOpen(false)} />
      {tds || measured ? <TdsSuggestionDialog tds={tds ?? null} measured={measured} open={tdsDialogOpen} onClose={() => setTdsDialogOpen(false)} /> : null}

      <Tabs defaultValue="history">
        <TabsList className="border border-border bg-surface p-1.25">
          <TabsTrigger value="history">{t("customers.detail.tabs.history")}</TabsTrigger>
          <TabsTrigger value="products">
            {t("customers.detail.tabs.products")}{products.isLoading ? "" : ` (${products.data?.length ?? 0})`}
          </TabsTrigger>
          <TabsTrigger value="spares">{t("customers.detail.tabs.spares")}</TabsTrigger>
          <TabsTrigger value="service">{t("customers.detail.tabs.service")}</TabsTrigger>
          <TabsTrigger value="amc">{t("customers.detail.tabs.amc")}</TabsTrigger>
          <TabsTrigger value="water">{t("customers.detail.tabs.water")}</TabsTrigger>
          <TabsTrigger value="family">
            {t("customers.detail.tabs.family")} ({customer.customer_members.length})
          </TabsTrigger>
          <TabsTrigger value="exemptions">
            {t("customers.detail.tabs.exemptions")} ({(exemptionWindows.data ?? []).length})
          </TabsTrigger>
          <TabsTrigger value="rentals">
            {t("customers.detail.tabs.rentals")} ({(rentals.data ?? []).filter((r) => r.status === "active").length})
          </TabsTrigger>
          <TabsTrigger value="whatsapp">{t("customers.detail.tabs.whatsapp")}</TabsTrigger>
          {profile?.role === "master" ? <TabsTrigger value="googleLink">{t("customers.detail.tabs.googleLink")}</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="history" className="mt-3.5">
          {renderTimeline(null, History, "customers.detail.emptyTabs.history")}
        </TabsContent>
        <TabsContent value="products" className="mt-3.5">
          {renderProducts()}
        </TabsContent>
        <TabsContent value="spares" className="mt-3.5">
          {renderSpares()}
        </TabsContent>
        <TabsContent value="service" className="mt-3.5">
          {renderTimeline("ticket", Wrench, "customers.detail.emptyTabs.service")}
        </TabsContent>
        <TabsContent value="amc" className="mt-3.5">
          {renderTimeline("amc", ShieldCheck, "customers.detail.emptyTabs.amc")}
        </TabsContent>

        <TabsContent value="water" className="mt-3.5">
          <Card size="default">
            <WaterHouseholdPanel
              customerId={customer.id}
              values={waterValuesFromCustomer(customer)}
              measuredReading={measured}
              canEdit={canEditWaterHousehold(profile?.role)}
            />
          </Card>
        </TabsContent>

        <TabsContent value="family" className="mt-3.5">
          <Card size="default">
            <FamilyMembersPanel
              orgId={orgId}
              customerId={customer.id}
              members={customer.customer_members}
              customerProfession={customer.profession}
              familySize={customer.family_size}
              canEditFamilySize={canEditCustomerRecord(profile?.role)}
            />
          </Card>
        </TabsContent>

        <TabsContent value="exemptions" className="mt-3.5">
          <Card size="default">
            {exemptionWindows.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <ExemptionWindowsPanel orgId={orgId} customerId={customer.id} windows={exemptionWindows.data ?? []} />
            )}
          </Card>
        </TabsContent>

        <TabsContent value="rentals" className="mt-3.5">
          <Card size="default">
            {rentals.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (rentals.data ?? []).length === 0 ? (
              <EmptyTab icon={Package} label={t("customers.detail.emptyTabs.rentals")} />
            ) : (
              <div className="space-y-3">
                {markRentalReturned.error ? (
                  <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(markRentalReturned.error as Error).message}</p>
                ) : null}
                {(rentals.data ?? []).map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-border p-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-text">{r.products?.name ?? "—"}</span>
                        <StatusDot tone={r.status === "active" ? "success" : "neutral"} label={t(`rentals.status.${r.status}`)} />
                      </div>
                      <div className="text-xs text-text-muted">
                        {r.rental_plans?.name ?? "—"} · ₹{r.rental_plans?.monthly_rate ?? "—"}/mo
                      </div>
                      <div className="text-xs text-text-muted">
                        {t("customers.detail.rentals.startDate", { date: formatDate(r.start_date) })}
                        {r.status === "active" ? (
                          <>
                            {" · "}
                            {t("customers.detail.rentals.nextBilling", { date: formatDate(r.next_billing_date) })}
                            {" · "}
                            {t("customers.detail.rentals.nextService", { date: formatDate(r.next_service_date) })}
                          </>
                        ) : null}
                      </div>
                    </div>
                    {r.status === "active" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={markRentalReturned.isPending}
                        onClick={() => {
                          if (window.confirm(t("rentals.list.confirmReturn"))) {
                            markRentalReturned.mutate({ orgId: orgId!, contractId: r.id })
                          }
                        }}
                      >
                        {t("rentals.list.markReturned")}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="whatsapp" className="mt-3.5">
          {renderWhatsappHistory()}
        </TabsContent>

        {profile?.role === "master" ? (
          <TabsContent value="googleLink" className="mt-3.5">
            <Card size="default">
              <GoogleAccountLinkPanel customerId={customer.id} linked={customer.primary_profile_id != null} />
              {customer.source === "customer_app" ? (
                <MergeAutoCustomerPanel orgId={orgId} customerId={customer.id} customerName={customer.name} />
              ) : null}
            </Card>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  )
}
