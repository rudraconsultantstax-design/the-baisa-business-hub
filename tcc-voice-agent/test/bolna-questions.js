// Stateful stand-in for the inventory read before and after a Bolna provisioning change.
// One store per fake server. Preserve duplicate inserts so tests can detect repeated writes.
export function mockQuestions(initial = {}) {
  const entries = new Map();
  let nextId = 0;
  function append(agent, fields) {
    const rows = entries.get(agent) || [];
    const created = fields.map((field) => ({ ...field, id: 'q-' + (++nextId) }));
    entries.set(agent, [...rows, ...created]);
    return created.map((row) => row.id);
  }
  for (const [agent, fields] of Object.entries(initial)) append(agent, fields);
  return (req, res, body) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (!pathname.startsWith('/dispositions/')) return false;
    const send = (code, payload) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
      return true;
    };
    if (req.method === 'GET' && pathname === '/dispositions/') {
      const agent = searchParams.get('agent_id');
      if (!agent) return send(400, {});
      return send(200, { agent_dispositions: entries.get(agent) || [], global_dispositions: [] });
    }
    const data = typeof body === 'string' && body ? JSON.parse(body) : body;
    if (req.method === 'POST' && pathname === '/dispositions/bulk' && data?.agent_id && Array.isArray(data.dispositions)) {
      return send(200, { ids: append(data.agent_id, data.dispositions) });
    }
    if (req.method === 'PUT' && data?.agent_id) {
      const item = entries.get(data.agent_id)?.find((d) => pathname === '/dispositions/' + d.id);
      if (item) {
        Object.assign(item, data);
        return send(200, {});
      }
    }
    return send(404, {});
  };
}
