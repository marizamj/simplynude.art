// Open-call handler: validation, photos, rate limits, saving and emails (fake storage, DB and Resend).
import { assert, assertEquals } from "./assert.ts";
import { createHandler, type Deps, LIMIT_PER_EMAIL_PER_HOUR, LIMIT_TOTAL_PER_HOUR } from "../supabase/functions/submit-work/core.ts";
import { fileName, buildTeamEmail, buildArtistEmail, pickAttachments } from "../supabase/functions/submit-work/lib/email.ts";
import { parseEuro, sniffImage, validateArtistName, type Photo, type Submission } from "../supabase/functions/submit-work/lib/validate.ts";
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
  recent: { byEmail: number; byIp: number; total: number };
  confirmations: { toEmail: number; total: number };
  failInsert: boolean;
  failUpload?: string;
  resendStatus: (body: Record<string, unknown>) => number;
};

function setup(over: Partial<Deps> = {}) {
  const w: World = { rows: [], files: new Map(), mails: [], status: {}, pending: [], recent: { byEmail: 0, byIp: 0, total: 0 }, confirmations: { toEmail: 0, total: 0 }, failInsert: false, resendStatus: () => 200 };
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    w.mails.push(body);
    const status = w.resendStatus(body);
    return new Response(JSON.stringify(status === 200 ? { id: "em_1" } : { message: "nope" }), { status });
  }) as unknown as typeof fetch;
  let n = 0;
  const handler = createHandler({
    checkDomain: dns,
    countRecent: async () => w.recent,
    countConfirmations: async () => w.confirmations,
    retryDelayMs: 0,
    uploadPhoto: async (path, p) => {
      if (w.failUpload === path) throw new Error("storage down");
      w.files.set(path, p.bytes);
    },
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
    artist_name: "Anna de Vries", email: "Anna@Gmail.com", instagram: "@anna.prints", city: "Maastricht", artist_bio: "Textile artist.\nWorks on silk.",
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
  assertEquals(row.artist_bio, "Textile artist.\nWorks on silk.");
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
  const f = { ...good(), artist_name: "<script>", email: "anna@gmial.com", title: "", medium: "", size: "", sale_type: "maybe", delivery: "", attending: "", consent: "", price: "lots" };
  const r = await handler(req(f));
  assertEquals(r.status, 422);
  const { errors } = await r.json();
  for (const k of ["artist_name", "email", "title", "medium", "size", "sale_type", "delivery", "attending", "consent", "price"]) {
    assert(errors[k], `expected an error for ${k}`);
  }
  assertEquals(errors.email, "Did you mean anna@gmail.com?");
  assertEquals(errors.artist_name, "Please use only letters, numbers, spaces and simple punctuation.");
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
  w.recent = { byEmail: LIMIT_PER_EMAIL_PER_HOUR, byIp: 0, total: 0 };
  assertEquals((await handler(req(good()))).status, 429);
  w.recent = { byEmail: 0, byIp: 0, total: LIMIT_TOTAL_PER_HOUR };
  assertEquals((await handler(req(good()))).status, 429, "global cap, whatever the IP header says");
  assertEquals(w.rows.length, 0);
});

Deno.test("submit: if saving fails, uploaded photos are removed", async () => {
  const { w, handler } = setup();
  w.failInsert = true;
  assertEquals((await handler(req(good(), [JPG, JPG]))).status, 503);
  assertEquals(w.files.size, 0);
  assertEquals(w.mails.length, 0);
});

Deno.test("submit: if one photo upload fails, the others are removed and nothing is saved", async () => {
  const { w, handler } = setup();
  w.failUpload = "id-1/2.png";
  assertEquals((await handler(req(good(), [JPG, PNG, JPG]))).status, 503);
  assertEquals(w.files.size, 0);
  assertEquals(w.rows.length, 0);
});

Deno.test("submit: odd field names can't confuse the parser", async () => {
  const { w, handler } = setup();
  const r = await handler(req({ ...good(), constructor: "x", ["__proto__"]: "y", toString: "z", hasOwnProperty: "w" } as Record<string, string>));
  assertEquals(r.status, 200);
  assertEquals(w.rows.length, 1);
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
  const r = await handler(req({ ...good(), sale_type: "fixed", price: "", in_catalogue: "no", instagram: "", city: "", artist_bio: "  " }));
  assertEquals(r.status, 200);
  assertEquals(w.rows[0].price, null);
  assertEquals(w.rows[0].in_catalogue, false);
  assertEquals(w.rows[0].instagram, null);
  assertEquals(w.rows[0].artist_bio, null);
});

const FROM = { resendKey: "re_x", emailFrom: "A <a@simplynude.art>", teamTo: "team@example.nl", eventTitle: "T" };

Deno.test("confirmation: contains nothing the submitter typed", async () => {
  const { w, handler } = setup({ email: FROM });
  const spammy = { ...good(), artist_name: "Anna de Vries", title: "CHEAP PILLS click here" };
  assertEquals((await handler(req(spammy))).status, 200);
  await Promise.all(w.pending);
  const conf = w.mails[1] as unknown as { subject: string; text: string; html: string };
  for (const part of [conf.subject, conf.text, conf.html]) {
    assert(!part.includes("PILLS") && !part.includes("Anna"), "no user text in confirmation");
  }
  const m = buildArtistEmail(FROM);
  assert(m.text.includes("ignore this email"));
});

