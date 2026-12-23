// Postgres / Supabase adapter. One generic jsonb document table + an atomic counters table,
// auto-created on first boot. Safe to run alongside other schemas in a shared Supabase project.
const IDENT = /^[a-z_][a-z0-9_]*$/;          // schema names
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;     // json field names used for sorting (interpolated, so strictly alphanumeric)

export async function createPgDb({ url, schema = 'voice', ssl }) {
  if (!IDENT.test(schema)) throw new Error(`bad schema name "${schema}"`);
  const { default: pg } = await import('pg');
  // TLS is on for any remote host (Supabase, RDS, …) and off for this machine. `?sslmode=disable` turns it
  // off for a database on a private network (the bundled Docker Compose Postgres); `?sslmode=verify-full`
  // also checks the server certificate. The parameter is consumed here so the driver's own parsing cannot disagree.
  const u = new URL(url);
  const mode = u.searchParams.get('sslmode'); u.searchParams.delete('sslmode');
  const local = ['', 'localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  const off = mode === 'disable' || process.env.PGSSL === 'false' || (local && !mode);
  const pool = new pg.Pool({
    connectionString: u.toString(),
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: ssl ?? (off ? false : { rejectUnauthorized: mode === 'verify-full' }),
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

  return {
    kind: 'postgres',
    async get(coll, id) { const r = await q(`select data from ${S}.docs where coll=$1 and id=$2`, [coll, String(id)]); return r.rows[0]?.data ?? null; },
    async put(coll, id, doc) {
      await q(`insert into ${S}.docs(coll,id,data) values($1,$2,$3::jsonb)
               on conflict (coll,id) do update set data=excluded.data, updated_at=now()`, [coll, String(id), JSON.stringify(doc)]);
      return doc;
    },
    async insert(coll, id, doc) {
      const r = await q(`insert into ${S}.docs(coll,id,data) values($1,$2,$3::jsonb) on conflict do nothing`, [coll, String(id), JSON.stringify(doc)]);
      return r.rowCount === 1;
    },
    async patch(coll, id, partial) {
      const r = await q(`update ${S}.docs set data = data || $3::jsonb, updated_at=now() where coll=$1 and id=$2 returning data`, [coll, String(id), JSON.stringify(partial)]);
      return r.rows[0]?.data ?? null;
    },
    async del(coll, id) { const r = await q(`delete from ${S}.docs where coll=$1 and id=$2`, [coll, String(id)]); return r.rowCount === 1; },
    async list(coll, { where, sort = 'at', dir = 'desc', limit, offset = 0 } = {}) {
      if (!FIELD.test(sort)) throw new Error('bad sort field');
      const params = [coll];
      let sql = `select id, data from ${S}.docs where coll=$1`;
      if (where && Object.keys(where).length) { params.push(JSON.stringify(where)); sql += ` and data @> $${params.length}::jsonb`; }
      sql += ` order by data->>'${sort}' ${dir === 'asc' ? 'asc' : 'desc'} nulls last, id`;
      if (limit) { params.push(Number(limit)); sql += ` limit $${params.length}`; }
      if (offset) { params.push(Number(offset)); sql += ` offset $${params.length}`; }
      return (await q(sql, params)).rows.map(row);
    },
    async count(coll, where) {
      const params = [coll];
      let sql = `select count(*)::int n from ${S}.docs where coll=$1`;
      if (where && Object.keys(where).length) { params.push(JSON.stringify(where)); sql += ` and data @> $2::jsonb`; }
      return (await q(sql, params)).rows[0].n;
    },
    async delWhere(coll, where) {
      const r = await q(`delete from ${S}.docs where coll=$1 and data @> $2::jsonb`, [coll, JSON.stringify(where || {})]);
      return r.rowCount;
    },
    async counter(name) {
      const r = await q(`insert into ${S}.counters(name,value) values($1,1)
                         on conflict (name) do update set value = ${S}.counters.value + 1 returning value`, [name]);
      return Number(r.rows[0].value);
    },
    async ping() { await q('select 1'); return true; },
    async close() { await pool.end(); },
  };
}
