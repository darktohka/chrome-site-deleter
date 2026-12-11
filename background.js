'use strict';

/**
 * Background service worker.
 */

const SITE_DATA_TYPES = [
  'cache',
  'cacheStorage',
  'cookies',
  'fileSystems',
  'indexedDB',
  'localStorage',
  'serviceWorkers',
  'webSQL',
];

const GLOBAL_DATA_TYPES = ['downloads', 'history', 'formData', 'passwords'];
const ALL_DATA_TYPES = [...SITE_DATA_TYPES, ...GLOBAL_DATA_TYPES];

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;

  if (message.type === 'getOrigins') {
    collectOrigins()
      .then((origins) => sendResponse({ ok: true, origins }))
      .catch((error) => sendResponse({ ok: false, error: errorMessage(error) }));
    return true;
  }

  if (message.type === 'clear') {
    clearData(message.payload)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: errorMessage(error) }));
    return true;
  }

  return undefined;
});

/**
 * Build the list of origins that may hold data.
 *
 * Chrome does not expose an "enumerate every origin with storage" API, so we
 * combine the two sources that are available to extensions:
 *   - the cookie store (covers origins that were never visited in this profile)
 *   - browsing history (gives real schemes and sites that only keep storage)
 *
 * Origins are deduplicated and sorted. Hosts that already appear in history
 * are not duplicated from the cookie store.
 */
async function collectOrigins() {
  const byOrigin = new Map();
  const historyHosts = new Set();

  const add = (url, source) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

    let entry = byOrigin.get(parsed.origin);
    if (!entry) {
      entry = { origin: parsed.origin, sources: new Set() };
      byOrigin.set(parsed.origin, entry);
    }
    entry.sources.add(source);
  };

  // Browsing history: real schemes plus origins that only keep local storage.
  try {
    const items = await chrome.history.search({
      text: '',
      startTime: 0,
      maxResults: 20000,
    });
    for (const item of items) {
      if (!item.url) continue;
      add(item.url, 'history');
      try {
        historyHosts.add(new URL(item.url).hostname);
      } catch {
        /* ignore malformed entries */
      }
    }
  } catch (error) {
    console.warn('Could not read history:', error);
  }

  // Cookies: covers sites that were never visited in this profile.
  try {
    const cookies = await chrome.cookies.getAll({});
    const cookieHosts = new Set();
    for (const cookie of cookies) {
      if (!cookie.domain) continue;
      const host = cookie.domain.replace(/^\./, '');
      if (host) cookieHosts.add(host);
    }
    for (const host of cookieHosts) {
      if (historyHosts.has(host)) continue;
      add(`https://${host}`, 'cookies');
    }
  } catch (error) {
    console.warn('Could not read cookies:', error);
  }

  return [...byOrigin.values()]
    .map((entry) => ({
      origin: entry.origin,
      sources: [...entry.sources].sort(),
    }))
    .sort((a, b) => a.origin.localeCompare(b.origin));
}

/**
 * Clear the requested data.
 *
 * @param {{mode: 'selected'|'all', origins?: string[], excluded?: string[],
 *          dataTypes: Record<string, boolean>}} payload
 */
async function clearData(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Missing clear options.');
  }

  const requested = payload.dataTypes || {};
  const dataToRemove = {};
  for (const type of ALL_DATA_TYPES) {
    if (requested[type]) dataToRemove[type] = true;
  }
  if (Object.keys(dataToRemove).length === 0) {
    throw new Error('Select at least one data type.');
  }

  // Chrome refuses a single call that mixes origin filtering with data types
  // that cannot be scoped (history, downloads, form data, passwords). Split the
  // request into the two groups so exclusions work for site data.
  const siteDataToRemove = {};
  const globalDataToRemove = {};
  for (const type of Object.keys(dataToRemove)) {
    if (SITE_DATA_TYPES.includes(type)) siteDataToRemove[type] = true;
    else globalDataToRemove[type] = true;
  }

  const mode = payload.mode === 'all' ? 'all' : 'selected';
  const excluded = normalizeOrigins(payload.excluded);
  const origins = normalizeOrigins(payload.origins);

  if (mode === 'all') {
    // Normal websites only. Protected web apps (installed PWAs) are left alone.
    const originTypes = { unprotectedWeb: true };

    if (Object.keys(siteDataToRemove).length > 0) {
      const options = { since: 0, originTypes };
      if (excluded.length > 0) options.excludeOrigins = excluded;
      await chrome.browsingData.remove(options, siteDataToRemove);
    }

    if (Object.keys(globalDataToRemove).length > 0) {
      await chrome.browsingData.remove({ since: 0, originTypes }, globalDataToRemove);
    }
  } else {
    if (origins.length === 0) throw new Error('Select at least one site.');

    if (Object.keys(siteDataToRemove).length > 0) {
      await chrome.browsingData.remove({ since: 0, origins }, siteDataToRemove);
    }

    // Global types are intentionally ignored in selected-sites mode: they cannot
    // be scoped to an origin, and the popup disables them in this mode.
  }

  return {
    mode,
    clearedTypes:
      mode === 'all' ? Object.keys(dataToRemove) : Object.keys(siteDataToRemove),
  };
}

function normalizeOrigins(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const origins = [];

  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;

    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (seen.has(parsed.origin)) continue;

    seen.add(parsed.origin);
    origins.push(parsed.origin);
  }

  return origins;
}

function errorMessage(error) {
  if (!error) return 'Unknown error.';
  if (typeof error === 'string') return error;
  return error.message || String(error);
}
