// Postgres / Supabase adapter. One generic jsonb document table + an atomic counters table,
// auto-created on first boot. Safe to run alongside other schemas in a shared Supabase project.
// What is kept, how filters match, how rows are ordered and paged are the file store's own rules (imported from
// file.js), so both stores answer the same.
import fs from 'node:fs';
import { log } from '../util/log.js';
import { SORT_RE, asDoc, cleanText, collName, docId, filterOf, isEmpty, notEmpty, pageNum, patchOf, searchOf } from './file.js';

const IDENT = /^[a-z_][a-z0-9_]*$/;          // schema names

// Which TLS to use for a database URL. Returns the URL without the settings read here (the driver's own parsing
// would otherwise overrule ours), the `ssl` option for the driver, and a warning to show when nothing checks who
// answers. The modes mean what they mean for psql:
//   disable       no TLS — only for a database on a private network (the bundled Docker Compose Postgres)
//   (none given)  TLS on for any remote host, off for this machine; the certificate is NOT checked
//   require       TLS, certificate not checked          no-verify   the same, chosen on purpose (no warning)
//   verify-ca     TLS, certificate checked              verify-full TLS, certificate and host name checked
// Checking cannot be the default: Supabase's poolers, Amazon RDS, Heroku and others present certificates signed
// by the provider's own CA, which Node does not trust until that CA file is supplied — the documented connection
// strings would stop working. So the default stays "encrypted, not checked", says so at start-up, and checking is
// one setting away: ?sslmode=verify-full (or PGSSLMODE), plus sslrootcert=<file> / PGSSLROOTCERT for a provider CA.
// Giving a CA file on its own switches certificate checking on.
export function pgSsl(url, env = process.env) {
  // Said without repeating the value: it holds the database password.
  const bad = (why) => Object.assign(new Error(`DATABASE_URL is not a database address (${why}). It should look like postgres://user:password@host:5432/database.`), { code: 'DATABASE_URL_BAD' });
  let u;
  try { u = new URL(String(url).trim()); } catch { throw bad('it cannot be read as an address'); }
  if (!/^(postgres(ql)?|socket):$/.test(u.protocol)) throw bad(`it starts with "${u.protocol}//", which is another kind of database or service`);
  const take = (k) => { const v = u.searchParams.get(k); u.searchParams.delete(k); return v; };
  const set = (v) => String(v ?? '').trim(); // a setting left empty or holding only spaces is not set
  const mode = set(take('sslmode')) || set(env.PGSSLMODE);
  const caFile = set(take('sslrootcert')) || set(env.PGSSLROOTCERT);
  const local = ['', 'localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  const connectionString = u.toString();
  if (mode === 'disable' || set(env.PGSSL) === 'false' || (local && !mode)) return { connectionString, ssl: false, warning: '' };
  const ca = caFile ? fs.readFileSync(caFile, 'utf8') : '';
  const check = mode === 'verify-full' ? 'full' : mode === 'verify-ca' || (ca && mode !== 'no-verify') ? 'ca' : '';
  if (check) return { connectionString, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}), ...(check === 'ca' ? { checkServerIdentity: () => undefined } : {}) }, warning: '' };
  const warning = local || mode === 'no-verify' ? '' : `The connection to the database at ${u.hostname} is encrypted, but the app is not checking that the server is the real one. To check it, add ?sslmode=verify-full to DATABASE_URL; if your provider signs its certificates itself (Supabase, Amazon RDS), also set PGSSLROOTCERT to the CA certificate file it gives you. To keep things as they are and hide this message, add ?sslmode=no-verify.`;
  return { connectionString, ssl: { rejectUnauthorized: false }, warning };
}
// PG_POOL_MAX left empty, or not a whole number of 1 or more, means the default: a pool of 0 could never connect.
export const poolMax = (v) => { const n = Math.trunc(Number(String(v ?? '').trim() || 10)); return Number.isFinite(n) && n >= 1 ? n : 10; };
const PAGE = 200, BATCH_CHARS = 4 << 20; // records read or written at a time by dump() and restore(): a call with its transcript can be long
const warned = new Set(); // one reminder per database host, not one per connection pool

