// Input validation for bids. Pure functions; DNS lookup is injected so it can be tested.
import { parsePhoneNumberFromString } from "npm:libphonenumber-js@1/max";

export type BidInput = {
  artwork_id: number;
  amount: number;
  name: string;
  display_name: string;
  email: string | null;
  phone: string | null; // E.164
};

export type ValidationResult =
  | { ok: true; value: BidInput }
  | { ok: false; errors: Record<string, string> };

/** Returns "exists", "missing" or "unknown" (lookup failed for another reason). */
export type DomainChecker = (domain: string) => Promise<"exists" | "missing" | "unknown">;

const EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63}$/;

// Throwaway inbox providers: a bid with one of these can't be followed up.
const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org",
  "yopmail.com", "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com",
  "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "mailnesia.com", "mintemail.com",
]);

// Common typos of big providers → suggest the fix instead of failing silently.
const TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gmal.com": "gmail.com", "gamil.com": "gmail.com",
  "gmail.co": "gmail.com", "gmail.nl": "gmail.com", "gnail.com": "gmail.com", "gmaill.com": "gmail.com",
  "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.co": "hotmail.com", "hotmil.com": "hotmail.com",
  "hotmal.nl": "hotmail.nl", "hotmial.nl": "hotmail.nl",
  "outlok.com": "outlook.com", "outllook.com": "outlook.com", "outlook.co": "outlook.com",
  "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "icloud.co": "icloud.com", "iclod.com": "icloud.com",
  "protonmail.co": "protonmail.com", "ziggo.n": "ziggo.nl", "kpnmail.n": "kpnmail.nl",
};

