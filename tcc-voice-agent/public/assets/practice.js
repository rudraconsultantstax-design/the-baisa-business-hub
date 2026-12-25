// The practice call: talk to an assistant in the browser, without a phone. One screen, used by the client portal
// and by the reseller's console. The words come from the server (the assistant's real script and an AI model); the
// listening and the speaking are the browser's own free functions, so no sound passes through this server.
import { h, icon, button, chips, slip, head, tag, field, input, select, toast, flag, transcript, dur, words, phone, PHONE_HELP, atTime, focusAgain } from './ui.js';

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
// Whether a name is a man's or a woman's, as far as the two lists know it: 'male', 'female' or null.
export const voiceOfName = (name) => (MEN.test(String(name || '').trim()) ? 'male' : WOMEN.test(String(name || '').trim()) ? 'female' : null);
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
  'not-allowed': 'The microphone is blocked for this page. Allow it beside the web address and press "Turn mic on", or type your answers below.',
  'audio-capture': 'No microphone was found. Connect one and press "Turn mic on", or type your answers below.',
  network: 'The browser could not reach its speech service. Type your answers below, or press "Turn mic on" to try again.',
  'language-not-supported': 'This browser cannot listen in this language. Choose the other language beside the wave, or type your answers below.',
  other: 'The browser stopped listening. Type your answers below, or press "Turn mic on" to try again.',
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

// One ring, as a caller in India hears it: 400 Hz trembling at 25 Hz, twice. Answers with the way to cut it off.
function ringTone() {
  try {
    const a = new (window.AudioContext || window.webkitAudioContext)(), g = a.createGain(), t = a.currentTime; g.connect(a.destination); g.gain.value = 0;
    for (const at of [0, 0.6]) { g.gain.setTargetAtTime(0.05, t + at, 0.012); g.gain.setTargetAtTime(0, t + at + 0.4, 0.012); }
    for (const hz of [387.5, 412.5]) { const o = a.createOscillator(); o.frequency.value = hz; o.connect(g); o.start(t); o.stop(t + 1.1); }
    return () => { if (a.state !== 'closed') a.close().catch(() => {}); };
  } catch { return () => {}; }
}

// ---------------------------------------------------------------- the screen
// An appointment the assistant would have booked. Nothing is stored, so the page says "would be".
const wouldBook = (b) => `Would be booked: ${b.when || atTime(b)}, ${b.name}`;
const fillIn = (text, v) => text.replace(/\{([a-z_][a-z0-9_]*)\}/gi, (raw, k) => (k in v ? v[k] : raw));
const KEY_STEPS = ['Open aistudio.google.com/apikey and sign in with a Google account. No card is needed.', 'Press "Create API key" and copy the key.',
  'Put it in AI_KEY in the settings of this server, where the other keys are, and restart the service. Then open this page again.'];
