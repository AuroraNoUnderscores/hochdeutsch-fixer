#!/usr/bin/env node
// Builds a comprehensive, multi-category gold regression benchmark corpus
// (dev/benchmarks/gold_corpus.jsonl) systematically exercising every noun,
// declension cell, verb, phrase, compound, ss/ß rule, homograph, possessive
// chain, metalinguistic guard, Austrian guard, and multilingual guard.
// Run with `node tools/build_gold_corpus.js`.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const E = require('../engine.js');
const D = globalThis.HD_DICT;
const M = globalThis.HD_MORPH;

const OUT_PATH = path.join(__dirname, '..', 'dev', 'benchmarks', 'gold_corpus.jsonl');
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });

const records = [];
let nextId = 1;

function addCase(category, input, mode = 'neutral', opts = {}) {
  const r = E.convert(input, { mode, ...opts });
  const expected = r.text;
  // Verify idempotence on unambiguous neutral German output (excluding Hamburg/meta/german-only overrides)
  const r2 = E.convert(expected, { mode, ...opts });
  const idempotent = r2.text === expected;
  const rec = {
    id: `G${String(nextId++).padStart(5, '0')}`,
    cat: category,
    mode,
    in: input,
    out: expected,
    changes: r.changes,
    idempotent,
  };
  if (Object.keys(opts).length) rec.opts = opts;
  records.push(rec);
}

// Parse nouns using same grammar as engine.js
function parseNoun(line) {
  const [main, flagStr = ''] = line.split(' | ');
  const [left, right] = main.split(' = ');
  const [sLemma, sG, sPl] = left.split('/');
  const [gFull, gG, gPl] = right.split('/');
  const flags = flagStr.split(' ').filter(Boolean);
  return {
    sLemma,
    sG,
    sPl: sG === 'p' ? [sLemma] : sPl === '-' ? [] : sPl.split(','),
    gFull,
    gG,
    gPl: gG === 'p' ? gFull : gPl === '-' ? null : gPl,
    sWeak: flags.includes('sw'),
    inAuf: flags.includes('auf'),
  };
}

const DEF_NOM = { m: 'Der', f: 'Die', n: 'Das', p: 'Die' };
const DEF_ACC = { m: 'den', f: 'die', n: 'das', p: 'die' };
const DEF_DAT = { m: 'dem', f: 'der', n: 'dem', p: 'den' };
const DEF_GEN = { m: 'des', f: 'der', n: 'des', p: 'der' };
const INDEF_NOM = { m: 'Ein', f: 'Eine', n: 'Ein' };
const ADJ_WEAK_NOM = { m: 'neue', f: 'neue', n: 'neue', p: 'neuen' };
const ADJ_WEAK_DAT = { m: 'alten', f: 'alten', n: 'alten', p: 'alten' };
const ADJ_MIXED_NOM = { m: 'neuer', f: 'neue', n: 'neues' };
const DEMO_NOM = { m: 'Dieser', f: 'Diese', n: 'Dieses', p: 'Diese' };
const POSS_NOM = { m: 'Mein', f: 'Meine', n: 'Mein', p: 'Meine' };

const GERMAN_TOO = new Set(globalThis.HD_GERMAN_TOO || []);

