// PDFs open in the browser's own viewer, which no extension can reach. So a PDF
// response is answered here with that same viewer (pdfjs/, copied from the
// browser) as an ordinary page, at the PDF's own address: the tab, its URL and
// the viewer look exactly as before, but pdfview.js can now convert the text.
// The PDF's bytes are kept here and handed to the viewer as they arrive, the
// way the browser streams them to its own viewer.
const EXT = browser.runtime.getURL('');
// Marks the viewer pages this extension served, so a site cannot pass its own
// page off as one (pdfview.js does nothing until the background confirms it).
const TOKEN = crypto.randomUUID();
let template = null;

// ---------- the PDFs being shown: their bytes, and the viewers reading them ----------
const loads = [];   // newest last
const KEEP = 20;    // of those no viewer is reading; one being read always stays

// length: undefined until it is known (a compressed transfer, the file helper)
const newLoad = (url, tabId, frameId, filename, length) =>
  ({ url, tabId, frameId, filename, length, chunks: [], size: 0, done: false, failed: false, ports: new Set() });

function keepLoad(load) {
  loads.push(load);
  const idle = loads.filter(l => !l.ports.size);
  for (const l of idle.slice(0, Math.max(0, idle.length - KEEP))) dropLoad(l);
}

function dropLoad(load) {
  const n = loads.indexOf(load);
  if (n >= 0) loads.splice(n, 1);
}

// The newest load of the sender's address, in its tab and frame when the
// browser says which. An <embed>'s or <object>'s request carries the frame of
// the page around it (it has none of its own yet), so there the tab must do.
function loadFor(sender) {
  const tab = sender.tab?.id, frame = sender.frameId ?? 0;
  return loads.findLast(l => l.url === sender.url && (tab == null || l.tabId < 0 || (l.tabId === tab && (l.embedded || l.frameId === frame))));
}

const tell = (load, message) => { for (const port of load.ports) port.postMessage(message); };

function addChunk(load, chunk) {
  load.chunks.push(chunk);
  load.size += chunk.byteLength;
  tell(load, { type: 'chunk', chunk, loaded: load.size, total: load.length });
}

function endLoad(load) {
  load.done = true;
  tell(load, { type: 'done' });
}

function failLoad(load, error) {
  load.failed = true;
  tell(load, { type: 'error', error });
}

function joined(load) {
  if (load.chunks.length === 1) return load.chunks[0];
  const all = new Uint8Array(load.size);
  let at = 0;
  for (const c of load.chunks) { all.set(c, at); at += c.byteLength; }
  load.chunks = [all];
  return all;
}

const PLATFORM = browser.runtime.getPlatformInfo().then(p => (p.os === 'win' ? 'windows' : p.os === 'mac' ? 'macos' : 'linux'));

// The viewer page: the browser's viewer.html with the extension's copies of its
// scripts and styles, and the viewer's strings in the browser's UI language.
async function viewerHtml() {
  if (!template) {
    template = (async () => {
      const html = await (await fetch(EXT + 'pdfjs/web/viewer.html')).text();
      const body = html.slice(html.indexOf('<body'), html.lastIndexOf('</html>'));
      const platform = await PLATFORM;
      const lang = browser.i18n.getUILanguage();
      const ftl = await localeFile(lang);
      const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      return `<!doctype html>
<html dir="ltr" mozdisallowselectionprint data-hdfx-pdf="${TOKEN}" data-hdfx-lang="${esc(ftl.lang)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
    <title>PDF.js viewer</title>
    <link rel="icon" type="image/svg+xml" href="${EXT}pdfjs/skin/pdf.svg" />
    <script id="hdfx-ftl" type="text/plain">${esc(ftl.text)}</script>
    <link rel="modulepreload" href="${EXT}pdfpage.mjs">
    <link rel="modulepreload" href="${EXT}pdfjs/build/pdf.mjs">
    <link rel="modulepreload" href="${EXT}pdfjs/web/viewer.mjs">
    <link rel="stylesheet" href="${EXT}pdfjs/web/viewer.${platform}.css">
  </head>
  ${body.replace('</body>', `<script src="${EXT}pdfstart.mjs" type="module" async></script>\n  </body>`)}
</html>`;
    })();
  }
  return template;
}

