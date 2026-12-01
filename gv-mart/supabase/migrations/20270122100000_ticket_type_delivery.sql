-- sale-delivery (2026-12-01, owner): new ticket type for a delivery-only job (build-docs/features/sale-delivery.md).
-- Own file: a new enum value can't be used in the same transaction that adds it, so this commits before
-- 20270122100100_sale_delivery.sql. Additive only; existing rows/functions are unaffected.
alter type public.ticket_type add value if not exists 'delivery';
