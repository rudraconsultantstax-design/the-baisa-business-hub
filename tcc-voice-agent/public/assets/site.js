// Marketing site behaviour. No third-party scripts; all text is inserted with textContent.
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); for (const k of kids) n.append(k); return n; };
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const hour = (h) => (h === 0 || h === 24 ? '12 midnight' : h === 12 ? '12 noon' : h < 12 ? `${h} am` : `${h - 12} pm`);

// ---- the example call, then the message slip ----
(function playCall() {
  const call = $('#call'), lines = [...document.querySelectorAll('#lines .line')], slip = $('#slip'), time = $('#call-time'), state = $('#call-state'), replay = $('#replay');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timers = [];
  const fmt = (s) => `0:${String(s).padStart(2, '0')}`;
  function finish() { call.classList.remove('ringing'); state.textContent = 'Call ended'; time.textContent = fmt(48); slip.classList.add('on'); replay.hidden = false; }
  function run() {
    timers.forEach(clearTimeout); timers = [];
    lines.forEach((l) => l.classList.remove('on')); slip.classList.remove('on'); replay.hidden = true;
    call.classList.add('ringing'); state.textContent = 'Incoming call'; time.textContent = fmt(0);
    if (reduce) { lines.forEach((l) => l.classList.add('on')); return finish(); }
    const at = [900, 3400, 5400, 7000, 8800, 11600]; // when each line is spoken
    lines.forEach((l, i) => timers.push(setTimeout(() => { if (i === 0) state.textContent = 'Answered by the assistant'; l.classList.add('on'); time.textContent = fmt(Math.round((i + 1) * 8)); }, at[i])));
    timers.push(setTimeout(finish, 13200));
  }
  replay.addEventListener('click', run);
  // Start when the call is on screen, not before.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { io.disconnect(); run(); } }, { threshold: 0.4 });
    io.observe(call);
  } else run();
})();

// ---- catalogue-driven sections: trades, plans, rules, form options ----
const KIND = { inbound: 'answers calls', service: 'reminder', promotional: 'needs consent' };
function showTrade(v, agents) {
  const panel = $('#panel');
  panel.replaceChildren(
    el('h3', { textContent: v.label }),
    el('p', { className: 'muted', textContent: `The assistant introduces itself as ${v.persona}. You can rename it.` }),
    v.sample ? el('p', { className: 'says' }, el('b', { textContent: `Example: ${v.sample.label}, for a business we have called ${v.sample.brand}` }), v.sample.line) : '',
    el('ul', { className: 'jobs' }, ...v.agents.map((k) => { const a = agents[k]; return el('li', {}, a.label, el('small', { textContent: KIND[a.category] || '' })); })),
  );
}
function plans(tiers) {
  const t = Object.fromEntries(tiers.map((x) => [x.key, x]));
  const order = ['reception', 'growth', 'scale'];
  if (!order.every((k) => t[k])) return;
  const heads = document.querySelectorAll('#plans thead th .price');
  order.forEach((k, i) => { heads[i].firstChild.textContent = inr(t[k].monthly) + ' '; });
  const rows = document.querySelectorAll('#plans tbody tr');
  const set = (row, f) => order.forEach((k, i) => { rows[row].children[i + 1].textContent = f(t[k]); });
  set(0, (x) => x.includedMinutes.toLocaleString('en-IN'));
  set(1, (x) => inr(x.overagePerMin));
  set(2, (x) => inr(x.setup));
  set(3, (x) => (x.agentLimit >= 50 ? 'All of them' : `Up to ${x.agentLimit}`));
}

