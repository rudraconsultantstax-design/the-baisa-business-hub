// Who speaks: the voices Bolna offers for Hindi and Indian English, and which of them a client gets.
//
// The voices of sonic-3.6 (Cartesia) are the standard since version 3: in blind tests with Hindi listeners and on our
// own test calls they sounded more like a person than bulbul:v3 (Sarvam) and began to speak sooner (docs/VOICE.md).
//
// A voice id belongs to one voice model: an id of another model is taken by Bolna without complaint and then the
// call is silent, so an id is only ever sent to the model it belongs to. Whether a voice is a man's or a woman's
// also decides the grammar of everything the assistant says about itself (सकता / सकती).
//
// profile.voice = '' (the voice that fits the trade's assistant) | 'female' | 'male' | the id of one voice.
// BOLNA_VOICE_ID, when set, wins for every client of the installation.
import { cfg, envStr } from '../config/env.js';

const list = (model, gender, voices) => voices.map(([id, name, suits]) => ({ id, name, gender, model, suits }));
// `name` is the exact name Bolna wants beside the id; people are shown the part before the dash (shortName).
export const VOICES = [
  ...list('sonic-3.6', 'female', [['56e35e2d-6eb6-4226-ab8b-9776515a7094', 'Kavita - Customer Care Agent', 'customer care'], ['95d51f79-c397-46f9-b49a-23763d3eaa2d', 'Arushi - Hinglish Speaker', 'Hindi and English mixed'], ['bec003e2-3cb3-429c-8468-206a393c67ad', 'Parvati - Friendly Supporter', 'friendly'], ['47f3bbb1-e98f-4e0c-92c5-5f0325e1e206', 'Neha - Virtual Assistant', 'assistant'], ['07bc462a-c644-49f1-baf7-82d5599131be', 'Sindhu - Conversational Partner', 'conversation'], ['6b02ffe5-e3cb-48c0-a023-c72f85953375', 'Sneha - Empathetic Voice', 'calm and kind']]),
  ...list('sonic-3.6', 'male', [['6303e5fb-a0a7-48f9-bb1a-dd42c216dc5d', 'Sagar - Helpful Friend', 'friendly'], ['393dd459-f8d8-4c3e-a86b-ec43a1113d0b', 'Rahul - Calm Office Guy', 'calm, office'], ['4cd9f881-58f7-4969-876a-00983214c362', 'Varun - Query Resolver', 'support'], ['4877b818-c7fe-4c89-b1cf-eadf8e23da72', 'Rohan - Steady Communicator', 'steady'], ['c7be5dde-c1e6-4ebe-9096-ddc4b4edb1cc', 'Shreeraj - Professional Server', 'professional']]),
  ...list('bulbul:v3', 'male', [['shubh', 'Shubh', 'customer support'], ['sumit', 'Sumit', 'conversation'], ['rahul', 'Rahul', 'sales'], ['amit', 'Amit', 'business'], ['manan', 'Manan', 'announcements'], ['ratan', 'Ratan', 'news reading'], ['ashutosh', 'Ashutosh', 'news reading']]),
  ...list('bulbul:v3', 'female', [['priya', 'Priya', 'conversation'], ['pooja', 'Pooja', 'assistant'], ['simran', 'Simran', 'conversation'], ['kavya', 'Kavya', 'conversation'], ['ritu', 'Ritu', 'conversation'], ['ishita', 'Ishita', 'business'], ['shreya', 'Shreya', 'news reading'], ['shruti', 'Shruti', 'entertainment'], ['suhani', 'Suhani', 'audiobooks']]),
  ...list('bulbul:v4-flash', 'female', [['aparna_hi_customer', 'Aparna (Customer)', 'customer support']]), // the only one of its 129 Hindi voices whose exact name is documented
  // Voices of an older model that Bolna no longer offers. Kept so that a setting which still names one is
  // understood as "a woman's voice" or "a man's voice" instead of being sent and leaving the call silent.
  ...list('bulbul:v2', 'female', [['anushka', 'Anushka'], ['manisha', 'Manisha'], ['vidya', 'Vidya'], ['arya', 'Arya']]),
  ...list('bulbul:v2', 'male', [['abhilash', 'Abhilash'], ['karun', 'Karun'], ['hitesh', 'Hitesh']]),
];
const STANDARD = { 'sonic-3.6': { female: '56e35e2d-6eb6-4226-ab8b-9776515a7094', male: '6303e5fb-a0a7-48f9-bb1a-dd42c216dc5d' }, 'bulbul:v3': { male: 'shubh', female: 'priya' }, 'bulbul:v4-flash': { female: 'aparna_hi_customer' } };
// A model we know no voice of cannot be spoken with, unless BOLNA_VOICE_ID names one: the standard model speaks then.
const USUAL = 'sonic-3.6';
// One that Bolna has stopped offering is not spoken with either way.
const GONE = /^bulbul:v[12]$/;
const voicesOf = (model) => STANDARD[model] || null;
const known = (id) => VOICES.find((v) => v.id === String(id || '').trim().toLowerCase());
const V4_ID = /^([a-z]+)_[a-z]{2,4}_([a-z]+)$/; // <name>_<language>_<use>: how the ids of bulbul:v4-flash are made

