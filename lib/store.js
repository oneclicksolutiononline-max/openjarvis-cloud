// Data layer. One small interface over plain Postgres so the database can be
// Supabase, Neon or anything else; tests and local dev use an in-process
// Postgres (PGlite) so the exact same SQL is exercised.
import { readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { config } from './config.js';

export const id = (prefix) => prefix + '_' + randomBytes(12).toString('base64url');
export const sha = (value) => createHash('sha256').update(String(value)).digest('hex');

let shared = null;

async function connect() {
  const { databaseUrl } = config();
  if (databaseUrl) {
    const pg = (await import('pg')).default;
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, idleTimeoutMillis: 10000, ssl: /localhost|127\.0\.0\.1/.test(databaseUrl) ? false : { rejectUnauthorized: false } });
    const directUrl = config().databaseDirectUrl;
    // One dedicated connection per subscriber; closed when the subscriber leaves.
    const listen = directUrl ? async (channel, onMessage) => {
      const client = new pg.Client({ connectionString: directUrl, ssl: /localhost|127\.0\.0\.1/.test(directUrl) ? false : { rejectUnauthorized: false } });
      await client.connect();
      client.on('notification', (m) => onMessage(m.payload || ''));
      client.on('error', () => {});
      await client.query('listen ' + channel.replace(/[^a-z_]/g, ''));
      return () => client.end().catch(() => {});
    } : null;
    return { query: (text, params) => pool.query(text, params), exec: (text) => pool.query(text), listen, kind: 'postgres' };
  }
  if (config().onVercel) throw Object.assign(new Error('DATABASE_URL is not configured'), { code: 'NO_DATABASE' });
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  return { query: (text, params) => db.query(text, params), exec: (text) => db.exec(text), listen: (channel, onMessage) => db.listen(channel, onMessage), kind: 'pglite' };
}

