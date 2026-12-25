// A list as a file for Excel or Google Sheets. Made in the browser from the answers the page already gets.

// What callers say and the names they give are written by strangers. A cell that begins with one of these signs is
// run by Excel as a formula (it can open links or send data away), so it gets an apostrophe in front and is text.
const RUNS = /^\s*[=+\-@]|^\p{Cc}/u;
export function csvCell(v) {
  if (v == null) return '';
  if (typeof v === 'number') return String(v); // our own figures: a length of -5 is a number, not a formula
  const raw = String(v), text = (RUNS.test(raw) ? '\'' : '') + raw.replace(/[\s\p{Cc}]+/gu, ' ').trim(); // one person is one line
  return /[",;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
// `cols` is a list of [heading, (row) => value]. The mark in front tells Excel that the text is UTF-8: without it
// Hindi names arrive as rows of odd signs.
export const toCsv = (cols, rows) => `\uFEFF${[cols.map(([label]) => label), ...rows.map((r) => cols.map(([, value]) => value(r)))].map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
// India time, in the one order every Excel reads as a date.
export function csvDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';
}
// An Indian number the way it is dialled here. As +919829012345 Excel would show it as 9.19829E+11.
export const csvPhone = (n) => String(n || '').replace(/^\+91(\d{5})(\d{5})$/, '$1 $2');

// Hands the file to the browser, which saves it like any other download. Nothing is sent anywhere.
export function saveCsv(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000); // a phone can take a moment to start saving
}
