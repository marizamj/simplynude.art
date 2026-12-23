// Browser test: real pages, real bid handler + Postgres, fake email/SMS.
// Usage: node tests/e2e.mjs   (expects tests/e2e_server.ts running on :8787)
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = "http://localhost:8787";
const shots = new URL("./screenshots/", import.meta.url);
fs.mkdirSync(shots, { recursive: true });
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? "ok" : "FAIL"}: ${msg}`); if (!cond) failures++; };

const browser = await chromium.launch({ channel: "chrome", headless: true });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const errorsSeen = [];

// ── Catalogue
const ctxA = await browser.newContext(phone);
const a = await ctxA.newPage();
a.on("pageerror", (e) => errorsSeen.push(String(e)));
await a.goto(`${BASE}/index.html`);
await a.waitForSelector(".card");
ok((await a.locator("#grid .card").count()) === 2, "catalogue shows 2 visible lots (hidden lot excluded)");
ok((await a.locator("#fixedGrid .card").count()) === 2, "fixed-price items listed under Buy at the party");
ok((await a.textContent("#fixedGrid")).includes("Sold"), "sold item has a Sold badge");
ok((await a.locator("#fixedGrid .card.sold").getAttribute("aria-disabled")) === "true" && (await a.locator("#fixedGrid a.card.sold").count()) === 0, "sold-out item is disabled, not a link");
ok((await a.locator("#fixedGrid .card").last().textContent()).includes("Small print"), "sold-out items come last");
ok((await a.textContent("#fixedGrid")).includes("3 of 5 left"), "fixed item with a quantity shows how many are left");
ok(await a.isVisible("#tabs") && await a.isVisible("#grid") && !(await a.isVisible("#fixedGrid")), "catalogue opens on the Silent auction tab");
await a.click("#tab-fixed");
ok(await a.isVisible("#fixedGrid") && !(await a.isVisible("#grid")) && a.url().endsWith("#buy"), "Buy at the party tab shows the fixed-price items");
await a.screenshot({ path: new URL("catalogue-buy.png", shots).pathname, fullPage: true });
await a.goto(`${BASE}/index.html#buy`);
await a.waitForSelector("#fixedGrid .card");
ok(await a.isVisible("#fixedGrid"), "a #buy link opens that tab");
ok((await a.textContent("#grid")).includes("Starts at"), "catalogue shows starting price");
await a.screenshot({ path: new URL("catalogue.png", shots).pathname, fullPage: true });

// ── Fixed-price item: price, no bid form, server refuses bids
await a.goto(`${BASE}/art.html?id=10`);
await a.waitForSelector("#fixedBox:not([hidden])");
ok((await a.textContent("#fixedPrice")).includes("25"), "fixed item shows its price");
ok((await a.textContent("#fixedNote")).includes("3 of 5 left"), "item page shows how many are left");
ok(!(await a.isVisible("#f")), "fixed item has no bid form");
await a.click("#back");
await a.waitForSelector("#fixedGrid .card");
ok(await a.isVisible("#fixedGrid") && a.url().endsWith("#buy"), "All works from a fixed-price item goes back to the Buy at the party tab");
await a.goto(`${BASE}/art.html?id=10`);
await a.waitForSelector("#fixedBox:not([hidden])");
ok((await a.textContent("#fixedBox")).includes("not tax-deductible"), "fixed item shows the non-ANBI note");
const refused = await a.evaluate(async () => (await import("./app.js")).placeBid({
  artwork_id: 10, amount: 30, name: "Ann Smith", display_name: "Ann", email: "ann@example.nl", phone: "", consent: true, website: "" }));
ok(refused.ok !== true, "server refuses a bid on a fixed-price item");

// ── Artwork page, bad input
await a.goto(`${BASE}/art.html?id=7`);
await a.waitForSelector("#main:not([hidden])");
ok((await a.textContent("#t")) === "Fog over the IJ", "artwork title rendered");
ok(await a.isVisible("#f .not-anbi"), "bid form shows the non-ANBI note");
ok((await a.inputValue("#amount")) === "100", "amount prefilled with minimum");
await a.fill("#name", "asdf");
await a.fill("#email", "ann@qwkjhqwe.com");
await a.fill("#phone", "0201234567");
await a.check("#consent");
await a.click("#go");
await a.waitForFunction(() => document.querySelector("#e-email").textContent.length > 0);
ok((await a.textContent("#e-email")).includes("doesn't exist"), "server rejects nonexistent email domain");
ok((await a.textContent("#e-name")).includes("real name"), "server rejects keyboard-mash name");
ok((await a.textContent("#e-phone")).includes("mobile"), "server rejects landline");
ok((await a.getAttribute("#email", "aria-invalid")) === "true", "invalid field marked for screen readers");

