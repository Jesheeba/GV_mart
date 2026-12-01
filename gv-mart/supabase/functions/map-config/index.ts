// Hands the signed-in browser the Google Maps JS key at runtime (kept out of source control and the static bundle, rotatable
// without a frontend redeploy). Logic and the security reasoning live in _shared/map-config.handler.ts (unit-tested).
import { createClient } from "jsr:@supabase/supabase-js@2"
import { handleMapConfig } from "../_shared/map-config.handler.ts"

Deno.serve((req) => {
  const url = Deno.env.get("SUPABASE_URL")
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  const admin = url && serviceRoleKey ? createClient(url, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } }) : null
  return handleMapConfig(req, {
    userIdForToken: async (token) => {
      if (!admin) return null
      const { data, error } = await admin.auth.getUser(token)
      return error ? null : (data?.user?.id ?? null)
    },
    browserKey: Deno.env.get("GOOGLE_MAPS_API_KEY"),
  })
})
