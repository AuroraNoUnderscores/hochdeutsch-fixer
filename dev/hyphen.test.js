// Unit tests for German Liang + lexicon morphological hyphenation (hyphen_de.js).
const assert = require('node:assert/strict');
require('../lang_data.js');
require('../lang.js');
const H = require('../hyphen_de.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('LiangTrie evaluates odd=allow / even=forbid priority overlays accurately', () => {
  const trie = new H.LiangTrie(['.ab1', 'b2c', '1c2h', '2ch', 's2c2h']);
  // "ab" + "c" -> level at 2 is max(1, 2) = 2 (even -> forbidden)
  assert.deepEqual(trie.positions('abcde', 1, 1), []);
  // Custom allow pattern
  const trie2 = new H.LiangTrie(['a1b', 'b1c', 'c2d']);
  assert.deepEqual(trie2.positions('abcd', 1, 1), [1, 2]);
});

test('Core Swiss-to-German replacements hyphenate at exact morphological & syllabic breaks', () => {
  assert.equal(H.hyphenate('Fahrrad', '-'), 'Fahr-rad');
  assert.equal(H.hyphenate('Straßenbahn', '-'), 'Stra-ßen-bahn');
  assert.equal(H.hyphenate('Krankenhaus', '-'), 'Kran-ken-haus');
  assert.equal(H.hyphenate('Entscheidung', '-'), 'Ent-schei-dung');
  assert.equal(H.hyphenate('Bürgersteig', '-'), 'Bür-ger-steig');
  assert.equal(H.hyphenate('Fahrkarte', '-'), 'Fahr-kar-te');
  assert.equal(H.hyphenate('Angebot', '-'), 'An-ge-bot');
  assert.equal(H.hyphenate('Maßnahme', '-'), 'Maß-nah-me');
});

test('Indivisible digraphs (ch, sch, ck) and diphthongs are never torn apart', () => {
  assert.equal(H.hyphenate('machen', '-'), 'ma-chen');
  assert.equal(H.hyphenate('waschen', '-'), 'wa-schen');
  assert.equal(H.hyphenate('Zucker', '-'), 'Zu-cker');
  assert.equal(H.hyphenate('ausschließlich', '-'), 'aus-schließ-lich');
});

test('Morphological boundaries get lower penalty than generic syllable breaks', () => {
  const pts = H.hyphenateDetailed('Straßenbahn');
  const morphPt = pts.find(p => p.at === 7); // Straßen|bahn
  const sylPt = pts.find(p => p.at === 4);   // Stra|ßen
  assert.ok(morphPt && morphPt.kind === 'morph');
  assert.ok(sylPt && sylPt.kind === 'syllable');
  assert.ok(morphPt.penalty < sylPt.penalty);
});

test('Short words and punctuation preserve lefthyphenmin/righthyphenmin=2', () => {
  assert.deepEqual(H.hyphenatePositions('Haus'), []);
  assert.deepEqual(H.hyphenatePositions('und'), []);
  assert.equal(H.hyphenate('„Fahrrad,“', '-'), '„Fahr-rad,“');
});

console.log(`\n${passed} German hyphenation tests passed`);