Deno.test("confirmation: once per address per day, and a daily total cap", async () => {
  let { w, handler } = setup({ email: FROM });
  w.confirmations = { toEmail: 1, total: 1 };
  await handler(req(good())); await Promise.all(w.pending);
  assertEquals(w.mails.length, 1, "team only");
  assert(w.status["id-1"][1].includes("already confirmed"));
  ({ w, handler } = setup({ email: FROM }));
  w.confirmations = { toEmail: 0, total: 40 };
  await handler(req(good())); await Promise.all(w.pending);
  assertEquals(w.mails.length, 1);
  assert(w.status["id-1"][1].includes("daily confirmation limit"));
});

Deno.test("team email: rate-limited by Resend → retried once", async () => {
  const { w, handler } = setup();
  let calls = 0;
  w.resendStatus = () => (++calls === 1 ? 429 : 200);
  await handler(req(good())); await Promise.all(w.pending);
  assertEquals(calls, 2);
  assertEquals(w.status["id-1"][0], "sent");
});

Deno.test("team email: if the email with photos fails, the details are sent without them", async () => {
  const { w, handler } = setup();
  w.resendStatus = (b) => ((b.attachments as unknown[]).length ? 422 : 200);
  await handler(req(good(), [JPG, PNG])); await Promise.all(w.pending);
  const last = w.mails.at(-1) as unknown as { attachments: unknown[]; text: string };
  assertEquals(last.attachments.length, 0);
  assert(last.text.includes("couldn't be sent") && last.text.includes("Storage"));
  assert(w.status["id-1"][0].startsWith("sent without photos"));
});

Deno.test("team email: if everything fails, the failure is recorded", async () => {
  const { w, handler } = setup();
  w.resendStatus = () => 401;
  assertEquals((await handler(req(good()))).status, 200, "the artist still gets a success");
  await Promise.all(w.pending);
  assert(w.status["id-1"][0].startsWith("failed: resend 401"));
  assertEquals(w.rows.length, 1);
});

Deno.test("attachments: only what fits in one email; the rest is mentioned", () => {
  const big = (n: number): Photo => ({ bytes: new Uint8Array(n), type: "image/jpeg", ext: "jpg" });
  const photos = [big(10), big(20), big(5)];
  assertEquals(pickAttachments(photos, 16).map((x) => x.index), [0, 2]);
  const s = { ...({} as Submission), artist_name: "A B", title: "T", email: "a@b.nl", medium: "m", size: "s", sale_type: "auction", price: null, in_catalogue: true, delivery: "bring", attending: "yes" } as Submission;
  const m = buildTeamEmail({ teamTo: "t", eventTitle: "T" }, s, [big(20 * 1024 * 1024), big(20 * 1024 * 1024)], "abc");
  assertEquals(m.attachments.length, 1);
  assert(m.text.includes("1 more is in Supabase Storage → submissions → abc/"));
});

Deno.test("artist name: studio names and pseudonyms pass, links and markup don't", () => {
  for (const ok of ["Studio 54", "MAYAK & co", "Anna (Ann) Smith", "Collective #3", "R2-D2 Prints", "Zoë O’Neill", "Анна Иванова", "陈 静"]) {
    assertEquals(validateArtistName(ok), ok, ok);
  }
  for (const bad of ["", "5", "<b>Anna</b>", "Anna http://x.y", "www.spam.com", "buy pills at cheap.com", "Anna; DROP"]) {
    assert(typeof validateArtistName(bad) === "object", `should reject ${JSON.stringify(bad)}`);
  }
});

Deno.test("price: thousands separators and cents, as people type them", () => {
  const cases: [string, number | null][] = [
    ["80", 80], ["80,50", 80.5], ["80.50", 80.5], ["80,5", 80.5], ["1.000", 1000], ["1,000", 1000],
    ["1.250,50", 1250.5], ["1,250.50", 1250.5], ["€ 1 000", 1000], ["€80,-", 80], ["12.000.000", 12000000],
    ["1.0000", null], ["1,2,3", null], ["abc", null], ["1.000.50", null], ["", null],
  ];
  for (const [inp, out] of cases) assertEquals(parseEuro(inp), out, inp);
});

Deno.test("price: tiny prices are refused instead of silently saved", async () => {
  const { w, handler } = setup();
  const r = await handler(req({ ...good(), price: "1" }));
  assertEquals(r.status, 422);
  assert((await r.json()).errors.price.includes("start at €5"));
  assertEquals(w.rows.length, 0);
  assertEquals((await handler(req({ ...good(), price: "1.000" }))).status, 200);
  assertEquals(w.rows[0].price, 1000);
});

Deno.test("email: attachment names are safe; HTML is escaped", () => {
  const s = { artist_name: "Zoë <b>", title: "a/b\\c: \"d\"", email: "z@example.nl" } as Submission;
  assertEquals(fileName(s, 0, "jpg"), "Zoe b - abc d - 1.jpg");
  const full: Submission = {
    ...s, instagram: null, city: null, medium: "<script>", size: "1", year: null, description: null,
    sale_type: "auction", price: 50, in_catalogue: true, delivery: "bring", attending: "yes", notes: null,
    artist_bio: "Bio <i>x</i>",
  };
  const m = buildTeamEmail({ teamTo: "t", eventTitle: "T" }, full, [], "id");
  assert(!m.html.includes("<script>") && m.html.includes("&lt;script&gt;"));
  assert(m.text.includes("Suggested price / minimum bid: €50"));
  assert(m.text.includes("About the artist: Bio <i>x</i>") && m.html.includes("Bio &lt;i&gt;x&lt;/i&gt;"));
});

Deno.test("sniffImage: recognises jpg/png/webp only", () => {
  assertEquals(sniffImage(JPG), "image/jpeg");
  assertEquals(sniffImage(PNG), "image/png");
  assertEquals(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0])), "image/webp");
  assertEquals(sniffImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), null);
});
