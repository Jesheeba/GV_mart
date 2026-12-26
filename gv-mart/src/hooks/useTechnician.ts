import { useCallback, useEffect, useRef, useState } from "react"
import { getIstNow } from "@/lib/ist"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as tech from "@/services/technician"
import { uploadPaymentProof } from "@/services/paymentProofs"
import type { DateRange } from "@/services/reports"
import { useProfile } from "@/hooks/useProfile"
import { useDebouncedValue } from "@/hooks/useDebouncedValue"
import { useGeoPermissionRecheck } from "@/hooks/useGeoPermissionRecheck"
import { subscribeAttendanceSync, subscribeSyncState } from "@/lib/offline/sync"
import { watchPendingCount, watchStuckJobs } from "@/lib/offline/outbox"
import { classifyGeoError, distanceKm, watchPosition, type GeoErrorKind } from "@/lib/offline/geo"
import type { Enums } from "@/types/database"
import type { OutboxJob } from "@/lib/offline/db"

const todayIso = () => getIstNow().date

export function useMyTechnician() {
  const { data: profile } = useProfile()
  return useQuery({
    queryKey: ["technicians", "me", profile?.id],
    queryFn: () => tech.getMyTechnician(profile!.id),
    enabled: !!profile?.id && profile.role === "technician",
    staleTime: 5 * 60_000,
  })
}

export function useTechnicianSettings(orgId: string | undefined) {
  return useQuery({
    queryKey: ["settings", "technician", orgId],
    queryFn: () => tech.getSettings(orgId!),
    enabled: !!orgId,
    staleTime: 60_000,
  })
}

/** Live pending-sync count + last sync state, for a small status chip in the shell. */
export function useSyncStatus() {
  const [pending, setPending] = useState(0)
  const [syncState, setSyncState] = useState(() => ({ syncing: false, lastError: null as string | null, lastSyncedAt: null as number | null }))

  useEffect(() => {
    const unwatch = watchPendingCount(setPending)
    const unsub = subscribeSyncState(setSyncState)
    return () => {
      unwatch()
      unsub()
    }
  }, [])

  return { pending, ...syncState }
}

/** Live list of outbox jobs that have failed enough times to stop auto-retrying (see sync.ts's MAX_ATTEMPTS_BEFORE_STUCK) — feeds the sync-status chip's stuck-jobs panel. */
export function useStuckJobs() {
  const [jobs, setJobs] = useState<OutboxJob[]>([])

  useEffect(() => {
    return watchStuckJobs(setJobs)
  }, [])

  return jobs
}

// ── TECH-01 Attendance ───────────────────────────────────────────────────

export function useTodayAttendance(technicianId: string | undefined) {
  const date = todayIso()
  const qc = useQueryClient()

  // The optimistic row written by useMarkAttendance/useCheckOut
  // can't know `status`/`is_late` — those are computed server-side (from live
  // `settings.work_start`/`late_cutoff`) by the DB trigger once the offline
  // outbox actually syncs. Reconcile the cache with that authoritative row as
  // soon as it lands, instead of leaving the optimistic (status-less) one
  // displayed indefinitely.
  useEffect(() => {
    if (!technicianId) return
    const unsubscribe = subscribeAttendanceSync((row) => {
      if (row.technician_id === technicianId && row.date === date) {
        qc.setQueryData(["attendance", "today", technicianId, date], row)
      }
    })
    return () => {
      unsubscribe()
    }
  }, [technicianId, date, qc])

  return useQuery({
    queryKey: ["attendance", "today", technicianId, date],
    queryFn: () => tech.getTodayAttendance(technicianId!, date),
    enabled: !!technicianId,
  })
}

// onSuccess writes the mutation's own result straight into the query cache
// instead of invalidating (which would refetch over the network). The
// offline outbox only syncs to Supabase on its ~20s interval, so an
// immediate refetch would win the race and read back the stale pre-tap
// server row, making the tap appear not to register (see queueMarkAttendance
// doc comment in services/technician.ts).
export function useMarkAttendance() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: tech.MarkAttendanceInput) => tech.queueMarkAttendance(input),
    onSuccess: (row, variables) => qc.setQueryData(["attendance", "today", variables.technicianId, variables.date], row),
  })
}

