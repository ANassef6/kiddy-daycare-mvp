const { chromium } = require("/app/node_modules/@playwright/test");
const fs = require("fs");
const path = require("path");

const OUT = process.argv[2] || path.join(process.cwd(), "docs/evidence/kid2599");
const email = process.env.OPERATOR_EMAIL;
const password = process.env.OPERATOR_PASSWORD;
if (!email || !password) throw new Error("OPERATOR_EMAIL and OPERATOR_PASSWORD are required");

const results = [];
const consoleErrors = [];
const record = (id, ok, detail) => {
  results.push({ id, ok, detail });
  console.error(`${ok ? "PASS" : "FAIL"} ${id}: ${detail}`);
};

const redact = async (page) => {
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const hits = [];
    while (walker.nextNode()) {
      const t = walker.currentNode;
      const txt = t.textContent ?? "";
      if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(txt)) hits.push(t);
    }
    for (const t of hits) t.textContent = (t.textContent ?? "").replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[operator email]");
  });
};

(async () => {
  const browser = await chromium.launch({
    executablePath: "/paperclip/.agent-browser/browsers/chrome-159.0.8154.59/chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 160)); });
  page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 160)));

  // P1: staging login
  await page.goto("https://staging.kiddyapp.net/login", { waitUntil: "networkidle", timeout: 60000 });
  record("P1-staging-login", page.url().startsWith("https://staging.kiddyapp.net/login"), page.url());

  // P2: operator sign-in lands on /platform
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await Promise.all([
    page.waitForURL("**/platform", { timeout: 60000 }),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForLoadState("networkidle");
  const platformUrl = page.url();
  const pu = new URL(platformUrl);
  record("P2-lands-on-platform", pu.host === "staging.kiddyapp.net" && pu.pathname === "/platform", platformUrl);

  // P3: row primary = Enter as admin, secondary = Public site
  await page.waitForSelector("table", { timeout: 30000 });
  const row = page.locator("tr", { hasText: "Sunshine Daycare" }).first();
  const enterBtn = row.locator('button.btn.btn-primary:has-text("Enter as admin")');
  const publicLink = row.locator('a:has-text("Public site")');
  const oldOpen = row.locator('a:has-text("Open daycare")');
  const enterCount = await enterBtn.count();
  const publicCount = await publicLink.count();
  const oldOpenCount = await oldOpen.count();
  const publicHref = publicCount ? await publicLink.getAttribute("href") : null;
  const publicTarget = publicCount ? await publicLink.getAttribute("target") : null;
  const orderOk = await row.evaluate((tr) => {
    const button = [...tr.querySelectorAll("button")].find((b) => (b.textContent || "").includes("Enter as admin"));
    const link = [...tr.querySelectorAll("a")].find((a) => (a.textContent || "").includes("Public site"));
    if (!button || !link) return false;
    return Boolean(button.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  record(
    "P3-row-primary-secondary",
    enterCount === 1 && publicCount === 1 && oldOpenCount === 0 && publicHref === "https://sunshine.kiddyapp.net" && publicTarget === "_blank" && orderOk,
    `enter(btn-primary)=${enterCount} publicSite=${publicCount} href=${publicHref} target=${publicTarget} oldOpenDaycare=${oldOpenCount} primaryBeforeSecondary=${orderOk}`
  );
  await redact(page);
  await page.screenshot({ path: path.join(OUT, "platform-row-primary-enter.png"), fullPage: true });

  // P4: primary click lands in the daycare's portal on its own host
  await Promise.all([
    page.waitForURL("**/portal/dashboard", { timeout: 60000 }),
    enterBtn.click(),
  ]);
  await page.waitForLoadState("networkidle");
  const finalUrl = page.url();
  const fu = new URL(finalUrl);
  record(
    "P4-enter-lands-tenant-dashboard",
    fu.host === "sunshine.kiddyapp.net" && fu.pathname === "/portal/dashboard",
    finalUrl
  );

  // P5: operator banner + Exit
  const banner = page.locator('[data-testid="operator-view-banner"]');
  await banner.waitFor({ timeout: 30000 });
  const bannerText = ((await banner.textContent()) ?? "").replace(/\s+/g, " ").trim();
  const exitCount = await banner.locator('button:has-text("Exit")').count();
  record(
    "P5-operator-banner",
    /Viewing .*Sunshine Daycare.* as platform operator/i.test(bannerText) && exitCount === 1,
    `banner="${bannerText}" exit=${exitCount}`
  );
  await redact(page);
  await page.screenshot({ path: path.join(OUT, "enter-as-admin-dashboard-banner.png"), fullPage: true });

  // Return to /platform for the secondary-link check. Clear the tenant host's
  // view cookie so the public link is exercised like a fresh visitor (note:
  // staging's apex is the production apex domain, so we do not click Exit
  // here — that would redirect to https://kiddyapp.net/platform).
  await ctx.clearCookies({ domain: "sunshine.kiddyapp.net" });
  await page.goto("https://staging.kiddyapp.net/platform", { waitUntil: "networkidle", timeout: 60000 });
  if (new URL(page.url()).pathname === "/login") {
    await page.fill('input[name="email"]', email);
    await page.fill('input[name="password"]', password);
    await Promise.all([
      page.waitForURL("**/platform", { timeout: 60000 }),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForLoadState("networkidle");
  }
  record(
    "P6-back-on-platform",
    new URL(page.url()).host === "staging.kiddyapp.net" && new URL(page.url()).pathname === "/platform",
    page.url()
  );

  // P7: secondary Public site link opens the public site in a new tab
  const row2 = page.locator("tr", { hasText: "Sunshine Daycare" }).first();
  const publicLink2 = row2.locator('a:has-text("Public site")');
  const [popup] = await Promise.all([
    ctx.waitForEvent("page", { timeout: 30000 }),
    publicLink2.click(),
  ]);
  await popup.waitForLoadState("networkidle");
  const publicUrl = popup.url();
  const publicTitle = await popup.title();
  const sunBrand = await popup.locator('img[alt="Sunshine Daycare brand image"]').count();
  const pub = new URL(publicUrl);
  record(
    "P7-public-site-secondary-opens",
    pub.host === "sunshine.kiddyapp.net" && pub.pathname === "/" && sunBrand > 0,
    `url=${publicUrl} title="${publicTitle}" sunshineBrand=${sunBrand}`
  );
  await popup.screenshot({ path: path.join(OUT, "public-site-secondary.png"), fullPage: true });
  await popup.close();

  await browser.close();
  const report = {
    stamp: new Date().toISOString(),
    head: "a9538f8",
    deploy: "294644b5-0734-4a8a-ae8f-61fbb24fec34",
    url: platformUrl,
    finalUrl,
    bannerText,
    results,
    consoleErrors,
  };
  fs.writeFileSync(path.join(OUT, "staging-verification.json"), JSON.stringify(report, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, checks: results.length, failed, finalUrl, bannerText }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(2);
});
