# Daily Follow Up — Type filter (2026-12-17)

## Purpose
- Owner asked for a way to pick only post-service calls on Daily Follow Up. The page mixes three row types (lead follow-ups, post-service calls, Product Lifecycle service reminders) and had no filter by type.

## Architecture
- New "Type" select on `MyDayPage`: All types / Lead follow-ups / Post-service calls / Service reminders. Client-side only, no DB or RPC change.
- `typeShows(type, row)` in `src/lib/daily-followup-merge.ts`; each source is passed to `mergeBuckets` only when its type is shown.
- Stage, Source, Kind and Stuck only are lead-only: picking another type clears and disables them (otherwise they silently hide post-service/lifecycle rows). Scope stays enabled (post-service calls honour it).
- Lead list loading/error state only gates the page while lead rows are shown. "No follow-up" tab (leads) shows 0 for non-lead types.
- en + ta labels under `leads.myDay.filters.*`.

## Impact map
- `MyDayPage.tsx` (filters, counts, list gating), `daily-followup-merge.ts` (+ helper), i18n en/ta. No server, DB, or other page touched.
- Risk: tab counts now follow the Type filter (intended).

## Edge cases
- Type picked + no rows of that type → existing empty state.
- Lead list RPC failing while Type = post/lifecycle → page still shows those rows.
- Clear filters resets Type.

## Acceptance criteria
- AC1 All types shows every row type (unchanged default).
- AC2 Post-service calls shows only post-service cards, counts match.
- AC3 Lead follow-ups / Service reminders show only their own rows.
- AC4 Lead-only filters are disabled and cleared for non-lead types; Clear filters resets Type.
