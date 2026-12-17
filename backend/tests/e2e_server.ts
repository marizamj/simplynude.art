// Local stand-in for Supabase, for browser tests: serves web/, emulates the two
// PostgREST reads the site makes, and runs the REAL place-bid handler against local Postgres.
// Outgoing email/SMS go to a fake provider; GET /test/sent lists them.
import postgres from "npm:postgres@3";
import { createHandler, type PlaceBidResult } from "../supabase/functions/place-bid/core.ts";

const PORT = 8787;
const sql = postgres("postgres://postgres:test@127.0.0.1:5432/auction_test", { onnotice: () => {} });
const sent: { to: string; channel: string; body: string }[] = [];
const webRoot = new URL("../../fundraiser/auction/", import.meta.url);

const handler = createHandler({
  placeBid: async (v) => (await sql`select place_bid(${v.artwork_id}, ${v.amount}, ${v.name}, ${v.display_name}, ${v.email}, ${v.phone}) r`)[0].r as PlaceBidResult,
  checkDomain: async (d) => (["example.nl", "gmail.com"].includes(d) ? "exists" : "missing"),
  notify: { siteUrl: `http://localhost:${PORT}`, auctionTitle: "Test", resendKey: "k", emailFrom: "a@b.nl", twilioSid: "AC", twilioToken: "t", twilioFrom: "+3197000000000", smsCooldownMinutes: 10 },
  fetch: (async (url: string, init: RequestInit) => {
    const b = String(init.body);
    if (String(url).includes("resend")) sent.push({ channel: "email", to: JSON.parse(b).to[0], body: JSON.parse(b).subject });
    else { const p = new URLSearchParams(b); sent.push({ channel: "sms", to: p.get("To")!, body: p.get("Body")! }); }
    return new Response("{}", { status: 201 });
  }) as unknown as typeof fetch,
  logNotification: async (r) => { await sql`insert into notifications (bid_id, artwork_id, bidder_id, channel, status, detail) values (${r.bid_id}, ${r.artwork_id}, ${r.bidder_id}, ${r.channel}, ${r.status}, ${r.detail ?? null})`; },
  recentSmsSent: async () => false,
  waitUntil: (p) => { p.catch(() => {}); },
  allowedOrigin: "*",
});

const types: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css" };

Deno.serve({ port: PORT, onListen: () => console.log("e2e server ready") }, async (req) => {
  const url = new URL(req.url);
  const p = url.pathname;
  if (p === "/functions/v1/place-bid") return handler(req);
  if (p === "/test/sent") return Response.json(sent);
  if (p === "/rest/v1/artwork_status") {
    const id = url.searchParams.get("id")?.replace("eq.", "");
    const rows = id ? await sql`select * from artwork_status where id = ${Number(id)}` : await sql`select * from artwork_status order by id`;
    return Response.json(rows.map((r) => ({ ...r, step: +r.step, next_min: r.next_min && +r.next_min, top_amount: r.top_amount && +r.top_amount, price: r.price && +r.price, min_bid: r.min_bid && +r.min_bid, bid_count: +r.bid_count })));
  }
  if (p === "/rest/v1/bids") {
    const id = Number(url.searchParams.get("artwork_id")?.replace("eq.", ""));
    const rows = await sql`select id, display_name, amount, created_at from bids where artwork_id = ${id} order by amount desc, id limit 15`;
    return Response.json(rows.map((r) => ({ ...r, amount: +r.amount })));
  }
  if (p.startsWith("/realtime/")) return new Response("no realtime in tests", { status: 404 });
  if (p === "/config.js") {
    return new Response(`export const SUPABASE_URL = "http://localhost:${PORT}"; export const SUPABASE_ANON_KEY = "test"; export const FUNDRAISER_URL = ""; export const AUCTION_TITLE = "Art auction for Nadia";`, { headers: { "content-type": "text/javascript" } });
  }
  try {
    const file = await Deno.readFile(new URL("." + (p === "/" ? "/index.html" : p), webRoot));
    return new Response(file, { headers: { "content-type": types[p.split(".").pop()!] ?? "application/octet-stream" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
});
