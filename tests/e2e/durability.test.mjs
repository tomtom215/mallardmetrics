// What an accepted event (202) is worth when the process goes away.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { USER_AGENT, eventually, startMallard } from './server.mjs';

const SITE = 'durable.example';
const dirs = [];
let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mallard-durability-'));
  dirs.push(dir);
});
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const body = JSON.stringify({ d: SITE, n: 'pageview', u: `https://${SITE}/` });
const pageviews = async (server) =>
  (await server.get(`/api/stats/main?site_id=${SITE}&period=day`)).total_pageviews;

test('committed events survive kill -9', async () => {
  let server = await startMallard({}, dir);
  for (let i = 0; i < 20; i += 1) {
    const res = await fetch(`${server.url}/api/event`, {
      method: 'POST',
      headers: { 'user-agent': USER_AGENT },
      body,
    });
    assert.equal(res.status, 202);
  }
  await eventually(async () => (await pageviews(server)) === 20, 'the commit');
  await server.stop('SIGKILL');

  server = await startMallard({}, dir);
  assert.equal(await pageviews(server), 20);
  await server.stop();
});

test('an event accepted while shutting down is stored', async () => {
  // Neither timer fires, so only the final flush can save it.
  const slow = { MALLARD_COMMIT_INTERVAL_MS: '60000', MALLARD_FLUSH_INTERVAL: '3600' };
  let server = await startMallard(slow, dir);

  const socket = connect(server.port, '127.0.0.1');
  const response = new Promise((resolve, reject) => {
    let text = '';
    socket.on('data', (d) => (text += d));
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
  const request =
    `POST /api/event HTTP/1.1\r\nHost: x\r\nUser-Agent: ${USER_AGENT}\r\n` +
    `Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`;
  socket.write(request.slice(0, -10));
  await new Promise((r) => setTimeout(r, 300));
  const stopped = server.stop();
  await new Promise((r) => setTimeout(r, 300));
  socket.write(request.slice(-10));
  assert.match(await response, /^HTTP\/1\.1 202/);
  await stopped;

  server = await startMallard({}, dir);
  assert.equal(await pageviews(server), 1);
  await server.stop();
});
