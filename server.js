'use strict';

// Kiosk app library: a zero-dependency Node server.
// Serves the library page and a small JSON API backed by one file on disk.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'apps.json');
const ADMIN_PIN = process.env.ADMIN_PIN || '';       // lets its holder remove any app
const SUBMIT_CODE = process.env.SUBMIT_CODE || '';   // if set, required to submit an app
const MAX_APPS = 200;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// ---------- storage ----------

fs.mkdirSync(DATA_DIR, { recursive: true });
let apps = [];
try {
  apps = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err; // a corrupt file should stop the server, not be overwritten
}

function save() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(apps, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// ---------- helpers ----------

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(sha(a));
  const y = Buffer.from(sha(b));
  return crypto.timingSafeEqual(x, y);
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(json);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 10000) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// Simple per-address limit on writes: 30 per 10 minutes.
const hits = new Map();
function limited(req) {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 600000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 30;
}

function isPrivateAddress(ip) {
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
  }
  const p = ip.split('.').map(Number);
  return (
    p[0] === 0 || p[0] === 10 || p[0] === 127 ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    p[0] >= 224
  );
}

// Does the site allow itself to be shown inside another page?
// true / false, or null when it can't be checked (unreachable, private address).
async function checkEmbeddable(url, hops = 0) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return null;
    const res = await fetch(u, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: { 'user-agent': 'Mozilla/5.0 (KioskAppLibrary)' },
    });
    const location = res.headers.get('location');
    const xfo = res.headers.get('x-frame-options') || '';
    const csp = res.headers.get('content-security-policy') || '';
    if (res.body) res.body.cancel().catch(() => {});
    if (res.status >= 300 && res.status < 400 && location) {
      if (hops >= 3) return null;
      return checkEmbeddable(new URL(location, u).href, hops + 1);
    }
    if (/deny|sameorigin/i.test(xfo)) return false;
    const fa = /frame-ancestors([^;]*)/i.exec(csp);
    if (fa && !/(^|\s)(\*|https?:(\/\/\*)?)(\s|$)/.test(fa[1])) return false;
    return true;
  } catch {
    return null;
  }
}

function publicApp(a, ownerHash) {
  return {
    id: a.id,
    name: a.name,
    url: a.url,
    description: a.description,
    mode: a.mode,
    createdAt: a.createdAt,
    mine: !!ownerHash && a.owner === ownerHash,
  };
}

// ---------- API ----------

async function api(req, res, url) {
  const owner = req.headers['x-owner'];
  const ownerHash = owner ? sha(owner) : '';

  if (url.pathname === '/api/apps' && req.method === 'GET') {
    return send(res, 200, {
      apps: apps.map((a) => publicApp(a, ownerHash)),
      submitCodeRequired: !!SUBMIT_CODE,
      adminEnabled: !!ADMIN_PIN,
    });
  }

  if (req.method !== 'GET' && limited(req)) {
    return send(res, 429, { error: 'Too many requests. Try again in a few minutes.' });
  }

  if (url.pathname === '/api/apps' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return send(res, 400, { error: 'Invalid request.' });
    }
    if (SUBMIT_CODE && !safeEqual(body.code || '', SUBMIT_CODE)) {
      return send(res, 403, { error: 'That submit code is not right.' });
    }
    if (!owner || String(owner).length < 16) {
      return send(res, 400, { error: 'Invalid request.' });
    }
    const name = String(body.name || '').trim().slice(0, 40);
    const description = String(body.description || '').trim().slice(0, 80);
    let link = String(body.url || '').trim();
    if (link && !/^[a-z][a-z0-9+.-]*:/i.test(link)) link = 'https://' + link;
    let parsed;
    try {
      parsed = new URL(link);
    } catch {
      parsed = null;
    }
    if (!name) return send(res, 400, { error: 'Give the app a name.' });
    if (!parsed || !/^https?:$/.test(parsed.protocol) || link.length > 2000) {
      return send(res, 400, { error: 'Enter a web link that starts with http:// or https://.' });
    }
    if (apps.length >= MAX_APPS) {
      return send(res, 400, { error: 'The library is full. Remove an app first.' });
    }
    if (apps.some((a) => a.url === parsed.href)) {
      return send(res, 409, { error: 'That link is already in the library.' });
    }

    let mode = body.mode === 'embed' || body.mode === 'page' ? body.mode : 'auto';
    let note = '';
    if (mode === 'auto') {
      const ok = await checkEmbeddable(parsed.href);
      mode = ok === true ? 'embed' : 'page';
      if (ok === false) note = 'This site does not allow being shown inside another page, so the kiosk opens it full page.';
      if (ok === null) note = 'The site could not be checked, so the kiosk opens it full page.';
    }

    const app = {
      id: crypto.randomBytes(8).toString('hex'),
      name,
      url: parsed.href,
      description,
      mode,
      owner: ownerHash,
      createdAt: new Date().toISOString(),
    };
    apps.push(app);
    save();
    return send(res, 201, { app: publicApp(app, ownerHash), note });
  }

  const m = /^\/api\/apps\/([a-f0-9]{16})$/.exec(url.pathname);
  if (m && req.method === 'DELETE') {
    const app = apps.find((a) => a.id === m[1]);
    if (!app) return send(res, 404, { error: 'That app is already gone.' });
    const pin = req.headers['x-admin-pin'];
    const isAdmin = !!ADMIN_PIN && !!pin && safeEqual(pin, ADMIN_PIN);
    const isOwner = !!ownerHash && app.owner === ownerHash;
    if (!isAdmin && !isOwner) {
      return send(res, 403, {
        error: pin ? 'That admin PIN is not right.' : 'Only the person who added this app can remove it.',
      });
    }
    apps = apps.filter((a) => a.id !== app.id);
    save();
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'Not found.' });
}

// ---------- static files ----------

function serveStatic(req, res, url) {
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !MIME[path.extname(file)]) {
    res.writeHead(404).end('Not found');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)],
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  });
}

http
  .createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      api(req, res, url).catch((err) => {
        console.error(err);
        if (!res.headersSent) send(res, 500, { error: 'Something went wrong on the server.' });
      });
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url);
    } else {
      res.writeHead(405).end();
    }
  })
  .listen(PORT, () => {
    console.log(`Kiosk app library running on http://localhost:${PORT}`);
    console.log(`Kiosk view: http://localhost:${PORT}/?kiosk=1`);
    console.log(`Data file: ${DATA_FILE}`);
    if (!ADMIN_PIN) console.log('ADMIN_PIN is not set: apps can only be removed by whoever added them.');
  });
