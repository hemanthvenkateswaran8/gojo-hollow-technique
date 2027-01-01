/**
 * Publishes the built app on a publicly trusted HTTPS URL using Cloudflare
 * Tunnel (quick tunnel). No account, no local CA installation, no certificate
 * warnings: every browser and phone sees a valid *.trycloudflare.com cert, so
 * navigator.mediaDevices.getUserMedia is available everywhere.
 *
 * Usage: npm run share
 */
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const toolsDir = join(root, '.tools');
const port = Number(process.env.SHARE_PORT ?? 4173);
const localOrigin = `http://127.0.0.1:${port}`;

function cloudflaredBinary() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (process.platform === 'win32') return { path: join(toolsDir, 'cloudflared.exe'), url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe', archive: false };
  if (process.platform === 'darwin') return { path: join(toolsDir, 'cloudflared'), url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${arch}.tgz`, archive: true };
  return { path: join(toolsDir, 'cloudflared'), url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`, archive: false };
}

async function ensureCloudflared(info) {
  if (existsSync(info.path)) return info.path;
  mkdirSync(toolsDir, { recursive: true });
  console.log('Downloading cloudflared (one-time, ~50 MB)…');
  const response = await fetch(info.url);
  if (!response.ok || !response.body) throw new Error(`Failed to download cloudflared: HTTP ${response.status}`);
  const archivePath = info.archive ? join(toolsDir, 'cloudflared.tgz') : info.path;
  await pipeline(response.body, createWriteStream(archivePath));
  if (info.archive) {
    execFileSync('tar', ['-xzf', archivePath, '-C', toolsDir], { stdio: 'inherit' });
    unlinkSync(archivePath);
  }
  if (process.platform !== 'win32') chmodSync(info.path, 0o755);
  return info.path;
}

async function waitForPreview(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(localOrigin);
      if (res.ok) return;
    } catch { /* server still starting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Preview server did not start at ${localOrigin}`);
}

function run(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  child.stdout?.on('data', (chunk) => process.stdout.write(chunk));
  child.stderr?.on('data', (chunk) => process.stderr.write(chunk));
  return child;
}

const children = [];
function shutdown() {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const cf = await ensureCloudflared(cloudflaredBinary());

// Serve the built app (no Vite HMR websocket to fail through the tunnel).
const viteBin = join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const preview = run(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort']);
children.push(preview);
preview.on('exit', (code) => {
  if (code && code !== 0) {
    console.error(`Preview server exited with code ${code}. Run "npm run build" first.`);
    shutdown();
  }
});

await waitForPreview();

const tunnel = run(cf, ['tunnel', '--no-autoupdate', '--url', localOrigin]);
children.push(tunnel);
let announced = false;
const announceUrl = (chunk) => {
  const match = chunk.toString().match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !announced) {
    announced = true;
    console.log(`\n============================================================\n  Secure camera app (works in every browser and phone):\n  ${match[0]}\n  Publicly trusted HTTPS — no certificate installation needed.\n============================================================\n`);
  }
};
tunnel.stdout.on('data', announceUrl);
tunnel.stderr.on('data', announceUrl);
tunnel.on('exit', (code) => {
  console.error(`Cloudflare Tunnel exited with code ${code}.`);
  shutdown();
});
