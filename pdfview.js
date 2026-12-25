// Content script for PDFs. pdfnet.js answers a PDF with the browser's own
// viewer as a page; here, in that page, this script does what the browser's
// privileged side normally does for the viewer (preferences, the PDF's bytes,
// saving), and has the text pdfpage.mjs asks about converted (pdftext.js).
// For a PDF on this computer it runs as a script of the extension's own page
// (pdflocal.js), in the viewer's world rather than beside it.
(() => {
  const root = document.documentElement;
  if (root) { if (root.hasAttribute('data-hdfx-pdf')) main(); return; }
  // At document_start the <html> element may not exist yet.
  new MutationObserver((_, obs) => {
    if (!document.documentElement) return;
    obs.disconnect();
    if (document.documentElement.hasAttribute('data-hdfx-pdf')) main();
  }).observe(document, { childList: true });

  function main() {
    const root = document.documentElement;
    const token = root.getAttribute('data-hdfx-pdf');
    // nothing happens here until the background confirms it served this page
    const verified = browser.runtime.sendMessage({ type: 'pdf-verify', token }).catch(() => false);
    HD_PDFTEXT.highlights();
    const page = window.wrappedJSObject || window;
    const toPage = v => (typeof cloneInto === 'function' ? cloneInto(v, window) : v);
    const fromPage = v => {
      if (v == null || typeof v !== 'object') return v;
      try { return JSON.parse(JSON.stringify(v)); } catch { return null; }   // some messages carry DOM objects
    };

    // ---------- the browser's side of the viewer (FirefoxCom) ----------

    const DEFAULTS = fetch(browser.runtime.getURL('pdfjs/prefs.json')).then(r => r.json());
    const BROWSER = browser.runtime.sendMessage({ type: 'pdf-browser-info' });

    async function getPreferences(asked) {
      const [defaults, stored, info] = await Promise.all([DEFAULTS, browser.storage.local.get('pdfjsPrefs'), BROWSER]);
      const mine = stored.pdfjsPrefs || {};
      const prefs = {};
      for (const key of Object.keys(asked || {})) {
        if (!(key in defaults)) continue;
        let v = key in mine ? mine[key] : defaults[key];
        if (typeof v === 'string' && v.startsWith('https://support.mozilla.org/') && v.includes('%'))
          v = v.replace(/%VERSION%/g, defaults._appVersion || info.version).replace(/%OS%/g, info.os).replace(/%LOCALE%/g, info.locale);
        if (typeof v === typeof asked[key]) prefs[key] = v;
      }
      return {
        browserPrefs: {
          allowedGlobalEvents: info.allowedGlobalEvents,
          canvasMaxAreaInBytes: info.canvasMaxAreaInBytes,
          isInAutomation: false,
          localeProperties: { lang: root.dataset.hdfxLang || 'en-US', isRTL: /^(ar|he|fa|ps|ur)\b/.test(root.dataset.hdfxLang || '') },
          maxCanvasDim: info.maxCanvasDim,
          nimbusDataStr: null,
          supportsDocumentFonts: true,
          // The browser's find bar searches this page's text, so the viewer's own
          // find button stays hidden, as it is in the built-in viewer.
          supportsIntegratedFind: window.top === window,
          supportsDownloading: true,
          supportsMouseWheelZoomCtrlKey: true,
          supportsMouseWheelZoomMetaKey: info.os === 'Darwin',
          supportsPinchToZoom: true,
          supportsPrinting: true,
          supportsCaretBrowsingMode: false,
          toolbarDensity: 0,
        },
        prefs,
      };
    }

    async function setPreferences(data) {
      const [defaults, s] = await Promise.all([DEFAULTS, browser.storage.local.get('pdfjsPrefs')]);
      const known = Object.fromEntries(Object.entries(data || {}).filter(([k, v]) => k in defaults && typeof v === typeof defaults[k]));
      await browser.storage.local.set({ pdfjsPrefs: { ...(s.pdfjsPrefs || {}), ...known } });
      return null;
    }

    async function download({ blobUrl, originalUrl, filename, isAttachment }) {
      if (typeof filename !== 'string' || (!/\.pdf$/i.test(filename) && !isAttachment)) filename = 'document.pdf';
      let data = null;
      if (blobUrl) { try { data = await (await fetch(blobUrl)).arrayBuffer(); } catch {} }
      if (!data) { await bytes.whenDone; data = bytes.all().buffer; }
      await browser.runtime.sendMessage({ type: 'pdf-download', token, data, filename, url: originalUrl });
    }

    const ACTIONS = {
      getPreferences: data => getPreferences(data),
      setPreferences: data => setPreferences(data),
      initPassiveLoading: () => { startLoading(); return true; },
      requestDataRange: data => { bytes.range(data.begin, data.end); },
      abortLoading: () => {},
      download: data => { download(data); },
      createSandbox: () => false,              // scripts in PDFs stay off, as pdfjs.enableScripting is
      dispatchEventInSandbox: () => {},
      destroySandbox: () => {},
      mlGuess: () => null, mlDelete: () => null, loadAIEngine: () => null,
      handleSignature: () => null,
      verifyPdfSignature: () => ({ error: 'no-actor' }),
      viewPdfCertificate: () => false,
    };

    document.addEventListener('pdf.js.message', async e => {
      if (!(await verified)) return;
      const raw = (e.wrappedJSObject || e).detail;
      const action = raw?.action, responseExpected = !!raw?.responseExpected;
      if (!(action in ACTIONS) && !responseExpected) return;   // telemetry, find bar and editor state updates
      const data = fromPage(raw?.data);
      const node = e.target;
      let response = null;
      try { response = await ACTIONS[action]?.(data); } catch (err) { console.error('[Hochdeutsch-Fixer]', action, err); }
      if (!responseExpected) return;
      const detail = toPage({ response });
      const d = detail.wrappedJSObject || detail;
      // the browser hands this one over as a Set, which a clone would not keep
      if (action === 'getPreferences' && response) d.response.browserPrefs.allowedGlobalEvents = new page.Set(toPage(response.browserPrefs.allowedGlobalEvents));
      const opts = new page.Object();
      opts.bubbles = false;
      opts.detail = detail;
      node.dispatchEvent(new page.CustomEvent('pdf.js.response', opts));
    }, true);

    function post(message) {
      page.dispatchEvent(new page.MessageEvent('message', toPage({ data: message })));
    }

    // ---------- the PDF's bytes, streamed as the browser streams them ----------

    const cloneForPage = typeof cloneInto === 'function' ? u => u : u => u.slice();
    const bytes = {
      chunks: [], size: 0, done: false, waiting: [],
      whenDone: null,
      all() {
        const out = new Uint8Array(this.size);
        let at = 0;
        for (const c of this.chunks) { out.set(c, at); at += c.byteLength; }
        this.chunks = [out];
        return out;
      },
      slice(begin, end) {
        const out = new Uint8Array(Math.max(0, Math.min(end, this.size) - begin));
        let at = 0;   // where the chunk starts
        for (const c of this.chunks) {
          const from = Math.max(begin, at), to = Math.min(end, at + c.byteLength);
          if (from < to) out.set(c.subarray(from - at, to - at), from - begin);
          at += c.byteLength;
          if (at >= end) break;
        }
        return out;
      },
      // A part of the PDF the viewer needs now: most PDFs list their pages at
      // the end, so without it the first page waits for the whole download.
      range(begin, end) {
        if (end <= this.size || (this.done && !(this.failed && info?.ranges))) { post({ pdfjsLoadAction: 'range', begin, chunk: this.slice(begin, end) }); return; }
        const part = { begin, end };
        this.waiting.push(part);
        if (info?.ranges && (this.failed || end - this.size > NEAR)) fetchPart(part);
      },
      // parts asked for that the download has reached by now
      serve() {
        const ready = this.waiting.filter(p => this.done || p.end <= this.size);
        if (!ready.length) return;
        this.waiting = this.waiting.filter(p => !ready.includes(p));
        for (const p of ready) this.range(p.begin, p.end);
      },
    };
    const NEAR = 256 * 1024;   // the download gets there about as soon as a request would

    // Asked of the server, as the browser's own viewer does. Any other answer
    // than exactly this part of the same file, and the part waits for the download.
    async function fetchPart(part) {
      try {
        const r = await fetch(info.url, { credentials: 'include', cache: 'no-store', headers: { Range: `bytes=${part.begin}-${part.end - 1}` } });
        const same = r.status === 206 && r.headers.get('content-range')?.trim() === `bytes ${part.begin}-${part.end - 1}/${info.length}`
          && (!info.etag || r.headers.get('etag') === info.etag);
        if (!same) { info.ranges = false; r.body?.cancel(); bytes.serve(); return; }
        const chunk = new Uint8Array(await r.arrayBuffer());
        const n = bytes.waiting.indexOf(part);
        if (n < 0 || chunk.byteLength !== part.end - part.begin) return;   // the download was faster
        bytes.waiting.splice(n, 1);
        post({ pdfjsLoadAction: 'range', begin: part.begin, chunk });
      } catch { info.ranges = false; bytes.serve(); }
    }

    let resolveDone;
    bytes.whenDone = new Promise(r => { resolveDone = r; });
    let started = false, viewerWaiting = false, info = null;
    let port = null;
    verified.then(ok => { if (ok) { port = browser.runtime.connect({ name: 'hdfx-pdf' }); port.onMessage.addListener(onBytes); } });
    function onBytes(msg) {
      if (msg.type === 'missing') { info = { missing: true }; if (viewerWaiting) startLoading(); return; }
      if (msg.type === 'start') {
        info = msg;
        if (msg.data) { bytes.chunks.push(msg.data); bytes.size = msg.data.byteLength; }
        bytes.done = msg.done;
        if (msg.failed) { bytes.failed = true; ended(); if (viewerWaiting) startLoading(); return; }
        if (msg.done) resolveDone();
        if (viewerWaiting) startLoading();
        return;
      }
      if (msg.type === 'chunk') {
        bytes.chunks.push(msg.chunk); bytes.size += msg.chunk.byteLength;
        if (started) post({ pdfjsLoadAction: 'progressiveRead', loaded: msg.loaded, total: msg.total, chunk: cloneForPage(msg.chunk) });
        bytes.serve();
        return;
      }
      if (msg.type === 'error') bytes.failed = true;
      if (msg.type === 'done' || msg.type === 'error') ended();
    }

    function ended() {
      bytes.done = true;
      resolveDone();
      if (started) { if (!(bytes.failed && info.ranges)) post({ pdfjsLoadAction: 'progressiveDone' }); }
      else if (viewerWaiting) startLoading();
      bytes.serve();
    }

    function startLoading() {
      if (started) return;
      if (!info) { viewerWaiting = true; return; }
      // Of unknown length (compressed, sent in chunks, or read by the file
      // helper): pdf.js needs the length to open a PDF before its end, so it
      // gets this one whole.
      if (!info.missing && !(info.length > 0) && !bytes.done) {
        viewerWaiting = true;
        post({ pdfjsLoadAction: 'progress', loaded: 0, total: 0 });   // a bar without a percentage
        return;
      }
      started = true;
      if (info.missing && location.protocol === 'moz-extension:') {
        // a PDF from this computer: only the reader (or the file helper) can
        // hand it over again (pdflocal.js). Once: were the bytes missing again
        // right after, reloading would only go round and round.
        let again = false;
        try {
          again = Date.now() - Number(sessionStorage.getItem('hdfx-pdf-reloaded') || 0) < 15000;
          sessionStorage.setItem('hdfx-pdf-reloaded', String(Date.now()));
        } catch {}
        if (!again) { location.reload(); return; }
        console.error('[Hochdeutsch-Fixer] the PDF\'s bytes are missing again after a reload');
        post({ pdfjsLoadAction: 'supportsRangedLoading', length: 0, data: null, done: true });
        return;
      }
      if (info.missing) {
        // The bytes are gone (the extension was reloaded): fetch the PDF again.
        fetch(location.href, { credentials: 'include' }).then(r => r.arrayBuffer()).then(buf => {
          const data = new Uint8Array(buf);
          bytes.chunks = [data]; bytes.size = data.byteLength; bytes.done = true; resolveDone();
          post({ pdfjsLoadAction: 'supportsRangedLoading', rangeEnabled: false, streamingEnabled: true, pdfUrl: location.href, length: data.byteLength, data: cloneForPage(data), done: true, filename: null });
        }, () => post({ pdfjsLoadAction: 'supportsRangedLoading', length: 0, data: null, done: true }));
        return;
      }
      // broken off before it opened: the rest in parts, or else an error message, not blank pages
      const again = bytes.failed && info.ranges;
      const data = bytes.size && (!bytes.failed || again) ? cloneForPage(bytes.all()) : null;
      post({
        pdfjsLoadAction: 'supportsRangedLoading', rangeEnabled: false, streamingEnabled: true,
        pdfUrl: info.url, length: info.length > 0 && !(bytes.done && !again) ? info.length : bytes.size, data, done: bytes.done && !again, filename: info.filename,
      });
    }

    document.addEventListener('hdfx-pdf-req', async e => {
      if (!(await verified)) return;
      const { id, type, payload } = JSON.parse(e.detail);
      const reply = data => document.dispatchEvent(new page.CustomEvent('hdfx-pdf-res', toPage({ detail: JSON.stringify({ id, data }) })));
      const redraw = data => document.dispatchEvent(new page.CustomEvent('hdfx-pdf-redraw', toPage({ detail: JSON.stringify(data) })));
      if (type === 'page') HD_PDFTEXT.convertPage(payload, reply, redraw).catch(err => { console.error('[Hochdeutsch-Fixer]', err); reply({ edits: [], version: 0 }); });
      if (type === 'promote') HD_PDFTEXT.promotePage?.(payload.page);
    });

    browser.runtime.onMessage.addListener(msg => {
      if (msg === 'hd-status' && window.top === window)
        return Promise.resolve({ host: location.hostname, ...HD_PDFTEXT.status(), active: true, meta: false, pending: 0 });
    });

    // Switching off, or another flavour: the page is opened again, by the
    // browser's viewer or with the new settings.
    browser.storage.onChanged.addListener(async (ch, area) => {
      if (area !== 'local' || !['enabled', 'disabledSites', 'mode', 'llm', 'pdf', 'rejects'].some(k => k in ch)) return;
      // another site switched off or on is no reason to reload this PDF
      const off = l => (l || []).includes(location.hostname);
      if (Object.keys(ch).every(k => k === 'disabledSites') && off(ch.disabledSites.oldValue) === off(ch.disabledSites.newValue)) return;
      try { sessionStorage.setItem('hdfx-keep', '1'); } catch {}   // the same file, other settings (pdflocal.js)
      location.reload();
    });
  }
})();