// F3 breaks — open break of today (null when none). Start/end write straight into the cache (offline-safe).
export function useReportIssue() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.reportIssue,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs"] })
      void qc.invalidateQueries({ queryKey: ["jobDetail"] })
      void qc.invalidateQueries({ queryKey: ["attendance"] }) // emergency checks him out
    },
  })
}

export function useOpenBreak(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["openBreak", technicianId],
    queryFn: () => tech.getOpenBreak(technicianId!),
    enabled: !!technicianId,
    refetchInterval: 60_000,
  })
}

export function useStartBreak(technicianId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.startBreak,
    onSuccess: (brk) => {
      qc.setQueryData(["openBreak", technicianId], brk)
      void qc.invalidateQueries({ queryKey: ["jobs"] }) // vehicle_issue hands un-started jobs on
      void qc.invalidateQueries({ queryKey: ["attendance"] }) // lunch_start
    },
  })
}

export function useEndBreak(technicianId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.endBreak,
    onSuccess: () => {
      qc.setQueryData(["openBreak", technicianId], null)
      void qc.invalidateQueries({ queryKey: ["jobs"] }) // ending a break pulls the next job
      void qc.invalidateQueries({ queryKey: ["attendance"] }) // lunch_end
    },
  })
}

export function useLogCall() {
  return useMutation({ mutationFn: tech.logCall })
}

/** Requirement 7 — same setQueryData-not-invalidate reasoning as useMarkAttendance (see its doc comment above). */
export function useCheckOut() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ technicianId, date }: { technicianId: string; date: string }) => tech.queueCheckOut(technicianId, date),
    onSuccess: (row, variables) => {
      if (row) qc.setQueryData(["attendance", "today", variables.technicianId, variables.date], row)
      qc.setQueryData(["openBreak", variables.technicianId], null) // F3: check-out ends any open break (server trigger)
      void qc.invalidateQueries({ queryKey: ["jobs"] }) // F4: check-out passes an open visit and hands un-started jobs on
    },
  })
}

/** Shift-end popup's Continue/Check-out answer — a direct (non-offline-queued)
 * RPC, see tech.respondToShiftEndPrompt's doc comment for why. Invalidates
 * ["jobs"] on success the same way useCheckOut/NewJobAssignedBanner already
 * do, so a newly-assigned job (Continue) shows up without waiting on a poll. */
export function useRespondToShiftEndPrompt() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.respondToShiftEndPrompt,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["jobs"] }),
  })
}

// ── TECH-02 Spare receipt ────────────────────────────────────────────────

/** Every hand-over waiting for this technician, any date. */
export function usePendingHandovers(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["spareHandovers", "pending", technicianId],
    queryFn: () => tech.listPendingHandovers(technicianId!),
    enabled: !!technicianId,
  })
}

export function useMyHandovers(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["spareHandovers", "mine", technicianId],
    queryFn: () => tech.listMyHandovers(technicianId!),
    enabled: !!technicianId,
  })
}

/**
 * Hand-over ids with an accept still in the outbox, polled like the outbox badge (IndexedDB, works offline). When one
 * leaves the outbox (sent), the pending list and stock are refetched so the screen matches the server.
 */
export function useQueuedHandoverAccepts() {
  const qc = useQueryClient()
  const [ids, setIds] = useState<Set<string>>(() => new Set())
  const prev = useRef<Set<string>>(new Set())
  const refresh = useCallback(async () => {
    const next = await tech.queuedHandoverAcceptIds()
    const old = prev.current
    prev.current = next
    if ([...old].some((id) => !next.has(id))) {
      qc.invalidateQueries({ queryKey: ["spareHandovers"] })
      qc.invalidateQueries({ queryKey: ["technicianStock"] })
    }
    if (old.size !== next.size || [...next].some((id) => !old.has(id))) setIds(next)
  }, [qc])
  useEffect(() => {
    void refresh()
    const handle = setInterval(() => void refresh(), 3000)
    return () => clearInterval(handle)
  }, [refresh])
  return { ids, refresh }
}

export function useAcceptHandover() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.acceptHandover,
    // Settled, not success: after a refusal (e.g. the office cancelled it) the stale card drops out of the list.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["spareHandovers"] })
      qc.invalidateQueries({ queryKey: ["technicianStock"] })
    },
  })
}

/** Requirement 3 (2026-11-14 gap fix) — "My spares" screen. */
export function useMyStock(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicianStock", "mine", technicianId],
    queryFn: () => tech.getMyStock(technicianId!),
    enabled: !!technicianId,
  })
}

