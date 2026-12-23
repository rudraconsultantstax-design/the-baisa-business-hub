// Zero-dependency document store: one append-only JSONL journal per collection, held in memory.
// O(1) writes, crash-safe (a torn last line is ignored), auto-compacting. Single-process only —
// use the Postgres adapter (DATABASE_URL) for multi-instance deployments.
import fs from 'node:fs';
import path from 'node:path';

const NAME_RE = /^[a-z][a-z0-9_]*$/;

const matches = (doc, where) => !where || Object.entries(where).every(([k, v]) => doc?.[k] === v);
// Sort fields are compared as TEXT, exactly like Postgres' data->>'field', so both adapters order
// identically. Sort only on string fields (ISO timestamps, zero-padded sequence numbers).
function cmp(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // nulls last
  if (b == null) return -1;
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function createFileDb({ dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const colls = new Map();
  const countersFile = path.join(dir, 'counters.json');
  let counters = {};
  try { counters = JSON.parse(fs.readFileSync(countersFile, 'utf8')); } catch { counters = {}; }

  function compact(c) {
    const tmp = c.file + '.tmp';
    fs.writeFileSync(tmp, [...c.map].map(([id, doc]) => JSON.stringify({ id, doc })).join('\n') + (c.map.size ? '\n' : ''));
    fs.renameSync(tmp, c.file);
    c.lines = c.map.size;
  }
  function load(name) {
    if (!NAME_RE.test(name)) throw new Error(`bad collection name "${name}"`);
    let c = colls.get(name);
    if (c) return c;
    const file = path.join(dir, `${name}.jsonl`);
    c = { name, file, map: new Map(), lines: 0 };
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line);
          c.lines++;
          if (r.del) c.map.delete(r.id); else c.map.set(r.id, r.doc);
        } catch { /* torn write at the tail — ignore */ }
      }
      if (c.lines > 1000 && c.lines > c.map.size * 2) compact(c);
    }
    colls.set(name, c);
    return c;
  }
  const journal = (c, rec) => { fs.appendFileSync(c.file, JSON.stringify(rec) + '\n'); c.lines++; };
  const clone = (x) => (x == null ? x : structuredClone(x));

  return {
    kind: 'file',
    async get(coll, id) { return clone(load(coll).map.get(String(id))) ?? null; },
    async put(coll, id, doc) { const c = load(coll); id = String(id); c.map.set(id, clone(doc)); journal(c, { id, doc }); return clone(doc); },
    async insert(coll, id, doc) {
      const c = load(coll); id = String(id);
      if (c.map.has(id)) return false;
      c.map.set(id, clone(doc)); journal(c, { id, doc });
      return true;
    },
    async patch(coll, id, partial) {
      const c = load(coll); id = String(id);
      const cur = c.map.get(id);
      if (!cur) return null;
      const next = { ...cur, ...clone(partial) };
      c.map.set(id, next); journal(c, { id, doc: next });
      return clone(next);
    },
    async del(coll, id) {
      const c = load(coll); id = String(id);
      if (!c.map.delete(id)) return false;
      journal(c, { id, del: true });
      return true;
    },
    async list(coll, { where, sort = 'at', dir = 'desc', limit, offset = 0 } = {}) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(sort)) throw new Error('bad sort field');
      let rows = [...load(coll).map].filter(([, d]) => matches(d, where));
      rows.sort(([ia, a], [ib, b]) => {
        const r = cmp(a?.[sort], b?.[sort]);
        return (dir === 'desc' ? -r : r) || (ia < ib ? -1 : 1);
      });
      rows = rows.slice(offset, limit ? offset + limit : undefined);
      return rows.map(([id, d]) => ({ id, ...clone(d) }));
    },
    async count(coll, where) { return [...load(coll).map.values()].filter((d) => matches(d, where)).length; },
    async delWhere(coll, where) {
      const c = load(coll); let n = 0;
      for (const [id, d] of [...c.map]) if (matches(d, where)) { c.map.delete(id); journal(c, { id, del: true }); n++; }
      return n;
    },
    async counter(name) {
      counters[name] = (counters[name] || 0) + 1;
      const tmp = countersFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(counters));
      fs.renameSync(tmp, countersFile);
      return counters[name];
    },
    async ping() { return true; },
    async close() { colls.clear(); },
  };
}
