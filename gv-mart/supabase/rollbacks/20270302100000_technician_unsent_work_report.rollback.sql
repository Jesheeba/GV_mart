-- Rollback for 20270302100000: the function is new, so dropping it restores the previous state.
-- Notifications it already created (type technician_unsent_work) are left in place.
drop function if exists public.report_technician_unsent_work(jsonb);
