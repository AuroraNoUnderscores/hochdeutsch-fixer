// Unified Morphosyntactic ss/ß Homograph Disambiguator.
// Replaces ad-hoc single-word grammar patches (fixedMasse) with a general
// HPSG feature-unification analyzer across German ss/ß homograph pairs:
//   - Masse (f. sg., mass/crowd)       vs Maße  (n. pl. dimensions; n. dat. sg. "in hohem Maße")
//   - Busse (m. pl., buses)            vs Buße  (f. sg., fine/penance)
//   - Floss (V past, flowed)           vs Floß  (n. sg., raft)
//   - Schoss (V past, shot)            vs Schoß (m. sg., lap/womb)
//   - Massen (f. pl., masses)          vs Maßen (idiom "über die Maßen")
//   - Russe (m. sg., Russian)          vs Ruße  (soot)
//
// Returns { decision: 'ss' | 'ß' | null, fixed: boolean, reason: string | null }.
// Only sets fixed=true when morphosyntactic agreement or scientific notation
// mathematically rules out the competing spelling, leaving genuine semantic
// ambiguities to the neural model / topic cues.
(function (root) {
  'use strict';

  const DATIVE_PREP = /^(?:mit|von|aus|bei|zu|nach|seit|gegenüber|samt|nebst)$/i;
  const IN_PREP = /^(?:in|im|zu|zum|mit|nach|von|aus)$/i;
  const FEM_SG_ONLY_DET = /^(?:eine|einer|jede|jeder|zur)$/i;
  const NEUT_DAT_DET = /^(?:dem|einem|diesem|jenem|welchem|solchem|jedem|seinem|ihrem|unserem|meinem|deinem|im|zum)$/i;
  const NEUT_SG_DET = /^(?:das|ein|dieses|jenes|welches|mein|dein|sein|ihr|unser|dem|einem|im|am|zum|vom|beim|ins|ans|aufs)$/i;
  const MASC_DAT_ACC_DET = /^(?:dem|den|einem|einen|diesem|diesen|seinem|seinen|ihrem|ihren|im|am|zum|vom|beim)$/i;
  const FEM_DAT_DET = /^(?:der|einer|keiner|dieser|jener|welcher|solcher|jeder|meiner|deiner|seiner|ihrer|unserer|eurer)$/i;
  const FEM_ADJ = /^[a-zäöüß]+(?:e|en|er)$/;
  const NEUT_DAT_ADJ = /^(?:hoh|gross|groß|voll|stark|gering|gleich|ähnlich|besonder|erheblich|gewiss|ausreichend|hinreichend|höchst|stärkst|geringst|weit|überwiegend|zunehmend|wachsend|entscheidend|massgeblich|maßgeblich|beträchtlich|beachtlich|erschreckend|überraschend|welch|einig|demselb|selb)em$/i;
  const NON_ACC_SG_VERB = /^(?:ist|war|sei|wäre|wird|wurde|würde|bleibt|blieb|beträgt|betrug|entspricht|entsprach|steigt|stieg|sinkt|sank|wächst|wuchs|hängt|hing|liegt|lag)$/i;
  const CLAUSE_INIT_SG_VERB = /^(?:hat|hatte|besitzt|besaß|nimmt|nahm|kann|konnte|muss|musste|soll|sollte|darf|durfte|will|wollte|lässt|ließ|ergibt|erreicht|ändert|verändert|erhöht|verringert|vergrößert|verkleinert|verdoppelt|halbiert|spielt|wirkt|bewegt|beschleunigt|erfährt|führt|geht|kommt|strömt|strömte|drängt|drängte|stand|steht)$/i;
  const PHYSICS_OWNER = /^(?:teilchens?|elektrons?|elektronen|protons?|protonen|neutrons?|neutronen|positrons?|photons?|bosons?|fermions?|quarks?|myons?|muons?|leptons?|hadrons?|atoms?|atome|moleküls?|moleküle|ions?|ionen|isotops?|nukleons?|atomkerns?|kerns?|planeten|sterns?|erde|sonne|mondes?|monds?|galaxie|massepunkts?|massepunktes|oszillators?|pendels?|gases?|wassers?|luft|substanz|körpers?|kugel|pendelkörpers?|satelliten|rakete|sterns)$/i;
  const MASS_VAR_AFTER = /^\s+(?:[mM](?:[₀-₉′']|_[a-zA-Z0-9]+|[0-9])?(?=$|[\s,.;:)\]=≈<>+\-*/·])|[μµ](?=$|[\s,.;:)\]=≈<>+\-*/·]))/u;
  const MASS_UNIT_AFTER = /^\s*(?:[=≈~<>≤≥]|von\s+)\s*-?\d+(?:[.,]\d+)?(?:\s*[·×x*]\s*10\^?[-−+]?\d+)?\s*(?:k?g|mg|µg|μg|ng|pg|t|u|amu|Da|kDa|MeV|GeV|eV\/c|Kilogramm|Gramm|Milligramm|Mikrogramm|Tonnen?)\b/u;

  const isUpper = c => c && c !== c.toLowerCase();

  function prevWordIdx(tokens, from) {
    for (let x = from - 1; x >= 0; x--) {
      if (!tokens[x].w) { if (/[.,;:!?()«»"„“”\n]/.test(tokens[x].s)) return -1; continue; }
      return x;
    }
    return -1;
  }

  function nextWordIdx(tokens, from) {
    for (let x = from + 1; x < tokens.length; x++) {
      if (!tokens[x].w) { if (/[.,;:!?()«»"„“”\n]/.test(tokens[x].s)) return -1; continue; }
      return x;
    }
    return -1;
  }

  // Extract up to 3 preceding adjective modifiers and the two words before them.
  function leftContext(tokens, i) {
    let cur = i;
    const adjs = [];
    for (let k = 0; k < 3; k++) {
      const p = prevWordIdx(tokens, cur);
      if (p < 0) break;
      const pw = tokens[p].w;
      if (FEM_SG_ONLY_DET.test(pw) || DATIVE_PREP.test(pw) || FEM_DAT_DET.test(pw) ||
          NEUT_DAT_DET.test(pw) || /^(?:die|das|der|den|in)$/i.test(pw)) break;
      if ((FEM_ADJ.test(pw) || /^[a-zäöüß]+em$/i.test(pw)) && !NON_ACC_SG_VERB.test(pw)) {
        adjs.unshift(pw);
        cur = p;
        continue;
      }
      break;
    }
    const p1 = prevWordIdx(tokens, cur);
    const w1 = p1 >= 0 ? tokens[p1].w : '';
    const p2 = p1 >= 0 ? prevWordIdx(tokens, p1) : -1;
    const w2 = p2 >= 0 ? tokens[p2].w : '';
    return { adjs, p1, w1, p2, w2 };
  }

  function resolveMasse(tokens, i, text) {
    const tok = tokens[i];
    const after = text.slice(tok.at + tok.w.length);
    if (MASS_VAR_AFTER.test(after) || MASS_UNIT_AFTER.test(after)) {
      return { decision: 'ss', fixed: true, reason: 'physics_notation' };
    }
    const { adjs, p1, w1, p2, w2 } = leftContext(tokens, i);

    // Neuter dative singular idiom: "in hohem Maße", "mit gleichem Maße",
    // "zu einem gewissen Maße" — explicitly NOT feminine singular "Masse", so
    // leave open (fixed: false) for the neural model / cues rather than locking to ss.
    if (adjs.length && adjs.some(a => NEUT_DAT_ADJ.test(a)) && (IN_PREP.test(w1) || NEUT_DAT_DET.test(w1))) {
      return { decision: 'ß', fixed: false, reason: 'neut_dat_sg_idiom' };
    }
    if (/^(?:in|mit|zu)$/i.test(w2) && /^(?:diesem|welchem|einem|solchem|jenem)$/i.test(w1)) {
      return { decision: 'ß', fixed: false, reason: 'neut_dat_sg_idiom' };
    }

    // Unambiguous feminine singular grammar -> "Masse" (never plural "Maße")
    if (FEM_SG_ONLY_DET.test(w1)) return { decision: 'ss', fixed: true, reason: 'fem_sg_det' };
    if (DATIVE_PREP.test(w1) && (!adjs.length || adjs[0].endsWith('er'))) return { decision: 'ss', fixed: true, reason: 'fem_dat_prep' };
    if (FEM_DAT_DET.test(w1) && DATIVE_PREP.test(w2)) return { decision: 'ss', fixed: true, reason: 'fem_dat_det_prep' };

    // Genitive physics owner ("die Masse des Elektrons", "die Masse eines Teilchens")
    let afterNP = i;
    const n1 = nextWordIdx(tokens, i);
    if (n1 >= 0 && /^(?:des|der|eines|einer|dieses|dieser|seines|ihres|unseres|jedes|jeder)$/i.test(tokens[n1].w)) {
      let g = nextWordIdx(tokens, n1);
      for (let k = 0; k < 2 && g >= 0 && /^[a-zäöüß]+en$/.test(tokens[g].w); k++) g = nextWordIdx(tokens, g);
      if (g >= 0 && isUpper(tokens[g].w[0])) {
        if (PHYSICS_OWNER.test(tokens[g].w)) return { decision: 'ss', fixed: true, reason: 'physics_owner' };
        afterNP = g;
      }
    }

    // Singular finite verb agreement with "die Masse ..."
    if (/^die$/i.test(w1)) {
      if (NON_ACC_SG_VERB.test(w2)) return { decision: 'ss', fixed: true, reason: 'sg_verb_left' };
      const nv = nextWordIdx(tokens, afterNP);
      if (nv >= 0) {
        const vw = tokens[nv].w;
        if (NON_ACC_SG_VERB.test(vw)) return { decision: 'ss', fixed: true, reason: 'sg_verb_right' };
        const clauseStart = p2 < 0 || /^(?:und|oder|aber|denn|sondern|jedoch|allerdings)$/i.test(w2);
        if (clauseStart && CLAUSE_INIT_SG_VERB.test(vw)) return { decision: 'ss', fixed: true, reason: 'sg_verb_clause_init' };
      }
    }
    return { decision: null, fixed: false, reason: null };
  }

  const MASSEN_NON_ADVERB_FOLLOW = /^(?:ist|war|sei|wäre|wird|wurde|würde|sind|waren|seien|wären|werden|wurden|würden|hat|hatte|haben|hatten|kann|konnte|können|muss|musste|müssen|soll|sollte|sollen|darf|durfte|dürfen|will|wollte|wollen|von|vom|aus|in|im|an|am|auf|mit|für|bei|beim|zu|zum|zur|nach|durch|gegen|ohne|um|und|oder|aber|sondern|denn|dass|weil|wenn|ob|als|wie|der|die|das|den|dem|des)$/i;
  const MASSEN_GOV_VERB = /^(?:herrsch|regier|sieg|sprech|sprich|sprach|schreib|schrieb|bericht|denk|dach|urteil|klag|lach|wein|staun|erheb|erhob|steh|stand|flieg|flog|roll|feg|schweb|rag|thron)/i;

  function resolveMassen(tokens, i) {
    // Fixed adverbial idiom: "über die Maßen <adj/adv>" (e.g. "über die Maßen erfolgreich",
    // "über die Maßen hinaus"), NOT prepositional "Kontrolle über die Massen" or
    // "Er herrscht über die Massen."
    const p1 = prevWordIdx(tokens, i);
    const p2 = p1 >= 0 ? prevWordIdx(tokens, p1) : -1;
    if (p1 >= 0 && p2 >= 0 && /^die$/i.test(tokens[p1].w) && /^über$/i.test(tokens[p2].w)) {
      const p3 = prevWordIdx(tokens, p2);
      const w3 = p3 >= 0 ? tokens[p3].w : '';
      if (w3 && (isUpper(w3[0]) || MASSEN_GOV_VERB.test(w3))) {
        return { decision: null, fixed: false, reason: null };
      }
      const n1 = nextWordIdx(tokens, i);
      if (n1 >= 0) {
        const nw = tokens[n1].w;
        if (nw && !isUpper(nw[0]) && !MASSEN_NON_ADVERB_FOLLOW.test(nw)) {
          return { decision: 'ß', fixed: true, reason: 'idiom_ueber_die_massen' };
        }
      }
    }
    return { decision: null, fixed: false, reason: null };
  }

  function resolveBusse(tokens, i) {
    // Unambiguous feminine singular determiner ("eine Busse", "einer Busse", "zur Busse")
    // cannot agree with masculine plural "Busse" (buses) -> must be "Buße"!
    const { w1, w2 } = leftContext(tokens, i);
    if (FEM_SG_ONLY_DET.test(w1)) return { decision: 'ß', fixed: true, reason: 'fem_sg_det_busse' };
    if (FEM_DAT_DET.test(w1) && DATIVE_PREP.test(w2)) return { decision: 'ß', fixed: true, reason: 'fem_dat_busse' };
    // Unambiguous masculine plural markers -> "Busse" (buses)
    if (/^(?:zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|viele|mehrere|alle|beide|einige|etliche|zahlreiche|sämtliche|keine)$/i.test(w1)) {
      const n1 = nextWordIdx(tokens, i);
      if (n1 >= 0 && /^(?:fahren|fuhren|halten|hielten|kommen|kamen|verkehren|verkehrten|warten|stehen|standen)$/i.test(tokens[n1].w)) {
        return { decision: 'ss', fixed: true, reason: 'plural_transit_busse' };
      }
    }
    return { decision: null, fixed: false, reason: null };
  }

  function resolveFloss(tokens, i) {
    const { w1 } = leftContext(tokens, i);
    if (NEUT_SG_DET.test(w1)) return { decision: 'ß', fixed: true, reason: 'neut_sg_floss' };
    return { decision: null, fixed: false, reason: null };
  }

  function resolveSchoss(tokens, i) {
    const { w1 } = leftContext(tokens, i);
    if (MASC_DAT_ACC_DET.test(w1)) return { decision: 'ß', fixed: true, reason: 'masc_det_schoss' };
    return { decision: null, fixed: false, reason: null };
  }

  function resolveRusse(tokens, i) {
    // "der Russe", "ein Russe", "einen Russen" -> nationality (ss), never soot
    const { w1 } = leftContext(tokens, i);
    if (/^(?:der|ein|einen|einem|eines|dieser|jener)$/i.test(w1)) {
      return { decision: 'ss', fixed: true, reason: 'masc_nationality_russe' };
    }
    return { decision: null, fixed: false, reason: null };
  }

  function resolve(tokens, i, text) {
    const w = tokens[i]?.w;
    if (!w) return { decision: null, fixed: false, reason: null };
    if (w === 'Masse') return resolveMasse(tokens, i, text);
    if (w === 'Massen') return resolveMassen(tokens, i);
    if (w === 'Busse') return resolveBusse(tokens, i);
    if (w === 'Floss') return resolveFloss(tokens, i);
    if (w === 'Schoss') return resolveSchoss(tokens, i);
    if (w === 'Russe' || w === 'Russen') return resolveRusse(tokens, i);
    return { decision: null, fixed: false, reason: null };
  }

  const api = { resolve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_HOMOGRAPH = api;
})(globalThis);
