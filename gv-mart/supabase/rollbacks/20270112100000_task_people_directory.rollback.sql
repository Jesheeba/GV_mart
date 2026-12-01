-- Rollback for 20270112100000_task_people_directory. The app's task picker falls back to an empty/self-only list for
-- technicians again once this is dropped (the pre-fix behaviour); staff are unaffected only if the app code is also
-- reverted, since the app now calls this function for everyone.
drop function if exists public.list_task_people();
