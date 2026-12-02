# Audit item 9: lists silently cut at 1000 rows (Medium)

## Purpose
PostgREST `max_rows = 1000`: un-ranged list queries silently drop rows past 1000 (no error). Only the customers list paginated.

## Architecture
- `src/lib/fetchAllPages.ts`: factory-per-page helper, 1000-row pages via `.range`, stops on a short page, throws the first error, hard cap 50 pages (clear error).
- Converted (each keeps its order + `.order("id")` tiebreaker): listInvoices, listQuotations, listRentalContracts, listAmcContracts, listWarranties, listTickets (no status filter; filtered keeps its 200 cap), technician all-time ratings, listLeads, listApprovals, listReturns, getExpensesList, customers address + dormant id filters (dormant also pages its invoice/ticket reads, which made active customers look dormant).

## Known remaining (recorded, not fixed here)
- customers list passes the matched ids to `.in("id", ids)`: past ~300 ids the GET URL can be rejected (414). Needs a SQL function returning one page + count (like `customer_filter_counts`). Was already broken before (up to 1000 ids).
- (Fixed 2026-12-02, follow-up commit) customers `idsMatchingSearchTerm`, `idsWithAmc`, `idsWithWarranty`, `idsByAmcStatus`, and the `service_visits` read in listTechnicians now page too.

## Acceptance criteria
- AC1 helper: 0 rows, exactly 1000 (2nd empty page), 2500 over 3 pages with correct ranges, page error thrown, cap throws.
- AC2 converted lists request further pages when a page is full, with the same filters every page.
