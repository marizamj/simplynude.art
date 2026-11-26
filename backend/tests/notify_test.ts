import { assertEquals, assert } from "./assert.ts";
import { buildEmail, buildSms, inQuietHours, sendEmail, sendSms, type NotifyConfig } from "../supabase/functions/place-bid/lib/notify.ts";

const cfg: NotifyConfig = {
  siteUrl: "https://auction.example.org/", auctionTitle: "Nadia's benefit auction",
  resendKey: "re_test", emailFrom: "Auction <auction@example.org>",
  twilioSid: "AC123", twilioToken: "tok", twilioFrom: "+3197010000000",
  smsQuietStart: 23, smsQuietEnd: 9, smsCooldownMinutes: 10,
};
const outbid = { bidder_id: "u1", name: "Ann Smith", email: "ann@example.org", phone: "+31612345678", amount: 100 };

function recorder(status = 200, body: unknown = { id: "e1", sid: "SM1" }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, f };
}

Deno.test("email content: escapes HTML, links to the artwork", () => {
  const m = buildEmail(cfg, { ...outbid, name: "<Ann>" }, 7, 'Fog & "Sea"', 120, 130);
  assert(m.subject.includes('#7 "Fog & "Sea""'));
  assert(m.html.includes("Fog &amp; &quot;Sea&quot;"));
  assert(m.html.includes("&lt;Ann&gt;"));
  assert(m.text.includes("https://auction.example.org/art.html?id=7"));
  assert(m.text.includes("€120") && m.text.includes("€130") && m.text.includes("€100"));
});

Deno.test("sms content: one GSM-7 segment even with long, accented titles", () => {
  const s = buildSms(cfg, 12, "Zoë’s “very” long untitled study of light over the IJ at dawn — part two of three", 1250);
  assert(s.length <= 160, `length ${s.length}`);
  assert(/^[\x20-\x7E]+$/.test(s), "ASCII only");
  assert(s.includes("https://auction.example.org/art.html?id=12"));
  assert(s.includes("1,250"));
});

Deno.test("sendEmail calls Resend correctly", async () => {
  const { calls, f } = recorder();
  const r = await sendEmail(cfg, "ann@example.org", { subject: "s", text: "t", html: "h" }, f);
  assertEquals(r.status, "sent");
  assertEquals(calls[0].url, "https://api.resend.com/emails");
  assertEquals((calls[0].init.headers as Record<string, string>).Authorization, "Bearer re_test");
  assertEquals(JSON.parse(calls[0].init.body as string).to, ["ann@example.org"]);
});

Deno.test("sendSms calls Twilio correctly (outside quiet hours)", async () => {
  const { calls, f } = recorder(201);
  const r = await sendSms({ ...cfg, smsQuietStart: undefined }, "+31612345678", "hello", f);
  assertEquals(r.status, "sent");
  assertEquals(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
  const body = new URLSearchParams(calls[0].init.body as string);
  assertEquals(body.get("To"), "+31612345678");
  assertEquals(body.get("From"), "+3197010000000");
  assertEquals((calls[0].init.headers as Record<string, string>).Authorization, "Basic " + btoa("AC123:tok"));
});

Deno.test("sendSms uses a Messaging Service SID when given", async () => {
  const { calls, f } = recorder(201);
  await sendSms({ ...cfg, smsQuietStart: undefined, twilioFrom: "MGabc" }, "+31612345678", "x", f);
  assertEquals(new URLSearchParams(calls[0].init.body as string).get("MessagingServiceSid"), "MGabc");
});

Deno.test("provider errors are reported, not thrown; missing keys skip", async () => {
  const { f } = recorder(401, { message: "bad key" });
  assertEquals((await sendEmail(cfg, "a@b.nl", { subject: "", text: "", html: "" }, f)).status, "failed");
  assertEquals((await sendSms({ ...cfg, smsQuietStart: undefined }, "+31612345678", "x", f)).status, "failed");
  assertEquals((await sendEmail({ ...cfg, resendKey: undefined }, "a@b.nl", { subject: "", text: "", html: "" }, f)).status, "skipped");
  assertEquals((await sendSms({ ...cfg, twilioSid: undefined }, "+31612345678", "x", f)).status, "skipped");
  const boom = (() => Promise.reject(new Error("network down"))) as unknown as typeof fetch;
  assertEquals((await sendSms({ ...cfg, smsQuietStart: undefined }, "+31612345678", "x", boom)).status, "failed");
});

Deno.test("quiet hours in Amsterdam time, wrapping midnight", () => {
  // 2026-12-20 is CET (UTC+1)
  assertEquals(inQuietHours(cfg, new Date("2026-12-20T22:30:00Z")), true);  // 23:30
  assertEquals(inQuietHours(cfg, new Date("2026-12-20T07:30:00Z")), true);  // 08:30
  assertEquals(inQuietHours(cfg, new Date("2026-12-20T08:00:00Z")), false); // 09:00
  assertEquals(inQuietHours(cfg, new Date("2026-12-20T20:00:00Z")), false); // 21:00
});