export function createStore(db) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  const one = async (text, params) => (await q(text, params))[0] || null;
  return {
    kind: db.kind,
    q,
    // Realtime push: null when the database connection cannot LISTEN.
    listen: db.listen ? (onMessage) => db.listen('jarvis_agent', onMessage) : null,
    notify: (payload) => q("select pg_notify('jarvis_agent', $1)", [String(payload)]).catch(() => {}),

    // ---- devices and pairing -------------------------------------------
    async createDevice(name, role) {
      const token = randomBytes(32).toString('base64url');
      const device = { id: id('dev'), name: String(name || role).slice(0, 60), role };
      await q('insert into devices (id,name,role,token_hash) values ($1,$2,$3,$4)', [device.id, device.name, role, sha(token)]);
      return { ...device, token };
    },
    async deviceByToken(token) {
      if (!token || token.length < 20) return null;
      const d = await one('select id,name,role from devices where token_hash=$1 and not revoked', [sha(token)]);
      if (d) await q('update devices set last_seen=now() where id=$1', [d.id]);
      return d;
    },
    touchDevice: (deviceId) => q('update devices set last_seen=now() where id=$1 and not revoked returning id', [deviceId]),
    listDevices: () => q('select id,name,role,created_at,last_seen,revoked from devices order by created_at'),
    revokeDevice: (deviceId) => q('update devices set revoked=true where id=$1', [deviceId]),
    async createPairCode(role) {
      const code = String(100000 + (randomBytes(4).readUInt32BE() % 900000));
      await q("delete from pair_codes where expires_at < now()");
      await q("insert into pair_codes (code_hash,role,expires_at) values ($1,$2, now() + interval '5 minutes')", [sha(code), role]);
      return code;
    },
    async redeemPairCode(code) {
      // Codes are single use and short lived; a global attempt counter in kv
      // blocks brute forcing the 6 digits.
      const guard = await one("select value from kv where key='pair_failures'");
      const failures = guard?.value || { n: 0, since: Date.now() };
      if (Date.now() - failures.since > 15 * 60 * 1000) { failures.n = 0; failures.since = Date.now(); }
      if (failures.n >= 8) return { error: 'locked' };
      const row = await one('delete from pair_codes where code_hash=$1 and expires_at > now() returning role', [sha(String(code || ''))]);
      if (!row) {
        failures.n += 1;
        await q("insert into kv (key,value) values ('pair_failures',$1) on conflict (key) do update set value=$1, updated_at=now()", [JSON.stringify(failures)]);
        return { error: 'invalid' };
      }
      return { role: row.role };
    },

    // ---- conversations ---------------------------------------------------
    async createConversation(title = '') {
      const c = { id: id('conv'), title: title.slice(0, 80) };
      await q('insert into conversations (id,title) values ($1,$2)', [c.id, c.title]);
      return c;
    },
    getConversation: (cid) => one('select id,title,created_at,updated_at from conversations where id=$1', [cid]),
    listConversations: (limit = 40) => q('select id,title,updated_at from conversations order by updated_at desc limit $1', [limit]),
    deleteConversation: (cid) => q('delete from conversations where id=$1', [cid]),
    async appendMessage(cid, role, content) {
      const row = await one('select coalesce(max(seq),0)+1 as n from messages where conversation_id=$1', [cid]);
      await q('insert into messages (conversation_id,seq,role,content) values ($1,$2,$3,$4)', [cid, row.n, role, JSON.stringify(content)]);
      await q('update conversations set updated_at=now() where id=$1', [cid]);
      return row.n;
    },
    async replaceLastMessage(cid, content) {
      await q('update messages set content=$2 where conversation_id=$1 and seq=(select max(seq) from messages where conversation_id=$1)', [cid, JSON.stringify(content)]);
    },
    getMessages: (cid) => q('select seq,role,content,created_at from messages where conversation_id=$1 order by seq', [cid]),
    setTitle: (cid, title) => q('update conversations set title=$2 where id=$1', [cid, String(title).slice(0, 80)]),

    // ---- memory ------------------------------------------------------------
    async saveMemory(body, kind = 'fact') {
      const m = { id: id('mem'), kind: String(kind).slice(0, 24), body: String(body).trim().slice(0, 1000) };
      if (!m.body) throw new Error('empty memory');
      await q('insert into memories (id,kind,body) values ($1,$2,$3)', [m.id, m.kind, m.body]);
      return m;
    },
    listMemories: (limit = 200) => q('select id,kind,body,created_at,updated_at from memories order by updated_at desc limit $1', [limit]),
    async searchMemories(query, limit = 20) {
      const words = String(query).toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 8);
      if (!words.length) return this.listMemories(limit);
      const clauses = words.map((_, i) => `(case when lower(body) like $${i + 1} then 1 else 0 end)`).join('+');
      return q(`select id,kind,body,updated_at from (select *, ${clauses} as score from memories) t where score>0 order by score desc, updated_at desc limit ${Number(limit) | 0}`, words.map((w) => '%' + w.replace(/[%_]/g, '') + '%'));
    },
    async updateMemory(mid, body) {
      const rows = await q('update memories set body=$2, updated_at=now() where id=$1 returning id', [mid, String(body).trim().slice(0, 1000)]);
      return rows.length > 0;
    },
    async deleteMemory(mid) { return (await q('delete from memories where id=$1 returning id', [mid])).length > 0; },
    async clearMemories() { await q('delete from memories'); },

    // ---- reminders ---------------------------------------------------------
    async addReminder(body, dueAt) {
      const r = { id: id('rem'), body: String(body).trim().slice(0, 500), dueAt: new Date(dueAt).toISOString() };
      await q('insert into reminders (id,due_at,body) values ($1,$2,$3)', [r.id, r.dueAt, r.body]);
      return r;
    },
    listReminders: () => q("select id,due_at,body,status from reminders where status='pending' order by due_at limit 50"),
    dueReminders: () => q("select id,due_at,body from reminders where status='pending' and due_at <= now() order by due_at limit 10"),
    async setReminder(rid, status) { return (await q("update reminders set status=$2 where id=$1 and status='pending' returning id", [rid, status])).length > 0; },

    // ---- activity log ------------------------------------------------------
    async log(kind, summary, { risk = 'none', status = 'done', detail = null, deviceId = null } = {}) {
      const row = await one('insert into activity (kind,risk,status,summary,detail,device_id) values ($1,$2,$3,$4,$5,$6) returning id', [kind, risk, status, String(summary).slice(0, 400), detail ? JSON.stringify(detail) : null, deviceId]);
      return row.id;
    },
    setLogStatus: (logId, status) => q('update activity set status=$2 where id=$1', [logId, status]),
    listActivity: (limit = 100) => q('select id,ts,kind,risk,status,summary,device_id from activity order by id desc limit $1', [Math.min(500, Number(limit) | 0 || 100)]),

    // ---- commands for the laptop agent --------------------------------------
    async queueCommand(deviceId, action, args, ttlSeconds = 60) {
      const c = { id: id('cmd'), deviceId, action, args };
      await q("insert into commands (id,device_id,action,args,expires_at) values ($1,$2,$3,$4, now() + ($5 || ' seconds')::interval)", [c.id, deviceId, action, JSON.stringify(args || {}), String(ttlSeconds)]);
      await this.notify(deviceId);
      return c;
    },
    async claimCommands(deviceId) {
      await q("update commands set status='expired', updated_at=now() where status in ('queued','sent') and expires_at < now()");
      return q("update commands set status='sent', updated_at=now() where id in (select id from commands where device_id=$1 and status='queued' order by created_at limit 5) returning id,action,args", [deviceId]);
    },
    async finishCommand(deviceId, commandId, ok, result) {
      const rows = await q("update commands set status=$3, result=$4, updated_at=now() where id=$2 and device_id=$1 and status='sent' returning id", [deviceId, commandId, ok ? 'done' : 'failed', JSON.stringify(result ?? null)]);
      return rows.length > 0;
    },
    getCommand: (commandId) => one('select id,status,result,action from commands where id=$1', [commandId]),
    cancelAllCommands: () => q("update commands set status='cancelled', updated_at=now() where status in ('queued','sent')"),

    // ---- usage and budget -----------------------------------------------------
    async addUsage(model, u) {
      await q(`insert into usage_daily (day,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,searches,tts_chars,usd)
        values (current_date,$1,$2,$3,$4,$5,$6,$7,$8)
        on conflict (day,model) do update set input_tokens=usage_daily.input_tokens+$2, output_tokens=usage_daily.output_tokens+$3,
        cache_read_tokens=usage_daily.cache_read_tokens+$4, cache_write_tokens=usage_daily.cache_write_tokens+$5,
        searches=usage_daily.searches+$6, tts_chars=usage_daily.tts_chars+$7, usd=usage_daily.usd+$8`,
      [model, u.input || 0, u.output || 0, u.cacheRead || 0, u.cacheWrite || 0, u.searches || 0, u.ttsChars || 0, u.usd || 0]);
    },
    async usageTotals() {
      const row = await one(`select
        coalesce(sum(usd) filter (where day=current_date),0)::float as day_usd,
        coalesce(sum(usd) filter (where day>=date_trunc('month',current_date)),0)::float as month_usd,
        coalesce(sum(tts_chars) filter (where day>=date_trunc('month',current_date)),0)::float as month_tts_chars,
        coalesce(sum(searches) filter (where day>=date_trunc('month',current_date)),0)::float as month_searches
        from usage_daily`);
      return { dayUsd: row.day_usd, monthUsd: row.month_usd, monthTtsChars: row.month_tts_chars, monthSearches: row.month_searches };
    },

    // ---- key/value state (emergency stop, pending approvals) --------------------
    async getState(key) { return (await one('select value from kv where key=$1', [key]))?.value ?? null; },
    setState: (key, value) => q('insert into kv (key,value) values ($1,$2) on conflict (key) do update set value=$2, updated_at=now()', [key, JSON.stringify(value)]),
    delState: (key) => q('delete from kv where key=$1', [key])
  };
}

export async function initStore(db) {
  const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  return createStore(db);
}

// Shared store for serverless functions; schema is applied once per instance.
export function getStore() {
  if (!shared) shared = connect().then(initStore).catch((error) => { shared = null; throw error; });
  return shared;
}
export function setStoreForTests(store) { shared = store ? Promise.resolve(store) : null; }
