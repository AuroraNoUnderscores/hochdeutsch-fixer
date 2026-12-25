// Holds the baby LLM for the whole browser session and answers ranking requests
// from content scripts, one at a time. Decisions are cached; context-free ones
// (a word's ß spelling) by word, so a page full of "Strasse" costs one call.
import { MODEL } from './llm.js';
import { load, score, eszett } from './llmclient.js';
import { download as pdfDownload, verify as pdfVerify, local as pdfLocal, localNative as pdfLocalNative, waitForNativeIdle } from './pdfnet.js';

const state = { status: 'idle', progress: 0, decided: 0, error: null, model: MODEL };
const cache = globalThis.HD_CACHE ? new globalThis.HD_CACHE.S3FIFOCache(24000) : new Map();
const log = [];   // what the model recently did, for the popup

function note(entry) {
  log.unshift(entry);
  log.length = Math.min(log.length, 20);
}
let started = null;
const rankQueue = [];
let rankRunning = false;
let rankSeq = 0;

// Per-tab generation counter so queued LLM jobs from a closed or reloaded tab
// (especially a long PDF) are dropped immediately instead of choking the
// background thread for newly opened tabs or local PDF helper reads.
const tabEpoch = new Map();
const bumpTab = id => { if (id != null) tabEpoch.set(id, (tabEpoch.get(id) || 0) + 1); };
browser.tabs?.onRemoved?.addListener(id => { bumpTab(id); tabCounts.delete(id); });
browser.tabs?.onUpdated?.addListener((id, info) => { if (info.status === 'loading') { bumpTab(id); tabCounts.delete(id); } });

const yieldTick = () => new Promise(r => setTimeout(r, 0));

function ensure() {
  started ??= (async () => {
    state.status = 'loading';
    state.progress = 0;
    try {
      await load(p => {
        if (p.status === 'progress' && /\.onnx/.test(p.file || '')) state.progress = Math.round(p.progress || 0);
      });
      state.status = 'ready';
      state.progress = 100;
    } catch (e) {
      state.status = 'error';
      state.error = String(e?.message || e);
      started = null;
      throw e;
    }
  })();
  return started;
}

const isStaleTask = t => t.tabId != null && (tabEpoch.get(t.tabId) || 0) !== t.epoch;

// Pick the next queued task: highest priority first; among foreground tasks
// (priority > 0), newest first (LIFO) so jumping to a later chapter wins over
// pages the reader scrolled past; among background tasks, oldest first.
function nextRankTask() {
  for (let i = rankQueue.length - 1; i >= 0; i--) {
    if (isStaleTask(rankQueue[i])) rankQueue.splice(i, 1)[0].resolve(null);
  }
  if (!rankQueue.length) return null;
  let best = 0;
  for (let i = 1; i < rankQueue.length; i++) {
    const a = rankQueue[i], b = rankQueue[best];
    if (a.priority !== b.priority) { if (a.priority > b.priority) best = i; }
    else if (a.priority > 0 ? a.seq > b.seq : a.seq < b.seq) best = i;
  }
  return rankQueue.splice(best, 1)[0];
}

function promoteRank(tabId, page) {
  if (tabId == null || page == null) return;
  for (const t of rankQueue) {
    if (t.tabId === tabId && t.page === page && t.priority < 1) {
      t.priority = 1;
      t.seq = ++rankSeq;
    }
  }
}

const keyOf = j => (j.type === 'eszett' ? JSON.stringify(['eszett', j.text, j.offsets, j.spans])
  : j.cf && j.key ? j.key : JSON.stringify([j.texts, j.def, j.conf]));

async function runRankJob(j, general) {
  const key = keyOf(j);
  if (j.type === 'eszett') {                        // ss/ß for a whole text, one pass
    if (cache.has(key)) return cache.get(key);
    const r = await eszett(j.text, j.offsets, j.spans);
    state.decided += j.offsets.length;
    cache.set(key, r);
    return r;
  }
  if (!general) return null;
  if (cache.has(key)) return cache.get(key);
  const scores = await score(j.texts);
  let best = scores.indexOf(Math.max(...scores));
  // Only overrule the rules when clearly better; a near-tie keeps their
  // default, which is what stops confident-sounding nonsense.
  const def = j.def ?? 0;
  const margin = scores[best] - scores[def];
  const shy = best !== def && margin < (j.conf ?? 0);
  if (shy) best = def;
  if (j.opts && (best !== def || shy)) note({
    from: j.opts[def], to: j.opts[shy ? scores.indexOf(Math.max(...scores)) : best],
    margin: +margin.toFixed(1), kept: shy,
  });
  cache.set(key, best);
  if (!globalThis.HD_CACHE && cache.size > 20000) cache.delete(cache.keys().next().value);
  state.decided++;
  return best;
}

async function pumpRankQueue() {
  if (rankRunning) return;
  rankRunning = true;
  try {
    let task;
    while ((task = nextRankTask())) {
      try {
        let preempted = false;
        while (task.at < task.jobs.length) {
          if (isStaleTask(task)) { task.resolve(null); preempted = true; break; }
          await waitForNativeIdle();
          if (isStaleTask(task)) { task.resolve(null); preempted = true; break; }
          if (task.priority === 0 && rankQueue.some(t => t.priority > 0 && !isStaleTask(t))) {
            rankQueue.push(task);
            preempted = true;
            break;
          }
          task.picks.push(await runRankJob(task.jobs[task.at++], task.general));
          await yieldTick();
        }
        if (!preempted) task.resolve(task.picks);
      } catch (e) {
        console.error('[Hochdeutsch-Fixer]', e);
        task.resolve(null);
      }
    }
  } finally {
    rankRunning = false;
    if (rankQueue.length) pumpRankQueue();
  }
}

