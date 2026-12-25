"""End-to-end checks of the PDF viewer, in a real headless browser with the
extension installed (tools/zen.py; Zen by default, BROWSER=... for another
Firefox build). Serves this folder itself; needs nothing but Python.

    py tools/pdf_check.py

The test PDFs are in dev/pdf/ (made by dev/pdf/make.py).
"""
import functools, glob, gzip, http.server, json, os, re, sys, tempfile, threading, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).parent))
from zen import Zen

READY = ("window.PDFViewerApplication?.pdfViewer?.pagesCount && PDFViewerApplication.pdfViewer.getPageView(0)?.renderingState === 3 "
         "&& [...Array(PDFViewerApplication.pdfViewer.pagesCount).keys()].every(i => [0, 3].includes(PDFViewerApplication.pdfViewer.getPageView(i).renderingState)) ? 'ok' : ''")
STYLE = ("JSON.stringify([...document.querySelectorAll('#toolbarContainer *, #outerContainer > *, body, html')].map(e => {"
         " const c = getComputedStyle(e); return [e.id || e.className || e.tagName, c.color, c.backgroundColor, c.fontFamily, c.fontSize, c.width, c.height, c.display]; }))")
TEXT = "[...document.querySelectorAll('.textLayer:not(.hdfx-find)')].map(t => t.textContent).join(' ')"

