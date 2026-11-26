// The bid handler, with every outside dependency injected so it can be tested end to end.
import { type DomainChecker, validateBid } from "./lib/validate.ts";
import { buildEmail, buildSms, type NotifyConfig, type Outbid, sendEmail, sendSms, type SendResult } from "./lib/notify.ts";

export type PlaceBidResult =
  | { ok: true; bid_id: number; amount: number; next_min: number; artwork_title: string; outbid: Outbid | null }
  | { ok: false; error: string; next_min?: number; max?: number; opens_at?: string };

export type Deps = {
  placeBid: (v: { artwork_id: number; amount: number; name: string; display_name: string; email: string | null; phone: string | null }) => Promise<PlaceBidResult>;
  checkDomain: DomainChecker;
  notify: NotifyConfig;
  fetch: typeof fetch;
  logNotification: (row: { bid_id: number; artwork_id: number; bidder_id: string; channel: "email" | "sms"; status: string; detail?: string }) => Promise<void>;
  recentSmsSent: (bidder_id: string, artwork_id: number, minutes: number) => Promise<boolean>;
  waitUntil: (p: Promise<unknown>) => void;
  allowedOrigin: string;
};

const eur = (n: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);

function messageFor(r: Extract<PlaceBidResult, { ok: false }>): string {
  switch (r.error) {
    case "too_low": return `Someone bid higher just now. The minimum bid is ${eur(Number(r.next_min))}.`;
    case "too_high": return `Bids above ${eur(Number(r.max))} can't be placed online. Please find one of the organisers.`;
    case "closed": return "Bidding on this artwork has closed.";
    case "not_open": return "Bidding hasn't opened yet.";
    case "not_found": return "This artwork isn't in the auction.";
    case "rate_limited": return "Too many bids in a short time. Please wait a minute.";
    case "no_contact": return "Please enter an email address or a mobile number, so we can reach you.";
    default: return "Your bid couldn't be placed. Please check your details and try again.";
  }
}

export async function notifyOutbid(deps: Deps, bidId: number, artworkId: number, title: string, newAmount: number, nextMin: number, o: Outbid) {
  const tasks: Promise<void>[] = [];

  const email = buildEmail(deps.notify, o, artworkId, title, newAmount, nextMin);
  const emailSend: Promise<SendResult> = o.email
    ? sendEmail(deps.notify, o.email, email, deps.fetch)
    : Promise.resolve({ status: "skipped", detail: "no email given" });
  tasks.push(emailSend.then((r) =>
    deps.logNotification({ bid_id: bidId, artwork_id: artworkId, bidder_id: o.bidder_id, channel: "email", status: r.status, detail: r.detail })
  ));

  tasks.push((async () => {
    let r: SendResult;
    const cooldown = deps.notify.smsCooldownMinutes ?? 10;
    if (!o.phone) {
      r = { status: "skipped", detail: "no phone given" };
    } else if (cooldown > 0 && await deps.recentSmsSent(o.bidder_id, artworkId, cooldown)) {
      r = { status: "skipped", detail: `cooldown ${cooldown} min` };
    } else {
      r = await sendSms(deps.notify, o.phone, buildSms(deps.notify, artworkId, title, newAmount), deps.fetch);
    }
    await deps.logNotification({ bid_id: bidId, artwork_id: artworkId, bidder_id: o.bidder_id, channel: "sms", status: r.status, detail: r.detail });
  })());

  await Promise.allSettled(tasks);
}

export function createHandler(deps: Deps) {
  const cors = {
    "Access-Control-Allow-Origin": deps.allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json(405, { ok: false, message: "Method not allowed" });

    const raw = await req.text();
    if (raw.length > 5000) return json(413, { ok: false, message: "Request too large" });
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    } catch {
      return json(400, { ok: false, message: "Invalid request" });
    }

    const v = await validateBid(body, deps.checkDomain);
    if (!v.ok) return json(422, { ok: false, errors: v.errors });

    let r: PlaceBidResult;
    try {
      r = await deps.placeBid(v.value);
    } catch (e) {
      console.error("place_bid failed", e);
      return json(503, { ok: false, message: "The auction is busy. Please try again in a moment." });
    }

    if (!r.ok) {
      const status = r.error === "too_low" ? 409 : r.error === "rate_limited" ? 429 : 422;
      return json(status, { ok: false, code: r.error, next_min: r.next_min, message: messageFor(r) });
    }

    if (r.outbid) {
      deps.waitUntil(
        notifyOutbid(deps, r.bid_id, v.value.artwork_id, r.artwork_title, Number(r.amount), Number(r.next_min), r.outbid)
          .catch((e) => console.error("notify failed", e)),
      );
    }
    return json(200, { ok: true, amount: Number(r.amount), next_min: Number(r.next_min) });
  };
}
