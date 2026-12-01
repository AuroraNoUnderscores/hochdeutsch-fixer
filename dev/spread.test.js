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

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
