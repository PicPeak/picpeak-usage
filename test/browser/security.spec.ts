import { test as base, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
const { createDatabase, migrate } = require("../../server/database");
const { createApp } = require("../../server/app");
const p = require("../../protocol/protocol.cjs");
const crypto = require("node:crypto");
const signedEnvelope = require("../helpers/signedEnvelope.cjs");
const currentTotals = require("../helpers/currentReport.cjs");
const SECRET = "browser-security-fixture-only-123456789012345";
const html = '<img src=x onerror="window.__injected=true">';

const test = base.extend<{ collector: any }>({
  collector: async ({}, use) => {
    const db = createDatabase({ DATABASE_PATH: ":memory:" });
    await migrate(db);
    const clock = { offset: 0 };
    const now = () => Date.now() + clock.offset;
    const app = createApp({
      db,
      now,
      maintainerToken: SECRET,
      disableRateLimit: true,
      // These scenarios check how one or two installations aggregate. The
      // production threshold of five is covered by its own test below.
      minGroupSize: 1,
    });
    const c = app.locals.collector;
    const identity = p.generateIdentity();
    const send = (action: string, sequence: number, payload: unknown = {}) =>
      c.receive(
        p.signPacket(
          p.makePacket(identity, action, sequence, payload),
          identity,
          new Date(now()),
        ),
      );
    await send("register", 0, { consent_version: p.CURRENT_CONSENT_VERSION });
    const iso = new Date().toISOString();
    await send("report", 1, {
      picpeak_version: "1.2.3",
      report_date: iso.slice(0, 10),
      generated_at: iso,
      ...currentTotals(),
      gallery_layouts: ["grid"],
      features: Object.fromEntries(
        p.FEATURE_KEYS.map((key: string) => [
          key,
          p.emptyFeatures()[key],
        ]),
      ),
    });
    const feedbackId = crypto.randomUUID();
    await send("feedback", 2, {
      feedback_id: feedbackId,
      kind: "feature_request",
      title: "Synthetic request",
      body: html,
      name: "",
      allow_public: true,
      allow_marketing: false,
    });
    await c.moderate(feedbackId, { published: true, status: "open" });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      await use({
        url: `http://127.0.0.1:${server.address().port}`,
        db,
        c,
        identity,
        send,
        clock,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(resolve));
      await db.destroy();
    }
  },
});

const languagePreference = "picpeak-usage-language";
const german = require("../../web/locales/de.json");

for (const width of [1280, 390]) test(`weekly email links at ${width}px: private messages beyond page one open after login, deleted messages recover to inbox`, async ({ page, collector }) => {
  const rows = Array.from({ length: 205 }, (_, index) => ({
    id: crypto.randomUUID(), installation_id: collector.identity.installation_id,
    kind: "feedback", title: `Private weekly message ${index}`, body: `Private complete message ${index}`, name: "",
    allow_public: 0, allow_marketing: 0, published: 0, status: "open", created_at: new Date().toISOString(),
  }));
  for (let offset = 0; offset < rows.length; offset += 40) await collector.db("feedback").insert(rows.slice(offset, offset + 40));
  const target = rows.sort((a, b) => a.id.localeCompare(b.id)).at(-1)!;
  await page.setViewportSize({ width, height: 1000 });
  await page.goto(`${collector.url}/maintainer?feedback=${target.id}#feedback-${target.id}`);
  await expect(page.getByText(target.body, { exact: true })).toHaveCount(0);
  await page.getByLabel("Maintainer access token").fill(SECRET);
  await page.getByRole("button", { name: "Open maintainer workspace" }).click();
  const message = page.locator(`#feedback-${target.id}`);
  await expect(message.getByRole("heading")).toHaveText(target.title);
  await expect(message).toBeFocused();
  await expect(message).toContainText(target.body);
  await expect(page.locator(".moderation")).toHaveCount(1);
  await page.getByLabel("Language / Sprache").selectOption("de");
  await expect(message).toContainText(target.body);
  await page.getByRole("button", { name: "Alle Rückmeldungen anzeigen" }).click();
  await expect(page.locator(".moderation")).toHaveCount(200);
  await expect(page).toHaveURL(`${collector.url}/maintainer#feedback`);
  await collector.db("feedback").where({ id: target.id }).delete();
  await page.goto(`${collector.url}/maintainer?feedback=${target.id}#feedback-${target.id}`);
  await page.getByLabel(german.maintainerToken).fill(SECRET);
  await page.getByRole("button", { name: german.openWorkspace }).click();
  await expect(page.getByText(german.linkedFeedbackMissing)).toBeVisible();
  await expect(page.locator(".moderation")).toHaveCount(0);
  await page.getByRole("button", { name: "Alle Rückmeldungen anzeigen" }).click();
  await expect(page.locator(".moderation")).toHaveCount(200);
  await page.goto(`${collector.url}/maintainer?feature=cms_content_editing#history`);
  await page.getByLabel(german.maintainerToken).fill(SECRET);
  await page.getByRole("button", { name: german.openWorkspace }).click();
  await expect(page.locator("#adoption").getByRole("searchbox")).toHaveValue("cms_content_editing");
  await expect(page.locator("#history .history-options")).not.toHaveAttribute("open", "");
  await expect(page.locator("#history h3")).toContainText("CMS");
  await expect(page.locator("#history")).toBeFocused();
});

for (const [width, language] of [[1280, "en"], [390, "de"]] as const) test(`weekly email preview at ${width}px in ${language}: portal style, safe content and functional private link`, async ({ page, collector }, testInfo) => {
  const { weeklyData } = require("../../server/weeklyData");
  const { renderWeeklyEmail } = require("../../server/weeklyEmail");
  const { weekStart, WEEK } = require("../../server/weeklyConfig");
  const data = await weeklyData(collector.db, new Date(weekStart(Date.now()) + WEEK).toISOString(), "preview");
  data.joined = 12; data.removed = 2; data.registered = 104; data.partialActivity = false;
  data.current.reports = 650; data.previous.reports = 581;
  data.current.reporters = 104; data.previous.reporters = 94;
  data.current.inventory = { galleries: { total: 420, reported: 104 }, photos: { total: 12800, reported: 104 } };
  data.top = [{ key: "cms_content_editing", used: 72, used_reported: 100, share: 72 }];
  data.changes = [{ key: "cms_content_editing", used: 72, used_reported: 100, share: 72, previousShare: 61, delta: 11 }];
  data.newCoverage = ["email_template_delivery"]; data.newVersions = ["3.46.10"];
  data.feedback = [{ ...data.feedback[0], title: "A simpler client handover", body: "Could PicPeak include a checklist when I hand over a gallery?\nIt would help my clients find their download options.", kind: "feature_request" }];
  const target = data.feedback[0];
  const email = renderWeeklyEmail(data, { language, baseUrl: collector.url });
  await page.setViewportSize({ width, height: 1000 });
  const remote: string[] = [];
  page.on("request", request => { if (request.url().startsWith("http") && !request.url().startsWith(collector.url)) remote.push(request.url()); });
  await page.setContent(email.html);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(language === "en" ? "This week in PicPeak." : "Diese Woche in PicPeak.");
  await expect(page.getByRole("heading", { name: target.title })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(remote).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath(`weekly-email-${language}-${width}.png`), fullPage: true, animations: "disabled" });
  await page.getByRole("link", { name: language === "en" ? "Open this message" : "Diese Nachricht öffnen", exact: true }).click();
  await expect(page).toHaveURL(`${collector.url}/maintainer?feedback=${target.id}#feedback-${target.id}`);
  await expect(page.getByLabel("Maintainer access token")).toBeVisible();
  await expect(page.locator(".moderation")).toHaveCount(0);
});

