// The practice call: talk to an assistant in the browser, without a phone. One screen, used by the client portal
// and by the reseller's console. The words come from the server (the assistant's real script and an AI model); the
// listening and the speaking are the browser's own free functions, so no sound passes through this server.
import { h, head, tag, field, input, select, toast, flag, transcript, dur, words, phone, PHONE_HELP, atTime } from '/assets/ui.js';

// ---------------------------------------------------------------- the voice
// Hindi words as the scripts write them in English letters. A Hindi voice reads "main hoon" like English, so for
// the ear (never on the screen) these are handed to it in Hindi letters. Words that are also English ones ("to",
// "the", "is") are left out.
const HINDI = Object.fromEntries(`namaste नमस्ते|namaskar नमस्कार|ji जी|haan हाँ|nahi नहीं|nahin नहीं|main मैं|mein में|hoon हूँ|hai है|hain हैं|ho हो|hum हम|aap आप|aapka आपका|aapki आपकी|aapke आपके|aapko आपको|aapne आपने|aapse आपसे
hamari हमारी|hamara हमारा|hamare हमारे|humari हमारी|meri मेरी|mera मेरा|mere मेरे|unke उनके|unki उनकी|unka उनका|yeh यह|ye ये|woh वह|ka का|ki की|ke के|ko को|se से|ne ने|aur और|ya या|kya क्या|kab कब|kaun कौन|kaise कैसे|kitna कितना|koi कोई|kuch कुछ
ek एक|baat बात|baare बारे|saath साथ|liye लिए|tak तक|abhi अभी|bhi भी|pehle पहले|dobara दोबारा|phir फिर|kal कल|aaj आज|baje बजे|tareekh तारीख|sakta सकता|sakti सकती|sakte सकते|rahe रहे|rahi रही|raha रहा|aa आ|kar कर|karna करना|karne करने|karenge करेंगे|karein करें|karwa करवा
dein दें|doon दूँ|dunga दूँगा|lein लें|le ले|kiya किया|ki की|thi थी|tha था|hua हुआ|paya पाया|poocha पूछा|daala डाला|apni अपनी|apna अपना|apne अपने|madad मदद|zaroorat ज़रूरत|zaroori ज़रूरी|sandesh संदेश|chhota छोटा|sa सा|anubhav अनुभव|chahiye चाहिए
boliye बोलिए|bataiye बताइए|samay समय|dhanyavaad धन्यवाद|dhanyavad धन्यवाद|shukriya शुक्रिया|theek ठीक|bilkul बिल्कुल|kijiye कीजिए|maaf माफ़|shubh शुभ|din दिन`.split(/[|\n]/).map((p) => p.trim().split(' ')));
const NOT_PROOF = new Set(['main', 'ho', 'se', 'ne', 'le', 'sa', 'ye', 'ya', 'din', 'hum']); // too short or too English to show that a line is Hindi
const DEVANAGARI = /[\u0900-\u097F]/;
export const isHindi = (text) => DEVANAGARI.test(text) || (text.toLowerCase().match(/[a-z]+/g) || []).filter((w) => HINDI[w] && !NOT_PROOF.has(w)).length >= 2;
export const forHindiVoice = (text) => text.replace(/[A-Za-z]+/g, (w) => (Object.hasOwn(HINDI, w.toLowerCase()) ? HINDI[w.toLowerCase()] : w));

// Chrome goes silent about 15 seconds into one piece of speech. Pieces of a hundred characters last about seven.
export function pieces(text, max = 110) {
  const out = [];
  for (let rest = String(text).replace(/\s+/g, ' ').trim(); rest;) {
    if (rest.length <= max) { out.push(rest); break; }
    const part = rest.slice(0, max + 1);
    // At the end of a sentence if there is one, else at a comma or dash, else between two words.
    const at = [/^.*[.!?।](?=\s)/, /^.*[,;:—–-](?=\s)/, /^.*\S(?=\s)/].map((re) => re.exec(part)?.[0].length || 0).find((n, i) => n > (i < 2 ? 20 : 0)) || max;
    out.push(rest.slice(0, at).trim()); rest = rest.slice(at).trim();
  }
  return out;
}

