const { chromium } = require("playwright-core");
const fs = require("fs");

const BASE = "https://staging.kiddyapp.net";
const OUT = "/paperclip/instances/default/projects/0b010c62-f8dd-4ffe-8878-2d3806434323/6818d57f-20ed-4b77-93d5-60640e214757/kiddy-daycare-mvp/kid2565-responsive-wt/docs/evidence/kid2565/shots";
const EXE = process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";

const WIDTHS = [460, 720, 1023];
const OWNER = { email: "founder.owner@staging.kiddy.test", pass: "12345678" };
const SUPER = { email: "founder.superadmin@staging.kiddy.test", pass: "12345678" };

async function login(page, creds) {
  await page.goto(BASE + "/login", { waitUntil: "networkidle" });
  await page.fill('input[name="email"]', creds.email);
  await page.fill('input[name="password"]', creds.pass);
  await page.click('button[type="submit"]');
  await page.waitForURL(u => !String(u).includes("/login"), { timeout: 30000 });
  await page.waitForLoadState("networkidle");
}

async function audit(page, name, width) {
  const m = await page.evaluate(() => {
    const de = document.scrollingElement;
    const overflowers = [];
    for (const el of document.querySelectorAll("*")) {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) continue;
      const cs = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 4 && el.clientWidth > 0 && cs.overflowX !== "visible") {
        overflowers.push("CLIP:" + el.tagName + "." + String(el.className).slice(0, 40));
      }
      if ((cs.overflowX === "auto" || cs.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 4) {
        overflowers.push("SCROLLBOX:" + el.tagName + "." + String(el.className).slice(0, 40));
      }
    }
    return {
      docW: de.scrollWidth, winW: window.innerWidth,
      pageOverflow: de.scrollWidth > de.clientWidth + 2,
      overflowers: [...new Set(overflowers)].slice(0, 12),
    };
  });
  const file = `${OUT}/${name}-${width}.png`;
  await page.screenshot({ path: file, fullPage: true });
  const verdict = m.pageOverflow || m.overflowers.length ? "FAIL" : "OK";
  console.log(`${verdict} ${name} @${width} doc=${m.docW} win=${m.winW} ${m.overflowers.join(" | ")}`);
  return { name, width, ...m, verdict, file };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--no-sandbox"],
    env: { ...process.env, LD_LIBRARY_PATH: "/tmp/pwlibs/root/usr/lib/x86_64-linux-gnu" },
  });
  const results = [];
  const ctx = await browser.newContext({ viewport: { width: 460, height: 900 } });
  const page = await ctx.newPage();
  await login(page, OWNER);
  console.log("after login:", page.url());

  // discover child id + consent id
  await page.goto(BASE + "/portal/children", { waitUntil: "networkidle" });
  const childHref = await page.evaluate(() => {
    const a = document.querySelector('a[href^="/portal/children/"]');
    return a ? new URL(a.href).pathname : null;
  });
  await page.goto(BASE + "/portal/consents", { waitUntil: "networkidle" });
  const consentHref = await page.evaluate(() => {
    const a = document.querySelector('a[href^="/portal/consents/"]');
    return a ? new URL(a.href).pathname : null;
  });
  console.log("child:", childHref, "consent:", consentHref);

  const ownerViews = [
    ["attendance", "/portal/attendance"],
    ["finance", "/portal/finance"],
    ["account-billing", "/portal/account-billing"],
    ["forms", "/portal/forms"],
    ["report-center", "/portal/report-center"],
    ["staff", "/portal/staff"],
    ["staff-hours", "/portal/staff/hours"],
    ["tags", "/portal/tags"],
    ["enhancements", "/portal/enhancements"],
    ["audit", "/portal/audit"],
  ];
  if (childHref) ownerViews.push(["child-profile", childHref], ["child-billing", childHref + "/billing"]);
  if (consentHref) ownerViews.push(["consent-detail", consentHref]);

  for (const [name, path] of ownerViews) {
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      results.push(await audit(page, name, w));
    }
  }

  // superadmin views (fresh context so the owner session doesn't block login)
  const sctx = await browser.newContext({ viewport: { width: 460, height: 900 } });
  const spage = await sctx.newPage();
  await login(spage, SUPER);
  console.log("superadmin at:", spage.url());
  const superViews = [
    ["platform", "/platform"],
    ["platform-pricing", "/platform/pricing"],
  ];
  for (const [name, path] of superViews) {
    for (const w of [460, 1023]) {
      await spage.setViewportSize({ width: w, height: 900 });
      await spage.goto(BASE + path, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      results.push(await audit(spage, name, w));
    }
  }
  // daycare invoices + bulk upload settings
  const invHref = await spage.evaluate(() => {
    const a = document.querySelector('a[href*="/settings/invoices"], a[href*="/billing"]');
    return a ? new URL(a.href).pathname : null;
  });
  console.log("daycare settings link:", invHref);
  if (invHref) {
    const settingsBase = invHref.replace(/\/(billing|invoices)$/, "/settings");
    for (const [name, path] of [["platform-invoices", settingsBase + "/invoices"], ["platform-bulk", settingsBase]]) {
      for (const w of [460, 1023]) {
        await spage.setViewportSize({ width: w, height: 900 });
        await spage.goto(BASE + path, { waitUntil: "networkidle" });
        await page.waitForTimeout(400);
        results.push(await audit(spage, name, w));
      }
    }
  }

  fs.writeFileSync(OUT + "/../results.json", JSON.stringify(results, null, 2));
  const fails = results.filter(r => r.verdict === "FAIL");
  console.log(`\nTOTAL ${results.length}, FAIL ${fails.length}`);
  await ctx.close(); await sctx.close(); await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