/** Technician stock 1.4: his own stock movements (last 30 days). */
export function useMyStockLedger(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicianStock", "ledger", technicianId],
    queryFn: () => tech.getMyStockLedger(technicianId!),
    enabled: !!technicianId,
  })
}

/** Technician stock 1.3: his return requests (any status) + those still waiting in the outbox, polled like the
 * hand-over accepts so the screen refreshes when a queued request is sent. */
export function useMyReturns(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["spareReturns", "mine", technicianId],
    queryFn: () => tech.listMyReturns(technicianId!),
    enabled: !!technicianId,
  })
}

export function useQueuedReturnRequests() {
  const qc = useQueryClient()
  const [queued, setQueued] = useState<tech.ReturnRequestItem[][]>([])
  const [stuck, setStuck] = useState(0)
  const prevCount = useRef(0)
  const refresh = useCallback(async () => {
    const next = await tech.queuedReturnRequests()
    if (next.queued.length < prevCount.current) {
      qc.invalidateQueries({ queryKey: ["spareReturns"] })
      qc.invalidateQueries({ queryKey: ["technicianStock"] })
    }
    if (next.queued.length !== prevCount.current) setQueued(next.queued)
    prevCount.current = next.queued.length
    setStuck(next.stuck)
  }, [qc])
  useEffect(() => {
    void refresh()
    const handle = setInterval(() => void refresh(), 3000)
    return () => clearInterval(handle)
  }, [refresh])
  return { queued, stuck, refresh }
}

export function useRequestReturn() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.requestReturn,
    onSettled: () => qc.invalidateQueries({ queryKey: ["spareReturns"] }),
  })
}

/** Technician stock 1.2: his spare balances for the job spare picker (offline: last cached), minus bills for other
 * visits still in the outbox. */
export function useMySpareStock(technicianId: string | undefined, visitId: string | null | undefined) {
  return useQuery({
    queryKey: ["technicianStock", "mySpares", technicianId, visitId ?? null],
    queryFn: () => tech.getMySpareStock(technicianId!, visitId),
    enabled: !!technicianId,
  })
}

// ── TECH-03 Home ─────────────────────────────────────────────────────────

export function useTodaysJobs(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["jobs", "today", technicianId],
    queryFn: () => tech.listTodaysJobs(technicianId!),
    enabled: !!technicianId,
    refetchInterval: 60_000,
  })
}

export function useUpcomingJobs(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["jobs", "upcoming", technicianId],
    queryFn: () => tech.listUpcomingJobs(technicianId!),
    enabled: !!technicianId,
    refetchInterval: 300_000,
  })
}

/** Requirement 6 — counts row (Today's Jobs/Pending/Completed/Cancelled/Overdue) on TechnicianHomePage. */
export function useTodaysJobCounts(orgId: string | undefined, technicianId: string | undefined) {
  return useQuery({
    queryKey: ["jobs", "todayCounts", orgId, technicianId],
    queryFn: () => tech.getTodaysJobCounts(orgId!, technicianId!),
    enabled: !!orgId && !!technicianId,
    refetchInterval: 60_000,
  })
}

// ── TECH-04/05/06 ─────────────────────────────────────────────────────────

/** Delivery hand-over (step F): the office's hand-over for this job, cached for offline accept. */
export function useMyDeliveryHandover(ticketId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["deliveryHandover", "mine", ticketId],
    queryFn: () => tech.getMyDeliveryHandover(ticketId!),
    enabled: !!ticketId && enabled,
  })
}

/** Whether this job's accept is waiting in the outbox (checked every 3s, like the spare hand-over accept). */
export function useQueuedDeliveryAccept(ticketId: string | undefined) {
  const qc = useQueryClient()
  const [queued, setQueued] = useState(false)
  const prev = useRef(false)
  const refresh = useCallback(async () => {
    const next = !!ticketId && (await tech.queuedDeliveryAcceptTicketIds()).has(ticketId)
    // just synced: read the server's answer (accepted, or refused and back to the button)
    if (prev.current && !next) {
      qc.invalidateQueries({ queryKey: ["deliveryHandover", "mine", ticketId] })
      qc.invalidateQueries({ queryKey: ["jobDetail", ticketId] })
    }
    prev.current = next
    setQueued(next)
  }, [qc, ticketId])
  useEffect(() => {
    void refresh()
    const handle = setInterval(() => void refresh(), 3000)
    return () => clearInterval(handle)
  }, [refresh])
  return { queued, refresh }
}

