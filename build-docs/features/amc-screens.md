# AMC screens and My Tasks (feature 4)

## Purpose
Three AMC sections and enough inside My Tasks that staff never open the AMC page for daily work.

## Architecture
### `/admin/amc`, tabs in the URL (`?tab=plans|renewal|service`)
1. **01 AMC Plans**: existing plan cards, unchanged. Plans are still edited in Masters.
2. **02 AMC Renewal**: buttons Expiring Today, Expiring This Week, Expired - Not Renewed, Renewed AMC, each with a count; no button pressed = all contracts (the present list). Search. Columns = the 10 task fields. Row actions Call, WhatsApp, Follow-up, Renew AMC. "Sell AMC" stays here for new customers.
3. **03 AMC Service Tracking**: buttons Today's Service Due, This Week Service Due, Overdue Services, Expired AMC - Pending Services, with counts. Customer search opens the profile and ledger.

Customer AMC profile: name and plan, start, expiry, committed, completed `X / Y`, overdue, upcoming. A customer with several AMCs gets a contract picker, newest first.
Ledger columns: Service, Due Date (original), Actual Date, Status, Delay, Reason. A rescheduled visit expands to show each move. The present contract page (`/admin/amc/:id`) uses the same component.

### My Tasks (task detail panel, same pattern as `WaterFollowupTaskPanel`)
- Renewal: the 10 fields + Call, WhatsApp, Follow-up, Renew AMC. Follow-up asks: call back later (reason + next date) or customer declined (reason).
- Service: visit, customer, due dates, delay + Call, WhatsApp, Open job, "Could not do it" (pending reason + next appointment date, both required).

Call = `tel:` link. WhatsApp = opens a chat from the staff member's own phone (existing pattern); automatic messages are feature 5.

## Impact map
- `AmcListPage`, `AmcContractDetailPage`, `useAmc`, `services/amc.ts`, `TaskDetailDialog`, `SettingsTab` + `validation/settings.ts`, i18n en + ta, `types/database.ts` by hand.
- Links to `/admin/amc` (dashboard, customer page) keep working; dashboard "AMC due" lands on the renewal tab.
- Nav roles: see decision D6 in PLAN.md; `nav.test.ts` snapshot and the route guard change together.
- Warranty page, customer app: untouched.

## Edge cases
- Customer without mobile: Call and WhatsApp disabled with the reason shown.
- Loading, empty, error + retry on every list; lists paged, no 1000-row cut.
- Phone width: rows become cards; actions stay reachable; buttons are real buttons with pressed state and labels.
- Task opened after someone else renewed: panel shows Renewed, actions gone.

## Acceptance criteria
- AC1: AMC has exactly three tabs; each URL opens its own tab and survives a refresh.
- AC2: 8 buttons; each count equals its list.
- AC3: search by name or mobile shows the profile and ledger with original date, actual date, delay days, reason.
- AC4: a renewal and an incomplete visit can both be finished from My Tasks alone.
- AC5: both languages; keyboard use; no console errors at phone and desktop width.
