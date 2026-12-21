-- Rollback for 20270225100000_whatsapp_stage_messages_fix.sql: the live body and plain AFTER INSERT trigger as read
-- 2026-12-21 (md5 25af918056a1f6972693798ab431d172), and the generic feedback template.

create or replace function public._milestone_invoice_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_customer record;
  v_rendered jsonb;
begin
  select id, mobile, name into v_customer from public.customers where id = new.customer_id;
  if v_customer.id is not null then
    v_rendered := public._wa_render_template(
      new.org_id, 'milestone.invoice',
      jsonb_build_object('customer_name', v_customer.name, 'invoice_id', new.id::text, 'total', new.total::text)
    );
    insert into public.whatsapp_outbox (org_id, direction, to_mobile, customer_id, milestone, template, type, payload, ref_type, ref_id, status)
    values (
      new.org_id, 'outbound', v_customer.mobile, v_customer.id, 'invoice', 'milestone.invoice',
      case when (v_rendered ->> 'found')::boolean then 'template' else 'text' end,
      jsonb_build_object('invoice_id', new.id, 'total', new.total, 'type', new.type) || case when (v_rendered ->> 'found')::boolean then jsonb_build_object('body', v_rendered ->> 'body') else '{}'::jsonb end,
      'invoice', new.id, 'sent'
    );
  end if;
  return new;
end;
$function$;

revoke all on function public._milestone_invoice_notify() from public, anon, authenticated;

drop trigger if exists invoices_milestone_notify on public.invoices;
create trigger invoices_milestone_notify
  after insert on public.invoices
  for each row execute function public._milestone_invoice_notify();

update public.whatsapp_event_templates
   set wasi_template_name = 'gvm_customer_feedback', updated_at = now()
 where event_key = 'feedback_request' and wasi_template_name = 'gvm_service_rating';
