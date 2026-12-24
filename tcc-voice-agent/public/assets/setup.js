// The Setup page of the reseller console: what is left before real calls, the open items first with what to do.
// Everything on it is worked out by the server (services/setup.js) from the real state; nothing is ticked by hand.
import { h, head, tag, toast, fail, dialog, when } from '/assets/ui.js';

const STATE = { todo: ['warn', 'To do'], waiting: ['info', 'Comes later'], optional: ['', 'Optional'], done: ['done', 'Done'] };
const WHO = { you: 'You can do this yourself.', us: 'For whoever looks after the server.' };
const ORDER = ['todo', 'waiting', 'optional'];

const entry = (i) => h('li', { class: 'step' },
  h('div', { class: 'top' }, h('h3', { text: i.title }), tag(...(STATE[i.state] || STATE.todo))),
  h('p', { text: i.detail }),
  i.how ? h('p', { class: 'how' }, h('strong', { text: 'What to do: ' }), i.how, i.state === 'waiting' ? null : h('span', { class: 'muted', text: ` ${WHO[i.who] || ''}` })) : null);

function progress(s) {
  return h('div', { class: 'panel' }, h('div', { class: 'meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': s.total, 'aria-valuenow': s.done, 'aria-label': `${s.done} of ${s.total} steps done` },
    h('div', { class: 'top' }, h('span', {}, h('b', { text: `${s.done} of ${s.total}` }), ' done')),
    h('div', { class: 'bar' }, h('i', { style: `width:${(s.done / s.total) * 100}%` })),
    h('p', { class: 'note', text: s.open ? `${s.open} ${s.open === 1 ? 'step is' : 'steps are'} still open. Checked on ${when(s.checkedAt)}.` : `Everything that is needed is in place. Checked on ${when(s.checkedAt)}.` })));
}

// What became of a test alert, channel by channel: a failure stays on screen until it was read.
async function testAlert(api, button, done) {
  button.disabled = true;
  try {
    const { channels } = await api('POST', '/api/admin/alerts/test', {});
    const d = dialog(channels.every((c) => c.delivered) ? 'The test alert was sent' : 'The test alert did not get through everywhere', [
      h('ul', { class: 'steps' }, channels.map((c) => h('li', { class: 'step' }, h('div', { class: 'top' }, h('h3', { text: c.label }), c.delivered ? tag('done', 'Sent') : tag('failed', 'Not sent')),
        h('p', { text: c.delivered ? `${c.label} took the message. Look whether it is there.` : c.error })))),
    ], [h('button', { class: 'btn small', type: 'button', text: 'Close', onclick: () => d.close() })]);
    d.addEventListener('close', done); // the list behind shows the new state
  } catch (e) { fail(e); button.disabled = false; }
}

export const setupPage = (api, go) => async () => {
  const s = await api('GET', '/api/admin/setup'), again = () => go('setup');
  const open = s.items.filter((i) => i.state !== 'done').sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)), done = s.items.filter((i) => i.state === 'done');
  const test = h('button', { class: 'btn small quiet', type: 'button', text: 'Send a test alert', onclick: () => testAlert(api, test, again) });
  const check = h('button', { class: 'btn small', type: 'button', text: 'Check again', onclick: async () => { check.disabled = true; await again(); toast('Checked again'); } });
  return [
    head('Setup', s.open ? 'What is left before your assistant works for real.' : 'Your assistant is ready for real calls.', test, check),
    progress(s),
    open.length ? h('h2', { class: 'sub', text: 'Still open' }) : null,
    open.length ? h('ul', { class: 'steps' }, open.map(entry)) : null,
    done.length ? h('details', { class: 'steps-done', open: !open.length }, h('summary', { text: `Done (${done.length})` }), h('ul', { class: 'steps' }, done.map(entry))) : null,
  ];
};

// One line for the overview while something needed is open. It fills itself in a moment later: asking the voice
// service about its account must not hold up the page.
export function setupLine(api, go) {
  const box = h('div', { hidden: true });
  api('GET', '/api/admin/setup').then((s) => {
    if (!s.open) return;
    box.append(h('div', { class: 'notice' }, h('strong', { text: `Setup: ${s.done} of ${s.total} done. ` }), `${s.open} ${s.open === 1 ? 'step is' : 'steps are'} still open. `, h('button', { class: 'x', type: 'button', style: 'padding-inline:0', text: 'See what is left', onclick: () => go('setup') })));
    box.hidden = false;
  }).catch(() => { /* the Setup page says what is wrong; the overview is not the place */ });
  return box;
}
