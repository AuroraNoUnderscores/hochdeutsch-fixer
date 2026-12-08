// Unit tests and Zipfian scan-resistance benchmarks for S3FIFOCache (cache.js).
const assert = require('node:assert/strict');
const { S3FIFOCache, RingDeque, fingerprint64 } = require('../cache.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok    ' + name);
}

test('RingDeque handles wrap-around and dynamic growth in O(1)', () => {
  const dq = new RingDeque(8);
  for (let i = 0; i < 1000; i++) {
    dq.push(i);
    if (i % 3 === 0) assert.equal(dq.shift(), Math.floor(i / 3));
  }
  const rest = [];
  while (dq.length) rest.push(dq.shift());
  assert.equal(rest.length, 666);
  assert.equal(rest[0], 334);
  assert.equal(rest[rest.length - 1], 999);
});

test('fingerprint64 has zero collisions across 20,000 distinct German-like keys', () => {
  const seen = new Set();
  for (let i = 0; i < 20000; i++) {
    const fp = fingerprint64(`Straße_${i}_Größe_Maßnahmen`);
    assert.ok(!seen.has(fp), `collision at ${i}`);
    seen.add(fp);
  }
});

test('S3-FIFO respects capacity strictly under heavy mixed load', () => {
  const cap = 100;
  const c = new S3FIFOCache(cap);
  for (let i = 0; i < 5000; i++) {
    c.set('k' + i, i);
    assert.ok(c.size <= cap, `size ${c.size} exceeded ${cap}`);
    if (i % 7 === 0) c.get('k' + (i % 20));
  }
});

test('S3-FIFO is scan-resistant: one-hit scan does not evict hot working set', () => {
  const cap = 200;
  const c = new S3FIFOCache(cap);
  // Warm up 80 hot tokens (each accessed 3x -> promoted to Main with freq)
  for (let i = 0; i < 80; i++) {
    c.set('hot_' + i, i);
    c.get('hot_' + i);
    c.get('hot_' + i);
  }
  // Force promotion from Small to Main with a tiny burst
  for (let i = 0; i < 30; i++) c.set('warm_' + i, i);
  for (let i = 0; i < 80; i++) c.get('hot_' + i);

  // Now run a massive one-hit scan of 2,000 unseen tokens (like scanning a long PDF)
  for (let i = 0; i < 2000; i++) c.set('scan_' + i, i);

  let survived = 0;
  for (let i = 0; i < 80; i++) if (c.peek('hot_' + i) !== undefined) survived++;
  assert.ok(survived >= 70, `expected >=70/80 hot items to survive scan, got ${survived}`);
});

test('S3-FIFO beats naive FIFO significantly on Zipfian workload with scans', () => {
  const cap = 256;
  const s3 = new S3FIFOCache(cap);
  const fifo = new Map();
  let fifoHits = 0;

  // Zipfian generator over 1000 tokens + 30% scan noise
  const N = 1000;
  const cdf = new Float64Array(N);
  let sum = 0;
  for (let i = 0; i < N; i++) sum += 1 / Math.pow(i + 1, 1.05);
  let acc = 0;
  for (let i = 0; i < N; i++) { acc += (1 / Math.pow(i + 1, 1.05)) / sum; cdf[i] = acc; }

  let seed = 0x12345678;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const pickZipf = () => {
    const u = rnd();
    let lo = 0, hi = N - 1;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    return 'z_' + lo;
  };

  for (let step = 0; step < 12000; step++) {
    const key = rnd() < 0.3 ? 'scan_' + step : pickZipf();
    if (s3.get(key) === undefined) s3.set(key, step);
    if (fifo.has(key)) fifoHits++;
    else {
      fifo.set(key, step);
      if (fifo.size > cap) fifo.delete(fifo.keys().next().value);
    }
  }
  const s3Rate = s3.stats().hitRate;
  const fifoRate = fifoHits / 12000;
  assert.ok(s3Rate > fifoRate + 0.05, `expected S3-FIFO (${(s3Rate*100).toFixed(1)}%) to beat FIFO (${(fifoRate*100).toFixed(1)}%) by >5pp`);
});

test('ghost queue promotes re-accessed evicted Small entries directly to Main', () => {
  const c = new S3FIFOCache(50);
  c.set('revisit', 1);
  // Push enough items through Small to evict 'revisit' into Ghost
  for (let i = 0; i < 20; i++) c.set('fill_' + i, i);
  assert.equal(c.peek('revisit'), undefined);
  c.set('revisit', 2);
  assert.equal(c.stats().ghostHits, 1);
  assert.equal(c.get('revisit'), 2);
});

test('GhostQueue delete + re-add preserves live fingerprint across subsequent evictions', () => {
  const { GhostQueue } = require('../cache.js');
  const g = new GhostQueue(3);
  g.add(1n);
  g.add(2n);
  g.delete(1n);
  g.add(3n);
  g.add(1n); // re-added as newest; should NOT be evicted when 4n arrives
  g.add(4n); // evicts oldest (2n)
  assert.equal(g.has(2n), false);
  assert.equal(g.has(1n), true);
  assert.equal(g.has(3n), true);
  assert.equal(g.has(4n), true);
});

console.log(`\n${passed} S3-FIFO cache tests passed`);