export function useAcceptDeliveryHandover(ticketId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.acceptDeliveryHandover,
    // Settled: after a refusal (e.g. the office cancelled it) the card re-reads the hand-over.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["deliveryHandover", "mine", ticketId] })
      qc.invalidateQueries({ queryKey: ["jobDetail", ticketId] })
      qc.invalidateQueries({ queryKey: ["technicianStock"] })
    },
  })
}

export function useJobDetail(ticketId: string | undefined) {
  return useQuery({
    queryKey: ["jobDetail", ticketId],
    queryFn: () => tech.getJobDetail(ticketId!),
    enabled: !!ticketId,
  })
}

/** Build Order A3: `productId` narrows history to the current ticket's product (see getCustomerHistory doc). */
export function useCustomerHistory(customerId: string | undefined, productId?: string | null, excludeTicketId?: string) {
  return useQuery({
    queryKey: ["customerHistory", customerId, productId, excludeTicketId],
    queryFn: () => tech.getCustomerHistory(customerId!, productId, excludeTicketId),
    enabled: !!customerId,
  })
}

export function useAddressSearch(orgId: string | undefined, term: string) {
  const debounced = useDebouncedValue(term, 300)
  return useQuery({
    queryKey: ["addresses", "techSearch", orgId, debounced],
    queryFn: () => tech.searchAddressesForTechnician(orgId!, debounced),
    enabled: !!orgId && debounced.trim().length > 1,
  })
}

export function useQueueLocationPing() {
  return useMutation({
    mutationFn: ({ orgId, technicianId, lat, lng }: { orgId: string; technicianId: string; lat: number; lng: number }) =>
      tech.queueLocationPing(orgId, technicianId, lat, lng),
  })
}

/**
 * Streams the technician's live GPS position to `technician_locations` for
 * the admin tracking map (v2.2 §6.6) and the customer live-tracking screen,
 * for as long as the technician is logged into the app — mounted once at the
 * shell root in TechnicianShell so it keeps running across every screen, not
 * just while an active job exists (the admin map already renders a neutral
 * "no active job" marker for a tracked technician with none — see
 * TechniciansMapPage's "no-job" status — so there's nothing to gate here;
 * ETA/on-time logic is what's scoped to an active job, not the position
 * stream itself).
 *
 * Adaptive throttle (Premium Live Tracking — battery optimization): publish
 * interval scales with how fast the technician is actually moving —
 * 3s while driving, 10s at walking/slow-traffic pace, 20s (the ceiling this
 * always used to be, flat) once stationary. This can only publish MORE often
 * than before, never less — TechniciansMapPage.tsx's idle-detection
 * (IDLE_TRIGGER_MINUTES = 5) is tuned against the old flat 20s baseline and
 * stays valid unchanged.
 *
 * Speed prefers the device's own GeolocationCoordinates.speed (m/s, most
 * browsers only populate this while actually moving) over one computed from
 * consecutive fixes — more accurate, especially right after the throttle
 * itself has stretched the gap between fixes out to 10-20s.
 */
const THROTTLE_MOVING_FAST_MS = 3_000
const THROTTLE_MOVING_SLOW_MS = 10_000
const THROTTLE_STATIONARY_MS = 20_000
const SPEED_FAST_KMH = 15
const SPEED_SLOW_KMH = 3

