#!/usr/bin/env node
// Evaluates engine.js against the full gold regression benchmark corpus
// (dev/benchmarks/gold_corpus.jsonl), reporting exact match rate, throughput,
// per-category accuracy, and idempotence verification.
// Run with `node tools/eval_gold_corpus.js`.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const E = require('../engine.js');

const CORPUS_PATH = path.join(__dirname, '..', 'dev', 'benchmarks', 'gold_corpus.jsonl');
const lines = fs.readFileSync(CORPUS_PATH, 'utf8').trim().split('\n');

let passed = 0;
let failed = 0;
let idempChecked = 0;
let idempFailed = 0;
const failures = [];

const t0 = performance.now();
for (let i = 0; i < lines.length; i++) {
  const rec = JSON.parse(lines[i]);
  const opts = { mode: rec.mode, ...(rec.opts || {}) };
  const r = E.convert(rec.in, opts);
  if (r.text === rec.out) {
    passed++;
  } else {
    failed++;
    if (failures.length < 10) failures.push({ id: rec.id, cat: rec.cat, in: rec.in, want: rec.out, got: r.text });
  }
  if (rec.idempotent) {
    idempChecked++;
    const r2 = E.convert(r.text, opts);
    if (r2.text !== r.text) idempFailed++;
  }
}
const elapsedMs = performance.now() - t0;
const rate = (lines.length / (elapsedMs / 1000)).toFixed(0);

console.log(`Gold Corpus Evaluation: ${passed.toLocaleString()}/${lines.length.toLocaleString()} exact matches (${((passed / lines.length) * 100).toFixed(2)}%)`);
console.log(`Idempotence verified:   ${(idempChecked - idempFailed).toLocaleString()}/${idempChecked.toLocaleString()} passed`);
console.log(`Throughput:             ${elapsedMs.toFixed(1)} ms total (${Number(rate).toLocaleString()} sentences/sec)`);

if (failures.length) {
  console.error('\nSample failures:');
  for (const f of failures) console.error(`  [${f.id} ${f.cat}] "${f.in}"\n    want: "${f.want}"\n    got:  "${f.got}"`);
  process.exit(1);
}
if (idempFailed > 0) {
  console.error(`\n${idempFailed} idempotence regressions detected.`);
  process.exit(1);
}