// Best first. The assistant's own name says whether a man's or a woman's voice suits it, where it can be told.
const VOICES = {
  hi: [/swara|madhur/i, /google\s*हिन्दी|google.*hindi/i, /lekha/i, /kalpana|hemant/i],
  en: [/neerja|prabhat/i, /google.*(?:india|english)/i, /veena|rishi/i, /heera|ravi/i],
};
const MANS_VOICE = /madhur|hemant|prabhat|rishi|ravi|neel/i;
const MEN = /^(?:sahayak|guru|mitra|aarav|aditya|ajay|akash|amit|anil|arjun|deepak|gaurav|karan|kunal|manish|manoj|mohan|mohit|nikhil|pankaj|prakash|rahul|raj|rajesh|rakesh|ravi|rohan|rohit|sachin|sandeep|sanjay|shyam|sunil|suresh|varun|vijay|vikas|vikram|vishal|vivek)\b/i;
const WOMEN = /^(?:aisha|ananya|anita|anjali|asha|deepa|divya|geeta|isha|kavita|kavya|komal|lata|lakshmi|maya|meena|meera|neha|nisha|pooja|poonam|preeti|priya|radha|rani|rekha|riya|ritu|sakshi|sangeeta|seema|shreya|simran|sita|sneha|sonia|sunita|swati|tara|vidya)\b/i;
export function chooseVoice(list, lang, persona = '') {
  const own = list.filter((v) => new RegExp(`^${lang}\\b`, 'i').test(String(v.lang).replace('_', '-')));
  const local = own.filter((v) => /-IN$/i.test(String(v.lang).replace('_', '-'))), pool = local.length ? local : own;
  const man = MEN.test(persona) ? true : WOMEN.test(persona) ? false : null;
  for (const re of VOICES[lang]) {
    const same = pool.filter((v) => re.test(v.name));
    if (same.length) return (man !== null && same.find((v) => MANS_VOICE.test(v.name) === man)) || same[0];
  }
  return pool[0] || null;
}

const synth = () => window.speechSynthesis;
// The list of voices arrives late in Chrome and Edge, and not at all where there is none.
function loadVoices() {
  if (!synth()) return Promise.resolve([]);
  const now = synth().getVoices(); if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => { const done = () => { synth().removeEventListener?.('voiceschanged', done); clearTimeout(t); resolve(synth().getVoices()); }; const t = setTimeout(done, 1500); synth().addEventListener?.('voiceschanged', done); });
}
// Speaks one line and says when it is over: spoken to the end, stopped, or not possible.
function speaker(voices, persona) {
  const by = { hi: chooseVoice(voices, 'hi', persona), en: chooseVoice(voices, 'en', persona) };
  let turn = 0; const alive = new Set(); // Chrome forgets a piece nobody holds on to, and then never says that it ended
  const stop = () => { turn++; alive.clear(); synth()?.cancel(); };
  async function say(text) {
    const hindi = isHindi(text), voice = hindi ? by.hi || (DEVANAGARI.test(text) ? null : by.en) : by.en || by.hi;
    if (!voice) return true; // shown on the screen; there is nothing that could say it
    stop(); const mine = turn;
    for (const part of pieces(voice === by.hi && hindi ? forHindiVoice(text) : text)) {
      if (mine !== turn) return false;
      await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(part); u.voice = voice; u.lang = voice.lang; alive.add(u);
        const over = () => { clearTimeout(t); clearInterval(w); alive.delete(u); resolve(); };
        // Some browsers never report the end of a piece. The call must not hang on that.
        const t = setTimeout(over, 5000 + part.length * 130), w = setInterval(() => { if (mine !== turn) over(); }, 60);
        u.onend = over; u.onerror = over; synth().speak(u);
      });
    }
    return mine === turn; // false: somebody interrupted
  }
  return { say, stop, hindi: by.hi, english: by.en };
}

