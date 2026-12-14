// The tracker in a real browser, on a site whose origin is not the server's.
// CORS decides whether any event arrives, and only a browser enforces it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { USER_AGENT, eventually, launch, startMallard, startSite } from './server.mjs';

const SITE = 'site.example';
let mallard, site, browser;

before(async () => {
  mallard = await startMallard({ MALLARD_FLUSH_COUNT: '1' });
  site = await startSite(`<!doctype html><title>Site</title>
    <script defer src="${mallard.url}/mallard.js" data-domain="${SITE}" data-include-local="true"
      data-outbound="true"></script>
    <a id="out" href="http://localhost:1/elsewhere">out</a>`);
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await site?.stop();
  await mallard?.stop();
});

const count = async (dimension, value) => {
  const rows = await mallard.get(
    `/api/stats/breakdown/${dimension}?site_id=${SITE}&period=day&limit=100`,
  );
  return rows.find((r) => r.value === value)?.events ?? 0;
};

async function open(path) {
  const page = await browser.newPage({ userAgent: USER_AGENT });
  const problems = [];
  page.on('requestfailed', (r) => r.url().includes('/api/event') && problems.push(r.failure()?.errorText));
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(site.url + path);
  return { page, problems };
}

test('a page view on another origin is recorded', async () => {
  const { page, problems } = await open('/landing');
  await eventually(() => count('pages', '/landing'), 'the page view');
  assert.deepEqual(problems, []);
  await page.close();
});

test('client-side navigation is recorded and query edits are not', async () => {
  const { page } = await open('/app?utm_source=x');
  await page.evaluate(() => {
    history.replaceState(null, '', '/app');
    history.replaceState(null, '', '/app?q=shoe');
    history.pushState(null, '', '/app/next');
  });
  await eventually(() => count('pages', '/app/next'), 'the route change');
  assert.equal(await count('pages', '/app'), 1);
  await page.close();
});

test('an event sent as the page unloads arrives', async () => {
  const { page } = await open('/leaving');
  await eventually(() => count('pages', '/leaving'), 'the page view');
  await page.click('#out').catch(() => {});
  await eventually(() => count('events', 'Outbound Link: Click'), 'the outbound click');
  await page.close();
});

test('a callback reports the real status', async () => {
  const { page } = await open('/cb');
  const result = await page.evaluate(
    () => new Promise((resolve) => window.mallard('signup', { callback: resolve })),
  );
  assert.deepEqual(result, { status: 202 });
  await page.close();
});
