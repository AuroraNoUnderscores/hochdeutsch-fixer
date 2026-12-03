// Which glyphs pdfhooks.mjs replaces, on a made-up page of numbered questions
// with formulas: formula letters (𝑆 is two UTF-16 units), list labels "(a)" "(b)" that
// pdf.js joins with their text but the PDF draws on their own, and a "(b)"
// that occurs again further down. Run with `node dev/pdf/hooks.test.mjs`.
const listeners = {};
let answer = null;
globalThis.document = {
  documentElement: { hasAttribute: () => false },
  addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
  dispatchEvent: e => {
    if (e.type !== 'hdfx-pdf-req') return;
    const { id } = JSON.parse(e.detail);
    for (const fn of listeners['hdfx-pdf-res'] || []) fn({ detail: JSON.stringify({ id, data: answer }) });
  },
};
globalThis.MutationObserver = class { observe() {} };
globalThis.CustomEvent = class { constructor(type, o) { this.type = type; this.detail = o?.detail; } };
globalThis.OffscreenCanvas = class { getContext() { return { font: '', measureText: t => ({ width: t.length * 50 }) }; } };
const { prepare, canvas, textStream } = await import('../../pdfhooks.mjs');

let failures = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`));
};

// One page: its text items (as pdf.js reports them), the edits pdftext.js
// returned, and the runs of glyphs the PDF draws, in order.
async function page(index, items, edits, runs, fontName = 'f1') {
  answer = { edits, version: 1 };
  const pg = { _pageIndex: index, getTextContent: async () => ({ items: items.map(([str, eol, x = 0, width = 100]) => ({ str, hasEOL: !!eol, transform: [12, 0, 0, 12, x, 0], width, height: 12, fontName: 'f1' })), styles: {} }), view: [0, 0, 600, 800] };
  await prepare(pg);
  const hook = canvas(pg, { fnArray: [], argsArray: [] });
  const gfx = { current: { font: { loadedName: fontName, name: 'Test' }, fontSize: 12, fontMatrix: [0.001], charSpacing: 0, wordSpacing: 0 } };
  const glyph = ch => (ch === ' ' ? -250 : { unicode: ch, fontChar: ch, width: 500, isSpace: false, isInFont: true });
  return runs.map(run => {
    const r = hook(gfx, [...run].map(glyph));
    return r ? r.glyphs.map(g => (typeof g === 'number' ? (g < -100 ? ' ' : '') : g.unicode)).join('') : null;
  });
}

const sheet = [
  ['(a) Notieren Sie die Grösse'], [' '], ['F'], ['𝑆'], ['für jeden Fall.', true],
  ['(b) Vergleichen Sie den Wert'], [' '], ['|'], ['F'], ['𝑆'], ['|'], ['mit der Ta-', true],
  ['(c) Welcher Wert ist am grössten?', true],
  ['(a) Wo steht das Velo am Morgen?', true, 80, 300],
  ['(b) Wie alt ist das Velo?', true, 80, 200],
];
const line = (i, t) => ({ i, s: 0, e: sheet[i][0].length, t, of: i, line: { justify: false, width: sheet[i][3], cap: 440 } });
const runs = ['(a)', ' Notieren Sie die Grösse', ' F', '𝑆', 'für jeden Fall.',
  '(b)', ' Vergleichen Sie den Wert', ' |', 'F', '𝑆', '|', ' mit der Ta-',
  '(c)', ' Welcher Wert ist am grössten?',
  '(a)', ' Wo steht das Velo am Morgen?',
  '(b)', ' Wie alt ist das Velo?'];
const drawn = await page(0, sheet, [
  { i: 12, s: sheet[12][0].indexOf('grössten'), e: sheet[12][0].indexOf('grössten') + 8, t: 'größten' },
  line(13, '(a) Wo steht das Fahrrad am Morgen?'),
  line(14, '(b) Wie alt ist das Fahrrad?'),
], runs);

check('formula letters and labels above are drawn as they are', drawn.slice(0, 12), Array(12).fill(null));
check('a word changed in place', drawn.slice(12, 14), [null, ' Welcher Wert ist am größten?']);
check('a reflowed line keeps its label and is set in the run after it', drawn.slice(14),
  [null, ' Wo steht das Fahrrad am Morgen?', null, ' Wie alt ist das Fahrrad?']);

// A line drawn in one run is replaced whole, as before.
const one = await page(1, [['Mit dem Velo zur Arbeit.', true, 72, 130]], [{ i: 0, s: 0, e: 24, t: 'Mit dem Fahrrad zur Arbeit.', of: 0, line: { justify: false, width: 130, cap: 450 } }], ['Mit dem Velo zur Arbeit.']);
check('a line in one run', one, ['Mit dem Fahrrad zur Arbeit.']);

// A word changed in place that grows at the end of its line: the text layer
// gets the item as wide as it was drawn, so its highlight lies on the word.
{
  answer = { edits: [{ i: 0, s: 9, e: 13, t: 'Fahrrad', lineLast: 0, room: 100 }], version: 1 };
  const items = [{ str: 'Er fährt Velo', hasEOL: true, transform: [12, 0, 0, 12, 72, 0], width: 72, height: 12, fontName: 'f1' }];
  const pg = { _pageIndex: 2, view: [0, 0, 600, 800], getTextContent: async () => ({ items, styles: {} }),
    streamTextContent: () => new ReadableStream({ start(c) { c.enqueue({ items: items.map(it => ({ ...it })), styles: {} }); c.close(); } }) };
  await prepare(pg);
  const hook = canvas(pg, { fnArray: [], argsArray: [] });
  const gfx = { current: { font: { loadedName: 'f1', name: 'Test' }, fontSize: 12, fontMatrix: [0.001], charSpacing: 0, wordSpacing: 0 } };
  const glyph = ch => (ch === ' ' ? -250 : { unicode: ch, fontChar: ch, width: 500, isSpace: false, isInFont: true });
  hook(gfx, [...'Er fährt Velo'].map(glyph));
  const reader = textStream(pg, { disableNormalization: true }).getReader();
  const { value } = await reader.read();
  check('a grown word: the text layer item as wide as drawn', value.items.map(it => [it.str, Math.round(it.width), it.transform[4]]), [['Er fährt Fahrrad', 90, 72]]);
}

// A letter the font lacks, from the installed font, measured in the font's own
// units: 1000 per em here, 500 for a font whose fontMatrix is 0.002.
{
  answer = { edits: [{ i: 0, s: 0, e: 4, t: 'Maß' }], version: 1 };
  for (const [idx, fm, want] of [[3, 0.001, 500], [4, 0.002, 250]]) {
    const pg = { _pageIndex: idx, view: [0, 0, 600, 800], getTextContent: async () => ({ items: [{ str: 'Mass', transform: [12, 0, 0, 12, 0, 0], width: 24, height: 12, fontName: 'f' + idx }], styles: {} }) };
    await prepare(pg);
    const font = { loadedName: 'f' + idx, name: 'Test', fontMatrix: [fm] };
    const gfx = { current: { font, fontSize: 12, fontMatrix: [fm], charSpacing: 0, wordSpacing: 0 } };
    const r = canvas(pg, { fnArray: [], argsArray: [] })(gfx, [...'Mass'].map(ch => ({ unicode: ch, fontChar: ch, width: 0.5 / fm, isSpace: false, isInFont: true })));
    check(`ß from the installed font, fontMatrix ${fm}`, r.glyphs.find(g => g.unicode === 'ß')?.width, want);
  }
}

// LaTeX draws "ü" as "¨" in a run of its own, then "u" ("Die f" "¨" "ur …"), and
// pdf.js joins them into items that end in the accent. A reset line is kept run
// by run as long as it reads as before, its accents included, and set from where
// it changes, also in the runs of its later items; a "ü" the font lacks is its
// own "¨" over its own "u".
{
  const items = [['Die f¨', false, 72, 30], ['ur das Velo', true, 100, 60]];
  const runs = ['Die f', '¨', 'ur das Velo'];
  const drawn = await page(5, items, [
    { i: 0, s: 0, e: 6, t: 'Die für das Fahrrad', of: 0, line: { justify: false, width: 90, cap: 400 } },
    { i: 1, s: 0, e: 11, t: '', of: 0 },
  ], runs);
  check('runs reading as before stay, the rest is set where it changes', drawn, [null, null, 'ur das Fahrrad']);
  const answer2 = await page(6, [['Die Gr¨', false, 72, 30], ['osse', true, 100, 20]], [
    { i: 0, s: 0, e: 7, t: 'Die Größe', of: 0, line: { justify: false, width: 50, cap: 400 } }, { i: 1, s: 0, e: 4, t: '', of: 0 }], ['Die Gr', '¨', 'osse']);
  check('a letter after a kept accent is its bare letter', answer2, [null, null, 'oße']);
  const one = await page(7, [['Er f¨ahrt Velo', true, 72, 80]], [{ i: 0, s: 0, e: 14, t: 'Er fährt Fahrrad', of: 0, line: { justify: false, width: 80, cap: 400 } }], ['Er f¨ahrt Velo'], 'latex');
  check('a letter the font lacks: its accent over its letter', one, ['Er f¨ahrt Fahrrad']);
}

// A line the PDF draws word by word, which pdf.js reports as one item, on a
// full line (no room at its end): a longer word is not squeezed out of shape
// (at most to MIN_SCALE, 0.85), the words after it move on, and their gaps
// take some of it back.
{
  answer = { edits: [{ i: 0, s: 8, e: 12, t: 'Fahrrad', lineLast: 0, room: 0 }], version: 1 };
  const str = 'Mit dem Velo zur Arbeit und dann nach Hause.';
  const items = [{ str, hasEOL: true, transform: [12, 0, 0, 12, 72, 0], width: 252, height: 12, fontName: 'f1' }];
  const pg = { _pageIndex: 8, view: [0, 0, 600, 800], getTextContent: async () => ({ items, styles: {} }) };
  await prepare(pg);
  const hook = canvas(pg, { fnArray: [], argsArray: [] });
  const gfx = { current: { font: { loadedName: 'words', name: 'Test' }, fontSize: 12, fontMatrix: [0.001], charSpacing: 0, wordSpacing: 0 } };
  const glyph = ch => ({ unicode: ch, fontChar: ch, width: 500, isSpace: false, isInFont: true });
  const out = str.split(' ').map(w => hook(gfx, [...w].map(glyph)));
  const velo = out[2], after = out.slice(3);
  check('the longer word keeps its shape', velo && velo.scale >= 0.85, true);
  check('the words after it move on', after.every(r => r && typeof r.glyphs[0] === 'number' && r.glyphs[0] < 0), true);
  const moves = after.map(r => -(typeof r?.glyphs[0] === 'number' ? r.glyphs[0] : 0));
  check('and take some of it back in their gaps, the last the least', moves.every((m, k) => !k || m <= moves[k - 1]) && moves[moves.length - 1] < moves[0], true);
}

// Computer Modern sets "ö" as "¨" placed over the "o", then the "o" where the
// accent began: the accent takes no room in its line. Its run dropping (its
// accent goes into the new "ö") must not pull the rest of the line over the
// letters before it ("Messgrößen" read "Messgößen", "Ortskoordinaten" ran
// into the "x" set apart from it).
{
  const drawn = await page(9, [['die Messgr¨', false, 72, 60], ['ossen und', false, 126, 45], ['x', true, 175, 6]], [
    { i: 0, s: 4, e: 11, t: 'Messgr', lineLast: 2, room: 0 },
    { i: 1, s: 0, e: 5, t: 'össen', lineLast: 2, room: 0 },
  ], ['die Messgr', '¨', 'ossen und', 'x'], 'cm');
  check('an accent on its own takes no room: nothing after it moves', drawn[3], null);
}

// A run the PDF draws on from where the one before ended (no Td between them):
// pdfTeX does after a colour change, so a link's "2.7" in "Gemäss Gleichung
// (2.7)" goes on from the "(" before it. "Gemäß" is narrower, so the "(" ends
// further left, and the "2.7" starting there must not be moved left once more
// (it lay over the brackets): it starts where it would if the PDF had placed it.
{
  const str = 'Gemäss Gleichung (2.7) sind';
  answer = { edits: [{ i: 0, s: 0, e: 6, t: 'Gemäß', lineLast: 0, room: 0 }], version: 1 };
  const items = [{ str, hasEOL: true, transform: [12, 0, 0, 12, 0, 0], width: str.length * 6, height: 12, fontName: 'f1' }];
  const glyph = ch => (ch === ' ' ? { unicode: ' ', fontChar: ' ', width: 500, isSpace: true, isInFont: true } : { unicode: ch, fontChar: ch, width: 500, isSpace: false, isInFont: true });
  const parts = ['Gemäss Gleichung (', '2.7', ') sind'];
  // where each run's first letter is drawn, the runs placed by the PDF or going on from the one before
  const starts = async (index, goOn) => {
    const pg = { _pageIndex: index, view: [0, 0, 600, 800], getTextContent: async () => ({ items, styles: {} }) };
    await prepare(pg);
    const hook = canvas(pg, { fnArray: [], argsArray: [] });
    const cur = { font: { loadedName: 'link' + index, name: 'Test' }, fontSize: 12, fontMatrix: [0.001], charSpacing: 0, wordSpacing: 0, textHScale: 1, fontDirection: 1, x: 0, y: 0 };
    const adv = g => (typeof g === 'number' ? -g * 12 / 1000 : g.width * 0.012);
    let at = 0;
    return parts.map(part => {
      if (!goOn) cur.x = at;
      at += part.length * 6;
      const list = [...part].map(glyph);
      const r = hook({ current: cur }, list);
      const gl = r ? r.glyphs : list, scl = r ? r.scale : 1;
      let lead = 0;
      for (const g of gl) { if (typeof g !== 'number' && !g.isSpace) break; lead += adv(g); }
      const x = cur.x + lead * scl;
      cur.x += gl.reduce((w, g) => w + adv(g), 0) * scl;
      return Math.round(x * 100) / 100;
    });
  };
  const placed = await starts(10, false), goingOn = await starts(11, true);
  check('a run going on from the one before: the link where it would be placed', goingOn, placed);
}

// Explicit moveText (Td) after a dropped OT1 accent must NOT inherit the
// accent's negative drift: pdfTeX advances x across "Messgr", drops "¨" at x,
// then emits `60 0 Td` (`lineX` becomes 60, `x` is 60) to place "ossen" right
// after "Messgr". Treating `x === last.x` as an unpositioned continuation
// shoved "ößen" left on top of "Messgr".
{
  answer = {
    edits: [
      { i: 0, s: 4, e: 11, t: 'Messgr', lineLast: 1, room: 100 },
      { i: 1, s: 0, e: 5, t: 'ößen', lineLast: 1, room: 100 },
    ],
    version: 1,
  };
  const items = [
    { str: 'die Messgr¨', hasEOL: false, transform: [12, 0, 0, 12, 0, 0], width: 66, height: 12, fontName: 'f1' },
    { str: 'ossen', hasEOL: true, transform: [12, 0, 0, 12, 60, 0], width: 30, height: 12, fontName: 'f1' },
  ];
  const pg = { _pageIndex: 12, view: [0, 0, 600, 800], getTextContent: async () => ({ items, styles: {} }) };
  await prepare(pg);
  const glyph = ch => ({ unicode: ch, fontChar: ch, width: 500, isSpace: ch === ' ', isInFont: true });
  const r1 = [...'die Messgr'].map(glyph);
  const r2 = [...'¨'].map(glyph);
  const r3 = [...'ossen'].map(glyph);
  // 44 = showText, 40 = moveText (Td)
  const ops = { fnArray: [44, 44, 40, 44], argsArray: [[r1], [r2], [60, 0], [r3]] };
  const hook = canvas(pg, ops);
  const cur = {
    font: { loadedName: 'td12', name: 'Test' }, fontSize: 12, fontMatrix: [0.001],
    charSpacing: 0, wordSpacing: 0, textHScale: 1, fontDirection: 1,
    x: 0, y: 0, lineX: 0, lineY: 0, textMatrix: [1, 0, 0, 1, 0, 0],
  };
  const adv = g => (typeof g === 'number' ? -g * 12 / 1000 : g.width * 0.012);
  const runStep = list => {
    const out = hook({ current: cur }, list);
    const gl = out ? out.glyphs : list;
    const scl = out ? out.scale : 1;
    let lead = 0;
    for (const g of gl) { if (typeof g !== 'number') break; lead += adv(g); }
    const startX = cur.x + lead * scl;
    cur.x += gl.reduce((w, g) => w + adv(g), 0) * scl;
    return Math.round(startX * 100) / 100;
  };
  const x1 = runStep(r1);
  runStep(r2);                        // dropped accent ("¨" -> [])
  cur.x = cur.lineX += 60;            // 60 0 Td
  const x3 = runStep(r3);
  check('explicit Td after a dropped accent keeps "ößen" at its Td position', [x1, x3], [0, 60]);
}

// On a justified line where "Messgrössen" shrinks to "Messgrößen", the gap
// BEFORE each subsequent word absorbs its share BEFORE shifting that word,
// and tiny math italic corrections (like 0.5 pt between `y` and `)`) are not
// widened as word spaces — keeping `y)` together and flush with the right edge.
{
  answer = { edits: [{ i: 0, s: 0, e: 11, t: 'Messgrößen', lineLast: 4, room: 0 }], version: 1 };
  const items = [
    { str: 'Messgrössen', hasEOL: false, transform: [12, 0, 0, 12, 0, 0], width: 66, height: 12, fontName: 'f1' },
    { str: 'x', hasEOL: false, transform: [12, 0, 0, 12, 70, 0], width: 6, height: 12, fontName: 'f2' },
    { str: 'und', hasEOL: false, transform: [12, 0, 0, 12, 80, 0], width: 18, height: 12, fontName: 'f1' },
    { str: 'y', hasEOL: false, transform: [12, 0, 0, 12, 102, 0], width: 6, height: 12, fontName: 'f2' },
    { str: ')', hasEOL: true, transform: [12, 0, 0, 12, 108.5, 0], width: 6, height: 12, fontName: 'f1' },
  ];
  const pg = { _pageIndex: 13, view: [0, 0, 600, 800], getTextContent: async () => ({ items, styles: {} }) };
  await prepare(pg);
  const hook = canvas(pg, { fnArray: [], argsArray: [] });
  const glyph = ch => ({ unicode: ch, fontChar: ch, width: 500, isSpace: false, isInFont: true });
  const adv = g => (typeof g === 'number' ? -g * 12 / 1000 : g.width * 0.012);
  const xs = items.map(it => {
    const cur = {
      font: { loadedName: it.fontName + '_13', name: 'Test' }, fontSize: 12, fontMatrix: [0.001],
      charSpacing: 0, wordSpacing: 0, textHScale: 1, fontDirection: 1,
      x: it.transform[4], y: 0, lineX: it.transform[4], lineY: 0,
    };
    const list = [...it.str].map(glyph);
    const out = hook({ current: cur }, list);
    const gl = out ? out.glyphs : list;
    let lead = 0;
    for (const g of gl) { if (typeof g !== 'number') break; lead += adv(g); }
    return Math.round((cur.x + lead) * 100) / 100;
  });
  // Shrinkage is -6 pt shared evenly across the 3 word spaces (+2 pt each):
  // x: 70 - 4 = 66; und: 80 - 2 = 78; y: 102 - 0 = 102; ): 108.5 - 0 = 108.5 (0.5 pt italic correction preserved!).
  check('justified shrinkage widens word spaces before each word and keeps math italic correction y) intact',
    xs, [0, 66, 78, 102, 108.5]);
}

// Zero-width overlay glyphs like `\not` ('̸', width 0) in `\neq` ('̸' + '=')
// must move by the exact same offset as '=' when an earlier word changes width.
{
  answer = { edits: [{ i: 0, s: 0, e: 7, t: 'Größen', lineLast: 2, room: 100 }], version: 1 };
  const items = [
    { str: 'Grössen', hasEOL: false, transform: [12, 0, 0, 12, 0, 0], width: 42, height: 12, fontName: 'f1' },
    { str: '\u0338', hasEOL: false, transform: [12, 0, 0, 12, 48, 0], width: 0, height: 12, fontName: 'f2' },
    { str: '= 0', hasEOL: true, transform: [12, 0, 0, 12, 48, 0], width: 18, height: 12, fontName: 'f1' },
  ];
  const pg = { _pageIndex: 14, view: [0, 0, 600, 800], getTextContent: async () => ({ items, styles: {} }) };
  await prepare(pg);
  const hook = canvas(pg, { fnArray: [], argsArray: [] });
  const adv = g => (typeof g === 'number' ? -g * 12 / 1000 : g.width * 0.012);
  const drawAt = (str, w, x, fn) => {
    const cur = {
      font: { loadedName: fn, name: 'Test' }, fontSize: 12, fontMatrix: [0.001],
      charSpacing: 0, wordSpacing: 0, textHScale: 1, fontDirection: 1,
      x, y: 0, lineX: x, lineY: 0,
    };
    const list = [...str].map(ch => ({ unicode: ch, fontChar: ch, width: w, isSpace: ch === ' ', isInFont: true }));
    const out = hook({ current: cur }, list);
    const gl = out ? out.glyphs : list;
    let lead = 0;
    for (const g of gl) { if (typeof g !== 'number') break; lead += adv(g); }
    return Math.round((x + lead) * 100) / 100;
  };
  drawAt('Grössen', 500, 0, 'f1_14');
  const slashX = drawAt('\u0338', 0, 48, 'f2_14');
  const eqX = drawAt('= 0', 500, 48, 'f1_14');
  check('zero-width \\not overlay stays superimposed on "=" in \\neq', slashX === eqX && slashX === 42, true);
}

// Cross-font math accents (`\hat O`: 'ˆ' in roman f1 + 'O' in math-italic f2)
// must NOT be composed into 'Ô' in the text layer, while same-font OT1 umlauts
// ('f¨' + 'ur' in f1) still compose into 'f' + 'ür'.
{
  answer = { edits: [{ i: 3, s: 3, e: 7, t: 'Fahrrad' }], version: 1 };
  const items = [
    { str: 'ˆ', hasEOL: false, transform: [12, 0, 0, 12, 10, 703], width: 5, height: 12, fontName: 'f1' },
    { str: 'O,', hasEOL: false, transform: [12, 0, 0, 12, 10, 700], width: 12, height: 12, fontName: 'f2' },
    { str: ' f¨', hasEOL: false, transform: [12, 0, 0, 12, 25, 700], width: 12, height: 12, fontName: 'f1' },
    { str: 'ur Velo', hasEOL: true, transform: [12, 0, 0, 12, 35, 700], width: 42, height: 12, fontName: 'f1' },
  ];
  const pg = {
    _pageIndex: 15,
    view: [0, 0, 600, 800],
    getTextContent: async () => ({ items, styles: {} }),
    streamTextContent: () => new ReadableStream({ start(c) { c.enqueue({ items: items.map(it => ({ ...it })), styles: {} }); c.close(); } }),
  };
  await prepare(pg);
  const reader = textStream(pg, { disableNormalization: true }).getReader();
  const { value } = await reader.read();
  check('text layer keeps cross-font math \\hat O apart while composing same-font f¨ur',
    value.items.map(it => it.str), ['ˆ', 'O,', ' f', 'ür Fahrrad']);
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
