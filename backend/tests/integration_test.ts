// End to end: HTTP handler → validation → real Postgres place_bid → notifications (fake providers).
// Needs a local Postgres with the migration applied (tests/run_all.sh sets this up).
import postgres from "npm:postgres@3";
import { assert, assertEquals } from "./assert.ts";
import { createHandler, type PlaceBidResult } from "../supabase/functions/place-bid/core.ts";
import type { DomainChecker } from "../supabase/functions/place-bid/lib/validate.ts";

const sql = postgres(Deno.env.get("TEST_DB_URL") ?? "postgres://postgres:test@127.0.0.1:5432/auction_test", { onnotice: () => {} });
const dns: DomainChecker = async (d) => (["example.nl", "gmail.com"].includes(d) ? "exists" : "missing");

type Sent = { url: string; body: string };
function setup(opts: { quiet?: boolean } = {}) {
  const sent: Sent[] = [];
  const pending: Promise<unknown>[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: String(init.body) });
    return new Response(JSON.stringify({ id: "x", sid: "SMx" }), { status: 201 });
  }) as unknown as typeof fetch;
  const handler = createHandler({
    placeBid: async (v) => {
      const [{ r }] = await sql`select place_bid(${v.artwork_id}, ${v.amount}, ${v.name}, ${v.display_name}, ${v.email}, ${v.phone}) as r`;
      return r as PlaceBidResult;
    },
    checkDomain: dns,
    notify: {
      siteUrl: "https://auction.test", auctionTitle: "Test",
      resendKey: "re_x", emailFrom: "A <a@auction.test>",
      twilioSid: "AC1", twilioToken: "t", twilioFrom: "+3197010000000",
      smsQuietStart: opts.quiet ? 0 : undefined, smsQuietEnd: opts.quiet ? 24 : undefined, smsCooldownMinutes: 10,
    },
    fetch: fakeFetch,
    logNotification: async (row) => {
      await sql`insert into notifications (bid_id, artwork_id, bidder_id, channel, status, detail)
                values (${row.bid_id}, ${row.artwork_id}, ${row.bidder_id}, ${row.channel}, ${row.status}, ${row.detail ?? null})`;
    },
    recentSmsSent: async (bidder, art, minutes) => {
      const [{ n }] = await sql`select count(*)::int n from notifications where bidder_id = ${bidder} and artwork_id = ${art}
        and channel = 'sms' and status = 'sent' and created_at > now() - make_interval(mins => ${minutes})`;
      return n > 0;
    },
    waitUntil: (p) => { pending.push(p); },
    allowedOrigin: "https://auction.test",
  });
  const bid = async (body: Record<string, unknown>) => {
    const res = await handler(new Request("http://x/place-bid", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json(), cors: res.headers.get("access-control-allow-origin") };
  };
  return { sent, pending, bid, handler };
}

const ann = { name: "Ann Smith", email: "ann@example.nl", phone: "06 1234 5678", consent: true };
const bob = { name: "Bob de Vries", email: "bob@gmail.com", phone: "+31 6 87654321", consent: true };

async function reset() {
  await sql`delete from notifications`; await sql`delete from bids`; await sql`delete from bidders`;
  await sql`delete from artworks`; await sql`delete from settings`;
  await sql`insert into settings (closes_at) values (now() + interval '1 hour')`;
  await sql`insert into artworks (id, title, artist, min_bid, step) values (7, 'Fog over the IJ', 'Nadia', 100, 10)`;
}

