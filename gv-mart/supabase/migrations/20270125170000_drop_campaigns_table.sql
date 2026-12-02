-- Audit 2026-12-01, item 13: Campaigns removed (owner decision 2026-11-12: log-only page, nothing was ever sent).
-- Live check 2026-12-02 (read-only): 0 rows; only its own check constraint and 2 policies depend on it; no foreign keys
-- into it; no function mentions it. Plain DROP (no CASCADE) so anything unexpected makes this fail instead of vanishing.
-- Deploy order: ship the frontend without the Campaigns page FIRST, then apply this.
drop table if exists public.campaigns;
