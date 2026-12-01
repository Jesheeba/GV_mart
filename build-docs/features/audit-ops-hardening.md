# Audit item 10: ops hardening (Medium)

## Purpose
No security headers on the web app; several admin actions failed silently; allowance change could leave a person with no allowance; Android backups included the WebView session and an unsigned release build was produced without warning.

## Architecture / changes
- `vercel.json`: on every path X-Frame-Options DENY, nosniff, Referrer-Policy, HSTS, Permissions-Policy (camera/mic/geolocation self only); CSP as **Report-Only** (Supabase https/wss, Google Maps, YouTube/Vimeo/Google frames) — enforce after a week of clean console.
- Error feedback: Automation kill switches (4) and Segment Builder standing/send/delete now toast on failure; send-now and delete ask for confirmation (send messages real customers; delete is permanent). en + ta.
- AllowancesTab: close-then-insert is guarded; if the insert fails the closed row is reopened (`closePersonAllowanceRow(id, null)`) and the error is shown.
- Android: `allowBackup=false`, `fullBackupContent=false`; release assemble/bundle fails without keystore.properties. versionCode left alone (another session is bumping it for releases).

## Not done, deliberately
- Global MutationCache toast: TanStack cannot see per-call `mutate(…, {onError})`, so it would double-toast across many screens. Targeted fixes instead.
- Error monitoring (Sentry etc.): needs the owner to pick a service and give a DSN.
- `minifyEnabled`: needs a real device regression pass with ProGuard rules for Capacitor plugins.

## Impact map
- All web routes (headers), Automation page, Segments tab, Expenses > Allowances, Android release builds.

## Acceptance criteria
- AC1 security headers present on `/(.*)` with the needed device features allowed. AC2 CSP report-only covering Supabase + Maps.
- AC3 failed automation switch / segment action shows an error; send-now and delete confirm first.
- AC4 a failed allowance save leaves the previous allowance active and shows an error.
- AC5 Android: no app-data backup; unsigned release build fails with a clear message.
