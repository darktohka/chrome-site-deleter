'use strict';

/* ------------------------------------------------------------------------- *
 * Constants
 * ------------------------------------------------------------------------- */

const SITE_TYPES = [
  'cache',
  'cacheStorage',
  'localStorage',
  'indexedDB',
  'webSQL',
  'cookies',
  'serviceWorkers',
  'fileSystems',
];

const GLOBAL_TYPES = ['downloads', 'history', 'formData', 'passwords'];
const ALL_TYPES = [...SITE_TYPES, ...GLOBAL_TYPES];

const DEFAULT_TYPES = Object.fromEntries(
  ALL_TYPES.map((type) => [type, SITE_TYPES.includes(type)])
);

const SETTINGS_KEY = 'clear-site-data-settings';
const MAX_RENDERED_SITES = 400;

/* ------------------------------------------------------------------------- *
 * State
 * ------------------------------------------------------------------------- */

const state = {
  mode: 'selected',
  origins: [],
  originSet: new Set(),
  selected: new Set(),
  excluded: [],
  types: { ...DEFAULT_TYPES },
  filter: '',
  loading: false,
  busy: false,
};

const els = {};

document.addEventListener('DOMContentLoaded', init);

async function init() {
  cacheElements();
  await loadSettings();
  bindEvents();
  syncModeUi();
  syncTypeCheckboxes();
  renderExcluded();
  updateClearButton();
  await loadOrigins();
}

function cacheElements() {
  const ids = [
    'refresh',
    'selected-panel',
    'all-panel',
    'filter',
    'use-current',
    'select-all',
    'site-count',
    'site-list',
    'empty-sites',
    'exclude-input',
    'exclude-add-btn',
    'exclude-list',
    'clear',
    'status',
  ];

  for (const id of ids) els[toCamel(id)] = document.getElementById(id);

  els.modeButtons = [...document.querySelectorAll('.mode [data-mode]')];
  els.dataSection = document.querySelector('.data-section');

  els.typeCheckboxes = {};
  for (const input of document.querySelectorAll('input[data-type]')) {
    els.typeCheckboxes[input.dataset.type] = input;
  }
}

function toCamel(id) {
  return id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

/* ------------------------------------------------------------------------- *
 * Events
 * ------------------------------------------------------------------------- */

function bindEvents() {
  for (const button of els.modeButtons) {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  }

  els.filter.addEventListener('input', () => {
    state.filter = els.filter.value;
    renderSites();
  });

  els.selectAll.addEventListener('change', onSelectAllChange);
  els.siteList.addEventListener('change', onSiteListChange);
  els.useCurrent.addEventListener('click', useCurrentSite);
  els.refresh.addEventListener('click', () => loadOrigins());

  els.excludeAddBtn.addEventListener('click', addExclusion);
  els.excludeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addExclusion();
    }
  });
  els.excludeList.addEventListener('click', onExcludeListClick);

  els.clear.addEventListener('click', clearData);
  els.dataSection.addEventListener('change', onTypeChange);
}

/* ------------------------------------------------------------------------- *
 * Settings
 * ------------------------------------------------------------------------- */

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    const settings = stored[SETTINGS_KEY];
    if (!settings || typeof settings !== 'object') return;

    if (settings.mode === 'selected' || settings.mode === 'all') {
      state.mode = settings.mode;
    }

    if (settings.types && typeof settings.types === 'object') {
      for (const type of ALL_TYPES) {
        if (typeof settings.types[type] === 'boolean') {
          state.types[type] = settings.types[type];
        }
      }
    }

    if (Array.isArray(settings.excluded)) {
      state.excluded = settings.excluded.filter((value) => typeof value === 'string');
    }
  } catch (error) {
    console.warn('Could not load settings:', error);
  }
}

function saveSettings() {
  const payload = {
    mode: state.mode,
    types: state.types,
    excluded: state.excluded,
  };
  chrome.storage.local.set({ [SETTINGS_KEY]: payload }).catch((error) => {
    console.warn('Could not save settings:', error);
  });
}

/* ------------------------------------------------------------------------- *
 * Mode
 * ------------------------------------------------------------------------- */

function setMode(mode) {
  if (mode !== 'selected' && mode !== 'all') return;
  if (state.mode === mode) return;

  state.mode = mode;
  syncModeUi();
  syncTypeCheckboxes();
  saveSettings();
  updateClearButton();
  updateStatus('');
}

function syncModeUi() {
  for (const button of els.modeButtons) {
    const active = button.dataset.mode === state.mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }

  els.selectedPanel.classList.toggle('hidden', state.mode !== 'selected');
  els.allPanel.classList.toggle('hidden', state.mode !== 'all');

  const globalDisabled = state.mode !== 'all';
  for (const type of GLOBAL_TYPES) {
    const checkbox = els.typeCheckboxes[type];
    if (!checkbox) continue;
    checkbox.disabled = globalDisabled;
    checkbox.closest('.check')?.classList.toggle('disabled', globalDisabled);
    if (globalDisabled) {
      state.types[type] = false;
    }
  }

  els.clear.textContent =
    state.mode === 'all' ? 'Clear all sites' : 'Clear selected sites';
}

