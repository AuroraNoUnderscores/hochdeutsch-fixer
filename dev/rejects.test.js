// Unit tests for adaptive per-host rejection generalization (engine.js).
const assert = require('node:assert/strict');
const E = require('../engine.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('single rejection reverts only its exact context', () => {
  const r1 = { from: 'Velo', before: 'Das neue ', after: ' steht hier.', to: 'Fahrrad', host: 'veloclub.ch' };
  const s1 = E.convert('Das neue Velo steht hier.', { mode: 'neutral', rejects: [r1], host: 'veloclub.ch' }).text;
  const s2 = E.convert('Ein altes Velo fährt dort.', { mode: 'neutral', rejects: [r1], host: 'veloclub.ch' }).text;
  assert.equal(s1, 'Das neue Velo steht hier.');
  assert.equal(s2, 'Ein altes Fahrrad fährt dort.');
});

test('two rejections of the same word on one host generalize to a per-host rule', () => {
  const rejects = [
    { from: 'Velo', before: 'Das neue ', after: ' steht hier.', to: 'Fahrrad', host: 'veloclub.ch' },
    { from: 'Velo', before: 'Mein rotes ', after: ' ist schnell.', to: 'Fahrrad', host: 'veloclub.ch' },
  ];
  // Third completely different sentence on the same host stays untouched!
  const sameHost = E.convert('Ein anderes Velo parkiert vor dem Haus.', { mode: 'neutral', rejects, host: 'veloclub.ch' }).text;
  assert.equal(sameHost, 'Ein anderes Velo parkt vor dem Haus.');
  // Different host is unaffected!
  const otherHost = E.convert('Ein anderes Velo parkiert vor dem Haus.', { mode: 'neutral', rejects, host: 'sbb.ch' }).text;
  assert.equal(otherHost, 'Ein anderes Fahrrad parkt vor dem Haus.');
});

console.log(`\n${passed} Adaptive rejection tests passed`);