fetch('/api/public/catalog').then((r) => r.json()).then((c) => {
  if (!c.ok) return;
  const agents = Object.fromEntries(c.agents.map((a) => [a.key, a]));
  const tabs = $('#tabs'), select = $('#f-trade');
  c.verticals.forEach((v, i) => {
    const b = el('button', { type: 'button', textContent: v.label, id: `tab-${v.key}` });
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(i === 0)); b.setAttribute('aria-controls', 'panel'); b.tabIndex = i === 0 ? 0 : -1;
    b.addEventListener('click', () => { tabs.querySelectorAll('[role=tab]').forEach((x) => { x.setAttribute('aria-selected', 'false'); x.tabIndex = -1; }); b.setAttribute('aria-selected', 'true'); b.tabIndex = 0; showTrade(v, agents); });
    tabs.append(b);
    select.append(el('option', { value: v.key, textContent: v.label }));
  });
  tabs.addEventListener('keydown', (e) => {
    const all = [...tabs.querySelectorAll('[role=tab]')], i = all.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? all[(i + 1) % all.length] : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? all[(i - 1 + all.length) % all.length] : null;
    if (next) { e.preventDefault(); next.focus(); next.click(); }
  });
  if (c.verticals[0]) showTrade(c.verticals[0], agents);
  plans(c.tiers);
  // Calling hours as the software applies them, read from the catalogue: the general hours, and for loan reminders
  // the narrower of those and the hours kept for lenders (the trade that has the EMI reminder). No hour is written
  // here as a number of its own, so the page cannot say one thing while the dialer does another.
  const w = c.window;
  if (w && Number.isFinite(w.start) && Number.isFinite(w.end)) {
    const lender = c.verticals.find((v) => v.callWindow && v.agents.includes('emi_reminder'));
    const from = lender ? Math.max(w.start, lender.callWindow.start) : w.start, to = lender ? Math.min(w.end, lender.callWindow.end) : w.end;
    const allDay = w.end - w.start >= 24, shorter = to > from && (from !== w.start || to !== w.end);
    $('#rule-window').textContent = (allDay ? 'On this service outgoing calls can be placed at any hour' : `Outgoing calls are made between ${hour(w.start)} and ${hour(w.end)}`)
      + (shorter ? `${allDay ? ', but' : ', and'} loan reminders only between ${hour(from)} and ${hour(to)}` : '') + ', India time.';
  }
  // A do-not-call request stays until the person asks for it to be removed (the text already on the page).
  // A number of days is promised only when the server is set to one. The block itself is made when the call's
  // result arrives, a moment after the call ends: the page says that, not "at once".
  if (!c.suppressionNeverExpires && Number(c.suppressionDays) > 0) $('#rule-stop').textContent = `If someone asks not to be called, the assistant ends the call. Their number is blocked as soon as the call's result reaches us, a moment after the call ends, and stays blocked for ${c.suppressionDays} days.`;
  // What the software itself erases, and what it does not hold: the audio stays with the voice provider.
  if (c.retentionDays) $('#rule-retain').textContent = `After ${c.retentionDays} days the service erases its transcript and summary of each call and its link to the recording. The recording itself is held by the voice provider, under that provider's own retention setting. You can see or erase everything this service holds about any phone number.`;
  if (c.consentText) $('#consent-text').textContent = c.consentText;
  if (c.seller?.name) { $('#brand').textContent = c.seller.name; $('#foot-name').textContent = [c.seller.name, c.seller.phone, c.seller.email].filter(Boolean).join(', '); }
}).catch(() => { $('#panel').replaceChildren(el('p', { className: 'muted', textContent: 'Examples could not be loaded. Request a demo and we will show you a live call.' })); });

// ---- demo request form ----
$('#lead').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, status = $('#lead-status'), send = $('#send');
  const say = (text, cls) => { status.textContent = text; status.className = cls; };
  const data = { name: f.name.value.trim(), phone: f.phone.value.trim(), business: f.business.value.trim(), vertical: f.vertical.value, website: f.website.value, consent: f.consent.checked, callMe: true };
  if (data.name.length < 2) { f.name.focus(); return say('Enter your name.', 'err'); }
  if (data.phone.replace(/\D/g, '').length < 10) { f.phone.focus(); return say('Enter a 10-digit mobile number.', 'err'); }
  if (!data.consent) { f.consent.focus(); return say('Tick the box so we are allowed to call you.', 'err'); }
  send.disabled = true; say('Sending your request.', '');
  try {
    const r = await fetch('/api/public/lead', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const j = await r.json();
    if (r.status === 429) say('Too many requests from this connection. Try again in a minute.', 'err');
    else if (!j.ok) say(j.error || 'That did not go through. Check the details and try again.', 'err');
    else { say(j.message || 'Request received. We will call you shortly.', 'ok'); f.reset(); }
  } catch { say('No connection. Check your internet and try again.', 'err'); }
  send.disabled = false;
});
