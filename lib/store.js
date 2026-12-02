'use strict';

// Where the app list is kept.
// - On Vercel (or anywhere a Redis REST address is configured): Upstash Redis.
// - Otherwise: one JSON file on disk.

const fs = require('fs');
const path = require('path');

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KEY = 'kiosk:apps';

class StoreNotConfigured extends Error {}

function redisStore() {
  async function cmd(...args) {
    const res = await fetch(REDIS_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + REDIS_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error('Redis: ' + (data.error || res.status));
    return data.result;
  }
  return {
    kind: 'redis',
    async list() {
      const values = (await cmd('HVALS', KEY)) || [];
      return values.map((v) => JSON.parse(v));
    },
    async add(app) {
      await cmd('HSET', KEY, app.id, JSON.stringify(app));
    },
    async remove(id) {
      await cmd('HDEL', KEY, id);
    },
  };
}

function fileStore() {
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const file = path.join(dir, 'apps.json');
  let apps = null;
  function load() {
    if (apps) return apps;
    fs.mkdirSync(dir, { recursive: true });
    try {
      apps = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // a corrupt file should fail loudly, not be overwritten
      apps = [];
    }
    return apps;
  }
  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(apps, null, 2));
    fs.renameSync(tmp, file);
  }
  return {
    kind: 'file',
    file,
    async list() {
      return load().slice();
    },
    async add(app) {
      load().push(app);
      save();
    },
    async remove(id) {
      apps = load().filter((a) => a.id !== id);
      save();
    },
  };
}

function missingStore() {
  const fail = async () => {
    throw new StoreNotConfigured();
  };
  return { kind: 'none', list: fail, add: fail, remove: fail };
}

let store;
if (REDIS_URL && REDIS_TOKEN) store = redisStore();
else if (process.env.VERCEL) store = missingStore(); // Vercel has no disk that lasts
else store = fileStore();

module.exports = { store, StoreNotConfigured };
