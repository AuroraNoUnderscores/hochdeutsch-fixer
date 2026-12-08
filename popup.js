const $ = id => document.getElementById(id);
let host = null;

async function refresh() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  let page = null;
  try { page = await browser.tabs.sendMessage(tab.id, 'hd-status'); } catch {}
  let llm = null, tab_ = null;
  try { llm = await browser.runtime.sendMessage({ type: 'llm-status' }); } catch {}
  try { tab_ = await browser.runtime.sendMessage({ type: 'tab-count', tabId: tab.id }); } catch {}
  const s = await browser.storage.local.get(['enabled', 'disabledSites', 'mode', 'llm', 'highlight', 'pdf', 'nativePdfs']);

  $('enabled').checked = s.enabled !== false;
  $('mode').value = s.mode || 'hamburg';
  $('llm').checked = s.llm !== false;
  $('highlight').checked = !!s.highlight;
  $('pdf').checked = s.pdf !== false;
  showChanges(tab_);
  // Chromium: a PDF this extension shows can be left to Chrome's own viewer instead,
  // and the PDFs left to it so far can be taken back
  $('native').hidden = !page?.native;
  $('native-reset').hidden = !s.nativePdfs?.length;

  if (page) {
    host = page.host;
    $('site-label').textContent = host;
    $('site').checked = !(s.disabledSites || []).includes(host);
    const n = tab_ ? tab_.count : page.count;
    const inFrames = tab_ && tab_.frames > 1 ? ` in ${tab_.frames} frames` : '';
    $('count').textContent = !page.active ? 'Off on this page'
      : page.meta ? 'Page is about language — left as is'
      : `${n} replacement${n === 1 ? '' : 's'} on this page${inFrames}`;
  } else {
    $('site-row').hidden = true;
    // Chromium only (its popup has the button): this extension runs on PDFs from
    // this computer once its "Allow access to file URLs" switch is on, which only
    // the reader may turn on. Without it, a file:// tab tells the popup nothing.
    const files = $('file-access');
    if (files && s.enabled !== false && s.pdf !== false) {
      files.hidden = await chrome.extension.isAllowedFileSchemeAccess().catch(() => true);
      files.onclick = () => browser.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    }
    $('count').textContent = tab_ && tab_.count
      ? `${tab_.count} replacement${tab_.count === 1 ? '' : 's'} in this tab`
      : 'Not available on this page.';
  }

  const bar = $('bar');
  bar.hidden = true;
  if (s.llm === false) $('llm-status').textContent = 'Model off — rules only.';
  else if (!llm || llm.status === 'idle') $('llm-status').textContent = 'Model loads when a page needs it.';
  else if (llm.status === 'loading') {
    $('llm-status').textContent = `Downloading model… ${llm.progress}%`;
    bar.hidden = false;
    bar.firstElementChild.style.width = `${llm.progress}%`;
  } else if (llm.status === 'error') $('llm-status').textContent = `Model error: ${llm.error}`;
  else $('llm-status').textContent = `Model ready — ${llm.decided} decision${llm.decided === 1 ? '' : 's'} made.`;

  // What the model recently did, so its calls can be checked rather than guessed at.
  $('log').replaceChildren(...(llm?.log || []).map(d => {
    const row = document.createElement('div');
    if (d.kept) row.className = 'kept';
    row.append(d.kept ? 'kept ' : '', Object.assign(document.createElement('b'), { textContent: d.kept ? d.from : d.to }));
    row.append(d.kept ? ` over ${d.to} (${d.margin})` : ` for ${d.from} (${d.margin})`);
    return row;
  }));
}

