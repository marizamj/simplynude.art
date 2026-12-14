// The open-call handler, with every outside dependency injected so it can be tested end to end.
import type { DomainChecker } from "../place-bid/lib/validate.ts";
import { MAX_PHOTOS, type Photo, type Submission, validateSubmission } from "./lib/validate.ts";
import { buildArtistEmail, buildTeamEmail, type EmailConfig, send, type SendResult, TEST_FROM } from "./lib/email.ts";

export type Deps = {
  checkDomain: DomainChecker;
  /** Submissions in the last hour: from this email, from this IP, and in total. */
  countRecent: (email: string, ipHash: string) => Promise<{ byEmail: number; byIp: number; total: number }>;
  /** Confirmation emails in the last 24 h: to this address, and in total. */
  countConfirmations: (email: string) => Promise<{ toEmail: number; total: number }>;
  // Photos are NOT stored: they're only attached to the team email. The row keeps the text and a photo count.
  insert: (row: Submission & { id: string; photo_count: number; ip_hash: string }) => Promise<void>;
  saveEmailStatus: (id: string, team: string, artist: string) => Promise<void>;
  email: EmailConfig;
  fetch: typeof fetch;
  waitUntil: (p: Promise<unknown>) => void;
  allowedOrigins: string[];
  ipSalt: string;
  newId?: () => string;
  retryDelayMs?: number;
};

export const LIMIT_PER_EMAIL_PER_HOUR = 10;
export const LIMIT_PER_IP_PER_HOUR = 20;
// The IP comes from a header that can be faked, so also cap everything together.
export const LIMIT_TOTAL_PER_HOUR = 60;
// Confirmations go to an address anyone can type in: one per address per day, and few overall.
export const CONFIRMATIONS_PER_EMAIL_PER_DAY = 1;
export const CONFIRMATIONS_TOTAL_PER_DAY = 40;
// 5 photos × 4 MB, plus the text fields.
const MAX_BODY = 21 * 1024 * 1024;

async function readLimited(req: Request, max: number): Promise<Uint8Array<ArrayBuffer> | "too_large"> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return "too_large";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const show = (r: SendResult) =>
  (r.status === "sent" ? (r.detail?.startsWith("without photos") ? `sent ${r.detail}` : "sent") : `${r.status}: ${r.detail ?? ""}`).slice(0, 400);

export async function sendEmails(deps: Deps, id: string, s: Submission, photos: Photo[]) {
  const from = deps.email.emailFrom ?? TEST_FROM;
  let team = await send(deps.email, from, deps.email.teamTo, s.email, buildTeamEmail(deps.email, s, photos, id), deps.fetch, deps.retryDelayMs);
  // If it failed with photos attached, send the details without them, so the submission isn't missed.
  // The photos aren't kept anywhere, so the note says to ask the artist for them.
  if (team.status === "failed" && photos.length) {
    const fallback = await send(
      deps.email, from, deps.email.teamTo, s.email,
      buildTeamEmail(deps.email, s, photos, id, {
        attach: false,
        note: "The email with the photos attached couldn't be sent, so here are the details without them. Please ask the artist to email the photos.",
      }),
      deps.fetch, deps.retryDelayMs,
    );
    if (fallback.status === "sent") team = { status: "sent", detail: `without photos (first try: ${team.detail})` };
  }

  let artist: SendResult;
  if (!deps.email.confirmArtists) {
    artist = { status: "skipped", detail: "artist confirmations are off" };
  } else if (!deps.email.emailFrom) {
    artist = { status: "skipped", detail: "EMAIL_FROM not set (needs a verified domain)" };
  } else {
    let c: { toEmail: number; total: number } | null = null;
    try { c = await deps.countConfirmations(s.email); } catch (e) { console.error("countConfirmations failed", e); }
    if (!c) artist = { status: "skipped", detail: "couldn't check confirmation limit" };
    else if (c.toEmail >= CONFIRMATIONS_PER_EMAIL_PER_DAY) artist = { status: "skipped", detail: "already confirmed to this address today" };
    else if (c.total >= CONFIRMATIONS_TOTAL_PER_DAY) artist = { status: "skipped", detail: "daily confirmation limit reached" };
    else artist = await send(deps.email, deps.email.emailFrom, s.email, deps.email.teamTo, buildArtistEmail(deps.email), deps.fetch, deps.retryDelayMs);
  }
  await deps.saveEmailStatus(id, show(team), show(artist));
}

export function createHandler(deps: Deps) {
  const corsFor = (req: Request) => {
    const origin = req.headers.get("origin") ?? "";
    const allow = deps.allowedOrigins.includes("*") ? "*" : deps.allowedOrigins.includes(origin) ? origin : deps.allowedOrigins[0] ?? "";
    return {
      "Access-Control-Allow-Origin": allow,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
  };

  return async (req: Request): Promise<Response> => {
    const cors = corsFor(req);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json(405, { ok: false, message: "Method not allowed" });
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) {
      return json(413, { ok: false, message: "The photos are too large together. Please use fewer or smaller photos." });
    }
    if (!(req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      return json(400, { ok: false, message: "Invalid request" });
    }

    // Read the body with a hard size cap. Content-Length can be missing or wrong (chunked uploads),
    // so count the bytes as they arrive instead of trusting the header.
    const body = await readLimited(req, MAX_BODY);
    if (body === "too_large") {
      return json(413, { ok: false, message: "The photos are too large together. Please use fewer or smaller photos." });
    }
    let form: FormData;
    try {
      form = await new Response(body, { headers: { "content-type": req.headers.get("content-type")! } }).formData();
    } catch {
      return json(400, { ok: false, message: "Invalid request" });
    }

    const fields: Record<string, unknown> = Object.create(null);
    const files: File[] = [];
    for (const [k, v] of form.entries()) {
      if (k === "photo" && typeof v !== "string") files.push(v);
      else if (typeof v === "string" && !Object.hasOwn(fields, k)) fields[k] = v;
    }
    if (files.length > MAX_PHOTOS * 2) return json(400, { ok: false, message: "Invalid request" });

    const v = await validateSubmission(
      fields,
      files.map((f) => ({ size: f.size, bytes: async () => new Uint8Array(await f.arrayBuffer()) })),
      deps.checkDomain,
    );
    if (!v.ok) return json(422, { ok: false, errors: v.errors });

    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
    const ipHash = await sha256(deps.ipSalt + ip);
    try {
      const recent = await deps.countRecent(v.value.email, ipHash);
      if (recent.byEmail >= LIMIT_PER_EMAIL_PER_HOUR || recent.byIp >= LIMIT_PER_IP_PER_HOUR || recent.total >= LIMIT_TOTAL_PER_HOUR) {
        return json(429, { ok: false, message: "That's a lot of submissions in a short time. Please wait a bit, or email us directly." });
      }
    } catch (e) {
      console.error("countRecent failed", e);
      return json(503, { ok: false, message: "Something went wrong on our side. Please try again in a moment." });
    }

    const id = deps.newId ? deps.newId() : crypto.randomUUID();
    try {
      await deps.insert({ ...v.value, id, photo_count: v.photos.length, ip_hash: ipHash });
    } catch (e) {
      console.error("saving submission failed", e);
      return json(503, { ok: false, message: "Something went wrong on our side. Please try again in a moment." });
    }

    deps.waitUntil(sendEmails(deps, id, v.value, v.photos).catch((e) => console.error("emails failed", e)));
    return json(200, { ok: true, id });
  };
}