function syncTypeCheckboxes() {
  for (const type of ALL_TYPES) {
    const checkbox = els.typeCheckboxes[type];
    if (checkbox) checkbox.checked = Boolean(state.types[type]);
  }
}

/* ------------------------------------------------------------------------- *
 * Data types
 * ------------------------------------------------------------------------- */

function onTypeChange(event) {
  const checkbox = event.target.closest('input[data-type]');
  if (!checkbox || checkbox.disabled) return;
  if (!ALL_TYPES.includes(checkbox.dataset.type)) return;

  state.types[checkbox.dataset.type] = checkbox.checked;
  saveSettings();
  updateClearButton();
}

function collectTypes() {
  const result = {};
  for (const type of ALL_TYPES) {
    result[type] =
      Boolean(state.types[type]) &&
      (state.mode === 'all' || SITE_TYPES.includes(type));
  }
  return result;
}

/* ------------------------------------------------------------------------- *
 * Site list
 * ------------------------------------------------------------------------- */

async function loadOrigins(silent = false) {
  if (state.loading) return;

  state.loading = true;
  els.refresh.classList.add('spinning');
  if (!silent) updateStatus('Loading sites…');

  const response = await sendMessage({ type: 'getOrigins' });

  state.loading = false;
  els.refresh.classList.remove('spinning');

  if (!response || !response.ok) {
    updateStatus(
      `Could not load sites: ${(response && response.error) || 'unknown error'}`,
      'error'
    );
    renderSites();
    return;
  }

  state.origins = (response.origins || [])
    .map((item) => (typeof item === 'string' ? { origin: item, sources: [] } : item))
    .filter((item) => item && typeof item.origin === 'string');

  state.originSet = new Set(state.origins.map((item) => item.origin));

  for (const origin of [...state.selected]) {
    if (!state.originSet.has(origin)) state.selected.delete(origin);
  }

  if (!silent) updateStatus('');
  renderSites();
  updateClearButton();
}

function visibleOrigins() {
  const filter = state.filter.trim().toLowerCase();
  if (!filter) return state.origins;
  return state.origins.filter((item) => item.origin.toLowerCase().includes(filter));
}

function renderSites() {
  const visible = visibleOrigins();

  els.siteList.textContent = '';

  if (state.origins.length === 0) {
    els.emptySites.textContent = state.loading
      ? 'Loading sites…'
      : 'No sites found. Open a site and use “Use current site”, or switch to All sites.';
    els.emptySites.classList.remove('hidden');
  } else if (visible.length === 0) {
    els.emptySites.textContent = 'No sites match the filter.';
    els.emptySites.classList.remove('hidden');
  } else {
    els.emptySites.classList.add('hidden');
  }

  const fragment = document.createDocumentFragment();

  for (const item of visible.slice(0, MAX_RENDERED_SITES)) {
    const li = document.createElement('li');
    li.className = 'site-item';

    const label = document.createElement('label');
    label.className = 'site-label';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.origin = item.origin;
    checkbox.checked = state.selected.has(item.origin);

    const text = document.createElement('span');
    text.className = 'site-origin';
    text.textContent = item.origin;
    text.title =
      item.sources && item.sources.length > 0
        ? `Data from: ${item.sources.join(', ')}`
        : item.origin;

    label.append(checkbox, text);
    li.append(label);
    fragment.append(li);
  }

  els.siteList.append(fragment);
  updateSiteCount(visible);
  updateSelectAll(visible);
}

function updateSiteCount(visible = visibleOrigins()) {
  const selectedCount = state.selected.size;
  let text =
    `${selectedCount} selected · ` +
    `${state.origins.length} site${state.origins.length === 1 ? '' : 's'}`;

  if (visible.length > MAX_RENDERED_SITES) {
    text += ` · showing ${MAX_RENDERED_SITES} matches`;
  }

  els.siteCount.textContent = text;
}

function updateSelectAll(visible = visibleOrigins()) {
  const total = visible.length;
  const selected = visible.filter((item) => state.selected.has(item.origin)).length;

  els.selectAll.checked = total > 0 && selected === total;
  els.selectAll.indeterminate = selected > 0 && selected < total;
  els.selectAll.disabled = total === 0;
}

function onSelectAllChange() {
  const visible = visibleOrigins();

  if (els.selectAll.checked) {
    for (const item of visible) state.selected.add(item.origin);
  } else {
    for (const item of visible) state.selected.delete(item.origin);
  }

  renderSites();
  updateClearButton();
}

function onSiteListChange(event) {
  const checkbox = event.target.closest('input[type="checkbox"][data-origin]');
  if (!checkbox) return;

  const origin = checkbox.dataset.origin;
  if (checkbox.checked) state.selected.add(origin);
  else state.selected.delete(origin);

  updateSiteCount();
  updateSelectAll();
  updateClearButton();
}