export async function createPgDb({ url, schema = 'voice', ssl }) {
  if (!IDENT.test(schema)) throw new Error(`bad schema name "${schema}"`);
  const { default: pg } = await import('pg');
  const tls = pgSsl(url);
  if (ssl === undefined && tls.warning && !warned.has(tls.warning)) { warned.add(tls.warning); log.warn('db', tls.warning); }
  const pool = new pg.Pool({
    connectionString: tls.connectionString,
    max: poolMax(process.env.PG_POOL_MAX),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: ssl ?? tls.ssl,
  });
  pool.on('error', (e) => console.error('[pg] idle client error', e.message));
  const S = schema;
  const q = (text, params) => pool.query(text, params);

  await q(`create schema if not exists ${S}`);
  await q(`create table if not exists ${S}.docs (
    coll text not null, id text not null, data jsonb not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    primary key (coll, id))`);
  await q(`create index if not exists docs_data_gin on ${S}.docs using gin (data jsonb_path_ops)`);
  await q(`create index if not exists docs_coll_at on ${S}.docs (coll, (data->>'at'))`);
  await q(`create table if not exists ${S}.counters (name text primary key, value bigint not null default 0)`);
  await q(`alter table ${S}.docs enable row level security`);
  await q(`alter table ${S}.counters enable row level security`);

  const row = (r) => ({ id: r.id, ...r.data });
  // The SQL for a filter (see filterOf in file.js), appended after "coll=$1".
  const cond = (where, params) => {
    const f = filterOf(where);
    let sql = '';
    if (f && Object.keys(f.has).length) { params.push(JSON.stringify(f.has)); sql += ` and data @> $${params.length}::jsonb`; }
    for (const k of f?.lacks ?? []) { params.push(k); sql += ` and not (data ? $${params.length}::text)`; }
    return sql;
  };
  // The same for a search (see searchOf in file.js): strpos, not LIKE, so that % and _ stand for themselves. The
  // field names are checked there, letters, digits and underscores only; the texts go in as parameters.
  const holds = (search, params) => {
    const terms = searchOf(search);
    return terms ? ` and (${terms.map(([k, text]) => { params.push(text); return `strpos(lower((data->>'${k}') collate "C"), $${params.length}::text) > 0`; }).join(' or ')})` : '';
  };

  const tallyOf = async (c) => {
    const docs = (await c.query(`select coll, count(*)::int n from ${S}.docs group by coll order by coll collate "C"`)).rows;
    return { docs: Object.fromEntries(docs.map((r) => [r.coll, r.n])), counters: (await c.query(`select count(*)::int n from ${S}.counters`)).rows[0].n };
  };

  // One connection for a whole transaction. A connection that breaks while nobody is waiting for an answer says so
  // with an 'error' event, and one that nobody hears stops the program: it is heard here, and the next query fails.
  // Given back unfinished, it is closed, which makes the database undo or forget what it was doing.
  const heard = () => {};
  const take = async () => { const c = await pool.connect(); c.on('error', heard); return c; };
  const give = (c, done) => { if (done) c.off('error', heard); c.release(!done); };

  return {
    kind: 'postgres',
    async get(coll, id) { const r = await q(`select data from ${S}.docs where coll=$1 and id=$2`, [collName(coll), docId(id)]); return r.rows[0]?.data ?? null; },
    async put(coll, id, doc) {
      const d = asDoc(doc);
      await q(`insert into ${S}.docs(coll,id,data) values($1,$2,$3::jsonb)
               on conflict (coll,id) do update set data=excluded.data, updated_at=now()`, [collName(coll), docId(id), JSON.stringify(d)]);
      return d;
    },
    async insert(coll, id, doc) {
      const r = await q(`insert into ${S}.docs(coll,id,data) values($1,$2,$3::jsonb) on conflict do nothing`, [collName(coll), docId(id), JSON.stringify(asDoc(doc))]);
      return r.rowCount === 1;
    },
    async patch(coll, id, partial) {
      const { set, unset } = patchOf(partial);
      const r = await q(`update ${S}.docs set data = (data || $3::jsonb) - $4::text[], updated_at=now() where coll=$1 and id=$2 returning data`, [collName(coll), docId(id), JSON.stringify(set), unset]);
      return r.rows[0]?.data ?? null;
    },
    async del(coll, id) { const r = await q(`delete from ${S}.docs where coll=$1 and id=$2`, [collName(coll), docId(id)]); return r.rowCount === 1; },
    async getMany(coll, ids) {
      const want = ids.map(docId);
      const got = want.length ? new Map((await q(`select id, data from ${S}.docs where coll=$1 and id = any($2::text[])`, [collName(coll), want])).rows.map((r) => [r.id, r])) : new Map();
      return want.filter((id) => got.has(id)).map((id) => row(got.get(id)));
    },
    async list(coll, { where, search, sort = 'at', dir = 'desc', limit, offset } = {}) {
      if (!SORT_RE.test(sort)) throw new Error('bad sort field');
      const params = [collName(coll)];
      let sql = `select id, data from ${S}.docs where coll=$1` + cond(where, params) + holds(search, params);
      // collate "C" = code-point order whatever the database's own locale, which is the order the file store uses.
      sql += ` order by (data->>'${sort}') collate "C" ${dir === 'asc' ? 'asc' : 'desc'} nulls last, id collate "C"`;
      const lim = pageNum(limit), off = pageNum(offset);
      if (lim) { params.push(lim); sql += ` limit $${params.length}`; }
      if (off) { params.push(off); sql += ` offset $${params.length}`; }
      return (await q(sql, params)).rows.map(row);
    },
    async count(coll, where, { search } = {}) {
      const params = [collName(coll)];
      return (await q(`select count(*)::int n from ${S}.docs where coll=$1` + cond(where, params) + holds(search, params), params)).rows[0].n;
    },
    async delWhere(coll, where) {
      const params = [collName(coll)];
      return (await q(`delete from ${S}.docs where coll=$1` + cond(where, params), params)).rowCount;
    },
    async counter(name) {
      const r = await q(`insert into ${S}.counters(name,value) values($1,1)
                         on conflict (name) do update set value = ${S}.counters.value + 1 returning value`, [cleanText(String(name))]);
      return Number(r.rows[0].value);
    },
    // The three below mean the same as in file.js, which says what they are for.
    async tally() { return tallyOf(pool); },
    async *dump() {
      const c = await take();
      let done = false;
      try {
        // One snapshot for the whole read: every page shows the same moment, however long the reader takes.
        await c.query('begin isolation level repeatable read read only');
        for (let after = ['', ''], full = true; full;) {
          const { rows } = await c.query(`select coll, id, data from ${S}.docs where (coll, id) > ($1, $2) order by coll, id limit ${PAGE}`, after);
          for (const r of rows) yield { coll: r.coll, id: r.id, doc: r.data };
          if ((full = rows.length === PAGE)) after = [rows[PAGE - 1].coll, rows[PAGE - 1].id];
        }
        for (const r of (await c.query(`select name, value from ${S}.counters order by name`)).rows) yield { counter: r.name, value: Number(r.value) };
        await c.query('commit'); done = true;
      } finally { give(c, done); }
    },
    async restore(records, { force = false, keep = [] } = {}) {
      const c = await take();
      let done = false;
      try {
        await c.query('begin');
        await c.query(`lock table ${S}.docs, ${S}.counters in exclusive mode`); // a server that is still running waits with its writes
        const had = await tallyOf(c);
        if (!force && !isEmpty(had)) throw notEmpty(had);
        const out = { docs: {}, counters: 0, kept: {}, replaced: had };
        for (const name of keep) if (had.docs[name]) out.kept[name] = had.docs[name];
        await c.query(`delete from ${S}.docs where coll <> all($1::text[])`, [keep]);
        let batch = [], size = 0;
        const flush = async () => {
          if (!batch.length) return;
          const rows = [0, 1, 2].map((k) => batch.map((b) => b[k]));
          // Kept records step aside only for a later word on the same thing (saidAt in file.js).
          if (batch.some((b) => keep.includes(b[0]))) {
            const { rows: beaten } = await c.query(`delete from ${S}.docs o using (select t.c, t.i, t.d::jsonb as d from unnest($1::text[], $2::text[], $3::text[]) as t(c, i, d) where t.c = any($4::text[])) n where o.coll = n.c and o.id = n.i
                                                      and coalesce(n.d->>'revokedAt', n.d->>'at', '') collate "C" > coalesce(o.data->>'revokedAt', o.data->>'at', '') collate "C" returning o.coll`, [...rows, keep]);
            for (const { coll } of beaten) if (!--out.kept[coll]) delete out.kept[coll];
          }
          const r = await c.query(`insert into ${S}.docs(coll, id, data) select t.c, t.i, t.d::jsonb from unnest($1::text[], $2::text[], $3::text[]) as t(c, i, d)
                                   on conflict (coll, id) do nothing returning coll`, rows);
          for (const { coll } of r.rows) out.docs[coll] = (out.docs[coll] || 0) + 1;
          batch = []; size = 0;
        };
        for await (const r of records) {
          if (r.counter !== undefined) {
            await c.query(`insert into ${S}.counters(name, value) values($1, $2) on conflict (name) do update set value = greatest(${S}.counters.value, excluded.value)`, [r.counter, r.value]);
            out.counters++; continue;
          }
          const data = JSON.stringify(r.doc);
          batch.push([collName(r.coll), r.id, data]);
          if ((size += data.length) > BATCH_CHARS || batch.length === PAGE) await flush();
        }
        await flush();
        await c.query('commit'); done = true;
        return out;
      } finally { give(c, done); }
    },
    async ping() { await q('select 1'); return true; },
    async problems() { return []; }, // counters live in the database beside the records, so they cannot fall out of step with them
    async close() { await pool.end(); },
  };
}