async function rendered(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ));
}

for (const width of [1280, 390]) {
  test(`global language at ${width}px: one control on every route, shared navigation and reload preference`, async ({ page, collector }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(collector.url);
    const language = page.getByLabel("Language / Sprache", { exact: true });
    await expect(language).toHaveCount(1);
    await language.selectOption("de");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    const nav = page.getByRole("navigation", { name: "Hauptnavigation" });
    for (const [path, label] of [["/packets", "Deine Berichte"], ["/requests", "Funktionswünsche"], ["/transparency", "Transparenz"], ["/", "Übersicht"]]) {
      await nav.getByRole("link", { name: label, exact: true }).click();
      await expect(page).toHaveURL(collector.url + path);
      await expect(page).toHaveTitle(`${label} · PicPeak Nutzung`);
      await expect(language).toHaveCount(1);
      await expect(language).toHaveValue("de");
    }
    await page.goBack();
    await expect(page.getByRole("heading", { name: german.transparencyTitle })).toBeVisible();
    await expect(page.getByRole("heading", { name: german.catalogTitle })).toBeVisible();
    await page.getByRole("searchbox").fill("gallery_downloads");
    await language.selectOption("en");
    await expect(page.getByRole("searchbox")).toHaveValue("gallery_downloads");
    await expect(page.locator("#feature-catalog details")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "The rules are part of the product." })).toBeVisible();
    await language.selectOption("de");
    for (const [path, heading] of [["/maintainer", german.workspaceTitle], ["/does-not-exist", german.notFoundTitle], ["/packets", german.packetsTitle], ["/requests", german.requestsTitle], ["/transparency", german.transparencyTitle]]) {
      await page.goto(collector.url + path);
      await expect(language).toHaveCount(1);
      await expect(page.locator(".topbar").getByLabel("Language / Sprache")).toHaveValue("de");
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath(`global-transparency-de-${width}.png`), animations: "disabled" });
    await page.reload();
    await expect(language).toHaveValue("de");
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ [languagePreference]: "de" });
    expect(await page.evaluate(() => [sessionStorage.length, document.cookie])).toEqual([0, ""]);
  });

  test(`global language at ${width}px: participant inputs, filters and session survive without reloading reports`, async ({ page, collector }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`${collector.url}/#adoption`);
    const language = page.getByLabel("Language / Sprache", { exact: true });
    await page.getByLabel("Installation lookup hash").fill(collector.identity.installation_id);
    await language.selectOption("de");
    await expect(page.getByLabel(german.lookupHash)).toHaveValue(collector.identity.installation_id);
    await page.getByRole("button", { name: "Dashboard öffnen", exact: true }).click();
    await expect(page.getByRole("heading", { name: german.adoptionTitle })).toBeVisible();
    await expect(page.getByRole("heading", { name: german.inventoryTitle })).toBeVisible();
    await expect(page.getByRole("heading", { name: german.history, exact: true })).toBeVisible();
    await expect(language).toHaveCount(1);
    const adoption = page.locator("#adoption"), chart = page.locator(".usage-history");
    await adoption.getByRole("searchbox").fill("crm");
    await adoption.getByRole("button", { name: german.statusNever, exact: false }).click();
    await chart.locator(".history-options > summary").click();
    await chart.getByRole("combobox", { name: german.scope, exact: true }).selectOption("own");
    await chart.getByRole("combobox", { name: german.range, exact: true }).selectOption("custom");
    await chart.getByRole("combobox", { name: german.interval, exact: true }).selectOption("week");
    await chart.getByRole("combobox", { name: german.metric, exact: true }).selectOption("used");
    await chart.getByRole("combobox", { name: german.feature, exact: true }).selectOption("crm");
    await chart.getByText(german.table, { exact: true }).click();
    await expect(chart.locator("tbody tr").last()).toContainText("0% (0/1)");
    const from = await chart.getByLabel(german.from).inputValue();
    const requests: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()); });
    await language.selectOption("en");
    await expect(page.getByRole("heading", { name: "What’s being used" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Galleries and photos" })).toBeVisible();
    await expect(chart.getByRole("heading", { name: "Usage over time", exact: true })).toBeVisible();
    await expect(adoption.getByRole("searchbox")).toHaveValue("crm");
    await expect(adoption.getByRole("button", { name: "Not seen anywhere", exact: false })).toHaveAttribute("aria-pressed", "true");
    await expect(chart.getByRole("combobox", { name: "Reporters", exact: true })).toHaveValue("own");
    await expect(chart.getByRole("combobox", { name: "Date range", exact: true })).toHaveValue("custom");
    await expect(chart.getByRole("combobox", { name: "Group by", exact: true })).toHaveValue("week");
    await expect(chart.getByRole("combobox", { name: "Metric", exact: true })).toHaveValue("used");
    await expect(chart.getByRole("combobox", { name: "Capability", exact: true })).toHaveValue("crm");
    await expect(chart.getByLabel("From (UTC)")).toHaveValue(from);
    await expect(chart.locator("tbody tr").last()).toContainText("0% (0/1)");
    await rendered(page);
    expect(requests).toEqual([]);
    await language.selectOption("de");
    await chart.locator(".history-options > summary").click();
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath(`global-participant-de-${width}.png`), fullPage: true, animations: "disabled" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("navigation", { name: german.mainNavigation }).getByRole("link", { name: "Deine Berichte" }).click();
    await expect(page.getByRole("heading", { name: "1 Bericht angezeigt" })).toBeVisible();
    await page.locator("details > summary").click();
    const rawReport = await page.locator("pre").textContent();
    await language.selectOption("en");
    await expect(page.locator("pre")).toHaveText(rawReport!);
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ [languagePreference]: "en" });
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByLabel("Installation lookup hash")).toBeVisible();
    await expect(language).toHaveValue("en");
  });

  test(`global language at ${width}px: maintainer token, reporter and unsaved review survive`, async ({ page, collector }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`${collector.url}/maintainer`);
    const language = page.getByLabel("Language / Sprache", { exact: true });
    await page.getByLabel("Maintainer access token").fill(SECRET);
    await language.selectOption("de");
    await expect(page.getByLabel(german.maintainerToken)).toHaveValue(SECRET);
    const languageBox = await language.boundingBox(), formBox = await page.locator("main form").boundingBox();
    expect(formBox!.y - languageBox!.y - languageBox!.height).toBeGreaterThanOrEqual(20);
    await page.getByRole("button", { name: german.openWorkspace }).click();
    await expect(page.locator(".reporter-directory tbody tr")).toHaveCount(1);
    await page.getByRole("button", { name: german.inspect, exact: true }).click();
    const details = page.locator(".reporter-details");
    await expect(details).toContainText(collector.identity.installation_id);
    await details.locator("summary").first().click();
    await expect(details.locator("pre").first()).toBeVisible();
    const raw = await details.locator("pre").first().textContent();
    const moderation = page.locator(".moderation");
    await moderation.getByRole("combobox", { name: "Status", exact: true }).selectOption("planned");
    await moderation.getByLabel(german.publishItem).uncheck();
    await expect(page.locator(".usage-history svg")).toBeVisible();
    const requests: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()); });
    await language.selectOption("en");
    await expect(language).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "All reported data" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Feedback inbox" })).toBeVisible();
    await expect(moderation.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("planned");
    await expect(moderation.getByLabel("Publish this item")).not.toBeChecked();
    await expect(moderation.getByRole("heading")).toHaveText("Synthetic request");
    await expect(moderation.locator(".preserve")).toHaveText(html);
    await expect(details.locator("pre").first()).toHaveText(raw!);
    await expect(page.locator(".usage-history .history-context")).toContainText("Selected reporter");
    await expect(page.locator(".usage-history")).toHaveCount(1);
    await rendered(page);
    expect(requests).toEqual([]);
    await language.selectOption("de");
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath(`global-maintainer-de-${width}.png`), animations: "disabled" });
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ [languagePreference]: "de" });
    expect(await page.evaluate(() => [sessionStorage.length, document.cookie])).toEqual([0, ""]);
    await page.getByRole("button", { name: "Abmelden", exact: true }).click();
    await expect(page.getByLabel(german.maintainerToken)).toHaveValue("");
    await expect(language).toHaveCount(1);
    await expect(language).toHaveValue("de");
    await expect(page.locator(".maintainer-data")).toHaveCount(0);
  });
}

