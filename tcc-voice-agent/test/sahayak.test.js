// The firm's own assistant. His script was first written in Bolna's dashboard; "Update assistants" sends what stands here,
// so what is missing here would be lost on calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentSpec } from '../src/verticals/index.js';
import { tccWords, tccSahayak } from '../src/verticals/tcc-speech.js';
import { buildBody } from '../src/engines/bolna.js';

const BRAND = 'The Consulting Crew';
const own = (over = {}) => ({
  id: 'tcc', name: BRAND, internal: true, vertical: 'ca_tax', engine: 'bolna', tier: 'growth',
  diary: { on: true, kind: 'own', week: { mon: [['10:00', '19:00']] }, slotMinutes: 30 },
  profile: { businessName: BRAND, persona: 'Asha', voice: 'female', hours: 'Mon-Sat 10am-7pm', bookingLink: 'https://book.example/x' }, ...over,
});
const KEYS = ['receptionist', 'lead_qualify', 'reactivation', 'appointment', 'payment_reminder', 'feedback', 'gst_reminder'];

test('Sahayak speaks on every call of the firm, whatever name and voice its details name', () => {
  for (const key of KEYS) {
    const s = buildAgentSpec(own(), key), all = `${s.welcome}\n${s.systemPrompt}`;
    assert.match(s.name, /Sahayak/); assert.equal(s.voice.gender, 'male');
    assert.match(s.welcome, /^नमस्ते, मैं सहायक .*ए आई असिस्टेंट। यह कॉल रिकॉर्ड हो सकती है।/, key); // says that it is an AI and that the call may be recorded
    assert.match(s.welcomeRoman, /Sahayak .*AI assistant.*record/);
    assert.doesNotMatch(all, /Asha|बोल रही हूँ|देख लूँगी|भेज दूँगी/, key);
    const voice = buildBody(s, { clientId: 'tcc' }).agent_config.tasks[0].tools_config.synthesizer;
    assert.equal(voice.fallbacks[0].provider_config.voice_id, 'shubh', 'a man\'s voice takes over when his fails');
  }
});

test('every sentence Sahayak has in other words is found in the common script, and is replaced', () => {
  for (const key of KEYS) {
    const other = buildAgentSpec(own(), key).systemPrompt;
    const common = buildAgentSpec(own({ id: 'other', profile: { ...own().profile, persona: 'Sahayak', voice: 'male' } }), key).systemPrompt;
    const words = tccWords(own(), key, BRAND); assert.ok(words.length >= 3);
    for (const [from, to] of words) {
      if (String(from).startsWith('FIRST confirm') && key !== 'payment_reminder') { assert.ok(!other.includes(from) && other.includes(to), key); continue; } // elsewhere the common greeting does not ask it
      assert.ok(from instanceof RegExp ? from.test(common) : common.includes(from), `${key}: the common script no longer says "${from}"`);
      assert.ok(other.includes(to), `${key}: ${to.slice(0, 60)}`);
      assert.ok(from instanceof RegExp ? !from.test(other) : !other.includes(from), `${key} still says "${from}"`);
    }
  }
});

test('a caller who wants no message and no call is promised none', () => {
  const s = buildAgentSpec(own(), 'receptionist').systemPrompt;
  assert.match(s, /CONTACT PERMISSION\./); assert.match(s, /A refusal overrides every script and FAQ/); assert.match(s, /follow-up mat karna/); assert.match(s, /ONCE THEY HAVE SAID .*offer no call, no time, no WhatsApp/);
  assert.doesNotMatch(s, /So say that the team sends it/);
});

test('the greeting asks who is there, so the script holds what the call is about', () => {
  for (const [key, blanks] of [['gst_reminder', ['return_type', 'due_date']], ['appointment', ['date', 'time', 'expert']], ['payment_reminder', ['invoice_no', 'amount', 'due_date']]]) {
    const s = buildAgentSpec(own(), key);
    assert.match(s.welcome, /क्या मेरी बात \{customer_name\} जी से हो रही है\?$/);
    for (const b of blanks) { assert.ok(!s.welcome.includes(`{${b}}`)); assert.ok(s.systemPrompt.includes(`{${b}}`), `${key}: {${b}}`); assert.ok(s.required.includes(b)); }
    assert.match(s.systemPrompt, /WHO IS ON THE LINE/);
    assert.match(s.systemPrompt, /GREETING HAS ALREADY ASKED/);
  }
});

test('a reminder that would ask for nobody by name does not go out; sales calls from older workflows still do', () => {
  for (const key of KEYS.slice(3)) assert.ok(buildAgentSpec(own(), key).required.includes('customer_name'), key);
  assert.deepEqual(buildAgentSpec(own(), 'lead_qualify').required, ['interest']);
});

test('no other client gets him', () => {
  for (const c of [own({ id: 'other' }), own({ internal: false }), own({ vertical: 'clinic' }), own({ engine: 'elevenlabs' })]) {
    assert.equal(tccSahayak(c, 'receptionist', BRAND), null); assert.deepEqual(tccWords(c, 'receptionist', BRAND), []);
    assert.doesNotMatch(buildAgentSpec(c, 'receptionist').systemPrompt, /CONTACT PERMISSION|FINAL INTAKE/);
  }
});
