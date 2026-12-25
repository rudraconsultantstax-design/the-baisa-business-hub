fetch('/api/public/catalog').then((r) => r.json()).then((c) => {
  if (!c.ok) return;
  const set = (id, t) => { const n = document.getElementById(id); if (n && t) n.textContent = t; };
  set('brand', c.seller?.name); set('seller', c.seller?.name);
  if (Number(c.trialMinutes) > 0) set('trial', String(c.trialMinutes));
  // The number of days comes from the server's own setting. Until it is known the page says "the retention period".
  if (Number(c.retentionDays) > 0) set('retain', `${c.retentionDays} days`);
  // A do-not-call request stays until the person asks for it to be taken off (the text already on the page).
  // A number of days is promised only when the server is set to one.
  if (!c.suppressionNeverExpires && Number(c.suppressionDays) > 0) set('stop', `A do-not-call request is kept for ${c.suppressionDays} days so that we can honour it.`);
  // Without an e-mail address and a phone number the page says so: people have a right to know how to reach us.
  const who = [c.seller?.name, c.seller?.address].filter(Boolean).join(', '), ways = [c.seller?.email, c.seller?.phone].filter(Boolean);
  set('contact', ways.length ? [who, ...ways].filter(Boolean).join(', ') : `${who ? `${who}. ` : ''}No e-mail address and no phone number have been entered here yet.`);
}).catch(() => {});
