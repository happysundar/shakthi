const { getVivaldiUserAgent } = require('./vivaldi-cookies');

function configureReader(wv, deps) {
  wv.setAttribute('partition', 'persist:shakthi-learning');
  wv.setAttribute('webpreferences',
    'contextIsolation=yes,sandbox=yes,nodeIntegration=no,autoplayPolicy=document-user-activation-required');
  const vivaldi = getVivaldiUserAgent(deps);
  if (vivaldi) {
    wv.setAttribute('useragent', vivaldi);
    return;
  }
  const ua = wv.ownerDocument.defaultView?.navigator.userAgent;
  const chromium = ua?.match(/Chrome\/[\d.]+/)?.[0] || (process.versions.chrome && 'Chrome/' + process.versions.chrome);
  if (chromium) wv.setAttribute('useragent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ' + chromium + ' Safari/537.36');
}

// Executed in the reader. A branded error page can have HTTP status 200.
function readerError() {
  const denied = /^(?:we were not able to find the page|access denied|request blocked|forbidden|page not found|403 forbidden|404 not found|you don.t have permission to access)\b/i;
  return [document.title, document.querySelector?.('h1')?.textContent,
    document.body?.textContent?.slice(0, 150)].some(text => denied.test(text?.trim()));
}

module.exports = { configureReader, readerError };
