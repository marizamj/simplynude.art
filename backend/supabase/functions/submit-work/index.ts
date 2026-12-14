// Supabase Edge Function: POST /functions/v1/submit-work (multipart/form-data)
// Saves an open-call submission (row in `submissions`, photos in the private `submissions` bucket)
// and emails it to the team.
// Env (set with `supabase secrets set` or in the dashboard):
//   RESEND_API_KEY   required for email; without it submissions are only saved
//   EMAIL_FROM       optional, e.g. "Nadia's benefit auction <auction@simplynude.art>" — needs a verified
//                    domain in Resend. Without it the team email comes from onboarding@resend.dev
//                    (delivered only to your Resend account's email) and artists get no confirmation.
//   SUBMISSIONS_TO   optional, default mayak.art.group@gmail.com
//   OPEN_CALL_ORIGINS optional, comma-separated; default: the GitHub Pages site and simplynude.art
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler } from "./core.ts";
import { dnsDomainChecker } from "../place-bid/lib/validate.ts";
import { emailConfigFromEnv } from "./lib/email.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const BUCKET = "submissions";

const origins = (Deno.env.get("OPEN_CALL_ORIGINS") ??
  "https://simplynude.art,https://www.simplynude.art,https://marizamj.github.io")
  .split(",").map((s) => s.trim()).filter(Boolean);

const handler = createHandler({
  checkDomain: dnsDomainChecker,
  countRecent: async (email, ipHash) => {
    const since = new Date(Date.now() - 3600_000).toISOString();
    const [a, b] = await Promise.all([
      admin.from("submissions").select("id", { count: "exact", head: true }).eq("email", email).gte("created_at", since),
      admin.from("submissions").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", since),
    ]);
    if (a.error) throw a.error;
    if (b.error) throw b.error;
    return { byEmail: a.count ?? 0, byIp: b.count ?? 0 };
  },
  uploadPhoto: async (path, p) => {
    const { error } = await admin.storage.from(BUCKET).upload(path, p.bytes, { contentType: p.type, upsert: false });
    if (error) throw error;
  },
  removePhotos: async (paths) => {
    const { error } = await admin.storage.from(BUCKET).remove(paths);
    if (error) throw error;
  },
  insert: async (row) => {
    const { error } = await admin.from("submissions").insert(row);
    if (error) throw error;
  },
  saveEmailStatus: async (id, team, artist) => {
    const { error } = await admin.from("submissions").update({ team_email: team, artist_email: artist }).eq("id", id);
    if (error) console.error("save email status", error);
  },
  email: emailConfigFromEnv((k) => Deno.env.get(k)),
  fetch,
  // deno-lint-ignore no-explicit-any
  waitUntil: (p) => (globalThis as any).EdgeRuntime?.waitUntil ? (globalThis as any).EdgeRuntime.waitUntil(p) : p,
  allowedOrigins: origins,
  ipSalt: Deno.env.get("SUPABASE_URL") ?? "open-call",
});

Deno.serve(handler);
