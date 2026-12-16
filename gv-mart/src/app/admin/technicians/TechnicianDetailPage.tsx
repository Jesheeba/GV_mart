import { useMemo, useState, type ReactNode } from "react"
import { toLocalDateString } from "@/lib/local-date"
import { useTranslation } from "react-i18next"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import { Briefcase, ChevronLeft, ChevronRight, Gauge, Gift, History, KeyRound, Loader2, Pencil, Phone, Power, Trash2, TriangleAlert, UserPlus, Wallet, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { DOT_TONE_CLASS, StatusDot } from "@/components/shared/StatusDot"
import { useProfile } from "@/hooks/useProfile"
import { useSettings } from "@/hooks/useMasters"
import { useProtectedLeaveDays } from "@/hooks/useTechnicianLeave"
import { isNotYetAvailableError } from "@/lib/supabaseErrors"
import { useTechnicianTierProgress, useTechnicianTiers } from "@/hooks/useTechnicianTiers"
import { formatCurrency } from "@/lib/sale-calc"
import {
  useDeleteTechnicianAccount,
  useDeleteTechnicianAvailability,
  useResetTechnicianPassword,
  useTechnicianAttendanceForMonth,
  useTechnicianAvailability,
  useTechnicianCurrentJob,
  useTechnicianKpiSummary,
  useTechnicianRewards,
  useTechnicianTicketHistory,
  useTechniciansList,
  useTechnicianVisitsForDate,
  useUpdateTechnician,
  useUpdateTechnicianProfile,
  useUpsertTechnicianAvailability,
} from "@/hooks/useTechniciansAdmin"
import { useLeads } from "@/hooks/useAutomation"
import type { LeadListItem } from "@/services/automation"
import { PriorityBadge, TicketTypeBadge } from "@/app/admin/service/TicketBadges"
import { pickHistoryVisit, TECHNICIAN_SKILL_OPTIONS } from "@/services/techniciansAdmin"
import { DAILY_CAPACITY_MAX, DAILY_CAPACITY_MIN, isValidDailyCapacity, tierOverridePatch } from "@/lib/validation/techniciansAdmin"
import type { AttendanceRow, TechnicianCurrentJob, TechnicianHistoryTicket, TechnicianKpiSummary, TechnicianRewardItem, TechnicianVisitForDate } from "@/services/techniciansAdmin"
import { formatDurationMinutes, minutesBetween, resolveVisitDurationMinutes } from "@/lib/visit-duration"
import { cn, focusChoice } from "@/lib/utils"
import { PasswordRevealDialog } from "@/app/admin/technicians/PasswordRevealDialog"
import { TechnicianDocumentUpload } from "@/app/admin/technicians/TechnicianDocumentUpload"
import { TechnicianCostsTab } from "@/app/admin/technicians/TechnicianCostsTab"
import { ATTENDANCE_STATUS_I18N_KEY, ATTENDANCE_STATUS_TONE } from "@/lib/attendance-status"
import { formatDate, formatShortDateTime, formatTime } from "@/lib/formatDate"
import { istDateOf } from "@/lib/ist"
import { FIELD_W } from "@/lib/fieldWidth"

const SKILL_OPTIONS = TECHNICIAN_SKILL_OPTIONS
// Indian mobile: 10 digits, starts 6-9 — same rule as lib/validation/technician.ts.
const MOBILE_REGEX = /^[6-9]\d{9}$/

function fmtDate(iso: string | null | undefined) {
  return formatDate(iso)
}
/** Time only when it falls on `dateStr` (the day heading already shows the date); otherwise the compact date-time. */
function fmtTimeOn(iso: string | null | undefined, dateStr: string) {
  if (!iso) return "—"
  return istDateOf(iso) === dateStr ? formatTime(iso) : formatShortDateTime(iso)
}
/** Requirement 2/11 — convenience wrapper over the shared visit-duration.ts primitives, for Attendance's worked-hours readout (plain check-in/check-out, no persisted duration column). History's visit duration uses resolveVisitDurationMinutes directly (see below) to prefer the persisted actual_duration_minutes. */
function fmtDuration(startIso: string, endIso: string): string {
  return formatDurationMinutes(minutesBetween(startIso, endIso) ?? 0)
}

function initialsOf(name: string) {
  return name.split(" ").map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase()
}

function todayIso() {
  return toLocalDateString(new Date())
}

function TierProgressLine({ progress }: { progress: NonNullable<ReturnType<typeof useTechnicianTierProgress>["data"]> }) {
  const { t } = useTranslation()
  if (!progress.next_tier_id) return <p className="mt-2 text-xs text-text-muted">{t("technicians.detail.tier.top")}</p>
  if (progress.required_earning == null || progress.required_months == null) {
    return <p className="mt-2 text-xs text-text-muted">{t("technicians.detail.tier.noRequirement")}</p>
  }
  const earned = Number(progress.earning ?? 0)
  const pct = Math.min(100, Math.round((earned / (progress.required_earning || 1)) * 100))
  return (
    <div className="mt-2.5 max-w-sm">
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-alt" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-xs text-text-muted">
        {t("technicians.detail.tier.progress", {
          earned: formatCurrency(earned),
          required: formatCurrency(progress.required_earning),
          next: progress.next_tier_name,
          months: progress.required_months,
        })}
      </p>
    </div>
  )
}

export function TechnicianDetailPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const [searchParams] = useSearchParams()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data: technicians, isLoading, isError, refetch } = useTechniciansList(orgId)
  const updateMut = useUpdateTechnician()
  const updateProfileMut = useUpdateTechnicianProfile()
  const resetPasswordMut = useResetTechnicianPassword()
  const deleteMut = useDeleteTechnicianAccount()
  const technician = technicians?.find((tc) => tc.id === id)

  const currentJob = useTechnicianCurrentJob(id)
  const history = useTechnicianTicketHistory(id)
  const rewards = useTechnicianRewards(id)
  const referrals = useLeads(orgId, { source: "referral", ownerId: id })
  const kpiSummary = useTechnicianKpiSummary(orgId, id)
  const { data: tiers } = useTechnicianTiers(orgId)
  const tierProgress = useTechnicianTierProgress(id)
  const isMaster = profile?.role === "master"

  const [editing, setEditing] = useState(false)
  const [editZone, setEditZone] = useState("")
  const [editTierId, setEditTierId] = useState("")
  const [editSkills, setEditSkills] = useState<string[]>([])
  const [editCapacity, setEditCapacity] = useState("")
  const [editIsTest, setEditIsTest] = useState<"real" | "test" | "">("")
  const [editPhone, setEditPhone] = useState("")
  const [editAddress, setEditAddress] = useState("")
  const [editCity, setEditCity] = useState("")
  const [editState, setEditState] = useState("")
  const [editPincode, setEditPincode] = useState("")
  const [editAadharDocumentPath, setEditAadharDocumentPath] = useState<string | null>(null)
  const [editDrivingLicenceDocumentPath, setEditDrivingLicenceDocumentPath] = useState<string | null>(null)
  const [confirmingResetPassword, setConfirmingResetPassword] = useState(false)
  const [resetPasswordMode, setResetPasswordMode] = useState<"generate" | "type">("generate")
  const [resetTypedPassword, setResetTypedPassword] = useState("")
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null)

  if (isLoading) return <FullPageLoader label={t("common.loading")} />
  if (isError) {
    return <FullPageError message={t("technicians.list.loadFailed")} onRetry={() => refetch()} retryLabel={t("common.retry")} />
  }
  if (!technician) {
    return <FullPageError message={t("technicians.detail.notFound")} onRetry={() => navigate("/admin/technicians")} retryLabel={t("technicians.detail.backToList")} />
  }

  const name = technician.profiles?.full_name ?? "—"

  function startEdit() {
    setEditZone(technician!.zone ?? "")
    setEditTierId(technician!.tier_id ?? "")
    setEditSkills(technician!.skills ?? [])
    setEditCapacity(String(technician!.daily_capacity_minutes ?? 480))
    setEditIsTest(technician!.is_test ? "test" : "real")
    setEditPhone(technician!.profiles?.phone ?? "")
    setEditAddress(technician!.address ?? "")
    setEditCity(technician!.city ?? "")
    setEditState(technician!.state ?? "")
    setEditPincode(technician!.pincode ?? "")
    setEditAadharDocumentPath(null)
    setEditDrivingLicenceDocumentPath(null)
    setEditing(true)
  }
  function toggleSkill(skill: string) {
    setEditSkills((prev) => (prev.includes(skill) ? prev.filter((s) => s !== skill) : [...prev, skill]))
  }
  const capacityValid = isValidDailyCapacity(editCapacity)
  // Phone is optional (cleared -> null, see patch below) but if a value is
  // entered it must be a valid Indian mobile number, same rule as the rest
  // of the app (lib/validation/technician.ts, lib/validation/customer.ts).
  const phoneValid = editPhone.trim() === "" || MOBILE_REGEX.test(editPhone.trim())
  /** Two separate tables (technicians + profiles, see updateTechnicianProfile's
   * doc comment) — fired together, edit panel only closes once both land. */
  function saveEdit() {
    if (!capacityValid || !phoneValid) return
    updateMut.mutate(
      {
        id: technician!.id,
        patch: {
          zone: editZone || null,
          ...(isMaster ? tierOverridePatch(editTierId, technician!.tier_id) : {}),
          // F6: master-only (DB guard); sent only when changed
          ...(isMaster && editIsTest !== "" && (editIsTest === "test") !== technician!.is_test ? { is_test: editIsTest === "test" } : {}),
          skills: editSkills,
          daily_capacity_minutes: Number(editCapacity),
          address: editAddress || null,
          city: editCity || null,
          state: editState || null,
          pincode: editPincode || null,
          ...(editAadharDocumentPath ? { aadhar_document_path: editAadharDocumentPath } : {}),
          ...(editDrivingLicenceDocumentPath ? { driving_licence_document_path: editDrivingLicenceDocumentPath } : {}),
        },
      },
      { onSuccess: () => setEditing(false) }
    )
    updateProfileMut.mutate({ profileId: technician!.profile_id, patch: { phone: editPhone || null } })
  }
  function toggleActive() {
    updateMut.mutate(
      { id: technician!.id, patch: { is_active: !technician!.is_active } },
      { onSuccess: () => setConfirmingDeactivate(false) }
    )
  }
  const resetTypedPasswordValid = resetPasswordMode === "generate" || new TextEncoder().encode(resetTypedPassword).length >= 10
  function resetPassword() {
    if (!resetTypedPasswordValid) return
    resetPasswordMut.mutate(
      { technicianId: technician!.id, password: resetPasswordMode === "type" ? resetTypedPassword : undefined },
      {
        onSuccess: ({ generated, password }) => {
          if (generated && password) setRevealedPassword(password)
          setConfirmingResetPassword(false)
          setResetPasswordMode("generate")
          setResetTypedPassword("")
        },
      }
    )
  }
  function confirmDelete() {
    deleteMut.mutate(technician!.id, { onSuccess: () => navigate("/admin/technicians") })
  }

  return (
    <div className="space-y-4 pt-2">
      <div className="flex items-center gap-2 text-sm">
        <button
          type="button"
          onClick={() => navigate("/admin/technicians")}
          className="flex items-center gap-1 font-semibold text-text-muted hover:text-text"
        >
          <ChevronLeft className="size-4" />
          {t("technicians.detail.backToList")}
        </button>
        <span className="text-[#C9C4BA]">/</span>
        <span className="font-semibold text-text">{name}</span>
      </div>

      <Card className="gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3 px-1">
          <div className="flex items-start gap-4.5">
            <span className="flex size-16 shrink-0 items-center justify-center rounded-[18px] bg-ink text-[20px] font-extrabold text-white">
              {initialsOf(name)}
            </span>
            <div>
              <h1 className="mb-1 text-[23px] font-extrabold tracking-tight text-text">{name}</h1>
              <p className="mb-2.5 text-sm font-medium text-text-muted">{technician.profiles?.phone ?? "—"}</p>
              <div className="flex flex-wrap items-center gap-2">
                <StatusDot
                  tone={!technician.is_active ? "danger" : technician.is_on_duty ? "success" : "neutral"}
                  label={!technician.is_active ? t("technicians.list.statusInactive") : technician.is_on_duty ? t("technicians.list.onDuty") : t("technicians.list.offDuty")}
                />
                {technician.is_test ? (
                  <span className="rounded-full bg-warning/15 px-2.75 py-1 text-[11px] font-bold text-warning" title={t("technicians.test.hint")}>
                    {t("technicians.test.badge")}
                  </span>
                ) : null}
                {tierProgress.data?.current_tier_name ? (
                  <span className="rounded-full bg-accent-soft px-2.75 py-1 text-[11px] font-bold text-accent">{tierProgress.data.current_tier_name}</span>
                ) : null}
                {technician.zone ? (
                  <span className="rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold text-text">{technician.zone}</span>
                ) : null}
                {(technician.skills ?? []).map((s) => (
                  <span key={s} className="rounded-full border border-border bg-surface-alt px-2.75 py-1 text-[11px] font-semibold text-text">
                    {t(`technicians.list.skillOptions.${s}`, s)}
                  </span>
                ))}
              </div>
              {tierProgress.data ? <TierProgressLine progress={tierProgress.data} /> : null}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {technician.profiles?.phone ? (
              <Button variant="outline" size="icon" title={t("customers.detail.call")} nativeButton={false} render={<a href={`tel:${technician.profiles.phone}`} />}>
                <Phone className="size-4" />
              </Button>
            ) : null}
            <Button variant="outline" size="icon" title={t("technicians.detail.edit")} onClick={startEdit}>
              <Pencil className="size-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              title={t("technicians.detail.resetPassword")}
              disabled={resetPasswordMut.isPending}
              onClick={() => setConfirmingResetPassword(true)}
            >
              {resetPasswordMut.isPending ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
            </Button>
            <Button
              variant="outline"
              size="icon"
              title={technician.is_active ? t("technicians.detail.deactivate") : t("technicians.detail.reactivate")}
              className={technician.is_active ? "text-danger" : "text-success"}
              onClick={() => setConfirmingDeactivate(true)}
            >
              <Power className="size-4" />
            </Button>
            {/* Delete is only offered once history has loaded AND is empty —
                service_visits.technician_id is ON DELETE RESTRICT, so any
                technician with real job history can't be hard-deleted (the
                edge function surfaces that as a clear error either way, this
                just avoids the dead-end click in the common case). */}
            {!history.isLoading && (history.data?.length ?? 0) === 0 ? (
              <Button variant="outline" size="icon" title={t("common.delete")} className="text-danger" onClick={() => setConfirmingDelete(true)}>
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
        </div>

        {confirmingResetPassword ? (
          <div className="space-y-3 rounded-xl border border-border bg-surface-alt px-4 py-3">
            <p className="text-sm text-text">{t("technicians.detail.confirmResetPassword", { name })}</p>
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-medium text-text-muted">{t("hr.staffSalary.passwordMode")}</legend>
              <label className="flex items-center gap-2 text-sm text-text">
                <input type="radio" name="reset-tech-password-mode" checked={resetPasswordMode === "generate"} onChange={() => setResetPasswordMode("generate")} />
                {t("hr.staffSalary.passwordGenerate")}
              </label>
              <label className="flex items-center gap-2 text-sm text-text">
                <input type="radio" name="reset-tech-password-mode" checked={resetPasswordMode === "type"} onChange={() => setResetPasswordMode("type")} />
                {t("hr.staffSalary.passwordType")}
              </label>
              {resetPasswordMode === "type" ? (
                <Input
                  aria-label={t("hr.staffSalary.typedPassword")}
                  placeholder={t("hr.staffSalary.typedPassword")}
                  type="text"
                  autoComplete="off"
                  minLength={10}
                  maxLength={72}
                  value={resetTypedPassword}
                  onChange={(e) => setResetTypedPassword(e.target.value)}
                  aria-invalid={!resetTypedPasswordValid}
                />
              ) : null}
            </fieldset>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirmingResetPassword(false)}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" variant="destructive" disabled={resetPasswordMut.isPending || !resetTypedPasswordValid} onClick={resetPassword}>
                {resetPasswordMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("technicians.detail.resetPassword")}
              </Button>
            </div>
          </div>
        ) : null}

        {confirmingDeactivate ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface-alt px-4 py-3">
            <p className="flex-1 text-sm text-text">
              {technician.is_active ? t("technicians.detail.confirmDeactivate", { name }) : t("technicians.detail.confirmReactivate", { name })}
            </p>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingDeactivate(false)}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant={technician.is_active ? "destructive" : "default"} disabled={updateMut.isPending} onClick={toggleActive}>
              {updateMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : technician.is_active ? t("technicians.detail.deactivate") : t("technicians.detail.reactivate")}
            </Button>
          </div>
        ) : null}

        {confirmingDelete ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-danger/30 bg-danger/5 px-4 py-3">
            <p className="flex-1 text-sm text-text">{t("technicians.detail.confirmDelete", { name })}</p>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant="destructive" disabled={deleteMut.isPending} onClick={confirmDelete}>
              {deleteMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.delete")}
            </Button>
          </div>
        ) : null}
        {deleteMut.isError ? <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(deleteMut.error as Error).message}</p> : null}
        {resetPasswordMut.isError ? (
          <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(resetPasswordMut.error as Error).message}</p>
        ) : null}

        {editing ? (
          <div className="rounded-xl border border-border bg-surface-alt p-4">
            <p className="mb-3 text-sm font-semibold text-text">{t("technicians.list.editTitle")}</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="tech-phone">{t("technicians.detail.fields.phone")}</Label>
                <Input
                  id="tech-phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  className={FIELD_W.mobile}
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  aria-invalid={!phoneValid}
                />
                {!phoneValid ? <p className="text-xs text-danger">{t("technician.errors.mobileInvalid")}</p> : null}
              </div>
              <div className="space-y-1">
                <Label htmlFor="tech-zone">{t("technicians.list.zone")}</Label>
                <Input id="tech-zone" value={editZone} onChange={(e) => setEditZone(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tech-daily-capacity">{t("technicians.list.dailyCapacity")}</Label>
                <Input
                  id="tech-daily-capacity"
                  type="number"
                  inputMode="numeric"
                  className={FIELD_W.qty}
                  min={DAILY_CAPACITY_MIN}
                  max={DAILY_CAPACITY_MAX}
                  step={1}
                  value={editCapacity}
                  onChange={(e) => setEditCapacity(e.target.value)}
                  aria-invalid={!capacityValid}
                  aria-describedby="tech-daily-capacity-hint"
                />
                <p id="tech-daily-capacity-hint" className={cn("text-xs", capacityValid ? "text-text-muted" : "text-danger")}>{t("technicians.list.dailyCapacityHint")}</p>
              </div>
              {isMaster ? (
                <ChoiceSelect
                  id="tech-is-test"
                  className="space-y-1"
                  label={t("technicians.test.field")}
                  value={editIsTest}
                  options={[
                    { value: "real", label: t("technicians.test.real") },
                    { value: "test", label: t("technicians.test.test") },
                  ]}
                  onChange={setEditIsTest}
                />
              ) : null}
              {isMaster && (tiers ?? []).length > 0 ? (
                <ChoiceSelect
                  id="tech-tier"
                  className="space-y-1"
                  label={t("technicians.detail.tier.override")}
                  value={editTierId}
                  options={(tiers ?? []).map((tr) => ({ value: tr.id, label: `#${tr.rank} ${tr.name}` }))}
                  onChange={setEditTierId}
                />
              ) : null}
              <div className="space-y-1 sm:col-span-3">
                <Label htmlFor="tech-address">{t("technicians.detail.fields.address")}</Label>
                <Input id="tech-address" value={editAddress} onChange={(e) => setEditAddress(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tech-city">{t("technicians.detail.fields.city")}</Label>
                <Input id="tech-city" value={editCity} onChange={(e) => setEditCity(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tech-state">{t("technicians.detail.fields.state")}</Label>
                <Input id="tech-state" value={editState} onChange={(e) => setEditState(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tech-pincode">{t("technicians.detail.fields.pincode")}</Label>
                <Input id="tech-pincode" inputMode="numeric" className={FIELD_W.pincode} value={editPincode} onChange={(e) => setEditPincode(e.target.value)} />
              </div>
              <TechnicianDocumentUpload
                label={t("technicians.list.fields.aadhar")}
                orgId={technician.org_id}
                existingPath={technician.aadhar_document_path}
                onUploaded={setEditAadharDocumentPath}
              />
              <TechnicianDocumentUpload
                label={t("technicians.list.fields.drivingLicence")}
                orgId={technician.org_id}
                existingPath={technician.driving_licence_document_path}
                onUploaded={setEditDrivingLicenceDocumentPath}
              />
              <div className="space-y-1 sm:col-span-3">
                <Label>{t("technicians.list.skills")}</Label>
                <div className="flex flex-wrap gap-1.5">
                  {SKILL_OPTIONS.map((skill) => (
                    <Button key={skill} type="button" size="xs" variant={editSkills.includes(skill) ? "default" : "outline"} onClick={() => toggleSkill(skill)}>
                      {t(`technicians.list.skillOptions.${skill}`)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
            {updateMut.isError ? <p className="mt-3 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(updateMut.error as Error).message}</p> : null}
            {updateProfileMut.isError ? (
              <p className="mt-3 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(updateProfileMut.error as Error).message}</p>
            ) : null}
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" onClick={saveEdit} disabled={updateMut.isPending || !capacityValid || !phoneValid}>
                {updateMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3 border-t border-border px-1 pt-4 sm:grid-cols-4">
          <StatCell label={t("technicians.list.kpiJobsToday")} value={technician.periodJobCount} />
          <StatCell label={t("technicians.list.kpiRevenueToday")} value={`₹${technician.periodRevenue.toLocaleString("en-IN")}`} />
          <StatCell label={t("technicians.list.avgRating")} value={technician.avgRating != null ? `${technician.avgRating} ★` : "—"} />
          <StatCell label={t("technicians.detail.totalJobs")} value={history.data?.length ?? "—"} />
        </div>
      </Card>

      <Tabs defaultValue={isMaster && searchParams.get("tab") === "costs" ? "costs" : "current"}>
        <TabsList className="border border-border bg-surface p-1.25">
          <TabsTrigger value="current">
            <Briefcase className="size-3.5" /> {t("technicians.detail.tabs.current")}
          </TabsTrigger>
          <TabsTrigger value="history">
            <History className="size-3.5" /> {t("technicians.detail.tabs.history")}
          </TabsTrigger>
          <TabsTrigger value="attendance">{t("technicians.detail.tabs.attendance")}</TabsTrigger>
          <TabsTrigger value="rewards">
            <Gift className="size-3.5" /> {t("technicians.detail.tabs.rewards")}
          </TabsTrigger>
          <TabsTrigger value="referrals">
            <UserPlus className="size-3.5" /> {t("technicians.detail.tabs.referrals")}
          </TabsTrigger>
          <TabsTrigger value="kpis">
            <Gauge className="size-3.5" /> {t("technicians.detail.tabs.kpis")}
          </TabsTrigger>
          <TabsTrigger value="availability">{t("technicians.detail.tabs.availability")}</TabsTrigger>
          {isMaster ? (
            <TabsTrigger value="costs">
              <Wallet className="size-3.5" /> {t("technicians.detail.tabs.costs")}
            </TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="current" className="mt-3.5">
          <CurrentJobTab loading={currentJob.isLoading} job={currentJob.data ?? null} onOpenTicket={(ticketId) => navigate(`/admin/service/${ticketId}`)} />
        </TabsContent>

        <TabsContent value="history" className="mt-3.5">
          <HistoryTab loading={history.isLoading} rows={history.data ?? []} onOpenTicket={(ticketId) => navigate(`/admin/service/${ticketId}`)} />
        </TabsContent>

        <TabsContent value="attendance" className="mt-3.5">
          <AttendanceTab technicianId={id} />
        </TabsContent>

        <TabsContent value="rewards" className="mt-3.5">
          <RewardsTab loading={rewards.isLoading} rows={rewards.data ?? []} />
        </TabsContent>

        <TabsContent value="referrals" className="mt-3.5">
          <ReferralsTab loading={referrals.isLoading} rows={referrals.data ?? []} onOpenCustomer={(customerId) => navigate(`/admin/customers/${customerId}`)} />
        </TabsContent>

        <TabsContent value="kpis" className="mt-3.5">
          <KpisTab loading={kpiSummary.isLoading} summary={kpiSummary.data} technicianId={id} orgId={orgId} />
        </TabsContent>

        <TabsContent value="availability" className="mt-3.5">
          <AvailabilityTab technicianId={id} orgId={orgId} />
        </TabsContent>

        {isMaster ? (
          <TabsContent value="costs" className="mt-3.5">
            <TechnicianCostsTab technicianId={id} orgId={orgId} />
          </TabsContent>
        ) : null}
      </Tabs>

      <PasswordRevealDialog password={revealedPassword} phone={technician.profiles?.phone} onClose={() => setRevealedPassword(null)} />
    </div>
  )
}

function StatCell({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <div className="text-xs text-text-muted">{label}</div>
      <div className="text-[17px] font-bold tabular-nums text-text">{value}</div>
    </div>
  )
}

function EmptyState({ label }: { label: string }) {
  return (
    <Card className="items-center gap-2 py-10 text-center">
      <p className="text-sm text-text-muted">{label}</p>
    </Card>
  )
}

function CurrentJobTab({
  loading,
  job,
  onOpenTicket,
}: {
  loading: boolean
  job: TechnicianCurrentJob | null
  onOpenTicket: (ticketId: string) => void
}) {
  const { t } = useTranslation()
  if (loading) return <Skeleton className="h-32 w-full" />
  if (!job) return <EmptyState label={t("technicians.detail.noCurrentJob")} />
  return (
    <Card className="gap-3 px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-text">{job.customerName ?? "—"}</p>
        <StatusDot tone={job.status === "in_progress" ? "warning" : "info"} label={t(`technicians.detail.jobStatus.${job.status}`)} />
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <Field label={t("service.table.product")} value={job.productName ?? "—"} />
        <Field label={t("service.newComplaint.nameOfComplaint")} value={job.complaintName ?? "—"} />
        <Field label={t("service.table.area")} value={job.area ?? "—"} />
        <Field
          label={t("service.table.appointment")}
          value={<span className="whitespace-nowrap">{job.mode === "always" ? t("service.appointment.always") : formatShortDateTime(job.scheduledAt)}</span>}
        />
        <Field label={t("customers.detail.call")} value={job.customerMobile ?? "—"} />
      </div>
      <Button size="sm" variant="outline" className="w-fit" onClick={() => onOpenTicket(job.ticketId)}>
        {t("technicians.detail.viewTicket")}
      </Button>
    </Card>
  )
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <div className="text-xs text-text-muted">{label}</div>
      <div className="text-text">{value}</div>
    </div>
  )
}

function HistoryTab({
  loading,
  rows,
  onOpenTicket,
}: {
  loading: boolean
  rows: TechnicianHistoryTicket[]
  onOpenTicket: (ticketId: string) => void
}) {
  const { t } = useTranslation()
  if (loading) return <Skeleton className="h-48 w-full" />
  if (rows.length === 0) return <EmptyState label={t("technicians.detail.noHistory")} />
  return (
    <div className="space-y-2">
      {rows.map((r) => {
        // Requirement 2/11 — visit duration + customer rating, only shown
        // once the picked visit actually completed (timer_start AND
        // timer_end both set); a ticket with no visit yet, or one still
        // in progress, simply shows no third line.
        const visit = pickHistoryVisit(r.service_visits ?? [])
        const isCompleted = !!(visit?.timer_start && visit?.timer_end)
        const stars = visit?.ratings?.stars ?? null
        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onOpenTicket(r.id)}
            className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-left hover:bg-surface-alt"
          >
            <div>
              <p className="text-sm font-semibold text-text">{r.customers?.name ?? "—"}</p>
              <p className="text-xs text-text-muted">{r.name_of_complaint || r.products?.name || "—"} · {fmtDate(r.created_at)}</p>
              {isCompleted ? (
                <p className="text-xs text-text-muted">
                  {formatDurationMinutes(resolveVisitDurationMinutes(visit) ?? 0)}
                  {visit?.completed_late === true ? (
                    <span className="ml-1.5 rounded-full bg-danger/10 px-2 py-0.5 text-danger">{t("technicians.detail.history.wasLate")}</span>
                  ) : null}
                  {" · "}
                  {stars != null ? `★ ${stars}` : t("technicians.detail.history.notRated")}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <TicketTypeBadge type={r.type} />
              <PriorityBadge priority={r.priority} />
              <StatusDot tone={r.status === "completed" ? "success" : r.status === "cancelled" ? "danger" : "warning"} label={t(`service.status.${r.status}`)} />
            </div>
          </button>
        )
      })}
    </div>
  )
}

type AttendanceCell = { key: string; day: number; inMonth: boolean; dateStr: string | null }

function buildMonthCells(year: number, month: number): AttendanceCell[] {
  const pad = (n: number) => String(n).padStart(2, "0")
  const startWeekday = new Date(year, month, 1).getDay() // 0 = Sunday
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const daysInPrevMonth = new Date(year, month, 0).getDate()
  const totalCells = Math.ceil((startWeekday + daysInMonth) / 7) * 7

  const cells: AttendanceCell[] = []
  for (let i = 0; i < totalCells; i++) {
    const offset = i - startWeekday
    if (offset < 0) {
      const day = daysInPrevMonth + offset + 1
      cells.push({ key: `prev-${day}`, day, inMonth: false, dateStr: null })
    } else if (offset >= daysInMonth) {
      const day = offset - daysInMonth + 1
      cells.push({ key: `next-${day}`, day, inMonth: false, dateStr: null })
    } else {
      const day = offset + 1
      cells.push({ key: `${year}-${pad(month + 1)}-${pad(day)}`, day, inMonth: true, dateStr: `${year}-${pad(month + 1)}-${pad(day)}` })
    }
  }
  return cells
}

/** Month calendar grid (replaces the earlier flat list) — client-specified
 * layout: month/year header with prev/next + Today, weekday row, day grid
 * with a status dot per day that has an attendance record. Built with this
 * app's own Card/Button/color-token system, not a copy of any reference
 * calendar's literal styling. */
function AttendanceTab({ technicianId }: { technicianId: string | undefined }) {
  const { t, i18n } = useTranslation()
  const now = new Date()
  const [viewYear, setViewYear] = useState(now.getFullYear())
  const [viewMonth, setViewMonth] = useState(now.getMonth())
  const [selectedDate, setSelectedDate] = useState<string | null>(null)

  const { data: rows, isLoading } = useTechnicianAttendanceForMonth(technicianId, viewYear, viewMonth)
  const { data: dayVisits, isLoading: dayVisitsLoading } = useTechnicianVisitsForDate(technicianId, selectedDate)

  const byDate = useMemo(() => {
    const map = new Map<string, AttendanceRow>()
    for (const r of rows ?? []) map.set(r.date, r)
    return map
  }, [rows])

  const cells = useMemo(() => buildMonthCells(viewYear, viewMonth), [viewYear, viewMonth])

  const locale = i18n.language === "ta" ? "ta-IN" : "en-IN"
  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString(locale, { month: "long" })
  const weekdayLabels = useMemo(() => {
    const sunday = new Date(2026, 5, 7) // a known Sunday, locale-formatted below
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(sunday)
      d.setDate(sunday.getDate() + i)
      return d.toLocaleDateString(locale, { weekday: "short" })
    })
  }, [locale])

  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`

  function goPrevMonth() {
    setSelectedDate(null)
    if (viewMonth === 0) {
      setViewMonth(11)
      setViewYear((y) => y - 1)
    } else {
      setViewMonth((m) => m - 1)
    }
  }
  function goNextMonth() {
    setSelectedDate(null)
    if (viewMonth === 11) {
      setViewMonth(0)
      setViewYear((y) => y + 1)
    } else {
      setViewMonth((m) => m + 1)
    }
  }
  function goToday() {
    setSelectedDate(null)
    setViewYear(now.getFullYear())
    setViewMonth(now.getMonth())
  }

  return (
    <Card className="gap-3.5">
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5">
          <Button type="button" size="icon-sm" variant="outline" onClick={goPrevMonth} aria-label={t("technicians.detail.attendance.prevMonth")}>
            <ChevronLeft className="size-3.5" />
          </Button>
          <p className="w-32 text-center text-sm font-semibold text-text">
            {monthLabel} {viewYear}
          </p>
          <Button type="button" size="icon-sm" variant="outline" onClick={goNextMonth} aria-label={t("technicians.detail.attendance.nextMonth")}>
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={goToday}>
          {t("technicians.detail.attendance.today")}
        </Button>
      </div>

      {isLoading ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <>
          <div className="grid grid-cols-7 gap-1 px-1">
            {weekdayLabels.map((w, i) => (
              <p key={i} className="text-center text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                {w}
              </p>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1 px-1 pb-1">
            {cells.map((c) => {
              const record = c.dateStr ? byDate.get(c.dateStr) : undefined
              const isToday = c.dateStr === todayStr
              const isSelected = !!c.dateStr && c.dateStr === selectedDate
              const title = record
                ? [
                    record.check_in_at ? t("technicians.detail.attendance.checkedInAt", { time: fmtTimeOn(record.check_in_at, c.dateStr ?? "") }) : null,
                    t("technicians.detail.attendance.checkedOutAt", { time: fmtTimeOn(record.check_out_at, c.dateStr ?? "") }),
                    !record.inside_geofence ? t("technicians.detail.outsideGeofence") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : undefined
              return (
                <button
                  key={c.key}
                  type="button"
                  title={title}
                  disabled={!c.inMonth}
                  onClick={() => c.dateStr && setSelectedDate((d) => (d === c.dateStr ? null : c.dateStr))}
                  className={cn(
                    "flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border text-xs transition-colors",
                    c.inMonth ? "border-border bg-surface hover:bg-surface-alt" : "cursor-default border-transparent bg-transparent",
                    isToday && "border-accent ring-1 ring-accent",
                    isSelected && "border-ink bg-accent-soft"
                  )}
                >
                  <span className={cn("font-semibold", c.inMonth ? "text-text" : "text-text-muted/50")}>{c.day}</span>
                  {record ? <span className={cn("size-1.5 rounded-full", DOT_TONE_CLASS[ATTENDANCE_STATUS_TONE[record.status]])} aria-hidden="true" /> : null}
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-border px-1 pt-3">
            <span className="flex items-center gap-1.5 text-xs text-text-muted">
              <span className={cn("size-1.5 rounded-full", DOT_TONE_CLASS.success)} aria-hidden="true" /> {t("technician.attendance.status.onTime")}
            </span>
            <span className="flex items-center gap-1.5 text-xs text-text-muted">
              <span className={cn("size-1.5 rounded-full", DOT_TONE_CLASS.warning)} aria-hidden="true" /> {t("technician.attendance.status.late")}
            </span>
            <span className="flex items-center gap-1.5 text-xs text-text-muted">
              <span className={cn("size-1.5 rounded-full", DOT_TONE_CLASS.danger)} aria-hidden="true" /> {t("technician.attendance.status.veryLate")}
            </span>
          </div>

          {selectedDate ? (
            <DayDetailPanel
              dateStr={selectedDate}
              record={byDate.get(selectedDate) ?? null}
              visits={dayVisits ?? []}
              loading={dayVisitsLoading}
              onClose={() => setSelectedDate(null)}
            />
          ) : null}
        </>
      )}
    </Card>
  )
}

function DayDetailPanel({
  dateStr,
  record,
  visits,
  loading,
  onClose,
}: {
  dateStr: string
  record: AttendanceRow | null
  visits: TechnicianVisitForDate[]
  loading: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3.5 rounded-xl border border-border bg-surface-alt/60 p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-text">{fmtDate(dateStr)}</p>
        <Button type="button" size="icon-xs" variant="ghost" onClick={onClose} aria-label={t("common.cancel")}>
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-text-muted uppercase">{t("technicians.detail.attendance.timeLogTitle")}</p>
        {record ? (
          <div className="space-y-1 rounded-lg bg-surface px-3 py-2.5">
            <p className="text-sm text-text">{t("technicians.detail.attendance.checkedInAt", { time: fmtTimeOn(record.check_in_at, dateStr) })}</p>
            <p className="text-sm text-text">{t("technicians.detail.attendance.checkedOutAt", { time: fmtTimeOn(record.check_out_at, dateStr) })}</p>
            {record.check_in_at && record.check_out_at ? (
              <p className="text-sm text-text-muted">{t("technicians.detail.attendance.workedHours", { duration: fmtDuration(record.check_in_at, record.check_out_at) })}</p>
            ) : null}
            <div className="flex items-center gap-2 pt-0.5">
              {!record.inside_geofence ? (
                <span className="rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-semibold text-danger">{t("technicians.detail.outsideGeofence")}</span>
              ) : null}
              <StatusDot tone={ATTENDANCE_STATUS_TONE[record.status]} label={t(ATTENDANCE_STATUS_I18N_KEY[record.status])} />
            </div>
          </div>
        ) : (
          <p className="rounded-lg bg-surface px-3 py-2.5 text-sm text-text-muted">{t("technicians.detail.noAttendance")}</p>
        )}
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-text-muted uppercase">{t("technicians.detail.attendance.ratingsTitle")}</p>
        {loading ? (
          <Skeleton className="h-16 w-full" />
        ) : visits.length === 0 ? (
          <p className="rounded-lg bg-surface px-3 py-2.5 text-sm text-text-muted">{t("technicians.detail.attendance.noVisitsThisDay")}</p>
        ) : (
          <div className="space-y-1.5">
            {visits.map((v) => (
              <div key={v.id} className="flex items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2.5">
                <p className="truncate text-sm text-text">{v.service_tickets?.name_of_complaint || "—"}</p>
                <p className="shrink-0 text-sm font-semibold text-text">{v.ratings ? `★ ${v.ratings.stars}` : t("technicians.detail.history.notRated")}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function RewardsTab({ loading, rows }: { loading: boolean; rows: TechnicianRewardItem[] }) {
  const { t } = useTranslation()
  if (loading) return <Skeleton className="h-32 w-full" />
  if (rows.length === 0) return <EmptyState label={t("technicians.detail.noRewards")} />
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-3">
          <div>
            <p className="text-sm font-semibold text-text">{t(`hr.rewards.categories.${r.category}`)}</p>
            <p className="text-xs text-text-muted">{r.period} · {fmtDate(r.given_at)}</p>
            {r.note ? <p className="mt-1 text-xs text-text-muted">{r.note}</p> : null}
          </div>
          <Gift className="size-4 shrink-0 text-accent" />
        </div>
      ))}
    </div>
  )
}

function ReferralsTab({
  loading,
  rows,
  onOpenCustomer,
}: {
  loading: boolean
  rows: LeadListItem[]
  onOpenCustomer: (customerId: string) => void
}) {
  const { t } = useTranslation()
  if (loading) return <Skeleton className="h-32 w-full" />
  if (rows.length === 0) return <EmptyState label={t("technicians.detail.noReferrals")} />
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => r.customer_id && onOpenCustomer(r.customer_id)}
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-left hover:bg-surface-alt"
        >
          <div>
            <p className="text-sm font-semibold text-text">{r.customers?.name ?? r.name}</p>
            <p className="text-xs text-text-muted">{r.customers?.mobile ?? "—"} · {fmtDate(r.created_at)}</p>
          </div>
          <StatusDot tone={r.status === "won" ? "success" : r.status === "lost" ? "danger" : "warning"} label={t(`leads.status.${r.status}`)} />
        </button>
      ))}
    </div>
  )
}

/**
 * Technician KPI section (2026-09-22): avg call value (paid invoices only),
 * lifetime referrals (reuses the same `leads` model as the Referrals tab, via
 * technician_kpi_summary), and photo-verified Google review claims. The
 * flagged banner is a signal, not proof — a heuristic for admins to manually
 * check a technician whose review-claim rate looks implausible, using the
 * admin-tunable settings.review_flag_threshold_percent/min_visits (Settings →
 * amcReferral group), never a hardcoded cutoff.
 */
function KpisTab({
  loading,
  summary,
  technicianId,
  orgId,
}: {
  loading: boolean
  summary: TechnicianKpiSummary | null | undefined
  technicianId: string | undefined
  orgId: string | undefined
}) {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const { data: orgSettings } = useSettings(profile?.org_id)
  // claim-rate flags and the rate footnote exist only while review incentives are switched on
  const showClaimRate = orgSettings?.review_incentives_enabled === true
  // FEATURE_TECHNICIAN_LEAVE_REQUEST.md §2.3: "days excluded due to approved leave", this month.
  const monthStart = new Date()
  monthStart.setDate(1)
  const monthStartIso = monthStart.toISOString().slice(0, 10)
  const monthEndIso = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).toISOString().slice(0, 10)
  const protectedDays = useProtectedLeaveDays(orgId, technicianId, monthStartIso, monthEndIso)
  if (loading) return <Skeleton className="h-32 w-full" />
  if (!summary) return <EmptyState label={t("technicians.detail.kpi.unavailable")} />
  return (
    <div className="space-y-3">
      {protectedDays.isError ? (
        <p className="px-1 text-xs text-danger">
          {isNotYetAvailableError(protectedDays.error) ? t("technicianLeave.notAvailableYet") : t("technicians.detail.kpi.protectedLeaveDaysFailed")}
        </p>
      ) : protectedDays.data ? (
        <p className="px-1 text-xs text-text-muted">{t("technicians.detail.kpi.protectedLeaveDays", { count: protectedDays.data })}</p>
      ) : null}
      {summary.flagged ? (
        <div className="flex items-start gap-2 rounded-xl bg-warning/10 px-3 py-2.5 text-sm text-warning">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <p>{t("technicians.detail.kpi.flaggedBanner", { rate: summary.review_claim_rate_percent, visits: summary.completed_visit_count })}</p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface px-4 py-3">
          <p className="text-xs text-text-muted">{t("technicians.detail.kpi.avgCallValue")}</p>
          <p className="text-lg font-bold tabular-nums text-text">
            {summary.avg_call_value != null ? `₹${Math.round(summary.avg_call_value).toLocaleString("en-IN")}` : "—"}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface px-4 py-3">
          <p className="text-xs text-text-muted">{t("technicians.detail.kpi.totalReferrals")}</p>
          <p className="text-lg font-bold tabular-nums text-text">{summary.total_referrals}</p>
        </div>
        <div className="rounded-xl border border-border bg-surface px-4 py-3">
          <p className="text-xs text-text-muted">{t("technicians.detail.kpi.totalReviews")}</p>
          <p className="text-lg font-bold tabular-nums text-text">{summary.total_reviews}</p>
        </div>
        <div className="rounded-xl border border-border bg-surface px-4 py-3">
          <p className="text-xs text-text-muted">{t("technicians.detail.kpi.totalInstallations")}</p>
          <p className="text-lg font-bold tabular-nums text-text">{summary.total_installations}</p>
        </div>
      </div>

      {showClaimRate ? (
        <p className="px-1 text-xs text-text-muted">
          {t("technicians.detail.kpi.reviewRateFootnote", { rate: summary.review_claim_rate_percent, visits: summary.completed_visit_count })}
        </p>
      ) : null}
    </div>
  )
}

const AVAILABILITY_STATUS_OPTIONS = ["working", "leave"] as const

/**
 * Phase 1 assignment-engine data (GV_Mart_Technician_Assignment_Logic_Change.md)
 * — minimal admin surface to keep technician_availability populated: an
 * upcoming-only list plus a small inline add form. Deliberately not a
 * calendar UI; that's out of scope for this pass.
 */
function AvailabilityTab({ technicianId, orgId }: { technicianId: string | undefined; orgId: string | undefined }) {
  const { t } = useTranslation()
  const { data: rows, isLoading, isError } = useTechnicianAvailability(technicianId)
  const upsertMut = useUpsertTechnicianAvailability()
  const deleteMut = useDeleteTechnicianAvailability()

  const [date, setDate] = useState(todayIso())
  // Unchosen until picked (choice-no-preselect).
  const [status, setStatus] = useState<(typeof AVAILABILITY_STATUS_OPTIONS)[number] | "">("")
  const [statusError, setStatusError] = useState(false)
  const [shiftStart, setShiftStart] = useState("")
  const [shiftEnd, setShiftEnd] = useState("")

  function submit() {
    if (!technicianId || !orgId || !date) return
    if (!status) {
      setStatusError(true)
      focusChoice("avail-status")
      return
    }
    upsertMut.mutate(
      {
        org_id: orgId,
        technician_id: technicianId,
        date,
        status,
        shift_start: shiftStart || null,
        shift_end: shiftEnd || null,
      },
      {
        onSuccess: () => {
          setDate(todayIso())
          setStatus("")
          setShiftStart("")
          setShiftEnd("")
        },
      }
    )
  }

  function remove(rowId: string) {
    if (!technicianId) return
    deleteMut.mutate({ id: rowId, technicianId })
  }

  return (
    <Card className="gap-3.5">
      <p className="px-1 text-sm font-semibold text-text">{t("technicians.detail.availability.addTitle")}</p>
      <div className="grid grid-cols-2 gap-3 px-1 sm:grid-cols-5">
        <div className="space-y-1">
          <Label htmlFor="avail-date">{t("technicians.detail.availability.date")}</Label>
          <DatePicker id="avail-date" value={date} onChange={setDate} />
        </div>
        <ChoiceSelect
          id="avail-status"
          className="space-y-1"
          label={t("technicians.detail.availability.status")}
          value={status}
          options={AVAILABILITY_STATUS_OPTIONS.map((s) => ({ value: s, label: t(`technicians.detail.availability.statusOptions.${s}`) }))}
          onChange={(v) => {
            setStatus(v)
            setStatusError(false)
          }}
          error={statusError ? t("common.chooseOption") : undefined}
        />
        <div className="space-y-1">
          <Label htmlFor="avail-shift-start">{t("technicians.detail.availability.shiftStart")}</Label>
          <Input id="avail-shift-start" type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="avail-shift-end">{t("technicians.detail.availability.shiftEnd")}</Label>
          <Input id="avail-shift-end" type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} />
        </div>
        <div className="flex items-end">
          <Button size="sm" className="w-full" onClick={submit} disabled={!date || upsertMut.isPending}>
            {upsertMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
          </Button>
        </div>
      </div>
      {upsertMut.isError ? <p className="px-1 text-sm text-danger">{(upsertMut.error as Error).message}</p> : null}

      <div className="space-y-2 border-t border-border px-1 pt-3.5">
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : isError ? (
          <p className="text-sm text-danger">{t("technicians.detail.availability.loadFailed")}</p>
        ) : (rows ?? []).length === 0 ? (
          <p className="text-sm text-text-muted">{t("technicians.detail.availability.empty")}</p>
        ) : (
          (rows ?? []).map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-3">
              <div>
                <p className="text-sm font-semibold text-text">{fmtDate(r.date)}</p>
                <p className="text-xs text-text-muted">
                  {t(`technicians.detail.availability.statusOptions.${r.status}`)}
                  {r.shift_start && r.shift_end ? ` · ${r.shift_start.slice(0, 5)}–${r.shift_end.slice(0, 5)}` : ""}
                </p>
              </div>
              <Button size="icon-xs" variant="ghost" onClick={() => remove(r.id)} disabled={deleteMut.isPending}>
                <Trash2 className="size-3.5 text-danger" />
              </Button>
            </div>
          ))
        )}
      </div>
    </Card>
  )
}
