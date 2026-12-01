// Rewrites Swiss Standard German on the page. Two passes: the rules land
// immediately, then the baby LLM settles the choices they could not decide and
// the text is patched again. Only text nodes are touched (never the DOM
// structure), and originals are kept so switching off restores the page.
// A sentence that runs through a link or a bold word ("die <a>Offerte</a>") is
// converted as one text, and the result goes back into the nodes it came from.
(() => {
  const TOKEN = /\p{L}+|\p{N}+(?:['’.,]\p{N}+)*|\s+|[^\p{L}\p{N}\s]/gu;   // 1'250'000 is one token
  const RESYNC = 3;     // tokens that must match again after a change
  const REACH = 40;     // how far, in tokens, a change may reach on either side
  if (typeof module !== 'undefined' && module.exports) module.exports = { diff, splitAt, spread };
  // A PDF shown in the viewer page is converted by pdfview.js instead.
  if (typeof document === 'undefined' || document.documentElement?.hasAttribute('data-hdfx-pdf')) return;
  const E = globalThis.HD_ENGINE;
  // text node -> its run: { nodes, origs, convs (per node), orig, conv (joined), counted, pieces }
  const originals = new Map();
  let host = location.hostname;
  let mode = 'hamburg', llm = true, count = 0, active = false, observer = null, pageMeta = false, pageGerman = false, pageSwiss = false;
  const queue = [];
  let pumping = false;
  let reported = '', reportTimer = null, lateTimer = null, domVersion = 0;
  let highlight = false;
  let rejects = [];     // places the reader put back (engine.js, rejection)

  // Tell the background what this frame has done, so the popup can add up all
  // frames. Work often happens in an iframe the popup never talks to.
  function report() {
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      const { changes, names } = summary();
      const sig = JSON.stringify([count, pageMeta, changes, names]);
      if (sig === reported) return;
      reported = sig;
      browser.runtime.sendMessage({
        type: 'count', count, meta: pageMeta, changes, names,
        top: window.top === window, href: location.href,
      }).catch(() => {});
      paint();
    }, 300);
  }

  // ---------- what changed, for the popup's list and the highlights ----------

  // Word-level differences between a node's original and converted text, as
  // [start, end, from, to] with offsets into the converted text. Rewrites are
  // local (a word, an article with its noun, a particle moved to the clause end),
  // so after a mismatch the next few matching tokens are searched for nearby.
  function diff(a, b) {
    const x = a.match(TOKEN) || [], y = b.match(TOKEN) || [];
    const out = [];
    let i = 0, j = 0, at = 0;
    const same = (p, q) => {
      for (let k = 0; k < RESYNC; k++) {
        if (p + k >= x.length && q + k >= y.length) return true;
        if (x[p + k] !== y[q + k]) return false;
      }
      return true;
    };
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { at += y[j].length; i++; j++; continue; }
      let best = null;
      for (let s = 1; s <= 2 * REACH && !best; s++)
        for (let di = Math.max(0, s - REACH); di <= Math.min(s, REACH); di++) {
          const dj = s - di;
          if (i + di <= x.length && j + dj <= y.length && same(i + di, j + dj)) { best = [di, dj]; break; }
        }
      const [di, dj] = best || [x.length - i, y.length - j];
      let from = x.slice(i, i + di).join(''), to = y.slice(j, j + dj).join('');
      let start = at;
      // A bare insertion or deletion ("… nach Bern" -> "… nach Bern um") reads
      // better with the word before it.
      if ((!from.trim() || !to.trim()) && (from.trim() || to.trim())) {
        let k = 1;
        while (i - k >= 0 && /^\s+$/.test(x[i - k])) k++;
        if (i - k >= 0) {
          const before = x.slice(i - k, i).join('');
          from = before + from; to = before + to; start -= before.length;
        }
      }
      const lead = to.length - to.trimStart().length;
      if (from.trim() || to.trim())
        out.push([start + lead, start + to.trimEnd().length, from.trim(), to.trim()]);
      at += y.slice(j, j + dj).join('').length; i += di; j += dj;
    }
    return out;
  }

  const changesOf = rec => {
    if (rec.diff?.conv !== rec.conv) rec.diff = { conv: rec.conv, list: diff(rec.orig, rec.conv) };
    return rec.diff.list;
  };

  // ---------- a run's text, node by node ----------
  // Offsets in a run's converted text, and the nodes they fall in.
  const runs = () => new Set(originals.values());
  const shows = (run, n) => {
    if (!n.isConnected) return false;
    const i = run.nodes.indexOf(n);
    return i >= 0 && originals.get(n) === run && n.nodeValue === run.convs[i];
  };
  const current = run => run.nodes.every(n => shows(run, n));
  function starts(run) {
    if (run.starts?.convs !== run.convs) {
      let at = 0;
      run.starts = { convs: run.convs, list: run.convs.map(c => { const s = at; at += c.length; return s; }) };
    }
    return run.starts.list;
  }
  // [node, from, to] for each node a span of the run's text [a, b) touches, if it still shows the run's text
  function local(run, a, b) {
    const st = starts(run), out = [];
    run.nodes.forEach((n, i) => {
      const s = st[i], e = s + run.convs[i].length;
      if (e > a && s < b && shows(run, n)) out.push([n, Math.max(a, s) - s, Math.min(b, e) - s]);
    });
    return out;
  }
  // a run's offset as a place in a node: a start in the node it begins, an end in the one it ends
  function point(run, k, end) {
    const st = starts(run);
    for (let i = 0; i < run.nodes.length; i++) {
      const s = st[i], e = s + run.convs[i].length;
      if (end ? k > s && k <= e : k >= s && k < e) return [run.nodes[i], k - s];
    }
    const i = end ? run.nodes.length - 1 : 0;
    return [run.nodes[i], end ? run.convs[i].length : 0];
  }

  // Words the model kept because they are part of a name, with their offsets in
  // the converted text: just the name word, not the article that came with it.
  function namesOf(rec) {
    if (!rec.pieces) return [];
    const out = [];
    let at = 0;
    for (const p of rec.pieces) {
      const text = typeof p === 'string' ? p : E.renderPieces([p]);
      if (typeof p === 'object' && p.named && p.options[p.pick] !== p.orig) {
        const off = Math.max(0, p.name[0] - p.at), len = p.name[1] - p.name[0];
        out.push([at + off, at + off + len, p.orig.slice(off, off + len)]);
      }
      at += text.length;
    }
    return out;
  }

  function summary() {
    const changes = new Map(), names = new Map();
    for (const rec of runs()) {
      if (!current(rec)) continue;
      for (const [, , from, to] of changesOf(rec)) {
        const k = from + '\0' + to;
        changes.set(k, (changes.get(k) || 0) + 1);
      }
      for (const [, , word] of namesOf(rec)) names.set(word, (names.get(word) || 0) + 1);
    }
    for (const [el, map] of attrs) for (const [name, rec] of map) {
      if (!el.isConnected || el.getAttribute(name) !== rec.conv) continue;
      for (const [, , from, to] of changesOf(rec)) {
        const k = from + '\0' + to;
        changes.set(k, (changes.get(k) || 0) + 1);
      }
    }
    const top = (m, n) => [...m].sort((p, q) => q[1] - p[1]).slice(0, n);
    return {
      changes: top(changes, 300).map(([k, n]) => [...k.split('\0'), n]),
      names: top(names, 100),
    };
  }

  // Changed words tinted, names the model kept underlined. CSS Custom
  // Highlights colour text ranges without wrapping them in elements, so the page
  // itself stays exactly as the site built it.
  const STYLE_ID = 'hochdeutsch-fixer-highlight';
  function paint() {
    if (!globalThis.CSS?.highlights || typeof Highlight === 'undefined') return;
    CSS.highlights.delete('hd-changed');
    CSS.highlights.delete('hd-name');
    document.getElementById(STYLE_ID)?.remove();
    armHover();
    if (!highlight || !active) return;
    const changed = [], kept = [];
    const range = (node, a, b) => {
      const r = document.createRange();
      r.setStart(node, Math.min(a, node.length));
      r.setEnd(node, Math.min(b, node.length));
      return r;
    };
    for (const rec of runs()) {
      for (const [a, b] of changesOf(rec)) if (b > a) for (const [node, x, y] of local(rec, a, b)) if (node.isConnected) changed.push(range(node, x, y));
      for (const [a, b] of namesOf(rec)) for (const [node, x, y] of local(rec, a, b)) if (node.isConnected) kept.push(range(node, x, y));
    }
    CSS.highlights.set('hd-changed', new Highlight(...changed));
    CSS.highlights.set('hd-name', new Highlight(...kept));
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = '::highlight(hd-changed){background-color:rgba(255,200,0,.45)}'
      + '::highlight(hd-name){text-decoration:underline dotted #0a84ff 2px}'
      + '::highlight(hd-hover){background-color:rgba(255,170,0,.7)}';
    (document.head || document.documentElement).append(style);
  }

  // ---------- the original, on hover ----------
  // With highlights on, pointing at a changed word shows what the site wrote and
  // why it changed: a rule, the model's pick (and what it picked over), or the
  // ss/ß spelling; a name the model kept says what kind of name it took it for.
  // The card lives in a closed shadow root on top of the page: the page's styles
  // cannot reach it, it takes no pointer events, and the text stays untouched.
  const NAME_KINDS = { PER: "a person's name", LOC: 'a place', ORG: 'an organisation' };
  let tip = null, shownKey = null, hideTimer = null, frame = 0, armed = false;

  const choicesOf = rec => E.choicesOf(rec.pieces);
  const why = (rec, a, b, from, to) => E.explain(rec.pieces, a, b, from, to, { mode, llm, ranked: rec.ranked });

  // The changed word or kept name under the pointer, if any. The caret position
  // lands on the nearest text even beside it, so the word's own boxes decide.
  function hit(x, y) {
    let node, off;
    const pos = document.caretPositionFromPoint?.(x, y);
    if (pos) { node = pos.offsetNode; off = pos.offset; }
    else { const r = document.caretRangeFromPoint?.(x, y); node = r?.startContainer; off = r?.startOffset; }
    const rec = node && originals.get(node);
    if (!rec || !shows(rec, node)) return null;
    off += starts(rec)[rec.nodes.indexOf(node)];       // in the run's text
    const spans = [
      ...changesOf(rec).filter(([a, b]) => b > a).map(([a, b, from, to]) => ({ a, b, from, to, note: () => why(rec, a, b, from, to) })),
      ...namesOf(rec).map(([a, b, word]) => {
        const p = choicesOf(rec).find(([s, e]) => s <= a && e >= b)?.[2];
        return { a, b, from: null, to: word, note: () => `Kept as written: looks like ${NAME_KINDS[p?.nameInfo?.kind] || 'a name'}`
          + (p ? ` (otherwise „${p.options[p.pick]}“)` : '') };
      }),
    ];
    for (const s of spans) {
      if (off < s.a || off > s.b) continue;
      const parts = local(rec, s.a, s.b);
      if (!parts.length) continue;
      const range = document.createRange();
      range.setStart(...point(rec, s.a, false));
      range.setEnd(...point(rec, s.b, true));
      const rect = [...range.getClientRects()].find(r => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1);
      if (rect) return { ...s, range, rect, key: s.a + ':' + s.b, node };
    }
    return null;
  }

  function el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    parent?.append(e);
    return e;
  }

  function makeTip() {
    const host = document.createElement('hochdeutsch-fixer-tip');
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
    const root = host.attachShadow({ mode: 'closed' });
    const style = el('style', null, root);
    style.textContent = `
      :host { --bg: #fff; --fg: #1d1d1f; --muted: #6e6e73; --line: rgba(0,0,0,.12); --mark: #e8a200; }
      @media (prefers-color-scheme: dark) { :host { --bg: #2b2a33; --fg: #fbfbfe; --muted: #a8a8b3; --line: rgba(255,255,255,.14); --mark: #ffc845; } }
      .card { position: fixed; left: 0; top: 0; max-width: min(320px, calc(100vw - 12px)); box-sizing: border-box; padding: 7px 10px 8px;
        font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg);
        border: 1px solid var(--line); border-radius: 7px; box-shadow: 0 6px 20px rgba(0,0,0,.14), 0 1px 3px rgba(0,0,0,.08);
        opacity: 0; transform: translate3d(var(--x, 0), calc(var(--y, 0) + var(--dy, 4px)), 0);
        transition: opacity 120ms ease-out, transform 180ms cubic-bezier(.2,.8,.2,1); will-change: transform, opacity; }
      .card.on { opacity: 1; --dy: 0px; }
      .card.below { --dy: -4px; }
      .card.on.below { --dy: 0px; }
      .card.still { transition: none; }
      .row { hyphens: auto; overflow-wrap: anywhere; }
      /* strike and underline as backgrounds, cloned onto every line a long word wraps to */
      .from, .to { -webkit-box-decoration-break: clone; box-decoration-break: clone; background-repeat: no-repeat; }
      .from { color: var(--muted); background-image: linear-gradient(currentColor, currentColor);
        background-position: 0 56%; background-size: 100% 1.5px; }
      .card.fresh .from { animation: strike 220ms 70ms cubic-bezier(.4,0,.2,1) both; }
      @keyframes strike { from { background-size: 0% 1.5px; } }
      .arrow { color: var(--muted); font-size: 12px; margin: 0 2px 0 5px; }
      .to { font-weight: 600; padding-bottom: 1px; background-image: linear-gradient(var(--mark), var(--mark));
        background-position: 0 100%; background-size: 100% 2px; }
      .row.kept .from, .row.kept .arrow { display: none; }
      .row.kept .to { background: none; text-decoration: underline dotted #0a84ff 2px; text-underline-offset: 3px; }
      .note { margin-top: 3px; font-size: 11.5px; color: var(--muted); overflow-wrap: anywhere; }
      .note:empty { display: none; }
      @media (prefers-reduced-motion: reduce) {
        .card { transition: opacity 100ms linear; transform: translate3d(var(--x, 0), var(--y, 0), 0); }
        .card.fresh .from { animation: none; }
      }`;
    const card = el('div', 'card', root);
    card.setAttribute('role', 'tooltip');
    card.lang = 'de';                          // German hyphenation for long compounds
    const row = el('div', 'row', card);
    const from = el('span', 'from', row);
    el('span', 'arrow', row).textContent = '→\u00a0';   // the arrow stays with the new word
    const to = el('span', 'to', row);
    const note = el('div', 'note', card);
    document.documentElement.append(host);
    return { host, card, row, from, to, note };
  }

  function show(h) {
    clearTimeout(hideTimer);
    if (h.key + h.to === shownKey && tip?.card.classList.contains('on')) return;
    tip ||= makeTip();
    if (!tip.host.isConnected) document.documentElement.append(tip.host);
    const { card, row, from, to, note } = tip;
    const wasOn = card.classList.contains('on');
    shownKey = h.key + h.to;
    row.classList.toggle('kept', h.from == null);
    from.textContent = h.from || '∅';
    to.textContent = h.to || '∅';
    note.textContent = h.note();
    // where it goes: above the word, or below it at the top of the window
    const w = card.offsetWidth, ht = card.offsetHeight, gap = 8;
    const x = Math.round(Math.max(6, Math.min(h.rect.left + h.rect.width / 2 - w / 2, innerWidth - w - 6)));
    let y = Math.round(h.rect.top - ht - gap);
    const below = y < 6;
    if (below) y = Math.round(h.rect.bottom + gap);
    // from word to word it glides; out of nowhere it fades in where it belongs
    if (!wasOn) { card.classList.add('still'); card.classList.toggle('below', below); }
    card.style.setProperty('--x', x + 'px');
    card.style.setProperty('--y', y + 'px');
    card.classList.remove('fresh');
    void card.offsetWidth;                       // start the strike again
    card.classList.add('fresh');
    if (!wasOn) { card.classList.remove('still'); void card.offsetWidth; }
    card.classList.add('on');
    if (globalThis.CSS?.highlights && typeof Highlight !== 'undefined') {
      const hl = new Highlight(h.range);
      hl.priority = 1;
      CSS.highlights.set('hd-hover', hl);
    }
  }

  function hide(now) {
    clearTimeout(hideTimer);
    const go = () => {
      shownKey = null;
      tip?.card.classList.remove('on', 'fresh');
      globalThis.CSS?.highlights?.delete('hd-hover');
    };
    // a short grace, so the card glides between neighbouring words instead of blinking
    if (now) go(); else hideTimer = setTimeout(go, 90);
  }

  function onMove(e) {
    if (e.pointerType === 'touch') return;
    const { clientX: x, clientY: y } = e;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const h = hit(x, y);
      h ? show(h) : hide();
    });
  }
  const onTap = e => {
    if (e.pointerType !== 'touch') return;
    const h = hit(e.clientX, e.clientY);
    h ? show(h) : hide(true);
  };
  const onKey = e => { if (e.key === 'Escape') hide(true); };
  const onScroll = () => hide(true);

  // Listening only while highlights are on, and only where something changed.
  function armHover() {
    const want = highlight && active && originals.size > 0;
    if (want === armed) return;
    armed = want;
    const add = want ? addEventListener : removeEventListener;
    add('pointermove', onMove, { passive: true, capture: true });
    add('pointerdown', onTap, { passive: true, capture: true });
    add('keydown', onKey, true);
    add('scroll', onScroll, { passive: true, capture: true });
    add('wheel', onScroll, { passive: true, capture: true });
    add('blur', onScroll);
    if (!want) { hide(true); tip?.host.remove(); }
  }

  const SKIP = 'script,style,noscript,textarea,input,select,code,pre,kbd,samp,[contenteditable=""],[contenteditable="true"]';
  // Quotes, definitions, titles, abbreviations and variables around a word or
  // two name it rather than use it. Italics only do where something says so:
  // quotation marks around them, a naming word beside them ("sagt man
  // <em>Velo</em>", "<i>Velo</i> heisst …"), or a list of them ("<em>Velo</em>,
  // <em>Trottoir</em> und <em>Glace</em>"). Otherwise they stress a word ("ein
  // neues <em>Velo</em>", "ein <i>sehr</i> grosser Entscheid"), which is
  // converted with the sentence around it. (A sentence about words, "in der
  // Schweiz sagt man Velo", is left alone by engine.js anyway.)
  const MENTION = 'q,cite,dfn,abbr,var';
  const ITALIC = 'em,i';
  // Strong naming words may sit up to three words before the italic ("die
  // Zürcher nennen es <i>Velo</i>"). Speech/writing verbs only count with
  // filler words ("sagt man <i>Velo</i>", not "schreibt seinem <i>Mami</i>"),
  // and "statt" only directly before a bare word ("statt <i>Velo</i>", not
  // "Statt dem <i>Velo</i> nahm er den Bus").
  const NAMING_STRONG = 'heisst|heißt|heissen|heißen|hiess|hieß|hiessen|hießen|nennt|nennen|nannte|nannten|Wort|Wörter|Begriff|Begriffe|Ausdruck|Ausdrücke|Bezeichnung|Bezeichnungen|Helvetismus|Helvetismen';
  const NAMING_SPEECH = 'sagt|sagen|sagte|sagten|schreibt|schreiben|schrieb|schrieben|spricht|sprechen|sprach|sprachen';
  const SPEECH_FILL = 'man|hier|dort|dazu|auch|oft|meist|eher|lieber|einfach|es|noch|immer';
  // (word edges by letters: \b knows only ASCII, so "hieß" never ended a word)
  const NAMING_BEFORE = new RegExp(`(?:(?<![\\p{L}\\p{N}])(?:${NAMING_STRONG})(?![\\p{L}\\p{N}])(?:[\\s,:]+[^\\s.!?]+){0,3}|(?<![\\p{L}\\p{N}])(?:${NAMING_SPEECH})(?![\\p{L}\\p{N}])(?:[\\s,:]+(?:${SPEECH_FILL})(?![\\p{L}\\p{N}])){0,2}|(?<![\\p{L}\\p{N}])(?:statt|anstatt|anstelle)(?![\\p{L}\\p{N}])|[„“"«»‹›‚‘])[\\s,:]*$`, 'iu');
  // A bare noun before "heisst"/"bedeutet" is being defined ("<i>Spital</i>
  // heisst …"); one after an article ("Das <i>Velo</i> bedeutet mir viel") is not.
  const DET_BEFORE = /(?<![\p{L}\p{N}])(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|eines|kein|keine|keinen|keinem|keiner|keines|mein|meine|meinen|meinem|meiner|meines|dein|deine|sein|seine|seinen|seinem|seiner|ihr|ihre|ihren|ihrem|ihrer|unser|unsere|dieses?|diese[rnms]?)(?![\p{L}\p{N}])(?:\s+[\p{L}\p{N}-]+){0,2}\s*$/iu;
  const NAMING_AFTER_DEFINE = /^\s*(?:heisst|heißt|heissen|heißen|bedeutet(?!\s+(?:mir|dir|ihm|ihr|uns|euch|ihnen)(?![\p{L}\p{N}])))(?![\p{L}\p{N}])/iu;
  const NAMING_AFTER = /^(?:[“”"»«‹›‘’]|\s*=|[^.!?,;:]{0,40}?(?<![\p{L}\p{N}])(?:sagt man|nennt man|Wort|Wörter|Begriff|Ausdruck|Bezeichnung|Helvetismus|Helvetismen|schweizerisch|Schweizerdeutsch|Mundart|Dialekt)(?![\p{L}\p{N}]))/iu;
  const LIST = /^\s*(?:,|und|oder|bzw\.|sowie|\/)\s*$/;
  const words = el => el.textContent.trim().split(/\s+/).length;
  const named = new WeakMap();
  function namesWord(el) {
    const cached = named.get(el);
    if (cached && cached.ver === domVersion) return cached.v;
    const block = el.parentElement?.closest(BLOCK) || el.parentElement;
    let before = '', after = '';
    if (block) {
      const r = document.createRange();
      r.selectNodeContents(block); r.setEndBefore(el); before = r.toString().slice(-60);
      r.selectNodeContents(block); r.setStartAfter(el); after = r.toString().slice(0, 60);
    }
    // another short italic next to it, only a comma or "und" between them
    const listed = (from, step, other) => {
      let between = '';
      for (let n = from[step]; n && n !== other; n = n[step]) {
        if (n.nodeType === Node.ELEMENT_NODE) return false;
        if (n.nodeType === Node.TEXT_NODE) between += n.nodeValue;
      }
      return LIST.test(between);
    };
    const prev = el.previousElementSibling, next = el.nextElementSibling;
    const short = e => e?.matches(ITALIC) && words(e) <= 3;
    const v = NAMING_BEFORE.test(before) || NAMING_AFTER.test(after)
      || (NAMING_AFTER_DEFINE.test(after) && !DET_BEFORE.test(before))
      || (short(prev) && listed(el, 'previousSibling', prev)) || (short(next) && listed(el, 'nextSibling', next));
    named.set(el, { ver: domVersion, v });
    return v;
  }
  const BLOCK = 'p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,figcaption,dd,dt,section,article,main,div,body';
  const blocks = new WeakMap();
  const taggedGerman = new WeakMap();   // element with a lang of its own: reads German?

  // A text node as the site wrote it, not as this extension changed it: the
  // spelling check must not count the ß written here.
  const origText = n => { const rec = originals.get(n); return rec && shows(rec, n) ? rec.origs[rec.nodes.indexOf(n)] : n.nodeValue; };

  // Elements a sentence runs through ("die <a>Offerte</a>", "das <b>Velo</b>"),
  // as long as they are laid out in the line. Not a superscript or subscript
  // (a footnote mark: "Velo<sup>2</sup>"), not struck text, not code.
  const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'DATA', 'DFN', 'EM', 'FONT', 'I', 'INS', 'LABEL', 'MARK', 'Q', 'SMALL', 'SPAN', 'STRONG', 'TIME', 'U', 'VAR']);
  const inline = (el, cache) => {
    if (!INLINE.has(el.tagName)) return false;
    if (cache?.has(el)) return cache.get(el);
    const d = getComputedStyle(el)?.display;   // (none in a hidden frame, in Firefox: the tag decides)
    const ok = !d || d === 'inline' || d === 'contents';
    cache?.set(el, ok);
    return ok;
  };
  const rootOf = (el, cache) => {
    while (el && el.parentElement && inline(el, cache)) el = el.parentElement;
    return el;
  };
  const runRoot = (node, cache) => rootOf(node.parentElement, cache);
  // The runs of text under an element, not looking into the blocks inside it:
  // text nodes joined through inline elements, broken by anything else (a
  // <br>, a block, text not to convert). Two pieces with letters touching
  // across the boundary stay apart: a menu's "<a>Home</a><a>Velo</a>" is two
  // words to the reader, set apart by the page's style.
  const WORDISH = /[\p{L}\p{N}]/u;
  function runsIn(root, cache) {
    const out = [];
    let cur = [];
    const cut = () => { if (cur.length) out.push(cur); cur = []; };
    const visit = el => {
      for (const n of el.childNodes) {
        if (n.nodeType === Node.TEXT_NODE) {
          if (!n.nodeValue) continue;
          if (!eligible(n)) { cut(); continue; }
          const prev = cur[cur.length - 1];
          const prevText = prev ? origText(prev) : '', curText = origText(n);
          if (prevText && curText && WORDISH.test(prevText.slice(-1)) && WORDISH.test(curText[0])) cut();
          cur.push(n);
        } else if (n.nodeType === Node.ELEMENT_NODE) {
          if (inline(n, cache)) visit(n); else cut();
        }
      }
    };
    visit(root);
    cut();
    return out;
  }

  // Text of an element as the site wrote it: script and style contents would
  // otherwise count towards the language check and the topic cues.
  function visibleText(el, max = 3000) {
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: n => n.parentElement?.closest('script,style,noscript,template')
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let out = '';
    for (let n; (n = tw.nextNode()) && out.length < max;) out += origText(n) + ' ';
    return out.slice(0, max);
  }

  // The block a text node sits in: its text decides the language, and gives the
  // rules the topic they need for words like "Busse" (fine, or buses?).
  function blockInfo(node) {
    let el = node.parentElement?.closest(BLOCK);
    while (el && el !== document.body && el.textContent.trim().length < 60 && el.parentElement)
      el = el.parentElement.closest(BLOCK);
    if (!el) return { german: false, text: '' };
    const len = el.textContent.length;
    let info = blocks.get(el);
    if (!info || Math.abs(info.len - len) > 40) {
      const text = visibleText(el);
      // German, or English, French, Italian (engine.js, lang.js)
      info = { len, text, german: E.language(text).lang === 'de', eszett: E.germanSpelling(text) };
      blocks.set(el, info);
    }
    return info;
  }

  function eligible(node) {
    const el = node.parentElement;
    if (!el || el.isContentEditable || el.closest(SKIP)) return false;
    const mention = el.closest(MENTION);
    if (mention && words(mention) <= 3) return false;
    const italic = el.closest(ITALIC);
    if (italic && words(italic) <= 3 && namesWord(italic)) return false;
    return inGerman(el, node);
  }

  function inGerman(el, node) {
    // A page's lang is often its interface language, not the text's: webmail
    // shows German mail inside lang="en". So German-looking text counts too.
    const tagged = el.closest('[lang]');
    const lang = tagged?.lang;
    if (lang && /^(de|gsw)\b/i.test(lang)) return true;
    // Inside the page, an element marked as another language ("<span
    // lang="en">long ass</span>", a French quote) is that language: its author
    // said so. Unless it plainly reads German, sentences of it (a leftover tag).
    if (lang && tagged !== document.documentElement && tagged !== document.body) {
      let ok = taggedGerman.get(tagged);
      if (ok === undefined) {
        const r = E.language(visibleText(tagged, 600));
        taggedGerman.set(tagged, ok = r.lang === 'de' && r.words >= 6);
      }
      return ok;
    }
    return blockInfo(node).german;
  }

  const inView = node => {
    const r = node.parentElement?.getBoundingClientRect();
    return r && r.bottom > 0 && r.top < innerHeight;
  };

  // A run's converted text, back into its nodes. Text that stayed goes back
  // where it was; a changed word into the node its original was in (split by
  // its letters if it was in two); words in a changed stretch pair up in order.
  // A word only added ("zügeln … nach Bern" → "ziehen … nach Bern um") goes,
  // where it lands between two nodes, into the outer one: not into the link.
  function spread(run, conv, styleCache) {
    const { nodes, origs, orig } = run;
    if (nodes.length === 1) return [conv];
    if (conv === orig) return origs.slice();
    const owner = [];
    origs.forEach((t, n) => { for (let k = 0; k < t.length; k++) owner.push(n); });
    const depth = run.depths || (() => {
      const root = runRoot(nodes[0], styleCache);
      return nodes.map(n => { let d = 0; for (let e = n.parentElement; e && e !== root; e = e.parentElement) d++; return d; });
    })();
    const out = origs.map(() => '');
    const x = [...orig.matchAll(TOKEN)], y = conv.match(TOKEN) || [];
    const ownersOf = t => { const os = []; for (let k = t.index; k < t.index + t[0].length; k++) if (os[os.length - 1] !== owner[k]) os.push(owner[k]); return os; };
    // a word in place of another: in its node, or each node its part of it
    const put = (t, word) => {
      const os = ownersOf(t);
      if (os.length === 1) { out[os[0]] += word; return; }
      let at = 0, prev = 0;
      os.forEach((n, k) => {
        for (let c = t.index; c < t.index + t[0].length; c++) if (owner[c] === n) at++;
        const cut = k === os.length - 1 ? word.length : Math.max(prev, splitAt(t[0], word, at));
        out[n] += word.slice(prev, cut);
        prev = cut;
      });
    };
    const isWord = t => /\S/.test(t);
    // A changed stretch: xs of the original became ys.
    const hunk = (xs, ys, at) => {
      if (!ys.length) return;
      const os = [...new Set(xs.flatMap(ownersOf))];
      if (!xs.length) {                                  // only added: between two nodes, the outer one
        const before = owner[at - 1], after = owner[at];
        const n = before == null ? after : after == null || before === after || depth[before] <= depth[after] ? before : after;
        out[n] += ys.join('');
      } else if (os.length === 1 || !xs.some(t => isWord(t[0]))) out[os[0]] += ys.join('');
      else if (xs.length === ys.length) xs.forEach((t, k) => put(t, ys[k]));
      else {
        // Words pair up from the end: a noun phrase ends in its noun, and what
        // merges or appears is at its front ("in der <a>Offerte</a>" → "im
        // <a>Angebot</a>", "im <a>Estrich</a>" → "auf dem <a>Dachboden</a>").
        // Spaces stay in the node that originally held the space between those
        // words ("<a>in der</a> <b>Offerte</b>" → "<a>im</a> <b>Angebot</b>").
        const xw = [];
        xs.forEach((t, idx) => { if (isWord(t[0])) xw.push({ tok: t, idx }); });
        const nw = ys.filter(isWord).length;
        const gapOwner = (fromIdx, toIdx, fallback) => {
          const spaces = [];
          for (let k = fromIdx + 1; k < toIdx; k++) if (!isWord(xs[k][0])) spaces.push(...ownersOf(xs[k]));
          if (spaces.length) return spaces.reduce((best, n) => (depth[n] < depth[best] ? n : best), spaces[0]);
          return fallback;
        };
        let w = 0, gap = '', last = null, prevIdx = -1;
        for (const t of ys) {
          if (!isWord(t)) { gap += t; continue; }
          const entry = xw[Math.max(0, xw.length - nw + w)];
          const src = entry.tok;
          const nextOwner = ownersOf(src)[0];
          if (gap) {
            const target = last == null
              ? gapOwner(-1, xw[0].idx, ownersOf(xw[0].tok)[0])
              : prevIdx < entry.idx
                ? gapOwner(prevIdx, entry.idx, last)
                : last;
            out[target] += gap;
            gap = '';
          }
          if (w >= nw - xw.length) put(src, t); else out[nextOwner] += t;
          last = ownersOf(src).at(-1);
          prevIdx = entry.idx;
          w++;
        }
        if (gap) out[gapOwner(prevIdx, xs.length, last ?? os[os.length - 1])] += gap;
      }
    };
    // Which tokens stayed: the longest common run of tokens (not the first
    // match: "auf dem" may come twice in a sentence), after what is the same
    // at both ends.
    let lo = 0;
    while (lo < x.length && lo < y.length && x[lo][0] === y[lo]) lo++;
    let hx = x.length, hy = y.length;
    while (hx > lo && hy > lo && x[hx - 1][0] === y[hy - 1]) { hx--; hy--; }
    const n = hx - lo, m = hy - lo;
    if (n * m > 4e6) return null;
    const L = new Uint32Array((n + 1) * (m + 1));
    for (let p = n - 1; p >= 0; p--)
      for (let q = m - 1; q >= 0; q--)
        L[p * (m + 1) + q] = isWord(x[lo + p][0]) && x[lo + p][0] === y[lo + q] ? L[(p + 1) * (m + 1) + q + 1] + 1 : Math.max(L[(p + 1) * (m + 1) + q], L[p * (m + 1) + q + 1]);
    for (let k = 0; k < lo; k++) put(x[k], y[k]);
    let p = 0, q = 0, hp = 0, hq = 0;
    const flush = () => { hunk(x.slice(lo + hp, lo + p), y.slice(lo + hq, lo + q), lo + hp < x.length ? x[lo + hp].index : orig.length); };
    while (p < n || q < m) {
      if (p < n && q < m && isWord(x[lo + p][0]) && x[lo + p][0] === y[lo + q] && L[p * (m + 1) + q] === L[(p + 1) * (m + 1) + q + 1] + 1) {
        flush();
        put(x[lo + p], y[lo + q]);
        p++; q++; hp = p; hq = q;
      } else if (q < m && (p >= n || L[p * (m + 1) + q + 1] >= L[(p + 1) * (m + 1) + q])) q++;
      else p++;
    }
    flush();
    for (let k = 0; k < x.length - hx; k++) put(x[hx + k], y[hy + k]);
    return out.join('') === conv ? out : null;
  }

  // Split a word's replacement where the original was split ("Vel" "o").
  function splitAt(orig, repl, at) {
    let p = 0;
    while (p < orig.length && p < repl.length && orig[p] === repl[p]) p++;
    let q = 0;
    while (q < orig.length - p && q < repl.length - p && orig[orig.length - 1 - q] === repl[repl.length - 1 - q]) q++;
    if (at <= p) return at;
    if (at >= orig.length - q) return repl.length - (orig.length - at);
    return p;
  }

  const write = run => run.nodes.forEach((n, i) => { if (n.nodeValue !== run.convs[i]) n.nodeValue = run.convs[i]; });

  function convert(nodes, batch) {
    const prev = originals.get(nodes[0]);
    if (prev && prev.nodes.length === nodes.length && nodes.every((n, i) => prev.nodes[i] === n) && current(prev)) return;   // as it was
    const origs = nodes.map(origText);
    const orig = origs.join('');
    // Earlier runs over any of these nodes are let go: their changes no longer
    // count. One that also had nodes outside this run (the page split its
    // sentence) puts those back, and they are converted again with their own run.
    const olds = [...new Set(nodes.map(n => originals.get(n)).filter(Boolean))];
    const rest = [];
    for (const o of olds) {
      count -= o.counted;
      o.counted = 0;
      o.nodes.forEach((n, i) => {
        if (originals.get(n) !== o) return;
        if (!nodes.includes(n)) { if (n.nodeValue === o.convs[i]) n.nodeValue = o.origs[i]; rest.push(n); }
        originals.delete(n);
      });
    }
    if (olds.length) report();
    const restore = () => nodes.forEach((n, i) => { if (n.nodeValue !== origs[i]) n.nodeValue = origs[i]; });
    const info = blockInfo(nodes[0]);
    // Text already in German spelling keeps its ss and its German words.
    const r = E.convert(orig, { mode, meta: pageMeta, context: info.text, german: pageGerman || info.eszett, swiss: pageSwiss, rejects });
    const choices = r.pieces.some(p => typeof p === 'object');
    const run = { nodes, origs, orig, conv: r.changes ? r.text : orig, counted: r.changes, pieces: r.pieces };
    if (!r.changes && !choices) restore();     // nothing to change (any more): what an earlier run had changed goes back
    else if (!(run.convs = spread(run, run.conv, batch?.styleCache))) {
      restore();                               // the words would not go back into their nodes: each on its own
      if (nodes.length > 1) nodes.forEach(n => convert([n], batch));
    } else {
      // Measure viewport visibility before mutating DOM when not already measured by walk().
      const visible = batch ? batch.visible : (choices && llm ? inView(nodes[0]) : false);
      for (const n of nodes) originals.set(n, run);
      write(run);
      if (r.changes) { count += r.changes; report(); }
      if (choices && llm) {
        const item = { run, pieces: r.pieces, fixed: r.fixed };
        if (batch) (visible ? batch.visibleItems : batch.laterItems).push(item);
        else { visible ? queue.unshift(item) : queue.push(item); pump(); }
      }
    }
    for (const n of rest) if (!originals.has(n) && n.isConnected) fix(n);
  }

  function fix(node) {
    if (!node.isConnected) return;
    const old = originals.get(node);
    if (old && shows(old, node)) return;       // our own write
    const root = runRoot(node);
    const run = root && runsIn(root).find(r => r.includes(node));
    if (run) { convert(run); return; }
    if (old) {
      // Node became empty or ineligible: release its run and re-convert surviving siblings.
      count -= old.counted;
      old.counted = 0;
      const rest = [];
      old.nodes.forEach((n, i) => {
        if (originals.get(n) !== old) return;
        originals.delete(n);
        if (n !== node && n.isConnected) {
          if (n.nodeValue === old.convs[i]) n.nodeValue = old.origs[i];
          rest.push(n);
        }
      });
      report();
      for (const n of rest) if (!originals.has(n) && n.isConnected) fix(n);
    }
  }

  // Drop entries for nodes and elements removed from the DOM so long-lived SPAs
  // do not leak memory or drift in their replacement count.
  function pruneDisconnected() {
    const reconvert = new Set();
    let dirty = false;
    for (const run of runs()) {
      if (run.nodes.every(n => n.isConnected)) continue;
      count -= run.counted;
      run.counted = 0;
      dirty = true;
      run.nodes.forEach((n, i) => {
        if (originals.get(n) !== run) return;
        originals.delete(n);
        if (n.isConnected) {
          if (n.nodeValue === run.convs[i]) n.nodeValue = run.origs[i];
          reconvert.add(n);
        }
      });
    }
    for (const [el, map] of attrs) {
      if (el.isConnected) continue;
      for (const rec of map.values()) count -= rec.counted;
      attrs.delete(el);
      dirty = true;
    }
    if (dirty) report();
    return reconvert;
  }

  async function pump() {
    if (pumping || !llm) return;
    pumping = true;
    while (queue.length && active && llm) {
      const { run, attr, pieces, fixed } = queue.shift();
      const live = () => (attr
        ? attr.el.isConnected && attrs.get(attr.el)?.get(attr.name) === attr.rec && attr.el.getAttribute(attr.name) === attr.rec.conv
        : current(run));
      if (!live()) continue;                   // page moved on
      let moved = false;
      try {
        // ranked: the model answered for this text (not loaded yet, or the
        // background gone, and the rules' picks stand)
        moved = await E.resolve(pieces, jobs => browser.runtime.sendMessage({ type: 'rank', jobs })
          .then(picks => { if (picks && run) run.ranked = true; return picks; }));
      } catch { /* background not available */ }
      if (!moved || !active) { report(); continue; }   // names the model kept still count for the list
      if (!live()) continue;
      if (attr) {
        const now = fixed + E.countChoices(pieces);
        count += now - attr.rec.counted;
        attr.rec.counted = now;
        attr.rec.conv = E.renderPieces(pieces);
        attr.el.setAttribute(attr.name, attr.rec.conv);
        report();
        continue;
      }
      const text = E.renderPieces(pieces);
      const convs = spread(run, text);
      if (!convs) continue;
      const now = fixed + E.countChoices(pieces);
      count += now - run.counted;
      run.counted = now;
      run.conv = text;
      run.convs = convs;
      write(run);
      report();
    }
    pumping = false;
  }

  // ---------- text in attributes the reader sees ----------
  // A search box's placeholder ("Velo suchen …"), a button's label written as
  // its value, a tooltip: converted like text (rules, then the model), and put
  // back when switched off. Not what someone typed into a field, nor alt text.
  const ATTRS = ['placeholder', 'title', 'value'];
  const ATTR_SEL = '[placeholder],[title],input[value]';
  const attrs = new Map();       // element -> Map(attribute -> { orig, conv, counted })
  // (a submit button with a name sends its value with the form: that one stays.
  // A title in the head names a style sheet set: renaming it switches styles off.)
  const shownAttr = (el, name) => (name === 'title' ? !el.closest('head')
    : name === 'placeholder' ? /^(?:INPUT|TEXTAREA)$/.test(el.tagName)
    : name === 'value' && el.tagName === 'INPUT' && (/^(?:button|reset)$/i.test(el.type) || (/^submit$/i.test(el.type) && !el.name)));
  function dropAttr(el, name) {
    const map = attrs.get(el);
    const old = map?.get(name);
    if (!old) return;
    count -= old.counted;
    map.delete(name);
    if (!map.size) attrs.delete(el);
    report();
  }
  function fixAttr(el, name, attrItems) {
    if (!active || !shownAttr(el, name)) return;
    if (!el.hasAttribute(name)) { dropAttr(el, name); return; }
    const value = el.getAttribute(name), old = attrs.get(el)?.get(name);
    if (old && value === old.conv) return;             // our own write
    if (!value.trim() || el.isContentEditable || el.closest('script,style,noscript,template,code,pre,kbd,samp,svg,math') || !inGerman(el, { parentElement: el })) {
      if (old) dropAttr(el, name);
      return;
    }
    const info = blockInfo({ parentElement: el });
    const r = E.convert(value, { mode, meta: pageMeta, context: info.text, german: pageGerman || info.eszett, swiss: pageSwiss, rejects });
    const choices = r.pieces.some(p => typeof p === 'object');
    if (old) dropAttr(el, name);                       // the page wrote it anew
    if (!r.changes && !choices) return;
    const rec = { orig: value, conv: r.changes ? r.text : value, counted: r.changes };
    (attrs.get(el) || attrs.set(el, new Map()).get(el)).set(name, rec);
    if (r.changes) { el.setAttribute(name, rec.conv); count += r.changes; report(); }
    // the model's part after the page's text: a page may have a tooltip on every link
    if (choices && llm) {
      const item = { attr: { el, name, rec }, pieces: r.pieces, fixed: r.fixed };
      if (attrItems) attrItems.push(item); else { queue.push(item); pump(); }
    }
  }

  function walk(root) {
    if (root.nodeType === Node.TEXT_NODE) return fix(root);
    if (root.nodeType !== Node.ELEMENT_NODE || !root.isConnected) return;
    // Phase 1 (reads only): discover runs, styles and viewport visibility
    // before mutating the DOM, avoiding forced synchronous layouts per run.
    const styleCache = new Map();
    const done = new Set();
    const discovered = [];
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = tw.nextNode());) {
      const r = runRoot(n, styleCache);
      if (!r || done.has(r)) continue;
      done.add(r);
      for (const run of runsIn(r, styleCache)) discovered.push({ run, visible: inView(run[0]) });
    }
    const attrEls = [root, ...root.querySelectorAll(ATTR_SEL)].filter(el => el.matches(ATTR_SEL));
    // Phase 2 (compute & writes): convert runs and attributes, then enqueue once.
    const visibleItems = [], laterItems = [], attrItems = [];
    for (const { run, visible } of discovered) convert(run, { visible, visibleItems, laterItems, styleCache });
    for (const el of attrEls) for (const name of ATTRS) fixAttr(el, name, attrItems);
    // Visible runs stay in top-to-bottom order ahead of offscreen runs and tooltips.
    if (visibleItems.length) queue.unshift(...visibleItems);
    if (laterItems.length) queue.push(...laterItems);
    if (attrItems.length) queue.push(...attrItems);
    if (visibleItems.length || laterItems.length || attrItems.length) pump();
  }

  // A whole page about language (a spelling blog, a dictionary entry) is left
  // alone, not just the paragraphs whose own text gives it away. Anything
  // already changed is put back. A page in German spelling (ß) is German, so
  // its ss and its words that German also uses stay as written; a page with
  // something Swiss in it (a Swiss word, a Swiss ss, francs) is Swiss, so those
  // words take their Swiss meaning also in a paragraph that shows none itself.
  function checkPage(late) {
    if (pageMeta) return;
    const title = document.querySelector('title');
    const t = (title ? visibleText(title) : '') + visibleText(document.body || document.documentElement, 6000);
    const german = E.germanSpelling(t, 3);
    if (E.isMeta(t, 'page')) {
      pageMeta = true;
      revert();
    } else if (late && german && !pageGerman) {
      stop();                          // the article rendered late: redo the page as German
      start();
      return;
    }
    pageGerman = german;
    pageSwiss = E.isSwiss(t);
  }

  const ownNode = n => n.nodeType === Node.ELEMENT_NODE && (n.id === STYLE_ID || n.tagName === 'HOCHDEUTSCH-FIXER-TIP');

  function start() {
    active = true;
    pageMeta = false;
    domVersion++;
    checkPage(false);
    if (pageMeta) return;
    walk(document.documentElement);
    clearTimeout(lateTimer);
    lateTimer = setTimeout(() => active && checkPage(true), 1500); // late-rendered articles
    observer = new MutationObserver(muts => {
      domVersion++;
      let hadRemoved = false;
      const added = [], dirtyRoots = new Set();
      for (const m of muts) {
        if (m.type === 'characterData') {
          if (m.target.isConnected) fix(m.target);
        } else if (m.type === 'attributes') {
          if (m.target.isConnected) fixAttr(m.target, m.attributeName);
        } else if (m.type === 'childList') {
          let touched = false;
          for (const n of m.removedNodes) if (!ownNode(n)) { hadRemoved = true; touched = true; }
          for (const n of m.addedNodes) if (!ownNode(n)) { added.push(n); touched = true; }
          if (touched && m.target.nodeType === Node.ELEMENT_NODE && m.target.isConnected) {
            const root = rootOf(m.target);
            if (root) dirtyRoots.add(root);
          }
        }
      }
      const reconvert = hadRemoved ? pruneDisconnected() : null;
      for (const n of added) if (n.isConnected) walk(n);
      for (const root of dirtyRoots) {
        if (!root.isConnected) continue;
        for (const run of runsIn(root)) convert(run);
      }
      if (reconvert) for (const n of reconvert) if (!originals.has(n) && n.isConnected) fix(n);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    report();
  }

  function revert() {
    clearTimeout(lateTimer);
    lateTimer = null;
    observer?.disconnect();
    observer = null;
    queue.length = 0;
    for (const [node, run] of originals) if (shows(run, node)) node.nodeValue = run.origs[run.nodes.indexOf(node)];
    originals.clear();
    for (const [el, map] of attrs) for (const [name, rec] of map) if (el.isConnected && el.getAttribute(name) === rec.conv) el.setAttribute(name, rec.orig);
    attrs.clear();
    count = 0;
    report();
  }

  function stop() {
    active = false;
    revert();
  }

  async function sync() {
    const s = await browser.storage.local.get(['enabled', 'disabledSites', 'mode', 'llm', 'highlight', 'rejects']);
    const newRejects = s.rejects || [];
    const moved = JSON.stringify(newRejects) !== JSON.stringify(rejects);
    rejects = newRejects;
    if (!!s.highlight !== highlight) { highlight = !!s.highlight; paint(); }
    const want = s.enabled !== false && !(s.disabledSites || []).includes(host);
    const newMode = s.mode || 'hamburg';
    const newLlm = s.llm !== false;
    const reload = active && (newMode !== mode || (newLlm && !llm) || moved);
    mode = newMode;
    llm = newLlm;
    if (reload) stop();
    if (want && !active) start();
    else if (!want && active) stop();
    if (active && llm) pump();
  }

  // The text selected in this frame, with the sentence around it as the site
  // wrote it, for the popup's "Report a missed word". Nothing is returned (and
  // nothing sent) from a frame with no selection, so the frame that has one answers.
  function selection() {
    const sel = getSelection();
    const word = sel?.toString().replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!word) return undefined;
    const block = sel.anchorNode?.parentElement?.closest(BLOCK) || document.body;
    const text = visibleText(block, 1500).replace(/\s+/g, ' ');
    const i = text.indexOf(word);
    const context = i < 0 ? word : text.slice(Math.max(0, i - 80), i + word.length + 80).trim();
    // The address without query or fragment: those carry tokens and session ids.
    // A change the reader selected (all or part of it): what the site wrote, what
    // it became and why, with the text around the original, so it can be put back.
    const wrong = [];
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    // (a selection may start or end at an element, the whole link selected: the text inside it)
    const inText = (c, o, end) => {
      if (!c || c.nodeType === Node.TEXT_NODE) return [c, o];
      const kid = c.childNodes[end ? o - 1 : o];
      if (!kid) return [c, o];
      if (kid.nodeType === Node.TEXT_NODE) return end ? [kid, kid.length] : [kid, 0];
      const tw = document.createTreeWalker(kid, NodeFilter.SHOW_TEXT);
      let t = tw.nextNode(), last = t;
      if (!end) return t ? [t, 0] : [c, o];
      while ((t = tw.nextNode())) last = t;
      return last ? [last, last.length] : [c, o];
    };
    const [node, startOff] = inText(range?.startContainer, range?.startOffset, false);
    const [endNode, endOff] = inText(range?.endContainer, range?.endOffset, true);
    const rec = node && originals.get(node);
    if (rec && shows(rec, node)) {
      const st = starts(rec), at = st[rec.nodes.indexOf(node)], end = rec.nodes.indexOf(endNode);
      const lo = at + startOff, hi = end >= 0 && shows(rec, endNode) ? st[end] + endOff : at + node.length;
      for (const [a, b, from, to] of changesOf(rec)) {
        if (!(a < Math.max(hi, lo + 1) && b > lo) || !from) continue;
        let at = -1;                                  // the occurrence of `from` nearest to where it now stands
        for (let i = rec.orig.indexOf(from); i >= 0; i = rec.orig.indexOf(from, i + 1)) if (at < 0 || Math.abs(i - a) < Math.abs(at - a)) at = i;
        if (at >= 0) wrong.push({ ...E.rejection(rec.orig, at, at + from.length), to, note: why(rec, a, b, from, to) });
      }
    }
    let page = '';
    try { const u = new URL(location.href); page = /^https?:$/.test(u.protocol) ? u.origin + u.pathname : ''; } catch {}
    return { word, context, page, lang: document.documentElement.lang || '', wrong };
  }

  browser.storage.onChanged.addListener(sync);
  browser.runtime.onMessage.addListener(msg => {
    if (msg === 'hd-selection') { const s = selection(); return s && Promise.resolve(s); }
    if (msg === 'hd-status' && window.top === window)
      return Promise.resolve({ host, count, active, mode, meta: pageMeta, pending: queue.length });
  });

  (async () => {
    if (window.top !== window) {
      try { host = await browser.runtime.sendMessage({ type: 'top-host' }) || host; } catch {}
    }
    sync();
  })();
})();
