-- whatsapp-stage-messages-fix (build-docs/features/whatsapp-stage-messages-fix.md), owner decisions 2026-12-21.
--
-- D1: no "thank you for purchasing" message for a SERVICE bill, an AMC bill or a rental bill.
--   The bill message (milestone.invoice -> gvm_purchase_confirmation) stays for product/spare SALES only.
--   A service bill is an invoice that an EARLIER service ticket points at (service_tickets.invoice_id, set in the
--   same transaction by the billing functions). A delivery/installation ticket made by create_sale points at its
--   sale invoice too, but it is created in the same transaction as the invoice (same now()), so it does not count.
--   The billing functions insert the invoice BEFORE they link the ticket, so the trigger becomes a DEFERRED
--   constraint trigger: it runs at commit, when the link exists. Body otherwise identical to the live one
--   (md5 25af918056a1f6972693798ab431d172 read 2026-12-21).
--   AMC bills already get gvm_amc_registration; rental bills had wording that does not fit.
-- D2: the rating message uses gvm_service_rating (1-5 star link) instead of the generic gvm_customer_feedback.
--   Same parameters (customer_name, feedback_link), so wa-scheduled-tasks needs no change for it.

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
  -- D1: sales only
  if new.type not in ('product', 'spare') then
    return new;
  end if;
  if exists (
    select 1 from public.service_tickets t
    where t.invoice_id = new.id and t.created_at < new.created_at
  ) then
    return new;
  end if;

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
create constraint trigger invoices_milestone_notify
  after insert on public.invoices
  deferrable initially deferred
  for each row execute function public._milestone_invoice_notify();

-- D2
update public.whatsapp_event_templates
   set wasi_template_name = 'gvm_service_rating', updated_at = now()
 where event_key = 'feedback_request' and wasi_template_name = 'gvm_customer_feedback';
