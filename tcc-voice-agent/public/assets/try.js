// "Talk to it now" on the website: a real conversation with the assistant of an example business, by typing or speaking.
// The answers and the message at the end are worked out by the server exactly as on a practice call in the portal
// (services/practice.js). The voice and the listening are the browser's own, borrowed from practice.js when needed.
const OPEN = {
  clinic: ['Root canal ka kitna kharcha hai?', 'Do din se daant mein dard hai. Kal subah aa sakta hoon?', 'Kya clinic Sunday ko khula hai?'],
  ca_tax: ['GST registration karwana hai, kaunse papers lagenge?', 'Income tax ka notice aaya hai, kal tak jawab dena hai', 'ITR bharne ki fees kitni hai?'],
  ecommerce: ['Mera order abhi tak nahi aaya', 'Saree pasand nahi aayi, wapas ho sakti hai?', 'Cash on delivery milega?'],
  real_estate: ['2 BHK flat dekhna hai, budget 45 lakh', 'Sunday ko site visit ho sakti hai?', 'Kiraye par dukaan chahiye'],
  education: ['NEET ke batch kab shuru honge?', 'Kya demo class mil sakti hai?', 'Fees kitni hai?'],
  nbfc: ['Business loan chahiye, kaise milega?', 'Gold loan ke liye kya chahiye?', 'Kisi se baat karwa dijiye'],
};
const NEXT = ['Kal subah ka time mil jaayega?', 'Mera naam Ravi Sharma hai', 'Haan, theek hai', 'Shaam ko call karwa dijiye', 'Bas itna hi, dhanyavaad'];
const MOST = 12; // lines a visitor can say in one test: the allowance of the day is shared by everybody who tries
const AGENT = 'receptionist';
const Ear = window.SpeechRecognition || window.webkitSpeechRecognition;
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const PROBLEM = {
  busy: 'Many people are talking to it just now. Wait a minute and ask again, or let us show you a live call.',
  enough: "Today's test calls are used up, and there are new ones tomorrow. Or leave your number, and we will show you a live call.",
  offline: 'No connection. Check your internet and ask again.',
  broken: 'The assistant could not answer just now. Ask again, or let us show you a live call.',
};
const DEAF = {
  'not-allowed': 'The microphone is blocked for this page. Allow it beside the web address, or just type.',
  'audio-capture': 'No microphone was found. You can type instead.',
  network: "The browser could not reach its speech service. You can type instead.",
  other: 'The browser stopped listening. Press the microphone to try again, or just type.',
};
DEAF['service-not-allowed'] = DEAF['not-allowed'];

