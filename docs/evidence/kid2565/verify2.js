const { chromium } = require("playwright-core");
const BASE = "https://staging.kiddyapp.net";
const OUT = "/paperclip/instances/default/projects/0b010c62-f8dd-4ffe-8878-2d3806434323/6818d57f-20ed-4b77-93d5-60640e214757/kiddy-daycare-mvp/kid2565-responsive-wt/docs/evidence/kid2565/shots";
const EXE = process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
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
    return { docW: de.scrollWidth, winW: window.innerWidth, overflowers: [...new Set(overflowers)].slice(0, 12) };
  });
  const file = `${OUT}/${name}-${width}.png`;
  await page.screenshot({ path: file, fullPage: true });
  const verdict = m.docW > m.winW + 2 || m.overflowers.length ? "FAIL" : "OK";
  console.log(`${verdict} ${name} @${width} doc=${m.docW} win=${m.winW} ${m.overflowers.join(" | ")}`);
  return { name, width, ...m, verdict, file };
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ["--no-sandbox"], env: { ...process.env, LD_LIBRARY_PATH: "/tmp/pwlibs/root/usr/lib/x86_64-linux-gnu" } });
  const ctx = await browser.newContext({ viewport: { width: 460, height: 900 } });
  const page = await ctx.newPage();
  await login(page, SUPER);
  console.log("at:", page.url());

  // find a daycare id from the platform list
  await page.goto(BASE + "/platform", { waitUntil: "networkidle" });
  const daycareHref = await page.evaluate(() => {
    const a = document.querySelector('a[href*="/platform/daycares/"]');
    return a ? new URL(a.href).pathname : null;
  });
  console.log("daycare href:", daycareHref);

  const childCtx = await browser.newContext({ viewport: { width: 460, height: 900 } });
  const cpage = await childCtx.newPage();
  await login(cpage, { email: "founder.owner@staging.kiddy.test", pass: "12345678" });
  await cpage.goto(BASE + "/portal/children/mwmgz47k-k1b15bbk", { waitUntil: "networkidle" });
  await cpage.waitForTimeout(400);
  await audit(cpage, "child-profile", 460);
  await childCtx.close();

  if (daycareHref) {
    const targets = [["platform-invoices", daycareHref + "/settings/invoices"], ["platform-bulk", daycareHref + "/settings"]];
    for (const [name, path] of targets) {
      for (const w of [460, 1023]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(BASE + path, { waitUntil: "networkidle" });
        await page.waitForTimeout(400);
        await audit(page, name, w);
      }
    }
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
