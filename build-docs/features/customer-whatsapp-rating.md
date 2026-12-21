# Feature: customer rates the service on WhatsApp (2026-12-19)

## Purpose
- Today, after the OTP the technician lands on `RatingPage` and is asked to "collect the customer's rating" on his own phone, on every job. Technicians end up rating themselves, and the scores aren't trustworthy.
- New flow: the technician finishes the job and goes home. The customer gets a WhatsApp link, taps 1–5 stars on a page that needs no login, and if they give 5 they see the Google review button.

## What already exists (check-before-build)
- `wa-scheduled-tasks` → `runFeedbackRequests` already sends `feedback_request` (template `gvm_customer_feedback`, body "...share your feedback here: {{feedback_link}}") for tickets completed in the last 25 h, polled every 5 min.
- **Bug found:** the template's param map wants `feedback_link`, but the code passes only `rating_link` → `buildTemplateRequest` returns `missing_param:feedback_link`. The post-service feedback message is most likely **not reaching anyone** today. Not verified live yet (a read-only outbox query needs owner OK).
- The old link pointed at `/customer/bookings/:id`, which needs a customer login. Most customers have no app account.
- `settings.review_link_min_stars` (admin field in Masters & Settings) + `low_rating` notification to operation_admin already exist in `submit_customer_rating`. **"5 stars only" = set this threshold to 5**, no new setting.
- `settings.google_review_url`: already the source of the review link.
- `gvm_customer_feedback` confirmed **approved** (Wasi read 2026-12-19). Owner also asked for a dedicated `gvm_service_rating` (customer_name + feedback_link, Utility, en_US): submitted 2026-12-19, pending Meta, meta id 1173526842109709. Once approved, switching to it is a one-row mapping change.

## Live findings (read-only, 2026-12-19)
- `feedback_request` outbox: 0 rows in 30 days, 1 ever (17 Nov, `blocked: test_mode_not_allow_listed`).
- Why: `scheduled_tasks` runs **once a day** (interval 1440 min, last run 01:36 IST), and all 3 completed tickets in 30 days were completed today. So the customer would get the link up to ~a day after the job, in the middle of the night (IST).
- Real org has `wa_test_mode_enabled = true`: customer sends are blocked unless the number is allow-listed. Owner decision, out of scope here.
- The 3 tickets completed today were already rated by technicians, so the new code will skip them.

## Architecture
**DB (one migration, needs apply words):**
- `rating_links(id, org_id, visit_id unique, token_hash text unique, expires_at, used_at, google_opened_at, created_at)`. RLS on, no policies, all privileges revoked from anon/authenticated (service_role only).
- `submit_rating_via_link(p_token_hash, p_stars int, p_review text)`: SECURITY DEFINER, EXECUTE to service_role only. Locks the link row `FOR UPDATE`; rejects expired, used, already-rated or not-completed visits; stars must be an integer 1–5, review trimmed and ≤ 1000 chars. Inserts `ratings` with `google_review_clicked = true` (= "review credited to technician", owner choice), sets `used_at`. If stars < `review_link_min_stars`, inserts `low_rating` notifications for operation_admin + master. Returns `{show_google, google_review_url}`.
- `get_rating_link_view(p_token_hash)`: service_role only. Returns customer first name, technician first name, complaint, status (`open|rated|expired`), stars if rated, and show_google/url when rated at or above the threshold.
- `mark_rating_link_google_opened(p_token_hash)`: sets `google_opened_at` once (reporting only).

**Edge function `rate-visit` (public, `verify_jwt = false`):**
- `GET ?t=<token>` → view, `POST {t, stars, review}` → submit, `POST {t, action:"google_opened"}`.
- Hashes the token (SHA-256) before every DB call; the raw token is never stored. Validates the token format (43-char base64url) before touching the DB. CORS is `*` (shared cors.ts): no cookies or session are involved, and the token is the only credential.
- Why an edge function and not anon RPCs: the project keeps anon EXECUTE at zero (2026-08-27 leak fix). This keeps it that way.

