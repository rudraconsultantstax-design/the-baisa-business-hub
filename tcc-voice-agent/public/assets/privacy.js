fetch('/api/public/catalog').then((r) => r.json()).then((c) => {
  if (!c.ok) return;
  const set = (id, t) => { const n = document.getElementById(id); if (n && t) n.textContent = t; };
  set('brand', c.seller?.name); set('seller', c.seller?.name); set('retain', String(c.retentionDays)); set('stop', String(c.suppressionDays));
  const bits = [c.seller?.name, c.seller?.address, c.seller?.email, c.seller?.phone].filter(Boolean);
  if (bits.length > 1) set('contact', bits.join(', '));
}).catch(() => {});
