// End-to-end tests against the real Workers runtime (wrangler dev, fully local).
// The remote-only Workers AI binding is removed for the test config; everything else is identical.
// Usage: npm run build:preview && npm run test:e2e   (screenshots → test-results/)
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { chromium, devices } from "playwright";

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const PORT = 8788;
const BASE = `http://127.0.0.1:${PORT}`;
// Windows needs a shell to run npx (npx.cmd); Linux CI runs it directly, as before.
const WIN = process.platform === "win32";
const NPX = "npx";
const OUT = "test-results";
mkdirSync(OUT, { recursive: true });

const cfg = JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, ""));
delete cfg.ai;
// E2E runs against the preview build (npm run build:preview). Student e-mails go to a local loopback sink
// (honoured only with APP_ENV=e2e — see worker/students/handler.ts); nothing is sent to Resend.
const MAIL_PORT = 8799;
cfg.vars = { ...cfg.vars, CONTENT_MODE: "preview", APP_ENV: "e2e", MAIL_API_URL: `http://127.0.0.1:${MAIL_PORT}/emails`, REGADRIVE_RESEND_API_KEY: "re_e2e_local_only" };
delete cfg.$schema;
writeFileSync(".wrangler-e2e.json", JSON.stringify(cfg, null, 2));

const outbox = [];
const mailSink = createServer((req, res) => {
  let b = "";
  req.on("data", (d) => (b += d));
  req.on("end", () => { try { outbox.push(JSON.parse(b)); } catch { /* ignore */ } res.writeHead(200, { "content-type": "application/json" }).end('{"id":"e2e"}'); });
}).listen(MAIL_PORT, "127.0.0.1");
const codeFor = (to) => /(\d{6})/.exec([...outbox].reverse().find((m) => m.to?.[0] === to)?.text ?? "")?.[1] ?? "";
// Fresh local student database with the reviewed migrations (local only — never touches Cloudflare).
rmSync(".wrangler/state", { recursive: true, force: true });
execFileSync(NPX, ["wrangler", "d1", "migrations", "apply", "regadrive-students", "--local", "-c", ".wrangler-e2e.json"], { stdio: "inherit", shell: WIN, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } });

const dev = spawn(NPX, ["wrangler", "dev", "-c", ".wrangler-e2e.json", "--port", String(PORT), "--ip", "127.0.0.1", "--show-interactive-dev-session=false"], { stdio: ["ignore", "pipe", "pipe"], shell: WIN, env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
let devLog = "";
dev.stdout.on("data", (d) => (devLog += d));
dev.stderr.on("data", (d) => (devLog += d));

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`wrangler dev did not start\n${devLog}`);
}

