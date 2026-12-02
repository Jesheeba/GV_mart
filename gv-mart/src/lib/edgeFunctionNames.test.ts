import ts from "typescript"
import { describe, expect, it } from "vitest"

/**
 * CI guard (audit 2026-12-01, build-docs/features/audit-wa-event-context.md AC3).
 *
 * Edge Functions are Deno code: `tsc -b` never type-checks them, and `supabase functions deploy` does not either. A
 * helper that was deleted while callers still used it (invoiceFirstItemName) shipped silently and failed only at runtime.
 * There is no Deno on the build machine, so this uses the TypeScript compiler already installed to catch the cheapest,
 * most dangerous class: a name that is used but declared nowhere (TS2304 / TS2552). Imports are not resolved (jsr:/npm:
 * specifiers), so imported bindings count as declared and unresolved modules are ignored.
 */
const edgeSources = import.meta.glob(["../../supabase/functions/**/*.ts", "!../../supabase/functions/**/*.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>
const DENO_GLOBALS = new Set(["Deno", "EdgeRuntime"])
const LIBS = ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"]

/** Undeclared-name diagnostics for in-memory sources; lib files come from the installed TypeScript. */
function undeclaredNames(files: Record<string, string>): string[] {
  const options: ts.CompilerOptions = { noEmit: true, noResolve: true, target: ts.ScriptTarget.ES2022, lib: LIBS, types: [] }
  const host = ts.createCompilerHost(options)
  const readLib = host.getSourceFile.bind(host)
  host.getSourceFile = (name, lang) => (name in files ? ts.createSourceFile(name, files[name], lang) : readLib(name, lang))
  const program = ts.createProgram(Object.keys(files), options, host)
  return Object.keys(files).flatMap((f) =>
    program
      .getSemanticDiagnostics(program.getSourceFile(f))
      .filter((d) => d.code === 2304 || d.code === 2552)
      .map((d) => {
        const name = ts.flattenDiagnosticMessageText(d.messageText, " ").match(/'([^']+)'/)?.[1] ?? "?"
        const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0
        return { name, at: `${f.replace("../../supabase/functions/", "")}:${line}` }
      })
      .filter((u) => !DENO_GLOBALS.has(u.name))
      .map((u) => `${u.name} @ ${u.at}`)
  )
}

describe("Edge Functions use no undeclared names", () => {
  it("AC3 every identifier used in supabase/functions is declared or imported", () => {
    expect(Object.keys(edgeSources).length).toBeGreaterThan(20)
    expect(undeclaredNames(edgeSources)).toEqual([])
  }, 60_000) // type-checks every Edge Function source: ~2 s alone, over the 5 s default when the full suite runs in parallel

  it("the guard really detects an undeclared helper (self-test)", () => {
    expect(undeclaredNames({ "probe.ts": "export async function f() { return await missingHelper(1) }" })).toEqual(["missingHelper @ probe.ts:1"])
  })
})
