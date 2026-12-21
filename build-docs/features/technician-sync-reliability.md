# technician-sync-reliability

## Purpose
- Owner 2026-12-21: for the last 3–4 services the technician entered spares and a Rs 350–500 service charge, but nothing reached the invoice and some finished jobs never showed as completed.
- Live check 2026-12-21 (read-only): since 19 Dec only 5 tickets. #4 Neduncheliyan has a Rs 0 bill; #5 G.PRIYA (assigned 09:20 IST) has no visit, bill or spare on the server; #3 BALAKRISHNAN was never assigned. Aakash's phone was online today (ticket loads, location pings), but sent no visit start, bill or SOP step at all, and no request failed. Everything he entered is still in the phone's outbox.
- Root causes in the outbox (src/lib/offline/sync.ts):
  1. A send with no answer (iPhone says "online" with no data, timeout) counted as a failure; 8 of them (~40 min of weak signal) made the job `stuck`, and stuck jobs are never auto-sent again, even on good wifi.
  2. The OTP step re-sent only the bill. A stuck visit start made the bill fail every time (no visit row), so the job could never close.
  3. A job iOS cut off mid-send stayed `syncing` for ever: not retried, not counted, not in the stuck panel.
  4. supabase-js errors are plain objects, so the stuck panel showed "[object Object]" instead of the reason.

## Architecture (app only, no DB change)
- `isTransientSyncError`: no server answer (supabase-js code ""), gateway page, PGRST301-303 login token, Postgres 08/53/57P = transient. Transient failures never count toward `stuck`; they retry with backoff capped at 60 s. A real refusal (any other code, or an Error we throw for a bad payload) counts as before (8 → stuck).
- `requeueStuckJobs`: stuck → pending, attempts kept (a refusal goes straight back to stuck). Runs every app open; on `online` and on return to foreground at most every 5 min.
- Flush picks up `syncing` jobs older than 2 min. `pendingCount` includes `syncing`.
- `flushOutbox` returns the running flush to a second caller (no silent early return).
- `flushVisitBill` (OTP step) re-sends every job of the visit (start, arrival patches, photos, SOP steps, checklist, bill) and reports the earliest blocker's reason.
- `syncErrorMessage`: the server's message, not "[object Object]".

## Impact map
- `sync.ts`, `outbox.ts` (pendingCount). Callers unchanged: TechnicianShell + OnSiteVisitPage (`startSyncEngine`), OnSiteVisitPage OTP step (`flushVisitBill`), SyncStatusChip / StuckJobsPanel (counts, lastError).
- Server: all job kinds are idempotent on replay (upserts by id, create_service_invoice replay/conflict branch, convert_ticket_to_sale, set_warranty_serial). Non-idempotent inserts (`location.ping`, `location.arrival_block`) can duplicate only if a cut-off send had actually landed: harmless extra rows.
- No change to what the server accepts; no migration.

## Edge cases
- Weak signal for hours: job keeps retrying about once a minute while the app is open; sent as soon as data works.
- Job the server truly refuses: stuck after 8 tries; one more try per app open (one request); still shows in the stuck panel with the server's reason.
- Two tabs: both may send a cut-off job; replays are idempotent.
- Phone never opened again / another browser: nothing can be sent; the data lives only in that browser (open item: office visibility, needs a DB change).
- Offline: nothing attempted (unchanged).

## Acceptance criteria
- AC1 No-answer failures (no signal, timeout, gateway, expired login) never make a job stuck and retry within 60 s; real refusals still go stuck after 8.
- AC2 Stuck jobs are sent again when the app opens (no Retry tap); a refused one returns to stuck.
- AC3 A `syncing` job older than 2 min is sent again; a second flush caller waits for the running one.
- AC4 The stuck panel / OTP error shows the server's message.
- AC5 The OTP step sends the whole visit in order; a stuck visit start no longer blocks the bill; the blocker's reason is reported.
- AC6 Existing behaviour: offline does nothing; the OTP step still waits for the bill (bill-stock-shortfall AC4).
