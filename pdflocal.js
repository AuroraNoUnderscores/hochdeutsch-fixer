// The page a tab showing a PDF from this computer is sent to (pdfnet.js). No
// extension may read a file by itself, so the reader hands it over: a click on
// its name opens the file dialog, or the file is dropped here. Its bytes go to
// the background, and this page becomes the same viewer as any PDF's.
(() => {
  const $ = id => document.getElementById(id);
  const file = new URLSearchParams(location.search).get('file') || '';
  let name = 'document.pdf';
  try { name = decodeURIComponent(new URL(file).pathname.split('/').pop()) || name; } catch {}
  document.title = name;

  async function open(data, fileName) {
    const html = await browser.runtime.sendMessage({ type: 'pdf-local', data, name: fileName }).catch(() => null);
    return show(html);
  }

  // the file helper (native/), where it is installed: no asking at all. Why
  // it did not open the file is kept, to be shown with the setup text.
  let why = '';
  async function helper() {
    const wait = setTimeout(() => {
      $('opening').textContent = `Opening ${name}…`;
      $('opening').hidden = false;
    }, 250);
    try {
      const r = await browser.runtime.sendMessage({ type: 'pdf-local-native' }).catch(err => ({ error: String(err) }));
      why = r?.error || '';
      return show(r?.html);
    } finally {
      clearTimeout(wait);
      $('opening').hidden = true;
    }
  }
  function setup() {
    $('setup').hidden = false;
    $('why').textContent = why && why !== 'permission' ? `The helper did not open it: ${why}` : '';
    $('why').hidden = !$('why').textContent;
  }

  function show(html) {
    if (!html) return false;
    document.open();
    document.write(html);
    document.close();
    return true;
  }

  async function take(f) {
    if (!f) return;
    const head = new Uint8Array(await f.slice(0, 1024).arrayBuffer());
    if (!new TextDecoder('latin1').decode(head).includes('%PDF-')) { $('error').hidden = false; return; }
    if (!(await open(await f.arrayBuffer(), f.name))) $('error').hidden = false;
  }

  function ask() {
    document.title = name;
    $('opening').hidden = true;
    $('name').textContent = name;
    $('pick').textContent = `Open ${name}`;
    $('ask').hidden = false;
    $('pick').focus();
    $('pick').onclick = () => $('file').click();
    $('file').onchange = () => take($('file').files[0]);
    // Without this step from now on: the optional permission (asked for in the
    // click itself, as Firefox wants), then the helper, if it is installed
    $('helper').onclick = async e => {
      e.preventDefault();
      const granted = await browser.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
      if (granted && await helper()) return;
      if (!granted) why = 'permission';
      setup();
    };
    // the permission given, but the helper did not answer: say so at once
    if (why && why !== 'permission') setup();
    // Back to the PDF, which Firefox then shows itself (pdfnet.js lets it through)
    $('original').onclick = e => { e.preventDefault(); history.back(); };
    const over = on => e => { e.preventDefault(); document.body.classList.toggle('over', on); };
    addEventListener('dragenter', over(true));
    addEventListener('dragover', over(true));
    addEventListener('dragleave', e => { if (!e.relatedTarget) over(false)(e); });
    addEventListener('drop', e => { over(false)(e); take(e.dataTransfer.files[0]); });
  }

  // Opened again: after a change of settings with the bytes still kept; on a
  // reload the file is read anew (it may have changed), and only without the
  // helper the kept bytes do. Switched off meanwhile: back to Firefox's viewer.
  (async () => {
    const kept = await browser.runtime.sendMessage({ type: 'pdf-local' }).catch(() => null);
    if (kept?.off) { history.back(); return true; }
    let same = false;
    try { same = !!sessionStorage.getItem('hdfx-keep'); sessionStorage.removeItem('hdfx-keep'); } catch {}
    if (same && await show(kept)) return true;
    return (await helper()) || show(kept);
  })().then(done => { if (!done) ask(); });
})();
