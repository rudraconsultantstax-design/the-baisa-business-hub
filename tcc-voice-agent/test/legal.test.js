// The privacy notice, the terms and the papers must say what this installation really does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_DAY } from '../src/services/practice.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// The small script of both pages, run against the ids a page has and an answer of GET /api/public/catalog.
async function filled(page, catalog) {
  const nodes = Object.fromEntries([...read(page).matchAll(/id="([a-z]+)"/g)].map(([, id]) => [id, { textContent: null }]));
  const answer = catalog ? Promise.resolve({ json: async () => catalog }) : Promise.reject(new Error('offline'));
  vm.runInNewContext(read('public/assets/privacy.js'), { document: { getElementById: (id) => nodes[id] || null }, fetch: () => answer });
  await new Promise((r) => setTimeout(r, 5));
  return Object.fromEntries(Object.entries(nodes).map(([id, n]) => [id, n.textContent]));
}
const seller = { name: 'Clinic Phones', address: 'Jaipur' }, base = { ok: true, retentionDays: 60, suppressionNeverExpires: true, trialMinutes: 40, seller };

test('the pages show the contact, the days and the free minutes this installation is set to', async () => {
  const privacy = await filled('public/privacy.html', { ...base, seller: { ...seller, email: 'office@example.in', phone: '+919800000001' } });
  assert.equal(privacy.contact, 'Clinic Phones, Jaipur, office@example.in, +919800000001'); assert.equal(privacy.retain, '60 days'); assert.equal(privacy.stop, null, 'the text on the page stays');
  const terms = await filled('public/terms.html', base);
  assert.equal(terms.trial, '40');
  assert.equal(terms.contact, 'Clinic Phones, Jaipur. No e-mail address and no phone number have been entered here yet.', 'a missing contact is said, not hidden behind an address');
  assert.equal((await filled('public/terms.html', null)).contact, null);
  for (const page of ['public/privacy.html', 'public/terms.html']) { assert.match(read(page), /<p id="contact">The contact details could not be loaded\./); assert.doesNotMatch(read(page), /on your invoice or agreement/); }
});

test('the privacy notice names everything that is kept, and who else gets it', () => {
  const said = plain(read('public/privacy.html'));
  for (const what of [/An appointment you make: its day and time, your name and number, and what it is about/, /the internet address the form came from/, /kept until you ask us to erase it/, /WhatsApp, which belongs to Meta/, /an online calendar/, /keep our backups/, /passed to an AI service/]) assert.match(said, what);
});

test('the terms and the agreement template agree on the points that cost money', () => {
  const terms = plain(read('public/terms.html')), paper = read('docs/legal/SERVICE-AGREEMENT-TEMPLATE.md');
  assert.match(terms, /The monthly fee goes on during that time/); assert.match(paper, /Fees continue during suspension/);
  assert.match(terms, /change the fees with 30 days' notice/); assert.match(paper, /change its fees with 30 days' written notice/);
  assert.match(terms, /A setup that has been done and a month that has begun are not refunded/); assert.match(paper, /3\.6 A setup that has been done and a month that has begun are not refunded/);
  assert.match(terms, /phone number is included in the price/); assert.match(paper, /number the Provider supplies for the assistant is included in the monthly fee/);
});

test('the guides name the limits, the places and the states this version really has', () => {
  const api = read('docs/API.md'), console_ = read('public/assets/admin.js');
  assert.match(api, new RegExp(`${EXAMPLE_DAY.visitor} answers a day to one address, ${EXAMPLE_DAY.trade} for one kind of business and ${EXAMPLE_DAY.all} in all`));
  assert.match(plain(read('public/privacy.html')), /count how many answers went to your internet address on that day/, 'the example counts by address, so the notice says it');
  const states = [...console_.match(/const STANDS = \{([^}]+)\}/)[1].matchAll(/: '([^']+)'/g)].map((m) => m[1]);
  for (const f of ['GO-LIVE.md', 'CLIENT-ONBOARDING.md', 'FIRST-TEST.md', 'RESELLER-PLAYBOOK.md', 'COMPLIANCE.md']) {
    const text = read(`docs/${f}`);
    for (const [, state] of text.matchAll(/\*\*Status\*\* (?:>|to) \*\*([^*]+)\*\*/g)) assert.ok(states.includes(state), `${f}: the console has no status "${state}"`);
    // Names of the older screens. Who is waiting stands on Overview as a slip, and in full under Calls > Show > To follow up.
    assert.doesNotMatch(text, /\*\*(?:Ring back|Check the call|Data request|What to do|Mark as called back|Mark as handled)\*\*|\*\*Overview\*\* > \*\*Calls to follow up\*\*/, f);
  }
});