async function rank(jobs, sender, { priority = 1, page = null } = {}) {
  const { llm = true } = await browser.storage.local.get('llm');
  if (!llm) return null;
  // all answered before (a page opened again): no waiting behind other pages
  const keys = jobs.map(keyOf);
  if (keys.every(k => cache.has(k))) return keys.map(k => cache.get(k));
  const tabId = sender?.tab?.id;
  const epoch = tabId != null ? (tabEpoch.get(tabId) || 0) : null;
  // The general model downloads; if it cannot (offline, blocked), the bundled
  // eszett model still decides ss/ß and names, and the rules' defaults stand.
  let general = true;
  if (jobs.some(j => j.type !== 'eszett')) general = await Promise.race([
    ensure().then(() => true, () => false),
    new Promise(r => setTimeout(r, 3000, false)),   // a download that hangs: go on without it
  ]);
  return new Promise(resolve => {
    rankQueue.push({ jobs, priority, page, tabId, epoch, seq: ++rankSeq, general, at: 0, picks: [], resolve });
    pumpRankQueue();
  });
}

// What each frame of each tab has changed. The popup talks only to the top
// frame, but the work often happens in an iframe (an artifact, an embedded
// reader), so the totals are collected here.
const tabCounts = new Map(); // tabId -> { href, frames: Map(frameId -> {count, meta}) }

function noteCount(sender, msg) {
  const id = sender.tab?.id;
  if (id == null) return;
  let entry = tabCounts.get(id);
  if (!entry) {
    entry = { frames: new Map() };
    tabCounts.set(id, entry);
  }
  entry.frames.set(sender.frameId ?? 0, { count: msg.count, meta: msg.meta, changes: msg.changes || [], names: msg.names || [] });
}

function tabTotal(id) {
  const entry = tabCounts.get(id);
  if (!entry) return null;
  let count = 0, meta = false, frames = 0;
  const changes = new Map(), names = new Map();
  for (const [frameId, f] of entry.frames) {
    count += f.count;
    if (f.count) frames++;
    if (frameId === 0) meta = f.meta;
    for (const [from, to, n] of f.changes) changes.set(from + '\0' + to, (changes.get(from + '\0' + to) || 0) + n);
    for (const [word, n] of f.names) names.set(word, (names.get(word) || 0) + n);
  }
  const sorted = m => [...m].sort((p, q) => q[1] - p[1]);
  return {
    count, frames, meta,
    changes: sorted(changes).map(([k, n]) => [...k.split('\0'), n]),
    names: sorted(names),
  };
}

browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'count') { noteCount(sender, msg); return; }
  if (msg?.type === 'tab-count') return Promise.resolve(tabTotal(msg.tabId));
  if (msg?.type === 'rank') return rank(msg.jobs, sender, { priority: msg.priority ?? 1, page: msg.page ?? null });
  if (msg?.type === 'rank-promote') { promoteRank(sender.tab?.id, msg.page); return Promise.resolve(true); }
  if (msg?.type === 'llm-status') return Promise.resolve({ ...state, cache: cache.stats?.() || null, log: log.slice(0, 5) });
  if (msg?.type === 'llm-load') { ensure().catch(() => {}); return Promise.resolve(true); }
  if (msg?.type === 'pdf-verify') return Promise.resolve(pdfVerify(msg.token, sender));
  if (msg?.type === 'pdf-download') return pdfVerify(msg.token, sender) ? pdfDownload(msg) : Promise.resolve();
  if (msg?.type === 'pdf-browser-info') return pdfBrowserInfo();
  if (msg?.type === 'pdf-local') { bumpTab(sender.tab?.id); return pdfLocal(msg, sender); }
  if (msg?.type === 'pdf-local-native') { bumpTab(sender.tab?.id); return pdfLocalNative(sender); }
  if (msg?.type === 'top-host') {
    try { return Promise.resolve(new URL(sender.tab?.url || '').hostname || null); } catch { return Promise.resolve(null); }
  }
});

browser.commands?.onCommand?.addListener(async cmd => {
  if (cmd === 'toggle-highlight') {
    const { highlight = false } = await browser.storage.local.get('highlight');
    await browser.storage.local.set({ highlight: !highlight });
    return;
  }
  if (cmd === 'toggle-site') {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    let h = null;
    try { h = new URL(tab?.url || '').hostname || null; } catch {}
    if (!h) return;
    const { disabledSites = [] } = await browser.storage.local.get('disabledSites');
    const next = disabledSites.includes(h) ? disabledSites.filter(x => x !== h) : [...disabledSites, h];
    await browser.storage.local.set({ disabledSites: next });
  }
});

// What the browser's own viewer is told about the browser (PdfStreamConverter's
// getBrowserPrefs); the limits are the browser's defaults.
let browserInfo = null;
function pdfBrowserInfo() {
  browserInfo ??= (async () => {
    const [b, p] = await Promise.all([browser.runtime.getBrowserInfo(), browser.runtime.getPlatformInfo()]);
    return {
      version: b.version,
      os: p.os === 'win' ? 'WINNT' : p.os === 'mac' ? 'Darwin' : 'Linux',
      locale: browser.i18n.getUILanguage(),
      allowedGlobalEvents: ['documentloaded', 'pagesloaded', 'layersloaded', 'outlineloaded'],
      canvasMaxAreaInBytes: 2147483647,
      maxCanvasDim: 65535,
    };
  })();
  return browserInfo;
}
