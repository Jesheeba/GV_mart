# PLAN — Technician Performance Scorecard (2026-12-15)

Branch `feat/technician-scorecard` (from main 05b6355), worktree `_local_only/worktrees/tech-scorecard`. Previous plans are in git history.

## 1. Goal and scope
A monthly scorecard per technician: score /100 + grade, built from the client's 5 photos:
- Photo 2: **P1 Attendance & work-time utilisation**, **P2 Call productivity & time management** (+ "paid call average" added by owner).
- Photo 1: **P3 Technician total employee cost** (3-B).
- Photo 3: **P4 Cost & profitability**, **P5 Tech contribution** (ratings, reviews, incentive, avg cost, referral leads/conversion/revenue).
- Photo 5: P5 referral revenue split into **AMC / Service / Product value**.
- Photo 4: **final score card** — Attendance /10, Productivity /20, Profitability /25, Service Quality /25, Customer Experience /10, Sales Contribution /10 → /100, grade.

Who uses it: master (full card incl. costs, Reports); each technician (own score, grade, 6 bars, no money figures, app Profile).

**Out of scope:** linking score to salary/incentive (no pay change); storing/freezing monthly scores; holiday calendar; GPS-derived travel/idle; editing the existing Performance tab; PDF export.

## 2. Project memory respected
- No composite score exists (Profile "KPI score" placeholder, TechniciansList comment) → this fills that gap, no duplicate. `report_performance` / Performance tab stays untouched (raw per-tech table); scorecard reuses its definitions where they overlap (jobs, on-time, rating, conversion).
- Scope guard: no fixed ₹/% numbers in code — every target and cost amount is owner-editable data.
- DB: no write unless owner names it; migrations rehearsed (`RAISE EXCEPTION 'RESULTS'`), applied only on owner's words. Never call `compute_salary` / Compute on the real month.
- Report RPC pattern of `report_service_dashboard`: definer, `_report_org()`, IST window, test-data exclusion, cost fields master-only, manifest entry in `test-customer-guard.manifest.json`.
- Worktree-only; push branch only; merge on owner's words.

## 3. Decisions (owner, 2026-12-15)
1. Missing cost items → **fixed monthly amounts per technician** (accommodation, food, ESI/PF, other), versioned by effective month; **per-month entries** for overtime ₹, travel ₹, rewards ₹. Salary, incentive, petrol, mobile come from the period's `salaries` row.
2. Overhead → **shared by revenue**: tech overhead = month's overhead expenses × (tech revenue ÷ company revenue).
3. Scoring → **editable targets**: each metric scores linearly between a "zero" and a "full marks" value; defaults proposed in `features/tech-scorecard-scoring.md`; grades A+ ≥90, A ≥80, B ≥70, C ≥60, D <60.
4. Visibility → **master full card; technician sees own score/grade/bars only**.