async function useCurrentSite() {
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (error) {
    updateStatus(`Could not read the active tab: ${error.message}`, 'error');
    return;
  }

  const url = tab && (tab.url || tab.pendingUrl);
  let origin;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('not a web page');
    }
    origin = parsed.origin;
  } catch {
    updateStatus('The active tab is not a website.', 'error');
    return;
  }

  if (state.mode !== 'selected') setMode('selected');

  if (!state.originSet.has(origin)) {
    state.origins.push({ origin, sources: ['current tab'] });
    state.origins.sort((a, b) => a.origin.localeCompare(b.origin));
    state.originSet.add(origin);
  }

  state.selected.add(origin);
  state.filter = '';
  els.filter.value = '';
  renderSites();
  updateClearButton();

  let target = findRenderedCheckbox(origin);
  if (!target) {
    state.filter = origin;
    els.filter.value = origin;
    renderSites();
    target = findRenderedCheckbox(origin);
  }

  if (target) {
    target.closest('li')?.scrollIntoView({ block: 'nearest' });
    target.focus();
  }

  updateStatus(`Selected ${origin}.`);
}

function findRenderedCheckbox(origin) {
  return [...els.siteList.querySelectorAll('input[data-origin]')].find(
    (input) => input.dataset.origin === origin
  );
}

/* ------------------------------------------------------------------------- *
 * Excluded origins
 * ------------------------------------------------------------------------- */

function addExclusion() {
  const origin = normalizeOriginInput(els.excludeInput.value);

  if (!origin) {
    updateStatus('Enter a valid http(s) origin.', 'error');
    return;
  }

  if (!state.excluded.includes(origin)) {
    state.excluded.push(origin);
    state.excluded.sort((a, b) => a.localeCompare(b));
    saveSettings();
    renderExcluded();
  }

  els.excludeInput.value = '';
  updateStatus(`Excluded ${origin}.`);
}

function onExcludeListClick(event) {
  const button = event.target.closest('button[data-origin]');
  if (!button) return;

  state.excluded = state.excluded.filter((origin) => origin !== button.dataset.origin);
  saveSettings();
  renderExcluded();
}

function renderExcluded() {
  els.excludeList.textContent = '';

  if (state.excluded.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-inline';
    li.textContent = 'No excluded origins.';
    els.excludeList.append(li);
    return;
  }

  for (const origin of state.excluded) {
    const li = document.createElement('li');
    li.className = 'exclude-item';

    const text = document.createElement('span');
    text.className = 'site-origin';
    text.textContent = origin;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'remove';
    button.dataset.origin = origin;
    button.title = `Stop excluding ${origin}`;
    button.setAttribute('aria-label', `Stop excluding ${origin}`);
    button.textContent = '×';

    li.append(text, button);
    els.excludeList.append(li);
  }
}

function normalizeOriginInput(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- *
 * Clearing
 * ------------------------------------------------------------------------- */

async function clearData() {
  if (state.busy) return;

  const dataTypes = collectTypes();
  if (!Object.values(dataTypes).some(Boolean)) {
    updateStatus('Select at least one data type.', 'error');
    return;
  }

  if (state.mode === 'selected' && state.selected.size === 0) {
    updateStatus('Select at least one site.', 'error');
    return;
  }

  const payload = { mode: state.mode, dataTypes };
  let targetSummary;

  if (state.mode === 'all') {
    payload.excluded = [...state.excluded];
    targetSummary = 'all sites';
  } else {
    payload.origins = [...state.selected];
    const count = state.selected.size;
    targetSummary = `${count} site${count === 1 ? '' : 's'}`;
  }

  setBusy(true);
  updateStatus(`Clearing ${targetSummary}…`);

  const response = await sendMessage({ type: 'clear', payload });

  setBusy(false);

  if (response && response.ok) {
    await loadOrigins(true);
    updateStatus(`Cleared data for ${targetSummary}.`, 'success');
  } else {
    updateStatus(
      `Could not clear data: ${(response && response.error) || 'unknown error'}`,
      'error'
    );
  }
}

function setBusy(busy) {
  state.busy = busy;
  els.clear.classList.toggle('busy', busy);
  els.clear.textContent = busy
    ? 'Clearing…'
    : state.mode === 'all'
      ? 'Clear all sites'
      : 'Clear selected sites';
  updateClearButton();
}

function updateClearButton() {
  const anyType = ALL_TYPES.some(
    (type) =>
      state.types[type] && (state.mode === 'all' || SITE_TYPES.includes(type))
  );
  const anySite = state.mode !== 'selected' || state.selected.size > 0;

  els.clear.disabled = state.busy || !anyType || !anySite;
}

/* ------------------------------------------------------------------------- *
 * Helpers
 * ------------------------------------------------------------------------- */

function sendMessage(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError;
        if (error) {
          resolve({ ok: false, error: error.message });
        } else {
          resolve(response || { ok: false, error: 'No response from background.' });
        }
      });
    } catch (error) {
      resolve({ ok: false, error: error.message || String(error) });
    }
  });
}

function updateStatus(message, kind) {
  els.status.textContent = message || '';
  els.status.classList.remove('error', 'success');
  if (kind === 'error') els.status.classList.add('error');
  if (kind === 'success') els.status.classList.add('success');
}