// ── Typo suggestion
await a.fill("#email", "ann@gmial.com");
await a.fill("#name", "Ann Smith");
await a.fill("#phone", "06 1234 5678");
await a.click("#go");
await a.waitForFunction(() => document.querySelector("#e-email").textContent.includes("Did you mean"));
ok(true, "typo suggestion shown");

// ── Valid bid
await a.fill("#email", "ann@example.nl");
await a.click("#go");
await a.waitForFunction(() => document.querySelector("#result").textContent.includes("highest bidder"));
await a.waitForFunction(() => document.querySelector("#cur").textContent.includes("100"), null, { timeout: 5000 }).catch(() => {});
ok((await a.textContent("#cur")).includes("100"), "current bid updates to €100");
ok(/left/.test(await a.textContent("#clock")), "countdown visible");
ok((await a.textContent("#hist")).includes("Ann"), "history shows display name");
ok(/\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}/.test(await a.textContent("#hist")), "bid history shows date and time");
ok((await a.locator("#media .strip img").count()) === 3 && (await a.locator("#media .thumb").count()) === 3, "lot page shows the main photo plus extra photos");
await a.screenshot({ path: new URL("artwork-after-bid.png", shots).pathname, fullPage: true });

// ── Second bidder in another browser, too low then valid
const ctxB = await browser.newContext(phone);
const b = await ctxB.newPage();
b.on("pageerror", (e) => errorsSeen.push(String(e)));
await b.goto(`${BASE}/art.html?id=7`);
await b.waitForSelector("#main:not([hidden])");
ok((await b.inputValue("#amount")) === "110", "second visitor sees next minimum €110");
ok((await b.inputValue("#name")) === "", "details are not shared between browsers");
await b.fill("#name", "Bob de Vries");
await b.fill("#email", "bob@gmail.com");
await b.fill("#phone", "+31 6 87654321");
await b.check("#consent");
await b.fill("#amount", "150");
await b.click("#go");
await b.waitForFunction(() => document.querySelector("#result").textContent.includes("highest bidder"));
ok(true, "Bob's €150 bid accepted");

// Ann's page picks it up via the polling fallback (realtime is off in tests)
await a.waitForFunction(() => document.querySelector("#cur").textContent.includes("150"), null, { timeout: 20000 });
ok(true, "Ann's open page updates to €150 without reload");

// Notifications to Ann
await new Promise((r) => setTimeout(r, 500));
const sent = await (await fetch(`${BASE}/test/sent`)).json();
ok(sent.some((s) => s.channel === "email" && s.to === "ann@example.nl"), "outbid email to Ann");
ok(sent.some((s) => s.channel === "sms" && s.to === "+31612345678" && s.body.includes("art.html?id=7")), "outbid SMS to Ann with link");

// ── Remembered details for a repeat bid
await a.reload();
await a.waitForSelector("#main:not([hidden])");
ok((await a.inputValue("#email")) === "ann@example.nl", "Ann's details remembered on her phone");

// ── Venue screen
const scr = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
scr.on("pageerror", (e) => errorsSeen.push(String(e)));
await scr.goto(`${BASE}/screen.html`);
await scr.waitForSelector(".card");
ok((await scr.textContent("#grid")).includes("Bob"), "screen shows leader");
ok(!(await scr.textContent("#grid")).includes("Goat mug"), "screen leaves out fixed-price items");
await scr.screenshot({ path: new URL("screen.png", shots).pathname });

ok(errorsSeen.length === 0, `no JS errors on any page ${errorsSeen.join(" | ")}`);
await browser.close();
console.log(failures ? `${failures} E2E FAILURE(S)` : "ALL E2E TESTS PASSED");
process.exit(failures ? 1 : 0);
