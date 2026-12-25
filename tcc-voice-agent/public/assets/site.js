// The website. No third-party scripts; every word that comes from the server goes in as text. Hindi is fetched only when
// somebody reads it (hindi.js), and is looked up by the English sentence, so a new sentence is English until it is there.
import { icon } from '/assets/icons.js';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null && k !== '')); return n; };
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
for (const n of $$('[data-icon]')) n.replaceWith(icon(n.dataset.icon, Number(n.dataset.size) || 20));

// ---- two languages ----
let lang = 'en', words = {};
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (raw, k) => (k in v ? v[k] : raw));
const t = (english, v = {}) => fill((lang === 'hi' && words[english]) || english, v);
// data-t="..." names another sentence to look up, where one English word has two in Hindi.
const still = $$('[data-t]').map((n) => [n, n.textContent.replace(/\s+/g, ' ').trim(), n.dataset.t]), labels = $$('[data-t-label]').map((n) => [n, n.getAttribute('aria-label')]);
const redraw = []; // the parts that are drawn from the server's figures draw themselves again in the other language
async function read(to) {
  if (to === 'hi' && !words.hour) { try { const m = await import('/assets/hindi.js'); words = { ...m.HINDI, hour: m.hour }; } catch { return; } }
  lang = to; document.documentElement.lang = to === 'hi' ? 'hi' : 'en-IN';
  for (const [n, s, as] of still) n.textContent = (lang === 'hi' && words[as]) || t(s);
  for (const [n, s] of labels) n.setAttribute('aria-label', t(s));
  for (const b of $$('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === to));
  for (const f of redraw) f();
}
const store = { get: () => { try { return localStorage.getItem('site-language'); } catch { return null; } }, set: (v) => { try { localStorage.setItem('site-language', v); } catch { /* a private window: asked again next time */ } } };
for (const b of $$('[data-lang]')) b.addEventListener('click', () => { store.set(b.dataset.lang); read(b.dataset.lang); });

// ---- the example call: it is there to be read, and can be played ----
(function theCall() {
  const box = $('#call'), lines = $$('.line', box), slip = $('#slip'), state = $('#call-state'), time = $('#call-time'), replay = $('#replay');
  const facts = $$('dd>span', slip), marks = $('.marks', slip), AT = [600, 3600, 5600, 7200, 9000, 12200], NOTED = { 1: [1], 3: [0], 4: [2] }; // which line gives which line of the message
  let timers = [], end = null;
  const say = (s) => { state.textContent = t(s); };
  function stop() { timers.forEach(clearTimeout); timers = []; box.classList.remove('playing', 'ringing'); lines.forEach((l) => l.classList.remove('on')); [...facts, marks].forEach((n) => n.classList.remove('later')); time.textContent = '0:48'; end = null; redrawCall(); }
  const redrawCall = () => { say(end ? 'Answered by the assistant' : 'The call behind this message'); $('span', replay).textContent = t(end ? 'Stop' : 'Play the call'); $('.icon', replay).replaceWith(icon(end ? 'close' : 'play', 18)); };
  const wait = (ms, f) => timers.push(setTimeout(f, ms));
  function play() {
    end = true; redrawCall(); say('Incoming call'); time.textContent = '0:00';
    box.classList.add('playing', 'ringing'); [...facts, marks].forEach((n) => n.classList.add('later'));
    lines.forEach((l, i) => wait(AT[i], () => { if (!i) { say('Answered by the assistant'); box.classList.remove('ringing'); } l.classList.add('on'); time.textContent = `0:${String((i + 1) * 8 - 6).padStart(2, '0')}`; for (const f of NOTED[i] || []) wait(900, () => facts[f].classList.remove('later')); }));
    wait(14000, stop);
  }
  replay.addEventListener('click', () => (end ? stop() : play())); replay.hidden = calm; redraw.push(redrawCall);
})();

// ---- the bar at the bottom of a phone: there when neither the button at the top nor the form is in sight ----
if ('IntersectionObserver' in window) {
  const dock = $('#dock'), seen = new Map();
  const io = new IntersectionObserver((all) => { for (const e of all) seen.set(e.target, e.isIntersecting); const up = ![...seen.values()].some(Boolean); dock.classList.toggle('up', up); dock.inert = !up; }, { rootMargin: '-2px' });
  for (const n of [$('#hero-acts'), $('#ask'), $('#try')]) io.observe(n);
}
// The rules are open where there is room for them, and folded on a phone, where the headline says what matters.
if (matchMedia('(max-width: 820px)').matches) for (const d of $$('.rules details')) d.open = false;

// ---- what a missed call costs, from the visitor's own figures ----
const calc = { monthly: 6000, setup: 15000, name: 'Reception', touched: false };
function count() {
  const number = (id) => Number($(id).value.replace(/[^\d]/g, '')) || 0;
  const missed = number('#c-missed'), buy = Number($('#c-buy').value), worth = number('#c-worth'), sum = Math.round(missed * buy / 10 * worth * 4), top = Math.max(sum, calc.monthly, 1);
  $('#c-buy-out').textContent = buy; $('#c-buy').style.setProperty('--at', `${buy * 10}%`);
  $('#c-sum').textContent = inr(sum); $('#c-price').textContent = inr(calc.monthly); $('#c-plan').textContent = t('{plan} plan, a month', { plan: calc.name });
  $('.lost i').style.setProperty('--w', `${sum / top * 100}%`); $('.cost i').style.setProperty('--w', `${calc.monthly / top * 100}%`);
  $('#c-whose').textContent = t(calc.touched ? 'By your figures' : 'Example figures. Change them to yours.');
  $('#c-says').textContent = !missed || !buy || !worth ? t('Fill in all three to see the sum.') : sum < calc.monthly
    ? t('That is less than the {plan} plan costs. At this size you do not need it yet, and we would tell you so.', { plan: calc.name })
    : sum === calc.monthly ? t('That is just what the {plan} plan costs.', { plan: calc.name }) : t('That is {more} a month more than the {plan} plan costs.', { more: inr(sum - calc.monthly), plan: calc.name });
}
$('#calc').addEventListener('input', () => { calc.touched = true; count(); });
$('#calc').addEventListener('submit', (e) => e.preventDefault());
redraw.push(count); count();

// ---- the parts that come from the catalogue: trades, plans, rules, prices, the form ----
const KIND = { inbound: 'answers calls', service: 'reminder', promotional: 'needs consent' };
let c = null, trade = null, talk = null, chosen = '';
const nameOf = (v) => t(v.short || v.label);
// Every trade at once would push the rest off a phone, so the first ones are shown there, and the others at a press.
let unfolded = false; const folds = [];
function foldable(picks, many) {
  if (unfolded) return null;
  picks.classList.add('few'); const more = el('button', { type: 'button', className: 'more btn small quiet', textContent: t('All {n} kinds of business', { n: many }) });
  folds.push(() => { picks.classList.remove('few'); more.remove(); });
  const open = () => { unfolded = true; for (const f of folds.splice(0)) f(); };
  more.addEventListener('click', () => { open(); picks.children[FEW]?.focus(); }); picks.addEventListener('keydown', open); // the arrow keys go through all of them
  return more;
}
const FEW = 7; // as in site.css
// One choice for the whole page: the trade picked in one place is the trade everywhere, also in the form.
function pickTrade(key, from) {
  trade = key;
  const f = $('#f-trade'); if (from && (!f.value || f.value === chosen)) { f.value = key; chosen = f.value; }
  for (const b of $$('#tabs [role=tab]')) { const on = b.dataset.key === key; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
  showTrade(); if (from !== 'talk') talk?.trade(key);
}
function showTrade() {
  const v = c?.verticals.find((x) => x.key === trade); if (!v) return;
  const agents = Object.fromEntries(c.agents.map((a) => [a.key, a]));
  $('#panel').setAttribute('aria-labelledby', `tab-${v.key}`);
  $('#panel').replaceChildren(
    el('div', {}, el('h3', { textContent: t(v.label) }), el('p', { className: 'muted', textContent: t('The assistant introduces itself as {name}. You can rename it.', { name: t(v.persona) }) }),
      v.sample ? el('p', { className: 'line-said', textContent: t(v.sample.line) }) : null, v.sample ? el('small', { className: 'eg', textContent: t('Example: {call}, for a business we have called {brand}', { call: t(v.sample.label), brand: t(v.sample.brand) }) }) : null),
    el('ul', { className: 'jobs' }, ...v.agents.filter((k) => agents[k]).map((k) => el('li', {}, t(agents[k].label), el('small', { textContent: KIND[agents[k].category] ? t(KIND[agents[k].category]) : '' })))));
}
const hour = (h) => (lang === 'hi' ? words.hour(h) : h === 0 || h === 24 ? '12 midnight' : h === 12 ? '12 noon' : h < 12 ? `${h} am` : `${h - 12} pm`);
function drawCatalogue() {
  if (!c) return;
  for (const b of $$('#tabs [role=tab]')) b.textContent = nameOf(c.verticals.find((v) => v.key === b.dataset.key));
  for (const o of $$('#f-trade option[value]:not([value=""])')) o.textContent = t(c.verticals.find((v) => v.key === o.value).label);
  showTrade();
  // Plans. The words for whom a plan is stay on the page; every figure is the server's.
  const tiers = Object.fromEntries((c.tiers || []).map((x) => [x.key, x])), months = c.minTermMonths || 3;
  for (const card of $$('#plans article')) {
    const x = tiers[card.dataset.tier]; if (!x) { card.hidden = true; continue; }
    const set = (f, s) => { $(`[data-f=${f}]`, card).textContent = s; };
    set('monthly', inr(x.monthly)); set('minutes', x.includedMinutes.toLocaleString('en-IN')); set('extra', inr(x.overagePerMin)); set('setup', inr(x.setup));
    set('kinds', x.agentLimit >= 50 ? t('All of them') : t('Up to {n}', { n: x.agentLimit }));
  }
  $('#plan-terms').textContent = t('Prices exclude 18% GST. Setup and the first month are paid in advance, and the minimum term is {n} months. The first month counts as a full calendar month, whatever day you start. The assistant\'s phone number is included; your own phone company may charge for the calls you forward to it. Automatic WhatsApp messages to your own customers are an extra: they need your own WhatsApp Business account.', { n: months });
  $('#q-stop').textContent = t('Yes. The minimum term is {n} months. After that it runs from month to month, and you can end it with 30 days\' written notice.', { n: months });
  const small = (c.tiers || []).reduce((a, b) => (!a || b.monthly < a.monthly ? b : a), null);
  if (small) {
    Object.assign(calc, { monthly: small.monthly, setup: small.setup, name: small.name || $(`#plans [data-tier=${small.key}] h3`)?.textContent || calc.name }); count();
    $('#q-cost').textContent = t('From {price} a month with {minutes} call minutes, plus a one-time setup from {setup}. Prices exclude 18% GST.', { price: inr(small.monthly), minutes: small.includedMinutes.toLocaleString('en-IN'), setup: inr(small.setup) });
  }
  if (c.trialMinutes) $('#q-trial').textContent = t('Yes. A free trial has {n} call minutes in all, with your own callers. After that you decide.', { n: c.trialMinutes });
  // Calling hours as the software applies them, read from the catalogue: the general hours, and for loan reminders
  // the narrower of those and the hours kept for lenders (the trade that has the EMI reminder). No hour is written
  // here as a number of its own, so the page cannot say one thing while the dialer does another.
  const w = c.window, rule = (id, s) => { $(id).textContent = s; };
  if (w && Number.isFinite(w.start) && Number.isFinite(w.end)) {
    const lender = c.verticals.find((v) => v.callWindow && v.agents.includes('emi_reminder'));
    const from = lender ? Math.max(w.start, lender.callWindow.start) : w.start, to = lender ? Math.min(w.end, lender.callWindow.end) : w.end;
    const allDay = w.end - w.start >= 24, shorter = to > from && (from !== w.start || to !== w.end);
    rule('#rule-window', t(allDay ? (shorter ? 'On this service outgoing calls can be placed at any hour, but loan reminders only between {c} and {d}, India time.' : 'On this service outgoing calls can be placed at any hour, India time.')
      : shorter ? 'Outgoing calls are made between {a} and {b}, and loan reminders only between {c} and {d}, India time.' : 'Outgoing calls are made between {a} and {b}, India time.', { a: hour(w.start), b: hour(w.end), c: hour(from), d: hour(to) }));
  } else rule('#rule-window', t('Outgoing calls are made only inside the calling hours set for this service, and loan reminders inside the shorter hours kept for lenders.'));
  // A do-not-call request stays until the person asks for it to be removed. A number of days is promised only when the
  // server is set to one. The block itself is made when the call's result arrives, a moment after the call ends: the
  // page says that, not "at once".
  const days = !c.suppressionNeverExpires && Number(c.suppressionDays) > 0;
  rule('#rule-stop', t(days ? "If someone asks not to be called, the assistant ends the call. Their number is blocked as soon as the call's result reaches us, a moment after the call ends, and stays blocked for {n} days."
    : "If someone asks not to be called, the assistant ends the call. Their number is blocked as soon as the call's result reaches us, a moment after the call ends, and stays blocked until they ask for it to be removed.", { n: c.suppressionDays }));
  // What the software itself erases, and what it does not hold: the audio stays with the voice provider.
  const span = c.retentionDays ? t('{n} days', { n: c.retentionDays }) : t('the retention period');
  rule('#rule-retain', t("After {span} the service erases its transcript and summary of each call and its link to the recording. The recording itself is held by the voice provider, under that provider's own retention setting. You can see or erase everything this service holds about any phone number.", { span }));
  rule('#q-data', t("After {span} this service erases the transcript, the summary, the caller's name and its link to the recording. The recording is held by the voice provider, under its own retention setting. Personal data is not sold or used for advertising.", { span }));
  // What is kept as the proof of consent is the English sentence, so that one stays on the page in Hindi too.
  if (c.consentText) $('#consent-text').textContent = c.consentText;
  const inHindi = lang === 'hi' && words[$('#consent-text').textContent]; $('#consent-hi').hidden = !inHindi; $('#consent-hi').textContent = inHindi || '';
  $('#consent-text').textContent = (inHindi ? t('In English:') + ' ' : '') + (c.consentText || $('#consent-text').textContent);
  const s = c.seller || {};
  if (s.name) {
    $('#brand').textContent = s.name; for (const n of $$('[data-seller]')) n.textContent = lang === 'hi' ? t(s.name) : s.name;
    $('#foot-name').textContent = [s.name, s.phone, s.email].filter(Boolean).join(', ');
    document.title = `${t('AI phone receptionist for Indian businesses')} | ${s.name}`;
  }
  // Our own number is there only when the server is told to show it (SITE_SHOW_LINE): every call to it costs something.
  if (c.line?.phone) { const n = c.line.phone, said = n.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2'); for (const a of $$('[data-ring-to]')) { a.href = `tel:${n}`; a.textContent = said; } for (const p of $$('[data-ring]')) p.hidden = false; }
  const digits = String(s.phone || '').replace(/\D/g, '').replace(/^0+/, ''), to = digits.length === 10 ? `91${digits}` : digits;
  if (to.length >= 11) { for (const a of $$('[data-wa]')) { a.href = `https://wa.me/${to}?text=${encodeURIComponent(t('Namaste, I would like to hear the AI receptionist for my business.'))}`; a.rel = 'noopener'; a.hidden = false; } $('#wa-side').hidden = false; }
}
redraw.push(drawCatalogue);

const failed = () => { $('#panel').replaceChildren(el('p', { className: 'muted', textContent: t('Examples could not be loaded. Request a demo and we will show you a live call.') })); };
fetch('/api/public/catalog').then((r) => r.json()).then((got) => {
  if (!got.ok) return failed();
  c = got; const tabs = $('#tabs'), select = $('#f-trade'), list = c.verticals; // in the order of the server
  for (const v of list) {
    const b = el('button', { type: 'button', id: `tab-${v.key}` }); b.dataset.key = v.key;
    b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', 'panel'); b.addEventListener('click', () => pickTrade(v.key, 'tabs')); tabs.append(b);
    select.append(el('option', { value: v.key }));
  }
  tabs.addEventListener('keydown', (e) => {
    const all = $$('[role=tab]', tabs), i = all.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? all[(i + 1) % all.length] : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? all[(i - 1 + all.length) % all.length] : null;
    if (next) { e.preventDefault(); next.focus(); next.click(); }
  });
  const more = foldable(tabs, list.length); if (more) { tabs.after(more); redraw.push(() => { more.textContent = t('All {n} kinds of business', { n: list.length }); }); }
  // A link for one trade, /demo/transport, opens the page on that trade, in the form too.
  const asked = list.find((v) => v.key === new URLSearchParams(location.search).get('for'));
  drawCatalogue(); if (list[0]) pickTrade((asked || list[0]).key, asked && 'link');
  tryIt(list, !!asked);
}).catch(failed);

// ---- "talk to it": only where the server has it switched on ----
async function tryIt(list, asked) {
  try {
    const { mountTry } = await import('/assets/try.js');
    talk = await mountTry({ root: $('#try'), t, el, icon, hindiTime: (h, m) => (lang === 'hi' ? words.hour(h, m) : null), foldable, trades: list.map((v) => ({ key: v.key, open: v.open || [], name: () => nameOf(v) })), trade, onTrade: (k) => pickTrade(k, 'talk') });
  } catch { talk = null; }
  if (!talk) return;
  redraw.push(talk.draw); for (const n of $$('[data-try]')) n.hidden = false;
  if (asked && scrollY < 40) $('#try').scrollIntoView(); // this part is not there before the server has said so; who has scrolled already stays
  const second = $('#second'); second.href = '#try'; still.find(([n]) => n === second)[1] = 'Talk to it now'; second.textContent = t('Talk to it now');
}

// ---- the request for a demo ----
$('#lead').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, status = $('#lead-status'), send = $('#send');
  const say = (text, cls, v) => { status.textContent = t(text, v); status.className = cls; };
  const wrong = (box, text) => { box.setAttribute('aria-invalid', 'true'); box.focus(); say(text, 'err'); };
  for (const n of [f.name, f.phone, f.consent]) n.removeAttribute('aria-invalid');
  const data = { name: f.name.value.trim(), phone: f.phone.value.trim(), business: f.business.value.trim(), vertical: f.vertical.value, website: f.website.value, consent: f.consent.checked, callMe: true };
  if (data.name.length < 2) return wrong(f.name, 'Enter your name.');
  if (data.phone.replace(/\D/g, '').length < 10) return wrong(f.phone, 'Enter a 10-digit mobile number.');
  if (!data.consent) return wrong(f.consent, 'Tick the box so we are allowed to call you.');
  send.disabled = true; say('Sending your request.', '');
  try {
    const r = await fetch('/api/public/lead', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const j = await r.json().catch(() => ({})); // an answer from something in front of the server is no JSON
    if (r.status === 429) say(j.code === 'FULL' ? 'We have had a lot of requests today. Please try again tomorrow.' : 'Too many requests from this connection. Try again in a minute.', 'err');
    else if (!j.ok) say((r.status < 500 && j.error) || 'That did not go through. Check the details and try again.', 'err'); // what went wrong inside the server says nothing to a visitor
    else if (j.hours) { say('We call between {a} and {b}, India time. Our team will call you then.', 'ok', { a: hour(j.hours.start), b: hour(j.hours.end) }); f.reset(); chosen = ''; }
    else { say(j.calling ? 'Our AI assistant is calling you now.' : 'Request received. We will call you shortly.', 'ok'); f.reset(); chosen = ''; } // why the assistant does not ring at once says nothing to a visitor
  } catch { say('No connection. Check your internet and try again.', 'err'); }
  send.disabled = false; if (document.activeElement === document.body) send.focus({ preventScroll: true }); // a switched-off button loses the keyboard
});

// The language of an earlier visit, or the one in the link (/?lang=hi), or the one the phone is set to.
const asked = new URLSearchParams(location.search).get('lang'), first = ['hi', 'en'].includes(asked) ? asked : store.get() || (/^hi\b/i.test(navigator.language || '') ? 'hi' : 'en');
if (first === 'hi') read('hi');