async function localeFile(lang) {
  const tries = [lang, lang.split('-')[0], 'en-US'];
  for (const l of tries) {
    try {
      const r = await fetch(EXT + `pdfjs/locale/${l}/viewer.ftl`);
      if (r.ok) return { lang: l, text: await r.text() };
    } catch {}
  }
  return { lang: 'en-US', text: '' };
}
viewerHtml();

// Settings are kept here so the request handler can decide at once: the
// response filter must be attached before the handler returns.
let settings = { enabled: true, pdf: true, disabledSites: [] };
const readSettings = () => browser.storage.local.get(['enabled', 'disabledSites', 'pdf']).then(s => { settings = s; });
readSettings();
browser.storage.onChanged.addListener(readSettings);

function wanted(url) {
  const s = settings;
  if (s.enabled === false || s.pdf === false) return false;
  let host = '';
  try { host = new URL(url).hostname; } catch {}
  return !(s.disabledSites || []).includes(host);
}

const header = (headers, name) => headers.find(h => h.name.toLowerCase() === name);

function filenameOf(disposition) {
  if (!disposition) return null;
  // raw UTF-8, which a header's text reads as Latin-1: "PrÃ¼fung.pdf"
  if (/^[\0-\xff]*$/.test(disposition)) {
    try { disposition = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(disposition, c => c.charCodeAt(0))); } catch {}
  }
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition);
  if (star) { try { return decodeURIComponent(star[1].trim()); } catch {} }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^";]+))/.exec(disposition);
  return (plain && (plain[1] ?? plain[2]).trim()) || null;
}

function onHeaders(d) {
  if (d.statusCode < 200 || d.statusCode >= 300 || d.statusCode === 206) return;
  const type = header(d.responseHeaders, 'content-type');
  const disposition = header(d.responseHeaders, 'content-disposition')?.value;
  // (sent to be saved: the browser downloads it, as without the extension)
  if (!type || /^\s*attachment/i.test(disposition || '')) return;
  // "some file" under a PDF's name opens in the tab too
  const unnamed = /^\s*application\/octet-stream\s*(;|$)/i.test(type.value) && /\.pdf$/i.test(new URL(d.url).pathname);
  if (!unnamed && !/^\s*application\/(x-)?pdf\s*(;|$)/i.test(type.value)) return;
  if (!wanted(d.url)) return;

  const lengthHeader = header(d.responseHeaders, 'content-length')?.value;
  const encoded = header(d.responseHeaders, 'content-encoding')?.value;
  // a compressed transfer's length is not the PDF's
  const length = lengthHeader && (!encoded || encoded === 'identity') ? +lengthHeader : undefined;
  const load = newLoad(d.url, d.tabId, d.frameId, filenameOf(disposition), length);
  load.embedded = d.type === 'object';
  // The viewer may ask the server for a part ahead of the download (pdfview.js)
  load.ranges = d.method === 'GET' && length > 0 && /\bbytes\b/i.test(header(d.responseHeaders, 'accept-ranges')?.value || '');
  load.etag = header(d.responseHeaders, 'etag')?.value;
  keepLoad(load);
  const filter = browser.webRequest.filterResponseData(d.requestId);
  const html = viewerHtml().then(t => new TextEncoder().encode(t));
  // the viewer goes first; the PDF's bytes are only collected, never written
  let written = null;
  filter.onstart = () => { written = html.then(h => filter.write(h)); };
  filter.ondata = e => addChunk(load, new Uint8Array(e.data));
  filter.onstop = async () => {
    await written;
    filter.close();
    // (Firefox calls a transfer that broke off stopped, not failed)
    if (load.length > load.size) failLoad(load, 'broken off'); else endLoad(load);
  };
  filter.onerror = () => failLoad(load, filter.error);
  // The viewer is HTML; and the PDF's own headers must not stop it from running:
  // a Content-Security-Policy for the PDF, say. The bytes are still the PDF.
  const drop = /^(content-type|content-security-policy|content-security-policy-report-only|content-disposition|x-content-type-options|content-length)$/i;
  return {
    responseHeaders: [
      ...d.responseHeaders.filter(h => !drop.test(h.name)),
      { name: 'Content-Type', value: 'text/html; charset=utf-8' },
    ],
  };
}

