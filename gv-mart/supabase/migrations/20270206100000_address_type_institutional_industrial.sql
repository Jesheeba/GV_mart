-- Address type: add Institutional and Industrial (owner request 2026-12-04).
-- Additive only: existing rows and the 'residential' default are untouched.
-- ADD VALUE cannot be used in the same transaction that adds it; nothing here uses it.
alter type public.address_type add value if not exists 'institutional';
alter type public.address_type add value if not exists 'industrial';