const HEARD = 'To turn your voice into words, the browser sends what you say to its maker (Google, Microsoft or Apple). The words then go to a free AI service. Use made-up names, numbers and details.';
const TYPED = 'What you type goes to a free AI service. Use made-up names, numbers and details.';
const SAME = 'The voice and the AI model are not the ones on real calls. The script, the business facts and the way the result is worked out are the same.';
// The kinds of call in the words of the person who plays the customer: a name for the button, and what happens on it.
// A kind that is not listed here goes by the name the server gives it.
const KINDS = {
  receptionist: ['A customer rings', 'Ask for a price, the opening hours or an appointment.'], lead_qualify: ['New enquiry', 'It finds out what you need, how soon, and when to ring back.'],
  reactivation: ['Old enquiry', 'You asked some time ago. It finds out whether you still want it.'], appointment: ['Appointment', 'It asks whether the day and time still suit you, and takes down another one if not.'],
  payment_reminder: ['Payment due', 'It makes sure who is on the line, then asks when you can pay.'], feedback: ['Feedback', 'It asks for a rating from 1 to 5, and what could be better.'],
  gst_reminder: ['Filing date', 'It says what is due and by when, and asks whether your papers are ready.'], recall_reminder: ['Follow-up due', 'It says why you should come back, and offers an appointment.'],
  site_visit: ['Site visit', 'It asks whether you are still coming, and takes down another time if not.'], emi_reminder: ['EMI due', 'It makes sure who is on the line, then asks when the instalment will be paid.'],
  cod_confirm: ['Cash on delivery', 'It checks your order and your address before the parcel goes out.'], ndr_resolution: ['Failed delivery', 'It says why the parcel did not arrive, and asks for another day.'],
  pickup_confirm: ['Pickup of goods', 'It asks whether your goods will be ready, and takes down what has changed.'], booking_confirm: ['Booking', 'It asks whether your booking still suits you, and takes down another time if not.'],
  cart_recovery: ['Left in the cart', 'It asks what kept you from finishing your order.'],
};
// What the lines under "What would happen next" are about. The names are the server's (services/practice.js).
const PICS = { Diary: 'calendar', 'Do-not-call list': 'block', 'Message to the team': 'bell', 'Follow-up list': 'list', 'Another call': 'out', Lead: 'person', 'WhatsApp message': 'chat', 'The business\'s own software': 'plug' };
const inbound = (a) => a.category === 'inbound';
// The assistant's portrait: its initial in the middle of a blue pottery plate.
const plate = (name) => h('span', { class: 'plate', 'aria-hidden': 'true' }, h('b', { text: /\p{L}\p{M}*/u.exec(name)?.[0].toUpperCase() || 'A' }));
// Who is speaking, as a picture. The words beside it say the same. It is high in the middle and low at both ends.
const wave = () => h('div', { class: 'wave', 'aria-hidden': 'true' }, Array.from({ length: 27 }, (_, i) => h('i', { style: `--n:${(Math.exp(-(((i - 13) / 7) ** 2)) * (0.62 + 0.38 * Math.abs(Math.sin(i * 1.9)))).toFixed(2)};--d:${(-((i * 0.37) % 1.3)).toFixed(2)}s` })));

