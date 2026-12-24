// What an assistant knows: the forms show what callers are really told, nothing is cut off unseen, and an amount
// written with a comma stays one amount.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN } from './helpers.js';
import { createClient, updateClient, getClient, publicClient } from '../src/services/clients.js';
import { buildAgentSpec, defaultProfile, sampleFacts } from '../src/verticals/index.js';

const env = await boot();
test.after(() => env.close());
const script = async (id) => buildAgentSpec(await getClient(id), 'receptionist').systemPrompt;

test('the form shows the facts callers are told, and saving one of them keeps the others', async () => {
  const { client, apiKey } = await createClient({ name: 'Facts Firm', vertical: 'ca_tax', tier: 'growth' });
  // As the own account is made, and as every record looked that was made with a few facts only.
  await db.patch('clients', client.id, { profile: { businessName: 'Facts Firm', city: 'Jaipur' } });
  const KEY = { 'x-api-key': apiKey }, me = (await env.get('/api/v1/me', KEY)).json.client, trade = defaultProfile('ca_tax');
  assert.equal(me.profile.hours, trade.hours); assert.deepEqual(me.profile.services, trade.services); assert.deepEqual(me.profile.faqs, trade.faqs);
  assert.deepEqual(me.sampleFacts, ['hours', 'services', 'faqs'], 'and says that these are samples nobody has checked');
  const before = await script(client.id);
  const r = await env.patch('/api/v1/me/profile', { ...me.profile, city: 'Kota' }, KEY); // what the form sends
  assert.equal(r.status, 200);
  assert.equal((await script(client.id)).replace('Location: Kota', 'Location: Jaipur'), before);
  const own = await env.patch('/api/v1/me/profile', { hours: 'Mon-Fri 10-7, Sat 10-2', services: ['ITR'], faqs: [{ q: 'Where?', a: 'Here' }] }, KEY);
  assert.equal(own.json.client.sampleFacts, undefined);
  const admin = (await env.get(`/api/admin/clients/${client.id}`, ADMIN)).json.client; assert.equal(admin.profile.city, 'Kota');
});

test('a new client\'s facts are brought into shape like later changes, on top of the samples', async () => {
  const { client } = await createClient({ name: 'New Firm', vertical: 'ca_tax', profile: { city: '  Jaipur ', services: 'GST registration Rs 2,500; ITR filing Rs 1,000', unknown: { a: 1 } } });
  const saved = await getClient(client.id);
  assert.equal(saved.profile.city, 'Jaipur'); assert.deepEqual(saved.profile.services, ['GST registration Rs 2,500', 'ITR filing Rs 1,000']);
  assert.equal(saved.profile.hours, defaultProfile('ca_tax').hours); assert.equal(saved.profile.unknown, undefined);
  assert.deepEqual(sampleFacts(saved), ['hours', 'faqs']);
  await assert.rejects(createClient({ name: 'Bad Firm', profile: { prices: [{ item: 'x', price: 'y'.repeat(61) }] } }), /Nothing was saved/);
});

test('services sent as one text are divided at lines, semicolons and commas, never inside an amount', async () => {
  const { client } = await createClient({ name: 'Split Firm', vertical: 'ca_tax' });
  const list = async (services) => (await updateClient(client.id, { profile: { services } })).profile.services;
  assert.deepEqual(await list('GST registration ₹2,500; ITR filing ₹1,00,000'), ['GST registration ₹2,500', 'ITR filing ₹1,00,000']);
  assert.deepEqual(await list('GST, ITR,Audit\nTDS'), ['GST', 'ITR', 'Audit', 'TDS']);
  assert.deepEqual(await list(''), []);
});

test('text that is too long is refused with the reason, and what is saved is said to the end', async () => {
  const { client } = await createClient({ name: 'Long Firm', vertical: 'ca_tax', tier: 'growth' });
  const max = { businessName: 80, persona: 30, city: 80, address: 240, hours: 160, website: 160, policy: 1000 };
  for (const [k, n] of Object.entries(max)) {
    const fits = `${'x'.repeat(n - 4)} end`;
    await updateClient(client.id, { profile: { [k]: fits } });
    assert.ok((await script(client.id)).includes(fits), `${k}: every character that is saved is in the script`);
    await assert.rejects(updateClient(client.id, { profile: { [k]: `${fits}x` } }), new RegExp(`${n + 1} characters long and ${n} fit.*Nothing was saved`), k);
    assert.equal(publicClient(await getClient(client.id)).profile[k], fits);
  }
  await assert.rejects(updateClient(client.id, { profile: { services: ['s'.repeat(81)] } }), /The service "s+\.\.\." is 81 characters long/);
});

test('the city is not said twice when the address already names it', async () => {
  const { client } = await createClient({ name: 'Place Firm', vertical: 'ca_tax', tier: 'growth' });
  const said = async (profile) => { await updateClient(client.id, { profile }); return (await script(client.id)).match(/Location: .*/)?.[0]; };
  assert.equal(await said({ address: 'G-02, Vaishali Nagar, jaipur 302021', city: 'Jaipur' }), 'Location: G-02, Vaishali Nagar, jaipur 302021');
  assert.equal(await said({ address: 'G-02, Vaishali Nagar' }), 'Location: G-02, Vaishali Nagar, Jaipur');
  assert.equal(await said({ address: '' }), 'Location: Jaipur');
  assert.equal(await said({ city: '' }), undefined);
});
