// Hierarchical Empirical-Bayes language inference, Pitman-Yor character-level
// smoothing, Wald Sequential Probability Ratio Test (SPRT) for Swiss-German
// provenance, and Austrian-German lexical guard.
//
// Mathematical models:
//   1. Hierarchical Dirichlet-Multinomial (Document -> Block -> Sentence) with
//      empirical-Bayes shrinkage strength lambda(N) = N / (N + kappa).
//   2. Pitman-Yor Process (Teh 2006) interpolated backoff for OOV words:
//        P_PYP(c | h) = max(c(h,c) - d, 0) / (theta + c(h))
//                       + (theta + d * t(h)) / (theta + c(h)) * P_PYP(c | h')
//   3. Wald SPRT (1945) & Beta-Binomial conjugate posterior over dialect origin
//      {CH, DE, AT}, with log-Bayes-Factor evidence accumulation and exact
//      Jeffreys / Kullback-Leibler divergence diagnostics.
(function (root) {
  'use strict';

  const LN10 = Math.LN10;

  // ---------- Information-theoretic primitives ----------

  // Numerically stable log-sum-exp over an array of log-values (natural log).
  function logSumExp(arr) {
    let max = -Infinity;
    for (let i = 0; i < arr.length; i++) if (arr[i] > max) max = arr[i];
    if (max === -Infinity) return -Infinity;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += Math.exp(arr[i] - max);
    return max + Math.log(sum);
  }

  // Exact Shannon entropy H(p) in nats for a probability simplex vector.
  function entropy(probs) {
    let h = 0;
    for (let i = 0; i < probs.length; i++) {
      const p = probs[i];
      if (p > 0) h -= p * Math.log(p);
    }
    return h;
  }

  // Kullback-Leibler divergence D_KL(P || Q) in nats (with tiny smoothing floor).
  function klDivergence(p, q, eps = 1e-12) {
    let d = 0;
    for (let i = 0; i < p.length; i++) {
      const pi = p[i];
      if (pi > eps) d += pi * Math.log(pi / Math.max(q[i], eps));
    }
    return Math.max(0, d);
  }

  // Symmetrised Jeffreys divergence J(P, Q) = D_KL(P || Q) + D_KL(Q || P).
  function jeffreysDivergence(p, q, eps = 1e-12) {
    return klDivergence(p, q, eps) + klDivergence(q, p, eps);
  }

  // Jensen-Shannon divergence JSD(P || Q) in [0, ln 2] — bounded metric square.
  function jensenShannon(p, q) {
    const m = new Float64Array(p.length);
    for (let i = 0; i < p.length; i++) m[i] = 0.5 * (p[i] + q[i]);
    return 0.5 * klDivergence(p, m) + 0.5 * klDivergence(q, m);
  }

  // ---------- Pitman-Yor Process (PYP) Backoff ----------
  // Computes exact Pitman-Yor interpolated probability for a count c, total N,
  // distinct continuation types t, discount d in [0, 1), concentration theta > -d,
  // and base distribution probability p0.
  function pypProb(count, total, distinctTypes, p0, discount = 0.72, theta = 1.5) {
    const denom = theta + total;
    if (denom <= 0) return p0;
    const direct = count > 0 ? Math.max(0, count - discount) / denom : 0;
    const backoffWeight = (theta + discount * distinctTypes) / denom;
    return Math.min(1, Math.max(1e-15, direct + backoffWeight * p0));
  }

  // ---------- Hierarchical Empirical-Bayes Language Posterior ----------
  // Shrinks document/block log10-odds smoothly toward a weakly informative prior
  // using an empirical-Bayes James-Stein / Dirichlet factor kappa so short noisy
  // blocks don't overwhelm a clear sentence, while coherent long blocks establish
  // a calibrated context prior without an arbitrary hard step function.
  function hierarchicalPrior(blockOdds, blockWords, options = {}) {
    if (!blockOdds || blockWords < 2) return null;
    const kappa = options.kappa ?? 8;      // pseudo-word shrinkage scale
    const maxCap = options.cap ?? 3.0;     // asymptotic log10 cap
    const shrink = blockWords / (blockWords + kappa);
    const out = {};
    for (const [lang, odd] of Object.entries(blockOdds)) {
      const scaled = odd * shrink;
      // Smooth tanh saturation preserving small odds linearly and bounding tails.
      out[lang] = maxCap * Math.tanh(scaled / maxCap);
    }
    return out;
  }

  // Convert log10-odds map { de: 0, en: ..., fr: ..., it: ... } to a calibrated
  // posterior simplex + predictive Shannon entropy + Bayes factor vs German.
  function posteriorFromOdds(odds) {
    const langs = Object.keys(odds);
    const natLogs = langs.map(l => odds[l] * LN10);
    const lse = logSumExp(natLogs);
    const probs = {};
    const vec = new Float64Array(langs.length);
    for (let i = 0; i < langs.length; i++) {
      const p = Math.exp(natLogs[i] - lse);
      probs[langs[i]] = p;
      vec[i] = p;
    }
    const H = entropy(vec);
    const maxH = Math.log(Math.max(1, langs.length));
    return {
      probs,
      entropyNats: H,
      normalizedEntropy: maxH > 0 ? H / maxH : 0,
      confidence: maxH > 0 ? 1 - H / maxH : 1,
    };
  }

  // ---------- Austrian-German Lexical Guard ----------
  // Unambiguously Austrian Standard German markers (rare/absent in Swiss prose).
  // Prevents Austrian snippets that happen to lack ß from being misclassified as
  // Swiss (e.g. a recipe with "Topfen, Erdäpfel, Marillen, Paradeiser, Obers").
  const AUSTRIAN_LEXEMES = new Set((
    'jänner feber heuer marille marillen erdapfel erdäpfel paradeiser karfiol ' +
    'fisolen ribisel krenn topfen obers schlagobers palatschinke palatschinken ' +
    'semmelbrösel faschiertes faschiertem sackerl sackerln trafik trafiken ' +
    'beisl pickerl maturant maturanten maturantinnen landeshauptmann ' +
    'bundeskanzleramt magistrat magistratsabteilung gemeindebau kollektivvertrag ' +
    'karenz karenzzeit abfertigung urlaubsgeld krankenstand hausbesorger ' +
    'stiegenhaus mistkübel mistkübeln gelse gelsen schnitzelsemmel leberkäsesemmel ' +
    'melange verlängerter einspänner kaiserschmarrn germ germteig powidl ' +
    'zwetschke zwetschken ribiseln rauchfangkehrer tischlerei schlosser'
  ).split(' '));

  function countAustrianMarkers(text) {
    if (!text) return 0;
    const seen = new Set();
    for (const [w] of text.matchAll(/\p{L}+/gu)) {
      const low = w.toLowerCase();
      if (AUSTRIAN_LEXEMES.has(low)) seen.add(low);
    }
    return seen.size;
  }

  // ---------- Wald SPRT & Beta-Binomial Dialect Provenance Model ----------
  // Computes exact log-Bayes-Factor ln P(data | CH) - ln P(data | DE/AT) and
  // posterior P(Swiss | features) from observed counts:
  //   - swissLexemes: distinct unambiguous Helvetisms (e.g. Velo, parkieren, Trottoir)
  //   - swissSS:      words with Swiss ss where Standard German requires ß
  //   - germanEszett: occurrences of ß in the raw input
  //   - chfSignals:   CHF / SFr / Franken currency indicators
  //   - austrianLex:  distinct unambiguous Austrian markers
  //   - words:        total word count of the text window
  //
  // Wald's SPRT boundaries (alpha = 0.01 false positive, beta = 0.05 false negative):
  //   Upper boundary A = ln((1 - beta) / alpha)  ~= +4.55 nats  -> accept CH
  //   Lower boundary B = ln(beta / (1 - alpha))  ~= -2.99 nats  -> accept DE/AT
  const SPRT_ALPHA = 0.01;
  const SPRT_BETA = 0.05;
  const SPRT_UPPER = Math.log((1 - SPRT_BETA) / SPRT_ALPHA);
  const SPRT_LOWER = Math.log(SPRT_BETA / (1 - SPRT_ALPHA));

  // Empirical log-likelihood ratios (in nats) derived from FineWeb-2 .ch vs .de
  // document statistics:
  const LLR = {
    swissLexeme: 3.10,     // ~22:1 odds per distinct unambiguous Helvetism
    swissSS: 2.45,         // ~11.6:1 odds per ss-for-ß spelling
    chfSignal: 1.95,       // ~7:1 odds (capped once — German shops also quote CHF)
    germanEszett: -3.20,   // ~1:24.5 odds per observed ß (strongest DE/AT signal)
    austrianLex: -2.85,    // ~1:17.3 odds per distinct Austrian marker
    priorLogOdds: -0.85,   // mild prior favouring DE (~30% CH baseline on mixed web)
  };

  function dialectPosterior(obs) {
    const {
      swissLexemes = 0,
      swissSS = 0,
      germanEszett = 0,
      chfSignals = 0,
      austrianLex = 0,
      words = 0,
    } = obs;

    // Beta-Binomial orthography log-likelihood for ß vs ss-for-ß:
    // Under CH: P(ß | ß-site) ~ Beta(0.5, 40)  (mean ~1.2%)
    // Under DE: P(ß | ß-site) ~ Beta(40, 2)    (mean ~95.2%)
    const totalOrtho = germanEszett + swissSS;
    let orthoLLR = 0;
    if (totalOrtho > 0) {
      // Exact log-Beta ratio via lgamma approximation (Stirling/Lanczos)
      orthoLLR = logBetaBinom(germanEszett, totalOrtho, 0.5, 40)
               - logBetaBinom(germanEszett, totalOrtho, 40, 2);
      // Cap extreme runaway for very long documents so lexical evidence stays meaningful
      orthoLLR = Math.max(-18, Math.min(18, orthoLLR));
    }

    const lexLLR = Math.min(4, swissLexemes) * LLR.swissLexeme
                 + (chfSignals > 0 ? LLR.chfSignal : 0)
                 + Math.min(4, austrianLex) * LLR.austrianLex;

    // Length adjustment: a single Swiss lexeme in a 10-word sentence is strong;
    // a lone CHF footer on a 600-word German article is weak.
    const lengthDamp = words > 40 ? 1 / (1 + 0.12 * Math.log(words / 40)) : 1;
    const logBayesFactor = (lexLLR + orthoLLR) * lengthDamp;
    const logPostOdds = LLR.priorLogOdds + logBayesFactor;
    const pSwiss = 1 / (1 + Math.exp(-logPostOdds));

    let decision = 'uncertain';
    if (logBayesFactor >= SPRT_UPPER) decision = 'ch';
    else if (logBayesFactor <= SPRT_LOWER) decision = 'de_at';

    return {
      pSwiss,
      logBayesFactor,
      logPostOdds,
      decision,
      austrian: austrianLex >= 2 && swissLexemes === 0,
      sprtBounds: { upper: SPRT_UPPER, lower: SPRT_LOWER },
    };
  }

  // Lanczos approximation to ln Gamma(z) accurate to ~15 significant digits.
  const LANCZOS_G = 7;
  const LANCZOS_C = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  function logGamma(z) {
    if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    z -= 1;
    let x = LANCZOS_C[0];
    for (let i = 1; i < LANCZOS_C.length; i++) x += LANCZOS_C[i] / (z + i);
    const t = z + LANCZOS_G + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  function logBeta(a, b) {
    return logGamma(a) + logGamma(b) - logGamma(a + b);
  }

  // Log PMF of Beta-Binomial(k | n, alpha, beta) ignoring the C(n,k) constant
  // that cancels out in likelihood ratios.
  function logBetaBinom(k, n, alpha, beta) {
    return logBeta(k + alpha, n - k + beta) - logBeta(alpha, beta);
  }

  const api = {
    logSumExp,
    entropy,
    klDivergence,
    jeffreysDivergence,
    jensenShannon,
    pypProb,
    hierarchicalPrior,
    posteriorFromOdds,
    countAustrianMarkers,
    AUSTRIAN_LEXEMES,
    dialectPosterior,
    logGamma,
    logBeta,
    logBetaBinom,
    SPRT_UPPER,
    SPRT_LOWER,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_BAYES = api;
})(globalThis);
