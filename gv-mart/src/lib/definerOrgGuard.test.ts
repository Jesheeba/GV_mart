import { describe, expect, it } from "vitest"

/**
 * CI guard (audit 2026-12-01, build-docs/features/audit-segment-rpc-guard.md AC6, code side).
 *
 * A SECURITY DEFINER function bypasses RLS, so if it takes `p_org_id uuid` from the caller it must check it against the
 * caller's own organisation (public.current_org_id(), or a helper that does). The Segment Builder RPCs forgot this and
 * let any signed-in user list every customer. supabase/tests/segment_rpc_org_guard.test.sql checks the LIVE catalogue;
 * this test stops a new migration from reintroducing the pattern before it is ever applied.
 *
 * Scope: functions whose latest definition is in a migration from 20270125100000 on (older ones were reviewed against
 * the live database on 2026-12-01). Underscore-prefixed internal helpers are exempt only if never granted to
 * authenticated — trigger/cron helpers are not client-callable after 20261024100000.
 */
const migrations = import.meta.glob("../../supabase/migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>

const GUARD = /current_org_id\(\)|_audience_segment_assert_access/i
/** Not callable by any client (execute revoked, asserted in supabase/tests/accounts_upgrade.test.sql); the new-organisation
 * trigger calls it, when there is no signed-in organisation to compare with. */
const NOT_CLIENT_CALLABLE = new Set(["seed_system_expense_categories"])
const FROM_VERSION = "20270125100000"
const FN = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([\s\S]*?)\)\s*returns[\s\S]*?(\$[a-z_]*\$)([\s\S]*?)\3/gi

function latestDefinitions() {
  const latest = new Map<string, { file: string; args: string; definer: boolean; body: string }>()
  const files = Object.keys(migrations)
    .map((p) => p.split("/").pop()!)
    .filter((f) => /^\d+_.*\.sql$/.test(f) && !/\.(rollback|apply|dryrun|verify)\./.test(f))
    .sort()
  for (const f of files) {
    const sql = migrations[`../../supabase/migrations/${f}`]
    for (const m of sql.matchAll(FN)) {
      const head = m[0].slice(0, m[0].indexOf(m[3]))
      latest.set(m[1], { file: f, args: m[2], definer: /security\s+definer/i.test(head), body: m[4] })
    }
  }
  return latest
}

describe("SECURITY DEFINER functions never trust a caller-supplied p_org_id", () => {
  it("AC6 every new definer function taking p_org_id checks it against current_org_id()", () => {
    const offenders = [...latestDefinitions()]
      .filter(([name, d]) => d.file >= FROM_VERSION && d.definer && /p_org_id\s+uuid/i.test(d.args) && !name.startsWith("_") && !NOT_CLIENT_CALLABLE.has(name))
      .filter(([, d]) => !GUARD.test(d.body))
      .map(([name, d]) => `${name} (${d.file})`)
    expect(offenders, "add `if p_org_id is distinct from public.current_org_id() then raise ... end if;` (plus a role check)").toEqual([])
  })

  it("AC1-AC3 the Segment Builder read RPCs are guarded in their latest definition", () => {
    const latest = latestDefinitions()
    for (const fn of ["audience_segment_match_count", "audience_segment_match_preview", "audience_segment_field_values"]) {
      expect(latest.get(fn)?.body, fn).toMatch(/_audience_segment_assert_access\(p_org_id\)/)
    }
    expect(latest.get("_audience_segment_assert_access")?.body).toMatch(/is_master\(\)[\s\S]*current_org_id\(\)/)
  })
})
