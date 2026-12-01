// Constant-time "Authorization: Bearer <secret>" check for the cron / fast-dispatch functions (audit 2026-12-01).
// A plain `!==` returns at the first differing character, so response timing leaks how much of a guess was right.
// This always walks the whole expected value, and folds a length mismatch into the same result.
export function bearerMatches(authHeader: string | null, secret: string): boolean {
  const expected = `Bearer ${secret}`
  const actual = authHeader ?? ""
  let diff = actual.length ^ expected.length
  for (let i = 0; i < expected.length; i++) diff |= (actual.charCodeAt(i) || 0) ^ expected.charCodeAt(i)
  return diff === 0
}
