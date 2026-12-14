// Every state the dashboard can be in, over demo traffic: see ui-states.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { binary, root, startMallard } from './server.mjs';

const PASSWORD = 'demo-password-123';

test('every state, width and theme', { timeout: 600_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'mallard-states-'));
  const demo = join(work, 'demo');
  const servers = [];
  const start = async (name, env = {}) => {
    const dir = join(work, name);
    if (name !== 'demo' && name !== 'empty') cpSync(demo, dir, { recursive: true });
    const server = await startMallard(env, dir);
    servers.push(server);
    return server.url;
  };
  try {
    execFileSync(binary, ['import', 'ga4-bigquery', '--site-id', 'demo.example', '--file', '-'], {
      input: execFileSync(join(root, 'scripts/demo-data.py'), ['90'], { maxBuffer: 2 ** 28 }),
      env: { ...process.env, MALLARD_DATA_DIR: demo },
    });
    // Nowhere to install to, so the extension cannot load.
    const readOnly = join(work, 'read-only');
    mkdirSync(readOnly, { mode: 0o555 });
    const options = {
      gdpr: await start('gdpr', { MALLARD_GDPR_MODE: 'true' }),
      auth: await start('auth', { MALLARD_ADMIN_PASSWORD: PASSWORD }),
      nobeh: await start('nobeh', { MALLARD_EXTENSION_DIR: readOnly }),
      empty: await start('empty'),
      password: PASSWORD,
    };
    const child = spawn(process.execPath, [
      join(root, 'tests/e2e/ui-states.mjs'),
      await start('demo'),
      ...Object.entries(options).map(([name, value]) => `--${name}=${value}`),
    ]);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (output += d));
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 0, output);
  } finally {
    await Promise.all(servers.map((s) => s.stop()));
    rmSync(work, { recursive: true, force: true });
  }
});