export function useLiveLocationStream(orgId: string | undefined, technicianId: string | undefined) {
  const lastSentRef = useRef(0)
  const lastFixRef = useRef<{ lat: number; lng: number; at: number } | null>(null)
  const stopRef = useRef<(() => void) | null>(null)
  const [error, setError] = useState<GeoErrorKind | null>(null)

  // Extracted so it can be called both on mount/technician-change AND from
  // useGeoPermissionRecheck below -- a browser does not resume a dead
  // watchPosition on its own once the user grants permission mid-session
  // (see src/hooks/useGeoPermissionRecheck.ts's doc comment), so recovering
  // from an error means starting an entirely new watch, not waiting on the
  // old one.
  const startWatch = useCallback(() => {
    if (!orgId || !technicianId) return
    stopRef.current?.()
    stopRef.current = watchPosition(
      (pos) => {
        setError(null)
        const now = Date.now()
        const prevFix = lastFixRef.current
        let speedKmh: number | null = pos.speed != null ? pos.speed * 3.6 : null
        if (speedKmh == null && prevFix) {
          const elapsedHours = (now - prevFix.at) / 3_600_000
          speedKmh = elapsedHours > 0 ? distanceKm(prevFix, pos) / elapsedHours : 0
        }
        const throttleMs =
          speedKmh == null
            ? THROTTLE_STATIONARY_MS
            : speedKmh >= SPEED_FAST_KMH
              ? THROTTLE_MOVING_FAST_MS
              : speedKmh >= SPEED_SLOW_KMH
                ? THROTTLE_MOVING_SLOW_MS
                : THROTTLE_STATIONARY_MS
        if (now - lastSentRef.current < throttleMs) return
        lastSentRef.current = now
        lastFixRef.current = { lat: pos.lat, lng: pos.lng, at: now }
        void tech.pingLiveLocation(orgId, technicianId, pos.lat, pos.lng, { heading: pos.heading, speed: pos.speed, accuracy: pos.accuracy })
      },
      (err) => setError(classifyGeoError(err))
    )
  }, [orgId, technicianId])

  useEffect(() => {
    if (!orgId || !technicianId) {
      setError(null)
      stopRef.current?.()
      stopRef.current = null
      return
    }
    lastSentRef.current = 0
    lastFixRef.current = null
    setError(null)
    startWatch()
    return () => {
      stopRef.current?.()
      stopRef.current = null
    }
  }, [orgId, technicianId, startWatch])

  // Self-heal: once an error is showing, restart the watch when the tab
  // regains focus/visibility or the OS-level permission itself changes, so
  // a technician who grants permission after the initial denial sees the
  // banner clear on its own instead of it staying stuck until reload.
  useGeoPermissionRecheck(!!error, startWatch)

  return { error }
}

// ── A5: route trail colour classification (own journey view) ─────────────

export function useTodaysTechnicianTrail(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["technicianTrail", "today", technicianId],
    queryFn: () => tech.getTodaysTechnicianTrail(technicianId!),
    enabled: !!technicianId,
  })
}

export function useTodaysVisitTimings(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["visitTimings", "today", technicianId],
    queryFn: () => tech.listTodaysVisitTimings(technicianId!),
    enabled: !!technicianId,
  })
}

// ── TECH-07 On-site stepper ───────────────────────────────────────────────

/**
 * A visit can be started from two independent places for the same job —
 * MapPage's arrival detection and OnSiteVisitPage's own mount effect (see
 * findOpenVisit's doc comment) — and both decide whether to start one by
 * reading the *cached* `["jobDetail", ticketId]` query. Without patching
 * that cache synchronously here, a technician who taps "Continue to
 * service" right after arriving could land on OnSiteVisitPage before the
 * network write lands, see the stale (pre-arrival) visit list, and create a
 * second, orphaned service_visits row. `onMutate` runs synchronously before
 * the write even starts, so the cache reflects the new open visit
 * immediately — no race window regardless of how fast the technician
 * navigates.
 *
 * Deliberately does NOT invalidate/refetch `["jobDetail", ticketId]` on
 * success: `queueStartVisit` enqueues the actual insert to the offline
 * outbox rather than writing it straight to Supabase (sync.ts flushes it on
 * a ~20s poll), so a refetch fired right after `onSuccess` almost always
 * lands before the real row exists server-side — it would overwrite this
 * correct optimistic entry with stale data that still shows no open visit,
 * which previously caused MapPage to flip back to "not arrived" and create
 * a duplicate visit once the confirm window re-ran. The optimistic patch
 * above is already the correct state; nothing needs to re-fetch it.
 */
export function usePassJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.queuePassJob,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs"] })
      void qc.invalidateQueries({ queryKey: ["jobDetail"] })
    },
  })
}

export function useStartVisit() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.queueStartVisit,
    onMutate: (visit) => {
      qc.setQueryData<tech.JobDetail>(["jobDetail", visit.ticketId], (prev) =>
        prev && !prev.service_visits.some((v) => v.id === visit.id)
          ? {
              ...prev,
              service_visits: [
                ...prev.service_visits,
                // GV.md 1.2: a freshly-started visit has no items/rating/leads
                // yet — empty defaults so computeTicketAllowedDuration falls
                // back to the ticket's type-based estimate, same as before
                // this field existed.
                {
                  id: visit.id,
                  timer_start: visit.timerStart,
                  timer_end: null,
                  extra_minutes: 0,
                  service_charge: 0,
                  before_image_url: null,
                  after_image_url: null,
                  arrival_selfie_url: null,
                  evidence_photo_urls: null,
                  service_spares_used: [],
                  ratings: null,
                  leads: [],
                },
              ],
            }
          : prev
      )
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["jobs", "today"] }),
  })
}

