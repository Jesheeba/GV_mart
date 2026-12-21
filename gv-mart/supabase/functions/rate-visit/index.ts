// Public endpoint behind the customer's WhatsApp rating link. Logic and security reasoning live in
// _shared/rate-visit.handler.ts (unit-tested).
import { createClient } from "jsr:@supabase/supabase-js@2"
import { handleRateVisit } from "../_shared/rate-visit.handler.ts"

const url = Deno.env.get("SUPABASE_URL")
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
const admin = url && serviceRoleKey ? createClient(url, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } }) : null

Deno.serve((req) =>
  handleRateVisit(req, {
    rpc: async (fn, args) => {
      if (!admin) throw new Error("rate-visit: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set")
      const { data, error } = await admin.rpc(fn, args)
      if (error) throw error
      return data
    },
  })
)
