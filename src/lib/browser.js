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

function hasValidSyncedSession(domain, data) {
  if (!domain || !data?.syncedAuthSessions) return false;
  const entry = data.syncedAuthSessions[domain];
  if (!Array.isArray(entry?.cookies) || !entry.cookies.length) return false;
  const nowSec = Date.now() / 1000;
  return entry.cookies.some(c =>
    ['orm-jwt', 'orm-rt', 'groot_sessionid'].includes(c?.name) &&
    typeof c.value === 'string' && c.value.length > 0 &&
    (!Number.isFinite(c.expirationDate) || c.expirationDate > nowSec));
}

function browserFor(item, data) {
  if (Object.hasOwn(labels, item.browser)) return item.browser;
  const domain = domainOf(item.startUrl || item.url);
  const choice = data?.browserPreferences?.[domain];
  if (Object.hasOwn(labels, choice)) return choice;
  if (domain === 'manning.com') return 'shakthi';
  if (domain === 'oreilly.com' && hasValidSyncedSession('oreilly.com', data)) return 'shakthi';
  return 'native';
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
