/**
 * Starts the product the way the Docker image does (one backend serving the
 * app at / and the landing page at /welcome/) from a throwaway copy, so a run
 * never reads a .env file, touches app/dist or needs the network.
 */
import { spawn, execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNREACHABLE = 'http://127.0.0.1:9';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitUntilHealthy(url, child, output) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    const ok = await fetch(`${url}/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the backend did not start:\n${output.join('')}`);
}

export default async function globalSetup() {
  const root = await mkdtemp(path.join(tmpdir(), 'arbiter-e2e-'));
  let child;
  const cleanUp = async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      const force = setTimeout(() => child.kill('SIGKILL'), 3_000);
      await exited;
      clearTimeout(force);
    }
    await rm(root, { recursive: true, force: true });
  };

  try {
    await mkdir(path.join(root, 'backend'));
    await Promise.all([
      cp(path.join(repo, 'backend/src'), path.join(root, 'backend/src'), { recursive: true }),
      cp(path.join(repo, 'backend/package.json'), path.join(root, 'backend/package.json')),
      symlink(path.join(repo, 'backend/node_modules'), path.join(root, 'backend/node_modules')),
      cp(path.join(repo, 'landing'), path.join(root, 'landing'), { recursive: true }),
      // Empty VITE_BACKEND_URL beats app/.env and means "same origin".
      promisify(execFile)(
        process.execPath,
        [path.join(repo, 'app/node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error', '--outDir', path.join(root, 'app/dist'), '--emptyOutDir'],
        { cwd: path.join(repo, 'app'), env: { ...process.env, VITE_BACKEND_URL: '' } },
      ),
    ]);

    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const output = [];
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(root, 'backend'),
      env: {
        PATH: process.env.PATH,
        HOME: root,
        PORT: String(port),
        SESSION_SECRET: 'e2e-only-session-secret-not-used-anywhere-else',
        HORIZON_URL: UNREACHABLE,
        SOROBAN_RPC_URL: UNREACHABLE,
        CASELAW_BASE_URL: UNREACHABLE,
        UK_ARCHIVE_URL: UNREACHABLE,
        UK_TRIBUNAL_URL: UNREACHABLE,
        // Every test shares one IP.
        SANDBOX_RATE_LIMIT_MAX: '1000',
        PUSH_RATE_LIMIT_MAX: '1000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => output.push(String(d)));
    await waitUntilHealthy(url, child, output);
    process.env.E2E_BASE_URL = url; // inherited by the test workers
  } catch (err) {
    await cleanUp();
    throw err;
  }
  return cleanUp;
}
