import { assertEquals, assert } from "./assert.ts";
import { validateBid, validateEmail, validateName, validatePhone, validateAmount, validateDisplayName, type DomainChecker } from "../supabase/functions/place-bid/lib/validate.ts";

// Fake DNS: only these domains exist.
const KNOWN = new Set(["gmail.com", "example.nl", "hotmail.nl", "xs4all.nl", "posteo.de"]);
const dns: DomainChecker = async (d) => (KNOWN.has(d) ? "exists" : d === "flaky.nl" ? "unknown" : "missing");
const err = (r: unknown) => (typeof r === "object" && r && "error" in r ? (r as { error: string }).error : null);

Deno.test("email: valid addresses pass and are normalised", async () => {
  assertEquals(await validateEmail("  Ann.Smith+art@Gmail.COM ", dns), "ann.smith+art@gmail.com");
  assertEquals(await validateEmail("jan@xs4all.nl", dns), "jan@xs4all.nl");
});

Deno.test("email: gibberish and malformed are rejected", async () => {
  for (const bad of ["", "asdfgh", "a@b", "ann@", "@gmail.com", "ann@@gmail.com", "ann gmail.com", "ann@gmail", "ann..x@gmail.com", ".ann@gmail.com", "ann@-gmail.com", "ann@gmail.c", "x".repeat(65) + "@gmail.com"]) {
    assert(err(await validateEmail(bad, dns)), `should reject ${JSON.stringify(bad)}`);
  }
});

Deno.test("email: nonexistent domain rejected, typos get a suggestion, disposable blocked", async () => {
  assert(err(await validateEmail("ann@qwkjhqwe.com", dns))?.includes("doesn't exist"));
  assertEquals(err(await validateEmail("ann@gmial.com", dns)), "Did you mean ann@gmail.com?");
  assert(err(await validateEmail("ann@mailinator.com", dns))?.includes("still check"));
});

Deno.test("email: DNS hiccup fails open", async () => {
  assertEquals(await validateEmail("ann@flaky.nl", dns), "ann@flaky.nl");
});

Deno.test("phone: Dutch mobile in any common format → E.164", () => {
  for (const p of ["0612345678", "06-12345678", "06 1234 5678", "+31 6 12345678", "+31612345678", "0031612345678"]) {
    assertEquals(validatePhone(p), "+31612345678", p);
  }
});

Deno.test("phone: foreign mobiles with country code pass", () => {
  assertEquals(validatePhone("+44 7911 123456"), "+447911123456");
  assertEquals(validatePhone("+49 151 23456789"), "+4915123456789");
});

Deno.test("phone: junk, too short, landlines rejected", () => {
  for (const bad of ["", "123", "abcdefg", "0600000", "06123", "+31 20 1234567", "020-1234567", "1234567890123456789"]) {
    assert(err(validatePhone(bad)), `should reject ${bad}`);
  }
  assert(err(validatePhone("020 123 4567"))?.includes("mobile"));
});

Deno.test("name: real names pass, junk fails", () => {
  for (const ok of ["Ann Smith", "Jan-Willem van 't Hof", "Zoë O'Neill", "Маша Иванова", "Nadia"]) assertEquals(validateName(ok), ok);
  for (const bad of ["", "A", "aaaa", "asdf asdf", "12345", "<script>", "Ann http://x.com", "!!"]) assert(err(validateName(bad)), `should reject ${bad}`);
});

Deno.test("display name defaults to first name", () => {
  assertEquals(validateDisplayName("", "Ann Smith"), "Ann");
  assertEquals(validateDisplayName("ArtLover_42", "Ann Smith"), "ArtLover_42");
  assert(err(validateDisplayName("<b>x</b>", "Ann")));
});

Deno.test("amount parsing", () => {
  assertEquals(validateAmount(120), 120);
  assertEquals(validateAmount("120,50"), 120.5);
  assertEquals(validateAmount(0.1 + 0.2), 0.3);
  for (const bad of [0, -5, "abc", 10.555, NaN, Infinity, null]) assert(err(validateAmount(bad)), `should reject ${bad}`);
});

Deno.test("full bid: collects every field error at once, honeypot and consent", async () => {
  const r = await validateBid({ artwork_id: "x", amount: "", name: "a", email: "nope", phone: "1", consent: false }, dns);
  assert(!r.ok);
  if (!r.ok) assertEquals(Object.keys(r.errors).sort(), ["amount", "artwork_id", "consent", "email", "name", "phone"]);
  const hp = await validateBid({ website: "spam.com" }, dns);
  assert(!hp.ok && "form" in hp.errors);
});

Deno.test("full bid: valid input", async () => {
  const r = await validateBid({ artwork_id: "3", amount: "150", name: " Ann  Smith ", display_name: "", email: "Ann@Example.nl", phone: "06 1234 5678", consent: true }, dns);
  assertEquals(r, { ok: true, value: { artwork_id: 3, amount: 150, name: "Ann Smith", display_name: "Ann", email: "ann@example.nl", phone: "+31612345678" } });
});

Deno.test("email OR phone: either one is enough, neither is an error", async () => {
  const base = { artwork_id: 3, amount: 150, name: "Ann Smith", consent: true };
  const emailOnly = await validateBid({ ...base, email: "ann@example.nl", phone: "" }, dns);
  assert(emailOnly.ok && emailOnly.value.email === "ann@example.nl" && emailOnly.value.phone === null, "email only");
  const phoneOnly = await validateBid({ ...base, phone: "06 1234 5678" }, dns);
  assert(phoneOnly.ok && phoneOnly.value.phone === "+31612345678" && phoneOnly.value.email === null, "phone only");
  const neither = await validateBid({ ...base, email: "  ", phone: "" }, dns);
  assert(!neither.ok && "email" in neither.errors && "phone" in neither.errors, "neither");
  const badPhone = await validateBid({ ...base, email: "ann@example.nl", phone: "123" }, dns);
  assert(!badPhone.ok && "phone" in badPhone.errors && !("email" in badPhone.errors), "a filled-in phone must still be valid");
});