for (const storage of ["invalid", "blocked"]) test(`global language: German browser fallback with ${storage} storage`, async ({ page, collector }) => {
  await page.addInitScript(({ storage, key }) => {
    Object.defineProperty(navigator, "language", { value: "de-DE" });
    if (storage === "blocked") {
      Object.defineProperty(window, "localStorage", { get: () => { throw new DOMException("Disabled", "SecurityError"); } });
    } else localStorage.setItem(key, "unsupported");
  }, { storage, key: languagePreference });
  await page.goto(collector.url);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { name: "Ein klareres Bild. Ein besseres PicPeak." })).toBeVisible();
  await page.getByLabel("Language / Sprache").selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { name: "A clearer picture. A better PicPeak." })).toBeVisible();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Your packets" }).click();
  await expect(page.getByRole("heading", { name: "Your data, exactly as received." })).toBeVisible();
});

async function unlock(page: Page, collector: any) {
  await page.goto(collector.url);
  await page
    .getByLabel("Installation lookup hash")
    .fill(collector.identity.installation_id);
  await page
    .getByRole("button", { name: "Open the dashboard", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "What’s being used" }),
  ).toBeVisible();
}

test('all v5 definitions are public in EN/DE and config-only use is never shown as zero adoption', async ({ page, collector }) => {
  await page.goto(`${collector.url}/transparency`);
  const catalog = page.locator('#feature-catalog');
  await expect(catalog.locator('details')).toHaveCount(119);
  await page.getByLabel('Language / Sprache').selectOption('de');
  await expect(catalog.getByRole('heading', { level: 2 })).toHaveText('Alle 119 Funktionssignale');
  await expect(catalog).toContainText('Aktuelle Anzahl der Fotoeinträge ohne Videos');
  await expect(catalog).toContainText('Betreuer können');
  await catalog.getByRole('searchbox').fill('eingeschränkt');
  await expect(catalog.locator('details')).toHaveCount(1);
  await catalog.locator('summary').click();
  await expect(catalog.locator('details')).toContainText('Galerie-Downloads eingeschränkt');
  await expect(catalog.locator('details')).toContainText('Mindestens eine Galerie hat Downloads abgeschaltet');
  await page.getByLabel('Language / Sprache').selectOption('en');
  await expect(catalog.locator('details')).toHaveCount(0);
  await expect(catalog).toContainText('No matching capabilities.');
  await catalog.getByRole('searchbox').fill('restricted');
  await expect(catalog.locator('details')).toHaveCount(1);
  await expect(catalog.locator('details')).toContainText('Gallery downloads restricted');
  await page.getByLabel('Language / Sprache').selectOption('de');
  await catalog.getByRole('searchbox').fill('gallery_feedback_likes');
  await expect(catalog.locator('details')).toHaveCount(1);
  await catalog.locator('summary').click();
  await expect(catalog).toContainText('tatsächliche Nutzung wird nicht erfasst');
  await page.getByLabel('Language / Sprache').selectOption('en');
  await unlock(page, collector);
  await page.getByPlaceholder('Search features…').fill('gallery_guest_uploads');
  await expect(page.locator('.adoption-feature')).toHaveCount(1);
  await expect(page.locator('.adoption-feature')).toContainText('Actual use is not collected.');
  await expect(page.locator('.adoption-feature')).toContainText('0 yes · 1 no · 0 unknown');
  await expect(page.locator('.adoption-feature').getByRole('meter')).toHaveCount(1);
  await page.getByPlaceholder('Search features…').fill('OAuth');
  await expect(page.locator('.adoption-feature').getByRole('meter', { name: /Used since consent|configuration|Enabled/i })).toHaveCount(2);
});
test('partial legacy reports do not dilute percentages or turn missing totals into zero', async ({ page, collector }) => {
  const id = p.generateIdentity();
  const now = new Date();
  for (const [action, sequence, payload] of [
    ['register', 0, { consent_version: 'usage-consent.v1' }],
    ['report', 1, { report_date: now.toISOString().slice(0, 10), generated_at: now.toISOString(), features: { crm: { used: true } } }],
  ] as const) {
    await collector.c.receive(signedEnvelope(p.makePacket(id, action, sequence, payload, 'usage.v1'), id, now));
  }
  await unlock(page, collector);
  const history = page.locator('.usage-history');
  await history.locator(".history-options > summary").click();
  await history.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('layouts');
  await history.getByRole('combobox', { name: 'Display', exact: true }).selectOption('percent');
  await history.getByText('Show values as a table', { exact: true }).click();
  await expect(history.locator('tbody tr').last()).toContainText('100% (1/1)');
  await history.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('versions');
  await expect(history.locator('tbody tr').last()).toContainText('100% (1/1)');
  await history.getByRole('combobox', { name: 'Reporters', exact: true }).selectOption('own');
  // Log in as the sparse reporter to exercise the real missing-field response.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await collector.send('delete', 0);
  await unlock(page, { ...collector, identity: id });
  for (const title of ['PicPeak versions', 'Layouts in use']) {
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await expect(panel).toContainText('Not reported');
    await expect(panel).not.toContainText('Waiting for the first report.');
  }
  const ownHistory = page.locator('.usage-history');
  await ownHistory.locator(".history-options > summary").click();
  await ownHistory.getByRole('combobox', { name: 'Reporters', exact: true }).selectOption('own');
  await ownHistory.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('photos');
  await ownHistory.getByText('Show values as a table', { exact: true }).click();
  await expect(ownHistory.locator('tbody tr').last()).toContainText('Not reported');
  await page.getByLabel('Language / Sprache').selectOption('de');
  await expect(ownHistory.locator('tbody tr').last()).toContainText('Nicht gemeldet');
});

