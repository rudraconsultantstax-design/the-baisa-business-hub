// The trades: every one of them can be sold, shown and talked to, and none promises what it must not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCHETYPES, LANGUAGES, VERTICALS, buildAgentSpec, sampleLine } from '../src/verticals/index.js';
import { TRADES } from '../src/verticals/trades/index.js';
import { analyzeCall } from '../src/services/analysis.js';
import { HINDI } from '../public/assets/hindi.js';
import { FREE_STEP } from '../public/assets/facts.js';
import { boot } from './helpers.js';
import { inRupees } from '../src/verticals/say.js';
import { weekFromText } from '../src/services/diary-settings.js';
import { discreet } from '../src/services/alerts.js';

const profile = (b, language = 'hinglish') => ({ businessName: b.name, persona: b.persona, city: b.city, address: b.address, hours: b.hours, services: b.services, prices: b.prices, faqs: b.faqs, language });
const client = (t, language) => ({ id: 'x', name: t.business.name, vertical: t.vertical.key, tier: 'scale', profile: profile(t.business, language) });
const every = (f) => { for (const t of TRADES) f(t, t.vertical, t.business); };

test('every trade has all its parts, and a name and a key of its own', () => {
  assert.equal(new Set(TRADES.map((t) => t.vertical.key)).size, TRADES.length); assert.equal(new Set(TRADES.map((t) => t.vertical.short)).size, TRADES.length);
  assert.equal(new Set(TRADES.map((t) => t.vertical.persona)).size, TRADES.length, 'two assistants with one name could not be told apart on the website');
  every((t, v) => {
    for (const k of ['key', 'short', 'label', 'persona', 'personaHi', 'voice', 'about', 'step']) assert.equal(typeof v[k], 'string', `${v.key}: ${k}`);
    for (const k of ['customer', 'payment', 'appointment']) assert.ok(v.terms[k], `${v.key}: ${k}`);
    assert.match(v.voice, /^(fe)?male$/); assert.ok(v.choice.hi && v.choice.en && v.asks.hi && v.asks.en && v.needs.length >= 3 && v.rules.length >= 2, v.key);
    assert.equal(v.agents[0], 'receptionist'); assert.ok(v.agents.every((a) => ARCHETYPES[a]), v.key); assert.ok(v.agents.includes(v.demo.agent), `${v.key}: the line on the website is one of its own calls`);
    assert.equal(FREE_STEP[v.key], v.free?.label, v.key);
  });
});

