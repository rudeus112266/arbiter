import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backendDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function freePort() {
  const probe = createServer().listen(0);
  await new Promise((r) => probe.once('listening', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

// dotenv never overrides a variable that is already set, so these blanks
// keep a developer's real backend/.env out of the spawned server: no real
// key, and nothing listening where the chain should be.
const ISOLATED_ENV = {
  PLATFORM_SECRET: '',
  PLATFORM_ADDRESS: '',
  ORACLE_CONTRACT_ID: '',
  ANTHROPIC_API_KEY: '',
  REDIS_URL: '',
  ADMIN_TOKEN: '',
  ANCHOR_HOME_DOMAIN: '',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  HORIZON_URL: 'http://127.0.0.1:9',
  SOROBAN_RPC_URL: 'http://127.0.0.1:9',
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  LOG_FORMAT: 'json',
};

/** Spawns the real server. `preload` is a module in test/helpers imported
 * before it, to inject failures without a mocking framework. */
export async function spawnServer(env = {}, { preload } = {}) {
  const port = await freePort();
  const args = preload ? ['--import', `./test/helpers/${preload}`, 'src/server.js'] : ['src/server.js'];
  const child = spawn(process.execPath, args, {
    cwd: backendDir,
    env: { ...process.env, ...ISOLATED_ENV, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const server = { child, port, base: `http://127.0.0.1:${port}`, output: '' };
  const exited = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  server.exited = exited;
  server.stop = () => {
    child.kill('SIGKILL');
    return exited;
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server did not start in time:\n${server.output}`));
    }, 15_000);
    const onData = (chunk) => {
      server.output += chunk;
      if (server.output.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    exited.then(({ code }) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(`server exited early with code ${code}:\n${server.output}`), { code, output: server.output }));
    });
  });
  return server;
}

export const postJson = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
