// The top of both overviews: today, how the month compares, and the last alerts.
import { h, kpis, num, when, monthName } from './ui.js';

// How a figure stands beside the month before, in words. A month that is still running is set beside the same days
// of the month before (`days`, worked out by the server), never beside a whole month it cannot have caught up with.
// Fewer than five calls back then say nothing about now, so nothing is said.
const ENOUGH = 5;
export function versus(value, before, key, show = (n) => num(n)) {
  if (!before || before.answered < ENOUGH) return '';
  const was = before[key], name = monthName(before.month).split(' ')[0], span = before.days ? `by ${before.days} ${name}` : `in ${name}`;
  const gap = Math.round(value - was);
  return gap ? `${show(Math.abs(gap))} ${gap > 0 ? 'more' : 'fewer'} than ${span} (${show(was)})` : `the same as ${span}`;
}

export const todayKpis = (t) => [
  h('h2', { class: 'sub first', text: 'Today' }),
  kpis([
    { label: 'Calls answered', value: num(t.answered) }, { label: 'Did not connect', value: num(t.notConnected) }, { label: 'Hot leads', value: num(t.hotLeads) },
    { label: 'Waiting for a call back', value: num(t.toCallBack), alert: t.toCallBack > 0, note: t.toCheck ? `and ${num(t.toCheck)} ${t.toCheck === 1 ? 'call' : 'calls'} to check` : 'from today and earlier' },
  ]),
];

// The alerts the team was sent (Slack or WhatsApp, when one is connected). The server keeps the latest in memory
// only, so after a restart the list starts again; it says so instead of looking like nothing ever happened.
// Each ends with the short code of the assistant that took the call; `aLabel` gives its name.
export const alertsPanel = (alerts, aLabel) => [
  h('h2', { class: 'sub', text: 'Last alerts to your team' }),
  h('div', { class: 'panel' }, alerts?.length
    ? h('ul', { class: 'log' }, alerts.map((a) => h('li', {}, h('time', { text: when(a.at) }), h('span', { text: String(a.message || '').replace(/ \[([a-z_]+)\]$/, (_, k) => ` (${aLabel(k)})`) }))))
    : h('p', { class: 'muted', text: 'No alerts since the service was last started.' })),
];
