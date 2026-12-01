import { describe, expect, it } from "vitest"

// Audit 2026-12-01 item 12 (build-docs/features/audit-small-fixes.md): rollback/apply/dry-run files sat in
// supabase/migrations with the same version numbers as real migrations, so `supabase db push` / `db reset` would treat
// them as migrations (duplicate versions, or a rollback run as a forward step). They live in supabase/rollbacks and
// supabase/ops now; this keeps it that way.
const files = Object.keys(import.meta.glob("../../supabase/migrations/*.sql", { query: "?raw", import: "default" })).map((p) => p.split("/").pop()!)

describe("supabase/migrations holds forward migrations only", () => {
  it("every .sql file is <14-digit version>_<snake_name>.sql (no .rollback/.apply/.dryrun/.verify)", () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter((f) => !/^\d{14}_[a-z0-9_]+\.sql$/.test(f))).toEqual([])
  })
  it("no two migrations share a version", () => {
    const versions = files.map((f) => f.slice(0, 14))
    expect(versions.filter((v, i) => versions.indexOf(v) !== i)).toEqual([])
  })
})
