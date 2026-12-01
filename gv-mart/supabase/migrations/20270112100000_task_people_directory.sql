-- Task people directory: lets EVERY internal user (staff + technicians) see who they can assign a task to.
-- See build-docs/features/task-assign-everyone.md.
--
-- Why: the task assign/reassign picker, the task cards' assignee/assigner names and the huddle name map all read
-- `profiles` directly. profiles RLS only lets is_staff() (master/operation_admin/sales_admin) read other rows, so a
-- technician saw only themself: they could not assign a task to anyone else, and other people's names showed as
-- "Unknown user". tasks_insert_assign already allows a technician to assign to anyone — only the read was missing.
--
-- Deliberately NOT a wider profiles policy: that would hand technicians every profile column (phone, address, ...).
-- This returns only id, name, role, task colour and active flag, for internal roles of the caller's own org.
-- Callable only by an active staff user or an active technician; anyone else (customer, inactive user, anon) gets
-- no rows. is_staff() and current_technician_id() both already require is_active.

create or replace function public.list_task_people()
returns table (id uuid, full_name text, role public.user_role, task_color text, is_active boolean)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.full_name, p.role, p.task_color, p.is_active
    from public.profiles p
   where p.org_id = public.current_org_id()
     and p.role in ('master', 'operation_admin', 'sales_admin', 'technician')
     and (public.is_staff() or public.current_technician_id() is not null)
   order by p.full_name
$$;

-- This project auto-grants EXECUTE on new functions to anon (see 20261024100000); close it explicitly.
revoke all on function public.list_task_people() from public, anon;
grant execute on function public.list_task_people() to authenticated;
