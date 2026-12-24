// Who speaks: the voices of the Indian voice model (Sarvam) that Bolna offers, and which of them a client gets.
//
// A voice id belongs to one voice model: an id of another model is taken by Bolna without complaint and then the
// call is silent, so an id is only ever sent to the model it belongs to. Whether a voice is a man's or a woman's
// also decides the grammar of everything the assistant says about itself (सकता / सकती).
//
// profile.voice = '' (the voice that fits the trade's assistant) | 'female' | 'male' | the id of one voice.
// BOLNA_VOICE_ID, when set, wins for every client of the installation.
import { cfg, envStr } from '../config/env.js';

const list = (model, gender, voices) => voices.map(([id, name, suits]) => ({ id, name, gender, model, suits }));
export const VOICES = [
  ...list('bulbul:v3', 'male', [['shubh', 'Shubh', 'customer support'], ['sumit', 'Sumit', 'conversation'], ['rahul', 'Rahul', 'sales'], ['amit', 'Amit', 'business'], ['manan', 'Manan', 'announcements'], ['ratan', 'Ratan', 'news reading'], ['ashutosh', 'Ashutosh', 'news reading']]),
  ...list('bulbul:v3', 'female', [['priya', 'Priya', 'conversation'], ['pooja', 'Pooja', 'assistant'], ['simran', 'Simran', 'conversation'], ['kavya', 'Kavya', 'conversation'], ['ritu', 'Ritu', 'conversation'], ['ishita', 'Ishita', 'business'], ['shreya', 'Shreya', 'news reading'], ['shruti', 'Shruti', 'entertainment'], ['suhani', 'Suhani', 'audiobooks']]),
  ...list('bulbul:v4-flash', 'female', [['aparna_hi_customer', 'Aparna (Customer)', 'customer support']]), // the only one of its 129 Hindi voices whose exact name is documented
  // Voices of an older model that Bolna no longer offers. Kept so that a setting which still names one is
  // understood as "a woman's voice" or "a man's voice" instead of being sent and leaving the call silent.
  ...list('bulbul:v2', 'female', [['anushka', 'Anushka'], ['manisha', 'Manisha'], ['vidya', 'Vidya'], ['arya', 'Arya']]),
  ...list('bulbul:v2', 'male', [['abhilash', 'Abhilash'], ['karun', 'Karun'], ['hitesh', 'Hitesh']]),
];
const STANDARD = { 'bulbul:v3': { male: 'shubh', female: 'priya' }, 'bulbul:v4-flash': { female: 'aparna_hi_customer' } };
const known = (id) => VOICES.find((v) => v.id === String(id || '').trim().toLowerCase());
const V4_ID = /^([a-z]+)_[a-z]{2,4}_([a-z]+)$/; // <name>_<language>_<use>: how the ids of bulbul:v4-flash are made

// The name Bolna wants beside the id: "Priya" for priya, "Aparna (Customer)" for aparna_hi_customer.
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (id) => { const m = V4_ID.exec(id); return known(id)?.name || (m ? `${cap(m[1])} (${cap(m[2])})` : cap(id)); };

// The voices that can be chosen on this installation (for the console).
export const voiceChoices = () => VOICES.filter((v) => v.model === cfg.bolnaVoiceModel).map(({ id, name, gender, suits }) => ({ id, name, gender, suits }));
export const fixedVoice = () => envStr('BOLNA_VOICE_ID').trim();

// What a client may choose. null = fine; otherwise a sentence for the person who chose it.
export function voiceProblem(value) {
  const v = String(value ?? '').trim();
  if (!v || v === 'female' || v === 'male' || known(v) || V4_ID.test(v)) return null;
  return `There is no voice called "${v.slice(0, 40)}". Choose a woman's voice (female), a man's voice (male), or one of these: ${voiceChoices().map((c) => c.id).join(', ')}.`;
}

// -> { gender, id, name }. `wanted` is the client's choice and `persona` the gender of the trade's own assistant.
// On another engine than Bolna there is no id (its voice is set in its own settings): only the grammar follows.
export function voiceFor({ wanted = '', persona = 'female', bolna = true } = {}) {
  const model = cfg.bolnaVoiceModel, forced = bolna ? fixedVoice() : '';
  const own = known(wanted)?.gender || (['female', 'male'].includes(wanted) ? wanted : persona);
  if (!bolna) return { gender: own, id: null, name: null };
  // An explicit id is used when it belongs to the voice model in use, or when it is one we cannot judge: a voice
  // added after this list was written, named on purpose by whoever runs the installation.
  for (const id of [forced, wanted]) {
    if (!id || id === 'female' || id === 'male') continue;
    const v = known(id);
    if (v && v.model !== model) return standard(model, v.gender);
    if (v) return { gender: v.gender, id: v.id, name: v.name };
    const m = V4_ID.exec(id); // "simran_en_sales" is the Simran we know
    if (id === forced || (m && model !== 'bulbul:v3')) return { gender: known(m?.[1])?.gender || own, id, name: nameOf(id) };
  }
  return standard(model, own);
}
// A model without a voice of that kind in the list gets the one it has, and the grammar goes with the voice that
// is really heard: a woman's voice saying "बोल रहा हूँ" is worse than the other voice.
function standard(model, gender) {
  const std = STANDARD[model] || STANDARD['bulbul:v3'], g = std[gender] ? gender : Object.keys(std)[0];
  return { gender: g, id: std[g], name: nameOf(std[g]) };
}
