-- 20270228100000 service-override-bill-check
-- The office "override OTP" (admin_override_visit_completion) closed a visit with no bill check. 20270220100000
-- made verify_visit_otp refuse with bill_missing while the ticket has no invoice; this gives the override the
-- same rule, so a visit can never be closed with the technician's bill still queued on the phone.
-- Body = live def (md5 8c35c9c67bbfacd3e30044d608a0726a) verbatim except the one bill_missing check.
-- CREATE OR REPLACE keeps the existing grants (postgres, authenticated, service_role).
do $g$ begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'admin_override_visit_completion') <> 1 then
    raise exception 'ABORT: admin_override_visit_completion overload count changed';
  end if;
  if (select md5(pg_get_functiondef('public.admin_override_visit_completion(uuid, uuid, text)'::regprocedure)))
     <> '8c35c9c67bbfacd3e30044d608a0726a' then
    raise exception 'ABORT: admin_override_visit_completion changed since the pin';
  end if;
end $g$;

CREATE OR REPLACE FUNCTION public.admin_override_visit_completion(p_org_id uuid, p_visit_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_visit service_visits;
  v_now timestamptz := now();
  v_reason text := nullif(btrim(p_reason), '');
  v_ticket service_tickets;
  v_actual_minutes integer;
begin
  if not public.is_ops_staff() then
    raise exception 'admin_override_visit_completion: only master or operation_admin may bypass OTP completion';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'admin_override_visit_completion: org mismatch';
  end if;
  if v_reason is null then
    raise exception 'admin_override_visit_completion: a reason is required';
  end if;

  select * into v_visit from public.service_visits where id = p_visit_id and org_id = p_org_id;
  if v_visit.id is null then
    raise exception 'admin_override_visit_completion: visit % not found', p_visit_id;
  end if;
  if v_visit.timer_end is not null then
    raise exception 'admin_override_visit_completion: visit % is already closed', p_visit_id;
  end if;

  -- 20270228100000: same rule as verify_visit_otp (20270220100000). The bill is queued offline on the
  -- technician's phone; closing the visit before it lands leaves a closed visit on a job with no bill.
  if not exists (select 1 from public.service_tickets t where t.id = v_visit.ticket_id and t.invoice_id is not null) then
    raise exception 'admin_override_visit_completion: bill_missing — the bill for visit % has not reached the server yet', p_visit_id;
  end if;

  insert into public.service_visit_otps (org_id, visit_id, code, generated_at, expires_at, attempts, bypassed_by, bypassed_reason, bypassed_at)
  values (p_org_id, p_visit_id, null, v_now, v_now, 0, auth.uid(), v_reason, v_now)
  on conflict (visit_id) do update set
    bypassed_by = excluded.bypassed_by,
    bypassed_reason = excluded.bypassed_reason,
    bypassed_at = excluded.bypassed_at;

  update public.service_visits set timer_end = v_now where id = p_visit_id;

  select * into v_ticket from public.service_tickets where id = v_visit.ticket_id;
  if v_visit.timer_start is not null then
    v_actual_minutes := ceil(extract(epoch from (v_now - v_visit.timer_start)) / 60);
    update public.service_visits
      set actual_duration_minutes = v_actual_minutes,
          completed_late = case when v_ticket.estimated_duration_minutes is not null
                                 then v_actual_minutes > v_ticket.estimated_duration_minutes
                                 else null end
      where id = p_visit_id;

    if v_ticket.estimated_duration_minutes is not null and v_actual_minutes > v_ticket.estimated_duration_minutes then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (
        p_org_id, 'operation_admin', 'service_delay', 'Job ran over estimated time (admin override)',
        format('Ticket %s took %s min (estimated %s min), completed via OTP override.', v_visit.ticket_id, v_actual_minutes, v_ticket.estimated_duration_minutes),
        v_visit.ticket_id
      );
    end if;
  end if;

  return jsonb_build_object('ok', true, 'visit_id', p_visit_id, 'timer_end', v_now, 'bypassed', true);
end;
$function$;
