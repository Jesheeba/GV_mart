-- Rollback for 20270314100000 tech-stock-suggest.
-- ORDER: roll the app back FIRST (hand-over form "Suggest" button), then run this file. Read-only function: no data to restore.
drop function public.suggest_handover_qty(uuid);
