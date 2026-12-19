# PLAN — Customer rates the service on WhatsApp (2026-12-19)

Branch `feat/customer-wa-rating` (from origin/main 6bce54f), worktree `_local_only/worktrees/customer-wa-rating`. Previous plans are in git history.

## 1. Goal and scope
- Stop asking the technician to "collect" a rating on his own phone after every job. The customer rates 1–5 from a WhatsApp link; only 5 stars shows the Google review button.
- **Out of scope:** WhatsApp in-chat 1–5 buttons (would need a new Meta template), dropping the old rating RPCs, changing the review incentive switch, reports redesign.

## 2. Project memory respected / changed
- **Changed by owner (2026-12-19):** the Google link shows only at 5 stars. This replaces the 12 Oct answer "every customer, no condition". The owner was warned that this is review gating under Google's policy and chose it anyway.
- Reuses the approved template `gvm_customer_feedback`, the `review_link_min_stars` setting and the `low_rating` notification. No new setting, no new template.
- anon EXECUTE stays at zero: the public page talks to an edge function, not anon RPCs.
- Worktree-only; branch push only; migration and edge deploy need the owner's apply words.

## 3. Features
1. `features/customer-whatsapp-rating.md`: the only feature (also fixes the `feedback_link` param bug).

## 4. Owner actions needed
- Set **Review link min stars = 5** in Masters & Settings (or name it and I'll do it).
- OK a **read-only** check: is `gvm_customer_feedback` approved, is the `feedback_request` toggle on, and have recent feedback sends failed with `missing_param:feedback_link`?

## 5. Build order
1. Migration + SQL tests (rehearsed in a transaction I roll back).
2. Edge function `rate-visit` + handler tests.
3. `runFeedbackRequests` link creation + `feedback_link` fix + tests.
4. `/rate/:token` page + i18n (en/ta) + tests.
5. Technician: remove the rating step/route; customer booking page threshold. Tests + router test.
6. tsc, full vitest, local browser check → commit, push branch. Apply/deploy only on owner's words.
