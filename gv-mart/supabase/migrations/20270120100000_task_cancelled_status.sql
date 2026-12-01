-- Task accountability, part A (design: build-docs/features/task-accountability.md).
-- Adds the one new stored task state. Postgres cannot use an enum value in the transaction that adds it, so this file is applied
-- (and committed) on its own before 20270120100100_task_accountability.sql. Additive only: nothing writes 'cancelled' until part B.
-- "In Progress" is NOT an enum value on purpose: it is status 'open' + started_at set, so every system closer that filters
-- status = 'open' (mark_po_paid, sync_outstanding_tasks, water follow-up) still closes a task someone has started.
alter type public.task_status add value if not exists 'cancelled';
