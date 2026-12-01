# Audit item 8: attendance time integrity (Medium)

## Purpose
Technicians write their own attendance with phone time (online or via the offline queue); `_attendance_compute_status` derives late / very_late from it. Nothing checked the time against the server, and the FOR ALL policy let a technician delete a late row. Owner decision D3.

## Architecture
- Migration `20270125150000`: columns `time_flagged`, `time_flag_reason`; trigger `aa_guard_attendance_times` (runs before status computation; SECURITY DEFINER only to insert the masters' notification) applies when a technician writes their own row:
  - refuse: > 10 min in the future, > 12 h old, check-in not on the row's IST date, changing the row's day;
  - accept but flag when > 10 min from server time; notify masters once (`attendance_time_flag`);
  - technicians cannot clear a flag. Ops staff, service_role jobs and definer RPCs are untouched.
- Policies: `attendance_write_own_technician` (ALL) → own select / insert / update. No technician DELETE.
- UI: admin Attendance list shows "Time to check" next to the check-in time (reason in tooltip + screen-reader text). en + ta.

## Impact map
- Offline queue (`attendance.mark` upsert, lunch, checkout), online check-in, technician-shift-reset (service role, untouched), `_on_attendance_present_assign_backlog` (after insert, unaffected), salary late penalties (compute from status, now trustworthy).
- A refused offline job retries then shows "stuck" with the server message ("ask the office to correct it").

## Edge cases
- Phone clock a few minutes fast: accepted (10 min tolerance; a fast clock never avoids a late mark).
- Genuine offline check-in synced 30 min later: accepted, flagged for the master.
- Offline > 12 h: refused; office corrects it (ops path unrestricted).

## Acceptance criteria
- AC1 online check-in accepted, unflagged, status computed. AC2 30-min-old offline check-in accepted + flagged + one master notification.
- AC3 future (1 h) / 13 h old / other-day refused; 5 min fast accepted. AC4 technician delete removes nothing. AC5 flag survives technician update; day cannot change.
- AC6 normal checkout accepted. AC7 ops correct freely and can clear the flag. AC8 no technician DELETE policy; guard not client-callable.