test('old allowed-downloads and v4 restrictions stay separately selectable with honest history denominators', async ({ page, collector }) => {
  const legacy = p.generateIdentity(), now = new Date();
  for (const [action, sequence, payload] of [
    ['register', 0, { consent_version: 'usage-consent.v3' }],
    ['report', 1, { report_date: now.toISOString().slice(0, 10), generated_at: now.toISOString(), features: { gallery_downloads: { configured: true } } }],
  ] as const) await collector.c.receive(signedEnvelope(p.makePacket(legacy, action, sequence, payload, 'usage.v3'), legacy, now));
  await page.goto(`${collector.url}/transparency`);
  const catalog = page.locator('#feature-catalog');
  await catalog.getByRole('searchbox').fill('gallery_downloads');
  await expect(catalog.locator('details')).toHaveCount(1);
  await expect(catalog).toContainText('Gallery downloads restricted');
  await unlock(page, collector);
  await page.getByPlaceholder('Search features…').fill('gallery_downloads');
  await expect(page.locator('.adoption-feature')).toHaveCount(2);
  await expect(page.locator('.adoption-feature').filter({ hasText: 'Gallery downloads restricted' })).toContainText('0 yes · 1 no · 1 unknown');
  const chart = page.locator('.usage-history');
  await chart.locator(".history-options > summary").click();
  await chart.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('configured');
  const feature = chart.getByRole('combobox', { name: 'Capability', exact: true });
  await expect(feature.locator('option')).toHaveCount(126);
  await chart.getByRole('combobox', { name: 'Display', exact: true }).selectOption('percent');
  await chart.getByText('Show values as a table', { exact: true }).click();
  await feature.selectOption('gallery_downloads');
  await expect(chart.locator('tbody tr').last()).toContainText('100% (1/1)');
  await feature.selectOption('gallery_downloads_restricted');
  await expect(chart.locator('tbody tr').last()).toContainText('0% (0/1)');
  await expect(chart).toContainText('Older values are never inverted or converted');
  await page.getByLabel('Language / Sprache').selectOption('de');
  await expect(chart).toContainText('Galerie-Downloads eingeschränkt');
  await expect(chart.getByRole('heading', { name: 'Verfügbarkeit / Konfiguration · Galerie-Downloads eingeschränkt', exact: true })).toBeVisible();
  const germanFeature = chart.getByRole('combobox', { name: 'Funktion', exact: true });
  await expect(germanFeature.locator('option')).toHaveCount(126);
  await germanFeature.selectOption('gallery_downloads');
  await expect(chart.getByRole('heading', { name: 'Verfügbarkeit / Konfiguration · Galerie-Downloads erlaubt', exact: true })).toBeVisible();
  await expect(chart.locator('tbody tr').last()).toContainText('100% (1/1)');
});

async function holdResponse(page: Page, pattern: string) {
  let release!: () => void, ready!: () => void, done!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    done = resolve;
  });
  await page.route(pattern, async (route) => {
    const response = await route.fetch();
    ready();
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* cancellation is expected after logout */
    } finally {
      done();
    }
  });
  return {
    reached,
    release: async () => {
      release();
      await finished;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    },
  };
}

