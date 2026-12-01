# Audit item 1: Segment Builder RPC org guard (Critical)

## Purpose
`audience_segment_match_count`, `_match_preview` and `_field_values` are SECURITY DEFINER, granted to `authenticated`, and trusted the caller's `p_org_id`. Any signed-in user (technician, customer login) could list every customer's name + mobile. Found in the 2026-12-01 audit; confirmed against the live catalogue.

## Architecture
- Migration `20270125100000_segment_rpc_org_guard.sql`: new `_audience_segment_assert_access(p_org_id)` = `is_master()` and `p_org_id = current_org_id()`, else 42501. Called first in all three. Bodies otherwise unchanged. Preview limit capped at 50 (UI asks for 5).
- Same gate as `audience_segments` RLS and `audience_segment_send_now` (master only).
- Rollback `supabase/rollbacks/20270125100000_segment_rpc_org_guard.rollback.sql` restores the vulnerable versions: emergency only.

## Impact map
- `src/services/audienceSegments.ts` (matchCount/matchPreview/fieldValues) → Automation > Segments tab. Master: unchanged. sales_admin: the tab was already empty for them (RLS master-only); count/preview now error instead of leaking.
- No other caller (grepped src + edge functions). Grants unchanged (CREATE OR REPLACE).

## Edge cases
- Other org's master, technician, customer, sales_admin → 42501. Anon → no EXECUTE (unchanged).
- `p_limit` null/negative/huge → 0..50.
- Other definer functions taking `p_org_id` without `current_org_id()` that are client-callable (live probe 2026-12-01): `*_with_referrer` wrappers (inner functions check the org; their referrer write rolls back on refusal), `record_technician_arrival_address` / `_pin_correction` (ticket must be in `p_org_id` and assigned to the calling technician), `lead_next_working_day` (working-day calendar only). Reviewed safe and allowlisted.

## Acceptance criteria
- AC1 master of own org: count, preview, field values work.
- AC2 master of another org: all three refused.
- AC3 technician, customer login, sales_admin of the same org: refused.
- AC4 anon no EXECUTE; authenticated keeps EXECUTE.
- AC5 preview returns at most 50 rows.
- AC6 no unreviewed client-callable definer function trusts `p_org_id` (live catalogue check + vitest static guard for new migrations).