test('the script of every assistant of every trade is whole, in each language', () => {
  every((t, v) => { for (const a of v.agents) for (const language of LANGUAGES) { const s = buildAgentSpec(client(t, language), a); assert.doesNotMatch(`${s.systemPrompt}${s.welcome}`, /undefined|\[object|NaN|<<|>>/, `${v.key}/${a}/${language}`); assert.equal(s.leftOut.length, 0, `${v.key}/${a}: all facts fit in`); } });
});

test('the example businesses know enough to be talked to, and are nobody', () => {
  every((t, v, b) => {
    assert.match(b.name, /^Demo /, v.key); assert.equal(b.persona, v.persona, v.key); assert.ok(b.services.length >= 5 && b.prices.length >= 3 && b.faqs.length >= 3, `${v.key}: too little to say`);
    const all = JSON.stringify(b); assert.doesNotMatch(all, /\+91|\b[6-9]\d{9}\b|@|https?:/, `${v.key}: no number and no address of anybody`); assert.doesNotMatch(all, /—/);
    assert.equal(t.open.length, 3); for (const s of t.open) { assert.ok(s.length <= 70, s); assert.ok(HINDI[s], `Hindi for: ${s}`); }
    assert.ok(HINDI[v.short] && HINDI[v.label] && HINDI[v.persona] && HINDI[sampleLine(v.key).line], `${v.key}: its words on the website in Hindi`);
  });
});

test('no script teaches a promise: approvals, results, dates and false hurry', () => {
  every((t, v) => {
    const taught = [...v.needs, v.step, v.promise || '', v.fees || '', v.free?.en || ''].flatMap((s) => [...s.matchAll(/<<"([^"]*)"\|"([^"]*)">>/g)].flatMap((m) => [m[1], m[2]]));
    for (const s of taught) assert.doesNotMatch(s, /guarantee|100 ?%|only today|last chance|hurry|आज ही|सिर्फ़ आज|जल्दी कीजिए|गारंटी/i, `${v.key}: ${s}`);
  });
  for (const key of ['transport', 'automobile', 'home_services', 'solar', 'travel', 'hospitality', 'real_estate', 'recruitment', 'salon_fitness', 'insurance', 'clinic']) assert.match(VERTICALS[key].rules.join(' '), /112/, `${key}: danger to life goes to 112`);
});

test('insurance is sold only by licensed people: no sales call among its assistants', () => {
  assert.ok(VERTICALS.insurance.agents.every((a) => ARCHETYPES[a].category !== 'promotional'));
});

test('the pickup and the booking: what is confirmed, moved, called off or different comes out right', () => {
  const call = (agentKey, said, extracted) => analyzeCall({ agentKey, transcript: `assistant: माल तैयार रहेगा?\nuser: ${said}`, extracted, seconds: 40 });
  const jobs = (...a) => call(...a).toDo;
  assert.equal(call('pickup_confirm', 'हाँ, तैयार रहेगा', { confirmed: 'true' }).outcome, 'confirmed'); assert.equal(call('booking_confirm', 'हाँ ठीक है', { confirmed: 'true' }).outcome, 'confirmed');
  assert.deepEqual(jobs('pickup_confirm', 'हाँ, पर दो डिब्बे ज़्यादा हैं', { confirmed: 'true', note: 'two boxes more than booked' }), ['About the pickup: two boxes more than booked']);
  assert.deepEqual(jobs('pickup_confirm', 'हाँ, पर दूसरे godown से', { confirmed: 'true', corrected_address: 'Plot 12, Sitapura' }), ['Gave another address (Plot 12, Sitapura)']);
  assert.deepEqual(jobs('booking_confirm', 'नहीं, अब नहीं चाहिए', { confirmed: 'false', wants_cancel: 'true', cancel_reason: 'the trip is off' }), ['Wants to cancel the booking (the trip is off)']);
  assert.match(call('booking_confirm', 'पता नहीं', { confirmed: 'false' }).escalateReason, /Did not confirm the booking/);
  for (const k of ['pickup_confirm', 'booking_confirm']) { const p = buildAgentSpec(client(TRADES.find((t) => t.vertical.key === (k === 'pickup_confirm' ? 'transport' : 'hospitality'))), k).systemPrompt; assert.match(p, /You cannot see the diary/); assert.doesNotMatch(p, /HOW YOU WIN THE CALLER/, 'a reminder sells nothing'); }
});

test('every trade has a link of its own, and an unknown one opens the website', async (t) => {
  const env = await boot({ seedData: false }); t.after(() => env.close());
  const to = async (path) => { const r = await fetch(env.base + path, { redirect: 'manual' }); return [r.status, r.headers.get('location')]; };
  for (const { vertical: v } of TRADES) assert.deepEqual(await to(`/demo/${v.key.replaceAll('_', '-')}`), [302, `/?for=${v.key}`]);
  assert.deepEqual(await to('/demo/Real_Estate'), [302, '/?for=real_estate']); assert.deepEqual(await to('/demo/constructor'), [302, '/']); assert.deepEqual(await to('/demo/%2F%2Fevil.example'), [302, '/']);
});

test('a price is written the way it is said, however the business writes it', () => {
  for (const [written, said] of [
    ['₹1,499', '1,499 rupees'], ['Rs 1,499/-', '1,499 rupees'], ['Rs.999', '999 rupees'], ['INR 500', '500 rupees'], ['₹10.50 per km', '10.50 rupees per km'],
    ['from ₹3,500, told after the check-up', 'from 3,500 rupees, told after the check-up'], ['₹2,10,000, ₹70,000 per kW', '2,10,000 rupees, 70,000 rupees per kW'],
    ['2 BHK from ₹46 lakh, ready', '2 BHK from 46 lakh rupees, ready'], ['₹1.2 crore', '1.2 crore rupees'], ['₹46L', '46 lakh rupees'], ['Rs 1.2 Cr', '1.2 crore rupees'], ['₹16k a month', '16 thousand rupees a month'], ['₹46 लाख से', '46 लाख rupees से'],
    ['₹16,000-22,000 a month', '16,000 to 22,000 rupees a month'], ['₹46-52 lakh', '46 to 52 lakh rupees'], ['₹46 lakh - ₹52 lakh', '46 lakh to 52 lakh rupees'], ['₹4,000 to ₹7,000', '4,000 rupees to 7,000 rupees'],
    ['₹999 - 2 visits', '999 rupees - 2 visits'], ['₹500 kit', '500 rupees kit'], ['₹200 large, ₹100 small', '200 rupees large, 100 rupees small'], ['offers 24 hours, 2026', 'offers 24 hours, 2026'], ['Users 40', 'Users 40'],
  ]) assert.equal(inRupees(written), said, written);
});

test('the example businesses can be visited when they say so, and what a patient, a borrower or somebody insured says stays private', () => {
  for (const { vertical: v, business: b } of TRADES) {
    const week = weekFromText(b.visits || b.hours); assert.ok(week && Object.values(week).some((d) => d.length), `${v.key}: the diary reads its hours`);
    assert.equal(discreet({ vertical: v.key }), ['clinic', 'nbfc', 'insurance'].includes(v.key), v.key);
  }
  assert.equal(discreet({ vertical: 'gone' }), false);
});
