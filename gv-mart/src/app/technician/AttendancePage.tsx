import { useEffect, useState } from "react"
import { getIstNow } from "@/lib/ist"
import { useTranslation } from "react-i18next"
import { CheckCircle2, Lock, LogOut, MapPin, Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { PhotoCapture } from "./components/PhotoCapture"
import { useToast } from "@/components/ui/toast-context"
import { useProfile } from "@/hooks/useProfile"
import { useCheckOut, useMarkAttendance, useMyTechnician, useTechnicianSettings, useTodayAttendance } from "@/hooks/useTechnician"
import { BreakCard } from "./components/BreakCard"
import type { AttendanceRowWithCheckOut } from "@/services/technician"
import { classifyGeoError, getCurrentPosition, isInsideGeofence, type GeoErrorKind, type GeoPoint } from "@/lib/offline/geo"
import { shouldAutoRequestLocation, showNoFixSteps } from "@/lib/offline/locationPermission"
import { LocationFixSteps } from "./components/LocationFixSteps"
import { useLocationPermission } from "@/hooks/useLocationPermission"
import { useGeoPermissionRecheck } from "@/hooks/useGeoPermissionRecheck"
import { attendanceSchema } from "@/lib/validation/technician"
import { ATTENDANCE_STATUS_I18N_KEY, ATTENDANCE_STATUS_TONE } from "@/lib/attendance-status"
import { StatusDot } from "@/components/shared/StatusDot"
import { cn } from "@/lib/utils"
import { formatTime } from "@/lib/formatDate"

/** Requirement 7 — local formatter for the Check Out card's "worked hours" readout (e.g. "7h 32m"); not a shared util per the scope note, this is the only place that needs it. */
function formatWorkedDuration(startIso: string, endIso: string): string {
  const ms = Math.max(0, new Date(endIso).getTime() - new Date(startIso).getTime())
  const totalMinutes = Math.round(ms / 60_000)
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

type Tick = "affirmation" | "pledge" | "meeting"
const TICK_ORDER: Tick[] = ["affirmation", "pledge", "meeting"]

// A building-scale geofence (attendance) needs a much tighter accuracy bar
// than MapPage's route-ETA one (LOW_ACCURACY_WARNING_M = 500 there) -- a fix
// this coarse is routinely wider than the office radius itself and could
// read as "outside the office" (or "inside") by pure GPS noise. Advisory
// only: never gates the Mark button by itself, the existing insideGeofence
// check (unchanged) still does that; this just tells the technician why an
// "outside office" reading might be wrong before they give up.
const LOW_ACCURACY_WARNING_M = 50

const GEO_ERROR_KEYS: Record<ReturnType<typeof classifyGeoError>, string> = {
  unsupported: "technician.attendance.locationUnsupported",
  braveBlocked: "technician.attendance.locationBraveBlocked",
  insecureContext: "technician.attendance.locationInsecureContext",
  permissionDenied: "technician.attendance.locationPermissionDenied",
  unavailable: "technician.attendance.locationUnavailable",
  timeout: "technician.attendance.locationTimeout",
  unknown: "technician.attendance.locationError",
}

export function AttendancePage() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { data: profile } = useProfile()
  const technician = useMyTechnician()
  const settings = useTechnicianSettings(profile?.org_id)
  const attendance = useTodayAttendance(technician.data?.id)
  const markAttendance = useMarkAttendance()
  const checkOut = useCheckOut()

  const [position, setPosition] = useState<GeoPoint | null>(null)
  const [geoErrorKind, setGeoErrorKind] = useState<GeoErrorKind | null>(null)
  const geoError = geoErrorKind ? t(GEO_ERROR_KEYS[geoErrorKind]) : null
  const [checkingGeo, setCheckingGeo] = useState(false)
  // Check-out is ask-first: one stray tap checked a technician out 2 min after check-in (2026-12-19).
  const [confirmCheckOut, setConfirmCheckOut] = useState(false)
  const [selfie, setSelfie] = useState<string | null>(null)
  const [ticks, setTicks] = useState<Record<Tick, boolean>>({ affirmation: false, pledge: false, meeting: false })
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(interval)
  }, [])

  async function refreshLocation() {
    setCheckingGeo(true)
    setGeoErrorKind(null)
    try {
      const pos = await getCurrentPosition()
      setPosition(pos)
    } catch (err) {
      // Drop the old reading: a failed recheck must not leave a stale
      // "outside/inside the office" verdict on screen (location-timeout-help.md).
      setPosition(null)
      setGeoErrorKind(classifyGeoError(err))
    } finally {
      setCheckingGeo(false)
    }
  }

  // Waits for the location gate so opening Attendance can't fire the
  // browser's one-time popup before the explainer tap
  // (location-permission-web.md). The Retry button still asks on tap.
  const permission = useLocationPermission()
  const canAutoRequest = shouldAutoRequestLocation(permission.state, permission.asked)
  useEffect(() => {
    if (canAutoRequest) void refreshLocation()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAutoRequest])

  // Self-heal: once a location error is showing, re-check automatically when
  // the tab regains focus/visibility or the permission itself changes, so
  // the error clears on its own after the technician fixes it in Chrome's
  // site settings -- the existing Retry button below still works too.
  useGeoPermissionRecheck(!!geoError, refreshLocation)

  if (technician.isLoading || settings.isLoading || attendance.isLoading) return <FullPageLoader label={t("common.loading")} />
  if (technician.isError || !technician.data) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => technician.refetch()} retryLabel={t("common.retry")} />
  }
  if (settings.isError || !settings.data) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => settings.refetch()} retryLabel={t("common.retry")} />
  }

  const radiusM = settings.data.geofence_radius_m
  const officeLocation: GeoPoint = { lat: Number(settings.data.office_lat), lng: Number(settings.data.office_lng) }
  const insideGeofence = position ? isInsideGeofence(position, officeLocation, radiusM) : false
  const alreadyMarked = !!attendance.data
  const lateCutoff = settings.data.late_cutoff // "HH:MM:SS"
  const [cutH, cutM] = lateCutoff.split(":").map(Number)
  const cutoffDate = new Date(now)
  cutoffDate.setHours(cutH, cutM, 0, 0)
  const isPastCutoff = now > cutoffDate
  const locked = alreadyMarked && isPastCutoff

  const nextTickIndex = TICK_ORDER.findIndex((k) => !(attendance.data ? attendance.data[k] : ticks[k]))
  const currentTicks = attendance.data
    ? { affirmation: attendance.data.affirmation, pledge: attendance.data.pledge, meeting: attendance.data.meeting }
    : ticks

  const canMark = !alreadyMarked && insideGeofence && !!selfie && !checkingGeo
  const disabledReason = alreadyMarked
    ? null
    : geoError && !position
      ? t("technician.attendance.locationUnknown")
      : !insideGeofence
        ? t("technician.attendance.disabledOutsideGeofence")
        : !selfie
          ? t("technician.attendance.disabledNoSelfie")
          : null

  async function handleMark() {
    if (!position || !selfie || !technician.data || !profile) return
    const parsed = attendanceSchema.safeParse({ selfieDataUrl: selfie, affirmation: false, pledge: false, meeting: false })
    if (!parsed.success) return
    const checkInAt = new Date().toISOString()
    try {
      await markAttendance.mutateAsync({
        orgId: profile.org_id,
        technicianId: technician.data.id,
        date: getIstNow().date,
        checkInAt,
        insideGeofence: true,
        selfieUrl: selfie,
        isLate: isPastCutoff,
        affirmation: false,
        pledge: false,
        meeting: false,
      })
    } catch {
      toast.error(t("common.actionFailed"))
    }
  }

  const lunchAllowedMin = settings.data?.lunch_minutes_allowed ?? 30
  const lunchRedMin = settings.data?.lunch_minutes_red_threshold ?? 45
  const lunchStart = attendance.data?.lunch_start ?? null
  const lunchEnd = attendance.data?.lunch_end ?? null
  const lunchElapsedMin = lunchStart ? (new Date(lunchEnd ?? now).getTime() - new Date(lunchStart).getTime()) / 60_000 : 0
  const lunchIsRed = lunchElapsedMin > lunchRedMin


  // Requirement 7 — `check_out_at` isn't on the generated AttendanceRow type
  // yet; see queueCheckOut's doc comment in services/technician.ts for why
  // this cast is safe (the migration adding the column already exists).
  const checkOutAt = attendance.data ? (attendance.data as AttendanceRowWithCheckOut).check_out_at : null
  function handleCheckOut() {
    setConfirmCheckOut(false)
    if (!technician.data || !attendance.data) return
    checkOut.mutate({ technicianId: technician.data.id, date: attendance.data.date })
  }

  function handleTick(tick: Tick) {
    if (locked) return
    const idx = TICK_ORDER.indexOf(tick)
    if (idx !== nextTickIndex) return // sequential only
    if (!attendance.data) {
      setTicks((prev) => ({ ...prev, [tick]: true }))
      return
    }
    markAttendance.mutateAsync({
      orgId: profile!.org_id,
      technicianId: technician.data!.id,
      date: attendance.data!.date,
      checkInAt: attendance.data!.check_in_at ?? new Date().toISOString(),
      insideGeofence: attendance.data!.inside_geofence,
      selfieUrl: attendance.data!.selfie_url ?? "",
      isLate: attendance.data!.is_late,
      affirmation: tick === "affirmation" ? true : currentTicks.affirmation,
      pledge: tick === "pledge" ? true : currentTicks.pledge,
      meeting: tick === "meeting" ? true : currentTicks.meeting,
    }).catch(() => toast.error(t("common.actionFailed")))
  }

  return (
    <div className="space-y-4 pt-2">
      <h1 className="text-xl font-bold text-text">{t("technician.attendance.title")}</h1>

      {alreadyMarked ? (
        <Card className="items-center gap-2 text-center">
          <CheckCircle2 className="size-8 text-success" />
          <p className="text-sm font-semibold text-text">{t("technician.attendance.markedTitle")}</p>
          <p className="text-xs text-text-muted">
            {t("technician.attendance.markedAt", { time: formatTime(attendance.data!.check_in_at) })}
          </p>
          <StatusDot tone={ATTENDANCE_STATUS_TONE[attendance.data!.status]} label={t(ATTENDANCE_STATUS_I18N_KEY[attendance.data!.status])} />
        </Card>
      ) : null}

      {/* F3: breaks replace the single lunch button — lunch is one kind (still once a day, still recorded on attendance) */}
      {alreadyMarked && !checkOutAt ? (
        <BreakCard technicianId={technician.data?.id} lunchTaken={!!lunchStart} redMinutes={lunchRedMin} />
      ) : null}
      {alreadyMarked && lunchStart && lunchEnd ? (
        <p className={cn("px-1 text-xs", lunchIsRed ? "text-danger" : "text-text-muted")}>
          {t("technician.attendance.lunch.durationLabel", { minutes: Math.round(lunchElapsedMin) })} · {t("technician.attendance.lunch.allowedHint", { allowed: lunchAllowedMin, red: lunchRedMin })}
        </p>
      ) : null}

      {alreadyMarked ? (
        <Card className="gap-2.5">
          <div className="flex items-center gap-2 px-1">
            <LogOut className="size-4 text-text-muted" />
            <p className="text-sm font-semibold text-text">{t("technician.attendance.checkout.title")}</p>
          </div>
          {!checkOutAt ? (
            <>
              {/* F4: what check-out does to his work, so it is never a surprise */}
              <p className="px-1 text-xs text-text-muted">{t("technician.attendance.checkout.handsOnHint")}</p>
              <Button type="button" variant="outline" disabled={checkOut.isPending} onClick={() => setConfirmCheckOut(true)}>
                {checkOut.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.attendance.checkout.button")}
              </Button>
              <Dialog open={confirmCheckOut} onOpenChange={setConfirmCheckOut}>
                <DialogContent className="max-w-md space-y-3">
                  <DialogTitle>{t("technician.attendance.checkout.confirmTitle")}</DialogTitle>
                  <DialogDescription>{t("technician.attendance.checkout.handsOnHint")}</DialogDescription>
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="outline" onClick={() => setConfirmCheckOut(false)}>
                      {t("common.cancel")}
                    </Button>
                    <Button type="button" onClick={handleCheckOut} disabled={checkOut.isPending}>
                      {t("technician.attendance.checkout.confirmYes")}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
            </>
          ) : (
            <>
              <p className="px-1 text-sm font-medium text-text">
                {t("technician.attendance.checkout.checkedOutAt", { time: formatTime(checkOutAt) })}
              </p>
              {attendance.data?.check_in_at ? (
                <p className="px-1 text-xs text-text-muted">
                  {t("technician.attendance.checkout.workedHours", { duration: formatWorkedDuration(attendance.data.check_in_at, checkOutAt) })}
                </p>
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      {!alreadyMarked ? (
        <Card className="gap-4">
          <div className="flex items-center gap-2 px-1">
            <MapPin className={cn("size-4", geoError && !position ? "text-text-muted" : insideGeofence ? "text-success" : "text-danger")} />
            <p className="text-sm text-text">
              {checkingGeo
                ? t("technician.attendance.checkingLocation")
                : geoError && !position
                  ? t("technician.attendance.locationUnknown")
                  : insideGeofence
                    ? t("technician.attendance.insideOffice")
                    : t("technician.attendance.outsideOffice")}
            </p>
            <Button type="button" size="xs" variant="outline" className="ml-auto" onClick={refreshLocation} disabled={checkingGeo}>
              {checkingGeo ? <Loader2 className="size-3 animate-spin" /> : t("technician.attendance.recheckLocation")}
            </Button>
          </div>
          {geoError ? (
            <p className="flex items-center gap-1.5 px-1 text-xs text-danger">
              <TriangleAlert className="size-3.5" /> {geoError}
            </p>
          ) : position?.accuracy != null && position.accuracy > LOW_ACCURACY_WARNING_M ? (
            <p className="flex items-center gap-1.5 px-1 text-xs text-warning">
              <TriangleAlert className="size-3.5 shrink-0" />
              {t("technician.attendance.lowAccuracyWarning", { accuracy: Math.round(position.accuracy).toLocaleString("en-IN") })}
            </p>
          ) : null}
          {showNoFixSteps(geoErrorKind, position?.accuracy, radiusM) ? <LocationFixSteps /> : null}

          <PhotoCapture label={t("technician.attendance.selfieLabel")} dataUrl={selfie} onCaptured={setSelfie} />

          <Button type="button" disabled={!canMark || markAttendance.isPending} title={disabledReason ?? undefined} onClick={handleMark}>
            {markAttendance.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.attendance.markButton")}
          </Button>
          {disabledReason ? <p className="px-1 text-xs text-text-muted">{disabledReason}</p> : null}
        </Card>
      ) : null}

      <Card className="gap-3">
        <div className="flex items-center justify-between px-1">
          <p className="text-sm font-semibold text-text">{t("technician.attendance.checklistTitle")}</p>
          {locked ? (
            <span className="flex items-center gap-1 rounded-full bg-danger/10 px-2.5 py-1 text-xs font-medium text-danger">
              <Lock className="size-3" /> {t("technician.attendance.lockedBanner", { time: lateCutoff.slice(0, 5) })}
            </span>
          ) : null}
        </div>
        {TICK_ORDER.map((tick, idx) => {
          const done = currentTicks[tick]
          const isNext = idx === (alreadyMarked ? TICK_ORDER.findIndex((k) => !currentTicks[k]) : nextTickIndex)
          const enabled = alreadyMarked && !locked && (done || isNext)
          return (
            <button
              key={tick}
              type="button"
              disabled={!enabled || done}
              onClick={() => handleTick(tick)}
              className={cn(
                "flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors",
                done ? "border-success/30 bg-success/5" : "border-border",
                !enabled && !done && "opacity-50"
              )}
            >
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  done ? "bg-success text-white" : "bg-surface-alt text-text-muted"
                )}
              >
                {done ? <CheckCircle2 className="size-4" /> : idx + 1}
              </span>
              <span className="text-sm font-medium text-text">{t(`technician.attendance.tick.${tick}`)}</span>
            </button>
          )
        })}
        {!alreadyMarked ? <p className="px-1 text-xs text-text-muted">{t("technician.attendance.tickHint")}</p> : null}
      </Card>
    </div>
  )
}
