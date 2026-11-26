// Supabase Edge Function: POST /functions/v1/place-bid
// Env (set with `supabase secrets set`): SITE_URL, AUCTION_TITLE, ALLOWED_ORIGIN,
// RESEND_API_KEY, EMAIL_FROM, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM,
// optional SMS_QUIET_START, SMS_QUIET_END, SMS_COOLDOWN_MINUTES.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler, type PlaceBidResult } from "./core.ts";
import { dnsDomainChecker } from "../_shared/validate.ts";
import { configFromEnv } from "../_shared/notify.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const handler = createHandler({
  placeBid: async (v) => {
    const { data, error } = await admin.rpc("place_bid", {
      p_artwork_id: v.artwork_id,
      p_amount: v.amount,
      p_name: v.name,
      p_display_name: v.display_name,
      p_email: v.email,
      p_phone: v.phone,
    });
    if (error) throw error;
    return data as PlaceBidResult;
  },
  checkDomain: dnsDomainChecker,
  notify: configFromEnv((k) => Deno.env.get(k)),
  fetch,
  logNotification: async (row) => {
    const { error } = await admin.from("notifications").insert(row);
    if (error) console.error("log notification", error);
  },
  recentSmsSent: async (bidder_id, artwork_id, minutes) => {
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    const { count, error } = await admin.from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("bidder_id", bidder_id).eq("artwork_id", artwork_id)
      .eq("channel", "sms").eq("status", "sent").gte("created_at", since);
    if (error) { console.error("recent sms", error); return false; }
    return (count ?? 0) > 0;
  },
  // deno-lint-ignore no-explicit-any
  waitUntil: (p) => (globalThis as any).EdgeRuntime?.waitUntil ? (globalThis as any).EdgeRuntime.waitUntil(p) : p,
  allowedOrigin: Deno.env.get("ALLOWED_ORIGIN") ?? "*",
});

Deno.serve(handler);
