// Unit tests for Patience-anchored Myers O(ND) tokenDiff in engine.js.
const assert = require('node:assert/strict');
const E = require('../engine.js');

function reconstruct(a, hunks) {
  let out = '', pos = 0;
  for (const h of hunks) {
    assert.ok(h.origStart >= pos, `overlapping hunk at ${h.origStart} < ${pos}`);
    out += a.slice(pos, h.origStart) + h.rawTo;
    pos = h.origEnd;
  }
  return out + a.slice(pos);
}

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('round-trip reconstruction on complex Swiss sentences', () => {
  const inputs = [
    'In der Offerte stand das Velo auf dem Trottoir beim Spital.',
    'Wir zügeln nächste Woche nach Bern und parkieren das Velo vor dem Haus.',
    'Das kostet 1\'250\'000 Franken bzw. CHF 12.50 auf dem Perron.',
    'Der Entscheid, der gestern fiel, war knapp. Er führte zu grossen Massnahmen.',
  ];
  for (const s of inputs) {
    const conv = E.convert(s, { mode: 'hamburg' }).text;
    const hunks = E.tokenDiff(s, conv);
    assert.equal(reconstruct(s, hunks), conv);
    for (const h of hunks) {
      assert.equal(conv.slice(h.convStart, h.convEnd), h.to);
    }
  }
});

test('long heavily-edited paragraph (>60 edits) stays minimal and exact', () => {
  const partsA = [], partsB = [];
  for (let i = 0; i < 80; i++) {
    partsA.push(`Wort${i}`, i % 2 === 0 ? 'Velo' : 'Spital');
    partsB.push(`Wort${i}`, i % 2 === 0 ? 'Fahrrad' : 'Krankenhaus');
  }
  const a = partsA.join(' '), b = partsB.join(' ');
  const hunks = E.tokenDiff(a, b);
  assert.equal(hunks.length, 80, `expected 80 local hunks, got ${hunks.length}`);
  assert.equal(reconstruct(a, hunks), b);
});

test('separable particle insertion attaches cleanly to preceding word', () => {
  const hunks = E.tokenDiff('Wir zügeln nach Bern.', 'Wir ziehen nach Bern um.');
  assert.equal(reconstruct('Wir zügeln nach Bern.', hunks), 'Wir ziehen nach Bern um.');
  assert.ok(hunks.some(h => h.from === 'Bern' && h.to === 'Bern um'));
});

test('identical texts produce zero hunks', () => {
  assert.deepEqual(E.tokenDiff('Kein Unterschied hier.', 'Kein Unterschied hier.'), []);
});

console.log(`\n${passed} Myers/Patience tokenDiff tests passed`);
