// Unit tests for the unified morphosyntactic ss/ß homograph disambiguator.
const assert = require('node:assert/strict');
const E = require('../engine.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('Masse vs Maße settles physics/singular-feminine and keeps neuter dative idioms open for model', () => {
  assert.equal(E.convert('Die Masse beträgt 5 kg.', { mode: 'neutral' }).text, 'Die Masse beträgt 5 kg.');
  assert.equal(E.convert('Ein Teilchen der Masse m bewegt sich.', { mode: 'neutral' }).text, 'Ein Teilchen der Masse m bewegt sich.');
  assert.equal(E.convert('Die Masse des Elektrons ist klein.', { mode: 'neutral' }).text, 'Die Masse des Elektrons ist klein.');
  const rIdiom = E.convert('Das gilt in hohem Masse für alle.', { mode: 'neutral' });
  const pIdiom = rIdiom.pieces.find(p => typeof p === 'object' && p.word === 'Masse');
  assert.equal(!!pIdiom?.fixed, false, 'neuter dative "in hohem Masse" must stay open for neural Maße');
  assert.equal(E.convert('Sie ist über die Massen erfolgreich.', { mode: 'neutral' }).text, 'Sie ist über die Maßen erfolgreich.');
  assert.equal(E.convert('Die Kontrolle über die Massen ist schwierig.', { mode: 'neutral' }).text, 'Die Kontrolle über die Massen ist schwierig.');
  assert.equal(E.convert('Er herrscht über die Massen.', { mode: 'neutral' }).text, 'Er herrscht über die Massen.');
});

test('Busse vs Buße settles unambiguous feminine singular determiners without model', () => {
  assert.equal(E.convert('Er bekam eine Busse.', { mode: 'neutral' }).text, 'Er bekam eine Buße.');
  assert.equal(E.convert('Mit einer Busse muss gerechnet werden.', { mode: 'neutral' }).text, 'Mit einer Buße muss gerechnet werden.');
  // Ambiguous plural/singular "Die Busse war hoch." still defers to model in rules-only mode
  assert.equal(E.convert('Die Busse war hoch.', { mode: 'neutral' }).text, 'Die Busse war hoch.');
  assert.equal(E.convert('Viele Busse fahren zum Bahnhof.', { mode: 'neutral' }).text, 'Viele Busse fahren zum Bahnhof.');
});

test('Floss/Floß, Schoss/Schoß, and Russe stay morphosyntactically exact', () => {
  assert.equal(E.convert('Das Floss treibt auf dem See.', { mode: 'neutral' }).text, 'Das Floß treibt auf dem See.');
  assert.equal(E.convert('Das Kind sass auf dem Schoss.', { mode: 'neutral' }).text, 'Das Kind saß auf dem Schoß.');
  assert.equal(E.convert('Der Russe wohnt in Zürich.', { mode: 'neutral' }).text, 'Der Russe wohnt in Zürich.');
});

console.log(`\n${passed} Homograph disambiguator tests passed`);
