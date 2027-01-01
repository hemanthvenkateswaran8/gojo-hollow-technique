/** Optional offline LAN HTTPS using the local CA from `npm run certs`. */
import { createServer } from 'vite';
import { generate } from './certificates.mjs';

process.env.LOCAL_HTTPS = '1';
generate();

const server = await createServer({ server: { host: true } });
await server.listen();
server.printUrls();
