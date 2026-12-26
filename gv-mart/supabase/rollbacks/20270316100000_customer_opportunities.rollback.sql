-- ROLLBACK 20270316100000_customer_opportunities (build-docs/features/customer-opportunities.md).
-- Restores move_lead_to_customer's live body, drops the two leads triggers, the functions, both tables and the settings
-- columns. Leads already made from opportunities are real leads and are kept (with their 'customer_data' source row).
begin;

-- move_lead_to_customer as it was before 20270316100000 (md5 9fb6d30f2ea412943c209c68d2888aca)
create or replace function public.move_lead_to_customer(p_lead_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_org_id uuid := public.current_org_id();
  v_lead public.leads;
  v_customer_id uuid;
  v_normalized_mobile text;
begin
  if not public.is_sales_staff() then
    raise exception 'move_lead_to_customer: caller is not sales staff';
  end if;

  select * into v_lead from public.leads where id = p_lead_id and org_id = v_org_id;
  if not found then
    raise exception 'move_lead_to_customer: lead % not found', p_lead_id;
  end if;

  v_customer_id := v_lead.customer_id;

  if v_customer_id is null then
    if v_lead.mobile is null or trim(v_lead.mobile) = '' then
      raise exception 'move_lead_to_customer: this lead has no mobile number, so a customer cannot be created from it';
    end if;

    v_normalized_mobile := public.normalize_mobile(v_lead.mobile);

    perform pg_advisory_xact_lock(hashtext(v_org_id::text || v_normalized_mobile));

    select id into v_customer_id from public.customers where org_id = v_org_id and mobile = v_normalized_mobile limit 1;
    if v_customer_id is null then
      insert into public.customers (org_id, name, mobile, source, needs_setup)
      values (v_org_id, v_lead.name, v_normalized_mobile, v_lead.source, true)
      returning id into v_customer_id;
    end if;
  end if;

  update public.quotations set customer_id = v_customer_id
    where lead_id = v_lead.id and customer_id is null;

  perform public._carry_over_lead_referral(v_org_id, v_lead.id, v_customer_id, v_lead.mobile, v_lead.referred_by_user_id);

  insert into public.audit_log (org_id, actor_id, action, table_name, row_id, before, after)
  values (v_org_id, auth.uid(), 'DELETE', 'leads', v_lead.id, to_jsonb(v_lead),
          jsonb_build_object('moved_to_customer_id', v_customer_id));

  delete from public.leads where id = v_lead.id;

  return v_customer_id;
end;
$function$;

drop trigger if exists zz_lead_opportunity_sync on public.leads;
drop trigger if exists zz_lead_opportunity_on_delete on public.leads;
drop function if exists public._trg_lead_opportunity_sync();
drop function if exists public._trg_lead_opportunity_on_delete();
drop function if exists public.move_opportunity_to_lead(uuid);
drop function if exists public.save_customer_interest(uuid, uuid, uuid, boolean, text, numeric, date);
drop function if exists public.get_customer_interest(uuid);
drop function if exists public._customer_suggestions(uuid);
drop table if exists public.customer_opportunities;
drop table if exists public.customer_interests;

-- the lead source row stays where a lead uses it
select set_config('app.lead_lists_cleanup', 'on', true);
delete from public.lead_sources ls
where ls.key = 'customer_data'
  and not exists (select 1 from public.leads l where l.org_id = ls.org_id and l.source = 'customer_data');

alter table public.settings
  drop column if exists suggest_scale_remover_hardness_ppm,
  drop column if exists suggest_ro_tds_ppm;

delete from supabase_migrations.schema_migrations where version = '20270316100000';
commit;
notify pgrst, 'reload schema';
