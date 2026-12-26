# Customer Management Phase 3: suggestions, customer interest, opportunities, Move to Lead

## Purpose
Turn the Customer Data form (Phase 2) into sales leads. The system suggests products from the customer's problems, owned products, needs and water test. Staff record the customer's answer with a reason. A "Yes" becomes a sales opportunity, and one button moves it into the existing Leads module.

## Decisions (owner-approved Section 0 defaults + Phase 3 choices; listed in the phase report)
- **Rules engine, no AI service.** Suggestions are computed live in SQL (`_customer_suggestions`) and never stored. Recalculation on every read is automatic, and staff answers live in their own table, so the engine never overwrites them (rule 7).
- **Suggestion rows are product categories** (as in Phase 2). An interest row is one category, plus an optional specific product (for example two MGF products, each with its own answer). GV price = the chosen product's price. No product, or price 0, shows "No data".
- **Rules** (thresholds in `settings`, editable in Settings → Customer profile):
  1. A ticked problem or want → its linked categories (source `problem`).
  2. Categories the customer owns (active unit, or answer "has it") are removed.
  3. Hardness (latest reading) ≥ `suggest_scale_remover_hardness_ppm` (default 1500 ppm) → Scale Remover, never Softener. Below it → Softener, not Scale Remover. Hardness unknown → both, with "hardness not tested". Applies only to problem-derived rows; an explicit "needs it" answer stays.
  4. TDS (latest reading) ≥ `suggest_ro_tds_ppm` (default 500 ppm), and no RO-family category owned → Domestic RO (source `water_test`).
  5. Section 3 "Do you need it?" = Yes → that category (source `not_owned`). Its budget and date pre-fill the answer form; staff add the reason.
  6. One row per category. The source is chosen in this order: problem, then water_test, then not_owned. Every reason is kept.
- **Categories are matched by name**, as Phase 2 already does for variants and seeds: `softener`, `scale remover`, `domestic ro`; RO family = a name with "RO" as a separate word ("UV / Non-RO Filter" is not RO). Renaming those categories disables the matching rule.
- **Latest reading** = the newest staff test or technician visit reading (a tie goes to the staff test), the same rule as the tab. With no reading at all, the customer's stored TDS and hardness are used.
- **Reason** is mandatory for Yes and No (3–500 characters). Yes needs a date that is not in the past (a saved date may stay). Budget is optional for both.
- **Opportunities:** types sales, service and AMC exist in the table, but Phase 3 creates only Sales; Service and AMC come with Phase 4. Statuses: open → moved_to_lead → won/lost.
  - Only one open or moved opportunity per customer + type + category + product.
  - Owner = the staff member who recorded the Yes.
  - Yes → No closes an open opportunity as lost. A moved one is left to its lead.