// ---------------------------------------------------------------- the ear
const Recognition = () => window.SpeechRecognition || window.webkitSpeechRecognition;
const DEAF = {
  'not-allowed': 'The microphone is blocked for this page. Allow it beside the web address and press "Turn microphone on", or type your answers below.',
  'audio-capture': 'No microphone was found. Connect one and press "Turn microphone on", or type your answers below.',
  network: 'The browser could not reach its speech service. Type your answers below, or press "Turn microphone on" to try again.',
  'language-not-supported': 'This browser cannot listen in this language. Choose the other language above the text box, or type your answers below.',
  other: 'The browser stopped listening. Type your answers below, or press "Turn microphone on" to try again.',
};
DEAF['service-not-allowed'] = DEAF['not-allowed'];
// Listens until something was said. The browser ends a session by itself after a silence; it is then started again.
function listener({ lang, onInterim, onSaid, onDeaf }) {
  const R = Recognition(); let rec = null, on = false, quick = 0;
  function begin() {
    let said = '', soFar = '', why = null; const at = Date.now(), mine = rec = new R();
    mine.lang = lang(); mine.interimResults = true; mine.continuous = false; mine.maxAlternatives = 1;
    mine.onresult = (e) => { if (rec !== mine) return; soFar = ''; said = ''; for (const r of e.results) { if (r.isFinal) said += r[0].transcript; soFar += r[0].transcript; } onInterim(soFar.trim()); };
    mine.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) why = DEAF[e.error] || DEAF.other; };
    mine.onend = () => {
      if (rec !== mine || !on) return;
      // Some browsers end without ever calling the words final. They were heard and shown, so they count.
      const heard = said.trim() || (why ? '' : soFar.trim());
      if (heard) { on = false; rec = null; return onSaid(heard); }
      quick = Date.now() - at < 400 ? quick + 1 : 0; // ends again and again at once: it is not going to work
      if (why || quick > 4) { on = false; rec = null; return onDeaf(why || DEAF.other); }
      setTimeout(() => { if (rec === mine && on) begin(); }, 200);
    };
    try { mine.start(); } catch { on = false; rec = null; onDeaf(DEAF.other); }
  }
  return {
    start() { if (on) return; on = true; quick = 0; begin(); },
    stop() { on = false; const r = rec; rec = null; try { r?.abort(); } catch { /* it had stopped already */ } },
  };
}

// ---------------------------------------------------------------- the screen
const button = (text, onclick, cls = 'btn') => h('button', { class: cls, type: 'button', text, onclick });
// An appointment the assistant would have booked. Nothing is stored, so the page says "would be".
const wouldBook = (b) => `Would be booked: ${b.when || atTime(b)}, ${b.name}`;
const fillIn = (text, v) => text.replace(/\{([a-z_][a-z0-9_]*)\}/gi, (raw, k) => (k in v ? v[k] : raw));
const KEY_STEPS = ['Open aistudio.google.com/apikey and sign in with a Google account. No card is needed.', 'Press "Create API key" and copy the key.',
  'Put it in AI_KEY in the settings of this server, where the other keys are, and restart the service. Then open this page again.'];
const PRIVACY = 'For recognition the browser sends what you say to its maker (Google, Microsoft or Apple), and what is said goes to a free AI service. Use made-up names, numbers and details.';
const PRIVACY_TYPED = 'What you type goes to a free AI service. Use made-up names, numbers and details.';
const SAME = 'The voice and the AI model are not the ones on real calls. The script, the business facts and the way the result is worked out are the same.';

