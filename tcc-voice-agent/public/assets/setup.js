// The Setup page of the reseller console: what is left before real calls, the open steps first with what to do.
// Everything on it is worked out by the server (services/setup.js) from the real state; nothing is ticked by hand.
import { h, head, icon, button, tag, toast, fail, dialog, when, section } from '/assets/ui.js';

const STATE = { todo: ['To do', null], waiting: ['Comes later', 'clock'], optional: ['Optional', 'info'], done: ['Done', 'check'] };
const WHO = { you: ['info', 'You can do this yourself'], us: ['', 'For whoever looks after the server'] };
const ORDER = ['todo', 'waiting', 'optional'];
const byState = (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state);
// The steps that are done on the page of the reseller's own account, and which part of that page they are on.
const AT = { assistants: ['assistants', 'Open your assistants'], number: ['phone', 'Open your phone number'], facts: ['details', 'Open your business details'], sales: ['details', 'Open your business details'] };

// The circle is empty until the step is done. `extra` is the button of a step that the console can do, or lead to.
const entry = (i, extra) => {
  const [label, pic] = STATE[i.state] || STATE.todo, who = i.state === 'todo' ? WHO[i.who] : null;
  return h('li', { class: `step ${i.state}` }, h('span', { class: 'a-pic' }, pic ? icon(pic, 20) : null, h('span', { class: 'sr', text: label })), h('div', { class: 'a-say' },
    h('div', { class: 'top' }, h('h3', { text: i.title }), who ? tag(...who) : i.state === 'done' ? null : tag('', label)),
    h('p', { text: i.detail }), i.how ? h('p', { class: 'a-how' }, h('strong', { text: 'What to do: ' }), i.how) : null, extra));
};

function progress(s) {
  const left = s.items.filter((i) => i.state === 'todo'), mine = left.filter((i) => i.who !== 'us').length, theirs = left.length - mine;
  const split = [mine ? `${mine} you can do yourself` : '', theirs ? `${theirs} for whoever looks after the server` : ''].filter(Boolean).join(', ');
  return h('div', { class: 'panel' }, h('div', { class: 'meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': s.total, 'aria-valuenow': s.done, 'aria-label': `${s.done} of ${s.total} steps done` },
    h('div', { class: 'top' }, h('span', {}, h('b', { text: `${s.done} of ${s.total}` }), ' done')),
    h('div', { class: 'a-parts', 'aria-hidden': 'true' }, s.items.map((i) => ({ done: 0, todo: 1, waiting: 2, optional: 3 }[i.state] ?? 1)).sort().map((n) => h('i', { class: ['done', 'todo', 'later', 'optional'][n] }))),
    h('p', { class: 'note', text: s.open ? `${left.length} to do now${split ? `: ${split}` : ''}. ${s.open > left.length ? `${s.open - left.length} more ${s.open - left.length === 1 ? 'comes' : 'come'} after that. ` : ''}Checked on ${when(s.checkedAt)}.` : `Everything that is needed is in place. Checked on ${when(s.checkedAt)}.` })));
}

// What became of a test alert, channel by channel: a failure stays on screen until it was read.
async function testAlert(api, pressed, done) {
  pressed.disabled = true;
  try {
    const { channels } = await api('POST', '/api/admin/alerts/test', {});
    const d = dialog(channels.every((c) => c.delivered) ? 'The test alert was sent' : 'The test alert did not get through everywhere', [
      h('ul', { class: 'steps' }, channels.map((c) => h('li', { class: `step ${c.delivered ? 'done' : 'todo'}` }, h('span', { class: 'a-pic' }, icon(c.delivered ? 'check' : 'alert', 20)), h('div', { class: 'a-say' }, h('div', { class: 'top' }, h('h3', { text: c.label }), c.delivered ? tag('done', 'Sent') : tag('failed', 'Not sent')),
        h('p', { text: c.delivered ? `${c.label} took the message. Look whether it is there.` : c.error }))))),
    ], [button('Close', { onclick: () => d.close() })]);
    d.addEventListener('close', done); // the list behind shows the new state
  } catch (e) { fail(e); pressed.disabled = false; }
}

// `go(page)` opens a page of the console, `openOwn(id, part)` the reseller's own account at one part of its page.
export const setupPage = (api, go, openOwn) => async () => {
  const s = await api('GET', '/api/admin/setup'), again = () => go('setup');
  const open = s.items.filter((i) => i.state !== 'done').sort(byState), done = s.items.filter((i) => i.state === 'done');
  const testButton = (kind) => { const b = button('Send a test alert', { icon: 'bell', kind, onclick: () => testAlert(api, b, again) }); return b; };
  const check = button('Check again', { onclick: async () => { check.disabled = true; await again(); toast('Checked again'); } });
  const extra = (i) => (i.key === 'alerts' && !/^Nobody/.test(i.detail) ? h('div', { class: 'row-actions' }, testButton('quiet')) : AT[i.key] && s.account && openOwn ? h('div', { class: 'row-actions' }, button(AT[i.key][1], { kind: 'quiet', onclick: () => openOwn(s.account.id, AT[i.key][0]) })) : null);
  const need = open.filter((i) => i.state === 'todo'), later = open.filter((i) => i.state !== 'todo');
  return [
    head('Setup', s.open ? 'What is left before your assistant works for real.' : 'Your assistant is ready for real calls.', testButton('quiet'), check),
    progress(s),
    need.length ? [section('To do now'), h('ul', { class: 'steps' }, need.map((i) => entry(i, extra(i))))] : null,
    later.length ? [section(need.length ? 'Later, or if you want it' : 'Still open'), h('ul', { class: 'steps' }, later.map((i) => entry(i, extra(i))))] : null,
    done.length ? h('details', { class: 'steps-done', open: !open.length }, h('summary', { text: `Done (${done.length})` }), h('ul', { class: 'steps' }, done.map((i) => entry(i)))) : null,
  ].flat();
};

// What the overview says about the set-up while something needed is open, or null. Asking the voice service about its
// account can take a moment, so the overview does not wait for this. The Setup page says what is wrong when it fails.
export const setupLeft = (api) => api('GET', '/api/admin/setup').then((s) => {
  if (!s.open) return null;
  const next = s.items.filter((i) => i.state === 'todo')[0];
  return { title: `Setup: ${s.done} of ${s.total} done`, text: `${s.open} ${s.open === 1 ? 'step is' : 'steps are'} still open.${next ? ` Next: ${next.title.replace(/^[A-Z](?=[a-z])/, (x) => x.toLowerCase())}.` : ''}` };
}).catch(() => null);
