// The dashboard in a real browser against the real server: what a reader sees
// when answers are slow, fail, arrive out of order, or contain odd values.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { USER_AGENT, eventually, launch, startMallard } from './server.mjs';

const PASSWORD = 'correct horse battery staple';
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
let mallard, browser, cookies;

const send = (site, path, { ua = USER_AGENT, ...extra } = {}) =>
  fetch(`${mallard.url}/api/event`, {
    method: 'POST',
    headers: { 'user-agent': ua },
    body: JSON.stringify({ d: site, n: 'pageview', u: `https://${site}${path}`, ...extra }),
  });

before(async () => {
  mallard = await startMallard();
  for (let i = 0; i < 12; i += 1) {
    const ua = USER_AGENT.replace('140', String(100 + i));
    await send('one.example', '/', { ua, r: i % 2 ? 'https://www.google.com/' : undefined });
    if (i < 8) await send('one.example', '/docs', { ua });
    if (i < 3) await send('one.example', '/x;countries==US', { ua });
    if (i < 2) await send('one.example', '/', { ua, n: 'buy', p: '{"plan":"pro"}' });
  }
  await send('two.example', '/only');
  await eventually(
    async () => (await mallard.get('/api/sites')).details.reduce((n, d) => n + d.events_30d, 0) === 26,
    'the events',
  );
  await fetch(`${mallard.url}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await mallard?.stop();
});

/** A signed-in page; `problems` collects what a healthy page never produces. */
async function open(query = '', options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  if (cookies) await context.addCookies(cookies);
  await page.goto(`${mallard.url}/${query}`);
  if (!cookies) {
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.dashboard');
    cookies = await context.cookies();
  }
  await page.waitForSelector('.metric-value');
  return { page, context, problems };
}
const card = (page, label) => page.locator('.metric-card', { hasText: label }).locator('.metric-value').innerText();

test('loads without errors and passes axe in both themes, wide and narrow', async () => {
  for (const colorScheme of ['light', 'dark']) {
    for (const width of [1280, 375]) {
      const { page, context, problems } = await open('?site=one.example', { colorScheme, viewport: { width, height: 900 } });
      assert.equal(await card(page, 'Unique visitors'), '12');
      for (let y = 0; y < 8; y += 1) await page.mouse.wheel(0, 1500);
      await page.waitForLoadState('networkidle');
      await page.evaluate(axe);
      const violations = await page.evaluate(async () => {
        const { violations: found } = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag22aa'] });
        return found.map((v) => `${v.id}: ${v.nodes[0].html.slice(0, 120)}`);
      });
      assert.deepEqual(violations, [], `${colorScheme} ${width}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
      assert.deepEqual(problems, []);
      await context.close();
    }
  }
});

test('a page whose path looks like a filter can be filtered on and shared', async () => {
  const { page, context } = await open('?site=one.example');
  await page.getByRole('button', { name: '/x;countries==US' }).first().click();
  await page.waitForFunction(() => document.querySelector('.metric-value')?.textContent === '3');
  await page.reload();
  await page.waitForSelector('.metric-value');
  assert.equal(await page.locator('.filter-chip').count(), 1);
  assert.equal(await card(page, 'Unique visitors'), '3');
  // Keyboard users are not dropped at the top of the document.
  await page.locator('.filter-chip-remove').click();
  await page.waitForFunction(() => document.activeElement !== document.body);
  await context.close();
});

test('a funnel is labelled with the steps it was computed for', async () => {
  const { page, context } = await open('?site=one.example');
  await page.locator('#funnel').scrollIntoViewIfNeeded();
  await page.waitForSelector('.funnel-step');
  await page.locator('#funnel input').first().fill('page:/nowhere,page:/else');
  assert.doesNotMatch(await page.locator('.funnel').innerText(), /nowhere/);
  await page.locator('#funnel button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('.funnel')?.textContent.includes('/nowhere'));
  await context.close();
});

test('a slow answer does not replace a newer one', async () => {
  const { page, context } = await open('?site=one.example');
  await page.locator('#flow').scrollIntoViewIfNeeded();
  await page.waitForSelector('#flow table, #flow .placeholder');
  await page.route('**/api/stats/flow?*page=%2F&*', async (route) => {
    await new Promise((r) => setTimeout(r, 900));
    await route.continue();
  });
  const apply = async (path) => {
    await page.locator('#flow input').fill(path);
    await page.locator('#flow button[type=submit]').click();
  };
  await apply('/');
  await apply('/docs');
  await page.waitForTimeout(1500);
  assert.doesNotMatch(await page.locator('#flow .is-stale').count() ? 'stale' : '', /stale/);
  assert.match(await page.locator('#flow').innerText(), /countries==US/);
  await context.close();
});

test("one site's figures are never shown under another's name", async () => {
  const { page, context } = await open('?site=one.example');
  await page.route('**/api/stats/main?*two.example*', async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    await route.continue();
  });
  await page.locator('.toolbar select').first().selectOption('two.example');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#overview .metric-value').count(), 0);
  await page.waitForSelector('#overview .metric-value');
  assert.equal(await card(page, 'Unique visitors'), '1');
  await context.close();
});

test('a failed sign-out says so', async () => {
  const { page, context } = await open('?site=one.example');
  await page.route('**/api/auth/logout', (route) => route.abort());
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('alert').filter({ hasText: 'still signed in' }).waitFor();
  await context.close();
});

test('a second share link opened in the same tab replaces the first', async () => {
  const { context } = await open('?site=one.example');
  const create = async (site) => {
    const res = await context.request.post(`${mallard.url}/api/share-links`, {
      headers: { origin: mallard.url },
      data: { site_id: site, label: site },
    });
    return (await res.json()).token;
  };
  const [one, two] = [await create('one.example'), await create('two.example')];
  const viewer = await browser.newContext();
  const page = await viewer.newPage();
  await page.goto(`${mallard.url}/#share=${one}`);
  await page.waitForSelector('.field-static');
  assert.equal(await page.locator('.field-static').innerText(), 'one.example');
  await page.evaluate((token) => { location.hash = `share=${token}`; }, two);
  await page.getByText('two.example', { exact: true }).first().waitFor();
  await viewer.close();
  await context.close();
});