// `call(method, path, body)` asks the server for the right client. `reseller`: the person can change the settings.
export async function practiceScreen({ call, reseller = false, name = '', back = null }) {
  const [info, voices] = await Promise.all([call('GET', '/api/v1/practice'), loadVoices()]);
  const root = h('div', { class: 'practice' });
  const top = () => head('Practice call', `Talk to ${reseller && name ? `an assistant of ${name}` : 'your assistant'} here, without a phone. Nothing is recorded, counted or billed.`, back ? button('Back to the client', back, 'btn small quiet') : null);
  const show = (...parts) => { root.replaceChildren(...parts.flat(Infinity).filter(Boolean)); window.scrollTo(0, 0); };
  if (!info.ready) {
    show(top(), h('div', { class: 'panel' }, h('h2', { class: 'sub first', text: 'Not switched on yet' }), h('p', { text: info.why }),
      reseller ? [h('p', { class: 'gap', text: 'A free key takes about two minutes:' }), h('ol', { class: 'plain' }, KEY_STEPS.map((t) => h('li', { text: t })))] : null));
    return root;
  }
  const agentOf = (key) => info.assistants.find((a) => a.key === key);
  let choice = { agent: info.assistants[0].key, vars: {} }; // kept for "Practise again"
  const voice = speaker(voices, info.persona);
  setup();
  return root;

  // ---- before the call ----
  function setup() {
    const pick = select(info.assistants.map((a) => [a.key, a.label]), choice.agent);
    const blanks = h('div', { class: 'form' }), opening = h('p', { class: 'opening' });
    const lang = languageBox(); let fields = {};
    const values = () => Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]));
    const preview = () => { opening.textContent = fillIn(agentOf(pick.value).welcome, values()); };
    const draw = () => {
      const a = agentOf(pick.value), kept = choice.agent === a.key ? choice.vars : {};
      fields = Object.fromEntries(a.vars.map((v) => [v.name, input({ autocomplete: 'off', maxlength: 300, value: kept[v.name] ?? v.example, 'aria-required': v.required ? 'true' : null, oninput: preview })]));
      const boxes = a.vars.map((v) => field(v.required ? v.label : `${v.label} (optional)`, fields[v.name]));
      blanks.replaceChildren(...(boxes.length ? [h('div', { class: 'two' }, boxes)] : [])); preview();
    };
    pick.addEventListener('change', draw); draw();
    const form = h('form', { class: 'form', novalidate: true },
      h('div', { class: 'two' }, field('Kind of call', pick), Recognition() ? field('You speak', lang) : null), blanks,
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'It opens the call with' }), opening),
      soundNotes(), h('div', {}, h('button', { class: 'btn', type: 'submit', text: 'Start practice call' })),
      h('p', { class: 'hint', text: Recognition() ? PRIVACY : PRIVACY_TYPED }), h('p', { class: 'hint', text: SAME }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const a = agentOf(pick.value), v = values(), empty = a.vars.filter((x) => x.required && !v[x.name]);
      for (const x of [...empty].reverse()) flag(fields[x.name], 'The assistant says this on the call, so it cannot be left blank.');
      if (empty.length) return;
      choice = { agent: a.key, vars: v, lang: lang.value }; talk(a);
    });
    show(top(), h('div', { class: 'panel' }, form));
  }
  function languageBox() { return select([['hi-IN', 'Hindi or Hinglish'], ['en-IN', 'English']], choice.lang || (info.language === 'english' ? 'en-IN' : 'hi-IN')); }
  // What this browser cannot do, and what to do about it.
  function soundNotes() {
    const say = [];
    if (!Recognition()) say.push('This browser cannot listen, so you type your side of the call. Chrome, Edge and Safari can listen.');
    if (!voice.hindi && !voice.english) say.push('This browser has no voice, so the assistant\'s lines are only shown. Open this page in Microsoft Edge to hear them: it has the best free Hindi voice.');
    else if (!voice.hindi && info.language !== 'english') say.push('This browser has no Hindi voice, so Hindi lines are shown but not spoken properly. Open this page in Microsoft Edge: it has the best free Hindi voice.');
    return say.length ? h('div', { class: 'notice' }, say.map((t) => h('p', { text: t }))) : null;
  }

  // ---- the call ----
  function talk(agent) {
    const history = [], started = Date.now(); let phase = '', mic = !!Recognition(), over = false, round = 0;
    const log = h('div', { class: 'bubbles', role: 'log', 'aria-live': 'polite', 'aria-label': 'What is said', tabindex: 0 });
    const live = h('p', { class: 'bubble you live', hidden: true, 'aria-hidden': 'true' }); // still changing: not read out
    const state = h('p', { class: 'state', role: 'status', tabindex: -1 }), clock = h('span', { class: 'clock', role: 'timer', 'aria-live': 'off', text: '0:00' });
    const trouble = h('div', { role: 'alert' });
    const lang = languageBox(); lang.id = 'practice-lang';
    const text = input({ autocomplete: 'off', maxlength: 500, id: 'practice-text', enterkeyhint: 'send' });
    const cut = button('Interrupt', () => { voice.stop(); }, 'btn small quiet');
    const micButton = button('', () => { mic = !mic; if (mic) trouble.replaceChildren(); micLabel(); if (phase === 'listening') hear(); }, 'btn small quiet');
    const micLabel = () => { micButton.textContent = mic ? 'Turn microphone off' : 'Turn microphone on'; };
    const seconds = () => Math.round((Date.now() - started) / 1000);
    // `booked` stays on the line in which it was said: the server keeps nothing of a practice call and reads it from there again.
    const line = (who, said, booked) => {
      history.push({ who, text: said, ...(booked ? { booked } : {}) });
      log.append(h('p', { class: `bubble ${who === 'assistant' ? 'them' : 'you'}` }, h('b', { class: 'sr', text: who === 'assistant' ? 'Assistant: ' : 'You: ' }), said), booked ? h('p', { class: 'would', text: wouldBook(booked) }) : ''); follow();
    };
    const follow = () => { log.scrollTop = log.scrollHeight; };
    const STATE = { speaking: 'The assistant is speaking', thinking: 'The assistant is thinking', stuck: 'The assistant could not answer', ending: 'The call has ended' };
    const enter = (p) => { phase = p; box.dataset.phase = p; state.textContent = p === 'listening' ? (mic ? 'Listening. Speak now' : 'Your turn. Type your answer') : STATE[p]; cut.disabled = p !== 'speaking'; if (p !== 'listening') { ear?.stop(); interim(''); } };
    const interim = (t) => { live.textContent = t; live.hidden = !t; if (t) { log.append(live); follow(); } else live.remove(); };
    const ear = Recognition() && listener({ lang: () => lang.value, onInterim: interim, onSaid: (t) => { interim(''); said(t); },
      onDeaf: (why) => { interim(''); mic = false; micLabel(); trouble.replaceChildren(h('div', { class: 'notice', text: why })); if (phase === 'listening') hear(); } });
    function hear() {
      if (over) return; enter('listening');
      if (mic) return ear.start();
      ear?.stop(); if (window.matchMedia('(pointer: fine)').matches) text.focus({ preventScroll: true }); // on a phone this would throw the keyboard over the page
    }
    // `last`: the assistant has said goodbye, so the call ends with this line, unless the person cuts in.
    async function speak(t, last = false) {
      const mine = ++round; enter('speaking');
      const whole = await voice.say(t);
      if (over || mine !== round || phase !== 'speaking') return; // the call went on without it: something was typed meanwhile
      if (last && whole) finish(); else hear();
    }
    function said(t) { if (over) return; voice.stop(); trouble.replaceChildren(); line('user', t); next(); }
    async function next() {
      enter('thinking');
      try {
        const r = await call('POST', '/api/v1/practice/reply', { agent: agent.key, vars: choice.vars, history });
        if (over) return; line('assistant', r.text, r.booked); await speak(r.text, r.end);
      } catch (e) {
        if (over) return; enter('stuck');
        trouble.replaceChildren(h('div', { class: 'notice bad' }, h('p', { text: e.message }), h('div', { class: 'row-actions' }, button('Ask again', () => { trouble.replaceChildren(); next(); }, 'btn small'))));
      }
    }
    // The person may have gone to another page of the portal: then nothing goes on speaking or listening behind it.
    const tick = setInterval(() => { if (!root.isConnected) return hangUp(); clock.textContent = dur(seconds()); }, 250);
    function hangUp() { over = true; clearInterval(tick); voice.stop(); ear?.stop(); window.removeEventListener('pagehide', hangUp); }
    window.addEventListener('pagehide', hangUp);
    function finish() { if (over) return; const long = seconds(); hangUp(); result(agent, history, long); }
    lang.addEventListener('change', () => { choice.lang = lang.value; if (phase === 'listening' && mic) { ear.stop(); hear(); } });
    const typed = h('form', { class: 'say', novalidate: true }, h('label', { class: 'sr', for: text.id, text: 'Type what you want to say' }), text, h('button', { class: 'btn', type: 'submit', text: 'Say it' }));
    text.placeholder = 'Or type what you want to say';
    typed.addEventListener('submit', (e) => {
      e.preventDefault(); const t = text.value.trim(); if (!t) return text.focus();
      if (phase === 'thinking') return toast('One moment, the assistant is about to answer.');
      text.value = ''; said(t);
    });
    micLabel();
    const box = h('div', { class: 'panel call' },
      h('div', { class: 'callbar' }, h('span', { class: 'light', 'aria-hidden': 'true' }), h('div', { class: 'who' }, state, h('span', { class: 'muted', text: agent.label })), clock, button('End call', finish, 'btn small danger')),
      log, trouble,
      h('div', { class: 'callkeys' }, cut, Recognition() ? [micButton, h('label', { class: 'langs', for: lang.id }, 'You speak ', lang)] : null), typed);
    show(h('h1', { class: 'sr', text: 'Practice call' }), box);
    const first = fillIn(agent.welcome, choice.vars); line('assistant', first); speak(first); state.focus({ preventScroll: true });
  }

  // ---- after the call ----
  async function result(agent, history, seconds) {
    const body = { agent: agent.key, vars: choice.vars, history, seconds };
    const title = h('h1', { tabindex: -1, text: 'Result of the practice call' });
    const again = () => button('Practise again', setup, 'btn small');
    const said = () => history.map((l) => `${l.who}: ${l.text}`).join('\n');
    show(h('div', { class: 'head' }, h('div', {}, title, h('p', { role: 'status', text: 'The call has ended. The result is being worked out, which takes a few seconds.' })))); title.focus({ preventScroll: true });
    let r; try { r = await call('POST', '/api/v1/practice/finish', body); }
    catch (e) {
      return show(h('div', { class: 'head' }, h('div', {}, title), h('div', { class: 'tools' }, again())), h('div', { class: 'notice bad', role: 'alert' }, h('p', { text: e.message }), h('div', { class: 'row-actions' }, button('Try again', () => result(agent, history, seconds), 'btn small'))),
        h('h2', { class: 'sub', text: 'What was said' }), h('div', { class: 'panel' }, transcript(said())));
    }
    const effect = (e) => h('li', { class: e.on ? '' : 'off' }, h('b', { text: e.what }), h('span', { text: e.detail }));
    show(
      h('div', { class: 'head' }, h('div', {}, title, h('p', { text: `${agent.label}, ${dur(r.seconds)} minutes. This is what a real call like this would have led to. Nothing was saved.` })), h('div', { class: 'tools' }, again())),
      r.note ? h('div', { class: 'notice' }, h('p', { text: r.note }), h('div', { class: 'row-actions' }, button('Try again', () => result(agent, history, seconds), 'btn small'))) : null,
      h('div', { class: 'panel' }, h('dl', { class: 'verdict' },
        h('div', {}, h('dt', { text: 'Outcome' }), h('dd', {}, tag(r.outcome))), h('div', {}, h('dt', { text: 'Lead score' }), h('dd', { text: `${r.score} of 100` })), h('div', {}, h('dt', { text: 'Mood' }), h('dd', { text: words(r.sentiment) }))),
      h('p', { class: 'gap', text: r.summary || 'Nobody spoke on this call.' }),
      (r.booked || []).map((b) => h('p', { class: 'would gap', text: `${wouldBook(b)}${b.reason ? ` (${b.reason})` : ''}` }))),
      h('div', { class: 'cols' },
        h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'What would happen next' }), h('ul', { class: 'effects' }, r.effects.map(effect)),
          r.effects.some((e) => e.on && e.what === 'Message to the team') ? h('p', { class: 'hint gap', text: 'On a real call the message to the team also gives the person\'s number.' }) : null),
        h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'What the assistant noted' }),
          r.answers.length ? h('dl', { class: 'noted' }, r.answers.map((a) => h('div', { class: a.value === 'Not said' ? 'off' : '' }, h('dt', { text: a.ask }), h('dd', { text: a.value })))) : h('p', { class: 'muted', text: 'Nothing was noted for this call.' }))),
      h('h2', { class: 'sub', text: 'What was said' }), h('div', { class: 'panel' }, transcript(r.transcript)),
      h('h2', { class: 'sub', text: 'Try the messages for real' }), h('div', { class: 'panel' }, sendForm(body, r)));
    title.focus({ preventScroll: true });
  }
  // Off until it is ticked: nothing leaves the service by accident.
  function sendForm(body, r) {
    const whose = reseller ? 'the client\'s' : 'your';
    const tick = h('input', { type: 'checkbox' }), num = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', placeholder: '98290 12345' }), out = h('div', { role: 'status' });
    const go = h('button', { class: 'btn small', type: 'submit', text: 'Send the test' });
    const more = h('div', { class: 'form', hidden: true }, field('Your own mobile number (optional)', num, 'It stands in for the caller\'s number in both messages. Nobody is called and no WhatsApp message is sent to it.'), h('div', {}, go), out);
    tick.addEventListener('change', () => { more.hidden = !tick.checked; });
    const form = h('form', { class: 'form', novalidate: true },
      h('label', { class: 'check' }, tick, h('span', {}, `Send this to the team and ${whose} software as a test`, h('small', { text: 'The team gets the message above, beginning with "Practice call:". The software gets the result of this call, marked as practice.' }))), more);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); if (!tick.checked) return;
      if (num.value.trim() && !phone(num.value)) return flag(num, PHONE_HELP);
      go.disabled = true; out.replaceChildren('Sending.');
      try {
        const s = await call('POST', '/api/v1/practice/finish', { ...body, noted: r.noted, send: true, ...(num.value.trim() ? { number: num.value.trim() } : {}) });
        out.replaceChildren(...s.sent.map((x) => h('div', { class: `notice ${x.ok ? 'ok' : ''}` }, h('strong', { text: `${x.what}. ` }), x.detail)));
      } catch (ex) { out.replaceChildren(h('div', { class: 'notice bad', text: ex.message })); }
      go.disabled = false;
    });
    return form;
  }
}
