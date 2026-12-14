// Starts the real binary on a free port with a throwaway data directory.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

export const root = new URL('../../', import.meta.url).pathname;
export const binary = process.env.MALLARD_BIN || join(root, 'target/debug/mallard-metrics');

/** A port the OS says is free. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/** `dir` reuses an existing data directory, which the caller then owns. */
export async function startMallard(env = {}, dir) {
  const owned = !dir;
  dir ??= mkdtempSync(join(tmpdir(), 'mallard-e2e-'));
  const port = await freePort();
  const log = [];
  const child = spawn(binary, [], {
    env: {
      PATH: process.env.PATH,
      // Set when the binary links the prebuilt DuckDB instead of containing it.
      ...(process.env.LD_LIBRARY_PATH && { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }),
      ...(process.env.LLVM_PROFILE_FILE && { LLVM_PROFILE_FILE: process.env.LLVM_PROFILE_FILE }),
      MALLARD_HOST: '127.0.0.1',
      MALLARD_PORT: String(port),
      MALLARD_DATA_DIR: dir,
      MALLARD_CACHE_TTL: '0',
      ...(process.env.MALLARD_EXTENSION_DIR && {
        MALLARD_EXTENSION_DIR: process.env.MALLARD_EXTENSION_DIR,
      }),
      ...env,
    },
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => log.push(String(d)));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const url = `http://127.0.0.1:${port}`;

  const deadline = Date.now() + 60_000;
  for (;;) {
    const ready = await fetch(`${url}/health/ready`).then((r) => r.ok, () => false);
    if (ready) break;
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`the server did not start:\n${log.join('')}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    url,
    get: (path) => fetch(url + path).then((r) => r.json()),
    port,
    dir,
    async stop(signal = 'SIGTERM') {
      child.kill(signal);
      await exited;
      if (owned) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Serve `html` for every path, on an origin of its own. */
export async function startSite(html) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

export const launch = () =>
  chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

/** A desktop Chrome: the default headless User-Agent is filtered as a bot. */
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** Poll until `probe` returns something truthy. */
export async function eventually(probe, what, ms = 15_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
