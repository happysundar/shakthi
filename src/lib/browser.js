const labels = { native: 'Obsidian', shakthi: 'Shakthi' };

function domainOf(url) {
  try {
    const host = new URL(url).hostname;
    for (const domain of ['oreilly.com', 'coursera.org', 'manning.com']) {
      if (host === domain || host.endsWith('.' + domain)) return domain;
    }
    return host.replace(/^www\./, '');
  } catch { return ''; }
}

function browserFor(item, data) {
  if (Object.hasOwn(labels, item.browser)) return item.browser;
  const domain = domainOf(item.startUrl || item.url);
  const choice = data?.browserPreferences?.[domain];
  if (Object.hasOwn(labels, choice)) return choice;
  return domain === 'manning.com' ? 'shakthi' : 'native';
}

function normalizeBookmark(site) {
  const original = site.startUrl || site.url;
  if (!original) return;
  if (site.url !== original && !site.resumeUrl) site.resumeUrl = site.url;
  site.url = site.startUrl = original;
  // Older readers persisted the public O'Reilly redirect, even on a 403.
  if (/^https:\/\/learning\.oreilly\.com\//i.test(original) &&
      /^https:\/\/www\.oreilly\.com\//i.test(site.resumeUrl)) {
    delete site.resumeUrl;
  }
}

module.exports = { labels, domainOf, browserFor, normalizeBookmark };
