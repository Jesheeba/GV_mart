# Cash flow and outstanding (release 2, needs A4)

**Purpose:** profit is not money in hand. Show cash, what is owed to us, and what we owe.

## Architecture
- `cash_accounts` (Cash, Bank): opening balance and date, typed by the owner. `cash_checks`: counted balance on a date.
- `loans` (lender, principal, start date, EMI) and `loan_payments` split into principal and interest. Interest also becomes a Loan Interest expense; principal never does.
- Money in = invoice money received. Money out = expenses paid, supplier bills paid, asset purchases, loan payments, refunds.
- To receive: existing Customer Outstanding, as a section here. To pay: supplier bills not yet paid. Upcoming: supplier due dates, EMI, recurring tasks.

## Known gaps to close first
- `payments` misses the first payment made at sale time, so it cannot be the only source for money in.
- Expenses do not say if they were paid by cash or bank: add `paid_from`, default Bank.
- Supplier bills with no purchase order have no paid date.

## Impact map
- Purchase (paid date), Sale cancellation (refunds), Expenses form (`paid_from`), Customer Outstanding page, reminders.

## Edge cases
- Calculated balance differs from the counted one: show the difference, never adjust silently.
- Transfer between cash and bank is neither income nor expense.
- Cheque counted as paid but later bounced: comes off on the bounce date.

## Acceptance
- Opening + in - out = closing, for each account and in total.
- A loan EMI of 10,000 with 2,000 interest lowers cash by 10,000 and profit by 2,000.
