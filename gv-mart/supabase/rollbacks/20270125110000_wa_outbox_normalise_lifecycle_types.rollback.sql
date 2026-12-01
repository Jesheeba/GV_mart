-- ROLLBACK for 20270125110000: restore the 4-type normaliser of 20261016330000 (lifecycle/PO rows then stay 'sent' under v2 = never sent).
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
     and new.ref_type in ('service_ticket', 'service_visit', 'invoice', 'purchase_quote_request')
     and public.wa_dispatch_v2_applies(new.org_id, new.to_mobile)
  then
    new.status := 'pending';
  end if;
  return new;
end;
$$;

revoke all on function public._trg_wa_outbox_pending_normalise() from public, anon, authenticated;