**Sender (`runFeedbackRequests`):**
- Runs on every 5-minute tick, not the once-a-day `scheduled_tasks` interval (owner 2026-12-19: send soon after completion). Honours `scheduled_tasks_enabled`; holds 21:00-08:00 IST (owner Q12).
- Picks the ticket's last completed visit (`timer_end` not null). Skips it if it's already rated.
- Creates a 32-byte random token, upserts `rating_links` on `visit_id` (a re-send replaces the old token), expiry 14 days.
- Passes `feedback_link = {WA_PUBLIC_APP_URL}/rate/{token}`. Skips and logs if `WA_PUBLIC_APP_URL` is unset (never sends a broken link).

**Customer page `/rate/:token` (SPA, outside every auth guard):**
- Mobile-first: 5 large star buttons (radio-group semantics, aria-labels), optional comment, Submit.
- After submit: at or above the threshold → "Would you share this on Google?" + button (opens `google_review_url`, logs the tap). Below → "Thanks — our team will call you."
- States: loading / invalid link / expired / already rated (shows their stars, and the Google button again if they qualified) / network error with retry. English + Tamil.

**Technician app:**
- `OnSiteVisitPage`: after the OTP succeeds, go to `/technician` with a toast: "Job completed. The customer will get a WhatsApp to rate the service."
- Remove `RatingPage` + its route, plus `useSubmitRating`/`useMarkGoogleReviewClicked` if nothing else uses them. Keep the DB RPCs `submit_rating`/`mark_google_review_clicked` and the offline-sync handler, so old queued items from installed app versions still drain.
- Keep `PendingReviewsPage` (visits not yet rated): the technician can still remind the customer.

**Customer app booking page:** apply the same `review_link_min_stars` threshold to its Google button (today it shows the button to everyone), so both paths behave the same.

## Impact map
| Touches | What could break |
|---|---|
| `ratings` table | new writer; `visit_id` uniqueness enforced by row lock + existing-rating check |
| `compute_incentives` 'review' rule, review-time allowance (`job-allowance.ts`, `TicketDetailPage`) | count now = customer-rated visits; only matters while `review_incentives_enabled` is ON (default OFF) |
| Technician scorecard / Review report tab (stars averages) | fewer ratings (customer response rate), but honest ones. Expect numbers to drop at first |
| `wa-scheduled-tasks`, `gvm_customer_feedback` mapping, `feedback_request` on/off toggle | template must still be approved and the toggle on; env `WA_PUBLIC_APP_URL` must be set |
| `router.tsx` / `router.test.ts` | new public route; removed technician route |
| `OnSiteVisitPage` OTP success path, offline `sync.ts` | navigation change only; sync handler untouched |
| `CustomerBookingDetailPage` | Google button now gated by the threshold |
| notifications (`low_rating`) | adds master as a recipient |

## Edge cases and failure modes
- Bad, tampered or short token → "link not valid" (no DB hit for malformed input). A random 256-bit token makes guessing infeasible.
- Double tap or two devices → row lock; the second request gets "already rated".
- Expired (14 d) → message, no write. Visit re-done (rework) → the new visit gets its own link on its own completion.
- Customer has no mobile number → no send; the visit stays in Pending Reviews.
- `google_review_url` not set → no Google button, still a thank-you.
- WhatsApp send fails → existing retry cap (max 3 tries); the link stays valid.
- Review text: trimmed, max 1000 chars, rendered as text only (no HTML).
- Test customers: same `wa_test_mode` handling as every other send (unchanged).

## Acceptance criteria
1. OTP success → technician lands on home with the toast; no rating screen anywhere in the technician app.
2. The feedback message includes a working `feedback_link`; `missing_param:feedback_link` can no longer occur.
3. `/rate/:token` works without login: rating 5 → Google button shown; tapping it sets `google_opened_at`.
4. Rating 1–4 (threshold 5) → no Google button; operation_admin + master get a `low_rating` notification.
5. Second submit, expired link, or bad token → the right message, no new `ratings` row.
6. A rating via the link sets `google_review_clicked = true` on that visit (allowance/incentive credit when the switch is ON).
7. anon/authenticated cannot read or write `rating_links`, or EXECUTE the three new functions.
8. Customer booking page Google button follows the same threshold.