// `call(method, path, body)` asks the server for the right client. `reseller`: the person can change the settings.
// `name` is the business; where the page does not give it, the client's own record does.
export async function practiceScreen({ call, reseller = false, name = '', back = null }) {
  const [info, voices, me] = await Promise.all([call('GET', '/api/v1/practice'), loadVoices(), name ? null : call('GET', '/api/v1/me').catch(() => null)]);
  const business = name || me?.client?.name || '', root = h('div', { class: 'practice' });
  const top = () => head('Practice call', `Talk to ${reseller && name ? `an assistant of ${name}` : 'your assistant'} here, without a phone. Nothing is recorded, counted or billed.`, back ? button('Back to the client', { icon: 'left', kind: 'quiet', onclick: back }) : null);
  // `on` names what is on the screen: the call takes the whole height of a phone (practice.css).
  // It is scrolled to its end, so that nothing above the page (the strip of the example) pushes the buttons off the screen.
  const show = (on, ...parts) => { root.dataset.on = on; root.replaceChildren(...parts.flat(Infinity).filter(Boolean)); window.scrollTo({ top: on === 'call' ? document.documentElement.scrollHeight : 0, behavior: 'instant' }); };
  if (!info.ready) {
    show('off', top(), h('div', { class: 'panel' }, h('h2', { class: 'sub first', text: 'Not switched on yet' }), h('p', { text: info.why }),
      reseller ? [h('p', { class: 'gap', text: 'A free key takes about two minutes:' }), h('ol', { class: 'plain' }, KEY_STEPS.map((t) => h('li', { text: t })))] : null));
    return root;
  }
  const agentOf = (key) => info.assistants.find((a) => a.key === key), kind = (a) => KINDS[a.key]?.[0] || a.label;
  let choice = { agent: info.assistants[0].key, vars: {} }; // kept for "Ring again"
  const who = info.persona || 'The assistant', voice = speaker(voices, info.persona), silent = !voice.hindi && !voice.english;
  const whose = (a) => (inbound(a) ? `answers the phone${business ? ` at ${business}` : ''}` : `rings customers${business ? ` for ${business}` : ''}`);
  setup();
  return root;

  // ---- before the call ----
  function setup() {
    const pick = select(info.assistants.map((a) => [a.key, kind(a)]), choice.agent), lang = languageBox(); let fields = {};
    const job = h('p', { class: 'job' }), opening = h('p', { class: 'bubble them' }), about = h('p', { class: 'about', role: 'status' }), boxes = h('div', { class: 'two' }), given = h('small');
    const blanks = h('details', { class: 'blanks' }, h('summary', {}, 'Details of this call', given), boxes), go = h('button', { class: 'btn green ring', type: 'submit' });
    const values = () => Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]));
    const preview = () => { const v = values(); opening.textContent = fillIn(agentOf(pick.value).welcome, v); given.textContent = Object.values(v).filter(Boolean).join(', '); };
    const draw = () => {
      const a = agentOf(pick.value), kept = choice.agent === a.key ? choice.vars : {};
      fields = Object.fromEntries(a.vars.map((v) => [v.name, input({ autocomplete: 'off', maxlength: 300, value: kept[v.name] ?? v.example, 'aria-required': v.required ? 'true' : null, oninput: preview })]));
      boxes.replaceChildren(...a.vars.map((v) => field(v.required ? v.label : `${v.label} (optional)`, fields[v.name])));
      blanks.hidden = !a.vars.length; blanks.open = false; job.textContent = whose(a);
      about.replaceChildren(reseller && KINDS[a.key] ? h('strong', { text: `${a.label}. ` }) : '', inbound(a) ? 'You are the customer. ' : 'You are the customer it rings. ', KINDS[a.key]?.[1] || '');
      go.replaceChildren(icon('phone', 26), inbound(a) ? 'Ring now' : 'Take the call'); preview();
    };
    pick.addEventListener('change', draw); draw();
    const form = h('form', { class: 'desk', novalidate: true },
      h('div', { class: 'face' }, plate(who), h('div', { class: 'id' }, h('h2', { text: who }), job)),
      h('div', { class: 'dial' },
        h('div', { class: 'field' }, h('span', { class: 'lab', 'aria-hidden': 'true', text: 'Kind of call' }), chips(pick, 'Kind of call'), about),
        h('div', { class: 'field' }, h('span', { class: 'lab', text: 'It opens the call with' }), opening), blanks,
        Recognition() ? h('div', { class: 'field' }, h('span', { class: 'lab', 'aria-hidden': 'true', text: 'You speak' }), chips(lang, 'You speak')) : null,
        soundNotes(),
        h('div', { class: 'small' }, Recognition() ? h('p', { text: 'The browser will ask for the microphone. You can also type.' }) : null,
          h('details', {}, h('summary', { text: 'Where your words go, and what a real call does differently' }), h('p', { text: Recognition() ? HEARD : TYPED }), h('p', { text: SAME })))),
      h('div', { class: 'go' }, go, h('p', { text: 'Use made-up details: your words go to a free AI service.' })));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const a = agentOf(pick.value), v = values(), empty = a.vars.filter((x) => x.required && !v[x.name]);
      if (empty.length) blanks.open = true;
      for (const x of [...empty].reverse()) flag(fields[x.name], 'The assistant says this on the call, so it cannot be left blank.');
      if (empty.length) return;
      choice = { agent: a.key, vars: v, lang: lang.value }; talk(a);
    });
    show('desk', top(), form);
  }
  function languageBox() { return select([['hi-IN', 'Hindi or Hinglish'], ['en-IN', 'English']], choice.lang || (info.language === 'english' ? 'en-IN' : 'hi-IN')); }
  // What this browser cannot do, and what to do about it.
  function soundNotes() {
    const say = [];
    if (!Recognition()) say.push('This browser cannot listen, so you type your side of the call. Chrome, Edge and Safari can listen.');
    if (silent) say.push('This browser has no voice, so the assistant\'s lines are only shown. To hear them, open this page in Microsoft Edge: it has the best free Hindi voice.');
    else if (!voice.hindi && info.language !== 'english') say.push('This browser has no Hindi voice, so Hindi lines are shown but not spoken properly. Open this page in Microsoft Edge: it has the best free Hindi voice.');
    return say.length ? h('div', { class: 'notice' }, say.map((t) => h('p', { text: t }))) : null;
  }

  // ---- the call ----
  function talk(agent) {
    const history = []; let started = 0, phase = '', mic = !!Recognition(), over = false, round = 0;
    const log = h('div', { class: 'bubbles', role: 'log', 'aria-live': 'polite', 'aria-label': 'What is said', tabindex: 0 });
    const live = h('p', { class: 'bubble you live', hidden: true, 'aria-hidden': 'true' }); // still changing: not read out
    const state = h('p', { class: 'state', role: 'status', tabindex: -1 }), clock = h('span', { class: 'clock', role: 'timer', 'aria-live': 'off' });
    const trouble = h('div', { class: 'trouble', role: 'alert' });
    const lang = languageBox(); lang.id = 'practice-lang';
    const text = input({ autocomplete: 'off', maxlength: 500, id: 'practice-text', enterkeyhint: 'send', placeholder: 'Type what you want to say' });
    // A round button with its word below it, as on a phone.
    const key = (pic, cls, onclick) => h('button', { class: `key ${cls}`, type: 'button', onclick }, h('span', { class: 'disc' }, icon(pic, 28)), h('span', { class: 'cap' }));
    const word = (b, t) => { b.lastChild.textContent = t; };
    const cut = h('button', { class: 'cut', type: 'button', text: 'Interrupt', onclick: () => { state.focus({ preventScroll: true }); voice.stop(); } });
    const micKey = key('mic', 'mic', () => setMic(!mic)), endKey = key('hangup', 'end', () => finish());
    // On a phone the text box takes the place of the microphone. On a wide screen there is room for it all the time (practice.css).
    const typeKey = key('edit', 'type', () => { typing(true); setMic(false); text.focus(); });
    const typing = (on) => { box.toggleAttribute('data-typing', on); follow(); };
    const setMic = (on) => { mic = on; if (on) { trouble.replaceChildren(); typing(false); } micWord(); if (phase === 'listening') hear(); };
    const micWord = () => { micKey.classList.toggle('off', !mic); word(micKey, mic ? 'Turn mic off' : 'Turn mic on'); };
    const seconds = () => (started ? Math.round((Date.now() - started) / 1000) : 0);
    // `booked` stays on the line in which it was said: the server keeps nothing of a practice call and reads it from there again.
    const line = (from, said, booked) => {
      history.push({ who: from, text: said, ...(booked ? { booked } : {}) });
      log.append(h('p', { class: `bubble ${from === 'assistant' ? 'them' : 'you'}` }, h('b', { class: 'sr', text: from === 'assistant' ? 'Assistant: ' : 'You: ' }), said), booked ? h('p', { class: 'would' }, icon('calendar', 20), wouldBook(booked)) : ''); follow();
    };
    const follow = () => { log.scrollTop = log.scrollHeight; };
    const STATE = { ringing: 'Ringing', speaking: `${who} is speaking`, thinking: `${who} is thinking`, stuck: `${who} could not answer` };
    const turn = () => (mic ? 'Listening. Speak now' : typed.getClientRects().length ? 'Type your answer' : 'The mic is off');
    const enter = (p) => { phase = p; box.dataset.phase = p; state.textContent = p === 'listening' ? turn() : STATE[p]; cut.disabled = p !== 'speaking'; if (p !== 'listening') { ear?.stop(); interim(''); } };
    const interim = (t) => { live.textContent = t; live.hidden = !t; if (t) { log.append(live); follow(); } else live.remove(); };
    const ear = Recognition() && listener({ lang: () => lang.value, onInterim: interim, onSaid: (t) => { interim(''); said(t); },
      onDeaf: (why) => { interim(''); mic = false; micWord(); typing(true); trouble.replaceChildren(h('div', { class: 'notice', text: why })); if (phase === 'listening') hear(); } });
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
        trouble.replaceChildren(h('div', { class: 'notice bad' }, h('p', { text: e.message }), h('div', { class: 'row-actions' }, button('Ask again', { onclick: () => { state.focus({ preventScroll: true }); trouble.replaceChildren(); next(); } }))));
      }
    }
    // The person may have gone to another page of the portal: then nothing goes on speaking or listening behind it.
    const tick = setInterval(() => { if (!root.isConnected) return hangUp(); if (started) clock.textContent = dur(seconds()); }, 250);
    function hangUp() { over = true; clearInterval(tick); quiet(); voice.stop(); ear?.stop(); window.removeEventListener('pagehide', hangUp); }
    window.addEventListener('pagehide', hangUp);
    function finish() { if (over) return; const long = seconds(); hangUp(); if (history.length) result(agent, history, long); else setup(); } // nobody had answered yet
    lang.addEventListener('change', () => { choice.lang = lang.value; if (phase === 'listening' && mic) { ear.stop(); hear(); } });
    const typed = h('form', { class: 'say', novalidate: true }, h('label', { class: 'sr', for: text.id, text: 'Type what you want to say' }), text, h('button', { class: 'btn', type: 'submit', text: 'Say it' }));
    typed.addEventListener('submit', (e) => {
      e.preventDefault(); const t = text.value.trim(); if (!t) return text.focus();
      if (phase === 'thinking' || phase === 'ringing') return toast('One moment, the assistant is about to answer.');
      text.value = ''; said(t);
    });
    const box = h('div', { class: 'call' },
      h('div', { class: 'face' }, plate(who), h('div', { class: 'id' }, h('h1', { text: who }), h('p', { class: 'job', text: business || kind(agent) })), clock, wave(),
        h('div', { class: 'now' }, state, silent ? null : cut, ear ? h('label', { class: 'langs', for: lang.id }, h('span', { text: 'You speak' }), lang) : null)),
      h('div', { class: 'talk' }, log, trouble, typed),
      h('div', { class: 'keys' }, ear ? typeKey : null, endKey, ear ? micKey : null));
    word(endKey, 'Hang up'); word(typeKey, 'Type instead'); micWord(); typing(!ear);
    show('call', box); enter('ringing'); state.focus({ preventScroll: true });
    // Safari lets a page speak only from the press of a button on. The first real line comes after the ring, so an empty one goes first.
    if (!silent) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth().speak(u); }
    const quiet = ringTone();
    setTimeout(() => { quiet(); if (over) return; started = Date.now(); const first = fillIn(agent.welcome, choice.vars); line('assistant', first); speak(first); }, 1150);
  }

  // ---- after the call ----
  async function result(agent, history, seconds) {
    const body = { agent: agent.key, vars: choice.vars, history, seconds };
    const title = h('h1', { tabindex: -1, text: 'Result of the practice call' });
    const again = () => [button('Ring again', { icon: 'phone', kind: 'green', onclick: () => talk(agent) }), button('Choose another call', { kind: 'quiet', onclick: setup })];
    const retry = () => h('div', { class: 'row-actions' }, button('Try again', { onclick: () => result(agent, history, seconds) }));
    const said = (t) => h('details', { class: 'panel spoken' }, h('summary', { text: 'What was said, word for word' }), transcript(t));
    const ended = h('h1', { tabindex: -1, text: 'The call has ended' });
    show('call', h('div', { class: 'call done' }, h('div', { class: 'face' }, plate(who), h('div', { class: 'id' }, ended, h('p', { class: 'job', role: 'status', text: 'The result is being worked out, which takes a few seconds.' })), h('span', { class: 'clock', text: dur(seconds) })))); ended.focus({ preventScroll: true });
    let r; try { r = await call('POST', '/api/v1/practice/finish', body); }
    catch (e) {
      if (!root.contains(ended)) return;
      const talkOf = said(history.map((l) => `${l.who}: ${l.text}`).join('\n')); talkOf.open = true;
      show('result', h('div', { class: 'head' }, h('div', {}, title), h('div', { class: 'tools' }, again())), h('div', { class: 'notice bad', role: 'alert' }, h('p', { text: e.message }), retry()), talkOf); return title.focus({ preventScroll: true });
    }
    if (!root.contains(ended)) return;
    const a = r.noted?.answers || {}, on = r.effects.filter((e) => e.on), off = r.effects.filter((e) => !e.on);
    // "Nobody would get it" belongs to the message it is about, so it is not folded away with the steps that do not apply.
    const warn = off.filter((e) => on.some((o) => o.what === e.what)), rest = off.filter((e) => !warn.includes(e)), names = [...new Set(rest.map((e) => e.what))];
    const effect = (e, i, all) => h('li', { class: e.on ? '' : 'off' }, h('span', { class: 'pic' }, icon(PICS[e.what] || 'check', 20)), h('div', {}, h('b', { text: e.what }), h('p', { text: e.detail }),
      e.on && !all.slice(i + 1).some((x) => x.what === e.what) ? [e.what === 'Message to the team' ? h('p', { text: 'On a real call it also gives the person\'s number.' }) : null, warn.filter((w) => w.what === e.what).map((w) => h('p', { class: 'warn' }, icon('alert', 20), h('span', { text: w.detail })))] : null));
    const caller = a.name || r.booked?.[0]?.name || choice.vars.customer_name || (inbound(agent) ? 'A caller' : 'The customer');
    show('result',
      h('div', { class: 'head' }, h('div', {}, title, h('p', { text: 'This is what a real call like this would have led to. Nothing was saved.' })), h('div', { class: 'tools' }, again())),
      r.note ? h('div', { class: 'notice' }, h('p', { text: r.note }), retry()) : null,
      h('div', { class: 'after' },
        h('div', { class: 'left' },
          slip({ title: caller, at: `${kind(agent)}, ${dur(r.seconds)}`, level: 2, rows: [
            ['Wanted', a.intent], ['In short', h('span', { class: 'plain', text: r.summary || 'Nobody spoke on this call.' })],
            ['Would be booked', r.booked?.length ? r.booked.map((b) => h('div', { text: `${b.when || atTime(b)}${b.name === caller ? '' : `, ${b.name}`}${b.reason ? ` (${b.reason})` : ''}` })) : null],
            ['Ring back', a.callback_time], ['To send', a.to_send], ['New address', a.corrected_address], ['Deliver on', a.redelivery_day], ['New time', a.new_preferred_time || a.preferred_time], ['Will pay', a.promised_pay_date], ['Rating', a.rating ? `${a.rating} of 5` : null], ['Said', a.comment]] }),
          h('dl', { class: 'verdict' }, h('div', {}, h('dt', { text: 'Outcome' }), h('dd', {}, tag(r.outcome))), h('div', {}, h('dt', { text: 'Lead score' }), h('dd', { text: `${r.score} of 100` })), h('div', {}, h('dt', { text: 'Mood' }), h('dd', { text: words(r.sentiment) })))),
        h('section', { class: 'panel next' }, h('h2', { class: 'sub first', text: 'What would happen next' }),
          h('ul', { class: 'effects' }, on.map(effect)),
          rest.length ? h('details', {}, h('summary', { text: `Would not happen: ${names.join(', ').replace(/, The /g, ', the ')}` }), h('ul', { class: 'effects' }, rest.map(effect))) : null),
        h('section', { class: 'panel heard' }, h('h2', { class: 'sub first', text: 'What the assistant noted' }),
        r.answers.length ? h('dl', { class: 'noted' }, r.answers.map((x) => h('div', { class: x.value === 'Not said' ? 'off' : '' }, h('dt', { text: x.ask }), h('dd', { text: x.value })))) : h('p', { class: 'muted', text: 'Nothing was noted for this call.' })),
        said(r.transcript),
        h('section', { class: 'panel test' }, h('h2', { class: 'sub first', text: 'Try the messages for real' }), 'example' in document.body.dataset ? h('p', { class: 'muted', text: 'On your own account you can send these messages to your team from here, as a test. This is an example account, so nothing is sent.' }) : sendForm(body, r))));
    title.focus({ preventScroll: true });
  }
  // Off until it is ticked: nothing leaves the service by accident.
  function sendForm(body, r) {
    const tick = h('input', { type: 'checkbox' }), num = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', placeholder: '98290 12345' }), out = h('div', { role: 'status' });
    const go = h('button', { class: 'btn small', type: 'submit' }, icon('send', 18), 'Send the test');
    const more = h('div', { class: 'form', hidden: true }, field('Your own mobile number (optional)', num, 'It stands in for the caller\'s number in both messages. Nobody is called and no WhatsApp message is sent to it.'), h('div', {}, go), out);
    tick.addEventListener('change', () => { more.hidden = !tick.checked; });
    const form = h('form', { class: 'form', novalidate: true },
      h('label', { class: 'check' }, tick, h('span', {}, `Send this to the team and ${reseller ? 'the client\'s' : 'your'} software as a test`, h('small', { text: 'The team gets the message above, beginning with "Practice call:". The software gets the result of this call, marked as practice.' }))), more);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); if (!tick.checked) return;
      if (num.value.trim() && !phone(num.value)) return flag(num, PHONE_HELP);
      go.disabled = true; out.replaceChildren('Sending.');
      try {
        const s = await call('POST', '/api/v1/practice/finish', { ...body, noted: r.noted, send: true, ...(num.value.trim() ? { number: num.value.trim() } : {}) });
        out.replaceChildren(...s.sent.map((x) => h('div', { class: `notice ${x.ok ? 'ok' : ''}` }, h('strong', { text: `${x.what}. ` }), x.detail)));
      } catch (ex) { out.replaceChildren(h('div', { class: 'notice bad', text: ex.message })); }
      go.disabled = false; focusAgain(go);
    });
    return form;
  }
}