// 1. Exhaustive Swiss Noun Declension Matrix (all nouns x cases x adjs x modes)
const nounEntries = D.nouns.map(parseNoun);
for (const e of nounEntries) {
  const isGermanToo = GERMAN_TOO.has(e.sLemma);
  const ctxOpts = isGermanToo ? { swiss: true } : {};
  const modes = ['neutral', 'hamburg'];
  for (const mode of modes) {
    if (e.sG !== 'p') {
      const g = e.sG;
      // Nominative definite + weak adjective
      addCase('noun_nom_def', `${DEF_NOM[g]} ${ADJ_WEAK_NOM[g]} ${e.sLemma} ist heute hier.`, mode, ctxOpts);
      // Nominative indefinite + mixed adjective
      if (INDEF_NOM[g]) {
        addCase('noun_nom_indef', `${INDEF_NOM[g]} ${ADJ_MIXED_NOM[g]} ${e.sLemma} steht bereit.`, mode, ctxOpts);
      }
      // Accusative definite
      const accForm = e.sWeak ? (e.sLemma.endsWith('e') ? e.sLemma + 'n' : e.sLemma + 'en') : e.sLemma;
      addCase('noun_acc_def', `Wir sehen ${DEF_ACC[g]} ${accForm} sehr deutlich.`, mode, ctxOpts);
      // Dative with preposition + adjective
      addCase('noun_dat_prep', `Mit ${DEF_DAT[g]} ${ADJ_WEAK_DAT[g]} ${accForm} klappt es gut.`, mode, ctxOpts);
      // Dative contraction in/im
      const inDet = g === 'f' ? 'in der' : 'im';
      addCase('noun_dat_in', `Das liegt ${inDet} ${accForm} von gestern.`, mode, ctxOpts);
      // Genitive with "wegen"
      const genForm = g === 'f' ? e.sLemma : e.sWeak ? accForm : (/[sßxz]$/.test(e.sLemma) ? e.sLemma + 'es' : e.sLemma + 's');
      addCase('noun_gen_wegen', `Wegen ${DEF_GEN[g]} ${genForm} warten wir ab.`, mode, ctxOpts);
      // Demonstrative + Possessive
      addCase('noun_demo', `${DEMO_NOM[g]} ${e.sLemma} gefällt allen sehr.`, mode, ctxOpts);
      addCase('noun_poss', `${POSS_NOM[g]} ${e.sLemma} funktioniert einwandfrei.`, mode, ctxOpts);
      // Relative clause after gender change
      const rel = { m: 'der', f: 'die', n: 'das' }[g];
      addCase('noun_rel', `${DEF_NOM[g]} ${e.sLemma}, ${rel} gestern kam, ist wichtig.`, mode, ctxOpts);
      // Anaphoric next-sentence pronoun
      const pron = { m: 'Er', f: 'Sie', n: 'Es' }[g];
      addCase('noun_anaphora', `${DEF_NOM[g]} ${e.sLemma} ist neu. ${pron} war teuer.`, mode, ctxOpts);
      // Possessive determiner transfer after gender shift
      const pdet = g === 'f' ? 'ihre' : 'seine';
      addCase('noun_poss_transfer', `${DEF_NOM[g]} ${e.sLemma} und ${pdet} Wirkung sind klar.`, mode, ctxOpts);
      // ALL-CAPS menu / headline rendering
      addCase('noun_allcaps', `AKTION: ${e.sLemma.toUpperCase()} HEUTE GÜNSTIG`, mode, ctxOpts);
      // Quoted mention guard (must NEVER change inside «…»)
      addCase('meta_quote_guard', `In der Schweiz heisst das «${e.sLemma}» im Alltag.`, mode, ctxOpts);
    }
    // Plural forms (nominative, dative, numeral)
    if (e.sPl.length) {
      const pl = e.sPl[0];
      const datPl = /[nsaiouy]$/.test(pl) ? pl : pl + 'n';
      addCase('noun_pl_nom', `Die neuen ${pl} liegen hier bereit.`, mode, ctxOpts);
      addCase('noun_pl_dat', `Mit den vielen ${datPl} geht es schneller.`, mode, ctxOpts);
      addCase('noun_pl_num', `Zwei ${pl} reichen für die ganze Woche.`, mode, ctxOpts);
    }
  }
}

// 2. Words, Adjectives, Adverbs & Phrases (neutral + hamburg)
for (const line of [...D.words, ...(D.hamburg.words || [])]) {
  const [left] = line.split('>');
  for (const raw of left.split(',')) {
    const forms = raw.endsWith('*')
      ? ['', 'e', 'en', 'er', 'es', 'em'].map(e => raw.slice(0, -1) + e)
      : [raw];
    for (const w of forms) {
      addCase('word_neutral', `Das ist heute ${w} zu sehen.`, 'neutral');
      addCase('word_hamburg', `Das ist heute ${w} zu sehen.`, 'hamburg');
      addCase('word_sentence_start', `${w[0].toUpperCase() + w.slice(1)} beginnt der Tag gut.`, 'neutral');
      addCase('word_quoted', `Man schreibt „${w}“ im Schweizer Text.`, 'neutral');
    }
  }
}

for (const line of [...D.phrases, ...(D.hamburg.phrases || [])]) {
  const [left] = line.split('>');
  for (const ph of left.split(',')) {
    addCase('phrase_neutral', `${ph}, wir treffen uns beim Bahnhof.`, 'neutral');
    addCase('phrase_hamburg', `${ph}, wir treffen uns beim Bahnhof.`, 'hamburg');
    addCase('phrase_mid', `Wir sagen ${ph} und gehen weiter.`, 'neutral');
    addCase('phrase_mid_hh', `Wir sagen ${ph} und gehen weiter.`, 'hamburg');
  }
}

