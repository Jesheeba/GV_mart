# PLAN — Service page time filter (2026-12-19)

Branch `feat/service-time-filter` (from main d0a0c25), worktree `_local_only/worktrees/service-time-filter`. Previous plans are in git history.

## 1. Goal and scope
- Admin → Service ticket list gets a time filter: **All time / Day / Week / Month / Year / Custom**, by ticket **raised date** (IST). Opens on All time.
- **Out of scope:** appointment-date filtering, saving the choice in the URL, Appointments page, technician app, Reports tabs (they already have the filter), any DB/RPC change.

## 2. Project memory respected
- Reuses the shared `PeriodFilter` (Day/Week Mon–Sun already built for Sales & Service report) — no second picker.
- Check-before-build: no time filter exists on the Service page (only status chips); Reports Service tab already has one and is untouched.
- Worktree-only; push branch only; merge to main on owner's words. No DB write.

## 3. Features
1. `features/service-time-filter.md` — the only feature.

## 4. Challenge / assumption
- Opening on a period (e.g. this month) would hide older open/overdue tickets from the chips — that's why the default is All time (owner agreed).

## 5. Build order
1. `isRaisedInRange` helper + tests → 2. `PeriodFilter` `all` prop + test → 3. wire into `TicketsListPage` → tsc, vitest, local visual check → commit, push branch.