- **Move to Lead** (master and sales_admin, the existing lead-insert rule):
  - The opportunity row is locked, so pressing twice returns the same lead.
  - An open lead for the same customer + product (or, with no product, the same category) is linked instead of a new one.
  - The new lead is created through the normal insert, so all existing lead triggers run: auto-assign, initial follow-up, is_test, automation.
  - Fields filled in: source `customer_data` (system lead source, created on use), kind product, product_id (plus the product's type), budget, `when_needed` = "DD Mon YYYY", `customer_requirement` = category / product, notes = the customer's reason and why it was suggested.
- **Lead → opportunity sync:** a trigger on `leads.status` sets won → won, lost → lost, and a reopened lead → moved_to_lead (skipped if that would clash with a newer open opportunity).
  - `move_lead_to_customer` (lead converted, row deleted) → won. It now sets `app.lead_moved_to_customer` before its delete; its body is otherwise unchanged and md5-pinned.
  - Any other lead delete → the opportunity returns to open.
- **UI:** the Customer Data tab gains Section 5 "Customer interest", a "Sales opportunities" block (filter by product, Move to Lead / Open lead) and an "Existing products" block (flat list of active units).

## Architecture
- Migration `20270316100000_customer_opportunities.sql`:
  - settings: 2 thresholds.
  - Tables: `customer_interests`, `customer_opportunities` (staff read RLS, writes only via RPCs, audit + updated_at triggers).
  - `_customer_suggestions`; RPCs `get_customer_interest`, `save_customer_interest`, `move_opportunity_to_lead`.
  - Lead triggers `zz_lead_opportunity_sync` (after update of status) and `zz_lead_opportunity_on_delete` (before delete).
  - `move_lead_to_customer` re-issued.
  - Lead source row `customer_data` for every org.
- App:
  - `services/customerInterest.ts`, hooks in `useCustomerData.ts` (query key under `["customers","data",id]`, so every section save refreshes the suggestions).
  - Validation `interestError` in `lib/validation/customerData.ts`.
  - `data/InterestSection.tsx`, `data/OpportunitiesBlock.tsx`, `data/ExistingProductsBlock.tsx`.
  - Settings thresholds.

## Impact map
- `leads`: two new triggers. Status changes and deletes from every path (update_lead_status, log_lead_outcome, reopen_lead, delete_lead, move_lead_to_customer, create_sale/quotation paths) update linked opportunities only, and never block. Leads with no link are untouched.
- `move_lead_to_customer`: one added `set_config` line (pinned).
- `lead_sources`: one row per org (`customer_data`, system). The Leads source filter and labels show it.
- `settings`: 2 columns (defaults; Settings form + zod schema).
- `products` / `product_categories`: read only. The FK from interests/opportunities to products blocks a hard delete of a product used here (products are deactivated, not deleted, in practice).
- Customer Data tab (Phase 2): new sections only. Section 2/3/4 saves refresh the suggestions through the shared query key.
- Guard tests: no function names match the test-customer WATCHED pattern; no `p_org_id` parameters; no whatsapp_outbox writes.

## Edge cases
- No problems, tests or answers → "No suggestions yet" plus Add product.
- A category with no products → GV price "No data", and the lead carries the category in its requirement text.
- A product from another category or org → rejected. A deactivated product can't be newly chosen.
- A double click on Move to Lead → one lead (row lock). Move on a closed opportunity → error. Move by operation_admin → not allowed (button hidden).
- An open lead already exists → it is linked and shown, with no duplicate.
- Lead reopened after a new opportunity was opened → the old one stays closed (unique index respected).
- Customer deleted → interests and opportunities cascade. Lead deleted → its opportunity returns to open.
- Test customers: leads inherit is_test through the existing trigger.

## Acceptance criteria (spec section 9 + Part C)
- AC3: Sediment ticked, nothing owned → 20-inch Jumbo and MGF suggested. Jumbo owned → Jumbo not suggested.
- AC4: Hard water + hardness 800 → Softener (no Scale Remover). Hardness 1500 → Scale Remover only.
- TDS ≥ 500 and no RO owned → Domestic RO. Owning an RO-family category → not suggested.
- Need = Yes in Section 3 → suggested with source not_owned.
- A category is never suggested twice. Saved answers are never changed by recalculation.
- AC5: Saving without a reason is blocked (Yes and No). Yes without a date is blocked (client and server).
- Yes → one open sales opportunity; saving Yes again updates it, with no second one. Yes → No → lost.
- AC6: Move to Lead twice → one lead, with product, budget, reason (notes) and date filled in. An existing open lead for the same customer + product is linked, not duplicated.
- Lead won/lost → opportunity won/lost. Lead moved to customer → won. Lead deleted → open.
- Existing lead flows unchanged (rehearsal runs update_lead_status, reopen_lead, delete_lead, move_lead_to_customer on unlinked leads).

## Status
- SHIPPED 2026-12-26: migration 20270316100000 APPLIED LIVE on owner "go apply" (renumbered from 20270301100000; guarded single transaction, rehearsal re-run 81/81 on the day). Postcheck: 2 tables with RLS, 3 RPCs for authenticated, 0 anon, both leads triggers, move_lead_to_customer md5 89ff0a36 (flag line present), lead source in all 8 orgs, settings 1500/500, real org 3 suggestions. Merged to main.
