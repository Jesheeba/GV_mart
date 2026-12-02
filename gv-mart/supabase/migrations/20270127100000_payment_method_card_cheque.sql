-- payment-modes (2026-12-02, owner): Card and Cheque payment modes. Own file: new enum values can't be used in the
-- transaction that adds them, so this commits before 20270127100100_payment_modes.sql. Additive only.
alter type public.payment_method add value if not exists 'card';
alter type public.payment_method add value if not exists 'cheque';
