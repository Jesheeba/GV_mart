-- Rollback for 20270328100000_amc_renewals.sql. Put the app back first. Export amc_renewals and the 'call' lines first if they matter:
-- call results stay in the task history as notes, renewal tasks stay as normal tasks.
drop trigger aab_guard_amc_renewal_task on public.tasks;
drop trigger zz_amc_renewal_cancelled on public.amc_contracts;
drop trigger zz_amc_renewal_sold on public.amc_contracts;
drop trigger aa_amc_renewal_link_guard on public.amc_contracts;
drop trigger aa_amc_renewal_link on public.amc_contracts;
drop function public.list_amc_renewals(text, date, date, text, uuid);
drop function public.renew_amc_contract(uuid, uuid, public.payment_method, text, text, boolean, boolean);
drop function public.log_amc_renewal_followup(uuid, text, text, date, time, text, numeric, uuid);
drop function public._amc_renewal_for_action(uuid);
drop function public._trg_guard_amc_renewal_task();
drop function public.list_renewal_people(uuid);
drop function public._trg_amc_renewal_cancelled();
drop function public._trg_amc_renewal_sold();
drop function public._trg_amc_renewal_link_guard();
drop function public._trg_amc_renewal_link();
drop function public._amc_renewal_task(uuid, date, timestamptz, uuid, text);
drop function public._amc_renewal_lock(uuid, uuid);
drop function public._amc_office_person(uuid);
alter table public.task_logs disable trigger task_logs_immutable;
update public.task_logs set kind = 'note', note = concat_ws(': ', 'Call result ' || to_value, note) where kind = 'call';
alter table public.task_logs enable trigger task_logs_immutable;
alter table public.task_logs drop constraint task_logs_kind_check;
alter table public.task_logs add constraint task_logs_kind_check check (kind in ('note', 'reassigned', 'status', 'due_moved', 'started', 'verified'));
drop index public.tasks_amc_renewal_uniq;
drop table public.amc_renewals;
drop index public.amc_contracts_renewed_from_uniq;
alter table public.amc_contracts drop column renewed_from_contract_id;
