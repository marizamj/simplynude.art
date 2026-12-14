// The open-call handler, with every outside dependency injected so it can be tested end to end.
import type { DomainChecker } from "../place-bid/lib/validate.ts";
import { MAX_PHOTOS, type Photo, type Submission, validateSubmission } from "./lib/validate.ts";
import { buildArtistEmail, buildTeamEmail, type EmailConfig, send, type SendResult, TEST_FROM } from "./lib/email.ts";

export type Deps = {
  checkDomain: DomainChecker;
  /** Submissions in the last hour from this email and from this IP. */
  countRecent: (email: string, ipHash: string) => Promise<{ byEmail: number; byIp: number }>;
  uploadPhoto: (path: string, p: Photo) => Promise<void>;
  removePhotos: (paths: string[]) => Promise<void>;
  insert: (row: Submission & { id: string; photos: string[]; ip_hash: string }) => Promise<void>;
  saveEmailStatus: (id: string, team: string, artist: string) => Promise<void>;
  email: EmailConfig;
  fetch: typeof fetch;
  waitUntil: (p: Promise<unknown>) => void;
  allowedOrigins: string[];
  ipSalt: string;
  newId?: () => string;
};

export const LIMIT_PER_EMAIL_PER_HOUR = 10;
export const LIMIT_PER_IP_PER_HOUR = 20;
const MAX_BODY = 30 * 1024 * 1024;

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const show = (r: SendResult) => (r.status === "sent" ? "sent" : `${r.status}: ${r.detail ?? ""}`.slice(0, 400));

export async function sendEmails(deps: Deps, id: string, s: Submission, photos: Photo[]) {
  const team = await send(
    deps.email,
    deps.email.emailFrom ?? TEST_FROM,
    deps.email.teamTo,
    s.email,
    buildTeamEmail(deps.email, s, photos, id),
    deps.fetch,
  );
  const artist: SendResult = deps.email.emailFrom
    ? await send(deps.email, deps.email.emailFrom, s.email, deps.email.teamTo, buildArtistEmail(deps.email, s), deps.fetch)
    : { status: "skipped", detail: "EMAIL_FROM not set (needs a verified domain)" };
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

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return json(400, { ok: false, message: "Invalid request" });
    }

    const fields: Record<string, unknown> = {};
    const files: File[] = [];
    for (const [k, v] of form.entries()) {
      if (k === "photo" && typeof v !== "string") files.push(v);
      else if (typeof v === "string" && !(k in fields)) fields[k] = v;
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
      if (recent.byEmail >= LIMIT_PER_EMAIL_PER_HOUR || recent.byIp >= LIMIT_PER_IP_PER_HOUR) {
        return json(429, { ok: false, message: "That's a lot of submissions in a short time. Please wait a bit, or email us directly." });
      }
    } catch (e) {
      console.error("countRecent failed", e);
      return json(503, { ok: false, message: "Something went wrong on our side. Please try again in a moment." });
    }

    const id = deps.newId ? deps.newId() : crypto.randomUUID();
    const paths: string[] = [];
    try {
      for (let i = 0; i < v.photos.length; i++) {
        const path = `${id}/${i + 1}.${v.photos[i].ext}`;
        await deps.uploadPhoto(path, v.photos[i]);
        paths.push(path);
      }
      await deps.insert({ ...v.value, id, photos: paths, ip_hash: ipHash });
    } catch (e) {
      console.error("saving submission failed", e);
      if (paths.length) await deps.removePhotos(paths).catch((err) => console.error("cleanup failed", err));
      return json(503, { ok: false, message: "Something went wrong on our side. Please try again in a moment." });
    }

    deps.waitUntil(sendEmails(deps, id, v.value, v.photos).catch((e) => console.error("emails failed", e)));
    return json(200, { ok: true, id });
  };
}