const LETTER = /\p{L}/u;
const LETTERS_ALL = /\p{L}/gu;
const NAME_OK = /^[\p{L}\p{M}' .\-]+$/u;   // letters, accents, apostrophes, dots, hyphens, spaces
const DISPLAY_OK = /^[\p{L}\p{M}\p{N}' .\-_]+$/u;

function clean(s: unknown): string {
  return typeof s === "string" ? s.normalize("NFC").replace(/\s+/g, " ").trim() : "";
}

/** "aaaa", "xxxxx", "asdf" style junk: too few distinct letters for its length. */
function looksLikeKeyboardMash(s: string): boolean {
  const letters = (s.toLowerCase().match(LETTERS_ALL) ?? []);
  if (letters.length >= 4 && new Set(letters).size <= 1) return true;
  const mashes = ["asdf", "qwer", "zxcv", "hjkl", "sdfg", "dfgh", "fghj", "jkl;", "uiop"];
  const lower = s.toLowerCase().replace(/\s/g, "");
  return mashes.some((m) => lower.includes(m));
}

export function validateName(raw: unknown): string | { error: string } {
  const name = clean(raw);
  if (name.length < 2 || name.length > 100) return { error: "Please enter your full name." };
  if (!NAME_OK.test(name)) return { error: "Names can only contain letters, spaces, apostrophes and hyphens." };
  if ((name.match(LETTERS_ALL) ?? []).length < 2) return { error: "Please enter your full name." };
  if (looksLikeKeyboardMash(name)) return { error: "Please enter your real name, so we can reach you if you win." };
  return name;
}

export function validateDisplayName(raw: unknown, fallbackFrom: string): string | { error: string } {
  let d = clean(raw);
  if (!d) d = fallbackFrom.split(" ")[0];
  if (d.length > 40) return { error: "Display name can be at most 40 characters." };
  if (!DISPLAY_OK.test(d) || !(LETTER.test(d) || /\p{N}/u.test(d))) {
    return { error: "Display name can only contain letters, numbers, spaces and - _ ' ." };
  }
  return d;
}

export async function validateEmail(raw: unknown, checkDomain: DomainChecker): Promise<string | { error: string }> {
  const email = clean(raw).toLowerCase();
  if (!email) return { error: "Please enter your email address." };
  if (email.length > 254 || !EMAIL_RE.test(email)) return { error: "This doesn't look like a valid email address." };
  const [local, domain] = email.split("@");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return { error: "This doesn't look like a valid email address." };
  }
  if (TYPOS[domain]) return { error: `Did you mean ${local}@${TYPOS[domain]}?` };
  if (DISPOSABLE.has(domain)) return { error: "Please use an email address you'll still check after the auction." };
  const dns = await checkDomain(domain);
  if (dns === "missing") return { error: `The email domain "${domain}" doesn't exist. Please check for typos.` };
  return email; // "unknown" (DNS hiccup) fails open: the format is fine, don't block a real bidder.
}

export function validatePhone(raw: unknown, defaultCountry = "NL"): string | { error: string } {
  const input = clean(raw);
  if (!input) return { error: "Please enter your mobile number." };
  if (!/^[+0-9 ()\-.]{6,25}$/.test(input)) return { error: "This doesn't look like a phone number." };
  // deno-lint-ignore no-explicit-any
  const p = parsePhoneNumberFromString(input, defaultCountry as any);
  if (!p || !p.isValid()) return { error: "This doesn't look like a valid phone number. Include the country code if it's not Dutch." };
  const type = p.getType();
  if (type && !["MOBILE", "FIXED_LINE_OR_MOBILE", "PERSONAL_NUMBER"].includes(type)) {
    return { error: "Please enter a mobile number, so we can text you if you're outbid." };
  }
  return p.number as string; // E.164
}

export function validateAmount(raw: unknown): number | { error: string } {
  const n = typeof raw === "string" ? Number(raw.replace(",", ".")) : raw;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return { error: "Please enter a bid amount." };
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { error: "Use at most two decimals." };
  return Math.round(n * 100) / 100;
}

export async function validateBid(body: Record<string, unknown>, checkDomain: DomainChecker): Promise<ValidationResult> {
  const errors: Record<string, string> = {};

  // Honeypot: a hidden field humans never fill.
  if (clean(body.website)) return { ok: false, errors: { form: "Something went wrong. Please reload and try again." } };
  if (body.consent !== true) errors.consent = "Please agree to us contacting you about this auction.";

  const id = Number(body.artwork_id);
  if (!Number.isInteger(id) || id < 1) errors.artwork_id = "Unknown artwork.";

  const amount = validateAmount(body.amount);
  if (typeof amount === "object") errors.amount = amount.error;

  const name = validateName(body.name);
  if (typeof name === "object") errors.name = name.error;

  // Display name falls back to the first name; only judge it once there is something to judge.
  const display = typeof name === "string" || clean(body.display_name)
    ? validateDisplayName(body.display_name, typeof name === "string" ? name : "")
    : "";
  if (typeof display === "object") errors.display_name = display.error;

  // Email OR phone: at least one, and whatever is given must be valid.
  let phone: string | null = null, email: string | null = null;
  const hasPhone = clean(body.phone) !== "", hasEmail = clean(body.email) !== "";
  if (!hasPhone && !hasEmail) {
    errors.email = errors.phone = "Please enter an email address or a mobile number, so we can reach you.";
  }
  if (hasPhone) {
    const p = validatePhone(body.phone);
    if (typeof p === "object") errors.phone = p.error; else phone = p;
  }
  if (hasEmail) {
    const e = await validateEmail(body.email, checkDomain);
    if (typeof e === "object") errors.email = e.error; else email = e;
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      artwork_id: id,
      amount: amount as number,
      name: name as string,
      display_name: display as string,
      email,
      phone,
    },
  };
}

/** Real DNS check used in production: MX, falling back to A/AAAA (RFC 5321 implicit MX). */
export const dnsDomainChecker: DomainChecker = async (domain) => {
  const tryType = async (t: "MX" | "A" | "AAAA") => {
    try {
      const r = await Deno.resolveDns(domain, t);
      return r.length > 0 ? "exists" : "missing";
    } catch (e) {
      return e instanceof Deno.errors.NotFound ? "missing" : "unknown";
    }
  };
  const timeout = new Promise<"unknown">((res) => setTimeout(() => res("unknown"), 2500));
  const lookup = (async () => {
    const mx = await tryType("MX");
    if (mx !== "missing") return mx;
    const a = await tryType("A");
    if (a !== "missing") return a;
    return await tryType("AAAA");
  })();
  return await Promise.race([lookup, timeout]);
};