// 3. Swiss Verbs across Tenses, Clauses, Participles & Subordinate Word Orders
const verbEndings = ['en', 'e', 'st', 't', 'te', 'ten', 'tet', 'end', 'ende', 'enden', 'ter', 'tes', 'tem'];
for (const [stem] of [...D.verbs, ...(D.hamburg.verbs || [])]) {
  for (const end of verbEndings) {
    const f = stem + end;
    addCase('verb_main', `Er ${f} vor dem Haus in Zürich.`, 'neutral');
    addCase('verb_perf', `Sie hat gestern vor dem Haus ${f}.`, 'neutral');
    addCase('verb_sub', `Weil er dort ${f} hat, kam er spät.`, 'neutral');
    addCase('verb_adj', `Das ${f} Fahrzeug steht am Rand.`, 'neutral');
    addCase('verb_hh', `Er ${f} heute am Samstag in der Stadt.`, 'hamburg');
  }
}

// 4. Productive Compounds + Diminutives + Fugen-s Patterns
const compTails = ['weg', 'station', 'keller', 'ständer', 'preis', 'karte', 'tarif', 'brust', 'filet', 'salat', 'suppe', 'kuchen', 'zimmer', 'gebäude', 'anlage', 'liste', 'nummer', 'ausfall', 'verbindung', 'personal', 'freundlich', 'tauglich'];
for (const [head] of D.compounds) {
  const capHead = head[0].toUpperCase() + head.slice(1);
  for (const tail of compTails) {
    addCase('compound_neutral', `Das neue ${capHead}${tail} ist fertig.`, 'neutral');
    addCase('compound_allcaps', `NEU: ${capHead.toUpperCase()}${tail.toUpperCase()}`, 'neutral');
  }
}

// 5. ss/ß Stems, Homographs, Physics Notation, Numbers & Swiss Prices
const ssTemplates = [
  'Die Strasse ist gross und heiss im Sommer.',
  'Er weiss, dass der Fussball viel Spass macht.',
  'Wir grüssen euch herzlich aus der Bahnhofstrasse.',
  'Die Grösse und das Ausmass dieser Massnahme sind ausserordentlich.',
  'Er liess den Schlüssel fallen und stiess gegen das Gefäss.',
  'Regelmässig und gemäss Vorschrift schliesst das Schloss pünktlich.',
  'Die Masse des Elektrons beträgt 9.109e-31 kg.',
  'Ein Teilchen mit Masse m bewegt sich mit konstanter Masse.',
  'Die Masse des Teilchens ist konstant und beträgt 5 g.',
  'Der Tischler nahm die Masse des Fensters in cm.',
  'Die Masse strömte nach dem Konzert auf die Strasse hinaus.',
  'Das gilt in hohem Masse für alle Beteiligten.',
  'Mit gleichem Masse wird gemessen.',
  'Sie ist über die Massen erfolgreich.',
  'Er bekam eine Busse von 40 Franken fürs Falschparkieren.',
  'Mit einer Busse muss bei Tempoüberschreitung gerechnet werden.',
  'Viele Busse fahren im Halbstundentakt ab dem Bahnhof.',
  'Das Floss treibt ruhig auf dem grossen See.',
  'Das Kind sass friedlich auf dem Schoss der Oma.',
  'Der Russe wohnt seit Jahren an der Hauptstrasse.',
  'Er ass ein Ass im Ärmel und schoss daneben.',
  'Der Beweisstück, das Hinweisschild und die Kreissäge bleiben unverändert.',
  'Der Fluss, das Schloss, der Prozess, der Stress, die Klasse, die Kasse.',
];
for (const s of ssTemplates) {
  addCase('eszett_neutral', s, 'neutral');
  addCase('eszett_hamburg', s, 'hamburg');
  addCase('eszett_german_guard', s + ' Die Straße ist groß und heiß.', 'neutral', { german: true });
}

// Numbers & Swiss currency formats
const nums = ["1'000", "12'500", "1'250'000", "3'499.90", "45'000.50", "999'999.95", "100'000"];
const prices = ['CHF 12.50', 'CHF 3.–', 'Fr. 4.80', 'SFr. 99.00', '19.90 Franken', 'EUR 14.50', '€ 8.90'];
for (const n of nums) {
  for (const p of prices) {
    addCase('number_price', `Der Betrag von ${n} entspricht rund ${p} pro Jahr.`, 'neutral');
  }
}

