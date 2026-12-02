'use strict';

// Where the app list is kept.
// - On Vercel (or anywhere a Redis REST address is configured): Upstash Redis.
// - Otherwise: one JSON file on disk.

const fs = require('fs');
const path = require('path');

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KEY = 'kiosk:apps';

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const TABLE = 'kiosk_apps';

// Thrown with a message that is safe to show on the page.
class StoreNotConfigured extends Error {}

// Supabase, through its REST interface. Needs the kiosk_apps table from supabase.sql.
function supabaseStore() {
  async function call(method, query, body) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}${query}`, {
      method,
      headers: {
        apikey: SUPABASE_KEY,
        authorization: 'Bearer ' + SUPABASE_KEY,
        'content-type': 'application/json',
        prefer: 'return=minimal',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return method === 'GET' ? res.json() : null;
    const err = await res.json().catch(() => ({}));
    if (err.code === 'PGRST205' || err.code === '42P01') {
      throw new StoreNotConfigured(
        'The Supabase table is missing. Run supabase.sql in the Supabase SQL editor, then reload.'
      );
    }
    if (err.code === '42501' || res.status === 401 || res.status === 403) {
      throw new StoreNotConfigured(
        'Supabase refused the change. SUPABASE_SERVICE_ROLE_KEY in Vercel must hold the service_role (secret) key, not the anon or publishable key. Fix it, then redeploy.'
      );
    }
    throw new StoreNotConfigured(
      `Supabase could not save this (${err.code || res.status}: ${err.message || 'no details'}). The kiosk_apps table may not match supabase.sql.`
    );
  }
  return {
    kind: 'supabase',
    async list() {
      return (await call('GET', '?select=data')).map((row) => row.data);
    },
    async add(app) {
      await call('POST', '', { id: app.id, data: app });
    },
    async update(app) {
      await call('PATCH', '?id=eq.' + encodeURIComponent(app.id), { data: app });
    },
    async remove(id) {
      await call('DELETE', '?id=eq.' + encodeURIComponent(id));
    },
  };
}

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
    async update(app) {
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
    async update(app) {
      apps = load().map((a) => (a.id === app.id ? app : a));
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
    throw new StoreNotConfigured(
      SUPABASE_URL
        ? 'Supabase is connected but its service role key is missing. Add SUPABASE_SERVICE_ROLE_KEY to the Vercel project, then redeploy.'
        : 'Storage is not set up yet. Connect a Supabase or Upstash Redis database to this Vercel project, then redeploy.'
    );
  };
  return { kind: 'none', list: fail, add: fail, update: fail, remove: fail };
}

let store;
if (SUPABASE_URL && SUPABASE_KEY) store = supabaseStore();
else if (REDIS_URL && REDIS_TOKEN) store = redisStore();
else if (process.env.VERCEL) store = missingStore(); // Vercel has no disk that lasts
else store = fileStore();

module.exports = { store, StoreNotConfigured };
