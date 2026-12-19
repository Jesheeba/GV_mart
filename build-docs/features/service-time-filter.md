# Service page — time filter (2026-12-19)

## Purpose
- Owner asked for a time filter on the Service page (Admin → Service ticket list): All time / Day (today by default) / Week / Month / Year / Custom. Today the page only filters by status chips, so there is no way to see "tickets raised this week".

## Owner decisions (2026-12-19)
- Filter by **raised date** (`service_tickets.created_at`, IST calendar day). Appointment date not used.
- Page opens on **All time**: counts and list stay exactly as today until a period is picked.

## Review panel (2026-12-19, before build)
- UI/UX designer, usability analyst and QA reviewed the plan. Adopted: own row above the chips with a "Raised" label; subtitle names the period; new **All** status chip (else "today" hides today's completed); every chip (incl. Missing product/Repeat/Rework) follows the period; period-empty card with "Show all time"; period + status chip + Rework kept in the URL so Back from a ticket restores the view; duplicate "All time" preset hidden in Custom; mode click while All time is active fixed; empty Month input no longer crashes; range turned into two instants once (no per-row Intl).
- Not adopted (NICE, shared-component change): ‹ › step buttons, "Today" tag next to the date, renaming "Clear filters".
- Known: Day/Week default date comes from the device clock (same as every PeriodFilter screen; identical on Indian devices). Overdue in a past period means "raised then, overdue now". The page includes test-customer tickets (pre-existing, unlike Reports).

## Architecture
- Client-side only. `listTickets` already loads every ticket (paged past the 1000-row cap), so no query, RPC or DB change.
- `PeriodFilter` (shared) gets optional `all` `{ active, onSelect }` (All time button first; while active no other mode is highlighted, no inputs) and `label` (visible label + `role=group`). `DateRangeFilter` gets optional `presets`. Callers that pass neither are unchanged.
- `TicketsListPage`: period, status chip (`?filter=`) and Rework (`?rework=1`) are read from the URL; no period params = All time. Shown modes: day, week, month, year, range.
- `ticketFilters.ts`: `filterRaisedInRange(rows, range)` (IST day start/end instants, inclusive), `parsePeriodParams` / `withPeriodParams` (validated; bad params = All time), `PRIMARY_FILTERS` gains `all`. Period filter runs **before** the chips are counted.
- i18n en + ta: `service.periodLabel`, `service.statsPeriod_one/_other`, `service.emptyPeriod`, `service.showAllTime`; All time label reuses `reports.filters.presets.allTime`.

## Impact map
- `TicketsListPage.tsx` — new filter row; chip counts now follow the period (intended).
- `PeriodFilter.tsx` — new optional prop; used by Accounts, Ops/Owner/Sales dashboards, Km log, every report tab. Risk: a breaking change to its default render → covered by keeping the prop optional and the default path unchanged.
- `ticketFilters.ts` — new pure helper; existing predicates untouched. Used by Service Overview report links (`?filter=`) — still work, period starts at All time.
- `TicketsKanban.tsx` — receives the already-filtered rows; no change.
- No server, DB, edge function or other page changed.

## Edge cases
- Ticket raised 23:30 IST on the 31st (= 18:00 UTC) → counts on the 31st, not the 1st (IST conversion, not UTC slice).
- Custom range with from > to → `DateRangeFilter` already blocks/normalises; helper returns nothing rather than throwing.
- Period with no tickets → existing "No tickets" empty state; chips show 0.
- Old pending/overdue tickets are hidden when a period is picked — by design; "All time" brings them back and "Clear filters" resets the period to All time.
- `?filter=overdue` link from Reports → opens on All time, so the count matches the report.

## Acceptance criteria
- AC1 Page opens on All time; list and chip counts equal today's behaviour.
- AC2 Day (defaults to today) shows only tickets raised that IST day; Week = Mon–Sun of the picked date; Month / Year / Custom by their ranges, inclusive.
- AC3 Chip counts, subtitle and table/kanban all reflect the picked period.
- AC4 IST boundary: a ticket at 23:30 IST belongs to that IST date.
- AC5 "Clear filters" returns to All time; "Clear filters" appears when a period is active.
- AC6 Other `PeriodFilter` screens render exactly as before (no All time button).
- AC7 Back from a ticket keeps the period and the status chip.

## Follow-up fix (2026-12-19)
- Header action buttons (Table/Kanban, Appointments, New Complaint) wrap on narrow screens; they used to run off the right edge on phones (pre-existing, found in this feature's visual check).
