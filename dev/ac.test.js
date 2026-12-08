// Unit and equivalence tests for the Aho-Corasick automaton (ac.js).
// Verifies exact parity with RegExp on D.phrases, D.meta.*, Unicode boundaries,
// overlapping leftmost-longest resolution, and incremental context joining.
const assert = require('node:assert/strict');
const AC = require('../ac.js');
require('../dictionary.js');
const D = globalThis.HD_DICT;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok    ' + name);
}

test('basic leftmost-longest non-overlapping replacement', () => {
  const ac = new AC.AhoCorasick([
    ['Grüezi', 'Guten Tag'],
    ['Grüezi mitenand', 'Hallo zusammen'],
    ['mitenand', 'zusammen'],
  ]);
  const r = ac.replace('Grüezi mitenand! Grüezi zusammen!');
  assert.equal(r.text, 'Hallo zusammen! Guten Tag zusammen!');
  assert.equal(r.count, 2);
});

test('Unicode word boundaries reject partial-word matches', () => {
  const ac = new AC.AhoCorasick([['Silbe', 'X']], { ignoreCase: true, startBoundary: true, endBoundary: true });
  assert.deepEqual([...ac.distinct('Silbernes Besteck und eine Silbe.')], ['silbe']);
  assert.deepEqual([...ac.distinct('ÜberSilbe und Silbeä')], []);
});

test('start-only boundary matches prefix compounds like Etymologie/etymologisch', () => {
  const ac = AC.fromPatternString(D.meta.strong, { ignoreCase: true, startBoundary: true, endBoundary: false });
  assert.ok(ac, 'D.meta.strong must compile to Aho-Corasick');
  assert.deepEqual([...ac.distinct('Die Etymologie und etymologisch erklärt')], ['etymologi']);
  assert.deepEqual([...ac.distinct('Ein scharfes Sehen beim Optiker')], []);
  assert.deepEqual([...ac.distinct('Das scharfes s im Deutschen')], ['scharfes s']);
});

test('exact equivalence with RegExp on D.meta strong/sentence/weak across 500 strings', () => {
  const specs = [
    ['strong', D.meta.strong, false, new RegExp('(?<!\\p{L})(?:' + D.meta.strong + ')', 'giu')],
    ['sentence', D.meta.sentence, true, new RegExp('(?<!\\p{L})(?:' + D.meta.sentence + ')(?!\\p{L})', 'giu')],
    ['weak', D.meta.weak, true, new RegExp('(?<!\\p{L})(?:' + D.meta.weak + ')(?!\\p{L})', 'giu')],
  ];
  const samples = [
    'Sowohl Mass (1) wie auch Masse (2) werden in der Mehrzahl zu Massen.',
    'Verantwortlich für diese Doppeldeutigkeit ist das Wort Massen.',
    'Das doppeldeutige Wort hat mehrere Bedeutungen und eine klare Aussprache.',
    'Silbernes Besteck, ein Buchstabe, zwei Buchstaben, gesprochene Sprache, gesprochenen Sprache.',
    'Ein scharfes Sehen hilft bei der Rechtschreibung und Orthographie.',
    'Im Bericht heisst es, dass der Dialekt und die Mundart wichtig sind.',
    'Scharfes s oder ss oder ß — im Duden steht die Schreibweise.',
    'Gleich lautend, gleich lautende, gleich lautenden, Mehrzahlform, Pluralform.',
    'Das Velo steht auf dem Trottoir beim Spital in Zürich.',
  ];
  // Deterministic pseudo-random combinations of fragments
  let seed = 0x5EED1234;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const words = ['Silbe', 'Silben', 'Silber', 'Wort', 'das Wort', 'Bedeutung', 'bedeutete',
    'scharfes s', 'scharfes Sehen', 'Rechtschreibung', 'Velo', 'ß oder ss', 'ss oder ß',
    'doppeldeutigkeit', 'doppeldeutig', 'Mehrzahl', 'Einzahl', 'Buchstabe', 'Buchstaben',
    'heisst es', 'heißt es', 'Dialekte', 'Ärger', 'Übung', 'Öl', 'Straße', 'Strasse', '.', ',', ' '];
  for (let i = 0; i < 490; i++) {
    const len = 3 + Math.floor(rnd() * 14);
    let s = '';
    for (let j = 0; j < len; j++) {
      const w = words[Math.floor(rnd() * words.length)];
      s += (j && rnd() < 0.85 ? ' ' : '') + (rnd() < 0.3 ? w.toUpperCase() : w);
    }
    samples.push(s);
  }
  for (const [label, expr, endB, re] of specs) {
    const ac = AC.fromPatternString(expr, { ignoreCase: true, startBoundary: true, endBoundary: endB });
    assert.ok(ac, `failed to compile ${label}`);
    for (const s of samples) {
      const got = [...ac.distinct(s)].sort();
      const exp = [...new Set((s.match(re) || []).map(m => m.toLowerCase()))].sort();
      assert.deepEqual(got, exp, `${label} mismatch on "${s}"`);
    }
  }
});

test('distinctJoined matches full-string scan across boundary splits', () => {
  const ac = AC.fromPatternString(D.meta.sentence, { ignoreCase: true, startBoundary: true, endBoundary: true });
  const ctx = 'In der Schweiz gibt es viele schöne Berge und am Ende steht das';
  const body1 = 'Wort Velo im Satz.';
  const body2 = 'andere Thema ohne Fachbegriff.';
  const body3 = 'Wort und die Mehrzahl.';
  for (const body of [body1, body2, body3]) {
    const joined = [...ac.distinctJoined(ctx, body)].sort();
    const direct = [...ac.distinct(ctx + ' ' + body)].sort();
    assert.deepEqual(joined, direct);
  }
  // A cached match straddling the tail window must not cause a cross-boundary match to be skipped
  const ac2 = new AC.AhoCorasick(['alpha beta', 'beta gamma'], { ignoreCase: true });
  const ctx2 = 'xxxxx alpha beta';
  assert.deepEqual([...ac2.distinctJoined(ctx2, 'gamma')].sort(), ['alpha beta', 'beta gamma']);
});

test('phrase automaton matches RegExp 1-for-1 across all dictionary phrases', () => {
  const pairs = [...(D.hamburg.phrases || []), ...D.phrases]
    .flatMap(line => { const [l, r] = line.split('>'); return l.split(',').map(k => [k, r]); })
    .sort((a, b) => b[0].length - a[0].length);
  const map = new Map();
  for (const [k, v] of pairs) if (!map.has(k)) map.set(k, v);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<!\\p{L})(?:${[...map.keys()].map(esc).join('|')})(?!\\p{L})`, 'gu');
  const ac = new AC.AhoCorasick([...map.entries()], { ignoreCase: false, startBoundary: true, endBoundary: true });

  const tests = [
    'Grüezi mitenand! Auf Wiedersehen und Ende Jahr sehen wir uns.',
    'Grüss Gott, Herr Meier! Grüss dich! Uf Wiederluege!',
    'Das stimmt nicht ganz, Ende Jahr oder Anfang Jahr, und en Guete!',
    'Kein Treffer hier: Gruessgott, Grüezimitenand.',
  ];
  for (const text of tests) {
    let reCount = 0;
    const exp = text.replace(re, m => { reCount++; return map.get(m); });
    const got = ac.replace(text);
    assert.equal(got.text, exp);
    assert.equal(got.count, reCount);
  }
});

console.log(`\n${passed} Aho-Corasick tests passed`);
