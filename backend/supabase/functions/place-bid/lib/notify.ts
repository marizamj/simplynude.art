// Outbid notifications by email (Resend) and SMS (Twilio).
// Missing credentials → that channel is "skipped", never an error for the bidder.

export type Outbid = {
  bidder_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  amount: number; // their (now beaten) bid
};

export type NotifyConfig = {
  siteUrl: string;            // e.g. https://auction.example.org
  auctionTitle: string;       // e.g. "Benefit auction for Nadia"
  resendKey?: string;
  emailFrom?: string;         // e.g. "Nadia's auction <auction@example.org>"
  twilioSid?: string;
  twilioToken?: string;
  twilioFrom?: string;        // +316… number, Messaging Service SID (MG…), or alphanumeric sender
  smsQuietStart?: number;     // hour 0–23, Europe/Amsterdam; no SMS from this hour…
  smsQuietEnd?: number;       // …until this hour
  smsCooldownMinutes?: number;
};

export type SendResult = { status: "sent" | "failed" | "skipped"; detail?: string };

const eur = (n: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** GSM-7 friendly: plain quotes and ASCII so one SMS stays one segment (160 chars). */
const gsm = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-").replace(/[^\x20-\x7E]/g, "");

export function artUrl(cfg: NotifyConfig, artworkId: number) {
  return `${cfg.siteUrl.replace(/\/$/, "")}/art.html?id=${artworkId}`;
}

export function buildEmail(cfg: NotifyConfig, o: Outbid, artworkId: number, title: string, newAmount: number, nextMin: number) {
  const url = artUrl(cfg, artworkId);
  const first = o.name.split(" ")[0];
  const subject = `You've been outbid on #${artworkId} "${title}"`;
  const text =
    `Hi ${first},\n\nSomeone bid ${eur(newAmount)} on #${artworkId} "${title}", above your ${eur(o.amount)}.\n` +
    `The next bid must be at least ${eur(nextMin)}.\n\nBid again: ${url}\n\n` +
    `Thank you for supporting ${cfg.auctionTitle}.\n`;
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Someone bid <strong>${eur(newAmount)}</strong> on #${artworkId} <em>${esc(title)}</em>, above your ${eur(o.amount)}.<br>` +
    `The next bid must be at least ${eur(nextMin)}.</p>` +
    `<p><a href="${esc(url)}" style="display:inline-block;padding:12px 20px;background:#1F5C5A;color:#fff;border-radius:999px;text-decoration:none">Bid again</a></p>` +
    `<p style="color:#666">Thank you for supporting ${esc(cfg.auctionTitle)}.</p>`;
  return { subject, text, html };
}

export function buildSms(cfg: NotifyConfig, artworkId: number, title: string, newAmount: number) {
  const url = artUrl(cfg, artworkId);
  const head = `Outbid on #${artworkId} "`;
  const tail = `": now ${gsm(eur(newAmount)).replace(/^EUR\s?/, "EUR ")}. Bid again: ${url}`;
  const room = 160 - head.length - tail.length;
  let t = gsm(title);
  if (t.length > room) t = room > 3 ? t.slice(0, room - 3) + "..." : "";
  return gsm(head + t + tail);
}

export function inQuietHours(cfg: NotifyConfig, now = new Date()): boolean {
  const { smsQuietStart: s, smsQuietEnd: e } = cfg;
  if (s === undefined || e === undefined || s === e) return false;
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Amsterdam" }).format(now)) % 24;
  return s < e ? h >= s && h < e : h >= s || h < e;
}

export async function sendEmail(cfg: NotifyConfig, to: string, msg: { subject: string; text: string; html: string }, f = fetch): Promise<SendResult> {
  if (!cfg.resendKey || !cfg.emailFrom) return { status: "skipped", detail: "email not configured" };
  try {
    const r = await f("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: cfg.emailFrom, to: [to], subject: msg.subject, text: msg.text, html: msg.html }),
    });
    if (!r.ok) return { status: "failed", detail: `resend ${r.status}: ${(await r.text()).slice(0, 300)}` };
    const j = await r.json().catch(() => ({}));
    return { status: "sent", detail: j.id };
  } catch (e) {
    return { status: "failed", detail: String(e).slice(0, 300) };
  }
}

export async function sendSms(cfg: NotifyConfig, to: string, body: string, f = fetch): Promise<SendResult> {
  if (!cfg.twilioSid || !cfg.twilioToken || !cfg.twilioFrom) return { status: "skipped", detail: "sms not configured" };
  if (inQuietHours(cfg)) return { status: "skipped", detail: "quiet hours" };
  const form = new URLSearchParams({ To: to, Body: body });
  if (cfg.twilioFrom.startsWith("MG")) form.set("MessagingServiceSid", cfg.twilioFrom);
  else form.set("From", cfg.twilioFrom);
  try {
    const r = await f(`https://api.twilio.com/2010-04-01/Accounts/${cfg.twilioSid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa(`${cfg.twilioSid}:${cfg.twilioToken}`),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    if (!r.ok) return { status: "failed", detail: `twilio ${r.status}: ${(await r.text()).slice(0, 300)}` };
    const j = await r.json().catch(() => ({}));
    return { status: "sent", detail: j.sid };
  } catch (e) {
    return { status: "failed", detail: String(e).slice(0, 300) };
  }
}

export function configFromEnv(get: (k: string) => string | undefined): NotifyConfig {
  const num = (k: string) => (get(k) !== undefined && get(k) !== "" ? Number(get(k)) : undefined);
  return {
    siteUrl: get("SITE_URL") || "https://marizamj.github.io/simplynude.art/fundraiser/auction",
    auctionTitle: get("AUCTION_TITLE") || "Nadia's benefit auction",
    resendKey: get("RESEND_API_KEY"),
    emailFrom: get("EMAIL_FROM"),
    twilioSid: get("TWILIO_ACCOUNT_SID"),
    twilioToken: get("TWILIO_AUTH_TOKEN"),
    twilioFrom: get("TWILIO_FROM"),
    smsQuietStart: num("SMS_QUIET_START") ?? 23,
    smsQuietEnd: num("SMS_QUIET_END") ?? 9,
    smsCooldownMinutes: num("SMS_COOLDOWN_MINUTES") ?? 10,
  };
}
