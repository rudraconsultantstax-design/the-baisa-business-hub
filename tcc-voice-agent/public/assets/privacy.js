fetch('/api/public/catalog').then((r) => r.json()).then((c) => {
  if (!c.ok) return;
  const set = (id, t) => { const n = document.getElementById(id); if (n && t) n.textContent = t; };
  set('brand', c.seller?.name); set('seller', c.seller?.name);
  // The number of days comes from the server's own setting. Until it is known the page says "the retention period".
  if (Number(c.retentionDays) > 0) set('retain', `${c.retentionDays} days`);
  // A do-not-call request stays until the person asks for it to be taken off (the text already on the page).
  // A number of days is promised only when the server is set to one.
  if (!c.suppressionNeverExpires && Number(c.suppressionDays) > 0) set('stop', `A do-not-call request is kept for ${c.suppressionDays} days so that we can honour it.`);
  const bits = [c.seller?.name, c.seller?.address, c.seller?.email, c.seller?.phone].filter(Boolean);
  if (bits.length > 1) set('contact', bits.join(', '));
}).catch(() => {});
