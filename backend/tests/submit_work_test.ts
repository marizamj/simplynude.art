// Open-call handler: validation, photos, rate limits, saving and emails (fake storage, DB and Resend).
import { assert, assertEquals } from "./assert.ts";
import { createHandler, type Deps, LIMIT_PER_EMAIL_PER_HOUR } from "../supabase/functions/submit-work/core.ts";
import { fileName, buildTeamEmail } from "../supabase/functions/submit-work/lib/email.ts";
import { sniffImage, type Submission } from "../supabase/functions/submit-work/lib/validate.ts";
import type { DomainChecker } from "../supabase/functions/place-bid/lib/validate.ts";

const dns: DomainChecker = async (d) => (["gmail.com", "example.nl"].includes(d) ? "exists" : "missing");
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

type World = {
  rows: Record<string, unknown>[];
  files: Map<string, Uint8Array>;
  mails: { from: string; to: string[]; reply_to: string; subject: string; attachments?: unknown[] }[];
  status: Record<string, [string, string]>;
  pending: Promise<unknown>[];
  recent: { byEmail: number; byIp: number };
  failInsert: boolean;
};

function setup(over: Partial<Deps> = {}) {
  const w: World = { rows: [], files: new Map(), mails: [], status: {}, pending: [], recent: { byEmail: 0, byIp: 0 }, failInsert: false };
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    w.mails.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
  }) as unknown as typeof fetch;
  let n = 0;
  const handler = createHandler({
    checkDomain: dns,
    countRecent: async () => w.recent,
    uploadPhoto: async (path, p) => void w.files.set(path, p.bytes),
    removePhotos: async (paths) => paths.forEach((p) => w.files.delete(p)),
    insert: async (row) => {
      if (w.failInsert) throw new Error("db down");
      w.rows.push(row);
    },
    saveEmailStatus: async (id, t, a) => void (w.status[id] = [t, a]),
    email: { resendKey: "re_x", teamTo: "team@example.nl", eventTitle: "Test auction" },
    fetch: fakeFetch,
    waitUntil: (p) => void w.pending.push(p),
    allowedOrigins: ["https://simplynude.art", "https://marizamj.github.io"],
    ipSalt: "salt",
    newId: () => `id-${++n}`,
    ...over,
  });
  return { w, handler };
}

function good(): Record<string, string> {
  return {
    artist_name: "Anna de Vries", email: "Anna@Gmail.com", instagram: "@anna.prints", city: "Maastricht",
    title: "Tide", medium: "Linocut on paper", size: "30 × 40 cm", year: "2026",
    description: "Hand pressed.\n\n\n\nEdition of 10.", sale_type: "either", price: "€ 80",
    in_catalogue: "yes", delivery: "pickup", attending: "maybe", notes: "", consent: "yes", website: "",
  };
}

function req(fields: Record<string, string>, photos: Uint8Array[] = [JPG], origin = "https://simplynude.art") {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  photos.forEach((p, i) => fd.append("photo", new File([p as Uint8Array<ArrayBuffer>], `p${i}.jpg`, { type: "image/jpeg" })));
  return new Request("https://x/functions/v1/submit-work", {
    method: "POST", body: fd, headers: { origin, "x-forwarded-for": "1.2.3.4, 10.0.0.1" },
  });
}

Deno.test("submit: valid submission is saved, photos stored, team emailed with attachments", async () => {
  const { w, handler } = setup();
  const r = await handler(req(good(), [JPG, PNG]));
  assertEquals(r.status, 200);
  assertEquals(await r.json(), { ok: true, id: "id-1" });
  assertEquals(r.headers.get("access-control-allow-origin"), "https://simplynude.art");

  assertEquals(w.rows.length, 1);
  const row = w.rows[0];
  assertEquals(row.email, "anna@gmail.com");
  assertEquals(row.price, 80);
  assertEquals(row.in_catalogue, true);
  assertEquals(row.description, "Hand pressed.\n\nEdition of 10.");
  assertEquals(row.notes, null);
  assertEquals(row.photos, ["id-1/1.jpg", "id-1/2.png"]);
  assert(typeof row.ip_hash === "string" && (row.ip_hash as string).length === 64 && !(row.ip_hash as string).includes("1.2.3.4"));
  assertEquals([...w.files.keys()], ["id-1/1.jpg", "id-1/2.png"]);

  await Promise.all(w.pending);
  assertEquals(w.mails.length, 1, "no EMAIL_FROM → only the team email");
  const m = w.mails[0];
  assertEquals(m.to, ["team@example.nl"]);
  assertEquals(m.reply_to, "anna@gmail.com");
  assertEquals(m.from, "Open call <onboarding@resend.dev>");
  assert(m.subject.includes("Tide") && m.subject.includes("Anna de Vries"));
  assertEquals(m.attachments?.length, 2);
  assertEquals(w.status["id-1"][0], "sent");
  assert(w.status["id-1"][1].startsWith("skipped"));
});

