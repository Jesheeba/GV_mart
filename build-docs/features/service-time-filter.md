# Service page — time filter (2026-12-19)

## Purpose
- Owner asked for a time filter on the Service page (Admin → Service ticket list): All time / Day (today by default) / Week / Month / Year / Custom. Today the page only filters by status chips, so there is no way to see "tickets raised this week".

## Owner decisions (2026-12-19)
- Filter by **raised date** (`service_tickets.created_at`, IST calendar day). Appointment date not used.
- Page opens on **All time**: counts and list stay exactly as today until a period is picked.

## Architecture
- Client-side only. `listTickets` already loads every ticket (paged past the 1000-row cap), so no query, RPC or DB change.
- `PeriodFilter` (shared, `reports/PeriodFilter.tsx`) gets an optional `all` prop `{ active, onSelect }`. When given, it shows an "All time" button first and, while active, highlights no other mode and hides the date inputs. Callers that don't pass it are unchanged.
- `TicketsListPage`: state `period: PeriodValue | null` (null = All time). Shown modes: day, week, month, year, range.
- `ticketFilters.ts`: `isRaisedInRange(row, range)` — `istDateOf(created_at)` between `range.from` and `range.to` (inclusive). Applied to all rows **before** the chips are counted, so every chip, the subtitle (open/overdue) and both views (table + kanban) follow the period.
- Label reuses `reports.filters.presets.allTime` (en + ta exist). No new i18n keys.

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
