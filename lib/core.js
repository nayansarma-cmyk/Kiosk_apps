'use strict';

// The JSON API, shared by the standalone server (serve.js) and the Vercel functions (api/).

const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { store, StoreNotConfigured } = require('./store');

const ADMIN_PIN = process.env.ADMIN_PIN || '';       // lets its holder remove any app
const SUBMIT_CODE = process.env.SUBMIT_CODE || '';   // if set, required to submit an app
const MAX_APPS = 200;
const MAX_LOGO_BYTES = 200 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function safeEqual(a, b) {
  return crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
}

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  // Vercel parses the body before the handler runs.
  if (req.body !== undefined) {
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
    try {
      return Promise.resolve(JSON.parse(String(req.body || '{}')));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 400000) {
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
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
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
async function checkEmbeddable(url, signal = AbortSignal.timeout(6000), hops = 0) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return null;
    const res = await fetch(u, {
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'Mozilla/5.0 (KioskAppLibrary)' },
    });
    const location = res.headers.get('location');
    const xfo = res.headers.get('x-frame-options') || '';
    const csp = res.headers.get('content-security-policy') || '';
    if (res.body) res.body.cancel().catch(() => {});
    if (res.status >= 300 && res.status < 400 && location) {
      if (hops >= 3) return null;
      return checkEmbeddable(new URL(location, u).href, signal, hops + 1);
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
    logo: !!a.logo || !!a.logoUrl,
    logoUrl: a.logo ? '' : a.logoUrl || '',
    logoV: a.logoV || 0,
    mine: !!ownerHash && a.owner === ownerHash,
  };
}

// Name, link and description from a submitted form. Returns { error } if they are not usable.
function parseFields(body) {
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
  if (!name) return { error: 'Give the app a name.' };
  if (!parsed || !/^https?:$/.test(parsed.protocol) || link.length > 2000) {
    return { error: 'Enter a web link that starts with http:// or https://.' };
  }
  return { name, description, url: parsed.href };
}

// Optional logo: either an uploaded image (the browser converts it to a PNG data URL,
// stored as base64 with the app) or a link to an image, which the tile loads directly.
function parseLogo(body) {
  if (body.logo) {
    const m64 = /^data:image\/png;base64,([A-Za-z0-9+\/=]+)$/.exec(String(body.logo));
    const bytes = m64 ? Buffer.from(m64[1], 'base64') : null;
    if (!bytes || bytes.length < 16 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) {
      return { error: 'The logo must be a PNG or JPEG image.' };
    }
    if (bytes.length > MAX_LOGO_BYTES) {
      return { error: 'The logo is too large. Use an image under 200 KB.' };
    }
    return { logo: bytes.toString('base64'), logoUrl: '' };
  }
  if (body.logoUrl) {
    let lu;
    try {
      lu = new URL(String(body.logoUrl).trim());
    } catch {
      lu = null;
    }
    if (!lu || !/^https?:$/.test(lu.protocol) || lu.href.length > 2000) {
      return { error: 'The logo link must be a web link that starts with http:// or https://.' };
    }
    return { logo: '', logoUrl: lu.href };
  }
  return { logo: '', logoUrl: '' };
}

// Sets, replaces or clears the logo on an app record.
function applyLogo(app, logo) {
  delete app.logo;
  delete app.logoUrl;
  delete app.logoV;
  if (logo.logo) {
    app.logo = logo.logo;
    app.logoV = Date.now(); // changes the image address so browsers fetch the new one
  } else if (logo.logoUrl) {
    app.logoUrl = logo.logoUrl;
  }
}

// How the kiosk opens the app. "auto" checks whether the site allows being embedded.
async function pickMode(requested, url) {
  if (requested === 'embed' || requested === 'page') return { mode: requested, note: '' };
  const ok = await checkEmbeddable(url);
  let note = '';
  if (ok === false) note = 'This site does not allow being shown inside another page, so the kiosk opens it full page.';
  if (ok === null) note = 'The site could not be checked, so the kiosk opens it full page.';
  return { mode: ok === true ? 'embed' : 'page', note };
}

