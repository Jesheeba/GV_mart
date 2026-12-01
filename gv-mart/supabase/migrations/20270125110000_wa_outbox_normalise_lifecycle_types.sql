-- Audit 2026-12-01, item 2 (build-docs/features/audit-wa-dispatch-ref-types.md).
-- 20261204220000 wired lead / quotation / amc_contract / payment triggers that insert whatsapp_outbox rows as 'sent'
-- (the legacy convention, same as every other milestone trigger). The v2 pending-normalisation trigger
-- (20261016310000) only knew the first four milestone ref types, so with v2 on these rows stayed 'sent' and v2 (which
-- claims 'pending' only) never sent them. Staff-queued purchase_order rows had the same gap.
-- This extends the normaliser to every ref type the milestone dispatcher now scans (MILESTONE_REF_TYPES in
-- supabase/functions/_shared/wa-milestone-dispatch-core.ts). Inert while settings.wa_dispatch_v2_enabled is off
-- (today, both orgs). Body otherwise identical to the latest definition, 20261016330000 (per-number v2 scope via
-- wa_dispatch_v2_applies), which is what is live.

create or replace function public._trg_wa_outbox_pending_normalise()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.direction = 'outbound'
     and new.status = 'sent'
     and new.wa_message_id is null
     and new.ref_type in ('service_ticket', 'service_visit', 'invoice', 'purchase_quote_request',
                          'lead', 'quotation', 'amc_contract', 'payment', 'purchase_order')
     and public.wa_dispatch_v2_applies(new.org_id, new.to_mobile)
  then
    new.status := 'pending';
  end if;
  return new;
end;
$$;

revoke all on function public._trg_wa_outbox_pending_normalise() from public, anon, authenticated;
