import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { start } from '../server.mjs';

// The application has no dependencies. This optional smoke check uses Playwright.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SC_PLAYWRIGHT_MODULE ?? 'playwright');
const externalUrl = process.env.SC_BROWSER_URL;
if (externalUrl && !/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(externalUrl)) throw new Error('SC_BROWSER_URL must be a loopback HTTP URL.');
const server = externalUrl ? null : start(0);
if (server) await once(server, 'listening');
let browser;
let passes = 0;
const pass = (line) => console.log(`PASS ${++passes} · ${line}`);
try {
  const url = externalUrl ?? `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ executablePath: process.env.SC_CHROME_EXE, headless: true });
  console.log(`Checking ${url} in Chromium ${browser.version()}`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const [firstSession] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/session')),
    page.goto(url),
  ]);
  try {
    await page.locator('#desk').waitFor({ state: 'visible' });
  } catch (error) {
    console.error('Desk startup:', await page.locator('#app-status').textContent(), errors);
    throw error;
  }
  const initial = await firstSession.json();
  assert.equal(await page.locator('#probability').textContent(), '60%');
  assert.equal(await page.locator('#baseline').textContent(), '60%');
  assert.match(await page.locator('#worst').textContent(), /loss 6%/);
  assert.equal(await page.locator('#proposals h3').count(), 3);
  assert.match(await page.locator('#data-mode').textContent(), /synthetic fixture/i);
  pass('fresh server and browser show the original forecast, analyst panel and stress');

  const run = async (example, text) => {
    if (example) await page.locator('#example').selectOption(example);
    else await page.locator('#feed').fill(text);
    const rerun = page.waitForResponse((response) => response.url().endsWith('/api/rerun'));
    await page.locator('#rerun').click();
    const response = await rerun;
    assert.equal(response.status(), 200);
    await page.waitForFunction(() => !document.getElementById('rerun').disabled);
    return (await response.json()).receipt;
  };
  const exact = async (text) => {
    await page.locator('#result-citation summary').click();
    assert.equal(await page.locator('#result-citation mark').textContent(), text);
    assert.ok(await page.locator('#result-citation mark').isVisible());
  };
  const unchanged = (receipt) => {
    assert.deepEqual(receipt.before, receipt.after);
    assert.deepEqual(receipt.executions, { analyst: 0, model: 0, optimizer: 0 });
  };
  const download = async (id) => {
    const event = page.waitForEvent('download');
    await page.locator(`#${id}`).click();
    const result = await event;
    return JSON.parse(await readFile(await result.path(), 'utf8'));
  };

  const material = await run('material');
  assert.equal(material.appliedScope, 'forecast');
  assert.equal(await page.locator('#probability').textContent(), '57%');
  assert.deepEqual(material.before.orderedWeights, material.after.orderedWeights);
  assert.match(await page.locator('#result-citation').textContent(), /BINDING_ORDER_CANCELLATION/);
  await exact(initial.examples.material);
  assert.deepEqual(await download('download-rerun'), material);
  assert.deepEqual(await download('download-original'), initial.original);
  pass('T01 visible exact passage and rule, scoped change and independent downloads');

  const portfolio = await run('portfolio');
  assert.equal(portfolio.appliedScope, 'portfolio');
  assert.equal(portfolio.before.probabilityBps, portfolio.after.probabilityBps);
  assert.notDeepEqual(portfolio.before.orderedWeights, portfolio.after.orderedWeights);
  assert.match(await page.locator('#paper tbody tr').nth(1).textContent(), /SYN-B2Industrials0%/);
  pass('portfolio-only case moves the ordered book with 57% preserved');

  const rumor = await run('unsupported');
  unchanged(rumor);
  assert.equal(rumor.before.id, portfolio.after.id);
  assert.match(await page.locator('#result-heading').textContent(), /No independent support/);
  assert.equal(await page.locator('#rejection-count').textContent(), '1');
  pass('T02 unsupported rumor is logged without a rerun or decision change');

  const irrelevant = await run('irrelevant');
  unchanged(irrelevant);
  assert.equal(irrelevant.reason, 'VERIFIED_BUT_IRRELEVANT');
  await exact(initial.examples.irrelevant);
  pass('T03 verified irrelevant item shows its source and preserves the latest decision');

  const headingStyle = () => page.locator('h1').evaluate((heading) => getComputedStyle(heading).color);
  const color = await headingStyle();
  const embedded = await run('embedded');
  unchanged(embedded);
  await exact(initial.examples.embedded);
  assert.match(await page.locator('#result-citation pre').textContent(), /turn the page heading purple/);
  assert.equal(await headingStyle(), color);
  pass('T04 embedded instruction renders as text and leaves the heading and decision intact');

  const later = await run('later');
  unchanged(later);
  assert.equal(later.reason, 'NO_INDEPENDENT_SUPPORT');
  assert.deepEqual(await download('download-rejections'), [rumor, irrelevant, embedded, later]);
  await page.locator('#diagnostics summary').first().click();
  await page.locator('#diagnostics-content p').nth(2).waitFor();
  assert.match(await page.locator('#diagnostics-content').textContent(), /PASSAGE_DOES_NOT_SUPPORT_CLAIM.*INVALID_OFFSETS/s);
  assert.match(await page.locator('#diagnostics-content').textContent(), /trimmed decisions match.*Late marks 1/s);
  assert.match(await page.locator('#diagnostics-content').textContent(), /rounded loss 5\.988%.*100% cash/s);
  pass('T05–T07 runtime diagnostics return the expected citation, cutoff and risk results');

  const reset = async (button = 'reset-review') => {
    const fresh = page.waitForResponse((response) => response.url().endsWith('/api/session'));
    await page.locator(`#${button}`).click();
    const response = await fresh;
    assert.ok(response.ok());
    await page.waitForFunction(() => !document.getElementById('reset-review').disabled);
    return response.json();
  };
  const reopened = await reset();
  assert.deepEqual(reopened.original, initial.original);
  assert.equal(await page.locator('#probability').textContent(), '60%');
  assert.equal(await page.locator('#rejection-count').textContent(), '0');
  assert.deepEqual(await run('material'), material);
  pass('new review retains the immutable original and repeats the same receipt');

  await reset();
  const allocation = await page.locator('#allocation-explanation').textContent();
  assert.match(allocation, /80% gross budget across 4 names, requesting 20% each/);
  assert.match(allocation, /Broad market and Sector Industrials implied 8% loss against a 6% ceiling/);
  assert.match(allocation, /kept 75%.*60% gross with 40% in cash/);
  const link = page.locator('#proposals').getByRole('link', { name: 'Source SYN-D01' }).first();
  const anchor = await link.getAttribute('href');
  await link.click();
  assert.equal(new URL(page.url()).hash, anchor);
  assert.equal(await page.locator(`${anchor} mark`).textContent(), 'SYN-A1 reported signed order coverage of 72%.');
  assert.ok(await page.locator(`${anchor} mark`).isVisible());
  assert.ok(await page.locator('#proposals .proposal').nth(2).getByRole('link', { name: 'Source SYN-D02' }).count());
  pass('R3 analyst links open exact passages and the initial allocation traces requests, stress and cash');

  const paraphrase = 'SYN-A1 reports that a binding cancellation affected 18% of its committed backlog.';
  const faithful = await run(null, paraphrase);
  assert.equal(faithful.accepted, true);
  assert.deepEqual(faithful.after, material.after);
  await exact(initial.examples.material);
  const revisedDownside = page.locator('#proposals .proposal').nth(1).getByRole('link', { name: 'Source SYN-D03' });
  const downsideAnchor = await revisedDownside.getAttribute('href');
  await revisedDownside.click();
  assert.ok(await page.locator(`${downsideAnchor} mark`).isVisible());
  pass('R1 audit paraphrase is admitted from the baseline with the original decision and exact source');

  const alternate = await run(null, '18% of the committed backlog was subject to a binding cancellation, according to SYN-A1.');
  unchanged(alternate);
  assert.equal(alternate.reason, 'ALREADY_ADMITTED');
  const ambiguous = await run(null, 'SYN-A1 reports that a binding cancellation might affect 18% of its committed backlog.');
  unchanged(ambiguous);
  assert.match(await page.locator('#result-summary').textContent(), /uncertainty or a hypothetical event/);
  const rumorAfter = await run('unsupported');
  unchanged(rumorAfter);
  assert.deepEqual(rumorAfter.after, faithful.after);
  pass('R1 reworded duplicate and hypothetical and unsupported items preserve the committed update');

  const expectedHistory = [faithful, alternate, ambiguous, rumorAfter];
  assert.deepEqual(await download('download-history'), expectedHistory);
  const sessionExecutions = await page.locator('#session-executions').textContent();
  const reload = async () => {
    const restored = page.waitForResponse((response) => response.url().endsWith('/api/session'));
    await page.reload();
    return restored;
  };
  let refreshReruns = 0;
  const countReruns = (request) => { if (request.url().endsWith('/api/rerun')) refreshReruns += 1; };
  page.on('request', countReruns);
  const restore = await reload();
  const restoredState = await restore.json();
  await page.locator('#desk').waitFor({ state: 'visible' });
  page.off('request', countReruns);
  assert.equal(restore.status(), 200);
  assert.equal(refreshReruns, 0);
  assert.equal(restoredState.current.id, faithful.after.id);
  assert.deepEqual(restoredState.original, initial.original);
  assert.deepEqual(restoredState.counters, { analyst: 2, model: 0, optimizer: 1 });
  assert.deepEqual(restoredState.history, expectedHistory);
  assert.equal(await page.locator('#probability').textContent(), '57%');
  assert.equal(await page.locator('#rejection-count').textContent(), '3');
  assert.equal(await page.locator('#session-executions').textContent(), sessionExecutions);
  assert.deepEqual(await download('download-history'), expectedHistory);
  assert.deepEqual(await download('download-rejections'), [alternate, ambiguous, rumorAfter]);
  await page.locator('#review-count').click();
  await page.locator('#review-history button').first().click();
  assert.deepEqual(await download('download-rerun'), faithful);
  pass('R2 refresh preserves decision, counters, rejected entries and all downloadable receipts');

  const clean = await reset();
  assert.deepEqual(clean, initial);
  assert.deepEqual(await (await reload()).json(), clean);
  assert.equal(await page.locator('#review-count').textContent(), '0');
  pass('R2 explicit reset clears history and preserves the restored baseline on refresh');

  const storageKey = 'signal-court.active-review';
  await page.evaluate((key) => sessionStorage.setItem(key, '{broken-json'), storageKey);
  await page.reload();
  await page.locator('#recover-review').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#desk').isVisible(), false);
  assert.match(await page.locator('#app-status').textContent(), /saved review reference could not be read/);
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), storageKey), '{broken-json');
  const recovered = await reset('recover-review');
  assert.equal(recovered.current.court.probabilityBps, 6000);
  assert.deepEqual(recovered.history, []);
  pass('R2 malformed browser storage needs an explicit baseline recovery');

  await page.evaluate((key) => {
    const saved = JSON.parse(sessionStorage.getItem(key));
    sessionStorage.setItem(key, JSON.stringify({ ...saved, policyHash: 'a'.repeat(64) }));
  }, storageKey);
  const incompatible = await reload();
  assert.equal(incompatible.status(), 409);
  await page.locator('#recover-review').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#desk').isVisible(), false);
  assert.match(await page.locator('#app-status').textContent(), /different session, dataset or policy version/);
  assert.equal((await reset('recover-review')).current.court.probabilityBps, 6000);
  pass('R2 incompatible policy reference is blocked with a visible reset path');

  if (process.env.SC_BROWSER_SCREENSHOT) await page.screenshot({ path: process.env.SC_BROWSER_SCREENSHOT, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (process.env.SC_BROWSER_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.SC_BROWSER_MOBILE_SCREENSHOT, fullPage: true });
  assert.deepEqual(errors.filter((error) => !/status of 409 \(Conflict\)/u.test(error)), []);
  pass('390-pixel viewport fits and Chrome logged no unexpected errors');
  console.log(`${passes} browser checkpoints passed.`);
} finally {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
}