## 4. Challenges / assumptions (owner to correct)
- ChatGPT share link is dead (503) — scoring rules there were not used. Paste it and targets can be adjusted (data only, no rebuild).
- Photo 3's example figures don't add up (2,00,000 revenue − 1,60,000 cost = 40,000, sheet says net 10,000 / gross 30,000). Using: **Gross = revenue − spare cost − employee cost; Net = gross − overhead.**
- Profit uses revenue **excluding GST** (GST isn't income). Service tab shows GST-inclusive revenue, so the two screens will differ by the GST amount — labelled.
- Spare cost = real cost price (`spares.cost_price` / invoice cost snapshot) incl. free warranty/AMC spares. Missing cost prices make profit look too high → card shows "N spares without cost price".
- "Paid call average" read as **average bill value per paid call**; "Average cost" (photo 3) as **total tech cost ÷ completed calls**. Both shown.
- "Ideal hours" read as **Idle hours**. Travel hours = km logged × `per_km_minutes` (estimate); idle = on-duty − on-job − breaks − travel. Labelled "estimate".
- Working days = org work weekdays (no holiday calendar exists — holidays count as absent until one is built).
- Metric with no data (e.g. no ratings) is left out and the score is rescaled; the card says "scored on X of 100 points".
- If the month's payroll isn't computed yet, salary/incentive/petrol/mobile show ₹0 with a warning — the scorecard never computes payroll.

## 5. Features (build order = dependency order)
1. [tech-scorecard-cost-inputs](features/tech-scorecard-cost-inputs.md) — 2 tables + RPCs + Technician → "Costs" tab. Needed by P3/P4.
2. [tech-scorecard-scoring](features/tech-scorecard-scoring.md) — `scorecard_metrics` targets table, seeded defaults, Masters → "Scorecard targets" tab.
3. [tech-scorecard-report](features/tech-scorecard-report.md) — `report_technician_scorecard(p_month)`: all 5 pillar blocks + 6 scores + grade per technician.
4. [tech-scorecard-reports-tab](features/tech-scorecard-reports-tab.md) — Reports → "Technician Scorecard": ranked list + photo-4 card + 5 pillar sections.
5. [tech-scorecard-technician-view](features/tech-scorecard-technician-view.md) — `technician_my_scorecard(p_month)` + Profile card replacing the placeholder.

Features 1–3 share one migration (DB first); 4–5 are app-only. Each feature: tests → commit → push branch. One rehearsal of the migration, applied only on owner's words, then merge on owner's words.

---

# PLAN — Technician location permission flow (2026-12-17, awaiting approval)

## 1. Goal and scope
- Stop technicians getting stuck on "Location access denied" (repeated on an iPhone, test tech Aakash). Make the flow feel like a normal app.
- Cause: location is requested automatically at login with no explanation. One "Don't Allow" and the browser blocks the site permanently. Help text is Android-only.
- **Out of scope:** background tracking while the app is closed, changes to geofence/attendance rules, the admin live map, any DB change.

## 2. Project memory respected
- Self-heal banner fix (`useGeoPermissionRecheck`, merged 2026-10-29) is reused, not rebuilt.
- `geo.ts` error classification is correct (browser really returns code 1) — not changed.
- OTA updates can't ship native code → Part B needs new APK/iOS builds.
- Worktree-only: `_local_only/worktrees/location-permission-flow`, branch `feat/location-permission-flow`.

## 3. Features (build order)
1. **[location-permission-web](features/location-permission-web.md)** — explain-before-popup gate + exact-phone help steps. Ships via Vercel on merge. Helps everyone at once.
2. **[location-permission-native](features/location-permission-native.md)** — "Open Settings" + auto re-check in the installed app. Depends on 1 (same hook/card). Android APK first; iOS when a Mac + Apple account exist.

## 4. Open questions
- iOS build: is there a Mac + Apple Developer account, or should we use a cloud Mac build?
- Merge to main / deploy after Part A tests pass: needs owner's go.

---

# PLAN — Location timeout help + stale attendance verdict (2026-12-19, approved: both questions yes)

Branch `fix/location-timeout-help` (from main 4f60f59), worktree `_local_only/worktrees/location-timeout-help`.

## 1. Goal and scope
- An iPhone Safari technician can't mark attendance: the card says "outside the office geofence" **and** "Couldn't get your location" (a timeout, so permission is fine).
- Fix 1: when a recheck fails, Attendance stops using the old reading → shows "Location unknown".
- Fix 2: under timeout/unavailable errors (Attendance + Map), and when a reading is rougher than the geofence radius, show phone-specific "How to fix this" steps (iPhone: Precise Location, Wi-Fi, Low Power Mode).
- **Out of scope:** changing `geo.ts` timeouts or accepting older cached fixes (that would weaken the attendance check), geofence rules, native/APK changes, any DB change.

## 2. Project memory respected
- Reuses `detectLocationHelpPlatform` + i18n step-key pattern from `location-permission-web` (no new detection).
- `geo.ts` classification is correct for this case (Safari returns code 3) → unchanged.
- No DB write. E2E login as test technician writes `login_sessions` → only with owner OK.
- Worktree-only; push branch; merge to main on owner's words.

## 3. Features
1. **[location-timeout-help](features/location-timeout-help.md)**: both fixes, one commit (same screen, same tests).

## 4. Open questions
- OK that Attendance drops an earlier *inside* reading when a recheck fails (the technician must get a fresh fix to mark)? Recommended: yes.
- Show the steps on the Map page too, or Attendance only? Recommended: both, because the error is identical.