// Every word changed on the page (all frames), and the words the model kept
// because they are part of a name. Rebuilt only when it differs, so the list
// keeps its scroll position between refreshes.
let shownChanges = '';
function showChanges(total) {
  const box = $('changes');
  if (box.hidden) return;
  const changes = total?.changes || [], names = total?.names || [];
  const sig = JSON.stringify([changes, names]);
  if (sig === shownChanges) return;
  shownChanges = sig;
  const row = (words, n) => {
    const div = document.createElement('div');
    const w = document.createElement('span');
    w.className = 'words';
    w.append(...words);
    w.title = w.textContent;
    div.append(w, Object.assign(document.createElement('span'), { className: 'n', textContent: n > 1 ? `×${n}` : '' }));
    return div;
  };
  const items = [];
  if (!changes.length && !names.length)
    items.push(Object.assign(document.createElement('div'), { className: 'empty', textContent: 'Nothing changed on this page.' }));
  if (changes.length) {
    items.push(Object.assign(document.createElement('h4'), { textContent: 'Changed' }));
    for (const [from, to, n] of changes)
      items.push(row([Object.assign(document.createElement('s'), { textContent: from || '∅' }), ' → ',
                      Object.assign(document.createElement('b'), { textContent: to || '∅' })], n));
  }
  if (names.length) {
    items.push(Object.assign(document.createElement('h4'), { textContent: 'Kept as names' }));
    for (const [word, n] of names) items.push(row([word], n));
  }
  box.replaceChildren(...items);
}

const later = () => setTimeout(refresh, 150);

$('show-changes').onclick = e => {
  const open = $('changes').hidden;
  $('changes').hidden = !open;
  e.target.setAttribute('aria-pressed', open);
  e.target.textContent = open ? 'Hide changed words' : 'Show changed words';
  shownChanges = '';
  refresh();
};
// ---------- report a mistake ----------
// Mistakes go to issues on the Firefox repo, filed from an issue form
// (.github/ISSUE_TEMPLATE/mistake-report.yml) so each one carries the same
// labelled fields; tools/reports_export.py reads them back out. Nothing is sent
// from here: the form opens in a tab prefilled, and the reader reviews it and
// submits it. A change reported as wrong is also put back at that place, here
// and for good (engine.js, rejection): the place is kept in storage.
const ISSUES = 'https://github.com/AuroraNoUnderscores/hochdeutsch-fixer/issues/new';
const KIND = { missed: 'Missed: left unchanged', wrong: 'Wrong: changed, but should stay' };
let sel = null;

const picked = () => sel?.wrong?.[+$('r-pick').value || 0];

function showKind() {
  const wrong = $('k-wrong').checked;
  $('r-pick-row').hidden = !wrong || (sel?.wrong?.length || 0) < 2;
  $('r-change').hidden = !wrong;
  $('r-word-row').hidden = wrong;
  $('r-expected-row').hidden = wrong;
  $('r-send').textContent = wrong ? 'Put it back, then review on GitHub…' : 'Review on GitHub…';
  const c = picked();
  $('r-change').replaceChildren(...(c
    ? [Object.assign(document.createElement('s'), { textContent: c.to }), ' → ', Object.assign(document.createElement('b'), { textContent: c.from })]
    : ['Select the changed word on the page first.']));
}

$('show-report').onclick = async e => {
  const open = $('report').hidden;
  $('report').hidden = !open;
  e.target.setAttribute('aria-pressed', open);
  if (!open) return;
  // The selection on the page, from whichever frame has it (web page or PDF). A
  // popup does not clear it: selecting the word first, then opening the popup, is the way in.
  sel = null;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    sel = await browser.tabs.sendMessage(tab.id, 'hd-selection');
  } catch {}
  $('r-word').value = sel?.word || '';
  $('r-page').dataset.page = sel?.page || '';
  $('r-page').dataset.context = sel?.context || '';
  $('r-page').dataset.lang = sel?.lang || '';
  $('r-page').disabled = !sel?.page;
  $('r-page').checked = !!sel?.page;
  const picks = sel?.wrong || [];
  $('r-pick').replaceChildren(...picks.map((c, i) => Object.assign(document.createElement('option'), {
    value: i, textContent: `${c.to} ← ${c.from}${c.page ? ` (page ${c.page})` : ''}: …${c.before.slice(-18)}`,
  })));
  $('k-wrong').checked = picks.length > 0;
  $('k-missed').checked = !picks.length;
  $('report-hint').textContent = !sel ? 'Select the word on the page first, or type it here.'
    : picks.length ? 'You selected a word the extension changed.' : 'Taken from your selection on the page.';
  showKind();
};
for (const id of ['k-wrong', 'k-missed', 'r-pick']) $(id).onchange = showKind;

