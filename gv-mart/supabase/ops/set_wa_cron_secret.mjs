// One-off: a new random timer password, saved in the database vault and as the Edge Function secret CRON_SECRET. Never printed.
// Usage: node set_wa_cron_secret.mjs <path to gv-mart/.env>
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"

const token = readFileSync(process.argv[2], "utf8").match(/^SUPABASE_ACCESS_TOKEN=(.*)$/m)?.[1]?.trim().replace(/^"|"$/g, "")
if (!token) throw new Error("SUPABASE_ACCESS_TOKEN missing")
const value = randomBytes(32).toString("hex")
const post = async (path, body) => {
  const res = await fetch(`https://api.supabase.com/v1/projects/fsunrjithwcjtsutsgea/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  // the response text could quote the request, so only the status is shown
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
}
await post("database/query", {
  query: `begin; delete from vault.secrets where name = 'wa_cron_secret'; select vault.create_secret('${value}', 'wa_cron_secret', 'Edge Function CRON_SECRET, used by wa_cron_invoke'); commit;`,
})
await post("secrets", [{ name: "CRON_SECRET", value }])
console.log("wa_cron_secret and CRON_SECRET set to the same new value")
