# AMC screens and My Tasks (feature 5)

## Purpose
Three AMC sections and enough inside My Tasks that staff never open the AMC page for daily work.

## Architecture
### `/admin/amc`, tabs in the URL (`?tab=plans|renewal|service`)

1. **01 AMC Plans**: existing plan cards, unchanged. Plans are still edited in Masters.
2. **02 AMC Renewal**: period Today (default), This Week, This Month, plus Expired - Not Renewed, Renewed AMC and All. Search. Columns = the 10 task fields. "Sell AMC" stays here for new customers.
3. **03 AMC Service Tracking**: period Today (default), This Week, This Month, plus Overdue Services and Expired AMC - Pending Services. Filters: AMC / Warranty, and Waiting for customer / Call ready / Confirmed.

Every button shows a count. The Month button is added beside the 8 agreed ones.

### Row actions (lists and task rows)
| Row | Shown | Under More |
|---|---|---|
| Service, not approved | Service, Assign, Call | WhatsApp, Could not do it, Renewal |
| Service, approved | Open job, Assign, Call | WhatsApp, Could not do it, Renewal |
| Renewal | Renewal, Call, WhatsApp | Follow-up, Assign, Service |

- **Assign**: changes who handles the task (office), or the technician once approved.
- **Service**: opens Approve / Confirm for that customer's next pending visit, customer already filled in. Several pending: pick one from a short list.
- **Renewal**: opens the renew form with customer, product and plan filled in. Hidden when already renewed.

### Customer lookup
- Search box at the top of the AMC page, on all three tabs. Mobile number (any 4+ digits, spaces and +91 ignored) or name; matching customers drop down; choosing one opens their history.

Customer AMC profile: name and plan, start, expiry, committed, completed `X / Y`, overdue, upcoming. A customer with several AMCs gets a contract picker, newest first.
Ledger columns: Service (1st, 2nd, 3rd, 4th ...), Due Date (original), Actual Date, Status, Early / Late, Reason. Example: due 10/6, done 12/6, "2 days late"; done 8/6, "2 days early". A rescheduled visit expands to show each move.
- **Green** Completed. **Red** Pending, date passed. **Blue** Upcoming. Cancelled is grey. The word is always shown with the colour.
- AMC and warranty visits are separate groups under the customer. A visit that counts for both carries the mark "AMC + Warranty" in both groups. The present contract page (`/admin/amc/:id`) uses the same component.

### My Tasks (task detail panel, same pattern as `WaterFollowupTaskPanel`)
- Renewal: the 10 fields + Call, WhatsApp, Follow-up, Renew AMC. Call result: the renewal list in [amc-call-outcomes](amc-call-outcomes.md).
- Service: visit, customer, due dates, variance + Approve / Confirm, Call, WhatsApp, Open job. Before approval, call result: the service list in [amc-call-outcomes](amc-call-outcomes.md). After approval, "Could not do it" (pending reason + next appointment date, both required).

Call = `tel:` link. WhatsApp = opens a chat from the staff member's own phone (existing pattern); automatic messages are feature 6.

## Impact map
- `AmcListPage`, `AmcContractDetailPage`, `useAmc`, `services/amc.ts`, `TaskDetailDialog`, `SettingsTab` + `validation/settings.ts`, i18n en + ta, `types/database.ts` by hand.
- Links to `/admin/amc` (dashboard, customer page) keep working; dashboard "AMC due" lands on the renewal tab.
- Nav roles: see decision D6 in PLAN.md; `nav.test.ts` snapshot and the route guard change together.
- Warranty page, customer app: untouched. The AMC page has three tabs; warranty visits appear only in tab 03.

## Edge cases
- Customer without mobile: Call and WhatsApp disabled with the reason shown.
- Loading, empty, error + retry on every list; lists paged, no 1000-row cut.
- Phone width: rows become cards; actions stay reachable; buttons are real buttons with pressed state and labels.
- Task opened after someone else renewed: panel shows Renewed, actions gone.

## Acceptance criteria
- AC1: AMC has exactly three tabs; each URL opens its own tab and survives a refresh.
- AC2: all buttons; each count equals its list. Today is selected on opening.
- AC3: search by name or mobile shows the profile and ledger with original date, actual date, delay days, reason.
- AC6: Assign, Service and Renewal work from the row without searching for the customer again.
- AC7: colours and early / late text are right for early, on time, late, pending, upcoming.
- AC4: a renewal and an incomplete visit can both be finished from My Tasks alone.
- AC5: both languages; keyboard use; no console errors at phone and desktop width.