$('r-send').onclick = async () => {
  const wrong = $('k-wrong').checked;
  const c = wrong ? picked() : null;
  if (wrong && !c) return;
  const word = wrong ? c.from : $('r-word').value.trim();
  if (!word) return $('r-word').focus();
  const { page, context, lang } = $('r-page').dataset;
  const s = await browser.storage.local.get(['mode', 'llm', 'rejects']);
  // Put the change back first, and wait for it: opening the form closes this popup.
  if (wrong) {
    const mine = { from: c.from, before: c.before, after: c.after, to: c.to, host };
    const same = r => r.from === mine.from && r.before === mine.before && r.after === mine.after && (r.host || null) === (mine.host || null);
    await browser.storage.local.set({ rejects: [...(s.rejects || []).filter(r => !same(r)), mine].slice(-500) });
  }
  const version = browser.runtime.getManifest?.().version ?? globalThis.chrome?.runtime?.getManifest?.().version ?? '';
  const info = [`Hochdeutsch-Fixer ${version}`.trim(), s.mode || 'hamburg',
                s.llm === false ? 'rules only' : 'with model', lang && `page language: ${lang}`, sel?.pdf && 'PDF',
                navigator.userAgent.match(/(Firefox|Edg|Chrome)\/[\d.]+/)?.[0]].filter(Boolean).join(' · ');
  const q = new URLSearchParams({
    template: 'mistake-report.yml', title: wrong ? `Wrong: ${c.to} → ${c.from}`.slice(0, 90) : `Missed: ${word.slice(0, 80)}`,
    kind: KIND[wrong ? 'wrong' : 'missed'], word,
    changed: wrong ? c.to : '', expected: wrong ? '' : $('r-expected').value.trim(),
    why: wrong ? c.note || '' : '',
    context: wrong ? c.before + c.from + c.after : context || word, note: $('r-note').value.trim(),
    page: $('r-page').checked ? page : '', info,
  });
  for (const [k, v] of [...q]) if (!v) q.delete(k);
  browser.tabs.create({ url: `${ISSUES}?${q}` });
};

$('native').onclick = async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  try { await browser.tabs.sendMessage(tab.id, 'hd-native'); } catch {}
  window.close();
};
$('native-reset').onclick = async () => {
  try { await browser.runtime.sendMessage({ type: 'pdf-native-reset' }); } catch {}
  later();
};
$('highlight').onchange = e => browser.storage.local.set({ highlight: e.target.checked }).then(later);
$('pdf').onchange = e => browser.storage.local.set({ pdf: e.target.checked });

$('enabled').onchange = e => browser.storage.local.set({ enabled: e.target.checked }).then(later);
$('mode').onchange = e => browser.storage.local.set({ mode: e.target.value }).then(later);
$('llm').onchange = async e => {
  await browser.storage.local.set({ llm: e.target.checked });
  if (e.target.checked) browser.runtime.sendMessage({ type: 'llm-load' }).catch(() => {});
  later();
};
$('site').onchange = async e => {
  const { disabledSites = [] } = await browser.storage.local.get('disabledSites');
  const sites = disabledSites.filter(h => h !== host);
  if (!e.target.checked) sites.push(host);
  await browser.storage.local.set({ disabledSites: sites });
  later();
};

refresh();
setInterval(refresh, 1000);