failures = []
def check(name, ok, detail=''):
    print(('ok    ' if ok else 'FAIL  ') + name + (f'  ({detail})' if detail and not ok else ''))
    if not ok: failures.append(name)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store'); super().end_headers()
    def log_message(self, *a): pass
    def do_GET(self):
        # ?gzip, ?nolength: a PDF whose length the browser is not told
        name, _, how = self.path.partition('?')
        if how == 'slow': return self.slow(Path(self.translate_path(name)).read_bytes())
        if how not in ('gzip', 'nolength'): return super().do_GET()
        data = Path(self.translate_path(name)).read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', 'application/pdf')
        if how == 'gzip':
            data = gzip.compress(data)
            self.send_header('Content-Encoding', 'gzip')
            self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def slow(self, data):
        # ?slow: the PDF grown by 8 MB, its table of contents (xref) after them,
        # downloading for 16 s; parts of it at once
        old = data.rindex(b'startxref')
        prev = int(data[old + 9:].split()[0])
        trailer = data[data.rindex(b'trailer'):old]
        root, size = re.search(rb'/Root\s+\d+ \d+ R', trailer)[0], re.search(rb'/Size\s+\d+', trailer)[0]
        data += b'\n' + b'%' + b'x' * (8 << 20) + b'\n'
        at = len(data)
        data += b'xref\n0 1\n0000000000 65535 f \ntrailer\n<<' + root + size + b'/Prev %d>>\nstartxref\n%d\n%%%%EOF\n' % (prev, at)
        part = re.match(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
        self.send_response(206 if part else 200)
        self.send_header('Content-Type', 'application/pdf')
        self.send_header('Accept-Ranges', 'bytes')
        total = len(data)
        if part:
            data = data[int(part[1]):int(part[2]) + 1]
            self.send_header('Content-Range', f'bytes {part[1]}-{part[2]}/{total}')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        for i in range(0, len(data), 1 << 18):
            self.wfile.write(data[i:i + (1 << 18)])
            if not part: time.sleep(0.5)


def main():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/dev/pdf/'
    tmp = tempfile.mkdtemp(prefix='hdfx-pdf-')

    # 1. With nothing to convert, the extension's viewer is the browser's, pixel for pixel.
    shots, styles = {}, {}
    for label, ext in [('builtin', []), ('extension', [str(ROOT)])]:
        z = Zen(extensions=ext)
        try:
            z.nav(base + 'english.pdf'); z.wait(READY, 40); time.sleep(3)
            # the browser's announcement of new features, shown once per profile
            z.js("document.getElementById('pdfFeaturesNotification')?.remove(), dispatchEvent(new Event('resize')), 1"); time.sleep(1)
            shots[label] = open(z.shot(os.path.join(tmp, label + '.png')), 'rb').read()
            styles[label] = json.loads(z.js(STYLE))
            if label == 'extension':
                check('viewer page is the extension\'s', z.js('document.contentType') == 'text/html')
                check('title as the browser sets it', z.js('document.title') == 'english.pdf')
        finally: z.close()
    check('looks exactly like the built-in viewer', shots['builtin'] == shots['extension'], 'screenshots differ')
    check('same computed styles as the built-in viewer', styles['builtin'] == styles['extension'],
          f"{sum(a != b for a, b in zip(styles['builtin'], styles['extension']))} rows differ")

    dl = os.path.join(tmp, 'downloads'); os.makedirs(dl)
    z = Zen(extensions=[str(ROOT)], prefs={'browser.download.dir': dl, 'browser.download.folderList': 2, 'browser.download.useDownloadDir': True,
                                          'browser.download.start_downloads_in_tmp_dir': False, 'browser.download.always_ask_before_handling_new_types': False})
    try:
        # 2. Converted, on screen and in the text layer.
        z.nav(base + 'swiss-arial.pdf'); z.wait(READY, 40); time.sleep(4)
        text = z.js(TEXT)
        for word in ['Fahranfänger', 'Führerschein', 'verbindliches Angebot', 'Bürgersteig', 'Straßenverkehrsamts', 'Sie kann innerhalb', 'Buße von 40 Franken', 'Große Teile']:
            check(f'text layer reads "{word}"', word in text)
        check('no Swiss words left in the text layer', not any(w in text for w in ['Neulenker', 'Trottoir', 'Offerte', 'Velo ']))
        check('no errors in the viewer', not [l for l in z.logs() if 'rror' in (l or '')])
        for how in ['gzip', 'nolength']:
            z.nav(base + 'swiss-arial.pdf?' + how); z.wait(READY, 20); time.sleep(2)
            check(f'opens without a known length ({how})', 'Fahranfänger' in z.js(TEXT))
        # a large PDF opens, converted, long before it is downloaded
        start = time.time()
        z.nav(base + 'swiss-arial.pdf?slow', wait='none')
        z.wait(f"location.search === '?slow' && {TEXT}.includes('Fahranfänger') ? 'ok' : ''", 30, 0.1)
        took = time.time() - start
        check('opens before the download is over', took < 8, f'{took:.1f} s')
        # LaTeX's old encoding draws "ü" as "¨" over "u": read as written, converted, nothing in the way
        z.nav(base + 'latex.pdf'); z.wait(READY, 40); time.sleep(4)
        text = z.js(TEXT)
        for word in ['Die für die', 'Flüssigkeit', 'Dewargefäß', 'verschließbaren', 'Größe der Zelle', 'Fahrrad steht auf dem']:
            check(f'LaTeX: text layer reads "{word}"', word in text)
        check('LaTeX: no accents on their own left', '¨' not in text)
        # Computer Modern: the accent placed over its letter, taking no room
        z.nav(base + 'latex-cm.pdf'); z.wait(READY, 40); time.sleep(4)
        text = z.js(TEXT)
        for word in ['zugehörigen Messgrößen (z.', 'die beiden Größen nicht']:
            check(f'LaTeX (Computer Modern): text layer reads "{word}"', word in text)
        # small print: letter-spaced (pdf.js reads "V e l o"), footnotes, tiny text, a table, a margin note
        for f in ['spaced.pdf', 'smallprint.pdf', 'words.pdf']:
            z.nav(base + f); z.wait(READY, 40); time.sleep(4)
            text = z.js(TEXT).replace(' ', '')
            check(f'{f}: no Velo, Spital, Offerte left', not any(w in text for w in ['Velo', 'Spital', 'Offerte', 'Trottoir']), text[:200])

        # 3. Find: every page searchable, converted, and a match carries over when pdf.js draws its page.
        z.nav(base + 'long.pdf'); z.wait(READY, 40)
        PAGES = "String([...document.querySelectorAll('.page')].filter(p => p.querySelector('.textLayer')?.textContent).length)"
        z.wait(f"{PAGES} === '30' ? 'ok' : ''", 40); time.sleep(1)
        pages = z.js(PAGES)
        check('all 30 pages searchable', pages == '30', pages)
        check('finds converted words on a page not yet drawn', z.js("String(window.find('Fahrrad25', false, false, true))") == 'true')
        check('the Swiss original is not found', z.js("String(window.find('Velo25', false, false, true))") == 'false')
        z.js("window.find('Fahrrad25', false, false, true), getSelection().anchorNode.parentElement.scrollIntoView({ block: 'center' }), 1")
        z.wait("document.querySelector('.page[data-page-number=\"25\"] .textLayer:not(.hdfx-find)')?.childNodes.length ? 'y' : ''", 20); time.sleep(1.5)
        check('match selected again in pdf.js\'s own layer', z.js("String(getSelection().toString() === 'Fahrrad25' && !getSelection().anchorNode.parentElement.closest('.hdfx-find'))") == 'true')
        check('no page has two text layers', z.js("String([...document.querySelectorAll('.page')].some(p => p.querySelectorAll('.textLayer').length > 1))") == 'false')

        # 4. PDFs inside pages: iframe, embed, object.
        z.nav(base + 'embed.html'); time.sleep(10)
        frames = z.cmd('browsingContext.getTree', {'root': z.ctx})['contexts'][0].get('children', [])
        got = [z.cmd('script.evaluate', {'expression': "document.contentType + '|' + (document.querySelector('.textLayer')?.textContent || '')",
                                          'target': {'context': f['context']}, 'awaitPromise': False})['result'].get('value', '') for f in frames]
        check('iframe, embed and object PDFs converted', len(got) == 3 and all(g.startswith('text/html|') and 'Fahranfänger' in g for g in got), str([g[:40] for g in got]))

        # 5. Saving gives the original file.
        z.nav(base + 'swiss-arial.pdf'); z.wait(READY, 40); time.sleep(2)
        z.js("document.getElementById('downloadButton').click(), 1")
        for _ in range(30):
            files = glob.glob(dl + '/*')
            if files and not any(f.endswith('.part') for f in files): break
            time.sleep(0.5)
        saved = glob.glob(dl + '/*')
        check('save gives the original PDF', len(saved) == 1 and open(saved[0], 'rb').read() == (ROOT / 'dev/pdf/swiss-arial.pdf').read_bytes(), str(saved))

        # The model answers: without it the rules' text stands, and nothing else would show it is gone
        z.nav('moz-extension://0d0d0d0d-0000-4000-8000-000000000001/popup.html')
        got = z.js("browser.runtime.sendMessage({ type: 'rank', jobs: [{ type: 'eszett', text: 'Die Strasse ist gross und nass.', offsets: [8, 19, 28], spans: [] }] })"
                   ".then(r => String(r?.[0]?.ss?.map(p => p > 0.5)))")
        check('the model decides ss or ß', got == 'true,true,false', got)

        # 6. A page cannot pass itself off as the viewer.
        z.nav(base + 'fake.html'); time.sleep(3)
        check('a page posing as the viewer gets no answers', z.js("document.title") == 'no answer')
    finally:
        z.close()
        server.shutdown()
    print(f'\n{len(failures)} failed' if failures else '\nall passed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