async function listApps() {
  const apps = await store.list();
  return apps.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

async function route(req, res, pathname) {
  const owner = req.headers['x-owner'];
  const ownerHash = owner ? sha(owner) : '';

  if (pathname === '/api/apps' && req.method === 'GET') {
    const apps = await listApps();
    return send(res, 200, {
      apps: apps.map((a) => publicApp(a, ownerHash)),
      submitCodeRequired: !!SUBMIT_CODE,
      adminEnabled: !!ADMIN_PIN,
    });
  }

  const lm = /^\/api\/logo\/([a-f0-9]{16})$/.exec(pathname);
  if (lm && req.method === 'GET') {
    const app = (await store.list()).find((a) => a.id === lm[1]);
    if (!app || !app.logo) return send(res, 404, { error: 'Not found.' });
    // The page asks for a new address (?v=) whenever the logo changes, so browsers can keep this one.
    res.writeHead(200, {
      'content-type': 'image/png',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    return res.end(Buffer.from(app.logo, 'base64'));
  }

  if (req.method !== 'GET' && limited(req)) {
    return send(res, 429, { error: 'Too many requests. Try again in a few minutes.' });
  }

  if (pathname === '/api/apps' && req.method === 'POST') {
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
    const fields = parseFields(body);
    if (fields.error) return send(res, 400, { error: fields.error });
    const apps = await listApps();
    if (apps.length >= MAX_APPS) {
      return send(res, 400, { error: 'The library is full. Remove an app first.' });
    }
    if (apps.some((a) => a.url === fields.url)) {
      return send(res, 409, { error: 'That link is already in the library.' });
    }
    const logo = parseLogo(body);
    if (logo.error) return send(res, 400, { error: logo.error });
    const picked = await pickMode(body.mode, fields.url);

    const app = {
      id: crypto.randomBytes(8).toString('hex'),
      name: fields.name,
      url: fields.url,
      description: fields.description,
      mode: picked.mode,
      owner: ownerHash,
      createdAt: new Date().toISOString(),
    };
    applyLogo(app, logo);
    await store.add(app);
    return send(res, 201, { app: publicApp(app, ownerHash), note: picked.note });
  }

  const m = /^\/api\/apps\/([a-f0-9]{16})$/.exec(pathname);
  if (m && (req.method === 'DELETE' || req.method === 'PATCH')) {
    const apps = await listApps();
    const app = apps.find((a) => a.id === m[1]);
    if (!app) return send(res, 404, { error: 'That app is already gone.' });
    const pin = req.headers['x-admin-pin'];
    const isAdmin = !!ADMIN_PIN && !!pin && safeEqual(pin, ADMIN_PIN);
    const isOwner = !!ownerHash && app.owner === ownerHash;
    if (!isAdmin && !isOwner) {
      return send(res, 403, {
        error: pin ? 'That admin PIN is not right.' : 'Only the person who added this app can change or remove it.',
      });
    }

    if (req.method === 'DELETE') {
      await store.remove(app.id);
      return send(res, 200, { ok: true });
    }

    let body;
    try {
      body = await readBody(req);
    } catch {
      return send(res, 400, { error: 'Invalid request.' });
    }
    const fields = parseFields(body);
    if (fields.error) return send(res, 400, { error: fields.error });
    if (apps.some((a) => a.id !== app.id && a.url === fields.url)) {
      return send(res, 409, { error: 'That link is already in the library.' });
    }
    const logo = parseLogo(body);
    if (logo.error) return send(res, 400, { error: logo.error });
    const picked = await pickMode(body.mode, fields.url);

    const next = Object.assign({}, app, {
      name: fields.name,
      url: fields.url,
      description: fields.description,
      mode: picked.mode,
    });
    // The logo is left alone unless a new one is given or it is removed.
    if (logo.logo || logo.logoUrl || body.removeLogo) applyLogo(next, logo);
    await store.update(next);
    return send(res, 200, { app: publicApp(next, ownerHash), note: picked.note });
  }

  return send(res, 404, { error: 'Not found.' });
}

// Entry point: never throws, always answers.
async function handleApi(req, res, pathname) {
  try {
    await route(req, res, pathname);
  } catch (err) {
    if (res.headersSent) return;
    if (err instanceof StoreNotConfigured) {
      return send(res, 503, { error: err.message });
    }
    console.error(err);
    send(res, 500, { error: 'Something went wrong on the server.' });
  }
}

module.exports = { handleApi, store, ADMIN_PIN };
