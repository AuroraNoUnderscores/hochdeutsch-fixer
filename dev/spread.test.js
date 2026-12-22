// Unit tests for content.js's pure helpers (spread, splitAt, diff).
// Run with `node dev/spread.test.js`.
const { spread, splitAt, diff } = require('../content.js');

let fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok ? '' : `\n      want ${JSON.stringify(want)}\n      got  ${JSON.stringify(got)}`));
}

const mkRun = parts => ({
  nodes: parts.map((_, i) => i),
  origs: parts.map(([t]) => t),
  orig: parts.map(([t]) => t).join(''),
  depths: parts.map(([, d]) => d),
});

check('article + noun across link',
  spread(mkRun([['Die ', 0], ['Offerte', 1], [' gilt.', 0]]), 'Das Angebot gilt.'),
  ['Das ', 'Angebot', ' gilt.']);

check('merged preposition stays outside link',
  spread(mkRun([['in der ', 0], ['Offerte', 1]]), 'im Angebot'),
  ['im ', 'Angebot']);

check('space between two inline tags stays in outer text node when words merge',
  spread(mkRun([['in der', 1], [' ', 0], ['Offerte', 1]]), 'im Angebot'),
  ['im', ' ', 'Angebot']);

check('space originally inside first tag stays there when words merge',
  spread(mkRun([['in der ', 1], ['Offerte', 1]]), 'im Angebot'),
  ['im ', 'Angebot']);

check('space originally inside second tag stays there when words merge',
  spread(mkRun([['in der', 1], [' Offerte', 1]]), 'im Angebot'),
  ['im', ' Angebot']);

check('expanded preposition stays outside link',
  spread(mkRun([['im ', 0], ['Estrich', 1]]), 'auf dem Dachboden'),
  ['auf dem ', 'Dachboden']);

check('added particle goes into outer trailing node, not link',
  spread(mkRun([['Wir zügeln am Samstag ', 0], ['nach Bern', 1], [', weil es schön ist.', 0]]),
    'Wir ziehen am Samstag nach Bern um, weil es schön ist.'),
  ['Wir ziehen am Samstag ', 'nach Bern', ' um, weil es schön ist.']);

check('repeated phrase uses LCS rather than first match',
  spread(mkRun([['auf dem ', 0], ['Trottoir', 1], [' und auf dem ', 0], ['Perron', 1]]),
    'auf dem Bürgersteig und auf dem Bahnsteig'),
  ['auf dem ', 'Bürgersteig', ' und auf dem ', 'Bahnsteig']);

check('split Swiss number preserves split across inline tag',
  spread(mkRun([["1'", 0], ['250', 1]]), '1.250'),
  ['1.', '250']);

check('splitAt preserves shared prefix and suffix',
  [splitAt("1'250", '1.250', 2), splitAt('Strasse', 'Straße', 4)],
  [2, 4]);

check('diff finds local word change with offsets',
  diff('Die Offerte gilt.', 'Das Angebot gilt.'),
  [[0, 11, 'Die Offerte', 'Das Angebot']]);

// Many texts' ss/ß jobs packed into few for the model, and the answers handed back
{
  const E = globalThis.HD_ENGINE;
  const job = (text, offsets, spans) => ({ type: 'eszett', text, offsets, spans });
  const jobs = [job('Strasse', [4], [[0, 7]]), { texts: ['a', 'b'] }, job('Die Masse', [6], []), job('Strasse', [4], [[0, 7]]), job('x'.repeat(899), [5], [])];
  const { packed, unpack, eszett } = E.packJobs(jobs);
  // each answer says what it is for: the letter at the offset, the text of the span
  const picks = packed.map(j => (j.type === 'eszett' ? { ss: j.offsets.map(o => j.text.slice(o, o + 2)), names: j.spans.map(([a, b]) => j.text.slice(a, b)) } : 1));
  const got = E.unpackPicks(picks, unpack, new Array(jobs.length).fill(null));
  check('jobs packed: the same text once, the long one alone', [eszett, packed.length], [2, 3]);
  check('answers back where they belong', got, [{ ss: ['ss'], names: ['Strasse'] }, 1, { ss: ['ss'], names: [] }, { ss: ['ss'], names: ['Strasse'] }, { ss: ['xx'], names: [] }]);
}

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