export function useQueueVisitImage() {
  return useMutation({
    mutationFn: ({ visitId, kind, url }: { visitId: string; kind: "before" | "after"; url: string }) =>
      tech.queueVisitImage(visitId, kind, url),
  })
}

export function useQueueVisitEvidencePhotos() {
  return useMutation({
    mutationFn: ({ visitId, urls }: { visitId: string; urls: string[] }) => tech.queueVisitEvidencePhotos(visitId, urls),
  })
}

export function useQueueGoogleReviewLog() {
  return useMutation({
    mutationFn: (input: { orgId: string; visitId: string; memberId: string; stars: number; photoUrl: string }) => tech.queueGoogleReviewLog(input),
  })
}

/** Mints/reuses the customer-facing completion code for a visit — see services/technician.ts#generateVisitOtp. Not queued offline; requires a live connection. */
export function useGenerateVisitOtp() {
  return useMutation({
    mutationFn: ({ orgId, visitId, force }: { orgId: string; visitId: string; force?: boolean }) => tech.generateVisitOtp(orgId, visitId, force),
  })
}

/** Checks the OTP server-side and, only if correct, closes the visit's productivity timer (TECH-07 step 10 -> TECH-08 handoff) — see services/technician.ts#verifyVisitOtp. Not queued offline; requires a live connection. */
export function useVerifyVisitOtp() {
  return useMutation({
    mutationFn: ({ orgId, visitId, code, enquiryGenerated, notes }: { orgId: string; visitId: string; code: string; enquiryGenerated: boolean; notes?: string }) =>
      tech.verifyVisitOtp(orgId, visitId, code, enquiryGenerated, notes),
  })
}

// ── QR Payment (2026-08-06) ─────────────────────────────────────────────

/** Whether UPI is offered as a payment method on the Payment step — same table read as usePaymentSettings' admin variant, scoped by payment_settings_select_staff (any org member, including technician). */
export function useTechnicianPaymentSettings(orgId: string | undefined) {
  return useQuery({
    queryKey: ["paymentSettings", "technician", orgId],
    queryFn: () => tech.getPaymentSettingsForTechnician(orgId!),
    enabled: !!orgId,
    staleTime: 60_000,
  })
}

/** Learns the visit's invoice payment state — see services/technician.ts#getVisitPaymentState. */
export function useVisitPaymentState(orgId: string | undefined, visitId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["visitPaymentState", visitId],
    queryFn: () => tech.getVisitPaymentState(orgId!, visitId!),
    enabled: enabled && !!orgId && !!visitId,
    refetchInterval: (query) => (query.state.data?.invoice_found ? false : 5_000),
  })
}

/** Records the technician's on-site UPI payment confirmation — see services/technician.ts#recordUpiPayment. Not queued offline; requires a live connection. */
export function useRecordUpiPayment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orgId, visitId }: { orgId: string; visitId: string }) => tech.recordUpiPayment(orgId, visitId),
    onSuccess: (_result, variables) => qc.invalidateQueries({ queryKey: ["visitPaymentState", variables.visitId] }),
  })
}

/** Task 2 — uploads a UPI payment proof (screenshot or camera capture) and links it server-side via record_payment_proof. Not queued offline; requires a live connection, same as record_upi_payment. */
export function useUploadPaymentProof() {
  return useMutation({
    mutationFn: ({ orgId, visitId, file, transactionReference }: { orgId: string; visitId: string; file: File; transactionReference?: string }) =>
      uploadPaymentProof(orgId, visitId, file, transactionReference),
  })
}

/** Persists a captured on-screen signature locally (see cacheVisitSignature doc — no server column exists yet). */
export function useCacheVisitSignature() {
  return useMutation({
    mutationFn: ({ visitId, kind, dataUrl }: { visitId: string; kind: "signature_tech" | "signature_customer"; dataUrl: string }) =>
      tech.cacheVisitSignature(visitId, kind, dataUrl),
  })
}