Deno.test("submit: with EMAIL_FROM the artist gets a confirmation too", async () => {
  const { w, handler } = setup({ email: { resendKey: "re_x", emailFrom: "A <a@simplynude.art>", teamTo: "team@example.nl", eventTitle: "T" } });
  assertEquals((await handler(req(good()))).status, 200);
  await Promise.all(w.pending);
  assertEquals(w.mails.map((m) => m.to[0]), ["team@example.nl", "anna@gmail.com"]);
  assertEquals(w.mails[1].reply_to, "team@example.nl");
  assertEquals(w.mails[1].from, "A <a@simplynude.art>");
  assertEquals(w.status["id-1"], ["sent", "sent"]);
});

Deno.test("submit: without a Resend key it still saves, emails are skipped", async () => {
  const { w, handler } = setup({ email: { teamTo: "t@example.nl", eventTitle: "T" } });
  assertEquals((await handler(req(good()))).status, 200);
  await Promise.all(w.pending);
  assertEquals(w.rows.length, 1);
  assertEquals(w.mails.length, 0);
  assert(w.status["id-1"][0].startsWith("skipped"));
});

Deno.test("submit: missing and bad fields get one message each, nothing saved", async () => {
  const { w, handler } = setup();
  const f = { ...good(), artist_name: "asdf", email: "anna@gmial.com", title: "", medium: "", size: "", sale_type: "maybe", delivery: "", attending: "", consent: "", price: "lots" };
  const r = await handler(req(f));
  assertEquals(r.status, 422);
  const { errors } = await r.json();
  for (const k of ["artist_name", "email", "title", "medium", "size", "sale_type", "delivery", "attending", "consent", "price"]) {
    assert(errors[k], `expected an error for ${k}`);
  }
  assertEquals(errors.email, "Did you mean anna@gmail.com?");
  assertEquals(errors.artist_name, "Please enter your real name.");
  assertEquals(w.rows.length, 0);
  assertEquals(w.files.size, 0);
});

Deno.test("submit: photos are required, limited to 5, and must really be images", async () => {
  const { handler } = setup();
  assert((await (await handler(req(good(), []))).json()).errors.photos.includes("at least one"));
  assert((await (await handler(req(good(), Array(6).fill(JPG)))).json()).errors.photos.includes("at most 5"));
  const html = new TextEncoder().encode("<html><script>alert(1)</script>");
  assert((await (await handler(req(good(), [html]))).json()).errors.photos.includes("JPG, PNG or WebP"));
});

Deno.test("submit: honeypot silently fails", async () => {
  const { w, handler } = setup();
  const r = await handler(req({ ...good(), website: "http://spam" }));
  assertEquals(r.status, 422);
  assertEquals(Object.keys((await r.json()).errors), ["form"]);
  assertEquals(w.rows.length, 0);
});

Deno.test("submit: rate limited per email / IP", async () => {
  const { w, handler } = setup();
  w.recent = { byEmail: LIMIT_PER_EMAIL_PER_HOUR, byIp: 0 };
  assertEquals((await handler(req(good()))).status, 429);
  assertEquals(w.rows.length, 0);
});

Deno.test("submit: if saving fails, uploaded photos are removed", async () => {
  const { w, handler } = setup();
  w.failInsert = true;
  assertEquals((await handler(req(good(), [JPG, JPG]))).status, 503);
  assertEquals(w.files.size, 0);
  assertEquals(w.mails.length, 0);
});

Deno.test("submit: CORS preflight, wrong method, wrong origin, JSON body", async () => {
  const { handler } = setup();
  const pre = await handler(new Request("https://x", { method: "OPTIONS", headers: { origin: "https://marizamj.github.io" } }));
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get("access-control-allow-origin"), "https://marizamj.github.io");
  const evil = await handler(new Request("https://x", { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
  assert(evil.headers.get("access-control-allow-origin") !== "https://evil.example");
  assertEquals((await handler(new Request("https://x", { method: "GET" }))).status, 405);
  assertEquals((await handler(new Request("https://x", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }))).status, 400);
});

Deno.test("submit: fixed price without price is fine; catalogue opt-out is kept", async () => {
  const { w, handler } = setup();
  const r = await handler(req({ ...good(), sale_type: "fixed", price: "", in_catalogue: "no", instagram: "", city: "" }));
  assertEquals(r.status, 200);
  assertEquals(w.rows[0].price, null);
  assertEquals(w.rows[0].in_catalogue, false);
  assertEquals(w.rows[0].instagram, null);
});

Deno.test("email: attachment names are safe; HTML is escaped", () => {
  const s = { artist_name: "Zoë <b>", title: "a/b\\c: \"d\"", email: "z@example.nl" } as Submission;
  assertEquals(fileName(s, 0, "jpg"), "Zoe b - abc d - 1.jpg");
  const full: Submission = {
    ...s, instagram: null, city: null, medium: "<script>", size: "1", year: null, description: null,
    sale_type: "auction", price: 50, in_catalogue: true, delivery: "bring", attending: "yes", notes: null,
  };
  const m = buildTeamEmail({ teamTo: "t", eventTitle: "T" }, full, [], "id");
  assert(!m.html.includes("<script>") && m.html.includes("&lt;script&gt;"));
  assert(m.text.includes("Suggested price / minimum bid: €50"));
});

Deno.test("sniffImage: recognises jpg/png/webp only", () => {
  assertEquals(sniffImage(JPG), "image/jpeg");
  assertEquals(sniffImage(PNG), "image/png");
  assertEquals(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0])), "image/webp");
  assertEquals(sniffImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), null);
});