const results = [];
// E2E_ONLY=<text> runs only the tests whose name contains <text> (local debugging; CI runs everything).
const ONLY = process.env.E2E_ONLY ?? "";
async function test(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name} (${Date.now() - t}ms)`); }
  catch (e) { results.push({ name, ok: false }); console.log(`FAIL ${name}\n  ${e?.stack ?? e}`); }
}

async function axe(page, label) {
  await page.addScriptTag({ content: AXE });
  const r = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, target: v.nodes[0]?.target })));
  assert.deepEqual(r, [], `axe violations on ${label}: ${JSON.stringify(r, null, 1)}`);
}

let browser;
try {
  await waitUp();
  browser = await chromium.launch();
  // New users must choose their licence country first (src/app/CountrySelection.tsx). Every test context
  // chooses Germany once, exactly as a learner does; the choice persists in that context's IndexedDB.
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => {
    const ctx = await newContext(opts);
    const p = await ctx.newPage();
    await p.goto(BASE);
    await p.locator(".country-card:has([lang=de])").click();
    await p.waitForSelector("[data-testid=home]");
    await p.close();
    return ctx;
  };

  await test("API: health, flags OFF, student auth on separate DB, checkout refused", async () => {
    const h = await (await fetch(`${BASE}/api/health`)).json();
    const info = await (await fetch(`${BASE}/build-info.json`)).json();
    assert.equal(info.contentMode, "preview", "E2E must run against the preview build");
    assert.equal(h.database, "off"); assert.equal(h.payments, "off");
    const f = await (await fetch(`${BASE}/api/flags`)).json();
    for (const k of ["paymentsEnabled", "checkoutEnabled", "livePaymentWebhooksEnabled", "purchaseRequired", "databaseProductionEnabled", "aiPaidFallbackEnabled"]) assert.equal(f[k], false, k);
    assert.equal(f.studentAuthEnabled, true, "student accounts enabled");
    assert.deepEqual(await (await fetch(`${BASE}/api/me`)).json(), { authenticated: false });
    assert.equal((await fetch(`${BASE}/api/auth/login`, { method: "POST" })).status, 403, "state changes need the CSRF header");
    assert.equal((await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { origin: "https://evil.example", "x-rd-request": "1", "content-type": "application/json" }, body: "{}" })).status, 403, "cross-origin refused");
    assert.equal((await fetch(`${BASE}/api/purchase/checkout`, { method: "POST" })).status, 403);
    assert.equal((await fetch(`${BASE}/api/payments/webhook`, { method: "POST", body: "{}" })).status, 403);
    const ai = await fetch(`${BASE}/api/ai/explain`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ questionId: "rd-g-003" }) });
    assert.equal(ai.status, 200, "reviewed explanation is available with no configured free provider");
    const fallback = await ai.json();
    assert.equal(fallback.generated, false);
    assert.ok(fallback.text);
  });

  for (const [name, opts] of [
    ["iphone", devices["iPhone 13"]],
    ["android", devices["Pixel 7"]],
    ["tablet", devices["iPad Mini"]],
    ["desktop", { viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 }],
  ]) {
    await test(`home renders logo, RTL, no overflow, no console errors [${name}]`, async () => {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await page.goto(BASE);
      await page.waitForSelector("[data-testid=home]");
      assert.equal(await page.getAttribute("html", "dir"), "rtl");
      assert.equal(await page.getAttribute("html", "lang"), "ckb");
      const logo = page.locator(".site-banner .brand img");
      await logo.evaluate((img) => img.decode());
      assert.equal(await page.locator('img[src="/brand/regadrive-banner.webp"]').count(), 1, "one home banner");
      const banner = await logo.boundingBox();
      assert.ok(Math.abs(banner.width / banner.height - 3) < 0.01, "banner keeps the original 3:1 ratio");
      if (await page.evaluate(() => innerWidth <= 640)) {
        const header = await page.locator(".topbar").boundingBox();
        const toolbar = await page.locator(".header-tools").first().boundingBox();
        assert.ok(Math.abs(banner.width - header.width) < 1, "banner spans the full mobile width");
        assert.ok(banner.y >= toolbar.y + toolbar.height - 1, "the banner sits directly under the header controls");
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(overflow, 0, "no horizontal overflow");
      // Quick tiles and stat tiles must be equal height (no ragged layout).
      const heights = await page.$$eval(".grid-tiles > .tile", (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      assert.ok(new Set(heights.slice(0, 2)).size === 1 && new Set(heights.slice(2, 4)).size === 1, `tile rows equal height: ${heights}`);
      assert.equal(heights.length, 4, "four quick navigation tiles");
      const stats = await page.$$eval(".compact-stats > .stat", (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      assert.equal(stats.length, 2, "both supplementary statistics remain available");
      assert.equal(new Set(stats).size, 1, `stat tiles equal height: ${stats}`);
      const small = await page.$$eval("a.btn, button.btn, .tab, .chip, .navlink", (els) => els.filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).length);
      assert.equal(small, 0, "touch targets ≥ 44px");
      await page.screenshot({ path: `${OUT}/home-${name}.png`, fullPage: true });
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }

  await test("accessibility (axe WCAG 2.x A/AA) on key pages, RTL and mobile", async () => {
    // bypassCSP only so the axe test script can be injected; the app itself keeps its strict CSP.
    for (const opts of [{ viewport: { width: 1280, height: 900 } }, devices["iPhone 13"]]) {
    const ctx = await browser.newContext({ ...opts, bypassCSP: true });
    const page = await ctx.newPage();
    for (const path of ["/", "/practice", "/exam", "/signs", "/sign-quiz", "/learn/l-priority", "/vocabulary", "/settings", "/access", "/account", "/services"]) {
      await page.goto(BASE + path);
      await page.waitForSelector("main#main > div:not([aria-busy])");
      await axe(page, path);
    }
    await ctx.close();
    }
  });

  await test("bilingual question: Kurdish RTL first, German LTR below; multi-answer checkboxes; feedback; no duplicate scoring", async () => {
    const ctx = await browser.newContext(devices["iPhone 13"]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/practice?topic=priority`);
    const card = page.locator("[data-testid=question-card]").first();
    await card.waitFor();
    const order = await card.locator("legend .bi > span").evaluateAll((els) => els.map((e) => [e.getAttribute("lang"), e.getAttribute("dir")]));
    assert.deepEqual(order, [["ckb", "rtl"], ["de", "ltr"]]);
    // rd-g-003: single correct answer "a"
    assert.equal(await card.getAttribute("data-qid"), "rd-g-003");
    assert.ok(await page.locator("[data-testid=check]").isDisabled(), "cannot check without a selection");
    assert.equal(await page.locator("[data-testid=feedback]").count(), 0, "answer not disclosed before checking");
    await page.locator("[data-testid=option-a] input").check();
    await page.locator("[data-testid=check]").click();
    await page.locator("[data-testid=feedback].ok").waitFor();
    assert.ok(await page.locator("[data-testid=option-b] input").isDisabled(), "options locked after checking");
    await page.locator("[data-testid=next]").click();
    // rd-g-004: two correct answers a+b; choosing only a must be wrong
    assert.equal(await page.locator("[data-testid=question-card]").getAttribute("data-qid"), "rd-g-004");
    await page.locator("[data-testid=option-a] input").check();
    await page.locator("[data-testid=check]").click();
    await page.locator("[data-testid=feedback].bad").waitFor();
    const stored = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("progress"); g.onsuccess = () => res(g.result); }; }));
    assert.equal(stored.questions["rd-g-003"].attempts, 1);
    assert.equal(stored.questions["rd-g-004"].attempts, 1);
    assert.equal(stored.questions["rd-g-004"].lastCorrect, false);
    await page.screenshot({ path: `${OUT}/practice-iphone.png`, fullPage: true });
    // Progress survives a reload.
    await page.reload();
    await page.goto(`${BASE}/practice?status=incorrect`);
    await page.locator("[data-testid=question-card][data-qid=rd-g-004]").waitFor();
    await ctx.close();
  });

  await test("sign quiz: German LTR line with Sorani RTL below, answer feedback, a 10-question round ends with a score [iPhone]", async () => {
    const ctx = await browser.newContext(devices["iPhone 13"]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/sign-quiz`);
    const card = page.locator("[data-testid=sq-card]");
    await card.waitFor();
    const order = await card.locator("legend .bi > span").evaluateAll((els) => els.map((e) => [e.getAttribute("lang"), e.getAttribute("dir")]));
    assert.deepEqual(order, [["de", "ltr"], ["ckb", "rtl"]], "quiz shows German first, Sorani below");
    assert.equal(await card.locator("svg.q-sign").count(), 1, "the sign is shown");
    for (let i = 0; i < 10; i++) {
      await page.locator("[data-testid=sq-card]").waitFor();
      assert.equal(await page.locator("[data-testid=sq-option-a], [data-testid=sq-option-b], [data-testid=sq-option-c]").count(), 3);
      assert.ok(await page.locator("[data-testid=sq-check]").isDisabled(), "cannot check without a choice");
      await page.locator("[data-testid=sq-option-b]").click();
      await page.locator("[data-testid=sq-check]").click();
      await page.locator("[data-testid=sq-feedback]").waitFor();
      assert.equal(await page.locator("[data-testid=sq-correct]").count(), 1, "exactly one right answer is marked");
      await page.locator("[data-testid=sq-next]").click();
    }
    await page.locator("[data-testid=sq-result]").waitFor();
    assert.match(await page.locator("[data-testid=sq-result] .num").first().innerText(), /^\d+ \/ 10$/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal overflow");
    assert.equal(await page.locator("[data-testid=error-boundary]").count(), 0);
    await page.locator("[data-testid=sq-again]").click();
    await page.locator("[data-testid=sq-card]").waitFor();
    await ctx.close();
  });

  await test("search by Kurdish and German", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/practice`);
    await page.locator("[data-testid=practice-filter-toggle]").click();
    await page.fill("[data-testid=search]", "Rettungsgasse");
    await page.locator("[data-testid=question-card][data-qid=rd-g-020]").waitFor();
    await page.fill("[data-testid=search]", "پشتێنی سەلامەتی");
    await page.locator("[data-testid=question-card][data-qid=rd-g-021]").waitFor();
    await ctx.close();
  });

  await test("mock exam: 30 questions, no answer disclosure, scored once, labelled as simulation", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/exam`);
    await page.click("[data-testid=exam-start]");
    for (let i = 0; i < 29; i++) {
      assert.equal(await page.locator("[data-testid=feedback]").count(), 0);
      await page.locator("[data-testid=option-a] input").check();
      await page.click("[data-testid=exam-next]");
    }
    await page.locator("[data-testid=option-a] input").check();
    await page.click("[data-testid=exam-submit]");
    await page.locator("[data-testid=exam-result]").waitFor();
    const text = await page.textContent("[data-testid=exam-result]");
    assert.ok(text.includes("keine amtliche Prüfung"));
    await page.screenshot({ path: `${OUT}/exam-result-desktop.png`, fullPage: false });
    await ctx.close();
  });

  const stored = (page, key) => page.evaluate((k) => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get(k); g.onsuccess = () => res(g.result ?? null); }; }), key);
  const noOverflow = async (page, what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `no horizontal overflow: ${what}`);

  await test("question interaction: title, square checkboxes, change selection, green/red after checking, error points, back/next/jump, modes [iPhone]", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/practice?topic=priority`);
    const card = page.locator("[data-testid=question-card]");
    await card.waitFor();
    assert.equal(await card.getAttribute("data-qid"), "rd-g-003");
    // The question text comes first, the answers below it.
    const y = async (sel) => (await page.locator(sel).first().boundingBox()).y;
    assert.ok(await y("legend.q-prompt") < await y("[data-testid=option-a]"), "question title above the answers");
    // Square checkbox, large enough to tap, empty before selection.
    const box = await page.locator("[data-testid=option-a] input").evaluate((e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return { w: r.width, h: r.height, radius: parseFloat(c.borderTopLeftRadius), tick: getComputedStyle(e, "::after").transform }; });
    assert.equal(box.w, box.h, "checkbox is square");
    assert.ok(box.w >= 24 && box.radius <= 8, `checkbox is a clear square: ${JSON.stringify(box)}`);
    const optionHeight = (await page.locator("[data-testid=option-a]").boundingBox()).height;
    assert.ok(optionHeight >= 44, "the whole answer row is a touch target");
    // Tapping the answer text selects it; several can be selected and changed again before handing in.
    await page.locator("[data-testid=option-a] .bi").first().tap();
    await page.locator("[data-testid=option-b] input").check();
    assert.ok(await page.locator("[data-testid=option-a] input").isChecked() && await page.locator("[data-testid=option-b] input").isChecked(), "multiple selection");
    const tick = await page.locator("[data-testid=option-a] input").evaluate((e) => new Promise((res) => setTimeout(() => res(getComputedStyle(e, "::after").transform), 400)));
    assert.notEqual(tick, box.tick, "a tick is drawn inside the selected checkbox");
    await page.locator("[data-testid=option-b] input").uncheck();
    assert.equal(await page.locator("[data-testid=option-b] input").isChecked(), false, "selection can be changed");
    assert.equal(await page.locator("[data-testid=tag-correct], [data-testid=tag-wrong], [data-testid=feedback]").count(), 0, "nothing revealed before checking");
    await page.locator("[data-testid=check]").click();
    await page.locator("[data-testid=feedback].ok").waitFor();
    assert.equal(await page.locator("[data-testid=option-a] [data-testid=tag-correct]").count(), 1, "correct answer labelled in words");
    assert.equal(await page.locator("[data-testid=error-points]").count(), 0, "no error points for a correct answer");
    await page.locator("[data-testid=next]").click();
    // rd-g-004 has two correct answers: one right and one wrong selection must be shown green and red.
    assert.equal(await card.getAttribute("data-qid"), "rd-g-004");
    await page.locator("[data-testid=option-a] input").check();
    await page.locator("[data-testid=option-c] input").check();
    await page.locator("[data-testid=check]").click();
    await page.locator("[data-testid=feedback].bad").waitFor();
    assert.equal(await page.locator("[data-testid=tag-correct]").count(), 2, "both correct answers shown");
    assert.equal(await page.locator("[data-testid=option-c] [data-testid=tag-wrong]").count(), 1, "wrong selection shown");
    assert.ok(await page.locator("[data-testid=option-c]").evaluate((e) => e.classList.contains("is-wrong")) && await page.locator("[data-testid=option-b]").evaluate((e) => e.classList.contains("is-correct")));
    assert.match(await page.textContent("[data-testid=error-points]"), /4/, "error points of the question are shown");
    await axe(page, "practice answer revealed (iPhone)");
    await noOverflow(page, "revealed question");
    await page.screenshot({ path: `${OUT}/question-revealed-iphone.png`, fullPage: true });
    // Going back shows the checked question again, not an empty one, and does not score it twice.
    await page.locator("[data-testid=practice-prev]").click();
    assert.equal(await card.getAttribute("data-qid"), "rd-g-003");
    await page.locator("[data-testid=feedback].ok").waitFor();
    assert.ok(await page.locator("[data-testid=option-a] input").isChecked());
    assert.equal((await stored(page, "progress")).questions["rd-g-003"].attempts, 1);
    // Jump to a question number.
    await page.fill("[data-testid=jump]", "3");
    await page.press("[data-testid=jump]", "Enter");
    assert.equal(await page.textContent(".question-counter"), "3 / " + (await page.textContent(".question-counter")).split("/ ")[1]);
    // Bookmark, then the learning modes: bookmarked, incorrect, unanswered, all.
    await page.locator(".q-meta .chip").click();
    const third = await card.getAttribute("data-qid");
    await page.locator("[data-testid=mode-bookmarks]").click();
    assert.equal(await card.getAttribute("data-qid"), third, "bookmarked mode shows the saved question");
    assert.match(await page.textContent("[data-testid=mode-bookmarks]"), /\(1\)/);
    await page.locator("[data-testid=mode-incorrect]").click();
    assert.equal(await card.getAttribute("data-qid"), "rd-g-004", "incorrect mode shows the mistake");
    await page.locator("[data-testid=mode-unanswered]").click();
    const total = Number(/\((\d+)\)/.exec(await page.textContent("[data-testid=mode-all]"))[1]);
    assert.match(await page.textContent("[data-testid=mode-unanswered]"), new RegExp(`\\(${total - 2}\\)`), "unanswered = all minus the two answered");
    assert.ok(!["rd-g-003", "rd-g-004"].includes(await card.getAttribute("data-qid")));
    // The position is kept across a reload.
    await page.locator("[data-testid=mode-all]").click();
    await page.locator("[data-testid=practice-skip]").click();
    await page.locator("[data-testid=practice-skip]").click();
    const here = await card.getAttribute("data-qid");
    await page.waitForFunction(async (id) => await new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("practice-resume"); g.onsuccess = () => res(g.result?.questionId === id); }; }), here);
    await page.goto(`${BASE}/practice`);
    await page.locator(`[data-testid=question-card][data-qid=${here}]`).waitFor();
    await ctx.close();
  });

  await test("exam: timer, question overview, flag, answers survive a reload, unanswered warning, full review [desktop + iPhone + iPad]", async () => {
    for (const [name, opts] of [["desktop", { viewport: { width: 1280, height: 900 } }], ["iphone", devices["iPhone 13"]], ["ipad", devices["iPad (gen 7)"]]]) {
      const ctx = await browser.newContext({ ...opts, bypassCSP: true });
      const page = await ctx.newPage();
      await page.goto(`${BASE}/exam`);
      await page.click("[data-testid=exam-start]");
      await page.locator("[data-testid=exam-running]").waitFor();
      assert.equal(await page.locator("[data-testid=exam-timer]").getAttribute("data-timed"), "false", "no time limit unless the learner asks for one");
      assert.match(await page.textContent("[data-testid=exam-timer]"), /^00:0\d$/, "time used is shown");
      assert.equal(await page.locator("[data-testid=question-nav] button").count(), 30, "30 questions in the overview");
      const first = await page.locator("[data-testid=question-card]").getAttribute("data-qid");
      await page.locator("[data-testid=option-a] input").check();
      await page.locator("[data-testid=option-b] input").check();
      await page.click("[data-testid=exam-flag]");
      assert.equal(await page.textContent("[data-testid=exam-answered]"), "1/30");
      assert.ok(await page.locator("[data-testid=nav-1]").evaluate((e) => e.classList.contains("is-answered") && e.classList.contains("is-flagged")));
      await page.click("[data-testid=nav-5]");
      assert.equal(await page.locator("[data-testid=nav-5]").getAttribute("aria-current"), "step");
      assert.equal(await page.locator("[data-testid=feedback], [data-testid=tag-correct]").count(), 0, "no answer disclosed during the exam");
      await axe(page, `exam running (${name})`);
      await noOverflow(page, `exam running (${name})`);
      const small = await page.$$eval("[data-testid=question-nav] button", (els) => els.filter((e) => e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44).length);
      assert.equal(small, 0, "overview buttons are touch targets ≥ 44px");
      await page.screenshot({ path: `${OUT}/exam-running-${name}.png`, fullPage: true });
      // Reload in the middle of the exam: nothing is lost.
      await page.waitForFunction(() => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("exam-session"); g.onsuccess = () => res(g.result?.pos === 4); }; }));
      await page.reload();
      await page.locator("[data-testid=exam-paused]").waitFor();
      await page.click("[data-testid=exam-resume]");
      assert.equal(await page.locator("[data-testid=nav-5]").getAttribute("aria-current"), "step", "same question after reload");
      assert.equal(await page.textContent("[data-testid=exam-answered]"), "1/30");
      await page.click("[data-testid=nav-1]");
      assert.equal(await page.locator("[data-testid=question-card]").getAttribute("data-qid"), first, "same exam after reload");
      assert.ok(await page.locator("[data-testid=option-a] input").isChecked() && await page.locator("[data-testid=option-b] input").isChecked(), "answers restored");
      // Handing in with open questions asks first.
      await page.click("[data-testid=exam-to-end]");
      await page.click("[data-testid=exam-submit]");
      assert.match(await page.textContent("[data-testid=exam-confirm]"), /29/);
      assert.equal(await page.locator("[data-testid=exam-result]").count(), 0);
      await page.click("[data-testid=exam-submit]");
      await page.locator("[data-testid=exam-result]").waitFor();
      assert.ok((await page.textContent("[data-testid=exam-result]")).includes("Nicht bestanden"), "29 open questions cannot pass");
      // Review: mistakes first, every question available, correct answers and own answers visible.
      assert.equal(await page.locator("[data-testid=review-wrong]").getAttribute("aria-pressed"), "true");
      assert.ok(await page.locator("[data-testid=tag-correct]").count() >= 1, "correct answers shown in the review");
      assert.ok(await page.locator("[data-testid=question-card] input").first().isDisabled(), "review is read-only");
      await page.click("[data-testid=review-all]");
      assert.equal(await page.locator("[data-testid=question-nav] button").count(), 30);
      assert.equal(await page.locator("[data-testid=question-card]").getAttribute("data-qid"), first);
      assert.ok(await page.locator("[data-testid=option-a] input").isChecked() && await page.locator("[data-testid=option-b] input").isChecked(), "own answers shown in the review");
      await axe(page, `exam review (${name})`);
      await noOverflow(page, `exam review (${name})`);
      await page.screenshot({ path: `${OUT}/exam-review-${name}.png`, fullPage: true });
      // Scored exactly once; the finished session is gone.
      const progress = await stored(page, "progress");
      assert.equal(progress.examHistory.length, 1);
      assert.equal(Object.keys(progress.questions).length, 30);
      assert.ok(Object.values(progress.questions).every((q) => q.attempts === 1));
      assert.equal(await stored(page, "exam-session"), null);
      await page.goto(`${BASE}/progress`);
      assert.equal(await page.locator("[data-testid=readiness]").getAttribute("data-level"), "learning");
      await ctx.close();
    }
  });

  await test("exam: no time limit by default; optional 45-minute practice limit hands in automatically", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.clock.install();
    await page.goto(`${BASE}/exam`);
    // Without the optional limit nothing is ever handed in automatically.
    await page.click("[data-testid=exam-start]");
    await page.clock.fastForward("02:00:00");
    assert.equal(await page.locator("[data-testid=exam-result]").count(), 0, "no automatic hand-in without a limit");
    assert.match(await page.textContent("[data-testid=exam-timer]"), /^120:0\d$/);
    await page.goto(`${BASE}/exam`);
    await page.locator("[data-testid=exam-timed]").check();
    await page.click("[data-testid=exam-start]");
    assert.equal(await page.locator("[data-testid=exam-timer]").getAttribute("data-timed"), "true");
    await page.locator("[data-testid=option-a] input").check();
    await page.clock.fastForward("44:00");
    assert.match(await page.textContent("[data-testid=exam-timer]"), /^0[01]:\d\d$/);
    assert.ok(await page.locator("[data-testid=exam-timer]").evaluate((e) => e.classList.contains("is-low")), "low time is highlighted");
    await page.clock.fastForward("02:00");
    await page.locator("[data-testid=exam-result]").waitFor();
    assert.ok((await page.textContent("[data-testid=exam-result]")).includes("automatisch abgegeben"));
    assert.equal((await stored(page, "progress")).examHistory.length, 1);
    await ctx.close();
  });

  await test("media viewer: image zoom and full screen, video poster, five plays in the exam, broken file fallback (synthetic test pattern only)", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true, serviceWorkers: "block" });
    const page = await ctx.newPage();
    const png = readFileSync("tests/fixtures/media/sample-test-pattern.png");
    const webm = readFileSync("tests/fixtures/media/sample-test-pattern.webm");
    await page.route("**/media/test-image.png", (r) => r.fulfill({ status: 200, contentType: "image/png", body: png }));
    await page.route("**/media/test-video.webm", (r) => r.fulfill({ status: 200, contentType: "video/webm", body: webm }));
    await page.route("**/media/test-poster.png", (r) => r.fulfill({ status: 200, contentType: "image/png", body: png }));
    await page.route("**/media/missing.png", (r) => r.fulfill({ status: 404, body: "" }));
    await page.goto(`${BASE}/practice?topic=priority`);
    await page.locator("[data-testid=question-card]").waitFor();
    // Render the viewer directly through the app's own component via the test hook.
    const ok = await page.evaluate(() => typeof window.__rdMountMedia === "function");
    assert.ok(ok, "test hook available in the preview build");
    await page.evaluate(() => window.__rdMountMedia([
      { kind: "image", key: "media/test-image.png", alt: { ckb: "وێنەی تاقیکردنەوە", de: "Testbild" } },
      { kind: "video", key: "media/test-video.webm", posterKey: "media/test-poster.png", alt: { ckb: "ڤیدیۆی تاقیکردنەوە", de: "Testvideo" } },
      { kind: "image", key: "media/missing.png", alt: { ckb: "نییە", de: "Fehlt" } },
    ], true));
    const host = page.locator("[data-testid=media-test-host]");
    await host.waitFor();
    // Image: loads, zooms in steps, zoom out returns, buttons are touch targets with a label.
    const img = host.locator("[data-testid=media-image] img").first();
    await page.waitForFunction(() => { const i = document.querySelector("[data-testid=media-test-host] [data-testid=media-image] img"); return i && i.complete && i.naturalWidth > 0; });
    const zin = host.locator("[data-testid=media-image] [data-testid=zoom-in]").first();
    assert.ok(await host.locator("[data-testid=media-image] [data-testid=zoom-out]").first().isDisabled(), "cannot zoom out below 100 %");
    await zin.click(); await zin.click();
    assert.equal(await img.getAttribute("data-zoom"), "2");
    await zin.click(); assert.ok(await zin.isDisabled(), "maximum zoom 300 %");
    for (const b of await host.locator(".q-media-tools button").all()) {
      const box = await b.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, "media buttons are touch targets");
      assert.ok((await b.getAttribute("aria-label")).length > 2, "media buttons have a label");
    }
    // Full screen on the image frame.
    await host.locator("[data-testid=media-image] [data-testid=fullscreen]").first().click();
    await page.waitForFunction(() => document.fullscreenElement?.matches("[data-testid=media-image]"));
    await page.evaluate(() => document.exitFullscreen());
    // Video: poster, no autoplay, play limit counted and enforced.
    const v = host.locator("[data-testid=media-video] video");
    assert.equal(await v.getAttribute("preload"), "none");
    assert.ok((await v.getAttribute("poster")).endsWith("/media/test-poster.png"));
    assert.equal(await v.evaluate((e) => e.paused), true, "never autoplays");
    assert.match(await host.locator("[data-testid=plays-left]").textContent(), /5 \/ 5/);
    for (let i = 0; i < 5; i++) {
      await v.evaluate((e) => { e.muted = true; e.currentTime = 0; return e.play(); });
      await page.waitForFunction((n) => document.querySelector("[data-testid=media-test-host] [data-testid=plays-left]")?.textContent?.includes(`${n} / 5`) || (n === 0), 4 - i);
      await v.evaluate((e) => e.pause());
    }
    // The fifth play was allowed to run (it was not interrupted); now starting a sixth is stopped.
    await page.waitForFunction(() => !document.querySelector("[data-testid=media-test-host] video")?.hasAttribute("controls"));
    assert.ok((await host.locator("[data-testid=plays-left]").textContent()).length > 10, "used-up message shown");
    await v.evaluate((e) => e.play().catch(() => undefined));
    await page.waitForTimeout(300);
    assert.equal(await v.evaluate((e) => e.paused), true, "a sixth play is stopped");
    // A missing file shows a readable fallback with the alt text kept for screen readers.
    await host.locator("[data-testid=media-failed]").waitFor();
    assert.equal(await host.locator("[data-testid=media-failed]").getAttribute("aria-label"), "نییە");
    await axe(page, "media viewer");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    await page.screenshot({ path: `${OUT}/media-viewer-iphone.png`, fullPage: true });
    await ctx.close();
  });

  await test("navigation: radio keys in settings, practice filter follows the URL, malformed lesson URL shows not found (fixes from PR #22)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/settings`);
    await page.locator("[data-testid=lang-ckb]").waitFor();
    assert.equal(await page.locator('[role=radiogroup] [data-testid^=lang-][tabindex="0"]').count(), 1, "one Tab stop per radio group");
    await page.locator("[data-testid=lang-ckb]").focus();
    await page.keyboard.press("End");
    assert.equal(await page.getAttribute("html", "lang"), "de", "End selects the last language");
    await page.keyboard.press("Home");
    assert.equal(await page.getAttribute("html", "lang"), "ckb", "Home selects the first language");
    // A practice topic in the URL, then the plain Practice link: the filter must follow the URL.
    await page.goto(`${BASE}/practice?topic=priority`);
    await page.locator("[data-testid=question-card]").waitFor();
    const topicCard = await page.locator("[data-testid=question-card]").getAttribute("data-qid");
    await page.locator('.sidenav a[href="/practice"]').click();
    await page.waitForFunction(() => location.search === "");
    await page.locator("[data-testid=question-card]").waitFor();
    assert.notEqual(await page.locator("[data-testid=question-card]").getAttribute("data-qid"), topicCard, "the topic filter is cleared with the URL");
    await page.goBack();
    await page.waitForFunction(() => location.search === "?topic=priority");
    assert.equal(await page.locator("[data-testid=question-card]").getAttribute("data-qid"), topicCard, "Back restores the topic filter");
    // A malformed escape in a lesson URL shows the missing-page state, never the error screen.
    await page.evaluate(() => { history.pushState(null, "", "/learn/%E0%A4%A"); dispatchEvent(new PopStateEvent("popstate")); });
    await page.waitForFunction(() => location.pathname.startsWith("/learn/"));
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-testid=error-boundary]").count(), 0, "no crash");
    assert.ok((await page.textContent("main")).includes("Seite nicht gefunden") || (await page.textContent("main")).includes("نەدۆزرایەوە"), "missing-page state");
    assert.equal(await page.locator(".site-banner .brand").count(), 1);
    await ctx.close();
  });

  await test("home: weak-topics empty state starts a real practice; no in-app country switch; broken screen recovers", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(BASE);
    await page.waitForSelector("[data-testid=home]");
    assert.equal(await page.locator("[data-testid=coming-soon]").count(), 0, "nothing is labelled coming soon while content is available");
    const empty = page.locator("[data-testid=weak-empty]");
    assert.ok((await empty.textContent()).includes("Nach abgeschlossenen Übungen"));
    const btn = page.locator("[data-testid=weak-start]");
    assert.ok((await btn.boundingBox()).height >= 44, "touch target");
    await axe(page, "home with empty states");
    await btn.click();
    await page.locator("[data-testid=question-card]").waitFor();
    assert.equal(new URL(page.url()).pathname, "/practice");
    // Country is chosen once at entry: no switch in the header or navigation. Changing it needs a confirmed reset in Settings.
    assert.equal(await page.locator(".country-switch, [data-testid=country-change]").count(), 0, "no country switch inside the app");
    await page.goto(`${BASE}/settings`);
    await page.locator("[data-testid=country-reset-start]").click();
    await page.locator("[data-testid=country-reset-cancel]").click();
    assert.equal(await page.locator(".country-card").count(), 0, "cancel keeps the saved country");
    await page.click("[data-testid=lang-de]");
    assert.equal(await page.locator(".country-switch").count(), 0);
    await page.click("[data-testid=lang-ckb]");
    await ctx.close();
    // A screen whose code cannot be loaded shows a recoverable message instead of a blank app.
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
    const page2 = await ctx2.newPage();
    await page2.route(/\/assets\/Exam-.*\.js$/, (r) => r.abort());
    await page2.goto(BASE);
    await page2.waitForSelector("[data-testid=home]");
    await page2.locator('.sidenav a[href="/exam"]').click();
    await page2.locator("[data-testid=error-boundary]").waitFor();
    assert.equal(await page2.locator(".site-banner .brand").count(), 1, "the app shell stays usable");
    await page2.locator('.sidenav a[href="/learn"]').click();
    await page2.locator(".lesson-list").waitFor();
    assert.equal(await page2.locator("[data-testid=error-boundary]").count(), 0, "navigating away clears the error");
    await ctx2.close();
  });

  await test("settings language switch never moves the mobile header [iPhone, as the live smoke test]", async () => {
    const ctx = await browser.newContext(devices["iPhone 13"]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/settings`);
    await page.waitForSelector("[data-testid=lang-ckb]");
    await page.addStyleTag({ content: "[data-testid=preview-banner] { display: none !important; }" });
    const layout = () => page.evaluate(() => [".site-banner .brand", ".sidenav", ".tabbar"].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && r.width ? [Math.round(r.left), Math.round(r.right)] : null; }));
    const detail = () => page.evaluate(() => [".topbar", ".header-rail > :first-child", ".site-banner .brand", ".header-rail > :last-child", ".notification-menu"].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return `${s}=${r ? `${Math.round(r.left)}..${Math.round(r.right)}` : "none"}`; }).join(" ") + ` scrollW=${document.documentElement.scrollWidth} clientW=${document.documentElement.clientWidth}`);
    const before = await layout();
    const beforeDetail = await detail();
    for (const lang of ["kmr", "kmr-arab", "ar", "de", "ckb"]) {
      await page.click(`[data-testid=lang-${lang}]`);
      assert.equal(await page.getAttribute("html", "lang"), lang);
      assert.deepEqual(await layout(), before, `header moved in ${lang}\n  ckb: ${beforeDetail}\n  ${lang}: ${await detail()}`);
    }
    await ctx.close();
  });

  await test("header language selector: one compact control, five languages, checkmark, saved choice, bottom sheet on phones", async () => {
    for (const [name, opts] of [["desktop", { viewport: { width: 1280, height: 900 } }], ["tablet", { viewport: { width: 820, height: 1100 } }], ["phone 360", { viewport: { width: 360, height: 740 } }], ["phone 320", { viewport: { width: 320, height: 700 } }]]) {
      // bypassCSP only so the axe test script can be injected; the app itself keeps its strict CSP.
      const ctx = await browser.newContext({ ...opts, bypassCSP: true });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(BASE);
      await page.waitForSelector("[data-testid=home]");
      await page.addStyleTag({ content: "[data-testid=preview-banner] { display: none !important; }" });
      assert.equal(await page.locator(".language-switch").count(), 0, `${name}: no large language buttons on the home page`);
      assert.equal(await page.locator(".site-header .brand-name").count(), 0, `${name}: no duplicate RegaDRIVE text in the header`);
      assert.equal(await page.locator(".site-banner .brand img").count(), 1, `${name}: the official logo stays`);
      // Owner rule (2026-11-26): header and banner are independent — no brand art inside the header,
      // and exactly the four controls (notifications, language, menu, profile) on the rail.
      assert.equal(await page.locator(".site-header .brand, .site-header img").count(), 0, `${name}: the header carries no brand art`);
      assert.equal(await page.locator(".header-rail .icon-button").count(), 4, `${name}: four header controls`);
      const trigger = page.locator("[data-testid=header-lang-trigger]");
      assert.equal((await trigger.locator(".lang-code").textContent()).trim(), "CKB", `${name}: Sorani is the default`);
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await overflow(), 0, `${name}: no horizontal overflow with the selector`);
      const tb = await trigger.boundingBox();
      assert.ok(tb.width >= 40 && tb.height >= 40, `${name}: the selector is a comfortable touch target (${tb.width}x${tb.height})`);

      await trigger.click();
      const panel = page.locator("[data-testid=header-lang-panel]");
      await panel.waitFor();
      assert.equal(await trigger.getAttribute("aria-expanded"), "true");
      assert.deepEqual(await panel.locator(".lang-option-code").allTextContents(), ["CKB", "KMR", "BAD", "DE", "AR"], `${name}: exactly the five supported languages`);
      assert.equal(await panel.locator(".lang-check svg").count(), 1, `${name}: exactly one checkmark`);
      assert.deepEqual(await panel.locator(".lang-flag").evaluateAll((els) => els.map((e) => e.getAttribute("src"))), ["/flags/kurdistan.png", "/flags/kurdistan.png", "/flags/kurdistan.png", "/flags/de.png", "/flags/arabic.png"], `${name}: every language shows its flag`);
      // The images are inserted when the panel opens: wait (bounded) for them to finish, then require every one to have loaded.
      await page.waitForFunction(() => [...document.querySelectorAll("[data-testid=header-lang-panel] .lang-flag")].every((e) => e.complete), null, { timeout: 5000 }).catch(() => undefined);
      assert.ok(await panel.locator(".lang-flag").evaluateAll((els) => els.every((e) => e.complete && e.naturalWidth > 0)), `${name}: all flag images load`);
      assert.equal(await panel.locator(".lang-option[aria-pressed=true] .lang-check svg").count(), 1, `${name}: the checkmark marks the active language`);
      const box = await panel.boundingBox();
      const vp = page.viewportSize();
      assert.ok(box.x >= -1 && box.x + box.width <= vp.width + 1, `${name}: the panel stays inside the screen`);
      if (vp.width <= 640) assert.ok(Math.abs(box.y + box.height - vp.height) <= 1, `${name}: phones get a bottom sheet`);
      else assert.ok(box.y >= tb.y + tb.height - 1, `${name}: wide screens get a dropdown under the button`);
      await axe(page, `language selector open (${name})`);
      await page.keyboard.press("Escape");
      assert.equal(await panel.count(), 0, `${name}: Escape closes the selector`);
      assert.ok(await trigger.evaluate((el) => el === document.activeElement), `${name}: focus returns to the button`);

      const headerBox = () => page.evaluate(() => [".site-banner .brand", ".lang-trigger"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; }));
      const before = await headerBox();
      for (const [id, code] of [["kmr", "KMR"], ["de", "DE"], ["ar", "AR"], ["ckb", "CKB"]]) {
        await trigger.click();
        await page.click(`[data-testid=header-lang-${id}]`);
        assert.equal(await page.getAttribute("html", "lang"), id);
        assert.equal(await page.getAttribute("html", "dir"), "rtl", "the layout never mirrors");
        assert.equal((await trigger.locator(".lang-code").textContent()).trim(), code);
        assert.equal(await panel.count(), 0, `${name}: choosing a language closes the selector`);
        assert.deepEqual(await headerBox(), before, `${name}: the header does not move in ${id}`);
        assert.equal(await overflow(), 0, `${name}: no horizontal overflow in ${id}`);
      }
      await trigger.click();
      await page.click("[data-testid=header-lang-ar]");
      await page.waitForTimeout(400);
      await page.reload();
      await page.waitForSelector("[data-testid=home]");
      assert.equal(await page.getAttribute("html", "lang"), "ar", `${name}: the saved language is kept after a reload`);
      assert.equal((await page.locator("[data-testid=header-lang-trigger] .lang-code").textContent()).trim(), "AR");
      await page.screenshot({ path: `${OUT}/header-lang-${name.replace(" ", "-")}.png` });
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  await test("languages: Sorani, Kurmanji, Arabic and German change the words, never the layout", async () => {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      // bypassCSP only so the axe test script can be injected; the app itself keeps its strict CSP.
      const ctx = await browser.newContext({ viewport, bypassCSP: true });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(BASE);
      await page.waitForSelector("[data-testid=home]");
      // The preview-only test banner (never shown in production) has a different length per language.
      await page.addStyleTag({ content: "[data-testid=preview-banner] { display: none !important; }" });
      // Horizontal edges and vertical positions: nothing may move sideways or up and down.
      const boxes = () => page.evaluate(() => [".site-banner .brand", ".lang-trigger", ".tabbar", ".sidenav", ".overview-card", ".learning-cta", ".home-menu"].map((sel) => {
        const el = document.querySelector(sel); const r = el?.getBoundingClientRect();
        return r && r.width > 0 ? [sel, r.left, r.right, r.top + scrollY, r.height] : [sel, null];
      }));
      // Compare the real values: any visible move (1px or more) fails. Rounding each value first would turn a
      // sub-pixel difference such as 366.50 vs 366.47 (1/64px layout steps) into a reported 1px move.
      const same = (a, b) => a.length === b.length && a.every((x, i) => x[0] === b[i][0] && x.length === b[i].length && x.slice(1).every((v, j) => v === b[i][j + 1] || (v !== null && b[i][j + 1] !== null && Math.abs(v - b[i][j + 1]) < 0.5)));
      const before = await boxes();
      for (const lang of ["kmr", "ar", "de", "ckb"]) {
        await page.click("[data-testid=header-lang-trigger]");
        await page.click(`[data-testid=header-lang-${lang}]`);
        assert.equal(await page.locator("[data-testid=header-lang-panel]").count(), 0, "the selector closes after choosing");
        assert.equal(await page.getAttribute("html", "lang"), lang);
        assert.equal(await page.getAttribute("html", "dir"), "rtl", "the layout never mirrors");
        const now = await boxes();
        assert.ok(same(now, before), `layout moved after switching to ${lang}: ${JSON.stringify(now)} vs ${JSON.stringify(before)}`);
        assert.equal(await page.getAttribute("#home-title .pri", "lang"), lang);
        assert.ok((await page.textContent("#home-title .pri")).trim().length > 3);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(overflow, 0, `no horizontal overflow in ${lang}`);
        if (viewport.width === 1280 && (lang === "kmr" || lang === "ar")) await axe(page, `home (${lang})`);
        await page.screenshot({ path: `${OUT}/home-${viewport.width}-${lang}.png` });
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  await test("student account: register → e-mail code → verify → log out → log in; reset; local progress kept [iPhone]", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const email = `e2e-${Date.now()}@example.de`;
    const pw = "E2E-sicheres-Passwort";
    // Local progress before having an account.
    await page.goto(`${BASE}/practice?topic=priority`);
    await page.locator("[data-testid=option-a] input").check();
    await page.locator("[data-testid=check]").click();
    await page.locator("[data-testid=feedback]").waitFor();
    const before = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { try { const tx = r.result.transaction(r.result.objectStoreNames[0], "readonly"); const g = tx.objectStore(r.result.objectStoreNames[0]).get("progress"); g.onsuccess = () => res(Object.keys(g.result?.questions ?? {}).length); g.onerror = () => res(-1); } catch { res(-1); } }; r.onerror = () => res(-1); }));

    assert.ok(before > 0, "a local answer was stored before signing in");
    await page.goto(`${BASE}/account`);
    await page.locator("[data-testid=signin-form]").waitFor();
    await axe(page, "/account sign-in");
    await page.click("[data-testid=to-register]");
    await page.locator("[data-testid=register-form]").waitFor();
    await page.fill("[data-testid=auth-name]", "E2E");
    await page.fill("[data-testid=auth-email]", email);
    await page.fill("[data-testid=auth-password]", "kurz");
    await page.click("[data-testid=register-submit]");
    // Browser validation (minLength) or server validation stops weak passwords.
    assert.equal(await page.locator("[data-testid=verify-form]").count(), 0);
    await page.fill("[data-testid=auth-password]", pw);
    await axe(page, "/account register");
    await page.click("[data-testid=register-submit]");
    await page.locator("[data-testid=verify-form]").waitFor();
    await axe(page, "/account verify");
    await page.screenshot({ path: `${OUT}/account-verify-iphone.png`, fullPage: true });
    const code = codeFor(email);
    assert.match(code, /^\d{6}$/, "verification e-mail delivered to the sink");
    await page.fill("[data-testid=auth-code]", code === "000000" ? "111111" : "000000");
    await page.click("[data-testid=verify-submit]");
    await page.locator("[data-testid=auth-error]").waitFor();
    await page.fill("[data-testid=auth-code]", code);
    await page.click("[data-testid=verify-submit]");
    await page.locator("[data-testid=account-signed-in]").waitFor();
    assert.equal(await page.textContent("[data-testid=account-email]"), email);
    const cookies = await ctx.cookies();
    const sess = cookies.find((c) => c.name === "__Host-rd_session");
    assert.ok(sess && sess.httpOnly && sess.sameSite === "Lax" && sess.path === "/", "HttpOnly SameSite session cookie");
    assert.equal(await page.evaluate(() => document.cookie.includes("rd_session")), false, "token invisible to JavaScript");
    await axe(page, "/account signed in");
    await page.screenshot({ path: `${OUT}/account-signed-in-iphone.png`, fullPage: true });
    // Compact layout: profile, learning progress and data are separate; every label appears once.
    assert.equal(await page.locator("[data-testid=account-signed-in] .acct-section").count(), 3, "three separate sections");
    assert.equal(await page.locator("[data-testid=account-signed-in] .bi .de").count(), 0, "no duplicated German second line");
    assert.equal(await page.getAttribute("[data-testid=account-verified]", "data-verified"), "true", "verified e-mail shown");
    // Language, country and licence class live in the global header and the entry flow — never duplicated here.
    for (const id of ["settings-language", "settings-german", "settings-licence", "settings-all", "account-licence"]) {
      assert.equal(await page.locator(`[data-testid=${id}]`).count(), 0, `${id} removed from the account page`);
    }
    // Real figures only: the counts equal the learner's stored progress.
    const answeredText = (await page.textContent("[data-testid=account-answered] .acct-stat-value")).trim();
    assert.equal(Number(answeredText.split("/")[0]), before, "answered count comes from local progress");
    await page.locator("[data-testid=sync-status][data-state=none]").waitFor();
    const small = await page.$$eval("[data-testid=account-signed-in] button, [data-testid=account-signed-in] a, [data-testid=legal-nav] a", (els) => els.filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).length);
    assert.equal(small, 0, "account and legal footer touch targets ≥ 44px");
    // Nothing is hidden behind the floating bottom navigation.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const clear = await page.evaluate(() => { const last = document.querySelector("[data-testid=delete-start]").getBoundingClientRect(); const bar = document.querySelector(".tabbar").getBoundingClientRect(); return last.bottom <= bar.top; });
    assert.ok(clear, "last account row stays above the bottom navigation");
    await page.click("[data-testid=backup]");
    await page.locator("[data-testid=auth-info]").waitFor();
    await page.locator("[data-testid=sync-status][data-state=saved]").waitFor();
    await page.click("[data-testid=restore]");
    await page.locator("[data-testid=auth-info]").waitFor();
    await page.screenshot({ path: `${OUT}/account-synced-iphone.png`, fullPage: true });

    await page.click("[data-testid=logout]");
    await page.locator("[data-testid=signin-form]").waitFor();
    assert.deepEqual(await (await page.request.get(`${BASE}/api/me`)).json(), { authenticated: false });
    await page.fill("[data-testid=auth-email]", email);
    await page.fill("[data-testid=auth-password]", "falsches-Passwort-1");
    await page.click("[data-testid=signin-submit]");
    await page.locator("[data-testid=auth-error]").waitFor();
    await page.fill("[data-testid=auth-password]", pw);
    await page.click("[data-testid=signin-submit]");
    await page.locator("[data-testid=account-signed-in]").waitFor();
    await page.reload();
    await page.locator("[data-testid=account-signed-in]").waitFor(); // persistent session

    // Forgot / reset.
    await page.click("[data-testid=logout]");
    await page.locator("[data-testid=signin-form]").waitFor();
    await page.click("[data-testid=to-forgot]");
    await page.fill("[data-testid=auth-email]", email);
    await page.click("[data-testid=forgot-submit]");
    await page.locator("[data-testid=reset-form]").waitFor();
    await axe(page, "/account reset");
    await page.fill("[data-testid=auth-code]", codeFor(email));
    await page.fill("[data-testid=auth-password]", "Neues-E2E-Passwort");
    await page.click("[data-testid=reset-submit]");
    await page.locator("[data-testid=signin-form] [data-testid=auth-info]").waitFor();
    await page.fill("[data-testid=auth-email]", email);
    await page.fill("[data-testid=auth-password]", "Neues-E2E-Passwort");
    await page.click("[data-testid=signin-submit]");
    await page.locator("[data-testid=account-signed-in]").waitFor();

    // Local progress was never replaced.
    const after = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { try { const tx = r.result.transaction(r.result.objectStoreNames[0], "readonly"); const g = tx.objectStore(r.result.objectStoreNames[0]).get("progress"); g.onsuccess = () => res(Object.keys(g.result?.questions ?? {}).length); g.onerror = () => res(-1); } catch { res(-1); } }; r.onerror = () => res(-1); }));
    assert.equal(after, before, "local progress preserved across sign-in, sign-out and reset");

    // German (LTR words, fixed RTL layout) and account deletion.
    await page.goto(`${BASE}/settings`);
    await page.click("[data-testid=lang-de]");
    // Settings are written to IndexedDB after the click; leaving the page before the write is committed
    // would load the old language again (seen on a fast CI runner). Wait for the stored value first.
    await page.waitForFunction(() => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("settings"); g.onsuccess = () => res(g.result?.lang === "de"); }; }));
    await page.goto(`${BASE}/account`);
    await page.locator("[data-testid=account-signed-in]").waitFor();
    assert.equal(await page.getAttribute("html", "dir"), "rtl");
    assert.match(await page.textContent("[data-testid=logout]"), /Abmelden/);
    assert.equal(await page.getAttribute("#auth-heading", "dir"), "ltr", "German labels read left-to-right");
    await axe(page, "/account signed in (de)");
    await page.screenshot({ path: `${OUT}/account-signed-in-de-iphone.png`, fullPage: true });
    await page.click("[data-testid=delete-start]");
    await page.click("[data-testid=delete-cancel]");
    assert.equal(await page.locator("[data-testid=delete-form]").count(), 0, "deletion can be cancelled");
    await page.click("[data-testid=delete-start]");
    await page.fill("[data-testid=delete-form] [data-testid=auth-password]", "Neues-E2E-Passwort");
    await page.click("[data-testid=delete-confirm]");
    await page.locator("[data-testid=signin-form] [data-testid=auth-info]").waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, "no horizontal overflow");
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await test("purchase disabled, services show no invented data", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/access`);
    assert.equal(await page.locator("[data-testid=buy]").count(), 0, "no inactive purchase action is presented");
    assert.match(await page.textContent("[data-testid=purchase]"), /Derzeit kostenlos|ئێستا بەخۆڕاییە/);
    assert.doesNotMatch(await page.textContent("[data-testid=purchase]"), /€20/, "no unapproved planned price is presented");
    assert.equal(await page.locator("input[autocomplete^=cc-], input[name*=card]").count(), 0, "no card fields");
    await page.goto(`${BASE}/services`);
    await page.click("form button[type=submit]");
    await page.locator("[data-testid=services-unavailable]").waitFor();
    await page.goto(`${BASE}/about`);
    await page.locator("#impressum").waitFor();
    await page.locator("#privacy").waitFor();
    assert.match(await page.locator("#privacy").textContent(), /Cloudflare/);
    assert.equal(await page.locator("nav a[href='/about#impressum']").count(), 1);
    await ctx.close();
  });

  await test("owner import workbench (preview build only): validate fixture locally, never import or publish", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/admin/import`);
    await page.waitForSelector("[data-testid=admin-import]");
    await page.fill("[data-testid=licences]", "LIC-FIXTURE");
    await page.setInputFiles("[data-testid=question-file]", "tests/fixtures/import/valid.json");
    await page.setInputFiles("[data-testid=media-files]", { name: "fixture.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]) });
    await page.waitForFunction(() => document.querySelector("[data-testid=row-count]")?.textContent?.startsWith("2"));
    await page.click("[data-testid=validate]");
    await page.locator("[data-testid=summary]").waitFor();
    const summary = await page.textContent("[data-testid=summary]");
    assert.ok(summary.includes("new: 2") && summary.includes("invalid: 0"), summary);
    // The owner workbench: bank progress, workflow, storage status (needs the /dr session), licence checklist.
    assert.ok((await page.textContent("[data-testid=content-progress]")).includes("NOT complete"));
    assert.ok((await page.textContent("[data-testid=content-workflow]")).includes("EDUCATIONAL_REVIEW"));
    await page.waitForFunction(() => document.querySelector("[data-testid=content-storage]")?.textContent?.includes("Sign in at /dr"));
    assert.ok((await page.textContent("[data-testid=license-report]")).includes("No licence on record"));
    assert.ok((await page.textContent("[data-testid=media-table]")).includes("fixture.png"));
    // A draft licence (not bought / not verified) rejects every licensed row; a verified one with rights accepts them.
    const licence = (over) => ({ licenses: [{ id: "LIC-FIXTURE", country: "DE", licensor: "Fixture", scope: "test", status: "verified", validFrom: "2026-01-01", validUntil: null, evidenceRef: "c-1", verifiedBy: "Owner", verifiedOn: "2026-01-02", catalogueVersions: ["2026-01-01"], licenseClasses: ["B"], rights: { questionText: true, officialMedia: true, translation: true, ownMedia: true, online: true, offline: true }, ...over }] });
    const register = (over) => ({ name: "register.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(licence(over))) });
    await page.setInputFiles("[data-testid=register-file]", register({ status: "draft", verifiedBy: null, verifiedOn: null }));
    await page.click("[data-testid=validate]");
    await page.waitForFunction(() => document.querySelector("[data-testid=summary]")?.textContent?.includes("invalid: 2"));
    assert.ok((await page.textContent("[data-testid=preview]")).includes("not verified by the owner"));
    await page.setInputFiles("[data-testid=register-file]", register({}));
    assert.ok((await page.textContent("[data-testid=license-report]")).includes("✓ Right: Sorani translation"));
    await page.click("[data-testid=validate]");
    await page.waitForFunction(() => document.querySelector("[data-testid=summary]")?.textContent?.includes("invalid: 0"));
    // Coverage is measured, never assumed: 2 valid records of 1,600, nothing ready, plan per topic shown.
    const report = await page.textContent("[data-testid=catalog-report]");
    assert.ok(report.includes("of target 1600") && report.includes("NOT complete"), report);
    assert.ok((await page.textContent("[data-testid=plan-report]")).includes("priority (Grundstoff): 1 / 180 valid, 0 ready"));
    // A media manifest that does not describe the attached file approves nothing.
    await page.setInputFiles("[data-testid=manifest-file]", { name: "manifest.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ scenarios: [], media: [{ file: "fixture.png", kind: "image", sha256: "0".repeat(64), origin: "original_regadrive", author: "x", tool: "Blender", sourceFile: "a.blend", thirdPartyAssets: [], aiGenerated: false, scenarioId: "none", createdOn: "2026-11-01", reviews: [] }] })) });
    const manifest = await page.textContent("[data-testid=manifest-report]");
    assert.ok(manifest.includes("approved: 0") && manifest.includes("hash_mismatch") && manifest.includes("no_instructor_review") && manifest.includes("unknown_scenario"), manifest);
    assert.ok((await page.textContent("[data-testid=catalog-report]")).includes("media_not_approved: 1"));
    assert.equal(await page.locator("[data-testid=preview-row]").count(), 2);
    assert.ok(await page.locator("[data-testid=commit]").isDisabled(), "import execution disabled");
    assert.equal(await page.locator("text=draft · hidden").count(), 2, "imports are draft and hidden");
    await axe(page, "/admin/import");
    // Without the licence registered (no id and no register file), every row is rejected.
    await page.setInputFiles("[data-testid=register-file]", []);
    await page.fill("[data-testid=licences]", "");
    await page.click("[data-testid=validate]");
    await page.waitForFunction(() => document.querySelector("[data-testid=summary]")?.textContent?.includes("invalid: 2"));
    await page.screenshot({ path: `${OUT}/admin-import.png`, fullPage: true });
    await ctx.close();
  });

  await test("language settings: German-only, translation without German, Arabic practice question", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true });
    const page = await ctx.newPage();
    // Settings are written to IndexedDB asynchronously; wait for the durable value before a full reload.
    const saved = (lang) => page.waitForFunction((l) => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("settings"); g.onsuccess = () => res(g.result?.lang === l); g.onerror = () => res(false); }; r.onerror = () => res(false); }), lang);
    await page.goto(`${BASE}/settings`);
    await page.click("[data-testid=lang-de]");
    await saved("de");
    assert.equal(await page.getAttribute("html", "dir"), "rtl");
    await page.goto(BASE);
    await page.waitForSelector("[data-testid=home]");
    assert.equal(await page.locator(".bi > .de:not(.ghost)").count(), 0, "German is the main text, not a second line");
    assert.equal(await page.locator("[lang=ckb]").count(), 0);
    await page.screenshot({ path: `${OUT}/home-desktop-de.png` });
    await page.goto(`${BASE}/settings`);
    await page.click("[data-testid=lang-kmr]");
    await page.click("[data-testid=with-german-off]");
    assert.equal(await page.locator(".bi > .de").count(), 0);
    await page.click("[data-testid=with-german-on]");
    assert.ok(await page.locator(".bi > .de").count() > 0);
    await page.click("[data-testid=lang-ar]");
    await saved("ar");
    await page.goto(`${BASE}/practice?topic=priority`);
    const card = page.locator("[data-testid=question-card]").first();
    await card.waitFor();
    const order = await card.locator("legend .bi > span").evaluateAll((els) => els.map((e) => [e.getAttribute("lang"), e.getAttribute("dir")]));
    assert.deepEqual(order, [["ar", "rtl"], ["de", "ltr"]]);
    await axe(page, "practice (ar)");
    await page.screenshot({ path: `${OUT}/practice-desktop-ar.png` });
    await ctx.close();
  });

  // Mirrors the live smoke check: a real phone (touch, isMobile) on /settings must keep the header in place in every language.
  await test("mobile phone emulation: settings header never moves between languages", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/settings`);
    await page.waitForSelector("[data-testid=lang-kmr]");
    await page.addStyleTag({ content: "[data-testid=preview-banner] { display: none !important; }" });
    await page.evaluate(() => document.fonts.ready);
    const snap = () => page.evaluate(() => {
      const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && r.width ? [Math.round(r.left), Math.round(r.right)] : null; };
      const wide = [...document.querySelectorAll("body *")].map((e) => ({ e, r: e.getBoundingClientRect() })).filter((x) => x.r.right > innerWidth + 1 || x.r.left < -1)
        .slice(0, 6).map((x) => `${x.e.tagName.toLowerCase()}.${String(x.e.className).slice(0, 40)}[${Math.round(x.r.left)},${Math.round(x.r.right)}]`);
      const bn = document.querySelector(".brand-name");
      return { layout: [".site-banner .brand", ".sidenav", ".tabbar"].map(box), innerWidth, docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        vvScale: window.visualViewport?.scale, brandFont: bn ? getComputedStyle(bn).fontSize : null, brandDisplay: bn ? getComputedStyle(bn).display : null, wide };
    });
    const before = await snap();
    for (const lang of ["kmr", "kmr-arab", "ar", "de", "ckb"]) {
      await page.click(`[data-testid=lang-${lang}]`);
      const after = await snap();
      assert.deepEqual(after.layout, before.layout, `header moved in ${lang}\nbefore=${JSON.stringify(before)}\nafter=${JSON.stringify(after)}`);
    }
    await ctx.close();
  });

  await test("reference navigation, lesson filters and narrow layouts", async () => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 844 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE);
    await page.click("[data-testid=header-lang-trigger]");
    await page.click("[data-testid=header-lang-ckb]");
    const hrefs = await page.locator(".tabbar a").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    // Owner instruction 2026-11-12: the primary navigation is Learn, Practice, Exam; everything else is under "More".
    assert.deepEqual(hrefs, ["/", "/learn", "/practice", "/exam", "/more"]);
    await page.locator('.tabbar a[href="/more"]').click();
    await page.locator('main .list a[href="/progress"]').waitFor();
    const more = await page.locator("main .list a").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    assert.ok(!more.includes("/account"), "Account is not listed in More (it lives in the header button)");
    assert.ok(await page.locator('.topbar a[href="/account"]').count() === 1, "header Account button stays");
    for (const href of ["/progress", "/settings", "/signs", "/vocabulary", "/about"]) assert.ok(more.includes(href), `${href} stays reachable from More`);
    await page.locator('.tabbar a[href="/learn"]').click();
    await page.locator(".lesson-list > li").first().waitFor(); // the screen's code is loaded on demand
    const all = await page.locator(".lesson-list > li").count();
    assert.ok(all > 0);
    await page.locator(".lesson-filters button").nth(3).click();
    assert.equal(await page.locator(".lesson-list > li").count(), 0);
    await page.locator(".lesson-filters button").nth(2).click();
    assert.equal(await page.locator(".lesson-list > li").count(), all);
    await page.locator(".lesson-list a").first().click();
    const completedLessonId = decodeURIComponent(new URL(page.url()).pathname.split("/").pop());
    await page.locator("[data-testid=lesson-done]").click();
    // A full navigation destroys the document. Wait for the asynchronous
    // IndexedDB write, and fail if persistence never completes, before reload.
    await page.waitForFunction((id) => new Promise((resolve, reject) => {
      const request = indexedDB.open("regadrive");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("kv", "readonly");
        const saved = transaction.objectStore("kv").get("progress");
        saved.onsuccess = () => resolve(saved.result?.completedLessons?.includes(id) === true);
        saved.onerror = () => reject(saved.error);
        transaction.oncomplete = () => db.close();
      };
    }), completedLessonId, { timeout: 5000 });
    await page.goto(`${BASE}/learn`);
    await page.locator(".lesson-filters button").nth(3).click();
    assert.equal(await page.locator(".lesson-list > li").count(), 1);
    for (const path of ["/", "/learn", "/practice", "/progress", "/settings", "/more", "/account"]) {
      await page.goto(BASE + path);
      await page.locator("main h1").waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, path);
      await page.screenshot({ path: `${OUT}/design-320-${path.slice(1) || "home"}.png`, fullPage: true });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await test("/dr owner control center: sign-in page, fail-closed API, accessible on iPhone", async () => {
    const s = await (await fetch(`${BASE}/api/dr/session`)).json();
    assert.equal(s.authenticated, false);
    assert.match(s.to, /^re•+@gmail\.com$/, "only the masked owner address is shown");
    assert.equal((await fetch(`${BASE}/api/dr/overview`)).status, 401, "no data without a session");
    assert.equal((await fetch(`${BASE}/api/dr/auth/request`, { method: "POST" })).status, 403, "mutations need the x-dr-request header");
    assert.equal((await fetch(`${BASE}/api/dr/features`, { method: "POST", headers: { "x-dr-request": "1" }, body: JSON.stringify({ key: "payments", state: "ON" }) })).status, 401);
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${BASE}/dr`);
    await page.getByRole("button", { name: "ناردنی کۆدی چوونەژوورەوە" }).waitFor();
    assert.equal(await page.locator(".tabbar").count(), 0, "student navigation is not shown on /dr");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no horizontal overflow");
    await axe(page, "/dr");
    await page.screenshot({ path: `${OUT}/dr-login-iphone.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await test("/dr Content Review & Approval: 3 stages, German LTR + Sorani RTL, reviewer/evidence required, accessible on iPhone (mocked owner session)", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const stage = (state, extra = {}) => ({ state, ...extra });
    const pending = { TRANSLATION_REVIEW: stage("pending"), EDUCATIONAL_REVIEW: stage("pending"), APPROVED: stage("pending") };
    const done = (who) => ({ state: "pass", reviewer: who, role: "x", reviewedOn: "2026-11-13", evidenceRef: "signed-list.pdf" });
    const item = (id, kind, status, publishable, stages) => ({ id, kind, status, publishable, reasons: publishable ? [] : ["missing passed APPROVED"], valid: true, hash: "h", contentVersion: "v", sourceRefs: ["StVO Anlage 2 lfd. Nr. 49 (Zeichen 274)"], checks: [{ ok: true, label: "German text present" }, { ok: true, label: "exactly one correct answer, mapped to an option" }], stages });
    const items = [
      item("s102", "sign", "AWAITING_REVIEW", false, pending),
      item("s108", "sign", "TRANSLATION_REVIEW_DONE", false, { ...pending, TRANSLATION_REVIEW: done("Test Person") }),
      item("rd-sq-s102-m", "signQuiz", "PUBLISHED", true, { TRANSLATION_REVIEW: done("A Person"), EDUCATIONAL_REVIEW: done("B Person"), APPROVED: done("C Person") }),
    ];
    const italy = {
      ...item("it-b-001", "itQuestion", "AWAITING_REVIEW", false, pending),
      hash: "review:fixture:0",
      translations: {
        prompt: { ckb: "دەقی سۆرانی", kmrArab: "دەقێ بادینی" },
        explanation: { ckb: "ڕوونکردنەوەی سۆرانی", kmrArab: "ڕوونکرنا بادینی" },
      },
    };
    const posts = [];
    const edits = [];
    const revoked = [];
    await ctx.route("**/api/dr/**", async (r) => {
      const u = new URL(r.request().url());
      const json = (status, body) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (u.pathname === "/api/dr/session") return json(200, { authenticated: true, email: "re•••@gmail.com", expiresAt: Date.now() + 3600000, stepUpUntil: Date.now() + 600000 });
      if (u.pathname === "/api/dr/overview") return json(200, { now: Date.now(), owner: "re•••@gmail.com", system: { app: "regadrive", version: "t", contentMode: "production", colo: null }, database: { ok: true, latencyMs: 1, name: "regadrive-db", studentData: "off", activeSessions: 1, auditEntries: 0, logins24h: 0, denied24h: 0, codesSent24h: 0, mailFailures24h: 0, backups: 0 }, features: [], ai: [], content: {}, email: { owner: "x", from: "x", provider: "Resend", configured: true }, payments: null, security: { sessions: [], steppedUp: true, stepUpUntil: Date.now() + 600000, sessionExpiresAt: Date.now() + 3600000 }, backups: [] });
      if (u.pathname === "/api/dr/reviews" && r.request().method() === "GET") return json(200, { items, italyQuestions: [italy], tablesReady: { de: true, it: true }, counts: { total: 3, published: 1, awaiting: 1, inReview: 1, rejected: 0, signs: { total: 2, published: 0 }, signQuiz: { total: 1, published: 1 } }, history: [], rulesVersion: "test-rules", roles: {}, steppedUp: true });
      if (u.pathname === "/api/dr/italy/catalogue") return json(200, { ok: true, total: 7020, rows: [], counts: { total: 7020, ckbApproved: 0, kmrArabApproved: 0, needsRevision: 0, pending: 7020, chapterNeedsReview: 0 }, pageMax: 100 });
      if (u.pathname === "/api/dr/italy/catalogue/summary") return json(200, { ok: true, total: 7020, publishable: 0, catalogueBlockers: [], rowBlockers: {} });
      if (u.pathname === "/api/dr/reviews/revoke") {
        const body = JSON.parse(r.request().postData() ?? "{}");
        revoked.push(body);
        const target = items.find((i) => i.stages.APPROVED.rowId === body.rowId);
        if (target) target.publishable = false;
        return json(200, { ok: true });
      }
      if (u.pathname === "/api/dr/reviews/translation") {
        if (r.request().method() === "GET") return json(200, { decisions: [], edits: [] });
        edits.push(JSON.parse(r.request().postData() ?? "{}"));
        italy.translations = edits.at(-1).translations;
        italy.hash = "review:fixture:1";
        return json(200, { ok: true });
      }
      if (u.pathname === "/api/dr/reviews") {
        posts.push(JSON.parse(r.request().postData() ?? "{}"));
        return posts.length === 1 ? json(422, { error: "REJECTED", errors: [{ id: "s102", error: "TRANSLATION_REVIEW_FIRST" }], rejectedCount: 1 }) : json(200, { ok: true, recorded: 1 });
      }
      return json(404, { error: "NOT_FOUND" });
    });
    await page.goto(`${BASE}/dr`);
    await page.getByRole("navigation", { name: "بەشەکانی بەڕێوەبەری" }).getByRole("button", { name: "پشکنینی مرۆیی" }).click();
    await page.locator("[data-testid=dr-review]").waitFor();
    assert.equal(await page.locator("[data-testid=review-item]").count(), 3);
    assert.equal(await page.locator("[data-testid=rv-signs]").textContent(), "0 / 2");
    // Every number adds up: the total is Germany plus Italy, and the list says how many of the country's items it shows.
    assert.equal(await page.locator("[data-testid=rv-total]").textContent(), "3");
    assert.equal(await page.locator("[data-testid=rv-total-de]").textContent(), "3");
    assert.equal(await page.locator("[data-testid=rv-total-it]").textContent(), "0");
    await page.locator("[data-testid=rv-catalogue-total]").filter({ hasText: "7020" }).waitFor();
    assert.ok((await page.locator("[data-testid=rv-shown]").textContent()).includes("3 بابەت پیشان دراوە لە 3"));
    assert.ok(await page.locator("[data-id=s102] [data-testid=rv-reasons]").count() === 1, "the reasons an unpublished item is not live are shown");
    assert.ok((await page.locator("[data-id=s102] [data-testid=rv-reasons]").textContent()).includes("هێشتا تێنەپەڕیوە"), "in Sorani");
    for (const st of ["TRANSLATION_REVIEW", "EDUCATIONAL_REVIEW", "APPROVED"]) assert.equal(await page.locator(`[data-id=s102] [data-testid=stage-${st}]`).count(), 1, `${st} shown`);
    const dirs = await page.locator("[data-id=s102] .rv-de, [data-id=s102] .rv-ckb").evaluateAll((els) => els.slice(0, 2).map((e) => [e.getAttribute("lang"), e.getAttribute("dir")]));
    assert.deepEqual(dirs, [["de", "ltr"], ["ckb", "rtl"]], "German LTR first, Sorani RTL below");
    assert.ok(await page.locator("[data-id=s102] svg").count() >= 1, "the sign drawing is shown");
    assert.equal(await page.locator("[data-id=rd-sq-s102-m]").getAttribute("data-status"), "PUBLISHED");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no horizontal overflow");
    // The form cannot be submitted without a selection, a named reviewer, evidence and the confirmation.
    assert.equal(await page.locator("[data-testid=review-submit]").isDisabled(), true);
    await page.locator("[data-id=s102] input[type=checkbox]").check();
    await page.getByLabel("پشکنەر (ناوی تەواو)").fill("Test Person");
    await page.getByLabel(/بەڵگە \(لیستی واژۆکراو/).fill("evidence-123");
    assert.equal(await page.locator("[data-testid=review-submit]").isDisabled(), true, "needs the confirmation");
    await page.getByLabel(/دووپاتی دەکەمەوە کە کەسە ناوبراوەکە/).check();
    // Choosing a stage always needs a fresh attestation; same-person education is excluded.
    const reviewForm = page.getByTestId("review-form");
    const educationStep = page.getByTestId("review-form-stage-EDUCATIONAL_REVIEW");
    const finalStep = page.getByTestId("review-form-stage-APPROVED");
    assert.equal(await reviewForm.locator(".rv-stage-choice").count(), 3);
    await educationStep.click();
    assert.equal(await reviewForm.locator(".rv-confirm input").isChecked(), false);
    assert.ok((await educationStep.textContent()).includes("0 بابەتی ئامادە"), "same translation reviewer cannot provide educational approval");
    assert.equal(await page.getByTestId("review-form-approve-all").isDisabled(), true);
    await page.getByLabel("پشکنەر (ناوی تەواو)").fill("Different Teacher");
    assert.ok((await educationStep.textContent()).includes("1 بابەتی ئامادە"));
    await reviewForm.locator(".rv-confirm input").check();
    await finalStep.click();
    assert.equal(await reviewForm.locator(".rv-confirm input").isChecked(), false);
    assert.equal(await page.getByTestId("review-form-approve-all").isDisabled(), true, "no final approvals before both reviews");
    await page.getByTestId("review-form-stage-TRANSLATION_REVIEW").click();
    await page.getByLabel("پشکنەر (ناوی تەواو)").fill("Test Person");
    await reviewForm.locator(".rv-confirm input").check();
    assert.equal(await page.locator("[data-id=s102] .rv-technical").getAttribute("open"), null, "raw blocker codes are optional details");
    await axe(page, "/dr content review");
    await page.locator("[data-testid=review-submit]").click();
    await page.getByRole("alert").filter({ hasText: "سەرەتا پێداچوونەوەی وەرگێڕان دەبێت تێپەڕێت" }).waitFor();
    await page.locator("[data-testid=review-submit]").click();
    await page.getByRole("status").filter({ hasText: "1 بڕیار تۆمارکرا" }).waitFor();
    assert.equal(posts.length, 2);
    assert.deepEqual({ stage: posts[0].stage, outcome: posts[0].outcome, ids: posts[0].ids, reviewerName: posts[0].reviewerName, confirm: posts[0].confirm }, { stage: "TRANSLATION_REVIEW", outcome: "pass", ids: ["s102"], reviewerName: "Test Person", confirm: true });
    await page.screenshot({ path: `${OUT}/dr-content-review-iphone.png`, fullPage: false });
    // The confirmation sentence wraps as one paragraph, not as columns of broken words.
    const confirmH = await page.locator("[data-testid=review-form] .rv-confirm span").evaluate((e) => e.getBoundingClientRect().width);
    assert.ok(confirmH > 200, `confirmation text has room (${confirmH}px wide)`);
    // Smallest phone and desktop: nothing scrolls sideways.
    for (const [w, h, name] of [[320, 700, "320"], [1280, 900, "desktop"]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.locator("[data-testid=rv-reconcile]").scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `no horizontal overflow at ${name}`);
      await page.screenshot({ path: `${OUT}/dr-content-review-${name}.png`, fullPage: false });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    // All selection covers the full matching dataset, including cards beyond the display limit.
    for (let n = 0; n < 25; n++) items.push(item(`bulk-${n}`, "sign", "PUBLISHED", true,
      { ...pending, APPROVED: { ...done("C Person"), rowId: 1000 + n, rowSource: "de" } }));
    await page.locator('button[data-action="Auto Review All"]').click();
    await page.locator('button[data-action="Select All"]').filter({ hasText: "28" }).waitFor();
    await page.locator('button[data-action="Select All"]').click();
    assert.ok((await page.getByTestId("review-form-selected").textContent()).startsWith("28 "));
    assert.equal(await page.getByTestId("review-item").count(), 20);
    await page.locator('button[data-action="Deselect All"]').click();
    assert.ok((await page.getByTestId("review-form-selected").textContent()).startsWith("0 "));
    await page.locator("summary").filter({ hasText: "ناچالاککردنی هەموو ناوەڕۆکی" }).click();
    await page.getByLabel("هۆکاری ناچالاککردن", { exact: true }).fill("Owner requested deactivation");
    await page.locator('button[data-action="Deactivate All"]').click();
    await page.getByRole("status").filter({ hasText: "25 پەسەندکردن هەڵوەشێنرایەوە" }).waitFor();
    assert.equal(revoked.length, 25);
    assert.deepEqual(revoked.map((r) => r.rowId), Array.from({ length: 25 }, (_, n) => 1000 + n));
    assert.ok(revoked.every((r) => r.source === "de" && r.reason === "Owner requested deactivation"));
    await page.getByTestId("rv-country-it").click();
    assert.equal(await page.locator("[data-testid=rv-kind-sign]").count(), 0, "Germany's lists are not offered inside Italy");
    await page.getByTestId("rv-kind-itQuestion").click();
    const panel = page.getByTestId("rv-italy-questions");
    const italyCard = panel.getByTestId("review-item");
    assert.equal(await italyCard.locator('[lang=it][dir=ltr]').first().textContent(), "L'autostrada è una strada a carreggiate indipendenti o separate da spartitraffico invalicabile, priva di intersezioni a raso.");
    assert.equal(await italyCard.locator('[lang="kmr-Arab"][dir=rtl]').first().count(), 1);
    assert.equal(await italyCard.locator('img').count(), 1);
    assert.equal(await italyCard.getByText("VERO", { exact: true }).count(), 1);
    assert.equal(await italyCard.getByRole("button", { name: "پەسەندکردن", exact: true }).count(), 1);
    assert.equal(await italyCard.getByRole("button", { name: "ڕەتکردنەوە", exact: true }).count(), 1);
    await panel.getByRole("searchbox").fill("autostrada");
    assert.equal(await italyCard.count(), 1);
    await panel.getByRole("searchbox").fill("دەقێ بادینی");
    assert.equal(await italyCard.count(), 1);
    await panel.getByTestId("rv-italy-filter").selectOption("approved");
    assert.equal(await italyCard.count(), 0);
    await panel.getByTestId("rv-italy-filter").selectOption("pending");
    await italyCard.getByRole("button", { name: "دەستکاریکردنی وەرگێڕان" }).click();
    await italyCard.getByLabel("پرسیار بە سۆرانی").fill("دەقی دەستکاریکراوی سۆرانی");
    await italyCard.getByLabel("ناوی تەواوی پشکنەر").fill("Test Reviewer");
    await italyCard.getByLabel("بەڵگە", { exact: true }).fill("signed-review.pdf");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "Italy edit form fits iPhone");
    await axe(page, "/dr Italian question review");
    await italyCard.getByRole("button", { name: "پاشەکەوتکردن" }).click();
    await italyCard.getByText("دەقی دەستکاریکراوی سۆرانی").waitFor();
    assert.equal(edits.length, 1);
    assert.equal(edits[0].questionHash, "review:fixture:0");
    await italyCard.getByText("مێژووی پشکنین و گۆڕانکارییەکان").click();
    await italyCard.getByText("هێشتا مێژوویەک تۆمار نەکراوە.").waitFor();
    // Bulk: the selected Italian questions get one decision, each sent with the fingerprint of the wording shown.
    const bulk = panel.getByTestId("rv-italy-bulk");
    await italyCard.locator("input[type=checkbox]").first().check();
    await bulk.getByLabel("پشکنەر (ناوی تەواو)").fill("Test Person");
    await bulk.getByLabel(/بەڵگە \(لیستی واژۆکراو/).fill("evidence-123");
    assert.equal(await bulk.getByTestId("rv-italy-bulk-submit").isDisabled(), true, "needs the confirmation");
    await bulk.getByLabel(/دووپاتی دەکەمەوە کە کەسە ناوبراوەکە/).check();
    await bulk.getByTestId("rv-italy-bulk-submit").click();
    await bulk.getByRole("status").filter({ hasText: "بڕیار تۆمارکرا" }).waitFor();
    const bulkPost = posts.at(-1);
    assert.deepEqual({ ids: bulkPost.ids, hashes: bulkPost.questionHashes, reviewerName: bulkPost.reviewerName }, { ids: ["it-b-001"], hashes: { "it-b-001": italy.hash }, reviewerName: "Test Person" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "Italian bulk form fits iPhone");
    // The staged catalogue is part of Italy's review, reachable from the same screen.
    await page.getByTestId("rv-kind-catalogue").click();
    await page.locator("[data-testid=italy-catalogue-review]").waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await test("/dr Italy catalogue review: RTL cards on iPhone, automatic checks, publication blockers, approval only with a named reviewer (mocked owner session)", async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const row = (id, extra = {}) => ({
      source_id: id, batch: "batch-001", question_it: "La distanza minima di sicurezza se si viaggia a 50 km/h deve essere di circa 14 metri", correct_answer: 1, answer_original: "VERO",
      source_page: 1, source_group: "g", image: null, ckb: "دووریی سەلامەتی ٥٠ کم/کاتژمێر ١٤ مەتر", kmr_arab: "دویراتیا سلامەتیێ ٥٠ کم/دەمژمێر ١٤ مەتر", translation_notes: null,
      ckb_status: "pending", kmr_arab_status: "pending", reviewer_name: null, review_date: null, chapter_draft: 4, chapter_confidence: null,
      checks: { ckb: [], kmrArab: [], errors: 0, warnings: 0 }, blockers: ["CKB_NOT_APPROVED", "KMR_ARAB_NOT_APPROVED"], ...extra,
    });
    let rows = [
      row("22578"),
      row("21810", { image: "images/it_21810.jpg", chapter_confidence: "needs_review", checks: { ckb: [], kmrArab: [{ code: "SORANI_LETTER_IN_BADINI", severity: "error" }], errors: 1, warnings: 0 } }),
    ];
    const posts = [];
    const listQueries = [];
    await ctx.route("**/api/**", async (r) => {
      const u = new URL(r.request().url());
      const json = (status, body) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (u.pathname === "/api/dr/session") return json(200, { authenticated: true, email: "re•••@gmail.com", expiresAt: Date.now() + 3600000, stepUpUntil: Date.now() + 600000 });
      if (u.pathname === "/api/dr/overview") return json(200, { now: Date.now(), owner: "re•••@gmail.com", system: { app: "regadrive", version: "t", contentMode: "production", colo: null }, database: { ok: true, latencyMs: 1, name: "regadrive-db", studentData: "off", activeSessions: 1, auditEntries: 0, logins24h: 0, denied24h: 0, codesSent24h: 0, mailFailures24h: 0, backups: 0 }, features: [], ai: [], content: {}, email: { owner: "x", from: "x", provider: "Resend", configured: true }, payments: null, security: { sessions: [], steppedUp: true, stepUpUntil: Date.now() + 600000, sessionExpiresAt: Date.now() + 3600000 }, backups: [] });
      if (u.pathname === "/api/dr/italy/catalogue/summary") return json(200, { ok: true, total: 2, readyForHumanReview: 1, publishable: 0,
        readyForFinalApproval: { total: 1, withWarnings: 0, byChapter: { "4": 1 } },
        checks: { rowsWithErrors: 1, rowsWithWarnings: 0, rowsClean: 1, byCode: { SORANI_LETTER_IN_BADINI: { ckb: 0, kmrArab: 1 }, MISSING: { ckb: 0, kmrArab: 0 } } },
        rowBlockers: { CKB_NOT_APPROVED: 2, KMR_ARAB_NOT_APPROVED: 2, AUTOMATIC_CHECK_ERROR: 1, CHAPTER_UNCONFIRMED: 1, IMAGE_RIGHTS_UNVERIFIED: 1, NEEDS_REVISION: 0 },
        catalogueBlockers: ["TEXT_RIGHTS_UNVERIFIED", "NO_EXPLANATION", "NO_LEGAL_REFERENCE", "NOT_IN_REVIEW_PIPELINE", "IMAGES_NOT_HOSTED"] });
      if (u.pathname === "/api/dr/italy/catalogue") listQueries.push(Object.fromEntries(u.searchParams));
      if (u.pathname === "/api/dr/italy/catalogue") return json(200, { ok: true, total: rows.length, rows: rows.slice(Number(u.searchParams.get("offset") ?? 0), Number(u.searchParams.get("offset") ?? 0) + Number(u.searchParams.get("limit") ?? 25)), counts: { total: rows.length, ckbApproved: 0, kmrArabApproved: 0, needsRevision: 0, pending: 2, chapterNeedsReview: 1 }, pageMax: 100 });
      if (u.pathname === "/api/dr/italy/catalogue/review") {
        // The real server refuses any write without this header (403); the panel must send it.
        if (r.request().headers()["x-dr-request"] !== "1") return json(403, { error: "FORBIDDEN" });
        posts.push(JSON.parse(r.request().postData() ?? "{}")); return json(200, { ok: true, recorded: posts.at(-1).sourceIds.length, unknown: [] });
      }
      if (u.pathname.startsWith("/api/dr/")) return json(404, { error: "NOT_FOUND" });
      return r.continue();
    });
    await page.goto(`${BASE}/dr`);
    await page.getByRole("navigation", { name: "بەشەکانی بەڕێوەبەری" }).getByRole("button", { name: "بەڕێوەبردنی ناوەڕۆک" }).click();
    const panel = page.locator("[data-testid=italy-catalogue-review]");
    await panel.locator("[data-testid=italy-catalogue-row]").first().waitFor();
    assert.equal(await panel.getAttribute("dir"), "rtl", "the Kurdish review panel is RTL even inside the English workbench");
    assert.equal(await panel.locator("[data-testid=italy-catalogue-row]").count(), 2);
    assert.equal(await panel.locator("td.it-cat-it").first().getAttribute("dir"), "ltr", "Italian stays an LTR island");
    assert.equal(await panel.locator("[data-testid=italy-catalogue-publishable]").textContent().then((t) => t.includes("0")), true, "nothing is publishable");
    assert.equal(await panel.locator("[data-testid=italy-catalogue-blocker]").count(), 5 + 5, "every catalogue-wide and every non-zero row blocker is listed");
    assert.ok((await panel.locator("[data-testid=italy-catalogue-row-blockers]").first().textContent()).includes("سۆرانی پەسەند نەکراوە"), "each row says why it is not published");
    // Phone: the rows are cards, nothing scrolls sideways.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no horizontal overflow on iPhone");
    assert.equal(await panel.locator(".it-cat-table thead").evaluate((e) => e.getBoundingClientRect().height <= 1), true, "the table header is visually hidden on a phone");
    // No decision without a named reviewer and evidence; never for a row with a check error.
    const rowOk = panel.locator("[data-testid=italy-catalogue-row]").nth(0);
    const rowErr = panel.locator("[data-testid=italy-catalogue-row]").nth(1);
    await panel.locator("[data-testid=italy-catalogue-reviewer-needed]").waitFor();
    assert.equal(await rowOk.getByRole("button", { name: "پەسەند", exact: true }).first().isDisabled(), true, "approval needs a reviewer");
    await panel.getByLabel("ناوی تەواوی پێداچووەر").fill("Test Person");
    await panel.getByLabel("سەرچاوەی بەڵگە").fill("signed-review-2026");
    assert.equal(await rowOk.getByRole("button", { name: "پەسەند", exact: true }).first().isDisabled(), false);
    assert.equal(await rowErr.getByRole("button", { name: "پەسەند", exact: true }).first().isDisabled(), true, "a row with a check error cannot be approved");
    await rowErr.getByRole("checkbox").check();
    assert.equal(await panel.getByRole("button", { name: "پەسەندکردنی هەردوو زمان" }).isDisabled(), true, "bulk approval refuses a selection with a check error");
    await rowErr.getByRole("checkbox").uncheck();
    await rowOk.getByRole("checkbox").check();
    await axe(page, "/dr Italy catalogue review");
    await panel.getByRole("button", { name: "پەسەندکردنی هەردوو زمان" }).click();
    await panel.locator("[data-testid=italy-catalogue-msg]").filter({ hasText: "بادینی" }).waitFor();
    assert.deepEqual(posts.map((p) => [p.language, p.status, p.sourceIds, p.reviewerName, p.evidenceRef]), [
      ["ckb", "approved", ["22578"], "Test Person", "signed-review-2026"],
      ["kmrArab", "approved", ["22578"], "Test Person", "signed-review-2026"],
    ], "one decision per language, each with the named reviewer and evidence");
    // Final-approval queue: count from the summary, one button per chapter, opens that chapter's ready rows.
    const queue = panel.locator("[data-testid=italy-catalogue-queue]");
    assert.equal(await queue.locator("[data-testid=italy-catalogue-queue-total]").textContent(), "1");
    await queue.locator("[data-testid=italy-catalogue-queue-chapter]").first().click();
    for (let i = 0; i < 50 && !(listQueries.at(-1)?.queue === "ready"); i++) await page.waitForTimeout(100);
    const lastQuery = listQueries.at(-1);
    assert.deepEqual({ queue: lastQuery.queue, chapter: lastQuery.chapter, limit: lastQuery.limit }, { queue: "ready", chapter: "4", limit: "100" }, "the queue opens the chapter's ready rows, 100 per page");
    await panel.locator("[data-testid=italy-catalogue-row]").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "queue view fits iPhone");
    // Cross-page selection snapshots all IDs before status-changing writes, not just the visible page.
    rows = Array.from({ length: 205 }, (_, i) => row(String(30000 + i)));
    await panel.getByRole("button", { name: /^هەڵبژاردنی هەموو/ }).click();
    await panel.locator(".it-cat-bulk strong").filter({ hasText: "205" }).waitFor();
    assert.equal(await panel.locator("[data-testid=italy-catalogue-row]").count(), 2, "selection does not replace the visible page");
    posts.length = 0;
    await panel.getByRole("button", { name: "پەسەندکردنی هەردوو زمان" }).click();
    await panel.getByRole("status").filter({ hasText: "410 / 410" }).waitFor();
    assert.deepEqual(posts.map((p) => p.sourceIds.length), [100, 100, 5, 100, 100, 5]);
    for (const language of ["ckb", "kmrArab"]) {
      assert.deepEqual(posts.filter((p) => p.language === language).flatMap((p) => p.sourceIds), rows.map((r) => r.source_id), "each selected ID is submitted once per language");
    }
    await panel.getByRole("button", { name: "لابردنی هەموو هەڵبژاردنەکان" }).click();
    assert.equal(await panel.locator(".it-cat-bulk strong").textContent(), "0");
    await page.screenshot({ path: `${OUT}/dr-italy-catalogue-iphone.png`, fullPage: false });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await test("200 percent text on a 320px screen: nothing cut off or off screen, in all five languages (WCAG 1.4.4 / 1.4.10; from PR #22)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(BASE);
    await page.waitForSelector("[data-testid=home], .country-card");
    if (await page.locator(".country-card").count()) await page.locator(".country-card:has([lang=de])").click();
    await page.locator("[data-testid=home]").waitFor();
    for (const path of ["/", "/learn", "/practice", "/exam", "/progress", "/more", "/settings"]) {
      for (const lang of ["ckb", "kmr", "kmr-arab", "ar", "de"]) {
        await page.goto(`${BASE}/settings`);
        await page.locator(`[data-testid=lang-${lang}]`).click();
        await page.goto(`${BASE}${path}`);
        await page.waitForSelector("main#main > div:not([aria-busy])");
        await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
        await page.evaluate(() => document.fonts.ready);
        // Text is "cut off" when its own glyph box leaves the screen or any ancestor that clips (overflow other than
        // visible); text that merely overflows a box with visible overflow is still fully readable.
        const r = await page.evaluate(() => {
          const cut = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const el = n.parentElement;
            if (!n.textContent.trim() || !el || !el.closest("main, .tabbar, .topbar") || el.closest(".sr-only, [aria-hidden=true]")) continue;
            const cs = getComputedStyle(el);
            if (cs.display === "none" || cs.visibility === "hidden") continue;
            const range = document.createRange(); range.selectNodeContents(n);
            const t = range.getBoundingClientRect();
            if (!t.width) continue;
            let bad = t.left < -1 || t.right > innerWidth + 1;
            for (let a = el; a && !bad && a !== document.body; a = a.parentElement) {
              const s = getComputedStyle(a);
              if (s.overflowX === "visible" && s.overflowY === "visible") continue;
              if (["auto", "scroll"].includes(s.overflowX)) break; // scrollable: reachable, not cut
              const b = a.getBoundingClientRect();
              bad = t.left < b.left - 1 || t.right > b.right + 1;
            }
            if (bad) cut.push(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${n.textContent.trim().slice(0, 24)}"`);
          }
          return { overflow: document.documentElement.scrollWidth > innerWidth, clipped: [...new Set(cut)] };
        });
        assert.equal(r.overflow, false, `${path} ${lang}: no horizontal scrolling at 200% text`);
        assert.deepEqual(r.clipped, [], `${path} ${lang}: no text cut off or off screen at 200%`);
      }
    }
    await page.screenshot({ path: `${OUT}/text-200-settings-de.png`, fullPage: true });
    await ctx.close();
  });

  await test("offline: app shell and practice work after first visit (service worker)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(BASE);
    await page.waitForSelector("[data-testid=home]");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // let the SW control the page and cache hashed assets
    await page.waitForSelector("[data-testid=home]");
    await ctx.setOffline(true);
    await page.goto(`${BASE}/practice`);
    await page.locator("[data-testid=question-card]").waitFor();
    await page.locator("[data-testid=offline-pill]").waitFor();
    await page.screenshot({ path: `${OUT}/offline-practice.png` });
    // Screens that were never opened online work too: their code is precached by the service worker.
    for (const [path, sel] of [["/exam", "[data-testid=exam-start]"], ["/progress", "[data-testid=readiness]"], ["/signs", "main h1"]]) {
      await page.goto(`${BASE}${path}`);
      await page.locator(sel).first().waitFor();
      assert.equal(await page.locator("[data-testid=error-boundary]").count(), 0, `${path} works offline`);
    }
    await ctx.setOffline(false);
    await ctx.close();
  });
  // Italy, end to end for a student: entry choice → registration at no cost → back to the Italian
  // section → practice with explanations and signs → progress recorded → the exam state is honest.
  await test("italy student journey: free registration, practice, progress, exam state, no German leftovers", async () => {
    const flags = await (await fetch(`${BASE}/api/flags`)).json();
    assert.equal(flags.purchaseRequired, false, "no purchase may be required");
    assert.equal(flags.checkoutEnabled, false, "checkout stays off");

    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      // bypassCSP only so the axe test script can be injected; the app itself keeps its strict CSP.
      const ctx = await newContext({ viewport, bypassCSP: true });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(BASE);
      await page.locator(".country-card:has([lang=it])").click();
      await page.locator("[data-testid=italy-home]").waitFor();
      assert.equal(await page.locator("[data-testid=italy-chapters] > li").count(), 16, "16 Italian chapters");
      assert.equal(await page.locator("[data-testid=italy-free]").count(), 1, "the Italian section states it is free");
      await axe(page, `italy home ${viewport.width}`);
      const search = page.locator(".it-chapter-heading input");
      await search.fill("zzzz-no-chapter");
      assert.equal(await page.locator("[data-testid=italy-chapters] > li").count(), 0);
      await search.fill("");
      assert.equal(await page.locator("[data-testid=italy-chapters] > li").count(), 16);
      assert.equal(await page.locator("[data-testid=italy-tiles] a").count(), 8, "every area of the Italian course is on the start screen");
      assert.equal(await page.locator("[data-testid=italy-guide]").count(), 1, "the study guide offers one next step");
      assert.equal(await page.locator("[data-testid=italy-next-step]").count(), 1);


      // The learner's own area is the fifth tab, free, and still carries the pages that sit under "More"
      // in the German section, signed out as well as signed in.
      const navSel = viewport.width >= 1100 ? ".sidenav" : ".tabbar";
      assert.equal(await page.locator(`${navSel} a[href="/account"]`).count(), 1, "the learner's area sits in the primary navigation");
      await page.locator(`${navSel} a[href="/account"]`).click();
      await page.locator("[data-testid=signin-form]").waitFor().catch(async (error) => {
        const flagsNow = await (await fetch(`${BASE}/api/flags`)).text();
        console.log(`DIAG ${viewport.width} url=${page.url()} flags=${flagsNow} errors=${errors.join("|")} text=${(await page.locator("body").innerText()).slice(0, 600).replace(/\n/g, " / ")}`);
        throw error;
      });
      assert.equal(await page.locator("[data-testid=account-free]").count(), 1, "the account area says it is free for everyone");
      assert.equal(await page.locator("[data-testid=account-hub]").count(), 1, "the pages under More stay reachable from the account area");
      for (const href of ["/progress", "/settings", "/signs", "/services", "/access", "/about"]) {
        assert.equal(await page.locator(`[data-testid=account-hub] a[href="${href}"]`).count(), 1, `${href} stays reachable in the Italian section`);
      }
      await page.click("[data-testid=to-register]");
      await page.locator("[data-testid=register-form]").waitFor();
      assert.equal(await page.locator("[data-testid=account-free]").count(), 1, "registration says it is free too");
      await axe(page, `italy account ${viewport.width}`);

      // Practice: answer, see the answer key, the explanation and the sign, and move on.
      await page.goto(`${BASE}/practice?chapter=1`);
      await page.locator("[data-testid=it-question-card]").waitFor();
      assert.equal(await page.locator("[data-testid=it-sign] img").count(), 1, "the sign illustration is shown");
      assert.equal(await page.locator("[data-testid=question-card]").count(), 0, "no German question card under Italy");
      await page.locator("[data-testid=it-option-vero] input").click();
      await page.locator("[data-testid=it-feedback]").waitFor();
      assert.equal(await page.locator("[data-testid=it-tag-correct]").count(), 1, "the answer key appears after answering");
      const italian = page.locator("[data-testid=it-question-card] .de[lang=it]").first();
      assert.equal(await italian.getAttribute("dir"), "ltr", "the Italian original keeps its own direction");
      assert.equal(await page.getAttribute("[data-testid=it-question-card] .pri", "dir"), "rtl", "Sorani is right to left");
      // The overview: every statement reachable, its state in words and not in colour alone, and a jump
      // that moves the card and takes the keyboard with it.
      const navCells = page.locator("[data-testid=italy-practice-nav] .it-nav-cell");
      const cellCount = await navCells.count();
      assert.ok(cellCount >= 1, "the practice overview lists the statements of the run");
      const firstLabel = await navCells.first().getAttribute("aria-label");
      assert.ok(/\d/.test(firstLabel ?? ""), "a cell is named by its number");
      assert.ok((firstLabel ?? "").includes(":"), "a cell's name carries its state in words, not only its colour");
      assert.equal(await navCells.first().getAttribute("aria-current"), "true", "the current statement is marked");
      if (cellCount > 1) {
        const before = await page.locator("[data-testid=it-question-card]").getAttribute("data-qid");
        await navCells.nth(1).click();
        await page.waitForFunction((was) => document.querySelector("[data-testid=it-question-card]")?.dataset.qid !== was, before);
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          "it-question-card",
          "a jump moves the keyboard to the statement it opened",
        );
        await navCells.first().click();
        await page.waitForFunction((was) => document.querySelector("[data-testid=it-question-card]")?.dataset.qid === was, before);
      }

      await page.screenshot({ path: `${OUT}/italy-practice-${viewport.width}.png`, fullPage: true });
      await axe(page, `italy practice ${viewport.width}`);

      // Progress is recorded for the Italian question, under Italy's own storage key.
      const answered = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("regadrive"); r.onsuccess = () => { try { const db = r.result; const store = db.objectStoreNames[0]; const g = db.transaction(store, "readonly").objectStore(store).get("progress:IT"); g.onsuccess = () => res(Object.keys(g.result?.questions ?? {}).length); g.onerror = () => res(-1); } catch { res(-1); } }; r.onerror = () => res(-1); }));
      assert.ok(answered > 0, "the answer is stored under Italy's own progress key");


      const answeredId = await page.locator("[data-testid=it-question-card]").getAttribute("data-qid");
      await page.goto(`${BASE}/practice?mode=new`);
      await page.locator("[data-testid=it-question-card]").waitFor();
      assert.notEqual(await page.locator("[data-testid=it-question-card]").getAttribute("data-qid"), answeredId, "unseen practice excludes answered questions");

      // The mock exam states the real Italian rules and refuses to invent a short paper.
      await page.goto(`${BASE}/exam`);
      await page.locator("[data-testid=italy-exam]").waitFor();
      assert.equal(await page.locator("[data-testid=italy-exam-blocked]").count(), 1, "no exam before 30 approved questions");
      assert.equal(await page.locator("[data-testid=italy-exam-start]").count(), 0, "the exam cannot be started");
      assert.ok((await page.textContent("[data-testid=italy-exam]")).includes("patente-b-it"), "the Italian rules version is shown");
      await axe(page, `italy exam ${viewport.width}`);

      // Badini: a right-to-left language of its own, and the layout never mirrors.
      await page.locator("[data-testid=header-lang-trigger]").click();
      await page.locator("[data-testid=header-lang-kmr-arab]").click();
      assert.equal(await page.evaluate(() => document.documentElement.lang), "kmr-arab");
      assert.equal(await page.evaluate(() => document.documentElement.dir), "rtl");
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("text-ltr")), false, "Badini is not Latin-script");

      // Lessons keep all 16 chapters available, including while the question bank is empty.
      await page.goto(BASE);
      await page.locator("[data-testid=italy-go-lessons]").click();
      const lessons = page.locator("[data-testid=italy-lessons]");
      await lessons.waitFor();
      assert.equal(await lessons.locator(".grid > li").count(), 16, "16 Italian chapters");
      const bankIsEmpty = await lessons.locator("[data-testid=italy-in-review]").isVisible();
      await page.locator("[data-testid=italy-lesson-1]").click();
      const lesson = page.locator("[data-testid=italy-lesson]");
      await lesson.waitFor();
      // A lesson is teaching material of its own: it carries text, references and signs whether or not
      // any examination question has been approved yet.
      assert.ok(await lesson.locator("[data-testid=italy-lesson-points] > li").count() >= 3, "the lesson has several points");
      assert.equal(await lesson.locator("[data-testid=italy-lesson-example]").count(), 1, "the lesson has a practical example");
      assert.ok(await lesson.locator("[data-testid=italy-lesson-sources] li").count(), "the lesson shows its legal basis");
      assert.ok(await lesson.locator("[data-testid=italy-lesson-signs] img").count(), "the lesson shows its signs");
      const body = (await lesson.textContent()) ?? "";
      assert.ok(body.length > 900, `the lesson page carries real text, not whitespace (${body.length} chars)`);
      // A heading that does not dwarf the text it introduces.
      const headingSize = await lesson.locator("h1").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      assert.ok(headingSize <= 24, `lesson heading is ${headingSize}px, too large for a phone`);
      // Self-check: answer, then see why.
      assert.ok(await lesson.locator("[data-testid=it-lesson-check]").count() >= 2, "the lesson has self-checks");
      await lesson.locator("[data-testid=it-lesson-check]").first().locator("[data-testid=it-check-vero]").click();
      await lesson.locator("[data-testid=it-check-why]").first().waitFor();
      await axe(page, `italy lesson ${viewport.width}`);
      // Mark as completed, walk to the next lesson and back, and find it still completed.
      await lesson.locator("[data-testid=italy-lesson-done]").click();
      await lesson.locator("[data-testid=italy-lesson-done-badge]").waitFor();
      await lesson.locator("[data-testid=italy-lesson-next]").click();
      await lesson.waitFor();
      assert.equal(await lesson.locator("[data-testid=italy-lesson-prev]").count(), 1, "the second lesson links back");
      await page.goto(`${BASE}/learn?chapter=1`);
      await lesson.locator("[data-testid=italy-lesson-done-badge]").waitFor();
      const practiceLink = lesson.locator("[data-testid=italy-lesson-practice]");
      if (bankIsEmpty) {
        assert.equal(await practiceLink.count(), 0, "an empty chapter has no practice link");
      } else {
        await practiceLink.click();
        await page.locator("[data-testid=it-question-card]").waitFor();
      }

      // Intersections: our own schematics, the order of precedence and the rule behind it.
      await page.goto(`${BASE}/incroci`);
      const incroci = page.locator("[data-testid=italy-incroci]");
      await incroci.waitFor();
      assert.ok(await incroci.locator(".it-inc-grid > li").count() >= 10, "the intersection scenes are listed");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "incroci list fits the screen");
      await axe(page, `italy incroci ${viewport.width}`);
      await page.locator("[data-testid=italy-incroci-start]").click();
      const scene = page.locator("[data-testid=italy-incrocio]");
      await scene.waitFor();
      assert.equal(await scene.locator("svg.it-inc-board").count(), 1, "the scene is drawn");
      assert.equal(await scene.locator("[data-testid=italy-incrocio-why]").count(), 0, "the reason appears only after an answer");
      // A wrong order is refused, the right one is accepted and remembered.
      const picks = scene.locator("[data-testid^=italy-incrocio-pick-]");
      const count = await picks.count();
      for (let i = count - 1; i >= 0; i--) await picks.nth(i).click();
      await scene.locator("[data-testid=italy-incrocio-feedback]").waitFor();
      const first = (await scene.locator("[data-testid=italy-incrocio-feedback]").textContent()) ?? "";
      await scene.locator("[data-testid=italy-incrocio-reset]").click();
      for (let i = 0; i < count; i++) await picks.nth(i).click();
      const second = (await scene.locator("[data-testid=italy-incrocio-feedback]").textContent()) ?? "";
      assert.notEqual(first.trim(), second.trim(), "the two orders are judged differently");
      assert.equal(await scene.locator("[data-testid=italy-incrocio-why]").count(), 1, "the reason and the article are shown");
      await axe(page, `italy incrocio ${viewport.width}`);
      await page.screenshot({ path: `${OUT}/italy-incrocio-${viewport.width}.png`, fullPage: true });

      // The free account: Italy's own screen, in Italy's own languages, offering no purchase at all.
      await page.goto(`${BASE}/account`);
      const acct = page.locator("[data-testid=italy-account]");
      // The screen asks the server whether accounts are open before it can offer one: wait for the answer.
      await page.locator("[data-testid=italy-account-signin]").waitFor();
      assert.equal(await page.locator("[data-testid=account-signed-in], .acct-section, #auth-heading").count(), 0, "Italy never shows the German account page");
      assert.equal(await page.locator("[data-testid=italy-account-free-badge]").count(), 1, "the account is stated to be free");
      assert.equal(await acct.locator(".de[lang=de]").count(), 0, "no German leftovers on the Italian account screen");
      await page.locator("[data-testid=italy-account-tab-register]").click();
      await page.locator("[data-testid=italy-account-register]").waitFor();
      assert.equal(await page.locator("#ita-name").count(), 1, "creating an account asks for a name");
      assert.equal(await page.locator("[data-testid=italy-account-submit]").count(), 1);
      // Nothing on this screen may ask for money.
      const money = await acct.evaluate((el) => /prezzo|pagament|abbonament|acquist|€/i.test(el.textContent.replace(/nessun pagamento|nessuna carta|nessun abbonamento/gi, "")));
      assert.equal(money, false, "the Italian account screen never asks for payment");
      const tiny = await page.$$eval("[data-testid=italy-account] button, [data-testid=italy-account] a", (els) => els.filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).length);
      assert.equal(tiny, 0, "every control on the account screen is at least 44px");
      await axe(page, `italy account ${viewport.width}`);
      await page.screenshot({ path: `${OUT}/italy-account-${viewport.width}.png`, fullPage: true });

      // Progress and the two review runs.
      await page.goto(`${BASE}/progress`);
      await page.locator("[data-testid=italy-progress]").waitFor();
      assert.equal(await page.locator("[data-testid=italy-progress-chapters] > li").count(), 16, "progress per chapter");
      assert.equal(await page.locator("[data-testid=italy-readiness]").count(), 1, "exam readiness from real answers only");
      assert.equal(await page.locator("[data-testid=italy-week] > li").count(), 7, "the last seven days of study");
      await axe(page, `italy progress ${viewport.width}`);
      await page.locator("[data-testid=italy-review-wrong]").click();
      // The learner answered correctly above, so there is nothing to review and the page says so.
      await page.locator("[data-testid=italy-practice-empty], [data-testid=it-question-card]").first().waitFor();
      await page.goto(`${BASE}/practice?mode=bookmarks`);
      await page.locator("[data-testid=italy-practice-empty], [data-testid=it-question-card]").first().waitFor();

      // Only three languages in the Italian section: Sorani, Badini, Italian.
      await page.goto(BASE);
      await page.locator("[data-testid=italy-home]").waitFor();
      await page.locator("[data-testid=header-lang-trigger]").click();
      assert.deepEqual(await page.locator(".lang-option-code").allTextContents(), ["CKB", "BAD", "IT"], "Italy offers exactly Sorani, Badini and Italian");
      await page.locator("[data-testid=header-lang-it]").click();
      assert.equal(await page.evaluate(() => document.documentElement.lang), "it");
      assert.equal(await page.evaluate(() => document.documentElement.dir), "rtl", "the layout never mirrors");
      const nav = await page.textContent(".tabbar");
      assert.equal(/Lernen|Üben|Prüfung|Mehr/.test(nav ?? ""), false, `no German left in the Italian navigation: ${nav}`);
      assert.ok(/Esercitati|Esame|Altro/.test(nav ?? ""), `Italian navigation: ${nav}`);

      // Nothing German is reachable or linked in the Italian section.
      assert.equal(await page.locator(".tabbar a[href='/learn']").count(), 1, "the Italian lessons tab opens the Italian lessons tested above");
      for (const path of ["/vocabulary", "/sign-quiz", "/lessons"]) {
        await page.goto(`${BASE}${path}`);
        await page.locator("[data-testid=italy-pending]").waitFor();
        assert.equal(await page.locator("[data-testid=question-card], [data-testid=readiness]").count(), 0, `${path} shows no German content under Italy`);
      }
      assert.deepEqual(errors, [], "no page errors in the Italian section");
      await ctx.close();
    }

    // Italy needs no account at all: the whole section works in a fresh context with no session.
    {
      const ctx = await newContext({ ...devices["iPhone 13"] });
      const page = await ctx.newPage();
      const cookies = await ctx.cookies();
      assert.equal(cookies.filter((c) => /session|sid|auth/i.test(c.name)).length, 0, "no session cookie before signing in");
      await page.goto(BASE);
      await page.locator(".country-card:has([lang=it])").click();
      await page.locator("[data-testid=italy-home]").waitFor();
      for (const path of ["/learn", "/learn?chapter=1", "/practice", "/exam", "/signs", "/progress"]) {
        await page.goto(`${BASE}${path}`);
        await page.locator("[data-testid^=italy-]").first().waitFor();
        const text = (await page.textContent("main")) ?? "";
        assert.equal(/Anmelden|Konto erstellen|Accedi|Crea account/.test(text), false, `${path} must not ask a learner to sign in: ${text.slice(0, 120)}`);
      }
      // The published catalogue is public and says what it serves.
      const published = await (await fetch(`${BASE}/api/content/italy`)).json();
      assert.ok(Array.isArray(published.questions) && Array.isArray(published.signs), "/api/content/italy serves arrays");
      assert.equal(typeof published.inventory.questions, "number", "the inventory is reported");
      for (const q of published.questions) assert.equal(q.questionCode, null, `${q.id} carries no official code`);
      await ctx.close();
    }

    // Offline: the Italian section still opens, with the lessons and whatever was published last.
    {
      const ctx = await newContext({ ...devices["iPhone 13"] });
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.locator(".country-card:has([lang=it])").click();
      await page.locator("[data-testid=italy-home]").waitFor();
      // Let the service worker take control before the network goes away, the way a returning
      // student's browser already has it.
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();
      await page.locator("[data-testid=italy-home]").waitFor();
      await page.goto(`${BASE}/learn?chapter=1`);
      await page.locator("[data-testid=italy-lesson]").waitFor();
      await ctx.setOffline(true);
      await page.goto(`${BASE}/learn?chapter=1`);
      await page.locator("[data-testid=italy-lesson]").waitFor();
      assert.ok(await page.locator("[data-testid=italy-lesson-points] > li").count() >= 3, "the lesson is readable offline");
      assert.ok(await page.locator("[data-testid=it-lesson-check]").count() >= 2, "the self-checks work offline");
      await page.locator("[data-testid=it-lesson-check]").first().locator("[data-testid=it-check-vero]").click();
      await page.locator("[data-testid=it-check-why]").first().waitFor();
      await page.goto(`${BASE}/learn`);
      await page.locator("[data-testid=italy-lessons]").waitFor();
      await ctx.setOffline(false);
      await ctx.close();
    }

    // Registration costs nothing and leads back into the Italian section.
    const ctx = await newContext({ ...devices["iPhone 13"], bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(BASE);
    await page.locator(".country-card:has([lang=it])").click();
    await page.locator("[data-testid=italy-home]").waitFor();
    const email = `e2e-it-${Date.now()}@example.de`;
    // Italy's own account screen carries the whole journey, in Italy's own languages.
    await page.goto(`${BASE}/account`);
    await page.locator("[data-testid=italy-account-signin]").waitFor();
    await page.click("[data-testid=italy-account-tab-register]");
    await page.locator("[data-testid=italy-account-register]").waitFor();
    await page.fill("#ita-name", "E2E Italia");
    await page.fill("#ita-email", email);
    await page.fill("#ita-pass", "E2E-password-sicura");
    await page.click("[data-testid=italy-account-submit]");
    await page.locator("[data-testid=italy-account-verify]").waitFor();
    const code = codeFor(email);
    assert.match(code, /^\d{6}$/, "verification e-mail delivered to the sink");
    await page.fill("#ita-code", code);
    await page.click("[data-testid=italy-account-verify-submit]");
    await page.locator("[data-testid=italy-account-profile]").waitFor();
    assert.equal(await page.locator("[data-testid=italy-account-free]").count(), 1, "a signed-in learner is told the whole course is free");
    await axe(page, "italy account signed in");
    // No payment wall anywhere on the way in or back.
    const text = (await page.textContent("[data-testid=italy-account]")) ?? "";
    assert.equal(/€|EUR|Kauf|checkout/i.test(text), false, `no price or purchase on the account page: ${text.slice(0, 200)}`);
    assert.equal((await fetch(`${BASE}/api/checkout`, { method: "POST" })).status >= 400, true, "checkout refuses");
    await page.goto(BASE);
    await page.locator("[data-testid=italy-home]").waitFor();
    assert.equal(await page.locator("[data-testid=italy-pending]").count(), 0, "a registered learner lands back in the Italian section");
    await page.screenshot({ path: `${OUT}/italy-registered.png`, fullPage: true });
    await ctx.close();
  });

} finally {
  await browser?.close();
  // On Windows the dev server runs under a shell: end the whole process tree, or workerd keeps the
  // local state folder locked for the next run.
  if (WIN) { try { execFileSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ } }
  else dev.kill("SIGTERM");
  mailSink.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} E2E tests passed`);
process.exit(failed ? 1 : 0);