browser.webRequest.onHeadersReceived.addListener(
  onHeaders,
  { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame', 'object'] },
  ['blocking', 'responseHeaders'],
);

// The viewer page's content script (pdfview.js) collects the bytes here.
browser.runtime.onConnect.addListener(port => {
  if (port.name !== 'hdfx-pdf') return;
  const load = loadFor(port.sender);
  if (!load) { port.postMessage({ type: 'missing' }); port.disconnect(); return; }
  load.ports.add(port);
  port.postMessage({
    type: 'start', url: load.url, filename: load.filename, length: load.length, ranges: load.ranges, etag: load.etag,
    data: load.size ? joined(load) : null, done: load.done, failed: load.failed,
  });
  if (!load.done && load.length - load.size > 256 * 1024) startEngine(port.sender);
  port.onDisconnect.addListener(() => {
    load.ports.delete(port);
    // keep the bytes while the same document may still ask (a reload of the frame reconnects)
    setTimeout(() => { if (!load.ports.size) dropLoad(load); }, 30000);
  });
});

// The engine's content scripts come once a page is complete, which this one is
// only when the PDF is downloaded: a large one's viewer gets them at once.
// (They come again at the end, and then only define the same things anew.)
async function startEngine({ tab, frameId = 0 }) {
  const idle = browser.runtime.getManifest().content_scripts.find(c => c.run_at === 'document_idle').js;
  try {
    for (const file of idle) if (!file.endsWith('content.js'))
      await browser.tabs.executeScript(tab.id, { file: new URL(file, EXT).href, frameId, runAt: 'document_start' });
  } catch (err) { console.warn('[Hochdeutsch-Fixer] engine:', err); }   // closed meanwhile; or they come at the end
}

browser.tabs.onRemoved.addListener(tabId => {
  shown.delete(tabId);
  for (const l of loads.filter(l => l.tabId === tabId)) { l.abort?.(); dropLoad(l); }
});

// ---------- PDFs on this computer ----------
// Firefox shows a file:// PDF in its own viewer, which no extension may enter,
// and no extension may read a file by itself. So such a tab goes to the
// extension's page for it (pdflocal.html), where the reader hands the file over
// once (a click on its name, or dropping it); its bytes then go to the same
// viewer as any PDF's, kept here like a download's.
const LOCAL = EXT + 'pdflocal.html';
const shown = new Map();   // tabId -> { url, at, there }: the file:// PDF its pdflocal.html is for, and whether the tab got there
const isLocalPdf = url => { try { const u = new URL(url); return u.protocol === 'file:' && /\.pdf$/i.test(u.pathname); } catch { return false; } };

browser.tabs.onUpdated.addListener((tabId, info) => {
  if (!info.url) return;
  const was = shown.get(tabId);
  if (info.url.startsWith(LOCAL)) {   // (the page of the PDF before may still report itself)
    if (was && new URL(info.url).searchParams.get('file') === was.url.replace(/#.*/, '')) was.there = true;
    return;
  }
  // Firefox may name the file twice, on the way to pdflocal.html and on the way back
  if (was?.url === info.url && !was.there && Date.now() - was.at < 5000) return;
  // Back from pdflocal.html (or its "Firefox's viewer" button) shows the PDF as Firefox does
  const back = was?.url === info.url && was.there;
  shown.delete(tabId);
  if (back) shown.set(tabId, { url: info.url, at: Date.now(), there: false });
  if (back || !isLocalPdf(info.url) || !wanted(info.url)) return;
  shown.set(tabId, { url: info.url, at: Date.now(), there: false });
  // the file in the query; its #page=… stays the hash, which the viewer reads as for any PDF
  const u = new URL(info.url), hash = u.hash;
  u.hash = '';
  browser.tabs.update(tabId, { url: `${LOCAL}?file=${encodeURIComponent(u.href)}${hash}` }).catch(() => shown.delete(tabId));
});

// The viewer page for a PDF from this computer: the same viewer, and the
// scripts that are content scripts on any other page (an extension page gets none).
async function localViewerHtml() {
  const html = await viewerHtml();
  // Firefox lists them as full addresses (moz-extension://…/engine.js), not as
  // the manifest's paths: each is made an address either way
  const files = browser.runtime.getManifest().content_scripts.flatMap(c => c.js)
    .map(f => new URL(f, EXT).href).filter(u => !u.endsWith('/content.js'));
  const tags = [...new Set(files)].map(u => `<script src="${u}"></script>`).join('\n    ');
  return html.replace('</head>', tags + '\n  </head>');
}

// pdflocal.js: the file the reader handed over (data), or, when the page is
// opened again (a reload, other settings), whether its bytes are still here.
export async function local({ data, name }, sender) {
  const url = sender.url, tabId = sender.tab?.id ?? -1, frameId = sender.frameId ?? 0;
  if (!url?.startsWith(LOCAL)) return null;
  let load = loads.findLast(l => l.url === url && l.tabId === tabId);
  if (data) {
    const bytes = new Uint8Array(data);
    load = newLoad(url, tabId, frameId, String(name || 'document.pdf'), bytes.byteLength);
    addChunk(load, bytes);
    endLoad(load);
    keepLoad(load);
  }
  if (!wanted(new URL(url).searchParams.get('file'))) return { off: true };
  if (!load || !load.done || !load.size) return null;
  return localViewerHtml();
}

// With the file helper installed (native/, and the optional "nativeMessaging"
// permission given), the file is read without asking: the helper reads this
// one PDF and exits. Only the file this tab was on its way to, never one the
// page names itself; and where the helper is missing, the page asks as before.
const HELPER = 'hochdeutsch_fixer';
export async function localNative(sender) {
  const url = sender.url, tabId = sender.tab?.id ?? -1, frameId = sender.frameId ?? 0;
  const file = shown.get(tabId)?.url;
  if (!url?.startsWith(LOCAL) || !file) return { error: 'this tab was not opening a PDF from this computer' };
  const want = new URL(file);
  want.hash = '';
  if (new URL(url).searchParams.get('file') !== want.href) return { error: 'this tab was opening another file' };
  if (!(await browser.permissions.contains({ permissions: ['nativeMessaging'] }))) return { error: 'permission' };
  const path = filePath(want);
  if (!path) return { error: 'no path for ' + want.href };
  const name = path.split(/[\\/]/).pop() || 'document.pdf';
  try { await startNativeLoad(path, url, tabId, frameId, name); } catch (err) {
    // what went wrong, for the page to show: the helper not found or not
    // started (Firefox's message), or the helper's own answer
    console.warn('[Hochdeutsch-Fixer] file helper:', path, err);
    return { error: String(err?.message || err) };
  }
  return { html: await localViewerHtml() };
}

// A file:// address as the system names the file: /home/… on Linux and macOS,
// C:\… or \\server\share\… on Windows.
function filePath(u) {
  try {
    const p = decodeURIComponent(u.pathname);
    if (u.host) return '\\\\' + u.host + p.replace(/\//g, '\\');
    if (/^\/[A-Za-z]:\//.test(p)) return p.slice(1).replace(/\//g, '\\');
    return p;
  } catch { return null; }
}

// Track active local-PDF reads so background.js pauses ONNX ranking until the
// file bytes finish streaming in (preventing LLM inference from starving the
// native messaging port on large PDFs).
let activeNativeReads = 0;
let nativeIdleWaiters = [];
export function waitForNativeIdle() {
  if (activeNativeReads === 0) return Promise.resolve();
  return new Promise(resolve => nativeIdleWaiters.push(resolve));
}

const decodeBase64 = typeof Uint8Array.fromBase64 === 'function'
  ? s => Uint8Array.fromBase64(s)
  : s => {
      const bin = atob(s), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      return u;
    };

// The helper's protocol (native/hdfx_file.sh): the path in base64, then the
// file in base64 pieces of 512 KiB, then "done", or an error.
// Resolves as soon as the first chunk arrives so the viewer opens immediately
// and receives the rest of the file progressively (like an HTTP PDF).
function startNativeLoad(path, url, tabId, frameId, filename) {
  activeNativeReads++;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (activeNativeReads > 0) activeNativeReads--;
    if (activeNativeReads === 0) {
      const waiters = nativeIdleWaiters;
      nativeIdleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  };
  return new Promise((resolve, reject) => {
    const port = browser.runtime.connectNative(HELPER);
    const load = newLoad(url, tabId, frameId, filename);
    let started = false;
    let timer = null;
    const stop = () => { clearTimeout(timer); finish(); };
    const fail = err => {
      stop();
      if (!started) { started = true; reject(err); return; }
      if (load.done || load.failed) return;
      failLoad(load, String(err?.message || err));
    };
    load.abort = () => {
      port.disconnect();
      fail(new Error('aborted'));
    };
    const begin = () => {
      if (started) return;
      started = true;
      keepLoad(load);
      resolve(load);
    };
    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        port.disconnect();
        fail(new Error('the helper took too long'));
      }, 60000);
    };
    resetTimer();
    port.onMessage.addListener(m => {
      if (typeof m?.chunk === 'string') {
        resetTimer();
        addChunk(load, decodeBase64(m.chunk));
        begin();
        return;
      }
      port.disconnect();
      if (!m?.done) return fail(new Error(m?.error || 'the helper failed'));
      // every byte, or none: a PDF missing some shows only blank pages
      if (typeof m.size === 'number' && m.size !== load.size) {
        return fail(new Error(`the helper sent ${load.size} of ${m.size} bytes`));
      }
      load.length = load.size;
      endLoad(load);
      stop();
      begin();
    });
    port.onDisconnect.addListener(p => {
      if (load.done || load.failed) return;
      fail(p.error || new Error('the helper stopped without answering'));
    });
    const utf8 = new TextEncoder().encode(path);
    port.postMessage({ path: btoa(String.fromCharCode(...utf8)) });
  });
}

// Is this the viewer page served for a PDF at this address, in this tab and frame?
export function verify(token, sender) {
  return token === TOKEN && !!loadFor(sender);
}

// "Save" in the viewer: the PDF as the viewer has it (with any annotations the
// reader added), under its name, through the browser's normal download flow.
export async function download({ data, filename }) {
  // only ever a PDF, under a PDF's name
  const head = new Uint8Array(data, 0, Math.min(1024, data.byteLength));
  if (!new TextDecoder('latin1').decode(head).includes('%PDF-')) return;
  filename = String(filename || 'document.pdf').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\p{Zs}/gu, ' ').replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/^[\s.~]+/, '');
  // (downloads.download refuses invisible characters, a leading dot and very long names)
  if (filename.length > 200) filename = filename.slice(0, 196) + '.pdf';
  if (/^pdf$/i.test(filename)) filename = 'document.pdf';
  if (!/\.pdf$/i.test(filename)) filename += '.pdf';
  const blob = new Blob([data], { type: 'application/pdf' });
  const href = URL.createObjectURL(blob);
  try {
    await browser.downloads.download({ url: href, filename: filename || 'document.pdf' });
  } finally {
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  }
}