test("S01: a late raw-packet response cannot restore data or the hash after sign-out", async ({
  page,
  collector,
}) => {
  await unlock(page, collector);
  const held = await holdResponse(page, "**/api/participant/packets");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Your packets" })
    .click();
  await held.reached;
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Installation lookup hash")).toBeVisible();
  await held.release();
  await expect(
    page.getByRole("button", { name: "Download all as JSON" }),
  ).toHaveCount(0);
  await expect(page.locator("pre")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(
    collector.identity.installation_id,
  );
});

test("S01: signing out also cancels a pending authenticated file save", async ({
  page,
  collector,
}) => {
  await unlock(page, collector);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Your packets" })
    .click();
  await expect(
    page.getByRole("heading", { name: "1 report shown" }),
  ).toBeVisible();
  const held = await holdResponse(page, "**/api/participant/raw-export");
  const downloads: unknown[] = [];
  page.on("download", (value) => downloads.push(value));
  await page.getByRole("button", { name: "Download all as JSON" }).click();
  await held.reached;
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await held.release();
  expect(downloads).toHaveLength(0);
  await expect(page.locator("pre")).toHaveCount(0);
});

test("S01: a late maintainer reload cannot restore private inbox state after logout", async ({
  page,
  collector,
}) => {
  await page.goto(`${collector.url}/maintainer`);
  await page.getByLabel("Maintainer access token").fill(SECRET);
  await page.getByRole("button", { name: "Open maintainer workspace" }).click();
  await expect(
    page.getByRole("heading", { name: "Synthetic request", exact: true }),
  ).toBeVisible();
  const held = await holdResponse(page, "**/api/maintainer/feedback");
  await page.getByRole("button", { name: "Save review" }).click();
  await held.reached;
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await held.release();
  await expect(page.getByLabel("Maintainer access token")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Synthetic request", exact: true }),
  ).toHaveCount(0);
});

test("T03/T04: raw download contains all reports and a dated audit receipt", async ({
  page,
  collector,
}) => {
  await unlock(page, collector);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Your packets" })
    .click();
  await expect(
    page.getByRole("heading", { name: "1 report shown" }),
  ).toBeVisible();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download all as JSON" }).click();
  const download = await downloading;
  const value = JSON.parse(await fs.readFile((await download.path())!, "utf8"));
  expect(value.installation_id).toBe(collector.identity.installation_id);
  expect(value.packets).toHaveLength(1);
  expect(value.export_receipt.packet_count).toBe(1);
  expect(value.export_receipt.scope).toBe("unique accepted usage reports");
  expect(value.export_receipt.exported_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});

test("stored HTML remains text and the portal loads no third-party resources", async ({
  page,
  collector,
}) => {
  const external: string[] = [];
  page.on("request", (request) => {
    if (!request.url().startsWith(collector.url)) external.push(request.url());
  });
  await page.goto(`${collector.url}/requests`);
  await expect(page.getByText(html, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Boolean((window as any).__injected))).toBe(
    false,
  );
  expect(external).toEqual([]);
});

test("S04: bounded public lists remain fully navigable", async ({
  page,
  collector,
}) => {
  await collector.db.batchInsert(
    "feedback",
    Array.from({ length: 205 }, (_, n) => ({
      id: crypto.randomUUID(),
      installation_id: collector.identity.installation_id,
      kind: "feature_request",
      title: `Synthetic page ${n}`,
      body: "Pagination",
      name: "",
      allow_public: 1,
      allow_marketing: 0,
      published: 1,
      status: "open",
      created_at: new Date().toISOString(),
    })),
    50,
  );
  await page.goto(`${collector.url}/requests`);
  await expect(page.locator("article.request")).toHaveCount(200);
  await page.getByRole("button", { name: "Load more requests" }).click();
  await expect(page.locator("article.request")).toHaveCount(206);
  await expect(
    page.getByRole("button", { name: "Load more requests" }),
  ).toHaveCount(0);
});

test("session sign-in keeps reading after the original voting deadline and clears both credentials on sign-out", async ({ page, collector }) => {
  const session = await collector.send("session", 3);
  // Opening a ten-minute-old session must not grant another fifteen minutes.
  collector.clock.offset += 10 * 60 * 1000;
  await page.clock.install({ time: new Date(Date.now() + collector.clock.offset) });
  const readingCredentials: string[] = [];
  page.on("request", request => {
    if (/\/api\/participant\/(summary|history)$/.test(new URL(request.url()).pathname)) {
      readingCredentials.push(request.headers().authorization);
    }
  });
  await page.goto(`${collector.url}/#connect=${session.session_token}`);
  await expect(page.getByText("You are connected for voting.", { exact: true })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Your packets", exact: true }).click();
  await expect(page.getByRole("heading", { name: "1 report shown" })).toBeVisible();
  await expect(page.getByLabel("Installation lookup hash")).toHaveCount(0);
  await nav.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What’s being used" })).toBeVisible();
  await page.locator(".history-options > summary").click();
  await page.locator(".usage-history").getByRole("combobox", { name: "Reporters", exact: true }).selectOption("own");
  collector.clock.offset += 5 * 60 * 1000 + 2000;
  await page.clock.fastForward(5 * 60 * 1000 + 2000);
  await expect(nav.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await nav.getByRole("link", { name: "Feature requests", exact: true }).click();
  await expect(page.getByText("Voting needs a connected session.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Vote for Synthetic request", exact: true })).toBeDisabled();
  await nav.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What’s being used" })).toBeVisible();
  expect(readingCredentials.length).toBeGreaterThan(1);
  expect(readingCredentials.every(value => value === `Bearer ${collector.identity.installation_id}`)).toBe(true);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ""]);
  await nav.getByRole("link", { name: "Your packets", exact: true }).click();
  await expect(page.getByRole("heading", { name: "1 report shown" })).toBeVisible();
  await nav.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Installation lookup hash")).toBeVisible();
  await nav.getByRole("link", { name: "Feature requests", exact: true }).click();
  await expect(page.getByText("Voting needs a connected session.", { exact: true })).toBeVisible();
  const fresh = await collector.send("session", 4);
  await page.goto(`${collector.url}/#connect=${fresh.session_token}`);
  await expect(page.getByText("You are connected for voting.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(nav.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
  await nav.getByRole("link", { name: "Your packets", exact: true }).click();
  await expect(page.getByLabel("Installation lookup hash")).toBeVisible();
});

test("an expired vote removes voting access without discarding the reading hash", async ({ page, collector }) => {
  const session = await collector.send("session", 3);
  await page.goto(`${collector.url}/#connect=${session.session_token}`);
  await expect(page.getByText("You are connected for voting.", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Feature requests", exact: true }).click();
  const vote = page.getByRole("button", { name: "Vote for Synthetic request", exact: true });
  await expect(vote).toBeEnabled();
  // The server expires first (clock skew or a suspended browser timer).
  collector.clock.offset += 16 * 60 * 1000;
  await vote.click();
  await expect(page.getByText("Voting needs a connected session.", { exact: true })).toBeVisible();
  await expect(vote).toBeDisabled();
  await page.getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What’s being used" })).toBeVisible();
});

test("an expired connect link never unlocks reading or voting", async ({ page, collector }) => {
  const session = await collector.send("session", 3);
  collector.clock.offset += 16 * 60 * 1000;
  await page.goto(`${collector.url}/#connect=${session.session_token}`);
  await expect(page.getByRole("alert")).toContainText("expired or is invalid");
  expect(new URL(page.url()).hash).toBe("");
  await expect(page.getByLabel("Installation lookup hash")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
});

test("a late connect response cannot restore either credential after manual sign-in and sign-out", async ({ page, collector }) => {
  const session = await collector.send("session", 3);
  const held = await holdResponse(page, "**/api/participant/session");
  await page.goto(`${collector.url}/#connect=${session.session_token}`);
  await held.reached;
  await page.getByLabel("Installation lookup hash").fill(collector.identity.installation_id);
  await page.getByRole("button", { name: "Open the dashboard", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What’s being used" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await held.release();
  await expect(page.getByLabel("Installation lookup hash")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

async function seedHistory(collector: any) {
  const second = p.generateIdentity();
  await collector.c.receive(p.signPacket(p.makePacket(second, "register", 0, { consent_version: p.CURRENT_CONSENT_VERSION }), second));
  const date = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  for (const [identity, ago, used] of [
    [collector.identity, 60, false], [collector.identity, 2, false],
    [collector.identity, 1, true], [second, 2, false], [second, 0, true],
  ] as const) {
    const envelope = p.signPacket(p.makePacket(identity, "report", 1, {
      picpeak_version: ago > 1 ? "1.1.0" : "1.2.3", report_date: date(ago),
      ...currentTotals(),
      generated_at: `${date(ago)}T12:00:00.000Z`, gallery_layouts: ["grid"],
      features: { ...p.emptyFeatures(), crm: { configured: used, used, used_30d: used } },
    }), identity);
    await collector.db("reports").insert({
      packet_id: envelope.packet.packet_id, installation_id: identity.installation_id,
      report_date: date(ago), raw: JSON.stringify(envelope), received_at: `${date(ago)}T12:00:00.000Z`,
    });
  }
  await collector.c.bumpRevision(collector.db);
  return { second, date };
}

for (const width of [1280, 390]) test(`inventory at ${width}px: totals, unknown history, own scope and German labels`, async ({ page, collector }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const { date } = await seedHistory(collector);
  // Give the second reporter a nonzero inventory today; the original reporter
  // has an explicitly reported zero. Make the earliest retained report v2 so
  // the graph must show a gap, not zero, before inventory consent existed.
  const rows = await collector.db('reports').select('*');
  for (const row of rows) {
    const e = JSON.parse(row.raw);
    if (row.report_date === date(60)) {
      e.packet.schema_version = 'usage.v2';
      e.packet.payload.features = p.emptyFeatures('usage.v2');
      delete e.packet.payload.inventory;
    } else if (row.report_date === date(0) && row.installation_id !== collector.identity.installation_id) {
      e.packet.payload.inventory = { galleries: 12, photos: 125 };
    }
    await collector.db('reports').where({ packet_id: row.packet_id }).update({ raw: JSON.stringify(e) });
  }
  await collector.c.bumpRevision(collector.db);
  await unlock(page, collector);
  const chart = page.locator('.usage-history');
  await chart.locator(".history-options > summary").click();
  await chart.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('photos');
  await chart.getByText('Show values as a table', { exact: true }).click();
  await expect(chart.getByRole('row').last().getByRole('cell').nth(3)).toHaveText('125');
  await expect(chart.getByRole('row').last().getByRole('cell').nth(4)).toHaveText('2');
  await expect(chart.getByRole('combobox', { name: 'Display', exact: true })).toHaveCount(0);
  await chart.getByRole('combobox', { name: 'Reporters', exact: true }).selectOption('own');
  await expect(chart.getByRole('row').last().getByRole('cell').nth(3)).toHaveText('0');
  await chart.getByRole('combobox', { name: 'Date range', exact: true }).selectOption('all');
  await expect(chart.getByRole('row').nth(1).getByRole('cell').nth(3)).toHaveText('Not reported');
  await page.getByLabel('Language / Sprache').selectOption('de');
  await expect(chart.getByRole('columnheader', { name: 'Gespeicherte Fotoeinträge', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await chart.screenshot({ path: testInfo.outputPath(`inventory-${width}.png`) });
});

for (const width of [1280, 390]) {
  test(`history at ${width}px: participant compares all reporters with own and exports the complete selected range`, async ({ page, collector }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const { date } = await seedHistory(collector);
    await unlock(page, collector);
    const chart = page.locator(".usage-history");
    await chart.locator(".history-options > summary").click();
    await chart.getByRole("combobox", { name: "Metric", exact: true }).selectOption("used");
    await chart.getByRole("combobox", { name: "Capability", exact: true }).selectOption("crm");
    await chart.getByText("Show values as a table", { exact: true }).click();
    await expect(chart.getByRole("row").last()).toContainText("50% (1/2)");
    await chart.getByRole("combobox", { name: "Reporters", exact: true }).selectOption("own");
    await expect(chart.getByRole("row").last()).toContainText("0% (0/1)");
    await chart.getByRole("combobox", { name: "Reporters", exact: true }).selectOption("all");
    await expect(chart.getByRole("row").last()).toContainText("50% (1/2)");
    await chart.getByRole("combobox", { name: "Capability", exact: true }).selectOption("gallery_guest_uploads");
    await expect(chart).toContainText("Actual use is not collected for this capability");
    await chart.getByRole("combobox", { name: "Metric", exact: true }).selectOption("reporters");
    await chart.getByRole("combobox", { name: "Date range", exact: true }).selectOption("all");
    await expect(chart.getByRole("combobox", { name: "Group by", exact: true })).toHaveValue("month");
    await expect(chart.getByRole("row").nth(1)).toContainText(date(60));
    const downloading = page.waitForEvent("download");
    await chart.getByRole("button", { name: "Download history (JSON)", exact: true }).click();
    const value = JSON.parse(await fs.readFile((await (await downloading).path())!, "utf8"));
    expect(value.from).toBe(date(60));
    expect(value.points.reduce((n: number, point: any) => n + point.reports, 0)).toBe(6);
    expect(JSON.stringify(value)).not.toContain(collector.identity.installation_id);
    await page.getByLabel("Language / Sprache").selectOption("de");
    await expect(chart.getByRole("heading", { name: "Nutzung im Zeitverlauf" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await chart.screenshot({ path: testInfo.outputPath(`participant-history-${width}.png`) });
  });

  test(`maintainer at ${width}px: no participant login needed for all reporters, raw reports and complete export`, async ({ page, collector }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await seedHistory(collector);
    await page.goto(`${collector.url}/maintainer`);
    await page.getByLabel("Maintainer access token").fill(SECRET);
    await page.getByRole("button", { name: "Open maintainer workspace" }).click();
    await expect(page.getByRole("heading", { name: "Reporter directory", exact: true })).toBeVisible();
    const rows = page.locator(".reporter-directory table tbody tr");
    await expect(rows).toHaveCount(2);
    await rows.filter({ hasText: collector.identity.installation_id }).getByRole("button", { name: "Inspect reporter" }).click();
    const detail = page.locator(".reporter-details");
    await expect(detail.locator("details")).toHaveCount(5);
    await detail.locator("details").nth(1).locator("summary").click();
    await expect(detail.locator("pre").last()).toContainText('"signature_verified": true');
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export all contributions (NDJSON)" }).click();
    const exported = await fs.readFile((await (await downloading).path())!, "utf8");
    const records = exported.trim().split("\n").map((line: string) => JSON.parse(line));
    expect(records.filter((row: any) => row.type === "reporter")).toHaveLength(2);
    expect(records.filter((row: any) => row.type === "report")).toHaveLength(6);
    expect(records.at(-1).type).toBe("export_receipt");
    await page.getByLabel("Language / Sprache").selectOption("de");
    await expect(page.getByRole("heading", { name: "Alle gemeldeten Daten" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator(".maintainer-data").screenshot({ path: testInfo.outputPath(`maintainer-data-${width}.png`) });
    await page.getByRole("button", { name: "Abmelden", exact: true }).click();
    await expect(page.locator(".maintainer-data")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(collector.identity.installation_id);
  });
}

test("a pending maintainer export is cancelled on sign-out", async ({ page, collector }) => {
  await page.goto(`${collector.url}/maintainer`);
  await page.getByLabel("Maintainer access token").fill(SECRET);
  await page.getByRole("button", { name: "Open maintainer workspace" }).click();
  await expect(page.getByRole("heading", { name: "Reporter directory" })).toBeVisible();
  const held = await holdResponse(page, "**/api/maintainer/export");
  const downloads: unknown[] = [];
  page.on("download", (value) => downloads.push(value));
  await page.getByRole("button", { name: "Export all contributions (NDJSON)" }).click();
  await held.reached;
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await held.release();
  expect(downloads).toHaveLength(0);
  await expect(page.locator(".maintainer-data")).toHaveCount(0);
});

async function seedAdoption(collector: any) {
  const now = new Date();
  for (const [index, version] of ['usage.v4', 'usage.v4', 'usage.v1'].entries()) {
    const identity = p.generateIdentity();
    const payload = {
      report_date: now.toISOString().slice(0, 10), generated_at: now.toISOString(),
      ...(version === 'usage.v4' ? {
        picpeak_version: '1.2.3', gallery_layouts: ['grid'], inventory: { galleries: 12, photos: 450 },
        features: { ...p.emptyFeatures(version), crm: { configured: true, used: true }, video_uploads: { configured: true, used: true }, crm_quotes: { configured: true, used: index === 0 } },
      } : { features: { crm: { used: true }, crm_quotes: { used: true } } }),
    };
    for (const [action, sequence, value] of [
      ['register', 0, { consent_version: p.CONSENT_VERSIONS[version] }],
      ['report', 1, payload],
    ] as const) await collector.c.receive(signedEnvelope(p.makePacket(identity, action, sequence, value, version), identity, now));
  }
}

for (const width of [1280, 390]) test(`feature overview at ${width}px: ranks adoption, keeps unknown distinct and opens trends directly in EN/DE`, async ({ page, collector }, testInfo) => {
  await seedAdoption(collector);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${collector.url}/maintainer`);
  const language = page.getByLabel('Language / Sprache');
  const languageBox = await language.boundingBox();
  const formBox = await page.locator('form.lookup').boundingBox();
  expect(formBox!.y - languageBox!.y - languageBox!.height).toBeGreaterThanOrEqual(20);
  await page.screenshot({ path: testInfo.outputPath(`maintainer-login-${width}.png`), fullPage: true });
  await page.getByLabel('Maintainer access token').fill(SECRET);
  await page.getByRole('button', { name: 'Open maintainer workspace' }).click();
  const overview = page.locator('.adoption-overview');
  const features = overview.getByRole('article');
  await expect(features).toHaveCount(8);
  await expect(features.first()).toHaveAccessibleName('Client management');
  const crm = features.first();
  await expect(crm.getByRole('meter', { name: 'Used since consent', exact: true })).toHaveAttribute('aria-valuenow', '75');
  await expect(crm).toContainText('2 yes · 1 no · 1 unknown');
  await expect(crm).toContainText('3 yes · 1 no · 0 unknown');
  await expect(crm.locator('.status')).toHaveText('In use');
  await expect(overview.locator('.adoption-stats')).toContainText('Active installations');
  // All four seeded installations reported today, so both populations agree.
  await expect(overview).toContainText('4 of 4 installations reported in this window');
  await expect(page.locator('.history-options')).not.toHaveAttribute('open');
  await expect(page.locator('.usage-history').getByRole('combobox', { name: 'Metric', exact: true })).not.toBeVisible();
  await overview.screenshot({ path: testInfo.outputPath(`feature-overview-en-${width}.png`) });
  await overview.getByRole('button', { name: 'Used by a majority', exact: false }).click();
  // Quotes are used by exactly half of those answering, so not a majority.
  await expect(features).toHaveCount(2);
  await expect(features.nth(1)).toHaveAccessibleName('Admin video uploads');
  // CRM is used everywhere and quotes by half: neither is "not seen".
  await overview.getByRole('button', { name: 'Not seen anywhere', exact: false }).click();
  await expect(features.filter({ hasText: 'Client management' })).toHaveCount(0);
  await expect(overview.getByRole('article', { name: 'Quotes', exact: true })).toHaveCount(0);
  await expect(features.first().locator('.status')).toHaveText('Not seen anywhere');
  // Nothing is configured but unused in this seed.
  await overview.getByRole('button', { name: 'Configured, not used', exact: false }).click();
  await expect(features).toHaveCount(0);
  await overview.getByRole('button', { name: 'Configuration only', exact: false }).click();
  await expect(features).toHaveCount(41);
  await expect(features.filter({ hasText: 'Actual use is not collected.' })).toHaveCount(41);
  await overview.getByRole('button', { name: 'All features', exact: false }).click();
  // The area layout shows every current feature under its catalog category.
  await overview.getByRole('button', { name: 'By area', exact: true }).click();
  await expect(features).toHaveCount(119);
  const crmArea = overview.getByRole('region', { name: 'Clients and CRM', exact: true });
  await expect(crmArea.getByRole('article', { name: 'Client management', exact: true })).toHaveCount(1);
  await expect(crmArea.getByRole('heading', { level: 3 }).first()).toContainText('of 25 in use or configured');
  await overview.getByRole('button', { name: 'Ranked', exact: true }).click();
  await overview.getByRole('button', { name: 'Show all 119 features', exact: true }).click();
  await expect(features).toHaveCount(119);
  await overview.getByRole('button', { name: 'Show the top 8', exact: true }).click();
  await expect(features).toHaveCount(8);
  await overview.getByRole('searchbox').fill('gallery_downloads');
  await expect(features).toHaveCount(2);
  const legacy = features.filter({ hasText: 'Older reports only' });
  await expect(legacy).toContainText('Not reported');
  await expect(legacy).toContainText('0 yes · 0 no · 4 unknown');
  await expect(legacy.getByRole('meter')).toHaveCount(0);
  await overview.getByRole('searchbox').fill('gallery_guest_uploads');
  await expect(features).toHaveCount(1);
  await expect(features).toContainText('Actual use is not collected.');
  await expect(features.getByRole('meter')).toHaveCount(1);
  await features.getByRole('button', { name: 'View trend', exact: false }).click();
  await expect(page.locator('.usage-history').getByRole('heading', { level: 3 })).toHaveText('Availability / configuration · Guest uploads enabled');
  await expect(page.locator('.usage-history')).toBeFocused();
  await language.selectOption('de');
  await overview.getByRole('searchbox').fill('CRM');
  await overview.getByRole('button', { name: 'Von der Mehrheit genutzt', exact: false }).click();
  await expect(features).toHaveCount(1);
  await expect(features).toContainText('2 ja · 1 nein · 1 unbekannt');
  await features.locator('summary').click();
  await expect(features.getByText(/Der Funktionsschalter clients ist effektiv aktiviert/)).toBeVisible();
  await features.getByRole('button', { name: 'Verlauf ansehen', exact: false }).click();
  await expect(page.locator('.usage-history').getByRole('heading', { level: 3 })).toHaveText('Seit Einwilligung genutzte Funktion · Kundenverwaltung');
  await expect(page.locator('.usage-history')).toContainText('Alle Installationen');
  await overview.getByRole('searchbox').fill('');
  await overview.getByRole('button', { name: 'Alle Funktionen', exact: false }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await overview.screenshot({ path: testInfo.outputPath(`feature-overview-de-${width}.png`) });
});

test('participant overview uses the same comparisons and returns an own-history drilldown to the community', async ({ page, collector }) => {
  await seedAdoption(collector);
  await unlock(page, collector);
  const overview = page.locator('.adoption-overview');
  const chart = page.locator('.usage-history');
  await chart.locator('.history-options > summary').click();
  await chart.getByRole('combobox', { name: 'Reporters', exact: true }).selectOption('own');
  await overview.getByRole('searchbox').fill('crm');
  await overview.getByRole('button', { name: 'View trend: Client management', exact: true }).click();
  await expect(chart.getByRole('combobox', { name: 'Reporters', exact: true })).toHaveValue('all');
  await expect(chart.getByRole('heading', { level: 3 })).toHaveText('Capability used since consent · Client management');
  // Repeat the shortcut after manually changing a metric: it must still work.
  await chart.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('reporters');
  await overview.getByRole('button', { name: 'View trend: Client management', exact: true }).click();
  await expect(chart.getByRole('combobox', { name: 'Metric', exact: true })).toHaveValue('used');
});

test('maintainer overview handles an empty community and cancels a pending summary on sign-out', async ({ page, collector }) => {
  await collector.send('delete', 0);
  await page.goto(`${collector.url}/maintainer`);
  await page.getByLabel('Maintainer access token').fill(SECRET);
  await page.getByRole('button', { name: 'Open maintainer workspace' }).click();
  await expect(page.locator('.adoption-overview')).toContainText('The overview will appear when an installation sends its first report.');
  await expect(page.locator('.adoption-feature')).toHaveCount(0);
  const held = await holdResponse(page, '**/api/maintainer/summary');
  await page.getByRole('button', { name: 'Reload data', exact: true }).click();
  await held.reached;
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await held.release();
  await expect(page.locator('.adoption-overview')).toHaveCount(0);
});

for (const width of [1280, 390]) test(`v5 at ${width}px distinguishes built-in availability, editing, delivery and historical answers`, async ({ page, collector }, testInfo) => {
  const now = new Date();
  for (const version of ['usage.v4', 'usage.v5']) {
    const id = p.generateIdentity();
    const features = version === 'usage.v4'
      ? { cms: { configured: true, used: true }, email_templates: { configured: true, used: true } }
      : { ...p.emptyFeatures(version), cms_content_editing: { configured: true, used: true },
        email_template_editing: { configured: true, used: false }, email_template_delivery: { configured: true, used: true } };
    for (const [action, sequence, payload] of [
      ['register', 0, { consent_version: p.CONSENT_VERSIONS[version] }],
      ['report', 1, { features, report_date: now.toISOString().slice(0, 10), generated_at: now.toISOString() }],
    ] as const) await collector.c.receive(signedEnvelope(p.makePacket(id, action, sequence, payload, version), id, now));
  }
  await page.setViewportSize({ width, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${collector.url}/maintainer`);
  await page.getByLabel('Maintainer access token').fill(SECRET);
  await page.getByRole('button', { name: 'Open maintainer workspace' }).click();
  const overview = page.locator('.adoption-overview');
  await overview.getByRole('searchbox').fill('email_template_');
  const edited = overview.getByRole('article', { name: 'Email template customization', exact: true });
  const sent = overview.getByRole('article', { name: 'Emails sent using templates', exact: true });
  await expect(edited).toContainText('Built in');
  await expect(edited.getByRole('meter', { name: 'Used since consent', exact: true })).toHaveCount(1);
  await expect(edited.getByRole('meter', { name: 'Used since consent', exact: true })).toHaveAttribute('aria-valuenow', '0');
  await expect(edited).toContainText('0 yes · 2 no · 1 unknown');
  await expect(sent.getByRole('meter', { name: 'Used since consent', exact: true })).toHaveAttribute('aria-valuenow', '50');
  await expect(sent).toContainText('1 yes · 1 no · 1 unknown');
  await expect(overview.getByRole('article', { name: 'Email templates', exact: true })).toHaveCount(0);
  await overview.screenshot({ path: testInfo.outputPath(`v5-template-evidence-en-${width}.png`), animations: 'disabled' });
  await page.getByLabel('Language / Sprache').selectOption('de');
  await expect(overview).toContainText('Fest integriert');
  await expect(overview).toContainText('Annahme durch den Mailtransport belegt weder Empfang noch Lesen.');
  await overview.screenshot({ path: testInfo.outputPath(`v5-template-evidence-de-${width}.png`), animations: 'disabled' });
  await overview.getByRole('searchbox').fill('');
  await overview.getByRole('button', { name: 'Von der Mehrheit genutzt', exact: false }).click();
  await expect(overview.getByRole('article')).toHaveCount(0); // Old broad editor answers must not inflate current adoption.
  await overview.getByRole('button', { name: 'Frühere Messungen', exact: false }).click();
  await expect(overview.getByRole('article')).toHaveCount(7);
  await expect(overview.getByRole('article', { name: 'E-Mail-Vorlagen', exact: true })).toContainText('Nur ältere Meldungen');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

for (const width of [1280, 390]) {
  test(`production threshold at ${width}px: a group of one shows no number and no dataset download`, async ({ page }, testInfo) => {
    const db = createDatabase({ DATABASE_PATH: ":memory:" });
    await migrate(db);
    const app = createApp({ db, maintainerToken: SECRET, disableRateLimit: true });
    const identity = p.generateIdentity(), now = new Date();
    for (const [action, sequence, payload] of [
      ["register", 0, { consent_version: p.CURRENT_CONSENT_VERSION }],
      ["report", 1, { picpeak_version: "3.999.0-beta.7", report_date: now.toISOString().slice(0, 10), generated_at: now.toISOString(),
        ...currentTotals({ galleries: 3, photos: 4321 }), gallery_layouts: ["masonry"],
        features: { ...p.emptyFeatures(), crm: { configured: true, used: true } } }],
    ] as const) await app.locals.collector.receive(signedEnvelope(p.makePacket(identity, action, sequence, payload), identity, now));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      await page.setViewportSize({ width, height: 1000 });
      await unlock(page, { url: `http://127.0.0.1:${server.address().port}`, identity });
      await expect(page.getByText("Numbers from fewer than 5 installations are not shown.")).toBeVisible();
      await page.getByPlaceholder("Search features…").fill("crm_quotes");
      await expect(page.locator(".adoption-feature").first()).toContainText("Fewer than five installations");
      await expect(page.locator(".adoption-feature").first()).not.toContainText("1 yes");
      await expect(page.getByRole("button", { name: /dataset/i })).toHaveCount(0);
      const body = await page.locator("main").textContent();
      for (const secret of ["3.999.0-beta.7", "4321", "4,321", "masonry"]) expect(body).not.toContain(secret);
      const chart = page.locator(".usage-history");
      await chart.locator(".history-options > summary").click();
      await chart.getByRole("combobox", { name: "Metric", exact: true }).selectOption("used");
      await chart.getByRole("combobox", { name: "Capability", exact: true }).selectOption("crm");
      await chart.getByText("Show values as a table", { exact: true }).click();
      await expect(chart.locator("tbody tr").last()).toContainText("Fewer than five installations (1)");
      await expect(chart.locator("tbody tr").last()).not.toContainText("null");
      await page.getByLabel("Language / Sprache").selectOption("de");
      await expect(page.getByText("Zahlen aus weniger als 5 Installationen werden nicht angezeigt.")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`threshold-de-${width}.png`), fullPage: true, animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(resolve));
      await db.destroy();
    }
  });
}

test('feature trend lines show the weekly share and the active window drops quiet installations', async ({ page, collector }, testInfo) => {
  const report = async (id: any, sequence: number, used: boolean, at: number) => {
    const date = new Date(at);
    await collector.c.receive(signedEnvelope(p.makePacket(id, 'report', sequence, {
      report_date: date.toISOString().slice(0, 10), generated_at: date.toISOString(),
      features: { ...p.emptyFeatures(), crm: { configured: true, used } },
    }), id, date));
  };
  const day = 86400000;
  const ids = [p.generateIdentity(), p.generateIdentity(), p.generateIdentity()];
  collector.clock.offset = -40 * day;
  const old = Date.now() + collector.clock.offset;
  for (const id of ids) await collector.c.receive(signedEnvelope(p.makePacket(id, 'register', 0, { consent_version: p.CURRENT_CONSENT_VERSION }), id, old));
  // The third installation reported once, 40 days ago, and went quiet.
  await report(ids[2], 1, true, old);
  collector.clock.offset = -14 * day;
  await report(ids[0], 1, false, Date.now() + collector.clock.offset);
  await report(ids[1], 1, false, Date.now() + collector.clock.offset);
  collector.clock.offset = 0;
  await report(ids[0], 2, true, Date.now());
  await page.goto(`${collector.url}/maintainer`);
  await page.getByLabel('Maintainer access token').fill(SECRET);
  await page.getByRole('button', { name: 'Open maintainer workspace' }).click();
  const overview = page.locator('.adoption-overview');
  await overview.getByRole('searchbox').fill('crm');
  const crm = overview.getByRole('article', { name: 'Client management', exact: true });
  // The fixture's own installation plus ids[0] and ids[1] are active; ids[2] is not.
  await expect(overview).toContainText('3 of 4 installations reported in this window');
  await expect(crm).toContainText('1 yes · 2 no · 0 unknown');
  // Weekly share among installations answering that week: the quiet
  // installation's 100% six weeks ago, 0 of 2 two weeks ago, 1 of 2 now.
  await expect(crm.getByRole('img')).toHaveAccessibleName('Share over the last 12 weeks: 100% to 50%');
  await overview.getByRole('button', { name: 'All reporters', exact: true }).click();
  await expect(crm).toContainText('2 yes · 2 no · 0 unknown');
  await overview.screenshot({ path: testInfo.outputPath('feature-trend-en-1280.png') });
});

for (const width of [1280, 390]) test(`usage.v7 at ${width}px: volumes, block lists and 30-day use`, async ({ page, collector }, testInfo) => {
  const now = new Date();
  const zip = [0, 3, 0, 40, 7];
  for (let n = 0; n < 5; n++) {
    const id = p.generateIdentity();
    const totals = currentTotals({ videos: n * 10, customers: 20 + n, website_pages: n > 2 ? 4 : 0 },
      { guest_zip_downloads: zip[n], guest_downloads: 100 + n, portal_logins: n > 1 ? 5 : 0 });
    for (const [action, sequence, payload] of [
      ['register', 0, { consent_version: p.CURRENT_CONSENT_VERSION }],
      ['report', 1, { report_date: now.toISOString().slice(0, 10), generated_at: now.toISOString(), gallery_layouts: ['grid'], ...totals,
        website_blocks: n < 4 ? ['hero', 'gallery'] : ['hero', 'customHtml'], project_parts: ['brief', 'hours'],
        features: { ...p.emptyFeatures(), website_builder: { configured: true, used: true, used_30d: n > 1 },
          crm_booking: { configured: true, used: n > 0, used_30d: false } } }],
    ] as const) await collector.c.receive(signedEnvelope(p.makePacket(id, action, sequence, payload), id, now));
  }
  await page.setViewportSize({ width, height: 1000 });
  await unlock(page, collector);
  const overview = page.locator('.adoption-overview');
  await overview.getByRole('searchbox').fill('website_builder');
  const builder = overview.getByRole('article', { name: 'Website builder', exact: true });
  await expect(builder.getByRole('meter', { name: 'Used in the last 30 days', exact: true })).toHaveAttribute('aria-valuenow', '50');
  await expect(builder.locator('.status')).toHaveText('In use');
  // Booked before, nobody in the last 30 days: no longer "in use".
  await overview.getByRole('searchbox').fill('crm_booking');
  await expect(overview.getByRole('article', { name: 'Booking requests', exact: true }).locator('.status')).toHaveText('Used before, not in 30 days');
  const volumes = page.locator('.volumes');
  const zipRow = volumes.getByRole('row', { name: /ZIP downloads, last 30 days/ });
  // The fixture's own installation reports zeros, so six answer the totals.
  await expect(zipRow).toContainText('50%');
  await expect(zipRow).toContainText('3 / 6');
  await expect(zipRow.getByRole('cell').last()).toHaveText('50');
  const blocks = page.getByRole('region', { name: 'Website block types in use', exact: true });
  await expect(blocks).toContainText('hero');
  // This fixture runs with a group size of 1; folding below five is pinned
  // with the production threshold in test/v7.test.js.
  await expect(blocks).toContainText('customHtml1 / 6');
  await page.screenshot({ path: testInfo.outputPath(`v7-participant-${width}.png`), fullPage: true, animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
