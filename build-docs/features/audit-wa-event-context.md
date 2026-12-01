# Audit item 3: missing invoiceFirstItemName in WhatsApp variables (High)

## Purpose
`_shared/wa-event-context.ts` called `invoiceFirstItemName`, which d382cee deleted. Segment Builder "send now" threw a ReferenceError (caught, `product_name` empty, so the row fails `missing_param`); the `invoice` branch had also lost `product_name`. Edge Functions are outside `tsc`, so nothing failed at build time.

## Architecture
- Helper restored verbatim from checkpoint 7d4b993 (first invoice line, product or spare name). Invoice branch sets `product_name` again.
- New guard `src/lib/edgeFunctionNames.test.ts`: TypeScript compiler over every Edge Function source (in memory, imports unresolved) fails on any used-but-undeclared name (TS2304/2552). Deno itself is not installable here (download blocked), so this replaces `deno check` for this bug class.

## Impact map
- `resolveEventContext` callers: v2 dispatcher (all ref types). Invoice and segment messages gain `product_name`; nothing else changes.
- Needs Edge Function redeploy (wa-milestone-dispatch, wa-dispatch-now, wa-otp-dispatch, wa-scheduled-tasks share `_shared`).

## Edge cases
- Invoice with no items → `product_name` null (template param then reported missing, same as before for other types).
- Spare vs product item → name from the right table.

## Acceptance criteria
- AC1 segment send-now falls back to the customer's latest purchase name (existing test, was red on main).
- AC2 invoice message has amount + first item's name; no items → null, no crash.
- AC3 no Edge Function source uses an undeclared name (guard + self-test; control on main's file flags exactly `invoiceFirstItemName @ _shared/wa-event-context.ts:122`).
