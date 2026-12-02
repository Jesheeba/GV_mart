-- service-to-sale (2026-12-02, owner). New ticket status 'converted' = the customer chose to buy a new product instead of
-- repairing. Own file: the new value can't be used in the transaction that adds it. Additive only.
alter type public.ticket_status add value if not exists 'converted';
