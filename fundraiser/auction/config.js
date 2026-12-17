// Supabase project "simplynude-auction" (org MAYAK, Frankfurt).
// The anon/publishable key is safe to publish: row-level security limits it to public reads.
export const SUPABASE_URL = "https://tprqltekorczjfqbakjt.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_ARN4GN0H6u3daW52lvF6_A_0fEq8j0n";

// Where the fundraiser landing page lives (linked from the header).
export const FUNDRAISER_URL = "../"; // the fundraiser page, relative so it works on any domain
export const AUCTION_TITLE = "Art auction for Nadia";

// Address printed on artwork labels and encoded in their QR codes (labels.html).
// Labels point at the final domain, so print them once simplynude.art serves this site.
export const PUBLIC_SITE_URL = "https://simplynude.art";

// Shared team accounts (Supabase Auth users, created in the dashboard). Only the passwords
// are secret; the emails just identify the accounts.
export const TEAM_EMAIL = "team@simplynude.art"; // admin.html: full catalogue access
export const DESK_EMAIL = "desk@simplynude.art"; // desk.html: records sales of fixed-price items only
