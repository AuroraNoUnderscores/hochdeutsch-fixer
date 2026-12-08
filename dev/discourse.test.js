// Unit tests for possessive anaphora transfer and exponential-kernel cue scoring (discourse.js).
const assert = require('node:assert/strict');
const DS = require('../discourse.js');
const E = require('../engine.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('possessiveMap transfers sein-* <-> ihr-* preserving inflectional ending', () => {
  assert.deepEqual(DS.possessiveMap('seine', 'm', 'f'), ['ihre']);
  assert.deepEqual(DS.possessiveMap('seinen', 'n', 'f'), ['ihren']);
  assert.deepEqual(DS.possessiveMap('ihr', 'f', 'n'), ['sein']);
  assert.deepEqual(DS.possessiveMap('ihres', 'f', 'm'), ['seines']);
  assert.deepEqual(DS.possessiveMap('seine', 'm', 'n'), []); // m -> n keeps sein
});

test('engine integrates possessive determiner transfer across gender-shifted nouns', () => {
  assert.equal(
    E.convert('Der Entscheid und seine Folgen waren klar.', { mode: 'neutral' }).text,
    'Die Entscheidung und ihre Folgen waren klar.',
  );
  assert.equal(
    E.convert('Das Billett verliert seinen Wert.', { mode: 'neutral' }).text,
    'Die Fahrkarte verliert ihren Wert.',
  );
  assert.equal(
    E.convert('Die Offerte verliert ihren Reiz.', { mode: 'neutral' }).text,
    'Das Angebot verliert seinen Reiz.',
  );
  // Polite capitalized "Ihre" mid-sentence must NEVER be rewritten!
  assert.equal(
    E.convert('Die Offerte übertrifft Ihre Erwartungen.', { mode: 'neutral' }).text,
    'Das Angebot übertrifft Ihre Erwartungen.',
  );
  // Unrelated noun in between blocks possessive transfer
  assert.equal(
    E.convert('Der Entscheid traf den Minister und seine Familie.', { mode: 'neutral' }).text,
    'Die Entscheidung traf den Minister und seine Familie.',
  );
  // Comma / clause boundary blocks possessive transfer into a separate clause
  assert.equal(
    E.convert('Der Entscheid war falsch, sein Chef war wütend.', { mode: 'neutral' }).text,
    'Die Entscheidung war falsch, sein Chef war wütend.',
  );
});

test('exponential kernel cue scorer handles both proximity and multi-cue dominance', () => {
  // Proximity wins in short mixed sentence ("Im Keller wurde ein neuer Estrich gegossen")
  const pro = /keller|dachboden|kisten/i;
  const contra = /gegossen|beton|zement|risse/i;
  const r1 = DS.kernelCueScore('Im Keller wurde ein neuer Estrich gegossen.', pro, contra, 'Estrich');
  assert.equal(r1.verdict, 0);

  // Multiple strong pro cues outweigh a distant lone contra cue
  const r2 = DS.kernelCueScore('Im Keller neben den Kisten und dem Dachboden im Estrich lag kein Beton.', pro, contra, 'Estrich');
  assert.equal(r2.verdict, 1);
});

console.log(`\n${passed} Discourse tests passed`);
