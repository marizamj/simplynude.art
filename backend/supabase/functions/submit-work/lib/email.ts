// Emails for open-call submissions, sent with Resend.
// Team email: every submission, with the photos attached and Reply-To set to the artist.
// Artist email: a short confirmation, only once EMAIL_FROM is set (it needs a verified domain;
// without one Resend only delivers to the account owner's own address).
import type { Photo, Submission } from "./validate.ts";

export type EmailConfig = {
  resendKey?: string;
  emailFrom?: string;   // e.g. "Nadia's benefit auction <auction@simplynude.art>" (verified domain)
  teamTo: string;       // where submissions go
  eventTitle: string;
};

export type SendResult = { status: "sent" | "failed" | "skipped"; detail?: string };

// Resend's test sender: works without a verified domain, but only to the account's own email.
export const TEST_FROM = "Open call <onboarding@resend.dev>";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const eur = (n: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);

const SALE = { auction: "Silent auction", fixed: "Fixed price", either: "Either, you decide" } as const;
const DELIVERY = { bring: "Will bring it to Amsterdam", pickup: "Needs a pickup / parcel", unsure: "Not sure yet" } as const;
const ATTENDING = { yes: "Yes", maybe: "Maybe", no: "No" } as const;

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Safe file name for attachments: letters, digits, spaces, dots, hyphens. */
export function fileName(s: Submission, i: number, ext: string) {
  const base = `${s.artist_name} - ${s.title}`.normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N} .\-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) || "work";
  return `${base} - ${i + 1}.${ext}`;
}

export function rows(s: Submission): [string, string][] {
  const r: [string, string][] = [
    ["Artist", s.artist_name],
    ["Email", s.email],
  ];
  if (s.instagram) r.push(["Instagram / website", s.instagram]);
  if (s.city) r.push(["Based in", s.city]);
  r.push(["Title", s.title], ["Medium", s.medium], ["Size", s.size]);
  if (s.year) r.push(["Year", s.year]);
  r.push(["Sale", SALE[s.sale_type]]);
  if (s.price !== null) r.push([s.sale_type === "fixed" ? "Price" : "Suggested price / minimum bid", eur(s.price)]);
  r.push(
    ["In online catalogue", s.in_catalogue ? "Yes" : "No, leave it out"],
    ["Getting it to Amsterdam", DELIVERY[s.delivery]],
    ["Coming to the party", ATTENDING[s.attending]],
  );
  if (s.description) r.push(["About the work", s.description]);
  if (s.notes) r.push(["Notes", s.notes]);
  return r;
}

export function buildTeamEmail(cfg: EmailConfig, s: Submission, photos: Photo[], id: string) {
  const subject = `Open call: “${s.title}” by ${s.artist_name}`;
  const r = rows(s);
  const text = r.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\n${photos.length} photo${photos.length === 1 ? "" : "s"} attached. Reply to this email to answer the artist.\nSubmission id: ${id}\n`;
  const html =
    `<h2 style="font-family:Georgia,serif;margin:0 0 12px">${esc(s.title)}</h2>` +
    `<table style="border-collapse:collapse;font:15px/1.5 system-ui,sans-serif">` +
    r.map(([k, v]) =>
      `<tr><td style="padding:4px 16px 4px 0;color:#5A5570;vertical-align:top;white-space:nowrap">${esc(k)}</td>` +
      `<td style="padding:4px 0;white-space:pre-wrap">${esc(v)}</td></tr>`
    ).join("") +
    `</table>` +
    `<p style="font:14px system-ui,sans-serif;color:#5A5570">${photos.length} photo${photos.length === 1 ? "" : "s"} attached. ` +
    `Reply to this email to answer the artist.<br>Submission id: ${esc(id)}</p>`;
  const attachments = photos.map((p, i) => ({ filename: fileName(s, i, p.ext), content: b64(p.bytes) }));
  return { subject, text, html, attachments };
}

export function buildArtistEmail(cfg: EmailConfig, s: Submission) {
  const first = s.artist_name.split(" ")[0];
  const subject = `Thank you! We received “${s.title}”`;
  const text =
    `Hi ${first},\n\nThank you for offering “${s.title}” for ${cfg.eventTitle}. We've received your submission and will get back to you soon about the next steps.\n\n` +
    `If anything changes, just reply to this email.\n\nWith love,\nMarie and the team\n`;
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Thank you for offering <em>${esc(s.title)}</em> for ${esc(cfg.eventTitle)}. We've received your submission and will get back to you soon about the next steps.</p>` +
    `<p>If anything changes, just reply to this email.</p>` +
    `<p>With love,<br>Marie and the team</p>`;
  return { subject, text, html };
}

type Msg = { subject: string; text: string; html: string; attachments?: { filename: string; content: string }[] };

export async function send(cfg: EmailConfig, from: string, to: string, replyTo: string, msg: Msg, f = fetch): Promise<SendResult> {
  if (!cfg.resendKey) return { status: "skipped", detail: "RESEND_API_KEY not set" };
  try {
    const r = await f("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], reply_to: replyTo, ...msg }),
    });
    if (!r.ok) return { status: "failed", detail: `resend ${r.status}: ${(await r.text()).slice(0, 300)}` };
    const j = await r.json().catch(() => ({}));
    return { status: "sent", detail: j.id };
  } catch (e) {
    return { status: "failed", detail: String(e).slice(0, 300) };
  }
}

export function emailConfigFromEnv(get: (k: string) => string | undefined): EmailConfig {
  return {
    resendKey: get("RESEND_API_KEY") || undefined,
    emailFrom: get("EMAIL_FROM") || undefined,
    teamTo: get("SUBMISSIONS_TO") || "mayak.art.group@gmail.com",
    eventTitle: get("OPEN_CALL_EVENT") || "Nadia's benefit auction",
  };
}