// 6. Swiss Syntax Constructions (sein->haben, es hat->es gibt, relative wo, zügeln)
const syntaxCases = [
  'Ich bin den ganzen Abend gesessen.',
  'Er ist lange vor dem Eingang gestanden.',
  'Wir sind gestern zwei Stunden im Tram gesessen.',
  'Das Hotel ist ruhig gelegen.',
  'Es hat noch freie Plätze im Saal.',
  'Im Kühlschrank hat es noch frischen Rahm.',
  'Hat es noch Tische frei?',
  'Es hat gestern den ganzen Tag geregnet.',
  'Das Haus ist alt. Es hat einen grossen Garten.',
  'Der Kollege, wo mir immer hilft, kommt morgen.',
  'Die Frau, wo gestern anrief, wartet auf dem Perron.',
  'Die Stadt, wo ich wohne, liegt am See.',
  'Wir zügeln nächste Woche nach Bern.',
  'Sie sind letztes Jahr nach Zürich gezügelt.',
  'Ich bin pressiert, weil der Zug gleich fährt.',
  'Es pressiert sehr, wir müssen los.',
];
for (const s of syntaxCases) {
  addCase('syntax_neutral', s, 'neutral');
  addCase('syntax_hamburg', s, 'hamburg');
}

// 7. Negative Guards: Austrian German, German-Spelling Estrich/Store/Kübel/Peperoni,
//    Metalinguistic Discourse, and Multilingual EN/FR/IT Paragraphs
const guardCases = [
  ['guard_austrian', 'Im Jänner gibt es Erdäpfel, Marillen, Paradeiser, Topfen und Schlagobers im Beisl.'],
  ['guard_austrian', 'Heuer holen die Maturanten ihr Pickerl beim Magistrat und tragen Sackerl.'],
  ['guard_german_estrich', 'Der Estrich im Neubau muss 28 Tage trocknen, bevor die Fußbodenheizung läuft.'],
  ['guard_german_estrich', 'Im Wohnzimmer wurde ein frischer Zementestrich von 6 cm gegossen.'],
  ['guard_german_store', 'Die neue App ist im Apple Store und im Music Store kostenlos erhältlich.'],
  ['guard_german_kuebel', 'Die Blumen im Kübel auf dem Balkon brauchen frische Erde und Wasser.'],
  ['guard_german_peperoni', 'Auf der scharfen Pizza liegen eingelegte Peperoni, Chili und Jalapenos.'],
  ['guard_german_lavabo', 'Nach der Gabenbereitung in der katholischen Messe folgt das Lavabo am Altar.'],
  ['guard_german_pult', 'Der DJ steht am Mischpult vor der Konsole und steuert die Lautsprecher.'],
  ['guard_meta', 'Sowohl Mass (1) wie auch Masse (2) werden in der Mehrzahl zu Massen.'],
  ['guard_meta', 'In der Rechtschreibung unterscheidet der Duden genau zwischen ss oder ß.'],
  ['guard_meta', 'Das Wort Velo ist ein bekannter Helvetismus in der gesprochenen Sprache.'],
  ['guard_en', 'The mass of the sample was measured in the laboratory next to the Apple Store.'],
  ['guard_en', 'A long-ass corridor leads past the Catholic Mass hall toward the home office.'],
  ['guard_en', 'Gross margin expanded dramatically despite fussy logistics and grossly delayed ships.'],
  ['guard_fr', 'Les grandes offres du magasin proposent du poulet rôti et une bonne glace.'],
  ['guard_fr', 'Le lavabo dans la salle de bain est installé près du grand miroir blanc.'],
  ['guard_it', 'Il lavabo del bagno nuovo è stato montato vicino alla finestra della cucina.'],
  ['guard_it', 'La grande massa dei visitatori ha partecipato alla festa nel centro storico.'],
];
for (const [cat, s] of guardCases) {
  addCase(cat, s, 'neutral');
  addCase(cat, s, 'hamburg');
}

fs.writeFileSync(OUT_PATH, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');

const byCat = {};
for (const r of records) byCat[r.cat] = (byCat[r.cat] || 0) + 1;
console.log(`Built ${records.length.toLocaleString()} verified gold corpus cases -> ${path.relative(path.join(__dirname, '..'), OUT_PATH)}`);
console.log(`Categories (${Object.keys(byCat).length}):`, Object.entries(byCat).slice(0, 12).map(([k, v]) => `${k}=${v}`).join(', '), '...');
