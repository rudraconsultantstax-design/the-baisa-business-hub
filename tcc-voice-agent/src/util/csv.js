// Minimal RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF) that never loses a row quietly.
// parseCsv() returns an array of objects keyed by header; parseCsvDetailed() also says which line each
// row came from and what looked wrong with it (`problem`), so a caller can leave that row out and say why.

// "Mobile No.", "Due-Date" and "due date" must all become keys a script variable can use: anything that
// is not a letter or a digit turns into one underscore. Vowel signs count as part of their letter, so a Hindi
// heading ("नाम", "मोबाइल") stays readable when it is shown back.
export const headerKey = (h) => String(h ?? '').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');

// What separates the columns. A list pasted from Excel or Google Sheets has tabs, and Excel in many regional
// settings saves "CSV" with semicolons. The heading line and the first row under it decide, counting only what
// stands outside quotes:
//   - tabs in the heading and just as many in the first row: a pasted sheet, whatever else its cells hold
//     ("Date, Day" is one pasted heading, "Sharma, Meena" one pasted value);
//   - otherwise a separator fits when the heading and the first row hold it equally often. That sets aside a tab
//     that strayed into the heading of a comma file, and the semicolons inside one of its headings
//     ("phone,name,notes; remarks"), as well as the comma inside one heading of a semicolon file;
//   - among those that fit (or among all three when none does, as with a first row that is short of a value, or
//     a list that is a heading and nothing else): tabs when the heading holds at least as many tabs as commas,
//     otherwise semicolons when it holds more of them than commas, otherwise commas.
function separatorOf(s) {
  const lineAt = (from) => {
    const seen = { ',': 0, '\t': 0, ';': 0 };
    let q = false, i = from;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') q = !q;
      else if (!q && (ch === '\n' || ch === '\r')) break;
      else if (!q && ch in seen) seen[ch]++;
    }
    return { seen, end: i };
  };
  const skipBlank = (i) => { while (i < s.length && (s[i] === '\n' || s[i] === '\r')) i++; return i; };
  const { seen: h, end } = lineAt(skipBlank(0));
  const next = skipBlank(end);
  const d = next < s.length ? lineAt(next).seen : null;
  const same = (c) => h[c] > 0 && (!d || d[c] === h[c]);
  if (d && same('\t')) return '\t';
  const fits = [',', '\t', ';'].filter(same);
  const of = (c) => (!fits.length || fits.includes(c) ? h[c] : 0);
  return of('\t') && of('\t') >= of(',') ? '\t' : of(';') > of(',') ? ';' : ',';
}

export function parseCsvDetailed(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const sep = separatorOf(s);
  const lines = []; const problems = [];
  let row = [], cur = '', q = false, closed = false, line = 1, rowLine = 1, open = null;
  const endField = () => { row.push(cur); cur = ''; closed = false; };
  const endRow = () => { endField(); if (row.some((c) => c.trim() !== '')) lines.push({ line: rowLine, cells: row }); row = []; rowLine = line; };
  for (let i = 0; i <= s.length; i++) {
    if (i === s.length) {
      if (!q) break;
      // A quote that never closes would swallow every row after it. Read it as an ordinary character
      // instead and carry on from there, so only that one field looks odd.
      problems.push({ line: rowLine, problem: 'a quotation mark (") that is never closed' });
      i = open.i; line = open.line; cur = open.cur + '"'; q = false; continue;
    }
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else { q = false; closed = true; } }
      else { if (ch === '\n' || (ch === '\r' && s[i + 1] !== '\n')) line++; cur += ch; }
    } else if (ch === '"' && !closed && cur.trim() === '') { open = { i, line, cur }; cur = ''; q = true; } // only at the start of a field: 5" pipe is plain text
    else if (ch === sep) endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      line++; endRow();
    } else cur += ch;
  }
  endRow();
  if (!lines.length) return { header: [], rows: [], problems };

  const header = lines[0].cells.map(headerKey);
  const rows = lines.slice(1).map(({ line: n, cells }) => {
    const values = {};
    header.forEach((h, i) => { if (h && !values[h]) values[h] = (cells[i] ?? '').trim(); }); // two columns with one name: the first filled one wins
    // More values than columns means a comma inside a value moved everything after it one column along.
    if (cells.slice(header.length).some((c) => c.trim() !== '')) problems.push({ line: n, problem: `more values than the header has columns (put "quotes" around a value that contains a ${sep === ',' ? 'comma' : sep === ';' ? 'semicolon' : 'tab'})` });
    return { line: n, values, problem: problems.find((p) => p.line === n)?.problem || null };
  });
  return { header: header.filter(Boolean), rows, problems };
}

export const parseCsv = (text) => parseCsvDetailed(text).rows.map((r) => r.values);
