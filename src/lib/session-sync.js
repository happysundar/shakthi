const SYNCED_SITES = [
  { domain: 'oreilly.com', names: ['orm-jwt', 'orm-rt', 'groot_sessionid', 'csrftoken'] },
];

function getRemoteSession() {
  try { return require('@electron/remote')?.session ?? null; }
  catch { return null; }
}

function partitionsFor(app, sessionApi) {
  if (!sessionApi?.fromPartition) return [];
  const names = ['persist:shakthi-learning'];
  if (app?.appId) names.unshift(`persist:vault-${app.appId}`);
  const result = [];
  for (const name of names) {
    try {
      const ses = sessionApi.fromPartition(name);
      if (ses?.cookies) result.push(ses);
    } catch {}
  }
  return result;
}

function normalizeCookieForSet(cookie) {
  if (!cookie?.name || typeof cookie.value !== 'string' || !cookie.domain) return null;
  const host = String(cookie.domain).replace(/^\./, '');
  if (!host) return null;
  const path = cookie.path || '/';
  const secure = cookie.secure !== false;
  const entry = {
    url: `${secure ? 'https' : 'http'}://${host}${path}`,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path,
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (cookie.sameSite && cookie.sameSite !== 'unspecified') entry.sameSite = cookie.sameSite;
  if (Number.isFinite(cookie.expirationDate) && cookie.expirationDate > Date.now() / 1000) {
    entry.expirationDate = cookie.expirationDate;
  }
  return entry;
}

async function captureAuthSessions(app, existing = {}, sessionApi = getRemoteSession()) {
  const partitions = partitionsFor(app, sessionApi);
  if (!partitions.length) return existing;
  const out = structuredClone(existing || {});
  const nowSec = Date.now() / 1000;
  for (const { domain, names } of SYNCED_SITES) {
    const found = new Map();
    for (const ses of partitions) {
      let list = [];
      try { list = await ses.cookies.get({ domain }); } catch { continue; }
      for (const c of list) {
        if (!names.includes(c.name) || !c.value) continue;
        if (Number.isFinite(c.expirationDate) && c.expirationDate <= nowSec) continue;
        const prev = found.get(c.name);
        if (!prev || (c.expirationDate || 0) > (prev.expirationDate || 0)) {
          found.set(c.name, {
            name: c.name,
            value: c.value,
            domain: c.domain || '.' + domain,
            path: c.path || '/',
            secure: Boolean(c.secure),
            httpOnly: Boolean(c.httpOnly),
            sameSite: c.sameSite,
            expirationDate: c.expirationDate,
          });
        }
      }
    }
    if (found.has('orm-jwt') || found.has('orm-rt') || found.has('groot_sessionid')) {
      out[domain] = {
        updatedAt: Date.now(),
        cookies: [...found.values()],
      };
    }
  }
  return out;
}

async function restoreAuthSessions(app, synced = {}, sessionApi = getRemoteSession()) {
  if (!synced || typeof synced !== 'object') return 0;
  const partitions = partitionsFor(app, sessionApi);
  if (!partitions.length) return 0;
  const nowSec = Date.now() / 1000;
  let restored = 0;
  for (const { domain, names } of SYNCED_SITES) {
    const record = synced[domain];
    const cookies = Array.isArray(record?.cookies) ? record.cookies : [];
    for (const cookie of cookies) {
      if (!names.includes(cookie?.name)) continue;
      if (Number.isFinite(cookie.expirationDate) && cookie.expirationDate <= nowSec) continue;
      const spec = normalizeCookieForSet(cookie);
      if (!spec) continue;
      for (const ses of partitions) {
        try {
          await ses.cookies.set(spec);
          restored++;
        } catch {}
      }
    }
  }
  return restored;
}

async function syncStoreAuthSessions(plugin, sessionApi = getRemoteSession()) {
  const { app, store } = plugin;
  if (!store?.data) return { restored: 0, saved: false };
  const before = JSON.stringify(store.data.syncedAuthSessions || {});
  const restored = await restoreAuthSessions(app, store.data.syncedAuthSessions, sessionApi);
  const captured = await captureAuthSessions(app, store.data.syncedAuthSessions, sessionApi);
  store.data.syncedAuthSessions = captured;
  const after = JSON.stringify(captured || {});
  let saved = false;
  if (after !== before) {
    await store.save();
    saved = true;
  }
  // Ensure any newly captured cookies from one partition are also in the other partition on this Mac.
  await restoreAuthSessions(app, store.data.syncedAuthSessions, sessionApi);
  return { restored, saved };
}

module.exports = {
  SYNCED_SITES,
  normalizeCookieForSet,
  captureAuthSessions,
  restoreAuthSessions,
  syncStoreAuthSessions,
};
