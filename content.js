// Rewrites Swiss Standard German on the page. Two passes: the rules land
// immediately, then the baby LLM settles the choices they could not decide and
// the text is patched again. Only text nodes are touched (never the DOM
// structure), and originals are kept so switching off restores the page.
// A sentence that runs through a link or a bold word ("die <a>Offerte</a>") is
// converted as one text, and the result goes back into the nodes it came from.
(() => {
  const E = globalThis.HD_ENGINE || (typeof require === 'function' ? require('./engine.js') : null);
  const TOKEN = E.TOKEN;
  const splitAt = E.splitAt;
  const diff = (a, b) => E.tokenDiff(a, b).map(d => [d.convStart, d.convEnd, d.from, d.to]);
  if (typeof module !== 'undefined' && module.exports) module.exports = { diff, splitAt, spread };

  // A PDF shown in the viewer page is converted by pdfview.js instead.
  const isPdfViewer = () => document.documentElement?.hasAttribute('data-hdfx-pdf');
  if (typeof document === 'undefined' || isPdfViewer()) return;

  // text node -> its run: { nodes, origs, convs (per node), orig, conv (joined), counted, pieces }
  const originals = new Map();
  let host = location.hostname;
  let mode = 'hamburg', llm = true, count = 0, active = false, observer = null, pageMeta = false, pageGerman = false, pageSwiss = false;
  const queue = [];
  let pumping = false;
  let reported = '', reportTimer = null, lateTimer = null, domVersion = 0;
  let highlight = false;
  let rejects = [];     // places the reader put back (engine.js, rejection)
  let peeking = false, peekTimer = null;

  // Tell the background what this frame has done, so the popup can add up all
  // frames. Work often happens in an iframe the popup never talks to.
  function report() {
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      if (peeking) return;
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
    for (const sr of observedShadows) {
      if (!sr.host?.isConnected) { observedShadows.delete(sr); continue; }
      sr.getElementById?.(STYLE_ID)?.remove();
    }
    armHover();
    if (!highlight || !active || peeking) return;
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
    const cssText = '::highlight(hd-changed){background-color:rgba(255,200,0,.45)}'
      + '::highlight(hd-name){text-decoration:underline dotted #0a84ff 2px}'
      + '::highlight(hd-hover){background-color:rgba(255,170,0,.7)}';
    const addStyle = target => {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = cssText;
      target.append(style);
    };
    addStyle(document.head || document.documentElement);
    for (const sr of observedShadows) if (sr.host?.isConnected) addStyle(sr);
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
    let pos = null;
    if (document.caretPositionFromPoint) {
      const srs = observedShadows.size ? [...observedShadows].filter(sr => sr.host?.isConnected) : null;
      try { pos = srs?.length ? document.caretPositionFromPoint(x, y, { shadowRoots: srs }) : document.caretPositionFromPoint(x, y); }
      catch { pos = document.caretPositionFromPoint(x, y); }
    }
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

  const SKIP = 'script,style,noscript,textarea,input,select,code,pre,kbd,samp,svg,math,.katex,mjx-container,.MathJax,[contenteditable=""],[contenteditable="true"]';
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
    if (!el) {
      const rn = node.parentElement?.getRootNode?.();
      if (rn && rn.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
        el = rn.textContent.trim().length >= 60 ? rn : (rn.host?.closest(BLOCK) || rn);
      }
    }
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
  function isWordToken(tok) {
    return /\S/.test(tok);
  }

  function buildCharOwners(origs) {
    const charOwner = [];
    origs.forEach((text, nodeIdx) => {
      for (let k = 0; k < text.length; k++) charOwner.push(nodeIdx);
    });
    return charOwner;
  }

  function computeNodeDepths(nodes, styleCache) {
    const root = runRoot(nodes[0], styleCache);
    return nodes.map(node => {
      let depth = 0;
      for (let el = node.parentElement; el && el !== root; el = el.parentElement) depth++;
      return depth;
    });
  }

  function tokenOwners(tok, charOwner) {
    const owners = [];
    for (let k = tok.index; k < tok.index + tok[0].length; k++) {
      if (owners[owners.length - 1] !== charOwner[k]) owners.push(charOwner[k]);
    }
    return owners;
  }

  function pickInsertionOwner(charOwner, nodeDepths, at) {
    const before = charOwner[at - 1];
    const after = charOwner[at];
    if (before == null) return after;
    if (after == null || before === after) return before;
    return nodeDepths[before] <= nodeDepths[after] ? before : after;
  }

  function computeWordLcsTable(origTokens, convTokens, lo, n, m) {
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let p = n - 1; p >= 0; p--) {
      const origTok = origTokens[lo + p][0];
      const origIsWord = isWordToken(origTok);
      for (let q = m - 1; q >= 0; q--) {
        if (origIsWord && origTok === convTokens[lo + q]) {
          lcs[p * width + q] = lcs[(p + 1) * width + q + 1] + 1;
        } else {
          lcs[p * width + q] = Math.max(lcs[(p + 1) * width + q], lcs[p * width + q + 1]);
        }
      }
    }
    return lcs;
  }

  function spread(run, conv, styleCache) {
    const { nodes, origs, orig } = run;
    if (nodes.length === 1) return [conv];
    if (conv === orig) return origs.slice();

    const charOwner = buildCharOwners(origs);
    const nodeDepths = run.depths || computeNodeDepths(nodes, styleCache);
    const out = origs.map(() => '');
    const origTokens = [...orig.matchAll(TOKEN)];
    const convTokens = conv.match(TOKEN) || [];
    const ownersOf = tok => tokenOwners(tok, charOwner);

    // a word in place of another: in its node, or each node its part of it
    const placeReplacement = (origTok, word) => {
      const owners = ownersOf(origTok);
      if (owners.length === 1) {
        out[owners[0]] += word;
        return;
      }
      let origSplit = 0, prevCut = 0;
      owners.forEach((nodeIdx, k) => {
        for (let c = origTok.index; c < origTok.index + origTok[0].length; c++) {
          if (charOwner[c] === nodeIdx) origSplit++;
        }
        const cut = k === owners.length - 1 ? word.length : Math.max(prevCut, splitAt(origTok[0], word, origSplit));
        out[nodeIdx] += word.slice(prevCut, cut);
        prevCut = cut;
      });
    };

    // Words pair up from the end: a noun phrase ends in its noun, and what
    // merges or appears is at its front ("in der <a>Offerte</a>" → "im
    // <a>Angebot</a>", "im <a>Estrich</a>" → "auf dem <a>Dachboden</a>").
    // Spaces stay in the node that originally held the space between those
    // words ("<a>in der</a> <b>Offerte</b>" → "<a>im</a> <b>Angebot</b>").
    const spreadWordAlignedHunk = (xs, ys, allOwners) => {
      const origWords = [];
      xs.forEach((tok, idx) => {
        if (isWordToken(tok[0])) origWords.push({ tok, idx });
      });
      const convWordCount = ys.filter(isWordToken).length;

      const findSpaceOwner = (fromIdx, toIdx, fallback) => {
        const spaceOwners = [];
        for (let k = fromIdx + 1; k < toIdx; k++) {
          if (!isWordToken(xs[k][0])) spaceOwners.push(...ownersOf(xs[k]));
        }
        if (!spaceOwners.length) return fallback;
        return spaceOwners.reduce((best, n) => (nodeDepths[n] < nodeDepths[best] ? n : best), spaceOwners[0]);
      };

      let wordIdx = 0, pendingSpace = '', lastOwner = null, prevOrigIdx = -1;
      for (const tok of ys) {
        if (!isWordToken(tok)) {
          pendingSpace += tok;
          continue;
        }
        const entry = origWords[Math.max(0, origWords.length - convWordCount + wordIdx)];
        const srcOwners = ownersOf(entry.tok);
        if (pendingSpace) {
          let spaceTarget;
          if (lastOwner == null) spaceTarget = findSpaceOwner(-1, origWords[0].idx, ownersOf(origWords[0].tok)[0]);
          else if (prevOrigIdx < entry.idx) spaceTarget = findSpaceOwner(prevOrigIdx, entry.idx, lastOwner);
          else spaceTarget = lastOwner;
          out[spaceTarget] += pendingSpace;
          pendingSpace = '';
        }
        if (wordIdx >= convWordCount - origWords.length) placeReplacement(entry.tok, tok);
        else out[srcOwners[0]] += tok;
        lastOwner = srcOwners[srcOwners.length - 1];
        prevOrigIdx = entry.idx;
        wordIdx++;
      }
      if (pendingSpace) {
        const trailingFallback = lastOwner ?? allOwners[allOwners.length - 1];
        out[findSpaceOwner(prevOrigIdx, xs.length, trailingFallback)] += pendingSpace;
      }
    };

    // A changed stretch: xs of the original became ys.
    const emitHunk = (xs, ys, at) => {
      if (!ys.length) return;
      if (!xs.length) {
        out[pickInsertionOwner(charOwner, nodeDepths, at)] += ys.join('');
        return;
      }
      const allOwners = [...new Set(xs.flatMap(ownersOf))];
      if (allOwners.length === 1 || !xs.some(tok => isWordToken(tok[0]))) {
        out[allOwners[0]] += ys.join('');
      } else if (xs.length === ys.length) {
        xs.forEach((tok, k) => placeReplacement(tok, ys[k]));
      } else {
        spreadWordAlignedHunk(xs, ys, allOwners);
      }
    };

    // Which tokens stayed: the longest common run of tokens (not the first
    // match: "auf dem" may come twice in a sentence), after what is the same
    // at both ends.
    let lo = 0;
    while (lo < origTokens.length && lo < convTokens.length && origTokens[lo][0] === convTokens[lo]) lo++;
    let hx = origTokens.length, hy = convTokens.length;
    while (hx > lo && hy > lo && origTokens[hx - 1][0] === convTokens[hy - 1]) { hx--; hy--; }

    const n = hx - lo, m = hy - lo;
    if (n * m > 4e6) return null;
    const lcs = computeWordLcsTable(origTokens, convTokens, lo, n, m);
    const width = m + 1;

    for (let k = 0; k < lo; k++) placeReplacement(origTokens[k], convTokens[k]);

    let p = 0, q = 0, hunkStartP = 0, hunkStartQ = 0;
    const flushHunk = () => {
      const at = lo + hunkStartP < origTokens.length ? origTokens[lo + hunkStartP].index : orig.length;
      emitHunk(origTokens.slice(lo + hunkStartP, lo + p), convTokens.slice(lo + hunkStartQ, lo + q), at);
    };

    while (p < n || q < m) {
      const anchoredWord =
        p < n && q < m &&
        isWordToken(origTokens[lo + p][0]) &&
        origTokens[lo + p][0] === convTokens[lo + q] &&
        lcs[p * width + q] === lcs[(p + 1) * width + q + 1] + 1;
      if (anchoredWord) {
        flushHunk();
        placeReplacement(origTokens[lo + p], convTokens[lo + q]);
        p++; q++;
        hunkStartP = p; hunkStartQ = q;
      } else if (q < m && (p >= n || lcs[p * width + q + 1] >= lcs[(p + 1) * width + q])) {
        q++;
      } else {
        p++;
      }
    }
    flushHunk();

    for (let k = 0; k < origTokens.length - hx; k++) placeReplacement(origTokens[hx + k], convTokens[hy + k]);
    return out.join('') === conv ? out : null;
  }

  const write = run => run.nodes.forEach((n, i) => { if (n.nodeValue !== run.convs[i]) n.nodeValue = run.convs[i]; });

  // Release an old run's replacement count and restore any connected nodes not in `keepSet`.
  function releaseRun(oldRun, keepSet = null) {
    count -= oldRun.counted;
    oldRun.counted = 0;
    const released = [];
    oldRun.nodes.forEach((n, i) => {
      if (originals.get(n) !== oldRun) return;
      if (!keepSet?.has(n) && n.isConnected) {
        if (n.nodeValue === oldRun.convs[i]) n.nodeValue = oldRun.origs[i];
        released.push(n);
      }
      originals.delete(n);
    });
    return released;
  }

  function convert(nodes, batch) {
    const prev = originals.get(nodes[0]);
    if (prev && prev.nodes.length === nodes.length && nodes.every((n, i) => prev.nodes[i] === n) && current(prev)) return;   // as it was
    const origs = nodes.map(origText);
    const orig = origs.join('');
    // Earlier runs over any of these nodes are let go: their changes no longer
    // count. One that also had nodes outside this run (the page split its
    // sentence) puts those back, and they are converted again with their own run.
    const olds = [...new Set(nodes.map(n => originals.get(n)).filter(Boolean))];
    const keepSet = new Set(nodes);
    const rest = olds.flatMap(oldRun => releaseRun(oldRun, keepSet));
    if (olds.length) report();

    const restore = () => nodes.forEach((n, i) => { if (n.nodeValue !== origs[i]) n.nodeValue = origs[i]; });
    const info = blockInfo(nodes[0]);
    // Text already in German spelling keeps its ss and its German words.
    const r = E.convert(orig, { mode, meta: pageMeta, context: info.text, german: pageGerman || info.eszett, swiss: pageSwiss, rejects, host });
    const choices = r.pieces.some(p => typeof p === 'object');
    const run = { nodes, origs, orig, conv: r.changes ? r.text : orig, counted: r.changes, pieces: r.pieces };

    if (!r.changes && !choices) {
      restore();     // nothing to change (any more): what an earlier run had changed goes back
    } else if (!(run.convs = spread(run, run.conv, batch?.styleCache))) {
      restore();     // the words would not go back into their nodes: each on its own
      if (nodes.length > 1) nodes.forEach(n => convert([n], batch));
    } else {
      // Measure viewport visibility before mutating DOM when not already measured by walk().
      let visible = false;
      if (batch) visible = batch.visible;
      else if (choices && llm) visible = inView(nodes[0]);

      for (const n of nodes) originals.set(n, run);
      write(run);
      if (r.changes) { count += r.changes; report(); }
      if (choices && llm) {
        const item = { run, pieces: r.pieces, fixed: r.fixed };
        if (batch) {
          (visible ? batch.visibleItems : batch.laterItems).push(item);
        } else {
          if (visible) queue.unshift(item);
          else queue.push(item);
          pump();
        }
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
      const rest = releaseRun(old, new Set([node]));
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
      dirty = true;
      for (const n of releaseRun(run)) reconvert.add(n);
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

  function isQueueItemLive(run, attr) {
    if (!attr) {
      return run.nodes.every((n, i) =>
        n.isConnected && originals.get(n) === run &&
        n.nodeValue === (peeking ? run.origs[i] : run.convs[i]));
    }
    return attr.el.isConnected &&
      attrs.get(attr.el)?.get(attr.name) === attr.rec &&
      attr.el.getAttribute(attr.name) === (peeking ? attr.rec.orig : attr.rec.conv);
  }

  // Deduplicated First-Fit Decreasing (FFD) bin packing for cross-block eszett
  // jobs in web pages: collapses dozens of per-paragraph DistilBERT WASM calls
  // into 1-3 packed forward passes per viewport batch, kept separate from
  // general-LLM jobs so eszett-only items never block behind downloading the
  // general model.
  const PACK_MAX = 900;
  function packWebJobs(flat) {
    const eszettJobs = [], eszettUnpack = [], otherJobs = [], otherUnpack = [];
    const dedup = new Map();
    flat.forEach((job, flatIdx) => {
      if (job.type !== 'eszett') { otherJobs.push(job); otherUnpack.push(flatIdx); return; }
      const sig = job.text + '\0' + job.offsets.join(',') + '\0' + (job.spans || []).map(s => s[0] + ':' + s[1]).join(',');
      let entry = dedup.get(sig);
      if (!entry) { entry = { job, flatIdxs: [] }; dedup.set(sig, entry); }
      entry.flatIdxs.push(flatIdx);
    });
    const unique = [...dedup.values()].sort((a, b) => b.job.text.length - a.job.text.length);
    const bins = [];
    for (const item of unique) {
      const len = item.job.text.length;
      let bin = bins.find(b => b.text.length + 2 + len <= PACK_MAX);
      if (!bin) { bin = { text: '', offsets: [], spans: [], members: [] }; bins.push(bin); }
      const base = bin.text ? bin.text.length + 2 : 0;
      if (bin.text) bin.text += '\n\n';
      bin.text += item.job.text;
      const offStart = bin.offsets.length;
      for (const o of item.job.offsets) bin.offsets.push(o + base);
      const spanStart = bin.spans.length;
      for (const [a, b] of item.job.spans || []) bin.spans.push([a + base, b + base]);
      for (const flatIdx of item.flatIdxs) {
        bin.members.push({ flatIdx, offStart, offLen: item.job.offsets.length, spanStart, spanLen: (item.job.spans || []).length });
      }
    }
    for (const bin of bins) {
      eszettJobs.push({ type: 'eszett', text: bin.text, offsets: bin.offsets, spans: bin.spans });
      eszettUnpack.push({ group: bin.members });
    }
    return { eszettJobs, eszettUnpack, otherJobs, otherUnpack };
  }

  function applyResolvedItem(item, moved) {
    if (!moved || !active || !isQueueItemLive(item.run, item.attr)) return false;
    const { run, attr, pieces, fixed } = item;
    if (attr) {
      const now = fixed + E.countChoices(pieces);
      count += now - attr.rec.counted;
      attr.rec.counted = now;
      attr.rec.conv = E.renderPieces(pieces);
      if (!peeking) attr.el.setAttribute(attr.name, attr.rec.conv);
      return true;
    }
    const text = E.renderPieces(pieces);
    const convs = spread(run, text);
    if (!convs) return false;
    const now = fixed + E.countChoices(pieces);
    count += now - run.counted;
    run.counted = now;
    run.conv = text;
    run.convs = convs;
    if (!peeking) write(run);
    return true;
  }

  async function pump() {
    if (pumping || !llm) return;
    pumping = true;
    try {
      while (queue.length && active && llm) {
        // Dequeue up to 12 live items per packed DistilBERT batch
        const batch = [];
        while (queue.length && batch.length < 12) {
          const item = queue.shift();
          if (isQueueItemLive(item.run, item.attr)) batch.push(item);
        }
        if (!batch.length) continue;

        const flat = [];
        const calls = [];
        const resolvers = batch.map(item => E.resolve(item.pieces, rankJobs => new Promise(resolve => {
          const start = flat.length;
          let needsOther = false;
          for (const rj of rankJobs) {
            if (rj.type !== 'eszett') needsOther = true;
            flat.push(rj);
          }
          calls.push({ start, len: rankJobs.length, needsOther, resolve, item });
        })));

        const out = new Array(flat.length).fill(null);
        let anyPicks = false;
        const { eszettJobs, eszettUnpack, otherJobs, otherUnpack } = packWebJobs(flat);

        const eszettP = eszettJobs.length
          ? browser.runtime.sendMessage({ type: 'rank', jobs: eszettJobs }).catch(() => null)
          : Promise.resolve(null);
        const otherP = otherJobs.length
          ? browser.runtime.sendMessage({ type: 'rank', jobs: otherJobs }).catch(() => null)
          : Promise.resolve(null);

        const rawEszett = await eszettP;
        if (Array.isArray(rawEszett)) {
          anyPicks = true;
          eszettUnpack.forEach((u, k) => {
            const res = rawEszett[k];
            if (!res) return;
            const ss = Array.isArray(res) ? res : res.ss;
            const names = Array.isArray(res) ? null : res.names;
            for (const m of u.group) {
              out[m.flatIdx] = {
                ss: Array.isArray(ss) ? ss.slice(m.offStart, m.offStart + m.offLen) : null,
                names: Array.isArray(names) ? names.slice(m.spanStart, m.spanStart + m.spanLen) : null,
              };
            }
          });
        }
        // Resolve and apply eszett-only items immediately without waiting for the general model
        const eszettOnlyIdxs = [];
        for (let ci = 0; ci < calls.length; ci++) {
          const c = calls[ci];
          if (c.needsOther) continue;
          if (Array.isArray(rawEszett) && c.item.run) c.item.run.ranked = true;
          c.resolve(Array.isArray(rawEszett) ? out.slice(c.start, c.start + c.len) : null);
          eszettOnlyIdxs.push(batch.indexOf(c.item));
        }
        if (eszettOnlyIdxs.length) {
          const movedEszett = await Promise.all(eszettOnlyIdxs.map(i => resolvers[i]));
          let changed = false;
          eszettOnlyIdxs.forEach((bi, k) => { if (applyResolvedItem(batch[bi], movedEszett[k])) changed = true; });
          if (changed || Array.isArray(rawEszett)) report();
        }

        const rawOther = await otherP;
        if (Array.isArray(rawOther)) {
          anyPicks = true;
          otherUnpack.forEach((flatIdx, k) => { out[flatIdx] = rawOther[k]; });
        }
        const mixedIdxs = [];
        for (let ci = 0; ci < calls.length; ci++) {
          const c = calls[ci];
          if (!c.needsOther) continue;
          if (anyPicks && c.item.run) c.item.run.ranked = true;
          c.resolve(anyPicks ? out.slice(c.start, c.start + c.len) : null);
          mixedIdxs.push(batch.indexOf(c.item));
        }
        if (mixedIdxs.length) {
          const movedMixed = await Promise.all(mixedIdxs.map(i => resolvers[i]));
          let changed = false;
          mixedIdxs.forEach((bi, k) => { if (applyResolvedItem(batch[bi], movedMixed[k])) changed = true; });
          if (changed || anyPicks) report();
        }
        if (!active) break;
      }
    } finally {
      pumping = false;
    }
  }

  // ---------- text in attributes the reader sees ----------
  // A search box's placeholder ("Velo suchen …"), a button's label written as
  // its value, a tooltip: converted like text (rules, then the model), and put
  // back when switched off. Not what someone typed into a field, nor alt text.
  const ATTRS = ['placeholder', 'title', 'value'];
  const ATTR_SEL = '[placeholder],[title],input[value]';
  const ATTR_SKIP = 'script,style,noscript,template,code,pre,kbd,samp,svg,math,.katex,mjx-container,.MathJax';
  const attrs = new Map();       // element -> Map(attribute -> { orig, conv, counted })
  // (a submit button with a name sends its value with the form: that one stays.
  // A title in the head names a style sheet set: renaming it switches styles off.)
  function shownAttr(el, name) {
    if (name === 'title') return !el.closest('head');
    if (name === 'placeholder') return /^(?:INPUT|TEXTAREA)$/.test(el.tagName);
    if (name === 'value' && el.tagName === 'INPUT') {
      return /^(?:button|reset)$/i.test(el.type) || (/^submit$/i.test(el.type) && !el.name);
    }
    return false;
  }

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
    if (!value.trim() || el.isContentEditable || el.closest(ATTR_SKIP) || !inGerman(el, { parentElement: el })) {
      if (old) dropAttr(el, name);
      return;
    }
    const info = blockInfo({ parentElement: el });
    const r = E.convert(value, { mode, meta: pageMeta, context: info.text, german: pageGerman || info.eszett, swiss: pageSwiss, rejects, host });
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

  const OBS_OPTS = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRS, 'data-hdfx-pdf'],
  };
  const observedShadows = new Set();
  function observeShadow(sr) {
    if (!sr || observedShadows.has(sr)) return;
    observedShadows.add(sr);
    if (observer) observer.observe(sr, OBS_OPTS);
  }

  function walk(root) {
    if (root.nodeType === Node.TEXT_NODE) return fix(root);
    if ((root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) || !root.isConnected) return;
    // Phase 1 (reads only): discover runs, styles and viewport visibility
    // before mutating the DOM, avoiding forced synchronous layouts per run.
    const styleCache = new Map();
    const done = new Set();
    const discovered = [];
    const shadowRoots = [];
    const scanTree = node => {
      const tw = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let n; (n = tw.nextNode());) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          if (n.shadowRoot && !ownNode(n)) shadowRoots.push(n.shadowRoot);
          continue;
        }
        const r = runRoot(n, styleCache);
        if (!r || done.has(r)) continue;
        done.add(r);
        for (const run of runsIn(r, styleCache)) discovered.push({ run, visible: inView(run[0]) });
      }
    };
    scanTree(root);
    for (let si = 0; si < shadowRoots.length; si++) {
      observeShadow(shadowRoots[si]);
      scanTree(shadowRoots[si]);
    }
    const attrEls = root.nodeType === Node.ELEMENT_NODE
      ? [root, ...root.querySelectorAll(ATTR_SEL)].filter(el => el.matches(ATTR_SEL))
      : [...root.querySelectorAll(ATTR_SEL)];
    for (const sr of shadowRoots) attrEls.push(...sr.querySelectorAll(ATTR_SEL));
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
    if (isPdfViewer()) return;
    active = true;
    pageMeta = false;
    domVersion++;
    checkPage(false);
    if (pageMeta) return;
    walk(document.documentElement);
    clearTimeout(lateTimer);
    lateTimer = setTimeout(() => active && checkPage(true), 1500); // late-rendered articles
    observer = new MutationObserver(muts => {
      if (isPdfViewer()) { stop(); return; }
      if (peeking) return;
      domVersion++;
      let hadRemoved = false;
      const added = [], dirtyRoots = new Set();
      for (const m of muts) {
        if (m.type === 'characterData') {
          if (m.target.isConnected) fix(m.target);
        } else if (m.type === 'attributes') {
          if (m.attributeName !== 'data-hdfx-pdf' && m.target.isConnected) fixAttr(m.target, m.attributeName);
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
    observer.observe(document.documentElement, OBS_OPTS);
    for (const sr of observedShadows) if (sr.host?.isConnected) observer.observe(sr, OBS_OPTS);
    armPeek(true);
    report();
  }

  function revert() {
    armPeek(false);
    clearTimeout(peekTimer);
    peekTimer = null;
    if (peeking) setPeek(false);
    clearTimeout(lateTimer);
    lateTimer = null;
    observer?.disconnect();
    observer = null;
    for (const sr of observedShadows) sr.getElementById?.(STYLE_ID)?.remove();
    observedShadows.clear();
    queue.length = 0;
    for (const [node, run] of originals) if (shows(run, node)) node.nodeValue = run.origs[run.nodes.indexOf(node)];
    originals.clear();
    for (const [el, map] of attrs) for (const [name, rec] of map) if (el.isConnected && el.getAttribute(name) === rec.conv) el.setAttribute(name, rec.orig);
    attrs.clear();
    count = 0;
    paint();
    report();
  }

  function stop() {
    active = false;
    revert();
  }

  async function sync() {
    if (isPdfViewer()) {
      if (active) stop();
      return;
    }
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

  // (a selection may start or end at an element, the whole link selected: the text inside it)
  function resolveSelectionEndpoint(container, offset, isEnd) {
    if (!container || container.nodeType === Node.TEXT_NODE) return [container, offset];
    const child = container.childNodes[isEnd ? offset - 1 : offset];
    if (!child) return [container, offset];
    if (child.nodeType === Node.TEXT_NODE) return isEnd ? [child, child.length] : [child, 0];
    const tw = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
    let first = tw.nextNode(), last = first;
    if (!isEnd) return first ? [first, 0] : [container, offset];
    for (let next; (next = tw.nextNode());) last = next;
    return last ? [last, last.length] : [container, offset];
  }

  // The address without query or fragment: those carry tokens and session ids.
  function cleanPageUrl() {
    try {
      const u = new URL(location.href);
      return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : '';
    } catch {
      return '';
    }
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
    const idx = text.indexOf(word);
    const context = idx < 0 ? word : text.slice(Math.max(0, idx - 80), idx + word.length + 80).trim();
    // A change the reader selected (all or part of it): what the site wrote, what
    // it became and why, with the text around the original, so it can be put back.
    const wrong = [];
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const [node, startOff] = resolveSelectionEndpoint(range?.startContainer, range?.startOffset, false);
    const [endNode, endOff] = resolveSelectionEndpoint(range?.endContainer, range?.endOffset, true);
    const rec = node && originals.get(node);
    if (rec && shows(rec, node)) {
      const st = starts(rec);
      const atNode = st[rec.nodes.indexOf(node)];
      const endIdx = rec.nodes.indexOf(endNode);
      const lo = atNode + startOff;
      const hi = endIdx >= 0 && shows(rec, endNode) ? st[endIdx] + endOff : atNode + node.length;
      for (const [a, b, from, to] of changesOf(rec)) {
        if (!(a < Math.max(hi, lo + 1) && b > lo) || !from) continue;
        let nearest = -1; // the occurrence of `from` nearest to where it now stands
        for (let i = rec.orig.indexOf(from); i >= 0; i = rec.orig.indexOf(from, i + 1)) {
          if (nearest < 0 || Math.abs(i - a) < Math.abs(nearest - a)) nearest = i;
        }
        if (nearest >= 0) wrong.push({ ...E.rejection(rec.orig, nearest, nearest + from.length), to, note: why(rec, a, b, from, to) });
      }
    }
    return { word, context, page: cleanPageUrl(), lang: document.documentElement.lang || '', wrong };
  }

  // ---------- Zero-clutter QoL: Hold Alt/Option to peek original & Alt+Click instant undo ----------
  // macOS-safe: recognizes AltLeft/AltRight and Swiss/German AltGraph layouts,
  // drains MutationObserver records via takeRecords() so peeking does not trigger
  // immediate re-conversion, cancels on any combo key (Option+Arrow/Cmd/etc.),
  // recovers automatically if macOS steals focus and drops keyup, and suppresses
  // macOS Option+Click link downloads when reverting inside <a>.
  const isAltKey = e => e.code === 'AltLeft' || e.code === 'AltRight' || e.key === 'Alt' || e.key === 'AltGraph';
  const deepActiveElement = () => {
    let cur = document.activeElement;
    while (cur?.shadowRoot?.activeElement) cur = cur.shadowRoot.activeElement;
    return cur;
  };
  const isEditable = el => el && (el.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

  function setPeek(on) {
    if (peeking === on || (on && !active)) return;
    peeking = on;
    for (const run of runs()) {
      for (let i = 0; i < run.nodes.length; i++) {
        const n = run.nodes[i];
        if (!n.isConnected) continue;
        const expect = on ? run.convs[i] : run.origs[i];
        const target = on ? run.origs[i] : run.convs[i];
        if (n.nodeValue === expect && expect !== target) n.nodeValue = target;
      }
    }
    for (const [el, map] of attrs) {
      if (!el.isConnected) continue;
      for (const [name, rec] of map) {
        const expect = on ? rec.conv : rec.orig;
        const target = on ? rec.orig : rec.conv;
        if (el.getAttribute(name) === expect && expect !== target) el.setAttribute(name, target);
      }
    }
    // Synchronously discard mutation records generated by our own peek swap so
    // MutationObserver never mistakes original Swiss text for an external edit.
    observer?.takeRecords();
    if (on) hide(true);
    paint();
    if (!on && active) report();
  }

  const stopPeek = () => {
    clearTimeout(peekTimer);
    peekTimer = null;
    if (peeking) setPeek(false);
  };

  let suppressNextClick = false;
  let peekArmed = false;

  const onPeekKeyDown = e => {
    if (!active) return;
    if (!isAltKey(e)) {
      if (peekTimer || peeking) stopPeek();
      return;
    }
    if (e.repeat || e.ctrlKey || e.metaKey || e.shiftKey || isEditable(deepActiveElement())) return;
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => setPeek(true), 250);
  };
  const onPeekKeyUp = e => {
    if ((peekTimer || peeking) && (isAltKey(e) || !e.altKey)) stopPeek();
  };
  const onPeekVis = () => { if (document.hidden) stopPeek(); };
  const onPeekPointerOrWheel = e => { if ((peekTimer || peeking) && !e.altKey) stopPeek(); };
  const onPeekClick = e => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    e.preventDefault();
    e.stopPropagation();
  };
  const onAltUndoPointerDown = async e => {
    if ((peekTimer || peeking) && !e.altKey) stopPeek();
    if (!active || !highlight || !e.altKey || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // Restore converted text first if Hold-Alt peek already fired (>250 ms),
    // otherwise hit() would see original text and miss the highlighted word.
    if (peekTimer || peeking) stopPeek();
    const h = hit(e.clientX, e.clientY);
    if (!h || h.from == null) return;
    e.preventDefault();
    e.stopPropagation();
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 400);
    const rec = originals.get(h.node);
    if (!rec) return;
    let nearest = -1;
    for (let i = rec.orig.indexOf(h.from); i >= 0; i = rec.orig.indexOf(h.from, i + 1)) {
      if (nearest < 0 || Math.abs(i - h.a) < Math.abs(nearest - h.a)) nearest = i;
    }
    if (nearest < 0) return;
    const mine = { ...E.rejection(rec.orig, nearest, nearest + h.from.length), to: h.to, host };
    const s = await browser.storage.local.get('rejects');
    const same = r => r.from === mine.from && r.before === mine.before && r.after === mine.after && (r.host || null) === (mine.host || null);
    await browser.storage.local.set({ rejects: [...(s.rejects || []).filter(r => !same(r)), mine].slice(-500) });
  };

  function armPeek(want) {
    if (want === peekArmed) return;
    peekArmed = want;
    const fn = want ? addEventListener : removeEventListener;
    fn('keydown', onPeekKeyDown, true);
    fn('keyup', onPeekKeyUp, true);
    fn('blur', stopPeek);
    if (want) document.addEventListener('visibilitychange', onPeekVis);
    else document.removeEventListener('visibilitychange', onPeekVis);
    fn('pointermove', onPeekPointerOrWheel, { passive: true, capture: true });
    fn('wheel', onPeekPointerOrWheel, { passive: true, capture: true });
    fn('click', onPeekClick, true);
    fn('pointerdown', onAltUndoPointerDown, true);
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
