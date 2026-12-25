// Starts the viewer as soon as its page is there. The page stays open while the
// PDF downloads (pdfnet.js), and ordinary module scripts run only once a page is
// complete: the first page of a large PDF would wait for its last byte. So this
// one is async, at the end of the page, and loads the others in their order.
// viewer.mjs would itself wait for the page to be complete, and is told it is.
Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'interactive' });
try {
  await import('./pdfpage.mjs');
  await import('./pdfjs/build/pdf.mjs');
  await import('./pdfjs/web/viewer.mjs');
} finally {
  delete document.readyState;
}
await import('./pdfjs/pdfFeaturesNotification.mjs');
