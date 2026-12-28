# Accounts screens

**Purpose:** the owner understands the month without knowing accounting words.

## Layout
- One Accounts page, one period picker at the top shared by all tabs, tab kept in the URL.
- Tabs: **Dashboard, Revenue, Expenses, Assets, Cash Flow, Reports.** Cash Flow appears with release 2.
- `+ Add expense` stays visible on every tab.

**Dashboard**, in this order:
1. Break-even bar: "₹7,50,000 needed this month. You are at ₹9,00,000: ₹1,50,000 above."
2. Four cards: Revenue, Total cost, Gross profit, Net profit. Each shows change from last month and opens its tab.
3. Sales and Service side by side: revenue, direct cost, gross profit and %, net profit.
4. Needs attention: missing cost prices, unposted salaries, categories to check. Hidden when empty.

**Revenue:** Sales and Service blocks with their parts, share and collected amount.
**Expenses:** eight group rows that open to their expenses; filters for group, Sales / Service / Common, Fixed / Variable; Edit, Remove, Make it an asset on each row.
**Assets:** total value now, cost per month, list with a used-life bar; Add asset shows the monthly amount while typing.
**Reports:** P&L, Sales profit, Service profit, Expense analysis (year comparison and salary by staff move here), Break-even. Each exports CSV.

## Add expense
- Side panel (full screen on phone): Amount, Category (searchable, by group, recent ones first), Date (today), Note, optional bill photo.
- One line under the category: "Common · Indirect · Fixed" with **Change**.
- Save, and Save and add another.
- Choosing Laptop, Interior or similar words in the note, or a large amount, offers "Spread this over its life?".

## Impact map
- `AccountsPage`, `PnlReportTab` (used only here), `ManageCategoriesDialog`, `nav.ts`, `router.tsx`, language files. `/admin/accounts/outstanding` and its sidebar link keep working.
- Reuses PeriodFilter, Card, Tabs, Dialog, ChoiceSelect, ColumnPicker. No new library.

## Edge cases
- Loading, empty and failed states on every block. First use shows "Add your first expense".
- Every accounting term has a one-line plain explanation on tap.
- Colour is never the only sign of profit or loss. Usable at 360 px width and by keyboard.
- Tamil and English text for every new label, if the app language is Tamil.

## Acceptance
- Add an expense in 3 inputs; Dashboard, Expenses and Reports all change at once.
- The same period shows the same profit on every tab.
- No side scroll at 360 px. All labels present in each language file.
