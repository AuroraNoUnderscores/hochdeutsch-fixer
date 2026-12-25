// Conversion engine. Rules produce either a fixed replacement or, where they
// cannot decide (article after a gender change, parkt/geparkt, Busse, Masse/Maße …),
// a choice between candidate strings. Choices default to the safest option;
// the baby LLM (llm.js, run by background.js) picks among them afterwards.
// No DOM access, so this runs in tests too.
(function (root) {
  if (!root.HD_DICT && typeof require === 'function') {
    require('./dictionary.js'); require('./morph.js'); require('./coverage.js'); require('./german_too.js'); require('./lang.js');
  }
  if (!root.HD_AC && typeof require === 'function') {
    try { require('./ac.js'); } catch {}
  }
  if (!root.HD_DISCOURSE && typeof require === 'function') {
    try { require('./discourse.js'); } catch {}
  }
  if (!root.HD_HOMOGRAPH && typeof require === 'function') {
    try { require('./homograph.js'); } catch {}
  }
  const D = root.HD_DICT, M = root.HD_MORPH, L = root.HD_LANG, AC = root.HD_AC, DS = root.HD_DISCOURSE, HG = root.HD_HOMOGRAPH;

  const ENDINGS = ['', 'e', 'en', 'er', 'es', 'em'];
  // How much better a candidate must score (in nats) before the model may
  // overrule the rules' default. A wrong spelling or word choice is the most
  // visible kind of mistake, so those demand real confidence; for grammar the
  // rules already decided what to do and the model only picks the wording.
  // Two grammar choices got measured thresholds of their own (e2e on hand-made
  // sets, the previous sentence in view): existential "es hat" -> "es gibt" had
  // margins of 5.7 and more where it is existential, under 5 for 7 of 9 where
  // "es" is a thing ("Das Kind ist müde. Es hat Hunger."); swapping "ist ...
  // gelegen" to "hat" needs 1, as the adjective ("ruhig gelegen") scored up to 0.9.
  const CONF = { spelling: 2, word: 2, form: 0.5, grammar: 0, existential: 5, position: 1 };
  const AUX = /(?:^|[^\p{L}])(?:hat|habe|hast|haben|habt|hatte|hattest|hatten|hattet|hätte|hätten|ist|bin|bist|sind|seid|war|warst|waren|wart|wäre|wären|wird|wirst|werden|werdet|wurde|wurden|worden|gewesen)(?![\p{L}])/iu;
  const SEIN = /(?<![\p{L}])(?:bin|bist|ist|sind|seid|war|warst|waren|wart|sei|seien|wäre|wären|sein|gewesen)(?![\p{L}])/iu;
  const SUBORDINATE = /^\s*(?:weil|dass|ob|wenn|als|da|obwohl|damit|bevor|nachdem|sobald|während|falls|sofern|indem|wer|was|wo|wie|welche[rsnm]?)(?![\p{L}])/iu;
  const AUX_AFTER = /^\s+(?:werden|wird|wurde|wurden|worden|sein|ist|sind|war|waren|wäre|wären|gewesen|habe|hast|hat|haben|habt|hatte|hatten|hätte|hätten)(?![\p{L}])/iu;
  const VERB_END = /^(?:en|e|st|t|et|te|ten|ter|tes|tem|test|tet|end|ende|enden|ender|endes|endem)$/;
  const NEXT_IS_NOUN = /^\s+\p{Lu}/u;
  // on site, but not a rank: "auf Platz 3", "auf Platz eins"
  const ON_SITE = /(?<!\p{L})auf Platz(?!\p{L}|\s+(?:\d|(?:eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)(?!\p{L})|[IVX]+(?!\p{L})|und Sieg))/gu;
  const THOUSANDS = /(?<!\d)(\d{1,3}(?:['’]\d{3})+)(\.\d+)?/g;
  const PRICE = /((?:CHF|SFr\.|(?<!(?:Mo|Di|Mi|Do|Sa|So)\.?\s?(?:[-–\/]|bis|und|,)\s?)Fr\.(?!\s?\d{1,2}\.\d{2}(?:\.\s?\d|[-–]\d|(?:\s*(?:[-–\/]|bis|und)\s*\d{1,2}\.\d{2})*\s*(?:Uhr|h\b)))|EUR|€)\s?)(\d+)\.(\d{2}|[–-]{1,2})(?![\d])|(?<![\d.,'’])(\d+)\.(\d{2}|[–-]{1,2})(?=\s?(?:CHF|SFr\.|Fr\.(?!\s?\d)|Franken|EUR|Euro|€)(?![\p{L}]))/gu;
  const INTENSIFIERS = new Set('sehr ganz besonders ziemlich recht echt total extrem relativ so noch zu'.split(' '));
  const NON_ADJ = new Set('haben werden wollen können müssen sollen dürfen mögen lassen geben sehen gehen kommen oder aber immer wieder unter über hinter wegen gegen neben seine meine deine'.split(' '));
  // "Es regnet" is not about anything, so it keeps its "es".
  const IMPERSONAL = new Set('regnet regnete schneit schneite hagelt donnert blitzt dämmert gibt gab geht ging handelt lohnt reicht heisst heißt droht drohte drohen folgt folgte gilt galt braucht'.split(' '));
  // Capitalised mid-sentence, these address the reader: "eine Offerte, die Sie überrascht".
  const POLITE = new Set('Sie Ihnen Ihr Ihre Ihren Ihrem Ihrer Ihres'.split(' '));
  const SETTINGS = new Set('hier dort da heute morgen gestern jetzt nun noch immer draussen draußen drinnen überall oben unten hinten vorne leider zurzeit momentan aktuell'.split(' '));
  const CONJUNCTIONS = new Set('und oder aber denn sondern doch weil dass da als wenn ob obwohl nachdem bevor sobald während damit falls'.split(' '));
  const INDEF = /^(?:ein|eine|einen|einem|einer|eines|kein|keine|keinen|keinem|keiner|keines)$/i;
  const NUMERALS = new Set('zwei drei vier fünf sechs sieben acht neun zehn elf zwölf viele mehrere einige beide alle wenige zahlreiche'.split(' '));

  // Cues must start a word (and the others end one too): as bare substrings
  // "Silbe" matched "Silbernes" and "bedeutet" matched "bedeutete".
  const META_STRONG = new RegExp('(?<!\\p{L})(?:' + D.meta.strong + ')', 'giu');
  const META_SENTENCE = new RegExp('(?<!\\p{L})(?:' + D.meta.sentence + ')(?!\\p{L})', 'giu');
  const META_WEAK = new RegExp('(?<!\\p{L})(?:' + D.meta.weak + ')(?!\\p{L})', 'giu');
  const AC_STRONG = AC?.fromPatternString(D.meta.strong, { ignoreCase: true, startBoundary: true, endBoundary: false }) || null;
  const AC_SENTENCE = AC?.fromPatternString(D.meta.sentence, { ignoreCase: true, startBoundary: true, endBoundary: true }) || null;
  const AC_WEAK = AC?.fromPatternString(D.meta.weak, { ignoreCase: true, startBoundary: true, endBoundary: true }) || null;
  const OPEN_QUOTE = /[«„“‚‹"'»]\s*$/;
  const CLOSE_QUOTE = /^\s*[»“”‘›"'«]/;

  const distinct = (text, re, ac) => ac ? ac.distinct(text) : new Set((text.match(re) || []).map(m => m.toLowerCase()));

  // distinct() of context + ' ' + text, the context's part kept between calls:
  // neighbouring paragraphs share their context. A global regex scans left to
  // right with no state but its position, and none of these cues is longer
  // than CUE_MAX, so a match that ends CUE_MAX before the end of the context
  // cannot see what follows it. Those matches are kept; the scan is resumed
  // after them, on the joined text, for the rest.
  const CUE_MAX = Math.max(...[D.meta.strong, D.meta.sentence, D.meta.weak].flatMap(a => a.split('|').map(x => x.length))) + 4;
  const scanned = new Map();       // regex -> { context, matches: [[start, end, lower]] }
  function distinctJoined(context, text, re) {
    let seen = scanned.get(re);
    if (!seen || seen.context !== context) {
      const matches = [];
      re.lastIndex = 0;
      for (let m; (m = re.exec(context));) {
        matches.push([m.index, re.lastIndex, m[0].toLowerCase()]);
        if (m[0] === '') re.lastIndex++;
      }
      scanned.set(re, (seen = { context, matches }));
    }
    let from = Math.max(0, context.length - CUE_MAX);
    for (const [a, b] of seen.matches) if (a < from && b > from) from = b;
    const out = new Set();
    for (const [, b, m] of seen.matches) if (b <= from) out.add(m);
    const joined = context + ' ' + text;
    re.lastIndex = from;
    for (let m; (m = re.exec(joined));) { out.add(m[0].toLowerCase()); if (m[0] === '') re.lastIndex++; }
    return out;
  }
  // A cue says that words are the subject only where its sentence mentions one
  // this extension would change: "das Wort Massen", "sagt man Velo". Without one
  // there is nothing to protect ("Der Begriff Isotop …"), and a word merely used
  // is not mentioned ("Diese Grösse nennt man Enthalpie", "das heisst"). Mentioned
  // is a word in quotes, one right after the cue or opening the sentence before it, or a noun without what a noun
  // in use has before it: an article, a pronoun, an adjective.
  const QUOTE_BEFORE = /[«»„“”"‚‘'›‹≪]$/, QUOTE_AFTER = /^[«»„“”"‚‘’'›‹≫]/;
  const IN_USE = /(?:^|[^\p{L}])(?:der|die|das|des|dem|den|im|am|zur|zum|vom|beim|ins|ans|(?:k?ein|mein|dein|sein|ihr|unser|dies|jed|jen|welch|all|viel|einig|manch|solch|beid)(?:e|en|em|er|es|s)?|\p{Ll}{3,}(?:e|en|em|er|es))\s+$/u;
  function mentions(sentence, cueStart, cueEnd) {
    const t = tables('neutral');
    for (const m of sentence.matchAll(/\p{L}+/gu)) {
      const w = m[0], at = m.index;
      if ((!/ss/i.test(w) || ssKeep.has(w.toLowerCase())) && !swissWord(t, w) && verb(t, w, '', '') === undefined) continue;
      const before = sentence.slice(0, at), after = sentence.slice(at + w.length);
      if (QUOTE_BEFORE.test(before) && QUOTE_AFTER.test(after)) return true;
      const n = findNoun(t, w);
      if (n && sentence.toLowerCase().includes(n.e.gLemma.toLowerCase())) return true;   // "Das Velo nennt man in Deutschland Fahrrad"
      const noun = w[0] !== w[0].toLowerCase();
      // "das Wort gross", but not "nennt man grosse Moleküle"
      if (at >= cueEnd && /^[\s:]*$/.test(sentence.slice(cueEnd, at)) && (noun || !/^\s+\p{Lu}/u.test(after))) return true;
      if (!before.trim() && at < cueStart && !sentence.slice(at + w.length, cueStart).trim()) return true;   // "Parkieren sagt man"
      if (noun && !IN_USE.test(before.replace(/^\s*\p{Lu}/u, c => c.toLowerCase()))) return true;
    }
    return false;
  }
  function clearCues(text) {
    const out = new Set();
    if (!distinct(text, META_SENTENCE, AC_SENTENCE).size) return out;
    let start = 0;
    for (const end of [...[...text.matchAll(/[.!?]+(?:\s|$)|\n/g)].map(m => m.index + m[0].length), text.length]) {
      const sentence = text.slice(start, end);
      start = end;
      for (const m of sentence.matchAll(META_SENTENCE)) if (mentions(sentence, m.index, m.index + m[0].length)) out.add(m[0].toLowerCase());
    }
    return out;
  }

  let lastContext = null, lastClear = null;    // one context serves many texts
  function isMetaJoined(context, text) {
    const strong = AC_STRONG ? AC_STRONG.distinctJoined(context, text).size : distinctJoined(context, text, META_STRONG).size;
    if (strong >= 1) return true;
    if (context !== lastContext) { lastClear = clearCues(context); lastContext = context; }
    const clear = new Set([...lastClear, ...clearCues(text)]).size;
    if (clear !== 1) return clear >= 2;
    return (AC_WEAK ? AC_WEAK.distinctJoined(context, text).size : distinctJoined(context, text, META_WEAK).size) >= 1;
  }

  // Is this text talking about words rather than using them? A sentence needs one
  // unmistakable cue ("in der Mehrzahl zu Massen"); a block a strong cue, two
  // clear ones, or one with a weak cue beside it; a whole page a strong cue with
  // any other beside it, or three clear ones. Weak cues alone never count:
  // "bedeutet" and "Bedeutung" in the first 6000 characters switched off 1.7% of
  // ordinary .ch pages (news, shops, blogs), and "Duden" alone a law firm's page.
  function isMeta(text, level = 'block') {
    if (!text) return false;
    const strong = distinct(text, META_STRONG, AC_STRONG).size, clear = clearCues(text).size;
    if (level === 'sentence') return strong + clear >= 1;
    const weak = distinct(text, META_WEAK, AC_WEAK).size;
    if (level === 'page') return clear >= 3 || (strong >= 1 && strong + clear + weak >= 2);
    return strong >= 1 || clear >= 2 || (clear >= 1 && weak >= 1);
  }

  // ---------- which language ----------
  // German, English, French or Italian, read from word frequencies (lang.js).
  // A sentence is read in the light of the block around it (prior): a short
  // one ("Das Hospital") goes with its paragraph, a clear one ("That was a
  // long-ass tunnel.") stands on its own. The block's lead is capped at 10^3,
  // what a sentence of four or five plain English words outweighs.
  const PRIOR_CAP = 3;
  // A sentence is another language only when clearly so (10 to 1): one word
  // that English also has ("Mass", "Store") does not make a sentence English.
  const FOREIGN = 1;
  // the dictionary's Swiss words are German words, which the lists may not know
  function language(text, prior, t = tables('neutral')) {
    if (!L) return { lang: 'de', margin: Infinity, odds: {} };
    const r = L.detect(text, prior, w => swissWord(t, w));
    return r.lang !== 'de' && (r.margin < FOREIGN || !r.words) ? { ...r, lang: 'de' } : r;
  }
  // The prior is the text's own when it has words enough to go by: an English
  // paragraph in a German page ("… mentioned over the phone, Ed. K. Gross etc.")
  // is not read in the light of the German around it, sentence by sentence.
  const OWN_PRIOR = 6;
  function priorOf(t, context, text = '') {
    if (!L) return null;
    const own = text && L.detect(text, null, w => swissWord(t, w));
    if (own?.words >= OWN_PRIOR) context = text;
    if (!context) return null;
    const { odds, words } = context === text ? own : L.detect(context, null, w => swissWord(t, w));
    if (words < 3) return null;
    const shrink = words / (words + 4);
    return Object.fromEntries(Object.entries(odds).map(([l, o]) => [l, PRIOR_CAP * Math.tanh((o * shrink) / PRIOR_CAP)]));
  }

  // Inside a German sentence, a run of two or more words that each read as
  // another language, together clearly ("long-ass", "Sunday Mass", "Catholic
  // Mass"), is that language: quoted, a name, a title. A single word is not:
  // "das Mass" is Swiss for "das Maß", whatever English makes of "mass". Words
  // of the dictionary are Swiss German, so never foreign on their own ("Merci
  // vielmal"); right before a run of words that are, they go with it ("Mass
  // Effect", "Gross margin", "Store locator"), as do ss words that read German
  // only faintly ("Gross"), as long as the words after them are clearly
  // foreign. Not after one: "eine faire Offerte" is German.
  const RUN_MIN = 2;
  function foreignRuns(t, tokens) {
    const out = new Set();
    if (!L) return out;
    let run = [], lang = null, sum = 0, own = 0, held = [];
    const flush = () => {
      if (run.length >= RUN_MIN && own >= 1 && sum >= RUN_MIN) for (const i of run) out.add(i);
      run = []; lang = null; sum = 0; own = 0; held = [];
    };
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok.w) {
        if (!/^[\s'’-]+$/.test(tok.s) || /\n/.test(tok.s)) flush();
        else if (!/\s/.test(tok.s)) held = [];     // "Töff-Crack" is a German compound
        continue;
      }
      const r = L.detect(tok.w);
      // a dictionary word, or an ss the rules would respell that is not
      // clearly German ("Gross"): it ends a run, and may begin the next
      if (swissWord(t, tok.w) || (/ss/i.test(tok.w) && r.lang === 'de' && r.margin < 1)) {
        if (run.length) flush();
        held.push(i);
        continue;
      }
      if (r.lang === 'de' || (lang && r.lang !== lang)) {
        flush();
        if (r.lang !== 'de') { run = [i]; lang = r.lang; sum = r.margin; own = 1; }
        continue;
      }
      if (!run.length) run = held;
      run.push(i); lang = r.lang; sum += r.margin; own++;
      held = [];
    }
    flush();
    return out;
  }
  const swissWord = (t, w) => !!(findNoun(t, w) || lookup(t, w) !== undefined || t.amb.has(w) ||
    D.zuegeln.finite[w.toLowerCase()] || compound(t, w) != null);

  // Per-sentence verdicts for one text, so one explaining sentence in an
  // ordinary paragraph suppresses only itself, and an English one is left alone.
  function metaSentences(t, text, prior) {
    const spans = [];
    const re = /[.!?]+(?:\s|$)/g;
    let start = 0, m;
    const span = (a, b) => {
      const s = text.slice(a, b);
      return { end: b, meta: isMeta(s, 'sentence') || language(s, prior, t).lang !== 'de' };
    };
    while ((m = re.exec(text))) {
      spans.push(span(start, re.lastIndex));
      start = re.lastIndex;
    }
    if (start < text.length) spans.push(span(start, text.length));
    return spans;
  }

  const isUpper = c => c !== c.toLowerCase();
  const allCaps = w => w.length > 1 && w === w.toUpperCase() && w !== w.toLowerCase();
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function matchCase(orig, repl) {
    if (allCaps(orig)) return repl.toUpperCase();
    if (isUpper(orig[0])) return repl[0].toUpperCase() + repl.slice(1);
    return repl;
  }

  // ---------- shared text diff & word-splitting utilities ----------

  const TOKEN = /\p{L}+|\p{N}+(?:['’.,]\p{N}+)*|\s+|[^\p{L}\p{N}\s]/gu;   // 1'250'000 is one token

  // Split a word's replacement where the original was split ("Vel" "o").
  function splitAt(orig, repl, at) {
    let prefix = 0;
    while (prefix < orig.length && prefix < repl.length && orig[prefix] === repl[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < orig.length - prefix &&
      suffix < repl.length - prefix &&
      orig[orig.length - 1 - suffix] === repl[repl.length - 1 - suffix]
    ) {
      suffix++;
    }
    if (at <= prefix) return at;
    if (at >= orig.length - suffix) return repl.length - (orig.length - at);
    return prefix;
  }

  // Patience unique-token LIS anchoring: finds non-whitespace tokens unique in
  // both slices and computes their Longest Increasing Subsequence in O(m log m)
  // via binary search, splitting large paragraphs into small aligned subproblems.
  function patienceAnchors(A, a0, a1, B, b0, b1) {
    const countA = new Map();
    const posA = new Map();
    for (let i = a0; i < a1; i++) {
      const s = A[i][0];
      if (/^\s+$/.test(s)) continue;
      countA.set(s, (countA.get(s) || 0) + 1);
      posA.set(s, i);
    }
    const countB = new Map();
    const posB = new Map();
    for (let j = b0; j < b1; j++) {
      const s = B[j][0];
      if (/^\s+$/.test(s)) continue;
      countB.set(s, (countB.get(s) || 0) + 1);
      posB.set(s, j);
    }
    const pairs = [];
    for (let i = a0; i < a1; i++) {
      const s = A[i][0];
      if (countA.get(s) === 1 && countB.get(s) === 1) {
        pairs.push([i, posB.get(s)]);
      }
    }
    if (!pairs.length) return [];
    // Longest Increasing Subsequence over b-indices (O(k log k))
    const tails = [];
    const prev = new Int32Array(pairs.length).fill(-1);
    for (let p = 0; p < pairs.length; p++) {
      const bj = pairs[p][1];
      let lo = 0, hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pairs[tails[mid]][1] < bj) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0) prev[p] = tails[lo - 1];
      tails[lo] = p;
    }
    const lis = [];
    for (let cur = tails[tails.length - 1]; cur >= 0; cur = prev[cur]) lis.push(pairs[cur]);
    lis.reverse();
    return lis;
  }

  // Myers O(ND) shortest edit script over token slices A[a0..a1) vs B[b0..b1).
  // Returns aligned equal pairs [i, j] forming a guaranteed minimal edit script.
  function myersMatches(A, a0, a1, B, b0, b1) {
    // Trim common prefix and suffix first in O(min(N, M))
    let p0 = a0, q0 = b0, p1 = a1, q1 = b1;
    const pre = [];
    while (p0 < p1 && q0 < q1 && A[p0][0] === B[q0][0]) { pre.push([p0++, q0++]); }
    const suf = [];
    while (p1 > p0 && q1 > q0 && A[p1 - 1][0] === B[q1 - 1][0]) { suf.push([--p1, --q1]); }
    suf.reverse();

    const N = p1 - p0;
    const M = q1 - q0;
    if (N === 0 || M === 0) return [...pre, ...suf];

    const maxD = Math.min(N + M, 512);
    const offset = maxD;
    const v = new Int32Array(2 * maxD + 1);
    const trace = [];
    let foundD = -1;

    for (let d = 0; d <= maxD; d++) {
      // Only indices [offset - d .. offset + d] are read during backtrace
      trace.push(v.slice(offset - d, offset + d + 1));
      for (let k = -d; k <= d; k += 2) {
        let x;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < N && y < M && A[p0 + x][0] === B[q0 + y][0]) { x++; y++; }
        v[offset + k] = x;
        if (x >= N && y >= M) { foundD = d; break; }
      }
      if (foundD >= 0) break;
    }
    if (foundD < 0) return [...pre, ...suf];

    const mid = [];
    let x = N, y = M;
    for (let d = foundD; d > 0; d--) {
      const prevV = trace[d];
      const k = x - y;
      const prevK = (k === -d || (k !== d && prevV[d + k - 1] < prevV[d + k + 1])) ? k + 1 : k - 1;
      const prevX = prevV[d + prevK];
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        mid.push([p0 + x - 1, q0 + y - 1]);
        x--;
        y--;
      }
      x = prevX;
      y = prevY;
    }
    while (x > 0 && y > 0) {
      mid.push([p0 + x - 1, q0 + y - 1]);
      x--;
      y--;
    }
    mid.reverse();
    return [...pre, ...mid, ...suf];
  }

  function computeAlignedPairs(A, B) {
    const N = A.length, M = B.length;
    const pairs = [];
    const solve = (a0, a1, b0, b1, allowPatience) => {
      while (a0 < a1 && b0 < b1 && A[a0][0] === B[b0][0]) { pairs.push([a0++, b0++]); }
      const tail = [];
      while (a1 > a0 && b1 > b0 && A[a1 - 1][0] === B[b1 - 1][0]) { tail.push([--a1, --b1]); }
      tail.reverse();
      if (a0 < a1 && b0 < b1) {
        if (allowPatience && (a1 - a0) + (b1 - b0) > 64) {
          const anchors = patienceAnchors(A, a0, a1, B, b0, b1);
          if (anchors.length) {
            let ca = a0, cb = b0;
            for (const [ai, bj] of anchors) {
              solve(ca, ai, cb, bj, true);
              pairs.push([ai, bj]);
              ca = ai + 1;
              cb = bj + 1;
            }
            solve(ca, a1, cb, b1, true);
          } else {
            for (const p of myersMatches(A, a0, a1, B, b0, b1)) pairs.push(p);
          }
        } else {
          for (const p of myersMatches(A, a0, a1, B, b0, b1)) pairs.push(p);
        }
      }
      for (const p of tail) pairs.push(p);
    };
    solve(0, N, 0, M, true);
    return pairs;
  }

  // Word-level differences between original text `a` and converted text `b`,
  // computed via Patience-anchored Myers O(ND) shortest edit script so even
  // long, heavily rewritten paragraphs stay minimal, exact, and linear-ish.
  function tokenDiff(a, b) {
    if (a === b) return [];
    const origTokens = [...a.matchAll(TOKEN)];
    const convTokens = [...b.matchAll(TOKEN)];
    const aligned = computeAlignedPairs(origTokens, convTokens);
    aligned.push([origTokens.length, convTokens.length]);

    // Merge tiny whitespace-only islands separating adjacent changed words
    // ("in der Offerte" -> "im Angebot" stays one coherent hunk rather than
    // splitting on an interior space that happened to match).
    const rawHunks = [];
    let i = 0, j = 0;
    for (const [ai, bj] of aligned) {
      if (ai > i || bj > j) rawHunks.push([i, ai, j, bj]);
      i = ai + 1;
      j = bj + 1;
    }
    const hunks = [];
    for (const h of rawHunks) {
      const prev = hunks[hunks.length - 1];
      if (prev) {
        const gapA = h[0] - prev[1];
        const gapB = h[2] - prev[3];
        // Adjacent changed words separated only by whitespace ("Die Offerte" -> "Das Angebot",
        // "in der Offerte" -> "im Angebot") form one coherent phrase hunk.
        if (gapA === gapB && gapA > 0 && gapA <= 2) {
          let onlySpace = true;
          for (let g = prev[1]; g < h[0]; g++) {
            if (!/^\s+$/.test(origTokens[g][0])) { onlySpace = false; break; }
          }
          if (onlySpace) {
            prev[1] = h[1];
            prev[3] = h[3];
            continue;
          }
        }
      }
      hunks.push(h);
    }

    const out = [];
    for (const [hi0, hi1, hj0, hj1] of hunks) {
      let i0 = hi0, i1 = hi1, j0 = hj0, j1 = hj1;
      const rawFrom = origTokens.slice(i0, i1).map(m => m[0]).join('');
      const rawTo = convTokens.slice(j0, j1).map(m => m[0]).join('');

      // A bare insertion or deletion ("… nach Bern" -> "… nach Bern um") reads
      // better with the word before it.
      if ((!rawFrom.trim() || !rawTo.trim()) && (rawFrom.trim() || rawTo.trim()) && i0 > 0 && j0 > 0) {
        let back = 1;
        while (i0 - back > 0 && j0 - back > 0 && /^\s+$/.test(origTokens[i0 - back][0])) back++;
        if (i0 >= back && j0 >= back) {
          i0 -= back;
          j0 -= back;
        }
      }

      while (i0 < i1 && j0 < j1 && /^\s+$/.test(origTokens[i0][0]) && /^\s+$/.test(convTokens[j0][0])) {
        i0++;
        j0++;
      }
      while (i1 > i0 && j1 > j0 && /^\s+$/.test(origTokens[i1 - 1][0]) && /^\s+$/.test(convTokens[j1 - 1][0])) {
        i1--;
        j1--;
      }

      const origStart = i1 > i0 ? origTokens[i0].index : (origTokens[hi0]?.index ?? a.length);
      const origEnd = i1 > i0 ? origTokens[i1 - 1].index + origTokens[i1 - 1][0].length : origStart;
      const convSliceStart = j1 > j0 ? convTokens[j0].index : (convTokens[hj0]?.index ?? b.length);
      const sliceFrom = a.slice(origStart, origEnd);
      const sliceTo = convTokens.slice(j0, j1).map(m => m[0]).join('');
      const lead = sliceTo.length - sliceTo.trimStart().length;

      if (sliceFrom.trim() || sliceTo.trim()) {
        out.push({
          origStart,
          origEnd,
          convStart: convSliceStart + lead,
          convEnd: convSliceStart + sliceTo.trimEnd().length,
          from: sliceFrom.trim(),
          to: sliceTo.trim(),
          rawTo: sliceTo,
        });
      }
    }
    return out;
  }

  // ---------- dictionary tables (built once per mode) ----------

  function parseNoun(line) {
    const [main, flagStr = ''] = line.split(' | ');
    const [left, right] = main.split(' = ');
    const [sLemma, sG, sPl] = left.split('/');
    const [gFull, gG, gPl] = right.split('/');
    const gParts = gFull.split(' ');
    const gLemma = gParts[gParts.length - 1];
    const flags = flagStr.split(' ').filter(Boolean);
    const flagValue = key => flags.find(f => f.startsWith(key + '='))?.slice(key.length + 1);

    let swissPlurals;
    if (sG === 'p') swissPlurals = [sLemma];
    else if (sPl === '-') swissPlurals = [];
    else swissPlurals = sPl.split(',');

    let germanPlural;
    if (gG === 'p') germanPlural = gLemma;
    else if (gPl === '-') germanPlural = null;
    else germanPlural = gPl;

    return {
      sLemma,
      sG,
      sPl: swissPlurals,
      gLemma,
      gWords: gParts.slice(0, -1),
      gG,
      gPl: germanPlural,
      sWeak: flags.includes('sw'),
      gWeak: flags.includes('gw'),
      gGen: flagValue('gen'),
      inAuf: flags.includes('auf'),
      gInv: flags.includes('inv'),
      suffix: flags.includes('s'),
      except: flagValue('x') && new RegExp(flagValue('x')),
    };
  }

  function nounForms(entry) {
    const forms = new Set(entry.sG === 'p' ? [] : [entry.sLemma]);
    if (entry.sG === 'm' || entry.sG === 'n') {
      forms.add(entry.sLemma + 's');
      forms.add(entry.sLemma + 'es');
    }
    if (entry.sWeak) forms.add(entry.sLemma + (entry.sLemma.endsWith('e') ? 'n' : 'en'));
    for (const plural of entry.sPl) {
      forms.add(plural);
      if (!/[nsi]$/.test(plural)) forms.add(plural + 'n');
    }
    return [...forms].sort((a, b) => b.length - a.length);
  }

  const tableCache = {};
  function tables(mode) {
    if (tableCache[mode]) return tableCache[mode];
    const H = (mode === 'hamburg' && D.hamburg) || {};
    const t = { exact: new Map(), folded: new Map(), nouns: new Map(), suffix: [], amb: new Map() };
    const add = (k, v) => {
      if (t.exact.has(k)) return;
      t.exact.set(k, v);
      if (!t.folded.has(k.toLowerCase())) t.folded.set(k.toLowerCase(), v);
    };
    for (const line of [...(H.words || []), ...D.words]) {
      const [l, r] = line.split('>');
      const ls = l.split(','), rs = r.split(',');
      ls.forEach((k, i) => {
        const v = rs[Math.min(i, rs.length - 1)];
        if (k.endsWith('*')) for (const e of ENDINGS) add(k.slice(0, -1) + e, v.slice(0, -1) + e);
        else add(k, v);
      });
    }
    const seen = new Set();
    for (const line of [...(H.nouns || []), ...D.nouns]) {
      const e = parseNoun(line);
      if (seen.has(e.sLemma)) continue;
      seen.add(e.sLemma);
      e.forms = nounForms(e);
      for (const f of e.forms) if (!t.nouns.has(f)) t.nouns.set(f, e);
      if (e.suffix) t.suffix.push(e);
    }
    t.verbs = [...(H.verbs || []), ...D.verbs];
    t.compounds = [...(H.compounds || []), ...D.compounds].map(([head, repl, ex]) => ({ head, repl, ex: ex && new RegExp(ex) }));
    const phrases = [...(H.phrases || []), ...D.phrases]
      .flatMap(line => { const [l, r] = line.split('>'); return l.split(',').map(k => [k, r]); })
      .sort((a, b) => b[0].length - a[0].length);
    t.phraseMap = new Map();   // the Hamburg layer comes first and wins
    for (const [k, v] of phrases) if (!t.phraseMap.has(k)) t.phraseMap.set(k, v);
    t.phraseAc = AC && t.phraseMap.size ? new AC.AhoCorasick([...t.phraseMap.entries()], { ignoreCase: false, startBoundary: true, endBoundary: true }) : null;
    t.phraseRe = !t.phraseAc && phrases.length && new RegExp(`(?<!\\p{L})(?:${phrases.map(([k]) => escapeRe(k)).join('|')})(?!\\p{L})`, 'gu');
    for (const line of D.ambiguous) { const [k, v] = line.split('>'); t.amb.set(k, v); }
    t.cues = new Map();
    t.ssCues = new Map();
    for (const [name, src] of [['cues', D.cues], ['ssCues', D.ssCues]])
      for (const [keys, cue] of Object.entries(src || {}))
        for (const k of keys.split(','))
          t[name].set(k, { pro: cue.pro && new RegExp(cue.pro, 'i'), contra: cue.contra && new RegExp(cue.contra, 'i') });
    return (tableCache[mode] = t);
  }

  const ssRules = D.ss.map(s => {
    const [stem, ex] = s.split('!');
    return { re: new RegExp(stem, 'gi'), ex: ex && new RegExp(ex) };
  });
  const ssKeep = new Set(D.ssKeep);
  const ssContext = new Set(D.ssContext);

  // ---------- word-level rules ----------

  function lookup(t, w) {
    if (t.exact.has(w)) return t.exact.get(w);
    if (allCaps(w)) return t.folded.get(w.toLowerCase());
    if (isUpper(w[0])) return t.exact.get(w[0].toLowerCase() + w.slice(1)); // sentence start
  }

  function findNoun(t, w) {
    if (!isUpper(w[0])) return null;
    const key = allCaps(w) ? w[0] + w.slice(1).toLowerCase() : w;
    if (t.nouns.has(key)) return { e: t.nouns.get(key), noun: key, prefix: '' };
    const lower = w.toLowerCase();
    for (const e of t.suffix) {
      if (e.except && e.except.test(lower)) continue;
      for (const f of e.forms) {
        if (w.length - f.length >= 3 && lower.endsWith(f.toLowerCase()))
          return { e, noun: f, prefix: key.slice(0, w.length - f.length) };
      }
    }
    return null;
  }

  // "parkiert" is "parkt" or "geparkt", decided by an auxiliary in its clause
  // ("hat … parkiert", "dass er parkiert hat", "muss parkiert werden"), one earlier
  // in the sentence when the verb closes its clause ("hat das Auto, das rot ist,
  // parkiert"), or a noun after it for an adjective. This stays a rule: the model
  // scores "Er geparkt das Auto" above "Er parkt das Auto", so asking it makes it worse.
  function verb(t, w, before, after) {
    const lower = w.toLowerCase();
    for (const [stem, repl, ge] of t.verbs) {
      if (!lower.startsWith(stem)) continue;
      const end = lower.slice(stem.length);
      if (!VERB_END.test(end)) continue;
      const plain = matchCase(w, repl + end), part = matchCase(w, ge + repl + end);
      if (!ge) return plain;
      if (/^t(er|es|em)$/.test(end)) return part;           // only ever an adjective
      if (end !== 't' && end !== 'te' && end !== 'ten') return plain;
      if (end !== 't') return NEXT_IS_NOUN.test(after) ? part : plain;
      const clause = before.slice(before.search(/[^,;:]*$/));
      // an earlier auxiliary only reaches a verb that closes a clause of its own
      // ("…, das rot ist, parkiert."), not one closing "weil er schlecht parkiert."
      const closes = /^\s*(?:[.,;:!?)"»“]|$)/.test(after) && !SUBORDINATE.test(clause);
      // "parkiert sein Auto": the possessive, not the verb
      const aux = AUX_AFTER.test(after) && !/^\s+sein\s+(?:\p{Ll}+\s+)?\p{Lu}/u.test(after);
      return aux || AUX.test(clause) || (closes && AUX.test(before)) ? part : plain;
    }
  }

  function compound(t, w) {
    const lower = w.toLowerCase();
    const caps = allCaps(w);      // "POULETBRUST" on a menu: no camel case to go by
    for (const c of t.compounds) {
      const n = c.head.length;
      if (w.length - n < 3 || !lower.startsWith(c.head) || (!caps && isUpper(w[n]))) continue;
      if (c.ex && c.ex.test(lower)) continue;
      // a Swiss diminutive at the end, "Poulet|flügeli": German "-chen"
      let rest = w.slice(n);
      const dim = diminutive(lower.slice(n));
      if (dim) rest = caps ? dim.toUpperCase() : dim;
      // a compound only where the rest is German: "Velo|station", not "Offert|ory"
      else if (!germanPart(lower.slice(n))) continue;
      // "velofreundlich" stays an adjective: "fahrradfreundlich", not "Fahrradfreundlich"
      const repl = isUpper(w[0]) ? c.repl : c.repl[0].toLowerCase() + c.repl.slice(1);
      return matchCase(w.slice(0, n), repl) + rest;
    }
  }

  // The last part of a compound as a Swiss diminutive: "spiessli", "brüstli"
  // (from Brust: the umlaut is the diminutive's, as in "-chen"), and its
  // German form: "spießchen", "brüstchen". After ch or g, a
  // "-lein" ("bächlein"). Only where the stem is a German word.
  function diminutive(rest) {
    // after -el only an "i": "Flügel|i", "Schenkel|i"; German menus keep the
    // plain word there ("Hähnchenflügel", not "-flügelchen")
    if (!L) return null;
    const el = /^(.{2,}el)is?$/.exec(rest);
    if (el && germanWord(el[1])) return el[1];
    const m = /^(.{3,}?)lis?$/.exec(rest);
    if (!m) return null;
    const stem = m[1];
    const plain = stem.replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u');
    if (![stem, plain].some(x => knownPart(x) || knownPart(fixSS(x)))) return null;
    return fixSS(stem) + (/(ch|g)$/.test(stem) ? 'lein' : 'chen');
  }

  // A part of a compound: German words, joined as German joins them, with a
  // linking s, n, e or en between ("Velo|station", "Velo|weg|netz", "Offert|en|
  // anfrage"); not "Offert|ory" or "Offert|orium", which no German words make.
  const LINK = ['', 's', 'es', 'n', 'en', 'e'];
  // Common compound tails (especially culinary loanwords on menus) that fall
  // outside lang_data.js's top-20k German word list or look French/English on
  // their own ("Poulet|filet", "Rinds|filet", "Rahm|spinat").
  const COMPOUND_PARTS = new Set((
    'filet filets keule keulen spinat frikassee medaillon medaillons ragout tatar ' +
    'mousse fond entrecote entrecôte cordonbleu piccata gyros'
  ).split(' '));
  // how clearly (log10 odds) a part no list knows must read German
  const RARE_PART = 3;
  const knownPart = w => L.german(w) || COMPOUND_PARTS.has(w);
  const readsGerman = w => { const r = L.detect(w); return r.lang === 'de' && r.margin >= RARE_PART; };
  const germanWord = w => knownPart(w) || (w.length >= 5 && readsGerman(w));
  const partCache = root.HD_CACHE ? new root.HD_CACHE.S3FIFOCache(8000) : new Map();
  function germanPart(rest) {
    if (!L) return true;
    if (partCache.has(rest)) return partCache.get(rest);
    const ok = new Array(rest.length + 1).fill(false);
    ok[rest.length] = true;
    for (let i = rest.length - 3; i >= 0; i--)
      for (let j = i + 3; j <= rest.length && !ok[i]; j++) {
        if (!knownPart(rest.slice(i, j))) continue;
        ok[i] = LINK.some(l => rest.startsWith(l, j) && ok[j + l.length]);
      }
    const res = ok[0] || LINK.some(l => l && rest.startsWith(l) && ok[l.length]) || (rest.length >= 6 && readsGerman(rest));
    if (!root.HD_CACHE && partCache.size > 5000) partCache.clear();
    partCache.set(rest, res);
    return res;
  }

  // An English word built on a German stem ("grossly", "grossed", "fussy"):
  // an ending German words never have after an ss, or one they rarely have
  // ("Messing" is brass) on a word that reads foreign.
  const ENGLISH_END = /(?:ly|ed|ness|ish)$/i, ENGLISH_MAYBE = /(?:y|ing)$/i;
  const englishForm = w => ENGLISH_END.test(w) || (ENGLISH_MAYBE.test(w) && !!L && L.detect(w).lang !== 'de');

  function fixSS(w) {
    if (!/ss/.test(w) || allCaps(w) || englishForm(w)) return w;
    const lower = w.toLowerCase();
    for (const r of ssRules) {
      if (r.ex && r.ex.test(lower)) continue;
      w = w.replace(r.re, m => m.replace('ss', 'ß'));
    }
    return w;
  }

  // Any other ss after a vowel might be ß ("Floss" -> "Floß"); let the model decide.
  function ssChoice(w) {
    const lower = w.toLowerCase();
    if (allCaps(w) || ssKeep.has(lower) || englishForm(w)) return null;
    // a kept word of 5+ letters that starts or ends it: the word's own prefixes
    // and suffixes are looked up (a dozen lookups, not one per kept word)
    for (let n = 5; n < lower.length; n++)
      if (ssKeep.has(lower.slice(0, n)) || ssKeep.has(lower.slice(-n))) return null;
    const idx = [];
    for (let i = 1; i < w.length - 1; i++)
      if (w[i] === 's' && w[i + 1] === 's' && /[aeiouäöüy]/i.test(w[i - 1])) idx.push(i);
    if (!idx.length) return null;
    const swap = at => w.slice(0, at) + 'ß' + w.slice(at + 2);
    const variants = idx.map(swap);
    if (idx.length > 1) variants.push(idx.reduceRight((s, at) => s.slice(0, at) + 'ß' + s.slice(at + 2), w));
    return { options: [w, ...variants], pick: 0, conf: CONF.spelling, key: 'ss:' + lower, cf: !ssContext.has(lower) };
  }

  const atSentenceStart = (text, at) => !text.slice(0, at).replace(/[\s"'«»„“‚‹(\[]+$/, '').match(/[^.!?]$/);

  // A word in quotes is being named, not used: «Velo», „Mass“.
  const quoted = (tokens, i) =>
    OPEN_QUOTE.test(tokens[i - 1]?.s || '') && CLOSE_QUOTE.test(tokens[i + 1]?.s || '');

  // Cues are judged on the sentence first, then the whole text, then the block
  // around it. A long note holds several sentences and "Koffer" in one of them
  // must not decide the spelling in another.
  // Both at once ("Im Keller wurde ein neuer Estrich gegossen"): the one
  // nearer the word.
  function nearCueDistance(haystack, re, word) {
    const at = haystack.indexOf(word);
    const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let best = Infinity;
    for (const m of haystack.matchAll(globalRe)) {
      best = Math.min(best, at < 0 ? m.index : Math.abs(m.index - at));
    }
    return best;
  }

  function decideCue(cue, scopes, word) {
    if (!cue) return null;
    for (const hay of scopes) {
      if (DS) {
        const res = DS.kernelCueScore(hay, cue.pro, cue.contra, word);
        if (res.verdict !== null) return res.verdict;
        continue;
      }
      const pro = cue.pro?.test(hay);
      const contra = cue.contra?.test(hay);
      if (pro && contra) return nearCueDistance(hay, cue.pro, word) <= nearCueDistance(hay, cue.contra, word) ? 1 : 0;
      if (pro) return 1;
      if (contra) return 0;
    }
    return null;
  }

  function makeEszettPiece(t, tok, ruleWord, scopes, text, isFixed = false) {
    const w = tok.w;
    const form = w.toLowerCase();
    const cueDef = t.ssCues.get(form);
    return {
      kind: 'eszett',
      word: w,
      at: tok.at,
      rule: ruleWord,
      form,
      name: [tok.at, tok.at + w.length],
      cue: decideCue(cueDef, scopes, w),
      sentenceCue: decideCue(cueDef, [scopes[0]], w),
      // Mid-sentence, capitalisation fixes the word class, and for
      // these words the word class fixes the spelling: "Aß" cannot
      // exist. Only at a sentence start is it open.
      fixed: isFixed || (!!D.ssCase?.[form] && !atSentenceStart(text, tok.at)),
      options: [...new Set([w, ruleWord])],
      pick: ruleWord === w ? 0 : 1,
    };
  }

  // An e-mail or web address is an address, not text.
  const ADDRESS = /(?:https?:\/\/|www\.)[^\s<>"«»]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|(?<![\p{L}\p{N}.-])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:ch|de|at|li|com|org|net|info|swiss)(?![\p{L}\p{N}])/gu;
  function wordPass(t, text, tokens, { context, german }) {
    const addresses = /[.@]\p{L}/u.test(text) ? [...text.matchAll(ADDRESS)].map(m => [m.index, m.index + m[0].length]) : [];
    const haystack = (context ? context + ' ' : '') + text;
    joinedOf = { joined: haystack, parts: context ? [context, text] : [text] };
    const spans = metaSentences(t, text, priorOf(t, context, text));
    const foreign = foreignRuns(t, tokens);
    let span = 0;
    // where the token's sentence starts: after the last . ! or ? before it,
    // tracked as the tokens go (searching back from each made a paragraph quadratic)
    let scan = 0, stop = -1;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok.w || quoted(tokens, i) || foreign.has(i) || addresses.some(([a, b]) => tok.at >= a && tok.at < b)) continue;
      while (span < spans.length - 1 && tok.at >= spans[span].end) span++;
      if (spans[span]?.meta) continue; // this sentence is explaining a word, or English

      const sentence = text.slice(span ? spans[span - 1].end : 0, spans[span]?.end ?? text.length);
      const scopes = [sentence, text, haystack];
      const w = tok.w;
      const lower = w.toLowerCase();

      const noun = findNoun(t, w);
      if (noun) {
        tok.noun = noun;
        // a word German also uses, with a topic that settles its sense ("Risse im
        // Estrich" is screed, "Kisten auf dem Estrich" an attic)
        tok.cue = decideCue(t.cues.get(lower), scopes, w);
        continue;
      }

      const end = tok.at + w.length;
      for (; scan <= tok.at; scan++) {
        const c = text.charCodeAt(scan);
        if (c === 46 || c === 33 || c === 63) stop = scan;
      }
      const start = stop + 1;

      // "Ich bin pressiert" is "in Eile", "Es pressiert" is "Es eilt".
      const pred = D.predicative?.[w];
      if (pred && SEIN.test(text.slice(start, tok.at).split(/[,;:]/).pop())) {
        tok.s = pred;
        continue;
      }

      const hit = lookup(t, w);
      if (hit !== undefined) {
        tok.s = matchCase(w, hit);
        if (!(GREETINGS.has(lower) && atSentenceStart(text, tok.at))) nameable(tok);
        continue;
      }

      const v = verb(t, w, text.slice(start, tok.at), text.slice(end, end + 40));
      if (v !== undefined) {
        if (typeof v === 'string') tok.s = v;
        else tok.piece = v;
        continue;
      }

      if (t.amb.has(w)) {
        if (!german && HG) {
          const hgAmb = HG.resolve(tokens, i, text);
          if (hgAmb.fixed) {
            if (hgAmb.decision === 'ß') tok.s = t.amb.get(w);
            continue;
          }
        }
        const verdict = decideCue(t.cues.get(lower), scopes, w);
        if (verdict === 1) tok.s = t.amb.get(w);          // topic settles it
        else if (verdict === null) tok.piece = { options: [w, t.amb.get(w)], pick: 0, conf: CONF.word }; // ask the model
        continue;
      }

      if (D.zuegeln.finite[lower] || D.zuegeln.participle[lower]) {
        tok.zuegeln = true;
        continue;
      }

      const compounded = compound(t, w);
      const hg = !german && compounded == null && HG ? HG.resolve(tokens, i, text) : null;
      const isFixedHomo = !!hg?.fixed;
      // Text that already spells ß chose every ss itself.
      const rule = german ? compounded
        : isFixedHomo ? (hg.decision === 'ß' ? w.replace(/ss/g, 'ß') : null)
        : ssRule(t, w, compounded, tok, text, haystack, scopes);
      // Every "ss" goes to the fine-tuned model (training/), which decides them
      // from context; the rules' answer is shown first and stands wherever the
      // model is off, unsure, or the word was rebuilt from a Swiss compound.
      if (!german && compounded == null && !allCaps(w) && /ss/.test(w) && !contrasted(haystack, w, w.replace(/ss/g, 'ß'))) {
        const ruleWord = typeof rule === 'string' ? rule : w;
        tok.piece = makeEszettPiece(t, tok, ruleWord, scopes, text, isFixedHomo);
        continue;
      }
      if (typeof rule === 'string') {
        tok.s = rule;
        nameable(tok);
      } else if (rule) {
        tok.piece = rule;
      }
    }
  }

  // A capitalised word the rules changed could be part of a name: "Heiligen-Geist-
  // Spital", "Lucie Poulet", "Kinderspital Zürich". The change becomes a piece the
  // eszett model can veto, since the same pass also marks names (training/names_data.py).
  // A greeting opening a sentence is no name, whatever the model makes of it:
  // "Grüezi! Ich habe mein Velo …" was a place to it at 0.89. Inside a name
  // ("Café Grüezi", "Hotel Sali") it comes after another word, and is asked.
  const GREETINGS = new Set(['grüezi', 'grüessech', 'salü', 'sali', 'hoi', 'servus', 'merci', 'adieu', 'tschau']);
  function nameable(tok, piece) {
    if (!isUpper(tok.w[0])) return piece;
    if (!piece) {
      if (tok.s === tok.w) return;
      piece = { options: [tok.s], pick: 0, rank: false };
      tok.piece = piece;
    }
    piece.name = [tok.at, tok.at + tok.w.length];
    return piece;
  }

  // Non-overlapping "ss" pairs in a word, as the model was trained to see them.
  function ssPairs(w) {
    const out = [];
    for (let i = 0; i < w.length - 1;) {
      if (w[i] === 's' && w[i + 1] === 's') { out.push(i); i += 2; } else i++;
    }
    return out;
  }

  // What the rules alone make of an ss-word: a replacement string, a choice for
  // the general model, or null to leave it.
  function ssRule(t, w, compounded, tok, text, haystack, scopes) {
    if (D.ssWords?.[w]) return D.ssWords[w];
    const cased = D.ssCase?.[w.toLowerCase()];
    if (cased) {
      // A capitalised word mid-sentence is the noun; lowercase is the verb.
      const noun = isUpper(w[0]) && !atSentenceStart(text, tok.at);
      return matchCase(w, noun ? cased.upper : cased.lower);
    }
    const s = fixSS(compounded ?? w);
    // Both spellings in one text means they are being contrasted ("Masse" vs
    // "Maße"), so touching either one wrecks the comparison.
    if (s !== w) return contrasted(haystack, w, s) ? null : s;
    const c = ssChoice(w);
    if (!c || c.options.some(o => o !== w && contrasted(haystack, w, o))) return null;
    // "die Masse des Fensters" is about measurements, "die Masse strömte" is a
    // crowd. The topic decides where it can; otherwise the general model does.
    const verdict = decideCue(t.ssCues.get(w.toLowerCase()), scopes, w);
    if (verdict === 1) return matchCase(w, c.options[1]);
    return verdict === null ? c : null;
  }

  // ---------- noun phrases, relative pronouns, pronouns ----------

  const isSpace = tk => tk && !tk.w && /^[  ]+$/.test(tk.s);
  const free = tk => tk && tk.w && tk.piece === undefined && !tk.noun && !tk.skip;

  function setSpan(tokens, a, b, piece) {
    tokens[a].piece = piece;
    tokens[a].spanEnd = b;
    for (let x = a + 1; x <= b; x++) tokens[x].skip = true;
  }

  function fallbackNoun(e, { noun, prefix }, w) {
    const plural = e.sPl.some(p => p === noun || p + 'n' === noun) && e.gPl;
    const g = plural ? e.gPl : e.gLemma;
    const words = [...e.gWords.map(x => x.replace(/\+$/, 'e')), prefix ? prefix + g.toLowerCase() : g].join(' ');
    return allCaps(w) ? words.toUpperCase() : words;
  }

  // Dictionary words that are also ordinary German ("am Rande", "der Store"),
  // from a web crawl (training/german_too.py).
  const GERMAN_TOO = new Set(root.HD_GERMAN_TOO || []);

  // An uninflected word between an article and its adjectives: "der eidgenössisch
  // anerkannten Maturität", "einer gut bestandenen Matura".
  const ADVERB_END = /(?:isch|lich|ig|bar|sam|haft|los|voll)$/;
  const ADVERBS = new Set(('gut neu frisch schön fein hoch tief lang kurz stark leicht schwer halb bereits schon bisher speziell extra eigens gross groß ' +
    'soeben eben gerade kürzlich jüngst erst zuletzt zuvor vorher damals gestern heute jetzt nun einst längst mal etwas').split(' '));
  // "die daraus folgende Limite", "das dafür nötige Billett"
  const PRONOMINAL = /^(?:da|dar|hier|wo)(?:an|auf|aus|bei|durch|für|gegen|hinter|in|mit|nach|neben|über|um|unter|von|vor|zu|zwischen)$/;
  const isAdverb = s => !isUpper(s[0]) && !M.PREP[s] && (INTENSIFIERS.has(s) || ADVERBS.has(s) || ADVERB_END.test(s) || PRONOMINAL.test(s));

  // "eine auf Sie zugeschnittene Offerte", "das auf dem Tisch liegende Billett":
  // an article, a phrase with a preposition in it, then the adjectives. Taken only
  // when article, adjectives and noun agree, so "dem" inside "auf dem Tisch" is not.
  function farDet(tokens, from, e, adjs, noun) {
    let words = 0, sawPrep = false;
    for (let x = from - 1; x >= 0 && words < 8; x--) {
      const tk = tokens[x];
      if (!tk.w) { if (/[.,;:!?()«»"„“”]/.test(tk.s)) return null; continue; }
      if (tk.noun || tk.skip || (tk.piece && tk.piece.kind !== 'eszett')) return null;
      words++;
      const d = tk.piece ? null : M.parseDet(tk.s);
      if (d && !d.prep && sawPrep && M.rewrite(e, { det: d, prep: null, adjs, noun: noun.noun, prefix: noun.prefix }).length)
        return { det: d, at: x };
      if (M.PREP[tk.s.toLowerCase()] || d?.prep) sawPrep = true;
    }
    return null;
  }

  // A word inside a noun phrase that is rewritten as a whole. An adjective there
  // may hold an ss the eszett model would otherwise decide ("die grosse
  // Offerte"); inside the phrase its spelling comes from the rules.
  const inPhrase = tk => free(tk) || (tk && tk.piece?.kind === 'eszett' && !tk.skip);
  const ruleSS = tk => tk.piece?.kind === 'eszett' ? tk.piece.rule : tk.s;

  function collectPhraseModifiers(tokens, head, isModifier, entry, nounInfo, text) {
    let det = null, detIdx = -1;
    const adjs = [], adjIdx = [];
    let k = head, adverbs = 0;
    // "ein grosser, wichtiger Entscheid", "ein guter und wichtiger Entscheid": the
    // adjective before the comma or "und" agrees too, given an article before it all
    let single = null;
    const listed = () => {
      const at = /^,[ \u00a0]+$/.test(tokens[k - 1]?.s ?? '') ? k - 2
        : isSpace(tokens[k - 1]) && /^(?:und|oder|aber)$/.test(tokens[k - 2]?.w ?? '') && isSpace(tokens[k - 3]) ? k - 4 : -1;
      const s = at >= 0 && inPhrase(tokens[at]) ? tokens[at].s : '';
      if (!s || isUpper(s[0]) || NON_ADJ.has(s) || M.parseDet(s) || M.splitAdj(s)?.end !== M.splitAdj(adjs[0]).end) return false;
      single ??= adjs.length;
      adjs.unshift(s);
      adjIdx.unshift(at);
      adverbs = 0;
      k = at;
      return true;
    };

    while (!isModifier) {
      if (adjs.length && listed()) continue;
      if (!isSpace(tokens[k - 1]) || !inPhrase(tokens[k - 2])) break;
      const prevTok = tokens[k - 2];
      const s = prevTok.s;
      const d = prevTok.piece ? null : M.parseDet(s);
      if (d) { det = d; detIdx = k - 2; break; }
      if (adjs.length && adverbs < 2 && isAdverb(s)) { adverbs++; k -= 2; continue; }
      // capitalised only where it opens a sentence ("Grosse Offerte für alle")
      const candidate = isUpper(s[0]) && atSentenceStart(text, prevTok.at) ? s.toLowerCase() : s;
      if (!isUpper(candidate[0]) && !NON_ADJ.has(candidate) && M.splitAdj(candidate)) {
        adjs.unshift(candidate);
        adjIdx.unshift(k - 2);
        adverbs = 0;
        k -= 2;
        continue;
      }
      break;
    }

    if (!det && single !== null) {
      adjs.splice(0, adjs.length - single);
      adjIdx.splice(0, adjIdx.length - single);
    }
    if (!det && adjs.length) {
      const far = farDet(tokens, adjIdx[0], entry, adjs, nounInfo);
      if (far) { det = far.det; detIdx = far.at; }
    }
    return { det, detIdx, adjs, adjIdx };
  }

  function phraseFirstIndex(det, detIdx, adjs, adjIdx, head) {
    if (det) return detIdx;
    if (adjs.length) return adjIdx[0];
    return head;
  }

  function hasPluralNumeralBefore(tokens, startIdx, det) {
    if (det) return null;
    const prevWord = tokens[startIdx - 2]?.w?.toLowerCase();
    const prevSpan = (tokens[startIdx - 2]?.s ?? '') + (tokens[startIdx - 1]?.s ?? '');
    if (NUMERALS.has(prevWord) || /(?:^|\D)(?:[2-9]|\d{2,})\s*$/.test(prevSpan)) return 'pl';
    return null;
  }

  function buildNounPhrasePiece(orig, options, pick, keepOriginal) {
    if (keepOriginal) return { options: [orig, ...options], pick: 1 + pick, conf: CONF.word };
    if (options.length === 1) return { options, pick: 0, rank: false };
    return { options, pick, conf: CONF.form };
  }

  function npPass(tokens, text, opts) {
    const once = (e, prev) => {
      const w = e.gWords[0]?.replace(/\+$/, '');
      return w && prev && M.splitAdj(prev.toLowerCase())?.stem === w ? { ...e, gWords: e.gWords.slice(1) } : e;
    };
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok.noun || tok.skip) continue;
      const e = tok.noun.e = once(tok.noun.e, isSpace(tokens[i - 1]) ? tokens[i - 2]?.w : null);
      // A topic cue settles a word German also uses; without one the general
      // model may keep the original. The model judges only how a sentence
      // sounds, and on hand-labelled .ch sentences its margins did not separate
      // Estrich the attic from Estrich the screed, nor the two kinds of Peperoni.
      // The form decides, not the lemma: "Store" is German too, the plural
      // "Storen" only Swiss.
      const alsoGerman = tok.cue !== 1 && GERMAN_TOO.has(tok.w);
      // A word German also uses is meant as German unless the text is Swiss:
      // written in German spelling (ß), or with nothing Swiss in it.
      if ((alsoGerman && !opts.swiss) || tok.cue === 0) { tok.noun = null; continue; }

      // "das Sasara-Tram", "die Werbe-Trams": the article agrees with the last part.
      let head = i;
      while (tokens[head - 1]?.s === '-' && inPhrase(tokens[head - 2])) head -= 2;

      // "der Töff-Crack", "das Tram- und Busangebot": a first part only changes its
      // word, the article belongs to the last.
      const dash = tokens[i + 1]?.w ? '' : tokens[i + 1]?.s ?? '';
      const modifier = dash === '-' ? !!tokens[i + 2]?.w : /^-\s/.test(dash);

      let { det, detIdx, adjs, adjIdx } = collectPhraseModifiers(tokens, head, modifier, e, tok.noun, text);
      const first = phraseFirstIndex(det, detIdx, adjs, adjIdx, head);

      let prep = det?.prep ?? null;
      if (!prep && isSpace(tokens[first - 1]) && free(tokens[first - 2]) && M.PREP[tokens[first - 2].s.toLowerCase()]) {
        prep = tokens[first - 2].s.toLowerCase();
      }

      // Without an article or a preposition these may not be adjectives at all
      // ("wir senden Offerten"). Where they agree with the noun as adjectives,
      // the agreeing German forms come first and the model may keep them as they
      // were: "verbindliche Offerte" -> "verbindliches Angebot".
      let bare = null;
      if (!det && !prep) {
        if (adjs.length) bare = { adjs, adjIdx };
        adjs = [];
        adjIdx = [];
      }

      const np = { det, prep, noun: tok.noun.noun, prefix: tok.noun.prefix };
      const startForNum = phraseFirstIndex(det, detIdx, adjs, adjIdx, head);
      let outs = modifier ? [] : M.rewrite(e, { ...np, adjs, num: hasPluralNumeralBefore(tokens, startForNum, det) });
      if (bare && !modifier) {
        const agreeing = M.rewrite(e, { ...np, adjs: bare.adjs, num: hasPluralNumeralBefore(tokens, bare.adjIdx[0], det) });
        if (agreeing.some(o => o.adjs.some((a, j) => a !== bare.adjs[j]))) {
          ({ adjs, adjIdx } = bare);
          outs = [...agreeing, ...outs.map(o => ({ ...o, adjs }))];
        }
      }

      if (!outs.length && !modifier && det && /en$/.test(tok.w) && /^(?:das|dem)$/.test(det.form) && !tok.noun.prefix) { tok.noun = null; continue; }
      if (!outs.length) {
        const fallback = fallbackNoun(e, tok.noun, tok.w);
        if (alsoGerman) nameable(tok, tok.piece = { options: [tok.w, fallback], pick: 1, conf: CONF.word });
        else { tok.s = fallback; nameable(tok); }
        continue;
      }

      const start = phraseFirstIndex(det, detIdx, adjs, adjIdx, head);
      // A preposition written apart from its article joins the phrase where it
      // must change: "in der Offerte" becomes "im Angebot", as German contracts
      // wherever it can; "in den Estrich" becomes "auf den Dachboden".
      const sep = det && !det.prep && prep ? detIdx - 2 : -1;
      const formatLead = o => {
        const targetPrep = e.inAuf && prep === 'in' ? 'auf' : prep;
        const joined = M.contract(targetPrep, o.det);
        if (joined && !M.contract(prep, det.form)) return joined;
        return targetPrep + tokens[sep + 1].s + matchCase(tokens[detIdx].s, o.det);
      };
      const origLead = sep >= 0 ? tokens.slice(sep, detIdx + 1).map(tk => tk.s).join('').toLowerCase() : '';
      const needSep = sep >= 0 && outs.some(o => formatLead(o).toLowerCase() !== origLead);
      const from = needSep ? sep : start;

      const renderOut = o => {
        let s = '';
        for (let x = from; x <= i; x++) {
          const tk = tokens[x];
          if (needSep && x === sep) {
            s += matchCase(tk.s, formatLead(o));
            x = detIdx;
          } else if (x === detIdx) {
            s += matchCase(tk.s, o.det);
          } else if (adjIdx.includes(x)) {
            s += matchCase(tk.s, fixSS(o.adjs[adjIdx.indexOf(x)]));
          } else if (x === i) {
            s += allCaps(tk.w) ? o.noun.toUpperCase() : o.noun;
          } else {
            s += tk.w ? ruleSS(tk) : tk.s;
          }
        }
        return s;
      };

      const options = [...new Set(outs.map(renderOut))];
      // Without an article, a Swiss noun that is the same in both numbers
      // ("Lauch und Rüebli", "Kaffee und Gipfeli") is most likely plural: German
      // would put an article before a singular.
      const pl = !det && outs.some(o => o.num === 'sg') ? outs.find(o => o.num === 'pl') : null;
      const pick = pl ? options.indexOf(renderOut(pl)) : 0;
      // The original stays a candidate where it may be German after all: a word
      // German also uses, or a bare noun opening a sentence, where German puts
      // verbs ("Entscheide dich"). The model keeps it only when clearly better.
      const bareStart = !det && !adjs.length && atSentenceStart(text, tokens[head].at);
      const orig = tokens.slice(from, i + 1).map(tk => tk.w ?? tk.s).join('');
      const piece = buildNounPhrasePiece(orig, options, pick, alsoGerman || bareStart);

      setSpan(tokens, from, i, piece);
      nameable(tok, piece);
      followUps(tokens, i, outs[0].oldCell, outs[0].cell, piece);
    }
  }

  // After a gender change, words referring back have to follow: "der Entscheid,
  // der …" -> "die Entscheidung, die …", and "… Er war knapp." -> "… Sie war knapp."
  // German pronouns agree with their antecedent's gender, so this is a rule; the
  // model is no help here (it prefers the old pronoun even when nothing matches it).
  // Stop at the first other noun, which could be the real antecedent.
  function attachDependentPronoun(tk, forms, dep, extra) {
    if (forms.length === 1) {
      tk.piece = { options: forms, pick: 0, rank: false, dep };
    } else {
      tk.piece = { options: forms, pick: 0, conf: CONF.form, dep, ...extra };
    }
  }

  function rewriteRelativePronoun(tokens, nounIdx, oldCell, newCell, dep) {
    if (!tokens[nounIdx + 1] || tokens[nounIdx + 1].w || !/^,\s*$/.test(tokens[nounIdx + 1].s)) return;
    let r = nounIdx + 2;
    if (tokens[r]?.w && M.PREP[tokens[r].s.toLowerCase()] && isSpace(tokens[r + 1])) r += 2;
    const tk = tokens[r];
    const genitive = /^(?:dessen|deren)$/i.test(tk?.w ?? '') && !tk.skip;
    if (!free(tk) && !genitive) return;
    const forms = [...new Set(M.relMap(tk.s, oldCell, newCell).map(f => matchCase(tk.s, f)))].filter(f => f !== tk.s);
    const nounNext = isSpace(tokens[r + 1]) && tokens[r + 2]?.w && isUpper(tokens[r + 2].w[0]) && !POLITE.has(tokens[r + 2].w);
    // a noun after it means "das" was an article; several forms: model picks the case
    if (forms.length && (genitive || !nounNext)) attachDependentPronoun(tk, forms, dep);
  }

  function rewriteAnaphoricPronouns(tokens, nounIdx, oldCell, newCell, dep) {
    let sentenceEnds = 0, blocked = false, wordsInSentence = 0, newClause = false;
    for (let x = nounIdx + 1; x < tokens.length; x++) {
      const tk = tokens[x];
      if (!tk.w) {
        const n = (tk.s.match(/[.!?](?:\s|$)/g) || []).length; // not "1.250.000"
        if (n) {
          sentenceEnds += n;
          if (sentenceEnds >= 2) break;
          blocked = false;
          wordsInSentence = 0;
        }
        if (/[,;:()–—]/.test(tk.s)) newClause = true;
        continue;
      }
      const first = wordsInSentence === 0;
      wordsInSentence++;
      if (CONJUNCTIONS.has(tk.w.toLowerCase())) newClause = true;
      // an ss-word ("dass", "muss") is no noun, unless capitalised mid-sentence
      if (tk.piece?.kind === 'eszett' && !tk.skip) {
        if (isUpper(tk.w[0]) && !first) blocked = true;
        continue;
      }
      if (!free(tk)) { blocked = true; continue; } // another noun of ours
      if (!first && POLITE.has(tk.w)) continue;    // "Sie" mid-sentence is the reader, not the noun

      const forms = [...new Set(M.pronMap(tk.s, oldCell, newCell).map(f => matchCase(tk.s, f)))].filter(f => f !== tk.s);
      if (!forms.length) {
        if (isUpper(tk.w[0]) && !first) blocked = true; // some other noun it may refer to
        continue;
      }
      // In the next sentence only a pronoun that opens it continues the topic.
      // "… auf dem Trottoir. Weil es so heiss war" is about the weather, not the pavement.
      if (blocked || (sentenceEnds && !first)) continue;
      // A pronoun in the noun's own clause cannot refer to it: in "Wegen dem
      // Entscheid ärgert er sich" he is a person. It needs a new clause first.
      if (!sentenceEnds && !newClause) continue;
      if (tk.s.toLowerCase() === 'es' && impersonal(tokens, x)) continue;
      attachDependentPronoun(tk, forms, dep, { ctx: 2 }); // several forms: model picks the case
    }
  }

  // When a subject/topic noun changes grammatical gender between {m, n} and f
  // ("Der Entscheid und seine Folgen" -> "Die Entscheidung und ihre Folgen"),
  // update possessive determiners referring back to it, provided no competing
  // subject or noun intervenes and never touching polite mid-sentence "Ihr*".
  const CLAUSE_SUBJ = new Set(['ich', 'du', 'er', 'sie', 'es', 'wir', 'ihr', 'man']);
  function isClauseTopicNoun(tokens, nounIdx) {
    let cur = nounIdx - 1;
    // Walk back past our own NP span
    while (cur >= 0 && tokens[cur].skip) cur--;
    if (cur >= 0 && tokens[cur].spanEnd >= nounIdx) cur--;
    for (let x = cur; x >= 0; x--) {
      const tk = tokens[x];
      if (!tk.w) {
        if (/[.!?;\n]/.test(tk.s)) return true;
        continue;
      }
      const low = tk.w.toLowerCase();
      if (CLAUSE_SUBJ.has(low)) return false;
      // Another noun before us in the same clause means we may not be the possessor
      if (isUpper(tk.w[0]) && x > 0 && !/^[.!?;\n\s]*$/.test(tokens[x - 1].s || '')) return false;
    }
    return true;
  }

  function nextNounFollows(tokens, idx) {
    let k = idx + 1;
    for (let steps = 0; steps < 3 && k < tokens.length; steps++) {
      if (!isSpace(tokens[k])) return false;
      const w = tokens[k + 1];
      if (!w?.w) return false;
      if (isUpper(w.w[0])) return true;
      if (!M.splitAdj(w.w)) return false;
      k += 2;
    }
    return false;
  }

  function rewritePossessiveDeterminers(tokens, nounIdx, oldCell, newCell, dep) {
    if (!DS || !isClauseTopicNoun(tokens, nounIdx)) return;
    for (let x = nounIdx + 1; x < tokens.length; x++) {
      const tk = tokens[x];
      if (!tk.w) {
        if (/[,.;!?\n]/.test(tk.s)) break;
        continue;
      }
      if (!free(tk)) break;
      if (POLITE.has(tk.w)) continue;
      const forms = DS.possessiveMap(tk.s, oldCell, newCell).map(f => matchCase(tk.s, f)).filter(f => f !== tk.s);
      if (forms.length && nextNounFollows(tokens, x)) {
        attachDependentPronoun(tk, forms, dep);
        break;
      }
      if (isUpper(tk.w[0])) break; // an intervening noun blocks possessive ownership
    }
  }

  function followUps(tokens, i, oldCell, newCell, dep) {
    if (oldCell === newCell) return;
    // A pronoun only changes because the noun did; if the noun turns out to be
    // part of a name and is kept, so is the pronoun.
    rewriteRelativePronoun(tokens, i, oldCell, newCell, dep);
    if (oldCell === 'p' || newCell === 'p') return;
    rewritePossessiveDeterminers(tokens, i, oldCell, newCell, dep);
    rewriteAnaphoricPronouns(tokens, i, oldCell, newCell, dep);
  }

  // True when the text already shows both spellings, i.e. it is comparing them.
  // A word stands alone in the text exactly when it is one of the text's runs
  // of letters, so a word made of letters is looked up among them: the runs
  // are collected once per text, not searched for word by word.
  // Latin letters only, where lower case and the regex's case folding agree
  // (ſ folds to s); any other word is searched for as before.
  const LETTERS = /^(?:[A-Za-z\u00C0-\u024F\u1E9E](?<=\p{L}))+$/u;
  const caseKey = w => w.toLowerCase().replace(/ſ/g, 's');
  // A text's runs, the last few texts kept: a page's or a block's context is
  // the same for all its paragraphs. No run crosses the space that joins
  // context and text, so the runs of the two are those of each (joinedOf).
  const runSets = new Map();
  function runsIn(str) {
    let set = runSets.get(str);
    if (!set) {
      set = new Set((str.match(/\p{L}+/gu) || []).map(caseKey));
      runSets.set(str, set);
      if (runSets.size > 8) runSets.delete(runSets.keys().next().value);
    }
    return set;
  }
  let joinedOf = null;             // { joined, parts }: the haystack wordPass made, and what of
  function contrasted(haystack, from, to) {
    if (from === to) return false;
    if (LETTERS.test(to)) {
      const key = caseKey(to);
      return joinedOf?.joined === haystack ? joinedOf.parts.some(p => runsIn(p).has(key)) : runsIn(haystack).has(key);
    }
    return new RegExp(`(?<!\\p{L})${to}(?!\\p{L})`, 'iu').test(haystack);
  }

  // "es" in "weil es keinen Veloweg gab" or "es droht eine Geldstrafe" refers to
  // nothing — an impersonal verb, or the real subject following as an indefinite
  // noun phrase. Look to the end of the clause.
  function impersonal(tokens, x) {
    for (let y = x + 1; y < tokens.length; y++) {
      if (!tokens[y].w) { if (/[,.;:!?]/.test(tokens[y].s)) return false; continue; }
      const w = tokens[y].w.toLowerCase();
      if (IMPERSONAL.has(w) || INDEF.test(w)) return true;
    }
    return false;
  }

  // ---------- zügeln (separable "umziehen") ----------

  function spanText(tokens, a, b, over = {}) {
    let s = '';
    for (let x = a; x <= b; x++) {
      if (tokens[x].skip && !(x in over)) continue;
      s += x in over ? over[x] : pieceText(tokens[x].piece ?? tokens[x].s);
    }
    return s;
  }

  function rewriteZuegelnParticiple(tokens, i, tok, Z) {
    const repl = matchCase(tok.w, Z.participle[tok.w.toLowerCase()]);
    let a = i - 1;
    while (a >= 0 && !(tokens[a].w && Z.aux[tokens[a].s.toLowerCase()]) && (tokens[a].w || !/[.!?]/.test(tokens[a].s))) a--;
    const aux = a >= 0 && tokens[a].w && Z.aux[tokens[a].s.toLowerCase()];
    if (aux && !tokens.slice(a, i).some(tk => tk.spanEnd >= i)) {
      const swapped = spanText(tokens, a, i, { [a]: matchCase(tokens[a].s, aux), [i]: repl });
      setSpan(tokens, a, i, { options: [spanText(tokens, a, i), swapped], pick: 0, conf: CONF.grammar });
    } else {
      tok.piece = { options: [tok.w, repl], pick: 0, conf: CONF.grammar };
    }
  }

  function rewriteZuegelnFinite(tokens, i, tok, Z) {
    const lower = tok.w.toLowerCase();
    const form = Z.finite[lower];
    let c = i + 1;
    while (c < tokens.length && (tokens[c].w || !/[.,;:!?()]/.test(tokens[c].s))) c++;
    let last = c - 1;
    while (last > i && !tokens[last].w) last--;
    while (tokens[last]?.skip) last++; // don't cut through a noun phrase

    const prev = tokens[i - 2];
    if (last === i && lower === 'zügeln' && isSpace(tokens[i - 1]) && prev?.w?.toLowerCase() === 'zu' && prev.piece === undefined) {
      setSpan(tokens, i - 2, i, { options: [spanText(tokens, i - 2, i), matchCase(prev.w, 'umzuziehen')], pick: 0, conf: CONF.grammar });
    } else if (last === i) {
      tok.piece = { options: [...new Set([tok.w, matchCase(tok.w, 'um' + form), matchCase(tok.w, form) + ' um'])], pick: 0, conf: CONF.grammar };
    } else {
      const moved = spanText(tokens, i, last, { [i]: matchCase(tok.w, form) }) + ' um';
      setSpan(tokens, i, last, { options: [spanText(tokens, i, last), moved], pick: 0, conf: CONF.grammar });
    }
  }

  function zuegelnPass(tokens) {
    const Z = D.zuegeln;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok.zuegeln || tok.skip) continue;
      if (Z.participle[tok.w.toLowerCase()]) rewriteZuegelnParticiple(tokens, i, tok, Z);
      else rewriteZuegelnFinite(tokens, i, tok, Z);
    }
  }


  // ---------- Swiss grammar ----------

  const PARTICIPLE = /(?:^|[^\p{L}])ge\p{Ll}+(?:t|en)(?![\p{L}])/u;

  // Clause around token i, as text, for looking at what a construction contains.
  function clauseText(tokens, i, back) {
    let a = i, b = i;
    while (a > 0 && (tokens[a - 1].w || !/[.,;:!?]/.test(tokens[a - 1].s))) a--;
    while (b < tokens.length - 1 && (tokens[b + 1].w || !/[.,;:!?]/.test(tokens[b + 1].s))) b++;
    if (!back) a = i;
    return { a, b, text: tokens.slice(a, b + 1).map(tk => tk.piece !== undefined ? pieceText(tk.piece) : tk.s).join('') };
  }

  // "Ich bin gesessen" -> "Ich habe gesessen": position verbs take haben.
  // "gelegen" is also an adjective ("Das Hotel ist ruhig gelegen", "Mir ist daran
  // gelegen"), so there the model chooses and the original is the default.
  function sein2habenPass(tokens) {
    const { forms, participles, alsoAdjective = [] } = D.syntax.sein2haben;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!free(tok)) continue;
      const swap = forms[tok.s.toLowerCase()];
      if (!swap) continue;
      const { text } = clauseText(tokens, i);
      const words = text.toLowerCase().split(/[^\p{L}]+/u);
      const found = participles.filter(pp => words.includes(pp));
      if (!found.length) continue;
      const swapped = matchCase(tok.s, swap);
      if (found.every(pp => alsoAdjective.includes(pp))) tok.piece = { options: [tok.s, swapped], pick: 0, conf: CONF.position };
      else tok.s = swapped;
    }
  }

  // Existential "es hat ..." -> "es gibt ...", and "Tische frei" -> "freie Tische".
  function esHatPass(tokens) {
    const { esHat, fronted } = D.syntax;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!free(tok)) continue;
      const swap = esHat[tok.s.toLowerCase()];
      if (!swap) continue;
      const isEs = w => w && w.w && w.s.toLowerCase() === 'es';
      const { a } = clauseText(tokens, i, true);
      let firstWord = a;
      while (firstWord < i && !tokens[firstWord].w) firstWord++;
      // "es hat …", "hat es …?" where the verb opens the clause, or "hat es"
      // after a place or time ("Im Kühlschrank hat es noch Milch"). In "Sie hat
      // es eilig" the subject is "sie", so it is an ordinary "haben".
      const opener = tokens[firstWord]?.w?.toLowerCase();
      const setting = !!opener && firstWord < i && (M.PREP[opener] || M.parseDet(opener)?.prep || SETTINGS.has(opener));
      if (!isEs(tokens[i - 2]) && !((firstWord === i || setting) && isEs(tokens[i + 2]))) continue;
      const { b, text: rest } = clauseText(tokens, i);
      if (PARTICIPLE.test(rest)) continue;               // "es hat geregnet" is a perfect
      const swapped = spanText(tokens, i, b, { [i]: matchCase(tok.s, swap) });
      const options = [spanText(tokens, i, b), swapped];
      // "gibt ... Tische frei" also exists as "gibt ... freie Tische"
      const m = new RegExp('^(.*?)([A-ZÄÖÜ][A-Za-zäöüßÄÖÜ]+)\\s+(' + fronted.join('|') + ')\\b(.*)$').exec(swapped);
      if (m)
        for (const end of ['e', 'en', 'er', 'es', 'em'])
          options.push(`${m[1]}${m[3]}${end} ${m[2]}${m[4]}`);
      // Without the model the rules' "es gibt" stands; the model must find it
      // clearly better than the original, with the sentence before in view,
      // since "es" may be a thing mentioned there.
      setSpan(tokens, i, b, { options: [...new Set(options)], pick: options.length > 2 ? 2 : 1, def: 0,
                              conf: CONF.existential, ctx: 2 });
    }
  }

  // "Der Kollege, wo mir hilft" -> "der mir hilft". After a place or a time,
  // "wo" is ordinary German and stays. The last part of a compound decides:
  // "Wohnort" is a place, "Tagesmutter" is not.
  const LOCATIVE = /^(?:in|an|auf|unter|über|vor|hinter|neben|zwischen|bei)$/i;
  const SUBJECT = new Set(['ich', 'du', 'er', 'sie', 'es', 'wir', 'ihr', 'man']);
  // Does the clause after "wo" have a subject of its own ("wo er arbeitet",
  // "wo neue Sätze gefunden wurden")? Without one, "wo" is the subject itself
  // ("wo mir hilft"), and so a relative pronoun. A noun in a prepositional
  // phrase ("am Montag") is no subject.
  function ownSubject(tokens, i) {
    for (let j = i + 1; j < tokens.length; j++) {
      const t = tokens[j];
      if (!t.w) { if (/[,;:.!?]/.test(t.s)) return false; continue; }
      if (SUBJECT.has(t.w.toLowerCase())) return true;
      if (!isUpper(t.w[0])) continue;
      let k = j - 2;                                     // before its determiner and adjectives
      while (k > i && tokens[k].w && (M.parseDet(tokens[k].w) && !M.parseDet(tokens[k].w).prep || M.splitAdj(tokens[k].w))) k -= 2;
      const before = k > i && tokens[k].w?.toLowerCase();
      if (!before || !(M.PREP[before] || M.parseDet(before)?.prep)) return true;
    }
    return false;
  }
  function woPass(tokens) {
    const keep = new RegExp('(?:' + D.syntax.woKeep + ')$', 'i');
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!free(tok) || tok.s.toLowerCase() !== 'wo') continue;
      if (!tokens[i - 1] || tokens[i - 1].w || !/,\s*$/.test(tokens[i - 1].s)) continue;
      let n = i - 2;                                     // the noun before the comma
      while (n >= 0 && !tokens[n].w) n--;
      const noun = tokens[n];
      if (!noun || !isUpper(noun.s[0]) || keep.test(noun.s)) continue;
      let d = n - 2;                                     // its determiner, maybe after adjectives
      let det = null;
      while (d >= 0 && tokens[d].w) {
        det = M.parseDet(tokens[d].s);
        if (det || !M.splitAdj(tokens[d].s)) break;
        d -= 2;
      }
      if (!det) continue;
      const cells = M.detCells(det);
      const forms = [...new Set(cells.flatMap(({ cell }) => [0, 1, 2].map(c => M.REL[cell][c])))];
      if (!forms.length) continue;
      // in a place the noun names ("in der Forschung, wo neue Sätze …"): a
      // dative after a preposition of place, and a clause with a subject of its
      // own; "wo" is German there too. "Bei der Familie, wo nett ist" has none.
      // The model may still choose the pronoun.
      let p = d - 1;
      while (p >= 0 && !tokens[p].w) p--;
      const place = p >= 0 && LOCATIVE.test(tokens[p].s) && /^(?:dem|der|einem|einer)$/i.test(tokens[d].s) && ownSubject(tokens, i);
      tok.piece = { options: [...forms, tok.s], pick: place ? forms.length : 0, conf: CONF.form };
    }
  }

  // ---------- rendering and model hand-off ----------

  // Kept as written: part of a name, or a pronoun that only changed because its
  // noun did, when that noun is kept (a name, or the model preferred the original).
  const kept = p => p.named || (p.dep && pieceText(p.dep) === p.dep.orig);
  function pieceText(p) {
    if (typeof p === 'string') return p;
    return kept(p) ? p.orig : p.options[p.pick];
  }
  const renderPieces = pieces => pieces.map(pieceText).join('');

  function render(tokens, fixed, source) {
    const pieces = [];
    for (let x = 0; x < tokens.length; x++) {
      const tk = tokens[x];
      if (tk.skip) continue;
      const end = tk.spanEnd ?? x;
      const orig = tokens.slice(x, end + 1).map(t2 => t2.w ?? t2.s).join('');
      const piece = tk.piece ?? tk.s;
      if (typeof piece === 'object') { piece.orig = orig; piece.at = tk.at; pieces.push(piece); }
      else {
        if (piece !== orig) fixed++;
        if (typeof pieces[pieces.length - 1] === 'string') pieces[pieces.length - 1] += piece;
        else pieces.push(piece);
      }
    }
    pieces.source = source;   // the text the eszett model reads, with every token's offset
    return { text: renderPieces(pieces), changes: fixed + countChoices(pieces), fixed, pieces };
  }

  // How many choices currently differ from the original text.
  const countChoices = pieces =>
    pieces.filter(p => typeof p === 'object' && pieceText(p) !== p.orig).length;

  // A text's choices, with where each sits in the converted text.
  function choicesOf(pieces) {
    const out = [];
    let at = 0;
    for (const p of pieces || []) {
      const text = typeof p === 'string' ? p : renderPieces([p]);
      if (typeof p === 'object') out.push([at, at + text.length, p]);
      at += text.length;
    }
    return out;
  }

  // Why the converted text's a to b reads `to` where the original read `from`,
  // for the card shown over a changed word: a rule, the model's pick (and what
  // it picked over), or the ss/ß spelling. opts: the mode and whether the model
  // is on (llm) and has answered for this text (ranked).
  function explain(pieces, a, b, from, to, { mode = 'hamburg', llm = true, ranked = false } = {}) {
    const p = choicesOf(pieces).find(([s, e]) => s < b && e > a)?.[2];
    const over = p && p.kind !== 'eszett' && p.rank !== false
      ? [...new Set(p.options.filter((o, i) => i !== p.pick && o !== to && o.trim()))] : [];
    if (over.length) {
      const list = over.slice(0, 3).map(o => `„${o.trim()}“`).join(', ') + (over.length > 3 ? ' …' : '');
      let prefix;
      if (!llm) prefix = "The rules' pick (model off), over ";
      else if (ranked) prefix = "The model's pick, over ";
      else prefix = "The rules' pick (the model hasn't checked it yet), over ";
      return prefix + list;
    }
    if (from.replace(/ss/g, 'ß') === to || to.replace(/ß/g, 'ss') === from) return 'Swiss spelling: ss → ß';
    // Hamburg only where the flavour itself makes the difference: the words
    // alone, converted both ways (in context the rest may differ for other reasons)
    if (mode === 'hamburg') {
      const neutral = convert(from, { mode: 'neutral' }).text;
      if (neutral !== convert(from, { mode: 'hamburg' }).text)
        return neutral === from ? 'Hamburg flavour' : `Hamburg flavour (Neutral: „${neutral}“)`;
    }
    return /\s/.test(from) || /\s/.test(to) ? 'Swiss usage' : 'Swiss word';
  }

  // Is this text written in German spelling? Swiss spelling has no ß, so text
  // with ß (at least `min` of them) and hardly any ss where the rules expect ß
  // was written in Germany or Austria: its ss choices are the writer's own, and a
  // word German also uses ("Estrich", "Store") is meant as German.
  function germanSpelling(text, min = 2) {
    const eszett = (text.match(/ß/g) || []).length;
    if (eszett < min) return false;
    let swiss = 0;
    for (const w of text.match(/\p{L}*ss\p{L}*/gu) || []) if (fixSS(w) !== w) swiss++;
    return eszett > 3 * swiss;
  }

  // Is there anything Swiss about this text? A word German also uses means the
  // Swiss thing only in Swiss text ("Estrich" is an attic in Zürich, a screed
  // floor everywhere else), and a text says it is Swiss by what else it holds:
  // a Swiss word German does not use ("Velo", "parkieren"), a Swiss ss where
  // German writes ß ("Strasse", "gross"), Swiss francs. Words German also uses
  // are no evidence either way. Counted on the text and the block around it,
  // each sign once: a German page with a "Hauptstrasse" in its footer or a price
  // in francs for Swiss customers is not Swiss for that alone. Two signs make a
  // text Swiss, or one in a short text ("Die alten Velos stehen im Estrich.").
  const CHF = /(?<!\p{L})(?:CHF|SFr|Fr\.)(?!\p{L})|(?<!\p{L})Franken(?!\p{L})/u;
  const SWISS_MIN = 2, SHORT = 40;
  // Unambiguously Austrian Standard German markers (rare/absent in Swiss prose)
  // so Austrian text without ß is not misread as Swiss.
  const AUSTRIAN_LEXEMES = new Set((
    'jänner feber heuer marille marillen erdapfel erdäpfel paradeiser karfiol ' +
    'fisolen ribisel ribiseln krenn topfen obers schlagobers palatschinke palatschinken ' +
    'semmelbrösel faschiertes faschiertem sackerl sackerln trafik trafiken ' +
    'beisl pickerl maturant maturanten maturantinnen landeshauptmann ' +
    'magistrat magistratsabteilung gemeindebau kollektivvertrag ' +
    'karenz karenzzeit hausbesorger stiegenhaus mistkübel mistkübeln gelse gelsen ' +
    'schnitzelsemmel leberkäsesemmel melange verlängerter einspänner ' +
    'kaiserschmarrn germ germteig powidl zwetschke zwetschken rauchfangkehrer'
  ).split(' '));

  let swissSeen = { text: null, n: 0 };
  function swissEvidence(t, text) {
    if (swissSeen.text === text && swissSeen.t === t) return swissSeen;
    const signs = new Set(CHF.test(text) ? ['CHF'] : []);
    if (t.phraseAc) {
      t.phraseAc.scan(text, (s, e) => signs.add(text.slice(s, e).toLowerCase()));
    } else if (t.phraseRe) {
      t.phraseRe.lastIndex = 0; for (const m of text.match(t.phraseRe) || []) signs.add(m.toLowerCase());
    }
    let words = 0;
    const austrianSeen = new Set();
    for (const [w] of text.matchAll(/\p{L}+/gu)) {
      words++;
      const lower = w.toLowerCase();
      if (AUSTRIAN_LEXEMES.has(lower)) austrianSeen.add(lower);
      const noun = findNoun(t, w);
      if (noun) { if (!GERMAN_TOO.has(w) && !t.cues.has(lower)) signs.add(lower); continue; }
      if (lookup(t, w) !== undefined || verb(t, w, '', '') !== undefined || D.zuegeln.finite[lower] || D.zuegeln.participle[lower]) { signs.add(lower); continue; }
      if (/ss/.test(w) && (fixSS(w) !== w || D.ssWords?.[w] || D.ssCase?.[lower])) signs.add(lower);
    }
    const austrianGuard = austrianSeen.size >= 2 && (signs.size === 0 || (signs.size === 1 && signs.has('CHF')));
    swissSeen = {
      t, text, n: signs.size,
      swiss: !austrianGuard && (signs.size >= SWISS_MIN || (signs.size >= 1 && words <= SHORT)),
    };
    return swissSeen;
  }

  // ---------- places the reader put back ----------
  // A change reported as wrong stays undone at that place: the word, with the
  // text around it, is kept in storage (rejection below) and convert holds it
  // out of the conversion. Each held span is overwritten, for the passes, by a
  // run of one private-use character of the same length (so nothing shifts and
  // no pass can touch it) and written back into the result.
  const CTX = 30;
  const rejection = (text, a, b) => ({ from: text.slice(a, b), before: text.slice(Math.max(0, a - CTX), a), after: text.slice(b, b + CTX) });

  // The text beside a held word agrees with what was stored when the characters
  // next to it match as far as both go (a text node or paragraph may end sooner):
  // how many matched, or -1.
  function sameSide(here, was, fromEnd) {
    const n = Math.min(here.length, was.length);
    const matches = fromEnd
      ? here.slice(here.length - n) === was.slice(was.length - n)
      : here.slice(0, n) === was.slice(0, n);
    return matches ? n : -1;
  }
  function hold(text, rejects, host = null) {
    const spans = [];
    // Adaptive per-host lexical generalization: if the reader rejected the same
    // word >= 2 times on the same host, protect all word-bounded occurrences of
    // that word on this host so domain-specific jargon/names stay put.
    const hostCounts = new Map();
    if (host) {
      for (const r of rejects || []) {
        if (r?.from && r.host === host) hostCounts.set(r.from, (hostCounts.get(r.from) || 0) + 1);
      }
    }
    const hostWide = new Set();
    for (const [w, n] of hostCounts) if (n >= 2) hostWide.add(w);

    for (const r of rejects || []) {
      if (!r?.from) continue;
      const isWide = hostWide.has(r.from);
      const startsLetter = /^\p{L}/u.test(r.from), endsLetter = /\p{L}$/u.test(r.from);
      for (let i = text.indexOf(r.from); i >= 0; i = text.indexOf(r.from, i + 1)) {
        const j = i + r.from.length;
        if ((startsLetter && /\p{L}/u.test(text.slice(i - 1, i))) || (endsLetter && /\p{L}/u.test(text.slice(j, j + 1)))) continue;
        if (isWide) { spans.push([i, j, r.from]); continue; }
        const before = r.before || '', after = r.after || '';
        const b = sameSide(text.slice(Math.max(0, i - CTX), i), before, true);
        const a = sameSide(text.slice(j, j + CTX), after, false);
        if (b >= 0 && a >= 0 && (b + a >= 12 || (b === before.length && a === after.length))) spans.push([i, j, r.from]);
      }
    }
    spans.sort((x, y) => x[0] - y[0]);
    const kept = [];
    for (const sp of spans) if (kept.length < 64 && (!kept.length || sp[0] >= kept[kept.length - 1][1])) kept.push(sp);
    if (!kept.length) return null;
    // 64 private-use characters the text does not have (icon fonts use some)
    let base = 0xE000;
    const used = c => [...text].some(ch => ch.charCodeAt(0) >= c && ch.charCodeAt(0) < c + 64);
    while (used(base)) if ((base += 64) > 0xF8FF - 63) return null;
    const hex = c => '\\u' + c.toString(16).padStart(4, '0');
    const runs = new RegExp(`([${hex(base)}-${hex(base + 63)}])\\1*`, 'g');
    let out = '', at = 0;
    kept.forEach(([i, j], k) => { out += text.slice(at, i) + String.fromCharCode(base + k).repeat(j - i); at = j; });
    const back = str => typeof str !== 'string' ? str
      : str.replace(runs, (run, ch) => kept[ch.charCodeAt(0) - base]?.[2] ?? run);
    return { text: out + text.slice(at), back };
  }

  function convert(text, opts = {}) {
    const t = tables(opts.mode || 'hamburg');
    // Pages and blocks explaining words keep their examples ("sagt man Velo",
    // "in der Mehrzahl zu Massen"); rewriting those would say the opposite.
    // A context that is a whole page (opts.page, a PDF's) is judged as one by the
    // caller: "der Begriff" and "Bedeutung" far apart on it say nothing about this text.
    if (opts.meta || (opts.context && !opts.page ? isMetaJoined(opts.context, text) : isMeta(text)))
      return { text, changes: 0, fixed: 0, pieces: [text] };
    const held = hold(text, opts.rejects, opts.host || null);
    if (held) {
      const r = convert(held.text, { ...opts, rejects: null });
      for (const p of r.pieces.keys()) {
        const piece = r.pieces[p];
        if (typeof piece === 'string') r.pieces[p] = held.back(piece);
        else { piece.orig = held.back(piece.orig); piece.options = piece.options.map(held.back); }
      }
      r.pieces.source = held.back(r.pieces.source);
      return { ...r, text: held.back(r.text) };
    }
    let changes = 0;
    if (t.phraseAc) {
      const pr = t.phraseAc.replace(text);
      text = pr.text;
      changes += pr.count;
    } else if (t.phraseRe) {
      text = text.replace(t.phraseRe, m => { changes++; return t.phraseMap.get(m); });
    }
    text = text.replace(ON_SITE, m => { changes++; return m[0] === 'A' ? 'Vor Ort' : 'vor Ort'; });
    text = text.replace(THOUSANDS, (m, int, dec) => {
      changes++;
      return int.replace(/['’]/g, '.') + (dec ? ',' + dec.slice(1) : '');
    });
    // Swiss prices take a decimal point: "CHF 12.50", "Fr. 3.–", "12.50 Franken".
    text = text.replace(PRICE, (m, cur, int, dec, int2, dec2) => {
      changes++;
      return cur !== undefined ? `${cur}${int},${dec}` : `${int2},${dec2}`;
    });
    const tokens = [];
    for (const m of text.matchAll(/(\p{L}+)|[^\p{L}]+/gu))
      tokens.push(m[1] ? { w: m[1], s: m[1], at: m.index } : { s: m[0], at: m.index });
    // Swiss text, unless the page or the block says otherwise (German spelling)
    const swiss = !opts.german && (opts.swiss || swissEvidence(t, (opts.context ? opts.context + ' ' : '') + text).swiss);
    wordPass(t, text, tokens, opts);
    npPass(tokens, text, { ...opts, swiss });
    sein2habenPass(tokens);
    esHatPass(tokens);
    woPass(tokens);
    zuegelnPass(tokens);
    return render(tokens, changes, text);
  }

  // Candidate texts the model compares for choice q: its sentence (plus the one
  // before for pronouns, which need their antecedent), with each option inserted.
  function candidates(pieces, q) {
    const left = renderPieces(pieces.slice(0, q)), right = renderPieces(pieces.slice(q + 1));
    const bounds = [...left.matchAll(/[.!?]\s+/g)].map(m => m.index + m[0].length);
    const back = pieces[q].ctx || 1;
    let from = bounds.length >= back ? bounds[bounds.length - back] : 0;
    from = Math.max(from, left.length - 300);
    const stop = right.search(/[.!?](\s|$)/);
    const to = stop < 0 ? Math.min(right.length, 200) : Math.min(stop + 1, 200);
    return pieces[q].options.map(o => (left.slice(from) + o + right.slice(0, to)).trim());
  }

  // Ask `rank` (the baby LLM) to settle every choice. Returns true if anything moved.
  // How sure the eszett model must be to overrule the rules: p(ß) above 0.5 + this
  // for ß, below 0.5 - this for ss. In between, the rules' spelling stands.
  const ESZETT_MARGIN = () => root.HD_ESZETT_MARGIN ?? 0.1;   // overridable for measurement
  // Fewer training examples than this of a spelling, and the model's view of it
  // is a prior rather than evidence.
  const MIN_EVIDENCE = 20;

  async function resolve(pieces, rank) {
    const jobs = [];
    const eszettPieces = [];
    const namePieces = [];
    pieces.forEach((p, q) => {
      if (typeof p !== 'object') return;
      if (p.name) namePieces.push(p);
      if (p.kind === 'eszett') { eszettPieces.push(p); return; }
      if (p.rank === false) return;                     // nothing to rank, only a name check
      // `def` is what the model must beat; usually the rules' pick, but a choice
      // may show the rules' answer first and still ask the model to beat the original.
      jobs.push({ q, key: p.key, cf: p.cf, def: p.def ?? p.pick, conf: p.conf ?? CONF.form,
                  opts: p.options, texts: candidates(pieces, q) });
    });
    // All ss decisions and name checks of a text go to the eszett model in one pass.
    if (eszettPieces.length || namePieces.length) {
      const offsets = eszettPieces.flatMap(p => ssPairs(p.word).map(i => p.at + i));
      jobs.push({ type: 'eszett', text: modelCase(pieces.source), offsets, spans: namePieces.map(p => p.name) });
    }
    if (!jobs.length) return false;
    const picks = await rank(jobs);
    if (!picks) return false;
    let moved = false;
    jobs.forEach((j, n) => {
      const pick = picks[n];
      if (j.type === 'eszett') {
        const { ss, names } = Array.isArray(pick) ? { ss: pick } : pick ?? {};   // an array: model without names
        if (names) moved = applyNames(namePieces, names) || moved;
        if (Array.isArray(ss)) moved = applyEszett(eszettPieces, ss) || moved;
        return;
      }
      if (pick == null || pick === pieces[j.q].pick) return;
      pieces[j.q].pick = pick;
      moved = true;
    });
    return moved;
  }

  // The model reads ss/ß jobs of up to PACK_MAX characters in one pass, so the
  // jobs of many paragraphs go to it together: the same text only once, the
  // rest packed first-fit, longest first. The packed eszett jobs come first,
  // the other jobs after them, unchanged. unpack says, for each packed job,
  // which of the jobs given its answer is for (unpackPicks).
  const PACK_MAX = 900;
  function packJobs(jobs) {
    const unique = new Map(), others = [];   // signature -> { job, at: [index in jobs] }
    jobs.forEach((job, n) => {
      if (job.type !== 'eszett') { others.push(n); return; }
      const sig = JSON.stringify([job.text, job.offsets, job.spans]);
      if (!unique.has(sig)) unique.set(sig, { job, at: [] });
      unique.get(sig).at.push(n);
    });
    const bins = [];
    for (const { job, at } of [...unique.values()].sort((a, b) => b.job.text.length - a.job.text.length)) {
      let bin = bins.find(b => b.text.length + 2 + job.text.length <= PACK_MAX);
      if (!bin) bins.push(bin = { type: 'eszett', text: '', offsets: [], spans: [], members: [] });
      if (bin.text) bin.text += '\n\n';
      const base = bin.text.length, spans = job.spans || [];
      bin.text += job.text;
      const member = { at, off: bin.offsets.length, offLen: job.offsets.length, span: bin.spans.length, spanLen: spans.length };
      for (const o of job.offsets) bin.offsets.push(o + base);
      for (const [a, b] of spans) bin.spans.push([a + base, b + base]);
      bin.members.push(member);
    }
    return {
      packed: [...bins.map(({ members, ...job }) => job), ...others.map(n => jobs[n])],
      unpack: [...bins.map(b => b.members), ...others],
      eszett: bins.length,
    };
  }

  // The answers to packed jobs, put into out where the jobs given were
  function unpackPicks(picks, unpack, out) {
    unpack.forEach((to, k) => {
      const pick = picks[k];
      if (typeof to === 'number') { out[to] = pick; return; }
      if (!pick) return;
      const { ss, names } = Array.isArray(pick) ? { ss: pick } : pick;   // an array: model without names
      for (const m of to) for (const n of m.at) out[n] = {
        ss: Array.isArray(ss) ? ss.slice(m.off, m.off + m.offLen) : null,
        names: Array.isArray(names) ? names.slice(m.span, m.span + m.spanLen) : null,
      };
    });
    return out;
  }

  // Capitals as the model knows them. Written all in capitals ("GYROS VOM
  // POULET" on a menu), every word looks like a name or an abbreviation to it:
  // "POULET" is a place to it at 0.87, "Gyros Vom Poulet" at 0.00. So such words
  // go to it capitalised: of four letters or more, or two or more in a row
  // (a lone "SBB" stays). Same length, so every offset still holds.
  const CAPS_RUN = /\p{Lu}{2,}(?:[\s\-/&,.]+\p{Lu}{2,})+|\p{Lu}{4,}/gu;
  function modelCase(text) {
    return text.replace(CAPS_RUN, run => run.replace(/\p{Lu}{2,}/gu, w => {
      const t = w[0] + w.slice(1).toLowerCase();
      return t.length === w.length ? t : w;
    }));
  }

  // The model marks names; a word the rules changed inside one goes back to how it
  // was written ("Heiligen-Geist-Spital"). The ss/ß spelling is kept only for
  // people ("Herr Weiss"): places, organisations and titles take ß like any word
  // ("in Straßburg", "Universitätsklinik Gießen"). Keeping those too made 6.45
  // errors per 1000 on held-out web text, people only 4.72 (dev/heldout.html).
  const NAME_MIN = () => root.HD_NAME_MIN ?? 0.5;       // overridable for measurement
  const KEEPS_SPELLING = () => new Set((root.HD_NAME_KEEPS ?? 'PER').split(','));   // overridable for measurement

  function applyNames(namePieces, names) {
    let moved = false;
    namePieces.forEach((p, k) => {
      const n = names[k];
      const named = !!n && n.p > NAME_MIN() && (p.kind !== 'eszett' || KEEPS_SPELLING().has(n.kind));
      if (named !== !!p.named) { p.named = named; moved = true; }
      p.nameInfo = n;
    });
    return moved;
  }

  function shouldSpellEszett(piece, ruleHasEszett, isUnseen, prob, margin) {
    if (piece.fixed) return ruleHasEszett;
    if (isUnseen) return piece.cue === 1;
    if (prob == null) return ruleHasEszett;
    const upMargin = piece.sentenceCue === 0 && !ruleHasEszett ? Math.max(margin, 0.42) : margin;
    if (prob > 0.5 + upMargin) return true;
    if (prob < 0.5 - margin) return false;
    return ruleHasEszett;
  }

  // Rebuild each ss-word from the model's per-pair probabilities, keeping the
  // rules' spelling for any pair the model is unsure about.
  function applyEszett(eszettPieces, probs) {
    const margin = ESZETT_MARGIN();
    let k = 0, moved = false;
    for (const p of eszettPieces) {
      const pairs = ssPairs(p.word);
      const ruleEszett = ruleSpelling(p.word, p.rule);
      // A topic cue only outranks the model for a spelling the model barely saw
      // in training (coverage.js): plural "Bußen" occurred 3 times.
      const unseen = p.cue != null && (root.HD_COVERAGE?.[p.form]?.[p.cue] ?? Infinity) < MIN_EVIDENCE;
      let word = '', from = 0;
      pairs.forEach((i, n) => {
        const eszett = shouldSpellEszett(p, ruleEszett[n], unseen, probs[k + n], margin);
        word += p.word.slice(from, i) + (eszett ? 'ß' : 'ss');
        from = i + 2;
      });
      word += p.word.slice(from);
      k += pairs.length;
      if (!p.options.includes(word)) p.options.push(word);
      const pick = p.options.indexOf(word);
      if (pick !== p.pick) { p.pick = pick; moved = true; }
    }
    return moved;
  }

  // For each ss pair of the Swiss word, whether the rules' version spells it ß.
  // Only meaningful when the rules changed nothing but ss/ß.
  function ruleSpelling(word, rule) {
    const pairs = ssPairs(word);
    if (rule === word || rule.replace(/ß/g, 'ss') !== word) return pairs.map(() => false);
    const out = [];
    let r = 0;
    for (let i = 0; i < word.length;) {
      if (pairs.includes(i)) { out.push(rule[r] === 'ß'); r += rule[r] === 'ß' ? 1 : 2; i += 2; }
      else { r++; i++; }
    }
    return out;
  }

  // How many signs of Swiss text, for the page as a whole (content.js).
  const swissSigns = (text, mode = 'neutral') => swissEvidence(tables(mode), text).n;

  // Letters run together into words ("DasVelostehtvordemSpital" from a PDF's
  // letter-spaced line, whose word gaps look like its letter gaps): the likeliest
  // German words, by what each costs in German (lang.js, the dictionary's Swiss
  // words counting as known). A word may start with a capital (a noun), after a
  // small word ("steht|beim"), or after a noun if it is a common word ("Velo|ist");
  // not as the end of a compound ("Fahrradstation", "Entscheidungsgrundlagen").
  const SEG_MAX = 30, SEG_SMALL = 2, SEG_COMMON = 3.5, SEG_LONG = 0.6;
  function segment(letters, mode = 'neutral') {
    if (!L || letters.length < 4) return [letters];
    const t = tables(mode);
    const price = new Map();
    const known = w => { const n = findNoun(t, w); return (n && !n.prefix) || lookup(t, w) !== undefined; };
    const cost = w => {
      // a piece on no list pays for its length: run-together words read by
      // their letters are cheap, letter by letter
      if (!price.has(w)) price.set(w, L.costs(w, known).costs.de + (L.german(w) || known(w) ? 0 : SEG_LONG * w.length));
      return price.get(w);
    };
    const best = [0], from = [0];
    for (let j = 1; j <= letters.length; j++) {
      best[j] = Infinity;
      for (let i = Math.max(0, j - SEG_MAX); i < j; i++) {
        if (best[i] === Infinity) continue;
        const piece = letters.slice(i, j);
        // a piece of a split is a word: listed or the dictionary's, and a short one common
        if (i > 0 || j < letters.length) {
          const bare = piece.replace(/[^\p{L}]+$/u, '');
          if (bare.length < 2 || (!L.german(bare) && !known(bare))) continue;
          if (bare.length < 4 && cost(bare) > SEG_COMMON) continue;
        }
        let gap = 0;
        if (i > 0 && !isUpper(letters[i])) {
          // after a noun (a capital that is no common word: not "Wir", "Das")
          const prev = letters.slice(from[i], i);
          const prevNoun = isUpper(prev[0]) && cost(prev) > SEG_COMMON;
          if (prevNoun && cost(piece) > SEG_COMMON) continue;
          gap = SEG_SMALL;
        }
        const c = best[i] + gap + cost(piece);
        if (c < best[j]) { best[j] = c; from[j] = i; }
      }
    }
    if (best[letters.length] === Infinity) return [letters];
    const out = [];
    for (let j = letters.length; j > 0; j = from[j]) out.unshift(letters.slice(from[j], j));
    return out;
  }
  const isSwiss = (text, mode = 'neutral') => swissEvidence(tables(mode), text).swiss;

  const api = {
    convert, rejection, candidates, renderPieces, choicesOf, explain, resolve, countChoices,
    isMeta, germanSpelling, swissSigns, isSwiss, segment, language, matchCase,
    TOKEN, splitAt, tokenDiff, packJobs, unpackPicks,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_ENGINE = api;
})(globalThis);
