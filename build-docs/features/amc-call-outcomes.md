# Call results for service and renewal calls (part of features 2 and 4)

## Purpose
Whatever the customer says, the sales person has a button for it, and the task always ends with a next date, a new person or a closed result.

## Renewal call
| Result | Staff enter | What happens |
|---|---|---|
| Renew now | plan, payment | new AMC and invoice; task closes |
| Call back later | date, time (note optional) | task moves to that date |
| No answer / busy / switched off | nothing | next working day; third in a row alerts the operations manager |
| Will pay on a date | date, amount | task moves to that date, marked "Payment promised" |
| Wants another plan or price | note | stays with the sales person; next date required; a discount follows the present limit |
| Give to another person | person, reason | same task, new person, same date |
| Move to another day | date, reason | task moves; original date kept |
| Wrong number | note | goes to the operations manager to correct the number |
| Do not contact | nothing | recorded as STOP; closed as declined |
| Customer said no | reason, note | closed; stays in Expired - Not Renewed; can be reopened |

Reasons for no: price too high, unhappy with the service, uses another company, bought a new product, product not in use, moved away, other (note required).

## Service call
| Result | Staff enter | What happens |
|---|---|---|
| Confirmed | date, time, technician or Automatic | visit approved; task goes to the technician |
| Wants another day | new date, reason | visit moves, logged as a delay; approve now or call again |
| Call back later | date, time, note | task moves; the visit's date does not |
| Not in town until | date | as Wants another day |
| No answer / busy / switched off | nothing | next working day; third in a row alerts the operations manager |
| Give to another person | person, reason | same task, new person |
| Wrong number | note | goes to the operations manager |
| Already serviced | date, reason | operations manager confirms; visit completed with that date |
| Does not want this visit | reason | operations manager confirms; visit cancelled, others stay |

## Rules
- Each result is one line in the task history: who, when, result, note, old and new date.
- Dates must be today or later. A renewal date after expiry is allowed, with a warning.
- One function per call type (`log_amc_renewal_followup`, `log_service_call`) checks the required fields on the server.
- Result codes are fixed in the database; no settings screen for them.

## Acceptance criteria
- AC1: every row above works and refuses to save without its required fields.
- AC2: after any result the task is closed, or has a person and a date today or later.
- AC3: three no-answers in a row alert once; a call that gets through resets the count.
- AC4: declined can be reopened; "Do not contact" stops renewal messages at once.
- AC5: only the task's person, operations manager or master can save a result. The master can do so on every task without being assigned to it.
