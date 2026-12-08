-- serial numbers: close the direct-write loophole (owner 2026-12-08 "yes close it"). RLS warranties_write_ops_sales lets
-- operation_admin / sales_admin UPDATE (and INSERT) warranties straight from the client, which could set serial_no without
-- set_warranty_serial's role rule (master / sales_admin; technician fills empty only) and without its audit_log row.
-- Fix: a signed-in user (role authenticated / anon) may not set or change serial_no directly. Every legitimate writer
-- (set_warranty_serial, create_sale, register_product_via_qr) is SECURITY DEFINER owned by postgres, so it runs as
-- postgres and is not affected; service_role (edge functions) is not affected either. Other columns stay editable as before.
begin;

create or replace function public._warranty_serial_via_rpc_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon')
     and ((tg_op = 'INSERT' and new.serial_no is not null)
          or (tg_op = 'UPDATE' and new.serial_no is distinct from old.serial_no)) then
    raise exception 'warranties: the serial number can only be changed with set_warranty_serial'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public._warranty_serial_via_rpc_only() from public, anon, authenticated;

drop trigger if exists warranties_serial_via_rpc_only on public.warranties;
create trigger warranties_serial_via_rpc_only
  before insert or update of serial_no on public.warranties
  for each row execute function public._warranty_serial_via_rpc_only();

commit;
