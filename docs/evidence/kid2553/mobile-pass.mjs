// KID-2553 mobile pass: the child daily tab at 360px, EN + AR.
//
// Logs in as the demo owner, switches the account language, then loads the
// child daily tab for today and for a past day. Fails when the document
// scrolls sideways and records the elements that stick out. Screenshots are
// written to docs/evidence/kid2553/shots.
//
//   BASE_URL=http://127.0.0.1:4620 CHILD_ID=<id> \
//   node docs/evidence/kid2553/mobile-pass.mjs

import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const PLAYWRIGHT =
  process.env.PLAYWRIGHT_PATH ??
  "/app/node_modules/.pnpm/playwright@1.62.1/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);

const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:4620").replace(/\/$/, "");
const OUT = process.env.OUT ?? path.join(process.cwd(), "docs/evidence/kid2553/shots");
const CHILD_ID = process.env.CHILD_ID;
const WIDTH = Number(process.env.WIDTH ?? "360");
const HEIGHT = Number(process.env.HEIGHT ?? "800");
const EMAIL = process.env.EMAIL ?? "trois4ever+admin@gmail.com";
const PASSWORD = process.env.PASSWORD ?? "kiddy-admin";
const DAYS = (process.env.DAYS ?? "today").split(",").filter(Boolean);
const EXECUTABLE =
  process.env.PLAYWRIGHT_EXECUTABLE ??
  "/paperclip/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const DB_PATH = process.env.KIDDY_DB_PATH ?? "/tmp/kid2553.db";

if (!CHILD_ID) throw new Error("CHILD_ID is required");
fs.mkdirSync(OUT, { recursive: true });

async function login(page) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.fill('input[name="email"]', EMAIL);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([
    page.waitForURL((u) => !String(u).includes("/login"), { timeout: 60000 }),
    page.click('button[type="submit"]'),
  ]);
}

async function setLanguage(page, locale) {
  const db = new Database(DB_PATH);
  db.prepare("UPDATE account SET language = ? WHERE email = ?").run(locale, EMAIL);
  db.close();
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(
    (want) => document.documentElement.dir === want,
    locale === "ar" ? "rtl" : "ltr",
    { timeout: 60000 }
  );
}

async function measure(page) {
  return page.evaluate(() => {
    const de = document.documentElement;
    const vw = de.clientWidth;
    const offenders = [];
    const describe = (el) => {
      const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/).slice(0, 3).join(".");
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${text ? ` "${text}"` : ""}`;
    };
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (style.position === "fixed" && r.width <= vw + 1) continue;
      const overflowRight = r.right - vw;
      const overflowLeft = -r.left;
      if (overflowRight > 1 || overflowLeft > 1) {
        offenders.push({
          el: describe(el),
          left: Math.round(r.left),
          right: Math.round(r.right),
          width: Math.round(r.width),
          overflow: Math.round(Math.max(overflowRight, overflowLeft)),
        });
      }
    }
    offenders.sort((a, b) => b.overflow - a.overflow);
    return {
      dir: de.dir,
      clientWidth: vw,
      scrollWidth: de.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      offenders: offenders.slice(0, 8),
    };
  });
}

const results = [];
const consoleErrors = [];

const browser = await chromium.launch({
  headless: true,
  executablePath: fs.existsSync(EXECUTABLE) ? EXECUTABLE : undefined,
});
const context = await browser.newContext({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 2,
});
const page = await context.newPage();
page.setDefaultTimeout(45000);
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 200));
});
page.on("pageerror", (err) => consoleErrors.push(String(err).slice(0, 200)));

await login(page);

for (const locale of ["en", "ar"]) {
  await setLanguage(page, locale);
  for (const dayLabel of DAYS.length > 0 ? DAYS : ["today"]) {
    const day = dayLabel === "today" ? "" : dayLabel;
    const query = day ? `?tab=daily&date=${day}` : "?tab=daily";
    const url = `${BASE}/portal/children/${CHILD_ID}${query}`;
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1200);
    const m = await measure(page);
    const slug = day ? `past-${day}` : "today";
    await page.screenshot({
      path: path.join(OUT, `kid2553-daily-${locale}-${WIDTH}-${slug}.png`),
      fullPage: false,
    });
    await page.screenshot({
      path: path.join(OUT, `kid2553-daily-${locale}-${WIDTH}-${slug}-full.png`),
      fullPage: true,
    });
    results.push({
      locale,
      day: day || "today",
      status: response?.status() ?? 0,
      ok: m.scrollWidth <= m.clientWidth + 1,
      ...m,
    });
  }
}

await context.close();
await browser.close();

fs.writeFileSync(
  path.join(OUT, "mobile-pass.json"),
  JSON.stringify({ base: BASE, width: WIDTH, height: HEIGHT, results, consoleErrors }, null, 2)
);

console.log(JSON.stringify({ results, consoleErrors }, null, 2));
if (results.some((r) => !r.ok)) process.exit(1);
