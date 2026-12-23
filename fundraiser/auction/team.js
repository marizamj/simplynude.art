// Team-only client: keeps a signed-in session (shared team password) so admin.html and labels.html
// can read hidden lots and edit the catalogue. Access is enforced by the database
// (team_members + row-level security), not by these pages.
const { createClient } = window.supabase;
import { SUPABASE_URL, SUPABASE_ANON_KEY, PUBLIC_SITE_URL, TEAM_EMAIL } from "./config.js";
export { TEAM_EMAIL, DESK_EMAIL } from "./config.js";

export const team = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, detectSessionInUrl: false, storageKey: "auction-team" },
});

/** "signed-out" | "not-team" | "team". check: "is_team" (admin) or "is_desk" (desk or admin). */
export async function teamState(check = "is_team") {
  const { data } = await team.auth.getSession();
  if (!data.session) return { state: "signed-out" };
  const { data: ok, error } = await team.rpc(check);
  if (error) throw error;
  return { state: ok ? "team" : "not-team", email: data.session.user.email };
}

/** Signs in to the shared team account. Throws a friendly error on a wrong password. */
export async function signIn(password, email = TEAM_EMAIL) {
  const { error } = await team.auth.signInWithPassword({ email, password });
  if (!error) return;
  if (error.code === "invalid_credentials") throw new Error("Wrong password.");
  if (error.code === "email_not_confirmed") throw new Error("This account isn't confirmed yet: confirm it in Supabase (Authentication → Users).");
  if (error.status === 429) throw new Error("Too many attempts. Wait a few minutes and try again.");
  throw error;
}

/** Every lot, hidden ones included (team only; others get just the visible ones). */
export async function loadLots(ids = null) {
  let q = team.from("artworks")
    .select("id, title, artist, description, medium, size, image_url, min_bid, step, visible, sale_type, price, sold_at, quantity, sold_count, images")
    .order("id");
  if (ids?.length) q = q.in("id", ids);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

/** Short link printed on labels and encoded in their QR codes: https://simplynude.art/lot/?7 */
export const lotUrl = (id) => `${PUBLIC_SITE_URL.replace(/\/$/, "")}/lot/?${id}`;
