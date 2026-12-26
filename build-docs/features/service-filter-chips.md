# Service page: filter chips (2026-12-26)

## Purpose
- Owner's sketch: two rows of buttons on Admin > Service. Status: Open (= unassigned), Assigned, Pending, Completed, Cancelled, Overdue. Type: Paid, Warranty, AMC, Rent, Rework. Missing product and Repeat complaint buttons removed.

## Owner decisions
- Open = no technician yet (old "Unassigned"). Assigned = has a technician, not finished (includes started jobs). Pending = Open + Assigned, so it still matches the Service report.
- "All" stays first: installation and delivery have no type button, and converted tickets show only under All.

## Architecture
- Client-side only. `lib/ticketFilters.ts`: new `assigned` filter, `TYPE_FILTERS`, `parseTypeFilter`; `filterTickets` takes `type`. `isMissingProduct` and the missing-product option removed.
- `TicketsListPage`: one type at a time, second tap clears. Type numbers are counted inside the chosen status (and period).
- URL: `?filter=` keys unchanged (`unassigned` is shown as Open), new `?type=`, old `?rework=1` still read.
- en + ta wording: subtitle says "pending"; Technician column says "Open", or "—" on closed tickets.

## Impact map
- Service report links (`?filter=`, `?rework=1`): unchanged.
- Kanban: gets the filtered rows; its columns still go by ticket status.
- Unchanged: repeat icon on rows, product-required-before-assign rule, Appointments page wording ("Unassigned"), dashboards. No DB change.

## Edge cases
- AMC visit beyond the assign window: not in Open, Assigned or Pending (as before); shows under All.
- Unknown `?type=`: ignored.

## Acceptance criteria
- AC1 Open + Assigned = Pending, no ticket in both.
- AC2 Type narrows inside the chosen status; every button's number equals its list.
- AC3 Type survives Back (URL); old links work.
- AC4 Missing product, Repeat complaint and "Unassigned" are gone from the page.
