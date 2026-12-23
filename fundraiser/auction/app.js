// Shared client code. Everything user-supplied is rendered with textContent, never innerHTML.
// supabase-js is vendored (web/vendor/supabase.js, loaded by each page) so the site needs no CDN.
const { createClient } = window.supabase;
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false },
  realtime: { params: { eventsPerSecond: 5 } },
});

export const eur = (n) =>
  n == null ? "–" : new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(Number(n));

export function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

/** Only allow https image URLs from our own data. */
export const safeImg = (u) => (typeof u === "string" && u.startsWith("https://") ? u : null);
// Photos in img/works/ also come as a 640 px wide copy (name-640.jpg): used for catalogue
// cards and thumbnails so phones don't download the full 1280 px photo for a small tile.
export const smallImg = (u) => (/\/img\/works\/[^/]+\.jpg$/.test(u) ? u.replace(/\.jpg$/, "-640.jpg") : u);
export const cardImgProps = (u) => /\/img\/works\/[^/]+\.jpg$/.test(u)
  ? { src: smallImg(u), srcset: `${smallImg(u)} 640w, ${u} 1280w`, sizes: "(max-width: 560px) 50vw, 300px" }
  : { src: u };

export async function loadStatus(id) {
  let q = sb.from("artwork_status").select("*").order("id");
  if (id != null) q = q.eq("id", id);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

export async function loadHistory(id, limit = 15) {
  const { data, error } = await sb.from("bids")
    .select("id, display_name, amount, created_at")
    .eq("artwork_id", id).order("amount", { ascending: false }).order("id").limit(limit);
  if (error) throw error;
  return data;
}

/** Calls onChange(artworkId) on every new bid. Falls back to polling if realtime drops. */
export function watchBids(onChange, pollMs = 15000) {
  const ch = sb.channel("bids-feed")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "bids" }, (p) => onChange(p.new?.artwork_id))
    .subscribe();
  const t = setInterval(() => onChange(null), pollMs);
  return () => { clearInterval(t); sb.removeChannel(ch); };
}

const opensFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" });

export function countdown(closesAt, now = Date.now(), opensAt = null) {
  if (opensAt && new Date(opensAt).getTime() > now) {
    return { closed: true, notOpen: true, text: `Bidding opens ${opensFmt.format(new Date(opensAt))}` };
  }
  const ms = new Date(closesAt).getTime() - now;
  if (ms <= 0) return { closed: true, text: "Bidding closed" };
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60), sec = s % 60;
  const text = d > 0 ? `${d}d ${h}h left` : h > 0 ? `${h}h ${m}m left` : `${m}:${String(sec).padStart(2, "0")} left`;
  return { closed: false, text, urgent: ms < 10 * 60 * 1000 };
}

export async function placeBid(payload) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/place-bid`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    body: JSON.stringify(payload),
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, ...json };
}

// Light client-side checks for instant feedback; the server is the authority.
// Email and phone: at least one, and whichever is filled in must look valid.
export function quickChecks(v) {
  const errs = {};
  if (v.name.trim().length < 2) errs.name = "Please enter your full name.";
  const email = v.email.trim(), phone = v.phone.trim();
  if (!email && !phone) errs.email = errs.phone = "Please enter an email address or a mobile number, so we can reach you.";
  if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) errs.email = "This doesn't look like a valid email address.";
  if (phone && phone.replace(/[^\d]/g, "").length < 9) errs.phone = "This doesn't look like a phone number.";
  return errs;
}

const STORE = "auction-bidder";
export const rememberMe = {
  load() { try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch { return {}; } },
  save(v) { try { localStorage.setItem(STORE, JSON.stringify(v)); } catch { /* private mode */ } },
  clear() { try { localStorage.removeItem(STORE); } catch { /* private mode */ } },
};
