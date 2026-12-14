// Validation for open-call submissions. Reuses the email check from the bid function.
import { type DomainChecker, validateEmail } from "../../place-bid/lib/validate.ts";

export type Submission = {
  artist_name: string;
  email: string;
  instagram: string | null;
  city: string | null;
  artist_bio: string | null;
  title: string;
  medium: string;
  size: string;
  year: string | null;
  description: string | null;
  sale_type: "auction" | "fixed" | "either";
  price: number | null;
  in_catalogue: boolean;
  delivery: "bring" | "pickup" | "unsure";
  attending: "yes" | "maybe" | "no";
  notes: string | null;
};

export type Photo = { bytes: Uint8Array; type: "image/jpeg" | "image/png" | "image/webp"; ext: "jpg" | "png" | "webp" };

export const MAX_PHOTOS = 5;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export type SubmissionResult =
  | { ok: true; value: Submission; photos: Photo[] }
  | { ok: false; errors: Record<string, string> };

const clean = (s: unknown) => (typeof s === "string" ? s.normalize("NFC").replace(/\s+/g, " ").trim() : "");
// Multi-line text: keep line breaks, trim each line, collapse 3+ blank lines.
const cleanText = (s: unknown) =>
  typeof s === "string"
    ? s.normalize("NFC").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n")
      .replace(/\n{3,}/g, "\n\n").trim()
    : "";

/** Detects the real image type from the first bytes, whatever the browser claims. */
export function sniffImage(b: Uint8Array): Photo["type"] | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (
    b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return "image/webp";
  return null;
}

// Artist names: studio names and pseudonyms need digits and some symbols ("Studio 54", "MAYAK & co").
// No links or markup, since the name ends up in emails and the catalogue.
const ARTIST_OK = /^[\p{L}\p{M}\p{N} '’.,&()#+\-_/!?:]+$/u;
const LOOKS_LIKE_LINK = /(https?:|www\.|\b[\p{L}\p{N}-]+\.(com|net|org|nl|ru|io|info|biz|xyz|top|click|link|online|site|shop|co)\b)/iu;

export function validateArtistName(raw: unknown): string | { error: string } {
  const name = clean(raw);
  if (name.length < 2 || name.length > 100) return { error: "Please enter your name." };
  if (!/\p{L}/u.test(name)) return { error: "Please enter your name." };
  if (!ARTIST_OK.test(name)) return { error: "Please use only letters, numbers, spaces and simple punctuation." };
  if (LOOKS_LIKE_LINK.test(name)) return { error: "Please enter just your name. Your website can go in the Instagram/website field." };
  return name;
}

/**
 * Euro amounts as people type them: "80", "80,50", "80.50", "1.000", "1,000", "1.250,50", "€ 1 000".
 * A separator followed by exactly three digits is a thousands separator; one or two digits are cents.
 */
export function parseEuro(raw: string): number | null {
  let s = raw.replace(/€|eur(o)?s?/gi, "").replace(/[\s\u00a0']/g, "").replace(/[.,]-$/, "");
  if (!s) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{1,3}(?:([.,])\d{3})(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/)) && (!m[3] || m[3] !== m[2])) {
    s = m[1].replace(/[.,]/g, "") + (m[4] ? "." + m[4] : "");
  } else if ((m = s.match(/^(\d+)(?:[.,](\d{1,2}))?$/))) {
    s = m[1] + (m[2] ? "." + m[2] : "");
  } else return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export const MIN_PRICE = 5;

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;

export async function validateSubmission(
  fields: Record<string, unknown>,
  files: { size: number; bytes: () => Promise<Uint8Array> }[],
  checkDomain: DomainChecker,
): Promise<SubmissionResult> {
  const errors: Record<string, string> = {};

  // Honeypot: a hidden field humans never fill.
  if (clean(fields.website)) return { ok: false, errors: { form: "Something went wrong. Please reload and try again." } };
  if (!["yes", "on", "true"].includes(clean(fields.consent))) {
    errors.consent = "Please agree, so we can contact you about your work.";
  }

  const name = validateArtistName(fields.artist_name);
  if (typeof name === "object") errors.artist_name = name.error;

  const email = await validateEmail(fields.email, checkDomain);
  if (typeof email === "object") {
    errors.email = email.error.includes("still check") ? "Please use an email address you check regularly." : email.error;
  }

  const text = (key: string, max: number, required: string | null) => {
    const v = clean(fields[key]);
    if (!v) {
      if (required) errors[key] = required;
      return null;
    }
    if (v.length > max) {
      errors[key] = `Please keep this under ${max} characters.`;
      return null;
    }
    return v;
  };
  const longText = (key: string, max: number) => {
    const v = cleanText(fields[key]);
    if (v.length > max) {
      errors[key] = `Please keep this under ${max} characters.`;
      return null;
    }
    return v || null;
  };
  const choice = <T extends string>(key: string, allowed: readonly T[], msg: string): T | null => {
    const v = clean(fields[key]);
    if ((allowed as readonly string[]).includes(v)) return v as T;
    errors[key] = msg;
    return null;
  };

  const instagram = text("instagram", 200, null);
  const city = text("city", 100, null);
  const title = text("title", 200, "Please give the work a title. “Untitled” is fine.");
  const medium = text("medium", 200, "Please tell us the medium, e.g. “linocut on paper”.");
  const size = text("size", 100, "Please add the size, e.g. “30 × 40 cm”.");
  const year = text("year", 20, null);
  const artist_bio = longText("artist_bio", 1500);
  const description = longText("description", 2000);
  const notes = longText("notes", 2000);
  const sale_type = choice("sale_type", ["auction", "fixed", "either"] as const, "Please choose how the work should be sold.");
  const delivery = choice("delivery", ["bring", "pickup", "unsure"] as const, "Please tell us how the work will get to Amsterdam.");
  const attending = choice("attending", ["yes", "maybe", "no"] as const, "Please let us know if you're coming.");
  const catalogue = clean(fields.in_catalogue) || "yes";
  if (!["yes", "no"].includes(catalogue)) errors.in_catalogue = "Please choose yes or no.";

  let price: number | null = null;
  if (clean(fields.price)) {
    const p = parseEuro(clean(fields.price));
    if (p === null || p <= 0) errors.price = "Please enter a price in euros, e.g. 80 or 1.000.";
    else if (p < MIN_PRICE) errors.price = `Prices start at €${MIN_PRICE}. If you meant something lower, please mention it in the notes.`;
    else if (p > 100000) errors.price = "That's above what we can handle online. Please mention it in the notes.";
    else price = p;
  }

  // Photos: 1–5 real images.
  const photos: Photo[] = [];
  if (files.length === 0) errors.photos = "Please add at least one photo of the work.";
  else if (files.length > MAX_PHOTOS) errors.photos = `Please add at most ${MAX_PHOTOS} photos.`;
  else {
    for (const f of files) {
      if (f.size > MAX_PHOTO_BYTES) {
        errors.photos = "One of the photos is too large. Please use photos under 8 MB.";
        break;
      }
      const bytes = await f.bytes();
      const type = sniffImage(bytes);
      if (!type) {
        errors.photos = "Please use JPG, PNG or WebP photos.";
        break;
      }
      photos.push({ bytes, type, ext: EXT[type] });
    }
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    photos,
    value: {
      artist_name: name as string,
      email: email as string,
      instagram,
      city,
      artist_bio,
      title: title!,
      medium: medium!,
      size: size!,
      year,
      description,
      sale_type: sale_type!,
      price,
      in_catalogue: catalogue === "yes",
      delivery: delivery!,
      attending: attending!,
      notes,
    },
  };
}