/** Build Order A3: captures/clears the optional on-site voice note (see cacheVisitVoiceNote doc). */
export function useCacheVisitVoiceNote() {
  return useMutation({
    mutationFn: ({ visitId, dataUrl }: { visitId: string; dataUrl: string | null }) => tech.cacheVisitVoiceNote(visitId, dataUrl),
  })
}

export function useQueueSopStepComplete() {
  return useMutation({ mutationFn: tech.queueSopStepComplete })
}

export function useQueueRoChecklist() {
  return useMutation({ mutationFn: tech.queueRoChecklist })
}

export function useSpareSearch(orgId: string | undefined, term: string) {
  const debounced = useDebouncedValue(term, 250)
  return useQuery({
    queryKey: ["spares", "techSearch", orgId, debounced],
    queryFn: () => tech.searchSpares(orgId!, debounced),
    enabled: !!orgId,
  })
}

export function useSparesForComplaintType(complaintTypeId: string | undefined) {
  return useQuery({
    queryKey: ["spares", "forComplaintType", complaintTypeId],
    queryFn: () => tech.listSparesForComplaintType(complaintTypeId!),
    enabled: !!complaintTypeId,
  })
}

/** Installation Tracking + Incentive (2026-09-25) — product search for InstallationSelectStep. */
export function useProductSearch(orgId: string | undefined, term: string) {
  const debounced = useDebouncedValue(term, 250)
  return useQuery({
    queryKey: ["products", "techSearch", orgId, debounced],
    queryFn: () => tech.searchProducts(orgId!, debounced),
    enabled: !!orgId,
  })
}

export function useCreateServiceInvoice() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.queueCreateServiceInvoice,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["technicianStock", "mySpares"] })
      qc.invalidateQueries({ queryKey: ["jobs", "today"] })
      qc.invalidateQueries({ queryKey: ["history"] })
    },
  })
}

export function useConvertTicketToSaleQueued() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.queueConvertTicketToSale,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs"] })
      void qc.invalidateQueries({ queryKey: ["jobDetail"] })
    },
  })
}

export function useRecordOldUnitQueued() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: tech.queueRecordOldUnit, onSuccess: () => void qc.invalidateQueries({ queryKey: ["tradeIns"] }) })
}

// serial numbers S5
export function useJobWarranties(ticketId: string | undefined) {
  return useQuery({ queryKey: ["warranties", "job", ticketId], queryFn: () => tech.getJobWarranties(ticketId!), enabled: !!ticketId })
}
export function useSetWarrantySerialQueued() {
  return useMutation({ mutationFn: tech.queueSetWarrantySerial })
}

export function useGenerateEnquiry() {
  return useMutation({ mutationFn: tech.queueGenerateEnquiry })
}

// ── Build Order A2 — on-site AMC sell ───────────────────────────────────────

export function useAmcPlansForTechnician(orgId: string | undefined) {
  return useQuery({
    queryKey: ["amcPlans", "technician", orgId],
    queryFn: () => tech.listAmcPlansForTechnician(orgId!),
    enabled: !!orgId,
    staleTime: 60_000,
  })
}

export function useSellAmcOnsite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tech.queueSellAmcOnsite,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["jobs", "today"] })
      qc.invalidateQueries({ queryKey: ["history"] })
    },
  })
}

// ── TECH-09 History ────────────────────────────────────────────────────────

export function useMyHistory(technicianId: string | undefined, filters: { from?: string; to?: string; type?: Enums<"ticket_type"> }) {
  return useQuery({
    queryKey: ["history", "mine", technicianId, filters],
    queryFn: () => tech.listMyHistory(technicianId!, filters),
    enabled: !!technicianId,
  })
}

// "Pending reviews" — gated on technicianId (not just profile) the same way
// useMyHistory is, so it only fires once we know the caller really is a
// technician; the RPC itself takes no id (ownership is server-side, see
// services/technician.ts's listMyPendingReviews doc comment).
export function usePendingReviews(technicianId: string | undefined) {
  return useQuery({
    queryKey: ["pendingReviews", "mine", technicianId],
    queryFn: () => tech.listMyPendingReviews(),
    enabled: !!technicianId,
  })
}

// ── TECH-10 Profile / stats ────────────────────────────────────────────────

export function useTechnicianStats(technicianId: string | undefined, orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["technicianStats", technicianId, range],
    queryFn: () => tech.getTechnicianStats(technicianId!, orgId!, range),
    enabled: !!technicianId && !!orgId,
  })
}