async function send(path, trade, body) {
  let r, j;
  try { r = await fetch(`/api/example/practice/${path}?trade=${encodeURIComponent(trade)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); j = await r.json(); } catch { throw new Error('offline'); }
  if (r.ok && j.ok !== false) return j;
  // Used up for the day: for this kind of business only, or for all of them.
  if (/^PRACTICE_LIMIT/.test(j.code || '')) throw Object.assign(new Error('enough'), { only: j.code === 'PRACTICE_LIMIT_TRADE' });
  throw new Error(r.status === 429 || /^AI_(BUSY|TIMEOUT|DOWN|UNUSABLE)$/.test(j.code || '') ? 'busy' : 'broken');
}

export async function mountTry({ root, t, el, icon, hindiTime, trades, trade, onTrade }) {
  const known = {};
  async function about(key) {
    if (known[key]) return known[key];
    const r = await fetch(`/api/example/practice?trade=${encodeURIComponent(key)}`), j = await r.json(), a = j.assistants?.find((x) => x.key === AGENT);
    return r.ok && j.ready && a ? (known[key] = { name: j.persona, hello: a.welcome }) : null;
  }
  let who = await about(trade).catch(() => null);
  if (!who) return null; // the AI behind it is not switched on: the page does without this part

  const button = (text, onclick, cls = 'btn', ...before) => { const b = el('button', { type: 'button', className: cls, onclick }, ...before, text); return b; };
  const toForm = (cls = 'btn') => el('a', { href: '#ask', className: cls, textContent: t('Request a demo') });
  const side = el('div'), phone = el('div', { className: 'phone' }), plain = el('p', { className: 'plainly' });
  root.replaceChildren(el('div', { className: 'wrap try' }, side, plain, phone)); root.hidden = false;

  // ---- the voice and the ear ----
  let lib = null, voices = [], speaking = 0, sound = true; const alive = new Set();
  const synth = window.speechSynthesis;
  // Fetched when this part of the page comes near, so that the first word can be spoken within the press on "Start":
  // a phone allows sound only then.
  const prepare = () => { if (lib || !synth) return; lib = {}; import('/assets/practice.js').then((m) => { lib = m; }).catch(() => {}); const load = () => { voices = synth.getVoices(); }; load(); synth.addEventListener?.('voiceschanged', load); };
  if ('IntersectionObserver' in window) { const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { io.disconnect(); prepare(); } }, { rootMargin: '300px' }); io.observe(root); } else prepare();
  const voiceFor = (text) => { if (!lib?.chooseVoice || !voices.length) return null; const hindi = lib.isHindi(text); return hindi ? lib.chooseVoice(voices, 'hi', who.name) : lib.chooseVoice(voices, 'en', who.name); };
  const hush = () => { speaking++; alive.clear(); synth?.cancel(); };
  async function say(text) {
    const voice = sound && voiceFor(text); if (!voice) return false;
    hush(); const mine = speaking;
    for (const part of lib.pieces(lib.isHindi(text) ? lib.forHindiVoice(text) : text)) {
      if (mine !== speaking) return true;
      await new Promise((done) => {
        const u = new SpeechSynthesisUtterance(part); u.voice = voice; u.lang = voice.lang; alive.add(u);
        const over = () => { clearTimeout(limit); clearInterval(watch); alive.delete(u); done(); };
        const limit = setTimeout(over, 5000 + part.length * 130), watch = setInterval(() => { if (mine !== speaking) over(); }, 60); // some browsers never say that they have finished
        u.onend = over; u.onerror = over; synth.speak(u);
      });
    }
    return true;
  }
  let rec = null;
  const deafen = () => { const r = rec; rec = null; try { r?.abort(); } catch { /* it had stopped already */ } };
  function listen({ words, said, deaf }) {
    let quick = 0;
    const begin = () => {
      const mine = rec = new Ear(), at = Date.now(); let sure = '', all = '', why = null;
      mine.lang = 'hi-IN'; mine.interimResults = true; mine.maxAlternatives = 1;
      mine.onresult = (e) => { if (rec !== mine) return; sure = ''; all = ''; for (const r of e.results) { if (r.isFinal) sure += r[0].transcript; all += r[0].transcript; } words(all.trim()); };
      mine.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) why = DEAF[e.error] || DEAF.other; };
      mine.onend = () => {
        if (rec !== mine) return;
        const heard = sure.trim() || (why ? '' : all.trim()); if (heard) { rec = null; return said(heard); }
        quick = Date.now() - at < 400 ? quick + 1 : 0; // it ends at once, again and again: it is not going to work
        if (why || quick > 4) { rec = null; return deaf(why || DEAF.other); }
        setTimeout(() => { if (rec === mine) begin(); }, 200);
      };
      try { mine.start(); } catch { rec = null; deaf(DEAF.other); }
    };
    begin();
  }

  // ---- beside the conversation ----
  let call = null, result = null; // a call in progress, and what came of the last one
  function drawSide() {
    const picks = el('div', { className: 'picks', id: 'try-trades' }); picks.setAttribute('role', 'radiogroup'); picks.setAttribute('aria-labelledby', 'try-lab');
    for (const x of trades) {
      const on = x.key === trade, b = button(x.name(), () => { onTrade(x.key); change(x.key); side.querySelector('[aria-checked=true]')?.focus(); }, '');
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; b.dataset.key = x.key; picks.append(b);
    }
    picks.addEventListener('keydown', (e) => {
      const all = [...picks.children], i = all.indexOf(document.activeElement), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (step && i >= 0) { e.preventDefault(); all[(i + step + all.length) % all.length].click(); side.querySelector('[aria-checked=true]')?.focus(); }
    });
    side.replaceChildren(
      el('div', { className: 'sec-head' }, el('h2', { textContent: t('Talk to it now') }), el('p', { textContent: t('Be the customer who rings. No sign-up, no phone needed. At the end you see the message your front desk would have received.') })),
      el('span', { className: 'lab', id: 'try-lab', textContent: t('You are ringing') }), picks);
    plain.textContent = `${Ear ? t('If you speak, your browser sends the sound to its maker for recognition.') + ' ' : ''}${t('Nothing is saved here. The voice is the one of your browser; real calls have a different one.')}`;
  }
  async function change(key) {
    if (key === trade && !call && !result) return;
    hangUp(); trade = key; result = null; drawSide();
    const got = await about(key).catch(() => null); if (key !== trade) return;
    if (got) who = got; idle(!got);
  }

  // ---- before the call ----
  // The kinds of business whose test calls are used up, and on which day (in India) that was: nothing starts there until the next one.
  const usedUp = {}, today = () => new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
  const ready = (list, onpick) => el('div', { className: 'ready' }, ...list.map((s) => button(t(s), () => onpick(t(s)), '')));
  function idle(off = false) {
    phone.dataset.phase = 'idle'; const why = off ? 'broken' : [usedUp[trade], usedUp.all].includes(today()) ? 'enough' : null;
    phone.replaceChildren(el('div', { className: 'start' }, ...(why ? [el('p', { textContent: t(PROBLEM[why]) }), toForm()] : [
      el('p', { className: 'hello' }, el('b', { textContent: t('{name} answers', { name: t(who.name) }) }), who.hello),
      button(t('Start the call'), () => begin(), 'btn green', icon('phone')),
      el('span', { className: 'muted', textContent: t('Or start with one of these:') }), ready(OPEN[trade] || NEXT.slice(0, 3), (s) => begin(s)),
      el('p', { className: 'test', textContent: t('This is a test with an example business. What you type or say goes to an AI service, so use made-up names and details.') })])));
  }

  // ---- the call ----
  function hangUp() { hush(); deafen(); clearInterval(call?.tick); call = null; phone.removeAttribute('data-call'); }
  window.addEventListener('pagehide', hangUp);
  function begin(first) {
    prepare(); onTrade(trade); // the form at the end of the page then knows the trade too
    const me = call = { history: [], started: Date.now(), said: 0, mic: false, used: new Set(), phase: '' };
    const log = el('div', { className: 'log', tabIndex: 0 }); log.setAttribute('role', 'log'); log.setAttribute('aria-live', 'polite');
    const state = el('span', { className: 'state' }), live = el('p', { className: 'bub you live' }), note = el('div'), offers = el('div'); live.setAttribute('aria-hidden', 'true'); note.setAttribute('role', 'status');
    const text = el('input', { id: 'try-text', autocomplete: 'off', maxLength: 300, enterKeyHint: 'send' }), label = el('label', { className: 'sr', htmlFor: 'try-text' });
    const go = el('button', { type: 'submit', className: 'btn' }, icon('send')), mic = Ear ? button('', () => { if (me.mic) { me.mic = false; deafen(); live.remove(); if (me.phase === 'listening') turn(); } else { me.mic = true; note.replaceChildren(); if (['yours', 'speaking'].includes(me.phase)) { hush(); turn(); } } relabel(); }, 'btn quiet mic', icon('mic')) : null;
    const mute = button('', () => { sound = !sound; if (!sound) hush(); relabel(); }, 'btn small quiet'), end = button('', () => finish(), 'btn small danger');
    const STATE = { listening: 'Listening, speak now', yours: 'Your turn', thinking: 'Thinking', speaking: 'Speaking', stuck: 'Waiting', ending: 'Saying goodbye' };
    const clock = () => { state.textContent = `${mmss(Math.round((Date.now() - me.started) / 1000))}  ${t(STATE[me.phase] || '')}`; };
    const relabel = me.relabel = () => {
      clock(); label.textContent = t('Type what you want to say'); text.placeholder = t('Type here'); go.setAttribute('aria-label', t('Say it')); end.textContent = t('End call'); mute.textContent = t(sound ? 'Mute' : 'Sound on'); mute.hidden = !voices.length;
      log.setAttribute('aria-label', t('What is said')); if (mic) { mic.setAttribute('aria-label', t('Speak')); mic.setAttribute('aria-pressed', String(me.mic)); } offer();
    };
    const enter = (p) => { me.phase = phone.dataset.phase = p; clock(); for (const b of offers.querySelectorAll('button')) b.disabled = p === 'thinking'; };
    const down = () => { log.scrollTop = log.scrollHeight; };
    const add = (n) => { log.append(n); down(); return n; };
    // `booked` stays on the line in which it was said: the server keeps nothing of a test call and reads it from there.
    function line(from, said, booked) {
      me.history.push({ who: from, text: said, ...(booked ? { booked } : {}) });
      add(el('p', { className: `bub ${from === 'user' ? 'you' : ''}` }, el('b', { className: 'sr', textContent: `${from === 'user' ? t('You') : t(who.name)}: ` }), said));
      if (booked) add(el('p', { className: 'noted' }, icon('check', 20), t('Would be booked: {when}, {name}', { when: whenOf(booked), name: booked.name })));
    }
    function offer() {
      if (me.over) return;
      if (!me.said) return offers.replaceChildren(ready(OPEN[trade] || NEXT.slice(0, 3), user));
      offers.replaceChildren(ready(NEXT.filter((s) => !me.used.has(t(s))).slice(0, 3), user)); for (const b of offers.querySelectorAll('button')) b.disabled = me.phase === 'thinking';
    }
    function turn() {
      if (call !== me) return;
      if (!me.mic) { enter('yours'); if (matchMedia('(pointer: fine)').matches && phone.contains(document.activeElement)) text.focus({ preventScroll: true }); return; }
      enter('listening');
      listen({ words: (w) => { live.textContent = w; if (w) add(live); else live.remove(); }, said: (w) => { live.remove(); user(w); }, deaf: (why) => { live.remove(); me.mic = false; relabel(); note.replaceChildren(el('div', { className: 'oops', textContent: t(why) })); turn(); } });
    }
    async function aloud(said, last) {
      if (last) { me.over = true; offers.replaceChildren(); form.hidden = true; }
      enter(last ? 'ending' : 'speaking'); const heard = await say(said); if (call !== me || !['speaking', 'ending'].includes(me.phase)) return;
      if (!last) return turn();
      setTimeout(() => { if (call === me) finish(); }, heard ? 600 : 3200); // time to read the goodbye
    }
    function user(said) {
      if (call !== me || me.phase === 'thinking') return;
      hush(); deafen(); live.remove(); note.replaceChildren(); me.used.add(said); me.said++; line('user', said); offer(); answer();
    }
    async function answer() {
      enter('thinking'); const dots = add(el('p', { className: 'bub wait' }, el('i'), el('i'), el('i'))); dots.setAttribute('aria-hidden', 'true');
      try {
        const r = await send('reply', trade, { agent: AGENT, history: me.history }); dots.remove(); if (call !== me) return;
        line('assistant', r.text, r.booked); aloud(r.text, r.end || me.said >= MOST);
      } catch (e) {
        dots.remove(); if (call !== me) return; enter('stuck');
        if (e.message === 'enough') { usedUp[e.only ? trade : 'all'] = today(); me.over = me.enough = true; offers.replaceChildren(); form.hidden = true; } // nothing more can be said today
        note.replaceChildren(el('div', { className: 'oops' }, el('p', { textContent: t(PROBLEM[e.message] || PROBLEM.broken) }), el('div', { className: 'acts' }, e.message === 'enough' ? null : button(t('Ask again'), () => { log.focus({ preventScroll: true }); note.replaceChildren(); answer(); }, 'btn small quiet'), toForm('btn small'))));
        log.scrollTop = log.scrollHeight; note.scrollIntoView({ block: 'nearest' });
      }
    }
    function finish() {
      if (call !== me) return; const seconds = Math.round((Date.now() - me.started) / 1000), history = me.history;
      hangUp(); if (!me.said || me.enough) return idle();
      result = { trade, history, seconds }; workOut();
    }
    const form = el('form', { className: 'typed', noValidate: true }, label, text, mic, go);
    form.addEventListener('submit', (e) => { e.preventDefault(); const s = text.value.trim(); if (!s) return text.focus(); if (me.phase === 'thinking') return; text.value = ''; user(s); });
    phone.replaceChildren(el('div', { className: 'phone-bar' }, el('span', { className: 'dot' }), el('div', { className: 'who' }, el('b', { textContent: t(who.name) }), state), mute, end), log, note, offers, form); phone.setAttribute('data-call', ''); // the window then has one height, and only the conversation scrolls (site.css)
    me.tick = setInterval(clock, 1000); relabel(); line('assistant', who.hello);
    phone.scrollIntoView({ block: 'nearest' }); // smooth or not is said once, in base.css
    if (first) user(first); else aloud(who.hello);
  }

  // ---- after the call: the message ----
  function whenOf(b) {
    const d = new Date(`${b.day}T${b.time}:00+05:30`), day = { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }, hindi = hindiTime(...String(b.time).split(':').map(Number));
    if (Number.isNaN(+d)) return `${b.day} ${b.time}`;
    return hindi ? `${d.toLocaleDateString('hi-IN', day)}, ${hindi}` : d.toLocaleString('en-IN', { ...day, hour: 'numeric', minute: '2-digit' });
  }
  async function workOut() {
    const mine = result; phone.dataset.phase = 'thinking';
    const title = el('h3', { tabIndex: -1, textContent: t('Writing the message') });
    phone.replaceChildren(el('div', { className: 'after' }, title, el('p', { className: 'muted', textContent: t('The call has ended. This takes a few seconds.') }))); title.focus({ preventScroll: true });
    try { mine.r = await send('finish', mine.trade, { agent: AGENT, history: mine.history, seconds: mine.seconds }); mine.bad = null; } catch (e) { mine.bad = e.message; }
    if (result === mine) drawResult(true);
  }
  function drawResult(focus) {
    phone.dataset.phase = 'done'; const { r, bad, history, seconds } = result;
    const again = () => button(t('Talk again'), () => { result = null; idle(); phone.querySelector('button')?.focus(); }, 'btn quiet');
    const words = el('details', { className: 'said' }, el('summary', { textContent: t('Read the call again') }), ...history.map((l) => el('p', {}, el('b', { textContent: `${l.who === 'user' ? t('You') : t(who.name)}: ` }), l.text)));
    const title = el('h3', { tabIndex: -1, textContent: t(bad ? 'The message could not be written' : 'This is what your front desk would have received') });
    if (bad) phone.replaceChildren(el('div', { className: 'after' }, title, el('p', { textContent: t(PROBLEM[bad] || PROBLEM.broken) }), el('div', { className: 'acts' }, toForm(), bad === 'enough' ? null : button(t('Try again'), workOut, 'btn quiet')), words));
    else {
      const a = r.noted?.answers || {}, b = r.booked?.[0], on = new Set(r.effects.filter((e) => e.on).map((e) => e.what)), needs = a.intent || r.summary, person = r.outcome === 'needs_human' || a.needs_human === 'true';
      const row = (k, v) => (v ? [el('dt', { textContent: t(k) }), el('dd', { textContent: v })] : []), mark = (s, i = 'check', cls = '') => el('li', { className: cls }, icon(i, 18), t(s));
      const slip = el('article', { className: 'slip' }, el('div', { className: 'top' }, el('h4', { textContent: t('Phone message') }), el('small', { className: 'num', textContent: mmss(seconds) })),
        el('dl', {}, ...row('Caller', a.name || b?.name || t('No name given')), ...row('Needs', needs), ...row('Booked', b && whenOf(b)), ...row('Call back', b ? '' : a.callback_time)),
        el('ul', { className: 'marks' }, person ? mark('Wants a person', 'alert', 'urgent') : null, b ? mark('In the diary') : null, on.has('Do-not-call list') ? mark('No more calls to this number') : null, on.has('Message to the team') ? mark('Team alerted') : null, on.has('Lead') ? mark('Saved as a lead') : null));
      phone.replaceChildren(el('div', { className: 'after' }, title, slip, el('p', { className: 'muted', textContent: t('It was only a test, so nothing was saved or sent. On your own account the assistant knows your services, your prices and your hours.') }), el('div', { className: 'acts' }, toForm(), again()), words));
    }
    if (focus) title.focus({ preventScroll: true });
  }

  function draw() { drawSide(); if (call) call.relabel(); else if (result?.r || result?.bad) drawResult(false); else if (!result) idle(); }
  draw();
  return { draw, trade: (key) => { if (!call && !(result && !result.r && !result.bad)) change(key); } };
}