// The name Bolna wants beside the id: "Priya" for priya, "Aparna (Customer)" for aparna_hi_customer.
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (id) => { const m = V4_ID.exec(id); return known(id)?.name || (m ? `${cap(m[1])} (${cap(m[2])})` : cap(id)); };

// Which company's service a voice model belongs to, as Bolna calls it.
export const providerOf = (model) => (/^sonic/i.test(model) ? 'cartesia' : /^eleven/i.test(model) ? 'elevenlabs' : 'sarvam');
const shortName = (name) => String(name).split(' - ')[0];

export const fixedVoice = () => envStr('BOLNA_VOICE_ID').trim();
// An explicit id is used when it belongs to the voice model in use, or when it is one we cannot judge: a voice added
// after this list was written, named on purpose by whoever runs the installation.
const foreignTo = (model, id) => { const v = known(id); return v ? v.model !== model : V4_ID.test(id) && !!voicesOf(model) && !/^bulbul:v4/.test(model); };
const modelInUse = () => { const model = cfg.bolnaVoiceModel, id = fixedVoice(); return voicesOf(model) || (id && !GONE.test(model) && !foreignTo(model, id)) ? model : USUAL; };
// The voices that can be chosen on this installation (for the console).
export const voiceChoices = () => VOICES.filter((v) => v.model === modelInUse()).map(({ id, name, gender, suits }) => ({ id, name: shortName(name), gender, suits }));
// What is wrong with the two settings, as a sentence for whoever runs the installation; null when they go together.
export function voiceWarning() {
  const model = cfg.bolnaVoiceModel, id = fixedVoice();
  if (GONE.test(model)) return `BOLNA_VOICE_MODEL is "${model}", which Bolna no longer offers, so the assistants speak with ${USUAL}. Take BOLNA_VOICE_MODEL out${id && foreignTo(USUAL, id) ? ', and BOLNA_VOICE_ID with it' : ''}.`;
  if (modelInUse() !== model) return `BOLNA_VOICE_MODEL is "${model}", and this service knows no voice of that model, so the assistants speak with ${USUAL}. Set BOLNA_VOICE_ID to a voice of "${model}", or take BOLNA_VOICE_MODEL out.`;
  return id && foreignTo(model, id) ? `BOLNA_VOICE_ID is "${id}", which is not a voice of ${model}, so it is not used. Take it out, or name a voice of ${model}.` : null;
}

// What a client may choose. null = fine; otherwise a sentence for the person who chose it.
export function voiceProblem(value) {
  const v = String(value ?? '').trim();
  if (!v || v === 'female' || v === 'male' || known(v) || V4_ID.test(v)) return null;
  return `There is no voice called "${v.slice(0, 40)}". Choose a woman's voice (female), a man's voice (male), or one of these: ${voiceChoices().map((c) => (/^[a-z_]+$/.test(c.id) ? c.id : `${c.name} (${c.id})`)).join(', ')}.`;
}

// -> { gender, id, name }, and `model` when another one speaks than the one that is set. `wanted` is the client's choice
// and `persona` the gender of the trade's own assistant.
// On another engine than Bolna there is no id (its voice is set in its own settings): only the grammar follows.
export function voiceFor({ wanted = '', persona = 'female', bolna = true } = {}) {
  const model = modelInUse(), forced = bolna ? fixedVoice() : '';
  const own = known(wanted)?.gender || (['female', 'male'].includes(wanted) ? wanted : persona);
  if (!bolna) return { gender: own, id: null, name: null };
  for (const id of [forced, wanted]) {
    if (!id || id === 'female' || id === 'male') continue;
    const v = known(id);
    if (v && v.model !== model) return standard(model, v.gender);
    if (v) return { gender: v.gender, id: v.id, name: v.name };
    const m = V4_ID.exec(id); // "simran_en_sales" is the Simran we know
    if (id === forced && foreignTo(model, id)) return standard(model, known(m[1])?.gender || own);
    if (id === forced || (m && /^bulbul:v4/.test(model))) return { gender: known(m?.[1])?.gender || own, id, name: nameOf(id) };
  }
  return standard(model, own);
}
// A model without a voice of that kind in the list gets the one it has, and the grammar goes with the voice that
// is really heard: a woman's voice saying "बोल रहा हूँ" is worse than the other voice.
function standard(model, gender) {
  const std = voicesOf(model), g = std[gender] ? gender : std.female ? 'female' : 'male';
  return { gender: g, id: std[g], name: nameOf(std[g]), ...(model === cfg.bolnaVoiceModel ? {} : { model }) };
}
