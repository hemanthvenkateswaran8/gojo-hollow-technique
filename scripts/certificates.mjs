/**
 * Generates a trusted local HTTPS certificate for camera access on every device
 * and browser. Browsers only expose navigator.mediaDevices.getUserMedia() in a
 * secure context (HTTPS, or localhost/127.0.0.1), so opening the dev server over
 * a LAN IP on plain HTTP blocks the camera.
 *
 * This creates a local root CA that you install once per device, plus a leaf
 * certificate signed by that CA covering localhost, 127.0.0.1, ::1, the machine
 * hostname and every active LAN IP address. Trusting the CA makes HTTPS valid
 * (no warnings) in Chrome, Edge, Firefox, Safari, iOS and Android.
 *
 * Zero external dependencies: certificates are DER-encoded with Node's crypto.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const certDir = join(root, '.certs');
const caCertPath = join(certDir, 'ca-cert.pem');
const caKeyPath = join(certDir, 'ca-key.pem');
const leafCertPath = join(certDir, 'localhost-cert.pem');
const leafKeyPath = join(certDir, 'localhost-key.pem');

const CA_CN = 'Hollow Fusion Local CA';
const YEARS_CA = 10;
const YEARS_LEAF = 2;

// --- Minimal ASN.1 DER writer -------------------------------------------------
function derLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));
const octet = (buf) => tlv(0x04, buf);
const bitString = (bytes, unusedBits = 0) => tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), Buffer.from(bytes)]));
const explicit = (tag, ...parts) => tlv(0xa0 | tag, Buffer.concat(parts));

function derInteger(value) {
  let buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
  while (buf.length > 1 && buf[0] === 0) buf = buf.subarray(1);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
  return tlv(0x02, buf);
}

function derOid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const out = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    let v = arc;
    const chunk = [v & 0x7f];
    v = Math.floor(v / 128);
    while (v > 0) {
      chunk.unshift((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function derName(commonName) {
  const cn = seq(derOid('2.5.4.3'), tlv(0x0c, Buffer.from(commonName, 'utf8')));
  return seq(set(cn));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const s = `${String(date.getUTCFullYear()).slice(-2)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(s, 'ascii'));
}

const OID_RSA_SHA256 = derOid('1.2.840.113549.1.1.11');
const ALG_RSA_SHA256 = seq(OID_RSA_SHA256, tlv(0x05, Buffer.alloc(0)));

/** Extracts subjectPublicKeyInfo (as SPKI DER) plus the BIT STRING inside it. */
function spkiInfo(publicKey) {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  // Outer SEQUENCE: [AlgorithmIdentifier (SEQUENCE), subjectPublicKey (BIT STRING)]
  const outerLen = readLength(spki, 1);
  const bodyStart = 1 + outerLen.headerBytes;
  const algLen = readLength(spki, bodyStart);
  const algEnd = bodyStart + algLen.headerBytes + algLen.length;
  const keyLen = readLength(spki, algEnd);
  const keyStart = algEnd + keyLen.headerBytes;
  const keyBits = spki.subarray(keyStart + 1, keyStart + keyLen.length); // skip unused-bits byte
  return { spki, keyBits };
}

function readLength(buf, offset) {
  const first = buf[offset];
  if (first < 0x80) return { length: first, headerBytes: 1 };
  const count = first & 0x7f;
  let length = 0;
  for (let i = 0; i < count; i++) length = length * 256 + buf[offset + 1 + i];
  return { length, headerBytes: 1 + count };
}

function extension(oid, value, critical = false) {
  return seq(
    oid,
    ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []),
    octet(value),
  );
}

function buildCertificate({ serial, issuerName, subjectName, publicKey, signingKey, ca, dnsNames = [], ipAddresses = [], subjectKeyId, authorityKeyId, years }) {
  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + years * 365 * 24 * 3600 * 1000);
  const { spki, keyBits } = spkiInfo(publicKey);
  const ski = createHash('sha1').update(keyBits).digest();

  const extensions = [
    extension(derOid('2.5.29.19'), seq(...(ca ? [tlv(0x01, Buffer.from([0xff]))] : [])), true), // basicConstraints
    extension(derOid('2.5.29.15'), bitString(ca ? [0x06] : [0xa0], ca ? 1 : 5), true), // keyUsage
    extension(derOid('2.5.29.14'), octet(ski)), // subjectKeyIdentifier
  ];
  if (authorityKeyId) {
    extensions.push(extension(derOid('2.5.29.35'), seq(tlv(0x80, authorityKeyId)))); // authorityKeyIdentifier
  }
  if (!ca) {
    extensions.push(extension(derOid('2.5.29.37'), seq(derOid('1.3.6.1.5.5.7.3.1')))); // serverAuth
    const san = [
      ...dnsNames.map((d) => tlv(0x82, Buffer.from(d, 'ascii'))),
      ...ipAddresses.map((ip) => tlv(0x87, Buffer.from(ip))),
    ];
    if (san.length) extensions.push(extension(derOid('2.5.29.17'), seq(...san))); // subjectAltName
  }

  const tbs = seq(
    explicit(0, derInteger(Buffer.from([0x02]))), // version v3
    derInteger(Buffer.from(serial)),
    ALG_RSA_SHA256,
    issuerName,
    seq(derUtcTime(notBefore), derUtcTime(notAfter)),
    subjectName,
    spki,
    explicit(3, seq(...extensions)),
  );
  const signature = sign('sha256', tbs, signingKey);
  return seq(tbs, ALG_RSA_SHA256, bitString(signature, 0));
}

