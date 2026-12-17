// Team-only client: keeps a signed-in session (email link) so admin.html and labels.html
// can read hidden lots and edit the catalogue. Access is enforced by the database
// (team_members + row-level security), not by these pages.
const { createClient } = window.supabase;
import { SUPABASE_URL, SUPABASE_ANON_KEY, PUBLIC_SITE_URL } from "./config.js";

export const team = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, detectSessionInUrl: true, storageKey: "auction-team" },
});

/** "signed-out" | "not-team" | "team" */
export async function teamState() {
  const { data } = await team.auth.getSession();
  if (!data.session) return { state: "signed-out" };
  const { data: ok, error } = await team.rpc("is_team");
  if (error) throw error;
  return { state: ok ? "team" : "not-team", email: data.session.user.email };
}

export async function sendLink(email) {
  const { error } = await team.auth.signInWithOtp({
    email: email.trim().toLowerCase(),
    options: { emailRedirectTo: location.origin + location.pathname },
  });
  if (error) throw error;
}

/** Every lot, hidden ones included (team only; others get just the visible ones). */
export async function loadLots(ids = null) {
  let q = team.from("artworks")
    .select("id, title, artist, description, medium, size, image_url, min_bid, step, visible, sale_type, price, sold_at")
    .order("id");
  if (ids?.length) q = q.in("id", ids);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

/** Short link printed on labels and encoded in their QR codes: https://simplynude.art/lot/?7 */
export const lotUrl = (id) => `${PUBLIC_SITE_URL.replace(/\/$/, "")}/lot/?${id}`;
