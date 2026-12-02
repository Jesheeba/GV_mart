# Audit item 13a: remove Campaigns (owner decision 2026-11-12)

## Purpose
Campaigns was a log-only page ("nothing is sent to customers from here"); the owner chose to remove it on 2026-11-12, but that removal was never committed, so the page stayed on main.

## Changes
- Removed: CampaignsPage, its route (now redirects `/admin/campaigns` → `/admin/automation`), nav entry (+ nav.test role map), hooks, service functions, validation schema, en/ta keys (text-level removal, parsed result checked to differ only by those keys), `campaigns` table type.
- Migration `20270125170000`: `drop table if exists public.campaigns` (no CASCADE). Live 2026-12-02: 0 rows, only its own constraint + 2 policies depend on it, no FKs/functions. Rehearsed; live table confirmed still present after.
- Deploy order: frontend first, then the drop.

## Acceptance criteria
- AC1 no Campaigns code/keys remain; old URL redirects. AC2 drop removes table + policies; nothing else.
