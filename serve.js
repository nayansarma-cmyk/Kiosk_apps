'use strict';

// Standalone server for running locally or on a host with a disk.
// On Vercel this file is not used: public/ is served as static files and api/ as functions.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { handleApi, store, ADMIN_PIN } = require('./lib/core');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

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
      handleApi(req, res, url.pathname);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url);
    } else {
      res.writeHead(405).end();
    }
  })
  .listen(PORT, () => {
    console.log(`Kiosk app library running on http://localhost:${PORT}`);
    console.log(`Kiosk view: http://localhost:${PORT}/?kiosk=1`);
    console.log(store.kind === 'file' ? `Data file: ${store.file}` : 'Data: Redis');
    if (!ADMIN_PIN) console.log('ADMIN_PIN is not set: apps can only be removed by whoever added them.');
  });