function pem(label, derBuffer) {
  const b64 = derBuffer.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

function localAddresses() {
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) ips.add(iface.address);
      if (iface.family === 'IPv6' && !iface.internal && iface.address.includes('%') === false) {
        // IPv6 SANs are 16 raw bytes; only include global/link-local unicast.
        if (!iface.address.startsWith('fe80:')) ips.add(iface.address);
      }
    }
  }
  return [...ips];
}

function ipToBytes(ip) {
  if (ip.includes(':')) {
    // Expand :: notation into 8 16-bit groups.
    const [left, right = ''] = ip.split('::');
    const leftGroups = left ? left.split(':') : [];
    const rightGroups = right ? right.split(':') : [];
    const missing = 8 - leftGroups.length - rightGroups.length;
    const groups = [...leftGroups, ...Array(missing).fill('0'), ...rightGroups];
    const out = Buffer.alloc(16);
    groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || '0', 16), i * 2));
    return out;
  }
  return Buffer.from(ip.split('.').map(Number));
}

function generate() {
  mkdirSync(certDir, { recursive: true });
  const ips = localAddresses();
  const dns = ['localhost', hostname()];

  let caKey, caCert;
  if (existsSync(caCertPath) && existsSync(caKeyPath)) {
    caKey = readFileSync(caKeyPath, 'utf8');
    caCert = new X509Certificate(readFileSync(caCertPath));
    if (new Date(caCert.validTo) < new Date(Date.now() + 30 * 24 * 3600 * 1000)) {
      throw new Error('Local CA is expired; delete .certs/ and rerun npm run certs.');
    }
  } else {
    const caPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const caName = derName(CA_CN);
    const { keyBits } = spkiInfo(caPair.publicKey);
    const caSki = createHash('sha1').update(keyBits).digest();
    const caDer = buildCertificate({
      serial: randomBytes(16),
      issuerName: caName,
      subjectName: caName,
      publicKey: caPair.publicKey,
      signingKey: caPair.privateKey,
      ca: true,
      subjectKeyId: caSki,
      years: YEARS_CA,
    });
    caKey = caPair.privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(caKeyPath, caKey);
    writeFileSync(caCertPath, pem('CERTIFICATE', caDer));
    caCert = new X509Certificate(caDer);
  }

  // Reuse the leaf key/CA if it still covers every current LAN address.
  const canReuse = existsSync(leafCertPath) && existsSync(leafKeyPath) && (() => {
    try {
      const cert = new X509Certificate(readFileSync(leafCertPath));
      const sans = cert.subjectAltName ?? '';
      return cert.issuer === `CN=${CA_CN}` &&
        ips.every((ip) => sans.includes(`IP Address:${ip}`)) &&
        dns.every((d) => sans.includes(`DNS:${d}`)) &&
        new Date(cert.validTo) > new Date(Date.now() + 30 * 24 * 3600 * 1000);
    } catch {
      return false;
    }
  })();

  if (!canReuse) {
    const leafPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const caName = derName(CA_CN);
    const { keyBits } = spkiInfo(caCert.publicKey);
    const caSki = createHash('sha1').update(keyBits).digest();
    const leafDer = buildCertificate({
      serial: randomBytes(16),
      issuerName: caName,
      subjectName: derName('localhost'),
      publicKey: leafPair.publicKey,
      signingKey: caKey,
      ca: false,
      dnsNames: dns,
      ipAddresses: ips.map(ipToBytes),
      authorityKeyId: caSki,
      years: YEARS_LEAF,
    });
    writeFileSync(leafKeyPath, leafPair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(leafCertPath, pem('CERTIFICATE', leafDer));
  }

  return { caCertPath, leafCertPath, leafKeyPath, ips, dns, reused: canReuse };
}

const result = generate();
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('Local HTTPS certificate ready (trusted once per device):');
  console.log(`  CA:   ${result.caCertPath}`);
  console.log(`  Cert: ${result.leafCertPath}`);
  console.log(`  SANs: ${[...result.dns, ...result.ips].join(', ')}`);
  console.log('Install/trust the CA on every device that opens this app, then use the https:// URL printed by Vite.');
}
