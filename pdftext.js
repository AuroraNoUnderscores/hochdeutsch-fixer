// Converting the text of a PDF, page by page, for pdfview.js (both builds).
// pdf.js gives a page's text as fragments with their positions; here they are
// joined into lines and paragraphs (a word hyphenated at a line end is one
// word), converted like any page, model included, and the changes mapped back
// onto the fragments. A changed paragraph is set again in its lines (reflow).
globalThis.HD_PDFTEXT = (() => {
  // ---------- converting the text, page by page ----------

  let settings = null;
  const engine = () => new Promise(resolve => {
    const tick = () => (globalThis.HD_ENGINE ? resolve(globalThis.HD_ENGINE) : setTimeout(tick, 20));
    tick();
  });
  const pagesText = new Map();
  let count = 0;
  const changes = new Map();

  async function loadSettings() {
    const s = await browser.storage.local.get(['enabled', 'disabledSites', 'mode', 'llm', 'pdf', 'rejects']);
    return { mode: s.mode || 'hamburg', llm: s.llm !== false, rejects: s.rejects || [] };
  }

  const itemFontSize = it => Math.hypot(it.t[2], it.t[3]) || it.h || 10;

  // Lines of a page from pdf.js's text items, then paragraphs from lines:
  // a new paragraph where the gap to the next line is larger than usual, the
  // font size changes (a heading), or a line is indented after one that ended
  // short (LaTeX's paragraphs, which keep their lines' spacing).
  function paragraphs(items) {
    const lines = [];
    let line = [];
    items.forEach((it, i) => {
      line.push(i);
      if (it.eol) { lines.push(line); line = []; }
    });
    if (line.length) lines.push(line);

    const lineGeometry = idxs => {
      const nonBlank = idxs.map(i => items[i]).filter(it => it.str.trim());
      if (!nonBlank.length) return null;
      const size = Math.max(...nonBlank.map(itemFontSize));
      const x1 = Math.max(...nonBlank.map(it => it.t[4] + it.w));
      return { y: nonBlank[0].t[5], x: nonBlank[0].t[4], x1, size };
    };

    const paras = [];
    let cur = null, last = null, wide = 0;      // wide: where the paragraph's lines reach
    for (const l of lines) {
      const g = lineGeometry(l);
      if (!g) {
        if (cur) { paras.push(cur); cur = null; last = null; }
        continue;
      }
      const gap = last ? Math.abs(last.y - g.y) : 0;
      // (a size apart is another paragraph: small print, a footnote, a caption)
      const sameSize = last && g.size / last.size > 0.95 && g.size / last.size < 1.05;
      const indented = last && g.x - last.x > g.size * 0.8 && wide - last.x1 > g.size * 2;
      if (cur && sameSize && gap > 0 && gap < last.size * 1.75 && !indented) {
        cur.push(l);
        wide = Math.max(wide, g.x1);
      } else {
        if (cur) paras.push(cur);
        cur = [l];
        wide = g.x1;
      }
      last = g;
    }
    if (cur) paras.push(cur);
    return paras;
  }

  // A paragraph's text, and where each of its characters came from: [item,
  // offset], or null for a space between items or lines. A word hyphenated at a
  // line end is joined without its hyphen ("Velo-" + "weg" reads "Veloweg").
  // A hyphen before "und", "oder" … stands for a word's shared ending
  // ("Korrektur- und Verbesserungsvorschläge") and is kept, with its space.
  const SUSPENDED = /^\s*(?:und|oder|bzw|beziehungsweise|sowie|bis|noch|als|wie)(?!\p{L})/u;
  // Letter-spaced text (small print, footers, headings set wide): pdf.js takes
  // the gaps between its letters for spaces ("V e l o s t e h t"), and its word
  // gaps look the same. Its letters are joined, and the words found again by
  // what reads as German (engine.js, segment).
  const SPACED = /^\s*\S(?: \S)+\s*$/;
  const spacedItem = it => SPACED.test(it.str);

  function assemble(items, para) {
    let text = '';
    const from = [];
    let spaced = false;
    const joins = [];

    const add = (s, itemIdx, offset) => {
      for (let k = 0; k < s.length; k++) {
        text += s[k];
        from.push(itemIdx == null ? null : [itemIdx, offset + k]);
      }
    };

    const addSpaced = (s, itemIdx) => {
      const letters = [], offsets = [];
      for (let k = 0; k < s.length; k++) {
        if (s[k] !== ' ') { letters.push(s[k]); offsets.push(k); }
      }
      let k = 0;
      globalThis.HD_ENGINE.segment(letters.join('')).forEach((word, n) => {
        if (n) add(' ', null);
        for (const ch of word) { text += ch; from.push([itemIdx, offsets[k++]]); }
      });
    };

    para.forEach((line, li) => {
      const wide = line.some(i => spacedItem(items[i]) && items[i].str.replace(/\s/g, '').length >= 4);
      if (wide) spaced = true;
      line.forEach((i, j) => {
        const it = items[i];
        if (j > 0) {
          const prev = items[line[j - 1]];
          const gapX = it.t[4] - (prev.t[4] + prev.w);
          // a word apart from the one before, or raised or lowered in a smaller size
          // (a superscript, a footnote mark): "Velo" + "¹" is no "Velo¹"
          const size = Math.hypot(it.t[2], it.t[3]) || 10;
          const prevSize = Math.hypot(prev.t[2], prev.t[3]) || 10;
          const minSize = Math.min(size, prevSize);
          const isScript = minSize < Math.max(size, prevSize) * 0.85 && Math.abs(it.t[5] - prev.t[5]) > minSize * 0.15;
          if (!/\s$/.test(prev.str) && !/^\s/.test(it.str) && it.str && (gapX > size * 0.15 || isScript)) {
            add(' ', null);
          }
        }
        if (wide && spacedItem(it)) addSpaced(it.str, i);
        else add(it.str, i, 0);
      });
      if (li < para.length - 1) {
        const next = para[li + 1].map(i => items[i].str).join('');
        const m = /(\p{L})[-\u00ad\u2010]\s*$/u.exec(text);
        if (m && /[\u00ad\u2010]\s*$/.test(text) && !/^\s*\p{Ll}/u.test(next)) {
          joins.push(text.length);
        } else if (/[\p{L}\d][-\u2010]$/u.test(text) && !SUSPENDED.test(next) && /^[\p{Lu}\d]/u.test(next) || /\d-$/.test(text) && /^\p{Ll}/u.test(next) && !SUSPENDED.test(next) || /\S\/$/.test(text) || /\d–$/.test(text) && /^\d/.test(next)) {
          joins.push(text.length);             // the word goes on, with its hyphen, dash or slash
        } else if (m && /^\s*\p{Ll}/u.test(next) && !SUSPENDED.test(next)) {
          // drop the hyphen (and spaces after it) from the text; the item keeps it
          const cut = text.length - m[0].length + 1;
          text = text.slice(0, cut);
          from.length = cut;
          joins.push(cut);                     // where the word may break again (reflow)
        } else if (!/\s$/.test(text)) {
          add(' ', null);
        }
      }
    });

    const composed = compose(text, from, items);
    return { ...composed, joins: joins.map(j => composed.at(j)), para, items, spaced };
  }

  // LaTeX documents in its old font encoding draw "ü" as "¨" with a "u" under
  // it, and pdf.js reports both, often in two items ("f¨" "ur"). Read as one
  // letter, the word reads as written ("für"); the letter keeps both sources
  // (the third entry of its from), so an edit of it replaces both.
  // Across two items, only compose when both share the same font and baseline
  // neighbourhood: in formulas like `\hat O`, `ˆ` (roman) and `O` (math italic)
  // belong to different fonts and must not become `Ô`.
  const ACCENTS = {
    '¨': '\u0308', '´': '\u0301', 'ˆ': '\u0302', '˜': '\u0303', '˚': '\u030a', '¸': '\u0327',
    'ˇ': '\u030c', '˘': '\u0306', '˙': '\u0307', '˝': '\u030b', '¯': '\u0304', '˛': '\u0328',
  };
  const LIGATURES = {
    '\ufb00': 'ff', '\ufb01': 'fi', '\ufb02': 'fl', '\ufb03': 'ffi', '\ufb04': 'ffl', '\ufb05': 'st', '\ufb06': 'st',
  };
  const NEEDS_COMPOSE = /[¨´ˆ˜˚¸ˇ˘˙˝¯˛\ufb00-\ufb06]/;

  function canComposeAcrossItems(srcA, srcB, items) {
    if (!items || !srcA || !srcB || srcA[0] === srcB[0]) return true;
    const itA = items[srcA[0]], itB = items[srcB[0]];
    if (!itA || !itB || itA.f !== itB.f) return false;
    return Math.abs(itA.t[5] - itB.t[5]) < itemFontSize(itB) * 0.45;
  }

  // (at: where a position of the text before is in the text after)
  function compose(text, from, items) {
    if (!NEEDS_COMPOSE.test(text)) return { text, from, at: k => k };
    let out = '';
    const src = [], map = [];
    for (let k = 0; k < text.length; k++) {
      map[k] = out.length;
      const lig = LIGATURES[text[k]];
      if (lig) {
        out += lig;
        for (let c = 0; c < lig.length; c++) src.push(from[k]);
        continue;
      }
      const mark = ACCENTS[text[k]], next = text[k + 1];
      const composed = mark && next && /\p{L}/u.test(next) && canComposeAcrossItems(from[k], from[k + 1], items)
        ? (next + mark).normalize('NFC')
        : '';
      if (composed.length === 1) {
        out += composed;
        src.push(from[k + 1] && from[k] ? [...from[k + 1], from[k]] : from[k + 1] || from[k]);
        map[++k] = out.length - 1;
      } else {
        out += text[k];
        src.push(from[k]);
      }
    }
    return { text: out, from: src, at: k => (k < map.length ? map[k] : out.length + k - map.length) };
  }
  const composeText = t => compose(t.replace(/([¨´ˆ˜˚¸ˇ˘˙˝¯˛]) (?=\p{L})/gu, '$1'), []).text;

  // Word-level differences, as [start, end) in the original text and the new text.
  const differences = (a, b) =>
    globalThis.HD_ENGINE.tokenDiff(a, b)
      .filter(d => d.origEnd > d.origStart)
      .map(d => ({ s: d.origStart, e: d.origEnd, t: d.rawTo }));

  const splitAt = (orig, repl, at) => globalThis.HD_ENGINE.splitAt(orig, repl, at);

  // Edits in a paragraph's text, as edits of the items it was made from. An
  // edit's info (what it was, why it changed) goes with what it became.
  function toItems(edits, { text, from, items }) {
    const out = [];
    const localGroups = (s, e) => {
      const src = from.slice(s, e)
        .filter(Boolean)
        .flatMap(([i, o, also]) => (also ? [[i, o], also] : [[i, o]]))
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      if (!src.length) return null;
      const groups = [];
      for (const [i, o] of src) {
        const g = groups[groups.length - 1];
        // (letters of one item with spaces between them are one word, letter-spaced;
        // expanded ligatures map multiple letters to the same item offset)
        if (g && g.i === i && (o <= g.e || !items[i].str.slice(g.e, o).trim())) {
          g.e = Math.max(g.e, o + 1);
        } else {
          groups.push({ i, s: o, e: o + 1 });
        }
      }
      return groups;
    };

    for (const ed of edits) {
      const groups = localGroups(ed.s, ed.e);
      if (!groups) continue;
      if (groups.length === 1) {
        out.push({ ...groups[0], t: ed.t, info: ed.info });
        continue;
      }
      // Spread over several items: word by word, when the words still pair up.
      const words = [...text.slice(ed.s, ed.e).matchAll(/\S+/g)];
      const newWords = ed.t.split(/\s+/).filter(Boolean);
      if (words.length === newWords.length) {
        words.forEach((w, n) => {
          const s = ed.s + w.index, e = s + w[0].length;
          if (w[0] === newWords[n]) return;
          const parts = localGroups(s, e);
          if (!parts) return;
          const info = ed.info && { ...ed.info, from: w[0], to: newWords[n] };
          if (parts.length === 1) {
            out.push({ ...parts[0], t: newWords[n], info });
            return;
          }
          // a word in several items (hyphenated over two lines, or "Fl¨" "ussigkeit"):
          // each gets its part of the new word, by the letters it had
          let at = 0, prev = 0;
          parts.forEach((part, k) => {
            for (let c = s; c < e; c++) if (from[c]?.[0] === part.i) at++;
            const cut = k === parts.length - 1 ? newWords[n].length : Math.max(prev, splitAt(w[0], newWords[n], at));
            // (nothing of the new word on this line: its hyphen goes too)
            const end = cut === prev && k < parts.length - 1 && /^[-\u00ad\u2010]\s*$/.test(items[part.i].str.slice(part.e)) ? items[part.i].str.length : part.e;
            out.push({ ...part, e: end, t: newWords[n].slice(prev, cut), info });
            prev = cut;
          });
        });
      } else {
        out.push({ ...groups[0], t: ed.t, info: ed.info });
        for (const g of groups.slice(1)) out.push({ ...g, t: '' });
      }
    }
    return out;
  }

  // ---------- reflowing a changed paragraph ----------
  // A longer or shorter word must not squeeze or stretch its line. As a
  // typesetter would, the paragraph's words are broken into its lines again,
  // each line as wide as before: justified lines stay justified, ragged ones
  // may run to the column's edge. Paragraphs in one font only, not centred;
  // anything else keeps its lines and changes word by word.
  const measureCtx = new OffscreenCanvas(1, 1).getContext('2d');
  const measure = (text, family) => {
    measureCtx.font = `100px ${family || 'sans-serif'}`;
    return measureCtx.measureText(text).width / 100;
  };

  // Where each line's column ends: the furthest right edge among the page's
  // lines starting at about the same place.
  function columns(items) {
    const lines = [];
    let start = null;
    items.forEach((it, i) => {
      if (!it.str.trim()) {
        if (it.eol && start != null) { lines.push([start, i]); start = null; }
        return;
      }
      if (start == null) start = i;
      if (it.eol) { lines.push([start, i]); start = null; }
    });
    if (start != null) lines.push([start, items.length - 1]);
    const spans = lines.map(([a, b]) => {
      let last = b;
      while (last > a && !items[last].str.trim()) last--;
      return { x0: items[a].t[4], x1: items[last].t[4] + items[last].w };
    });
    const column = x0 => Math.max(x0, ...spans.filter(s => Math.abs(s.x0 - x0) < 30 || (x0 > s.x0 && x0 < s.x0 + 60)).map(s => s.x1));
    // how many of the page's lines end at x1: a justified column's edge is shared
    column.sharing = x1 => spans.filter(s => Math.abs(s.x1 - x1) < 1).length;
    return column;
  }

  // For a word changed in place: the line it is on, and how far that line
  // may grow before it reaches its column's edge. A piece of a line followed by
  // a wide gap (a margin note, a table's next column) may grow into the gap.
  function lineRoom(items, column) {
    const out = new Map();
    let line = [];
    const flush = () => {
      const real = line.filter(i => items[i].str.trim());
      if (real.length) {
        const a = items[real[0]], z = items[real[real.length - 1]];
        const room = Math.max(0, column(a.t[4]) - (z.t[4] + z.w));
        let start = 0;
        real.forEach((i, j) => {
          const it = items[i], next = items[real[j + 1]];
          const size = itemFontSize(it);
          const gap = next ? next.t[4] - (it.t[4] + it.w) : 0;
          if (next && gap <= size * 1.5) return;
          // a piece ends here: before the next one, less a space, or at the column's edge
          const pieceRoom = next ? gap - size * 0.5 : room;
          for (const k of real.slice(start, j + 1)) out.set(k, { lineLast: i, room: Math.max(0, pieceRoom) });
          start = j + 1;
        });
      }
      line = [];
    };
    items.forEach((it, i) => { line.push(i); if (it.eol) flush(); });
    flush();
    return out;
  }

  // How far a one-line paragraph (a heading, a label) may grow to the right:
  // to the next text on its line, or else to the page's right margin, taken
  // as wide as its left one. Its column alone would hold it to its old length.
  function openRight(items, view) {
    if (!view) return null;
    const left = Math.min(...items.filter(it => it.str.trim()).map(it => it.t[4]));
    const margin = view[2] - (left - view[0]);
    return (g, own, size) => {
      const next = items
        .filter((it, i) => !own.has(i) && it.str.trim() && Math.abs(it.t[5] - g.y) < size && it.t[4] >= g.x1 - 1)
        .map(it => it.t[4] - size * 0.5);
      return Math.min(margin, ...next);
    };
  }

  function canReflowParagraph(items, lines, spaced) {
    if (spaced || !lines.length) return false;             // letter-spaced: its words keep their places
    const its = lines.flat().map(i => items[i]);
    if (its.some(it => Math.abs(it.t[1] || 0) > Math.abs(it.t[0]) * 0.01)) return false;   // turned text: its lines do not run along x
    if (new Set(its.map(it => it.f)).size !== 1) return false;                 // bold, italic or math fonts inside
    const sizes = its.map(itemFontSize);
    if (Math.max(...sizes) > Math.min(...sizes) * 1.05) return false;          // a footnote mark, small print inside
    // a line with a column's gap in it is a table's row, not a line of text
    const hasTableGap = lines.some(l =>
      l.some((i, j) => j && items[i].t[4] - (items[l[j - 1]].t[4] + items[l[j - 1]].w) > itemFontSize(items[i]) * 1.5),
    );
    return !hasTableGap;
  }

  // Where a position of the text before is in the new text; null inside a change.
  function mapOffsetToNewText(pos, diffs) {
    let delta = 0;
    for (const d of diffs) {
      if (d.e <= pos && d.s < pos) delta += (d.b - d.a) - (d.e - d.s);
      else if (d.s < pos) return null;
    }
    return pos + delta;
  }

  // A hyphenation point from the PDF (`joins`): kept unchanged outside diffs,
  // or preserved when a word keeps the same prefix before the hyphen (or only
  // respells ss -> ß: "folgen-dermassen" -> "folgen-dermaßen", "Strassen-bahn" -> "Straßen-bahn").
  function mapHyphenJoinToNewText(joinPos, was, text, diffs) {
    const direct = mapOffsetToNewText(joinPos, diffs);
    if (direct != null) return direct;
    const hit = diffs.find(d => d.s < joinPos && joinPos < d.e);
    if (!hit) return null;
    const oldWord = was.slice(hit.s, hit.e);
    const newWord = text.slice(hit.a, hit.b);
    if (/\s/.test(oldWord) || /\s/.test(newWord)) return null;
    const rel = joinPos - hit.s;
    const oldHead = oldWord.slice(0, rel);
    if (newWord.startsWith(oldHead) && rel < newWord.length) return hit.a + rel;
    if (oldWord.replace(/ss/g, 'ß') === newWord) {
      const off = oldHead.replace(/ss/g, 'ß').length;
      if (off > 0 && off < newWord.length) return hit.a + off;
    }
    return null;
  }

  // Which of the new words are changed ones, and where they are in a line,
  // for the highlights: [start, end, info] (what it was, why it changed);
  // neighbours from one change are one mark with their space.
  function computeWordChanges(wordMatches, text, diffs) {
    return wordMatches.map(m => {
      const on = diffs.filter(d => d.a < m.index + m[0].length && d.b > m.index);
      if (!on.length) return null;
      const first = on[0], last = on[on.length - 1];
      const info = on.length === 1
        ? first.info
        : { ...first.info, from: on.map(d => d.info.from).join(' … '), to: text.slice(first.a, last.b) };
      return [Math.max(0, first.a - m.index), Math.min(m[0].length, last.b - m.index), info];
    });
  }

  const BREAK = /[-\u2010\/–]$/;
  const pieceStr = (piece, words) => words[piece.n].slice(piece.a, piece.b) + (piece.hy && !BREAK.test(words[piece.n].slice(piece.a, piece.b)) ? '-' : '');
  const piecesText = (take, words) => take.map(p => pieceStr(p, words)).join(' ');

  function marksForLinePieces(take, words, changed) {
    const out = [];
    let at = 0;
    for (const p of take) {
      const c = changed[p.n];
      if (c) {
        const lo = Math.max(c[0], p.a) - p.a;
        const hi = Math.min(c[1], p.b) - p.a;
        const last = out[out.length - 1];
        if (hi > lo) {
          if (last && lo === 0 && last[1] === at - 1 && last[2] === c[2]) last[1] = at + hi;
          else out.push([at + lo, at + hi, c[2]]);
        }
      }
      at += pieceStr(p, words).length + 1;
    }
    return out;
  }

  // Where a line's pieces are set, as the canvas sets them (pdfhooks.mjs):
  // [x from the line's start, width] each; justified to a width, or as they
  // come, narrowed to fit cap. For the text layer, word by word.
  function placePiecesOnLine(take, words, widthFn, spaceWidth, justifyWidth, capWidth) {
    if (take.length < 2) return undefined;
    const strs = take.map(p => pieceStr(p, words));
    const widths = strs.map(widthFn);
    const sum = widths.reduce((p, q) => p + q, 0);
    const k = widths.length - 1;
    const TS = globalThis.HD_TYPESET;
    if (justifyWidth && TS && k >= 2) {
      const avail = justifyWidth - sum;
      const avg = avail / k;
      if (avail > 0 && avg >= spaceWidth * 0.55) {
        const targets = new Float64Array(k).fill(spaceWidth);
        const lower = new Float64Array(k).fill(Math.min(spaceWidth * 0.6, avg * 0.9));
        const upper = new Float64Array(k).fill(Math.max(spaceWidth * 2.2, avg * 1.35));
        const weights = TS.opticalGapWeights(strs, avail < k * spaceWidth);
        const sol = TS.projectBoxSimplex(targets, lower, upper, avail, weights);
        if (sol.feasible && sol.primalResidual < 1e-4) {
          let x = 0;
          return widths.map((wd, idx) => {
            const at = x;
            x += wd + (idx < k ? sol.gaps[idx] : 0);
            return [+at.toFixed(2), +wd.toFixed(2)];
          });
        }
      }
    }
    const gap = justifyWidth ? (justifyWidth - sum) / k : spaceWidth;
    const naturalTotal = sum + gap * k;
    const squeeze = !justifyWidth && naturalTotal > capWidth ? capWidth / naturalTotal : 1;
    let x = 0;
    return widths.map(wd => {
      const at = x;
      x += (wd + gap) * squeeze;
      return [+at.toFixed(2), +(wd * squeeze).toFixed(2)];
    });
  }

  function reflow(items, { para, text: was, from: sources, spaced, joins }, text, diffs, column, open) {
    const lines = para.map(l => l.filter(i => items[i].str.trim())).filter(l => l.length);
    if (!canReflowParagraph(items, lines, spaced)) return null;

    const its = lines.flat().map(i => items[i]);
    const geo = lines.map(l => {
      const a = items[l[0]], z = items[l[l.length - 1]];
      return { x0: a.t[4], x1: z.t[4] + z.w, y: a.t[5] };
    });
    const x0s = geo.slice(1).map(g => g.x0);
    if (x0s.length && Math.max(...x0s) - Math.min(...x0s) > 3) return null;   // centred or indented lines
    const mids = geo.map(g => (g.x0 + g.x1) / 2);
    if (geo.length > 1 && Math.abs(geo[0].x0 - geo[1].x0) > 3 && Math.max(...mids) - Math.min(...mids) < 3) return null;

    const family = items[lines[0][0]].ff;
    // how the document's font compares with the one measured here
    const fontScale = its.reduce((w, it) => w + it.w, 0) / its.reduce((w, it) => w + measure(it.str, family), 0);
    if (!isFinite(fontScale) || fontScale <= 0) return null;
    const widthFn = str => measure(str, family) * fontScale;
    const spaceWidth = widthFn(' ');
    // where most lines end; a line may stick out (LaTeX's overfull lines)
    const ends = geo.slice(0, -1).map(g => g.x1);
    const near = x => ends.filter(e => Math.abs(e - x) < 2).length;
    const usual = ends.reduce((a, b) => (near(b) > near(a) ? b : a), ends[0]);
    const justified = geo.length > 1 && ends.every(e => usual - e < 2) && geo[geo.length - 1].x1 < usual + 2
      && near(usual) * 2 > ends.length && (geo.length > 2 || column.sharing(usual) >= 3);
    const rightEdge = justified ? usual : Math.max(...geo.map(g => g.x1));
    if (justified) for (const g of geo) g.x1 = Math.min(g.x1, usual + 2);

    // The new text's words, and where each may break as the PDF broke it.
    const wordMatches = [...text.matchAll(/\S+/g)];
    const words = wordMatches.map(m => m[0]);
    const startOf = wordMatches.map(m => m.index);
    const wordAt = pos => {
      let n = 0;
      while (n < words.length && startOf[n] + words[n].length <= pos) n++;
      return n;
    };

    const splits = words.map(() => []);
    for (const j of joins) {
      const nj = mapHyphenJoinToNewText(j, was, text, diffs);
      const n = nj == null ? -1 : wordAt(nj);
      if (n >= 0 && n < words.length && nj > startOf[n]) splits[n].push(nj - startOf[n]);
    }
    const changed = computeWordChanges(wordMatches, text, diffs);

    let wordIdx = 0, charOff = 0;
    const fillLine = (cap, isLast) => {
      const take = [];
      let used = 0;
      while (wordIdx < words.length) {
        const a = charOff;
        const gap = take.length ? spaceWidth * (justified ? 0.85 : 1) : 0;
        const add = widthFn(words[wordIdx].slice(a)) + gap;
        if (!isLast && take.length && used + add > cap * 1.002) {
          // Prefer original PDF hyphen breaks; if none exist and a long changed
          // replacement word would leave a severe gap (>25% of line), fall back
          // to German Liang/WFST morphological hyphenation (hyphen_de.js).
          let candSplits = splits[wordIdx];
          const HY = globalThis.HD_HYPHEN;
          if (!candSplits.length && HY && changed[wordIdx] && words[wordIdx].length >= 8 && (cap - used) > cap * 0.25) {
            candSplits = HY.hyphenatePositions(words[wordIdx]);
          }
          const fit = candSplits
            .filter(j => j > a)
            .sort((x, y) => y - x)
            .find(j => used + gap + widthFn(pieceStr({ n: wordIdx, a, b: j, hy: true }, words)) <= cap * 1.002);
          if (fit != null) {
            take.push({ n: wordIdx, a, b: fit, hy: true });
            charOff = fit;
          }
          break;
        }
        take.push({ n: wordIdx, a, b: words[wordIdx].length });
        used += add;
        wordIdx++;
        charOff = 0;
      }
      return take;
    };

    const own = new Set(lines.flat());
    const size = itemFontSize(its[0]);
    // text beside the paragraph (a table's next cell, another label) ends its column
    const beside = Math.min(...items
      .filter((it, i) => !own.has(i) && it.str.trim() && it.t[4] >= rightEdge - 1
        && it.t[5] < geo[0].y + size && it.t[5] > geo[geo.length - 1].y - size)
      .map(it => it.t[4] - size * 0.5));
    const edgeOf = x0 => Math.max(rightEdge, Math.min(column(x0), beside));
    // Each line's start and end in the text as read before.
    const lineSpans = lines.map(l => {
      const mine = new Set(l);
      let a = -1, b = -1;
      sources.forEach((f, k) => {
        if (f && (mine.has(f[0]) || (f[2] && mine.has(f[2][0])))) {
          if (a < 0) a = k;
          b = k + 1;
        }
      });
      return [a, b];
    });

    // Lines before the first changed one stay as they are. From it, the words
    // are set again, until a line starts where it started before with nothing
    // changed after it: it and the lines after it stay too.
    const changedLine = n =>
      diffs.some(d => d.s < (lineSpans[n + 1]?.[0] ?? Infinity) && (d.e > lineSpans[n][0] || d.s >= lineSpans[n][0]));
    const firstLine = geo.findIndex((_, n) => lineSpans[n][0] >= 0 && changedLine(n));
    if (firstLine < 0) return [];

    const firstStart = lineSpans[firstLine][0];
    const begin = mapOffsetToNewText(firstStart, diffs) ?? Math.min(...diffs.filter(d => d.e > firstStart).map(d => d.a));
    wordIdx = wordAt(begin);
    charOff = wordIdx < words.length ? Math.max(0, begin - startOf[wordIdx]) : 0;

    const out = [];
    let stopped = false;
    for (let n = firstLine; n < geo.length; n++) {
      if (n > firstLine && lineSpans[n][0] >= 0 && diffs.every(d => d.e <= lineSpans[n][0] && d.s < lineSpans[n][0])) {
        const at = mapOffsetToNewText(lineSpans[n][0], diffs);
        if (wordIdx < words.length && at === startOf[wordIdx] + charOff) { stopped = true; break; }
      }
      const g = geo[n], isLast = n === geo.length - 1;
      const edge = geo.length === 1 && open ? Math.max(column(g.x0), open(g, own, size)) : edgeOf(g.x0);
      const cap = justified && !isLast ? g.x1 - g.x0 : edge - g.x0;
      out.push({ line: n, take: fillLine(cap, false), justify: justified && !isLast, width: g.x1 - g.x0, cap });
    }

    // The words ran out before the lines: the last line with words ends the
    // paragraph, so it is not justified; those after it are empty.
    if (!stopped && wordIdx >= words.length) {
      const end = out.findLast(o => o.take.length);
      if (end) { end.justify = false; end.cap = Math.max(end.cap, end.width); }
    }

    // Words left over: the paragraph needs more lines. They go below it if
    // nothing else is there (and the overflow is worth a line); otherwise the
    // last line takes them and is squeezed a little.
    const more = [];
    if (!stopped && wordIdx < words.length && out.length) {
      const lastGeo = geo[geo.length - 1], lastOut = out[out.length - 1];
      const restTake = [
        { n: wordIdx, a: charOff, b: words[wordIdx].length },
        ...words.slice(wordIdx + 1).map((_, k) => ({ n: wordIdx + 1 + k, a: 0, b: words[wordIdx + 1 + k].length })),
      ];
      const leading = geo.length > 1 ? Math.abs(geo[0].y - geo[geo.length - 1].y) / (geo.length - 1) : size * 1.2;
      const cap = edgeOf(lastGeo.x0) - lastGeo.x0;
      const spaceBelowIsFree = lineCount => !items.some((it, i) =>
        !own.has(i) && it.str.trim() &&
        it.t[5] < lastGeo.y - 0.5 && it.t[5] > lastGeo.y - leading * (lineCount + 0.6) &&
        it.t[4] < lastGeo.x0 + cap && it.t[4] + it.w > lastGeo.x0,
      );

      const extraLines = [];
      const left = restTake.slice();
      while (left.length) {
        const take = [];
        let used = 0;
        while (left.length) {
          const add = widthFn(pieceStr(left[0], words)) + (take.length ? spaceWidth : 0);
          if (take.length && used + add > cap) break;
          take.push(left.shift());
          used += add;
        }
        extraLines.push({
          text: piecesText(take, words),
          marks: marksForLinePieces(take, words, changed),
          xs: placePiecesOnLine(take, words, widthFn, spaceWidth, null, cap),
        });
      }

      if (widthFn(piecesText(restTake, words)) > cap * 0.03 && spaceBelowIsFree(extraLines.length)) {
        // the old last line is now a full line of the paragraph
        // (justified, it is as wide as the paragraph's other lines, not as it was)
        if (justified || geo.length === 1) {
          lastOut.justify = justified;
          if (justified) lastOut.width = rightEdge - lastGeo.x0;
        }
        extraLines.forEach((l, n) => more.push({ dy: -leading * (n + 1), ...l, cap }));
      } else {
        lastOut.take = [...lastOut.take, ...restTake];
      }
    }

    const edits = [];
    out.forEach(({ line, take, justify, width: lw, cap }, n) => {
      const l = lines[line], newLineText = piecesText(take, words);
      // the line as read before (accents composed, as its paragraph was read; a
      // word broken at its end with its hyphen)
      const [a, b] = lineSpans[line];
      const orig = a < 0 ? '' : was.slice(a, b).replace(/\s+/g, ' ').trim() + (joins.includes(b) && !BREAK.test(was.slice(a, b)) ? '-' : '');
      const extra = n === out.length - 1 && more.length ? more : null;
      if (orig === newLineText && !extra) return;     // this line reads as before

      const xs = placePiecesOnLine(take, words, widthFn, spaceWidth, justify ? lw : null, cap);
      const lineMeta = { justify, width: lw, cap };
      if (xs) lineMeta.xs = xs;
      if (extra) lineMeta.more = extra;

      l.forEach((i, j) => {
        if (j === 0) {
          edits.push({ i, s: 0, e: items[i].str.length, t: newLineText, marks: marksForLinePieces(take, words, changed), line: lineMeta, of: l[0] });
        } else {
          edits.push({ i, s: 0, e: items[i].str.length, t: '', of: l[0] });
        }
      });
    });
    return edits;
  }

  const DOC_SAMPLE_MAX = 20000;
  let docSample = '';
  let docStats = null;

  function recordPageText(idx, text) {
    if (pagesText.has(idx)) return;
    pagesText.set(idx, text);
    if (docSample.length < DOC_SAMPLE_MAX) {
      docSample = (docSample ? docSample + ' ' : '') + text;
      if (docSample.length > DOC_SAMPLE_MAX) docSample = docSample.slice(0, DOC_SAMPLE_MAX);
      docStats = null;
    }
  }

  function getDocStats(E) {
    if (!docStats) {
      docStats = {
        german: E.germanSpelling(docSample, 3),
        docGerman: E.language(docSample).lang === 'de',
        swiss: E.isSwiss(docSample),
      };
    }
    return docStats;
  }

  async function resolvePageJobs(E, jobs, { priority, page }) {
    const flat = [];
    const calls = [];
    const resolvers = [];
    for (const j of jobs) {
      if (!j.r.pieces.some(p => typeof p === 'object')) continue;
      resolvers.push(E.resolve(j.r.pieces, rankJobs => new Promise(resolve => {
        const start = flat.length;
        for (const rj of rankJobs) flat.push(rj);
        calls.push({ start, len: rankJobs.length, resolve, job: j });
      })));
    }
    if (!flat.length) { await Promise.all(resolvers); return; }
    const { packed, unpack } = E.packJobs(flat);
    let picks = null;
    try {
      const raw = await browser.runtime.sendMessage({ type: 'rank', jobs: packed, priority, page });
      if (Array.isArray(raw)) picks = E.unpackPicks(raw, unpack, new Array(flat.length).fill(null));
    } catch { /* background not available: the rules' text stands */ }
    for (const c of calls) c.resolve(picks ? picks.slice(c.start, c.start + c.len) : null);
    await Promise.all(resolvers);
    if (picks) {
      for (const c of calls) {
        c.job.text = E.renderPieces(c.job.r.pieces);
        c.job.ranked = true;
      }
    }
  }

  // Pages started in background find-indexing mode that can be promoted to
  // foreground priority immediately if the user jumps to them.
  const bgInFlight = new Map();
  function promotePage(idx) {
    bgInFlight.get(idx)?.();
    browser.runtime.sendMessage({ type: 'rank-promote', page: idx }).catch(() => {});
  }

  // reply(answer): the page's edits; redraw(answer): better edits after it was drawn
  // How long a page waits to be drawn once, with the model's picks. A model
  // that has read the text before answers in time; otherwise the page appears
  // with the rules' text, and is drawn again should the model change it.
  const GRACE = 50;

  async function convertPage({ page: idx, items, view, bg = false }, reply, redraw) {
    const E = await engine();
    settings ||= await loadSettings();
    const pageText = composeText(items.map(it => it.str).join(' '));
    recordPageText(idx, pageText);
    if (E.isMeta(pageText, 'page')) return reply({ edits: [], version: 1, changes: [] });
    const { german, docGerman, swiss } = getDocStats(E);
    const isGermanText = t => E.language(t).lang === 'de';
    const jobs = [];
    for (const para of paragraphs(items)) {
      const asm = assemble(items, para);
      if (!asm.text.trim() || !(docGerman || isGermanText(asm.text))) continue;
      const r = E.convert(asm.text, { mode: settings.mode, context: pageText, page: true, german: german || E.germanSpelling(asm.text), swiss, rejects: settings.rejects });
      jobs.push({ asm, r, text: r.text });
    }
    pageJobs.set(idx, jobs);
    const column = columns(items);
    const open = openRight(items, view);
    const room = lineRoom(items, column);
    // "beziehungsweise" for "respektive" is long: where its line cannot take it,
    // and cannot be set anew, the usual short form
    const fitted = ed => ed.t === 'beziehungsweise' && (ed.room ?? 0) < itemFontSize(items[ed.i]) * 3 ? { ...ed, t: 'bzw.' } : ed;
    const editsNow = () => jobs.flatMap(j => {
      if (j.text === j.asm.text) return [];
      const diffs = describe(j);
      return reflow(items, j.asm, j.text, diffs, column, open) || toItems(diffs, j.asm).map(ed => fitted({ ...ed, ...room.get(ed.i) }));
    });
    const choices = settings.llm && jobs.some(j => j.r.pieces.some(p => typeof p === 'object'));
    let answered = false;
    // A final answer carries the page's list of changes (a cache may keep it);
    // one given before the model has spoken does not.
    const answer = (version, final) => {
      if (answered) return;
      answered = true;
      reply({ edits: editsNow(), version, ...(final ? { changes: perPage.get(idx) } : {}) });
    };
    if (!choices) { tally(idx, jobs); answer(1, true); return; }
    // Foreground pages wait briefly so they draw once with model picks, falling
    // back to rules-only if the model takes longer. Background find-layer pages
    // finish one at a time without spawning a backlog unless promoted to foreground.
    let timer = null;
    const armFallback = () => {
      if (timer || answered) return;
      timer = setTimeout(() => { tally(idx, jobs); answer(1, false); }, GRACE);
    };
    if (!bg) armFallback();
    else bgInFlight.set(idx, armFallback);
    await resolvePageJobs(E, jobs, { priority: bg ? 0 : 1, page: idx });
    bgInFlight.delete(idx);
    clearTimeout(timer);
    tally(idx, jobs);
    if (!answered) answer(2, true);
    else redraw({ page: idx, edits: editsNow(), version: 2, changes: perPage.get(idx) });
  }

  // A paragraph's differences, each with where it is in the new text (a to b)
  // and its info for the card over a changed word: what the PDF says, what it
  // reads now, and why (as on web pages, content.js).
  function describe(j) {
    let delta = 0;
    return differences(j.asm.text, j.text).map(d => {
      const a = d.s + delta, b = a + d.t.length, from = j.asm.text.slice(d.s, d.e);
      delta += d.t.length - (d.e - d.s);
      const note = globalThis.HD_ENGINE.explain(j.r.pieces, a, b, from, d.t, { mode: settings.mode, llm: settings.llm, ranked: j.ranked });
      return { ...d, a, b, info: { from, to: d.t, note } };
    });
  }

  // ---------- a selection, for the popup's "Report a mistake" ----------
  // The converted paragraphs of each page, so a selection in the text layer can be
  // tied to what the PDF says there: the change inside it (put back by storing the
  // place, engine.js rejection; the viewer then opens the PDF again) or, with no
  // change in it, the sentence around a missed word.
  const pageJobs = new Map();
  const squash = t => t.replace(/\s+/g, ' ').trim();
  function selection() {
    const sel = getSelection();
    const word = squash(sel?.toString() || '').slice(0, 200);
    if (!word || !pageJobs.size) return undefined;
    const layer = sel.anchorNode?.parentElement?.closest?.('[data-page-number]');
    const here = layer ? Number(layer.getAttribute('data-page-number')) - 1 : -1;
    const order = [...pageJobs.keys()].sort((p, q) => {
      if (p === here) return -1;
      if (q === here) return 1;
      return p - q;
    });
    const wrong = [];
    let context = '';
    for (const idx of order) {
      for (const j of pageJobs.get(idx)) {
        const now = squash(j.text);
        if (!now.includes(word)) continue;
        if (!context) {
          const was = squash(j.asm.text), i = was.indexOf(word);
          if (i >= 0) context = was.slice(Math.max(0, i - 80), i + word.length + 80);
        }
        if (j.text === j.asm.text) continue;
        for (const d of describe(j)) {
          const to = squash(d.t);
          if (!to || !d.info.from.trim() || !(word.includes(to) || to.includes(word))) continue;
          wrong.push({ ...globalThis.HD_ENGINE.rejection(j.asm.text, d.s, d.e), to: d.t, note: d.info.note, page: idx + 1 });
        }
      }
    }
    let page = '';
    try {
      const u = new URL(location.href);
      if (/^https?:$/.test(u.protocol)) page = u.origin + u.pathname;
    } catch {}
    return { word, context: context || word, page, lang: document.documentElement.lang || '', wrong: wrong.slice(0, 8), pdf: true };
  }
  browser.runtime?.onMessage?.addListener(msg => {
    if (msg === 'hd-selection') { const s = selection(); return s && Promise.resolve(s); }
  });

  // What changed on each page, for the popup's count and list.
  const perPage = new Map();
  function tally(idx, jobs) {
    perPage.set(idx, jobs.flatMap(j => differences(j.asm.text, j.text).map(d => [j.asm.text.slice(d.s, d.e), d.t])));
    publish();
  }
  // A page answered from a cache brings its list along, and its text: the
  // pages converted after it judge the document's spelling by all it has seen.
  function remember(idx, list, items) {
    if (Array.isArray(items)) recordPageText(idx, items.map(it => it.str).join(' '));
    perPage.set(idx, list);
    publish();
  }
  let publishTimer = null;
  function publish() {
    clearTimeout(publishTimer);
    publishTimer = setTimeout(() => {
      publishTimer = null;
      changes.clear();
      count = 0;
      for (const l of perPage.values()) for (const [from, to] of l) {
        count++;
        const k = from + '\0' + to;
        changes.set(k, (changes.get(k) || 0) + 1);
      }
      browser.runtime.sendMessage({
        type: 'count', count, meta: false, top: window.top === window, href: location.href,
        changes: [...changes].sort((a, b) => b[1] - a[1]).slice(0, 300).map(([k, n]) => [...k.split('\0'), n]),
        names: [],
      }).catch(() => {});
    }, 250);
  }

  // "Highlight changes on page", for the viewer (pdfhooks.mjs), live: it tints
  // the changed words while the page's <html> carries data-hdfx-highlight.
  function highlights() {
    const set = on => document.documentElement.toggleAttribute('data-hdfx-highlight', !!on);
    browser.storage.local.get('highlight').then(s => set(s.highlight), () => {});
    browser.storage.onChanged.addListener((ch, area) => { if (area === 'local' && 'highlight' in ch) set(ch.highlight.newValue); });
  }

  return { convertPage, promotePage, remember, highlights, status: () => ({ count, mode: settings?.mode || 'hamburg' }) };
})();
