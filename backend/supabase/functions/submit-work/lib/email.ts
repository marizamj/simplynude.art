// Emails for open-call submissions, sent with Resend.
// Team email: every submission, with the photos attached and Reply-To set to the artist.
// This email is the ONLY copy of the photos: they are not stored anywhere else.
// Artist email: a short confirmation, OFF by default. Turn it on with ARTIST_CONFIRMATION=on, once
// EMAIL_FROM is set to a real address on the verified domain.
import type { Photo, Submission } from "./validate.ts";

export type EmailConfig = {
  resendKey?: string;
  emailFrom?: string;   // e.g. "Nadia's benefit auction <auction@simplynude.art>" (verified domain)
  teamTo: string;       // where submissions go
  eventTitle: string;
  confirmArtists?: boolean; // send the artist a confirmation; off unless ARTIST_CONFIRMATION=on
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
  const base = `${s.artist_name} - ${s.title}`.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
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
  if (s.artist_bio) r.push(["About the artist", s.artist_bio]);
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

// Resend allows 40 MB per email including base64 overhead (×4/3); stay well under it.
// With MAX_PHOTO_BYTES = 4 MB, all 5 photos always fit; this is a safety net.
export const ATTACH_BUDGET_BYTES = 25 * 1024 * 1024;

/** Which photos fit in one email, in order. Photos aren't stored, so any left out are named in the email. */
export function pickAttachments(photos: Photo[], budget = ATTACH_BUDGET_BYTES) {
  const out: { photo: Photo; index: number }[] = [];
  let used = 0;
  photos.forEach((p, index) => {
    if (used + p.bytes.length <= budget) {
      out.push({ photo: p, index });
      used += p.bytes.length;
    }
  });
  return out;
}

export function buildTeamEmail(cfg: EmailConfig, s: Submission, photos: Photo[], id: string, opts: { attach?: boolean; note?: string } = {}) {
  const subject = `Open call: “${s.title}” by ${s.artist_name}`;
  const r = rows(s);
  const picked = opts.attach === false ? [] : pickAttachments(photos);
  const left = photos.length - picked.length;
  const photoLine = (picked.length ? `${picked.length} photo${picked.length === 1 ? "" : "s"} attached.` : "No photos attached.") +
    (left ? ` ${left} more didn't fit in this email; please ask the artist for ${left === 1 ? "it" : "them"}.` : "");
  const note = opts.note ? `${opts.note}\n\n` : "";
  const text = note + r.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\n${photoLine} Reply to this email to answer the artist.\nSubmission id: ${id}\n`;
  const html =
    (opts.note ? `<p style="font:14px system-ui,sans-serif;background:#FCE5CD;padding:8px 12px;border-radius:6px">${esc(opts.note)}</p>` : "") +
    `<h2 style="font-family:Georgia,serif;margin:0 0 12px">${esc(s.title)}</h2>` +
    `<table style="border-collapse:collapse;font:15px/1.5 system-ui,sans-serif">` +
    r.map(([k, v]) =>
      `<tr><td style="padding:4px 16px 4px 0;color:#5A5570;vertical-align:top;white-space:nowrap">${esc(k)}</td>` +
      `<td style="padding:4px 0;white-space:pre-wrap">${esc(v)}</td></tr>`
    ).join("") +
    `</table>` +
    `<p style="font:14px system-ui,sans-serif;color:#5A5570">${esc(photoLine)} ` +
    `Reply to this email to answer the artist.<br>Submission id: ${esc(id)}</p>`;
  const attachments = picked.map(({ photo, index }) => ({ filename: fileName(s, index, photo.ext), content: b64(photo.bytes) }));
  return { subject, text, html, attachments };
}

/**
 * Confirmation to the artist. Deliberately contains NO text from the form (no name, no title):
 * anyone can type any address into the form, so this email must be useless for spam.
 */
export function buildArtistEmail(cfg: EmailConfig) {
  const subject = `We received your work for ${cfg.eventTitle}`;
  const text =
    `Hi,\n\nThank you for offering your work for ${cfg.eventTitle}. We've received your submission and will get back to you soon about the next steps.\n\n` +
    `If anything changes, just reply to this email.\n\nWith love,\nMarie and the team\n\n` +
    `If you didn't submit anything, you can ignore this email.\n`;
  const html =
    `<p>Hi,</p>` +
    `<p>Thank you for offering your work for ${esc(cfg.eventTitle)}. We've received your submission and will get back to you soon about the next steps.</p>` +
    `<p>If anything changes, just reply to this email.</p>` +
    `<p>With love,<br>Marie and the team</p>` +
    `<p style="color:#888;font-size:13px">If you didn't submit anything, you can ignore this email.</p>`;
  return { subject, text, html };
}

type Msg = { subject: string; text: string; html: string; attachments?: { filename: string; content: string }[] };

export async function send(
  cfg: EmailConfig, from: string, to: string, replyTo: string, msg: Msg, f = fetch, retryDelayMs = 1500,
): Promise<SendResult> {
  const r = await sendOnce(cfg, from, to, replyTo, msg, f);
  // Resend rate limit (429) or a hiccup on their side: try once more.
  if (r.status === "failed" && /^resend (429|5\d\d)|^Type|^Error|fetch/i.test(r.detail ?? "")) {
    await new Promise((res) => setTimeout(res, retryDelayMs));
    return await sendOnce(cfg, from, to, replyTo, msg, f);
  }
  return r;
}

async function sendOnce(cfg: EmailConfig, from: string, to: string, replyTo: string, msg: Msg, f: typeof fetch): Promise<SendResult> {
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
    // Off by default: the sender address must be a real, monitored inbox before artists get mail from it.
    confirmArtists: get("ARTIST_CONFIRMATION") === "on",
  };
}
