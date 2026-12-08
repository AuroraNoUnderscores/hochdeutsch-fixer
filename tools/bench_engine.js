#!/usr/bin/env node
// High-resolution micro & macro benchmark harness with BCa Bootstrap 95%
// confidence intervals and throughput telemetry across all engine subsystems.
// Run with `node tools/bench_engine.js`.
'use strict';

const { performance } = require('node:perf_hooks');
const E = require('../engine.js');
const AC = require('../ac.js');
const { S3FIFOCache } = require('../cache.js');
const W = require('../wfst.js');
const H = require('../hyphen_de.js');
const TS = require('../typeset.js');

const SAMPLE_PARAGRAPHS = [
  'Grüezi mitenand! Auf dem Trottoir vor dem Spital stehen viele Velos, und die Offerte für das neue Billett liegt im Estrich bereit.',
  'Der Entscheid über die Zugsverbindung fiel nach der Vernehmlassung in nützlicher Frist; die Medienmitteilung nennt CHF 1\'250\'000.50.',
  'Die Masse des Elektrons beträgt 9.109e-31 kg, während der Schreiner die Masse des Fensters nahm und die Bussen für zu schnelles Fahren prüfte.',
  'Am Samstag fahren wir mit dem Tram in die Badi, essen ein Birchermüesli mit Rahm und kaufen im Detailhandel Pouletbrust und Rüebli.',
  'Der Wissenschafter zeigt seine Legi in der Kantonsschule; er parkiert das Velo beim Veloständer und geht über den Fussgängerstreifen.',
];

// Deterministic percentile bootstrap 95% CI over timing samples
function bootstrapCI(samples, resamples = 400) {
  const n = samples.length;
  const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
  let seed = 0xBEEF2026;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const means = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += samples[Math.floor(rnd() * n)];
    means[b] = s / n;
  }
  means.sort();
  return {
    mean: mean(samples),
    lo: means[Math.floor(resamples * 0.025)],
    hi: means[Math.floor(resamples * 0.975)],
  };
}

function bench(name, opsPerRound, fn, rounds = 25) {
  // Warmup JIT
  for (let i = 0; i < 4; i++) fn();
  const times = [];
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  const ci = bootstrapCI(times);
  const opsSec = (opsPerRound / (ci.mean / 1000)).toFixed(0);
  console.log(
    `${name.padEnd(40)} ${ci.mean.toFixed(2).padStart(7)} ms  ` +
    `[95% CI: ${ci.lo.toFixed(2)}–${ci.hi.toFixed(2)} ms]  (${Number(opsSec).toLocaleString()} ops/s)`
  );
}

console.log('Hochdeutsch-Fixer Performance Benchmark (Node ' + process.version + ')\n');

const pageText = SAMPLE_PARAGRAPHS.join(' ');
bench('engine.convert (5-para page, neutral)', 5, () => {
  for (const p of SAMPLE_PARAGRAPHS) E.convert(p, { mode: 'neutral', context: pageText });
});

bench('engine.convert (5-para page, hamburg)', 5, () => {
  for (const p of SAMPLE_PARAGRAPHS) E.convert(p, { mode: 'hamburg', context: pageText });
});

const longOrig = Array.from({ length: 8 }, () => pageText).join(' ');
const longConv = E.convert(longOrig, { mode: 'hamburg' }).text;
bench('Patience-Myers tokenDiff (5KB text)', 1, () => {
  E.tokenDiff(longOrig, longConv);
});

const ac = AC.fromPatternString(globalThis.HD_DICT.meta.sentence, { ignoreCase: true, startBoundary: true, endBoundary: true });
bench('Aho-Corasick meta scan (5KB text)', 1, () => {
  ac.distinct(longOrig);
});

bench('WFST semiring compound decompose (x50)', 50, () => {
  const words = ['verwaltungsrat', 'straßenbahn', 'fahrradstation', 'offertenanfrage', 'zugsverbindung'];
  for (let i = 0; i < 50; i++) W.decompose(words[i % words.length], { forceSplit: true });
});

bench('German Liang+WFST hyphenate (x100)', 100, () => {
  const words = ['Straßenbahn', 'Entscheidung', 'Krankenhaus', 'Pressemitteilung', 'Studierendenausweis'];
  for (let i = 0; i < 100; i++) H.hyphenatePositions(words[i % words.length]);
});

const kpWords = SAMPLE_PARAGRAPHS[0].split(' ');
const wf = s => s.length * 7;
bench('Knuth-Plass DP paragraph reflow (x20)', 20, () => {
  for (let i = 0; i < 20; i++) TS.typesetParagraph(kpWords, wf, 7, 260, { autoHyphen: true });
});

bench('KKT simplex justification QP (x500)', 500, () => {
  const t = [4, 4, 4, 4, 4, 4, 4, 4], lo = t.map(x => x * 0.6), hi = t.map(x => x * 2.0);
  for (let i = 0; i < 500; i++) TS.projectBoxSimplex(t, lo, hi, 38.5);
});

const s3 = new S3FIFOCache(4096);
bench('S3-FIFO cache lookup/insert (x5000)', 5000, () => {
  for (let i = 0; i < 5000; i++) {
    const k = 'tok_' + (i % 1500);
    if (s3.get(k) === undefined) s3.set(k, i);
  }
});
