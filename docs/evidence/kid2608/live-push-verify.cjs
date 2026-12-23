const { chromium } = require("/app/node_modules/@playwright/test");
const fs = require("node:fs");
const exe = "/paperclip/.agent-browser/browsers/chrome-159.0.8154.59/chrome";
const BASE = "https://staging.kiddyapp.net";
const ts = Date.now();
const results = [];
const rec = (id, ok, detail) => { results.push({ id, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${detail}`); };
async function login(page, email) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', "12345678");
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
}
async function shownList(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (!reg) return [];
    const ns = await reg.getNotifications();
    return ns.map((n) => ({ title: n.title, body: n.body, tag: n.tag, url: n.data?.url ?? null }));
  });
}
async function waitShown(page, pred, ms = 40000) {
  const end = Date.now() + ms;
  let last = [];
  while (Date.now() < end) {
    last = await shownList(page);
    if (pred(last)) return last;
    await page.waitForTimeout(1000);
  }
  return last;
}
(async () => {
  const consentTitle = `KID-2608 live consent ${ts}`;
  const activityTitle = `KID-2608 live activity ${ts}`;
  const observationText = `KID-2608 live observation ${ts} — Layla counted to ten.`;
  const parentCtx = await chromium.launchPersistentContext(`/tmp/kid2608-live-parent-${ts}`, {
    headless: true, executablePath: exe, args: ["--no-sandbox"], viewport: { width: 1280, height: 900 },
  });
  await parentCtx.grantPermissions(["notifications"], { origin: BASE });
  const parent = await parentCtx.newPage();
  const pushReqs = [];
  parent.on("request", (r) => { if (r.url().includes("/api/push/")) pushReqs.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await login(parent, "founder.parent@staging.kiddy.test");
  await parent.goto(`${BASE}/child/settings`, { waitUntil: "networkidle" });
  await parent.waitForTimeout(800);
  const rows = await parent.locator("table tbody tr").evaluateAll((trs) => trs.map((tr) => tr.innerText.replace(/\s+/g, " ").trim()));
  rec("settings-rows", ["Consents", "Activities", "Observations"].every((x) => rows.includes(x)), JSON.stringify(rows));
  const card = parent.locator('[data-testid="push-notifications-card"]');
  await parent.getByRole("button", { name: /Enable push notifications|Turn off/i }).click();
  let subscribed = false;
  for (let i = 0; i < 20; i++) {
    await parent.waitForTimeout(2000);
    const txt = (await card.innerText()).replace(/\s+/g, " ");
    if (txt.includes("on for this device")) { subscribed = true; break; }
    if (/Registration failed|not support|blocked|not set up/i.test(txt)) break;
  }
  const subInfo = await parent.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    return { reg: !!reg, endpoint: sub?.endpoint ?? "" };
  });
  rec("push-subscribed", subscribed && subInfo.endpoint.startsWith("https://"), `endpoint=${subInfo.endpoint.slice(0, 48)}... reqs=${pushReqs.join(",")}`);
  await parent.screenshot({ path: `/tmp/kid2608-settings-subscribed-${ts}.png`, fullPage: true });

  // Owner creates consent first, isolates its push.
  const ownerBrowser = await chromium.launch({ headless: true, executablePath: exe, args: ["--no-sandbox"] });
  const ownerCtx = await ownerBrowser.newContext({ viewport: { width: 1280, height: 900 } });
  const owner = await ownerCtx.newPage();
  await login(owner, "founder.owner@staging.kiddy.test");
  await owner.goto(`${BASE}/portal/consents`, { waitUntil: "networkidle" });
  const cform = owner.locator('form:has(input[name="title"])').first();
  await cform.locator('input[name="title"]').fill(consentTitle);
  await cform.locator('textarea[name="body"]').fill("KID-2608 live push verification consent.");
  await cform.locator('button[type="submit"]').click();
  await owner.waitForLoadState("networkidle");
  await owner.waitForTimeout(1500);
  rec("create-consent", true, consentTitle);
  const afterConsent = await waitShown(parent, (list) =>
    list.some((n) => String(n.title).startsWith("New consent request for") && String(n.body).includes(consentTitle)), 45000);
  rec("push-consent", afterConsent.some((n) => String(n.title).startsWith("New consent request for") && String(n.body).includes(consentTitle)), JSON.stringify(afterConsent.filter((n) => String(n.title).startsWith("New consent request") && String(n.body).includes(consentTitle))));

  // Activity.
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await owner.goto(`${BASE}/portal/learning/activities`, { waitUntil: "networkidle" });
  const aform = owner.locator('form:has(input[name="eventDate"])').first();
  await aform.locator('input[name="title"]').fill(activityTitle);
  await aform.locator('input[name="eventDate"]').fill(tomorrow);
  await aform.locator('input[name="location"]').fill("Staging Yard");
  await aform.locator('textarea[name="description"]').fill("KID-2608 live push verification activity.");
  await aform.locator('button[type="submit"]').click();
  await owner.waitForLoadState("networkidle");
  await owner.waitForTimeout(1500);
  rec("create-activity", true, activityTitle);
  const afterActivity = await waitShown(parent, (list) => list.some((n) => String(n.title).includes(activityTitle)), 45000);
  rec("push-activity", afterActivity.some((n) => String(n.title).includes(activityTitle)), JSON.stringify(afterActivity.filter((n) => String(n.title).includes(activityTitle))));

  // Observation (Layla).
  await owner.goto(`${BASE}/portal/learning`, { waitUntil: "networkidle" });
  await owner.getByRole("button", { name: /New observation/i }).first().click();
  const obsForm = owner.locator('form:has(textarea[name="observation"])').first();
  await obsForm.waitFor({ state: "visible", timeout: 15000 });
  const sel = obsForm.locator('select[name="childId"]');
  const opts = await sel.locator("option").evaluateAll((os) => os.map((o) => ({ value: o.value, text: o.textContent || "" })));
  const layla = opts.find((o) => /Layla/i.test(o.text)) || opts[0];
  await sel.selectOption(layla.value);
  await obsForm.locator('textarea[name="observation"]').fill(observationText);
  await obsForm.locator('button[type="submit"]').click();
  await owner.waitForLoadState("networkidle");
  await owner.waitForTimeout(1500);
  rec("create-observation", true, `${observationText} for ${layla.text.trim()}`);
  const afterObs = await waitShown(parent, (list) => list.some((n) => String(n.title).startsWith("New observation for") && String(n.body).includes(observationText)), 45000);
  rec("push-observation", afterObs.some((n) => String(n.title).startsWith("New observation for") && String(n.body).includes(observationText)), JSON.stringify(afterObs.filter((n) => String(n.title).startsWith("New observation for") && String(n.body).includes(observationText))));

  // Parent in-app notification center check.
  await parent.goto(`${BASE}/child/notifications`, { waitUntil: "networkidle" });
  await parent.waitForTimeout(1200);
  const notifText = (await parent.locator("body").innerText()).replace(/\s+/g, " ");
  rec("inapp-consent", notifText.includes(`New consent request for ${layla.text.trim()}`) && notifText.includes(consentTitle), consentTitle);
  rec("inapp-activity", notifText.includes(`New activity: ${activityTitle}`), activityTitle);
  rec("inapp-observation", notifText.includes(`New observation for ${layla.text.trim()}`) && notifText.includes(observationText), observationText);
  await parent.screenshot({ path: `/tmp/kid2608-parent-notifications-${ts}.png`, fullPage: true });
  const allShown = await shownList(parent);
  console.log("ALL SHOWN:", JSON.stringify(allShown.filter((n) => /KID-2608/.test(JSON.stringify(n))), null, 2));

  // Cleanup this run's real push subscription.
  if (subInfo.endpoint) {
    const del = await parent.evaluate(async (endpoint) => {
      const r = await fetch("/api/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint }) });
      return { status: r.status, body: await r.text() };
    }, subInfo.endpoint);
    rec("push-unsubscribed", del.status === 200, JSON.stringify(del));
    await parent.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const s = await reg?.pushManager.getSubscription();
      if (s) await s.unsubscribe();
    });
  }
  await ownerCtx.close();
  await ownerBrowser.close();
  await parentCtx.close();
  const out = { stamp: new Date().toISOString(), url: BASE, consentTitle, activityTitle, observationText, childName: layla.text.trim(), results, allShown };
  fs.writeFileSync(`/tmp/kid2608-live-push-${ts}.json`, JSON.stringify(out, null, 2));
  console.log("RESULT_FILE", `/tmp/kid2608-live-push-${ts}.json`);
  const failed = results.filter((r) => !r.ok);
  console.log(`SUMMARY ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(2);
})().catch((e) => { console.error("SCRIPT ERROR", e); process.exit(1); });