Deno.test({ name: "integration", sanitizeOps: false, sanitizeResources: false, fn: async (t) => {
  await reset();

  await t.step("CORS preflight and method checks", async () => {
    const { handler } = setup();
    const pre = await handler(new Request("http://x", { method: "OPTIONS" }));
    assertEquals(pre.status, 204);
    assertEquals(pre.headers.get("access-control-allow-origin"), "https://auction.test");
    assertEquals((await handler(new Request("http://x", { method: "GET" }))).status, 405);
    assertEquals((await handler(new Request("http://x", { method: "POST", body: "not json" }))).status, 400);
    assertEquals((await handler(new Request("http://x", { method: "POST", body: "x".repeat(6000) }))).status, 413);
  });

  await t.step("gibberish contact details are refused before touching the DB", async () => {
    const { bid } = setup();
    const r = await bid({ artwork_id: 7, amount: 100, name: "asdf", email: "ann@nowhere-qwkj.com", phone: "12345", consent: true });
    assertEquals(r.status, 422);
    assertEquals(Object.keys(r.json.errors).sort(), ["email", "name", "phone"]);
    const [{ n }] = await sql`select count(*)::int n from bidders`;
    assertEquals(n, 0);
  });

  await t.step("first bid: accepted, phone stored as E.164, nobody to notify", async () => {
    const { bid, sent, pending } = setup();
    const r = await bid({ ...ann, artwork_id: 7, amount: "100" });
    assertEquals(r.status, 200);
    assertEquals(r.json, { ok: true, amount: 100, next_min: 110 });
    await Promise.all(pending);
    assertEquals(sent.length, 0);
    const [b] = await sql`select phone, email from bidders`;
    assertEquals([b.phone, b.email], ["+31612345678", "ann@example.nl"]);
  });

  await t.step("too-low bid gets 409 with the current minimum", async () => {
    const { bid } = setup();
    const r = await bid({ ...bob, artwork_id: 7, amount: 105 });
    assertEquals(r.status, 409);
    assertEquals(r.json.next_min, 110);
    assert(r.json.message.includes("€110"));
  });

  await t.step("outbid: Ann gets one email and one SMS, both logged", async () => {
    const { bid, sent, pending } = setup();
    const r = await bid({ ...bob, artwork_id: 7, amount: 150 });
    assertEquals(r.status, 200);
    await Promise.all(pending);
    const email = sent.find((s) => s.url.includes("resend"));
    const sms = sent.find((s) => s.url.includes("twilio"));
    assert(email && JSON.parse(email.body).to[0] === "ann@example.nl", "email to Ann");
    assert(sms && new URLSearchParams(sms.body).get("To") === "+31612345678", "sms to Ann");
    assert(new URLSearchParams(sms!.body).get("Body")!.includes("https://auction.test/art.html?id=7"));
    const logs = await sql`select channel, status from notifications order by channel`;
    assertEquals(logs.map((l) => `${l.channel}:${l.status}`), ["email:sent", "sms:sent"]);
  });

  await t.step("SMS cooldown: Ann outbid again within 10 min → email yes, SMS skipped", async () => {
    const { bid, sent, pending } = setup();
    await bid({ ...ann, artwork_id: 7, amount: 160 });           // Ann back on top → Bob notified
    await Promise.all(pending.splice(0));
    sent.length = 0;
    await bid({ ...bob, artwork_id: 7, amount: 170 });           // Ann outbid a 2nd time
    await Promise.all(pending);
    assertEquals(sent.filter((s) => s.url.includes("resend")).length, 1);
    assertEquals(sent.filter((s) => s.url.includes("twilio")).length, 0);
    const [last] = await sql`select status, detail from notifications where channel='sms' order by id desc limit 1`;
    assertEquals(last.status, "skipped");
  });

  await t.step("quiet hours: email still goes, SMS skipped", async () => {
    await sql`delete from notifications`;
    const { bid, sent, pending } = setup({ quiet: true });
    await bid({ ...ann, artwork_id: 7, amount: 180 });
    await Promise.all(pending);
    assertEquals(sent.filter((s) => s.url.includes("twilio")).length, 0);
    assertEquals(sent.filter((s) => s.url.includes("resend")).length, 1);
  });

  await t.step("phone-only bidder: SMS but no email when outbid", async () => {
    await sql`delete from notifications`;
    const { bid, sent, pending } = setup();
    await bid({ name: "Pia Phone", phone: "06 2222 3333", consent: true, artwork_id: 7, amount: 190 });
    await Promise.all(pending.splice(0)); sent.length = 0;
    await bid({ ...bob, artwork_id: 7, amount: 200 });
    await Promise.all(pending);
    assertEquals(sent.filter((s) => s.url.includes("resend")).length, 0);
    assertEquals(sent.filter((s) => s.url.includes("twilio")).length, 1);
    const logs = await sql`select channel, status, detail from notifications where bidder_id = (select id from bidders where phone = '+31622223333') order by channel`;
    assertEquals(logs.map((l) => `${l.channel}:${l.status}`), ["email:skipped", "sms:sent"]);
  });

  await t.step("backup list ranks one row per person, highest first", async () => {
    const rows = await sql`select email, phone, amount from backup_list where artwork_id = 7 order by amount desc`;
    assertEquals(rows.map((r) => `${r.email ?? r.phone}:${r.amount}`), ["bob@gmail.com:200.00", "+31622223333:190.00", "ann@example.nl:180.00"]);
  });

  await t.step("closed auction", async () => {
    await sql`update settings set closes_at = now() - interval '1 second'`;
    const { bid } = setup();
    const r = await bid({ ...bob, artwork_id: 7, amount: 500 });
    assertEquals(r.status, 422);
    assertEquals(r.json.code, "closed");
  });

  await sql.end();
}});
