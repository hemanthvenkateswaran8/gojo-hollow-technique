import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const certDir = resolve(process.cwd(), '.certs');
const keyPath = resolve(certDir, 'localhost-key.pem');
const certPath = resolve(certDir, 'localhost-cert.pem');

// Optional local-CA HTTPS for offline LAN testing (`npm run dev:https`).
// Normal `npm run dev` serves plain HTTP: localhost/127.0.0.1 are already secure
// contexts in every browser, and `npm run share` provides a publicly trusted
// HTTPS URL via Cloudflare Tunnel for phones and other devices.
const useLocalHttps = process.env.LOCAL_HTTPS === '1' && existsSync(keyPath) && existsSync(certPath);
const https = useLocalHttps
  ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
  : undefined;

/** Explicitly allow same-origin camera access across all browsers. */
function cameraPermissions(): Plugin {
  const applyHeaders = (_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  };
  return {
    name: 'camera-permissions',
    configureServer(server) {
      server.middlewares.use(applyHeaders);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyHeaders);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [cameraPermissions()],
  build: {
    target: 'es2022',
    // MediaPipe WASM/model are served as static files from public/.
    assetsInlineLimit: 0,
  },
  server: {
    host: true,
    https,
  },
  preview: {
    host: true,
    https,
  },
});
