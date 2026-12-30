// SamRev AdBlock Shield - shared helpers for popup, dashboard, service worker.
// No telemetry, no remote code. All state lives in chrome.storage.local.

export const DEFAULT_STATE = {
  schemaVersion: 4,
  mode: 'balanced', // global default 'balanced' | 'max'
  siteModes: {}, // hostname -> 'balanced' | 'max' (per-site override, Phase 4)
  theme: 'dark', // 'dark' or 'light' only
  pausedSites: [], // hostnames
  pausedRuleIds: {}, // hostname -> [dynamic rule ids]
  nextDynamicRuleId: 1,
  customRules: [], // {id, hostname, selector, enabled, createdAt, source}
  onboardingSeen: false, // welcome page shown once (Phase 5)
  stats: { totalBlocked: 0, byDay: {}, byCategory: {} },
};

export async function getState() {
  const stored = await chrome.storage.local.get('shieldState');
  return normalizeState(stored.shieldState);
}

export async function setState(patch) {
  const state = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ shieldState: state });
  return state;
}

export function hostnameOf(url) {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

// Theme: Dark or Light only (no Auto, so one click
// always visibly flips the theme). A legacy 'auto' value from 0.1.0 resolves
// once from the system, then the toggle saves an explicit dark/light choice.
export function resolveTheme(themeSetting) {
  if (themeSetting === 'dark' || themeSetting === 'light') return themeSetting;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(themeSetting) {
  const resolved = resolveTheme(themeSetting);
  document.documentElement.dataset.theme = resolved;
  document.querySelectorAll('[data-theme-label]').forEach((el) => {
    el.textContent = resolved === 'light' ? 'Light' : 'Dark';
  });
  return resolved;
}

export function nextTheme(themeSetting) {
  return resolveTheme(themeSetting) === 'dark' ? 'light' : 'dark';
}

let metaCache = null;
export async function getRulesMeta() {
  if (metaCache) return metaCache;
  const res = await fetch(chrome.runtime.getURL('rules-meta.json'));
  metaCache = await res.json();
  return metaCache;
}

export function categoryForRule(meta, rulesetId, ruleId) {
  const ranges = meta?.rulesets?.[rulesetId]?.ranges ?? [];
  for (const range of ranges) {
    if (ruleId >= range.start && ruleId <= range.end) return range.category;
  }
  return 'other';
}

export const CATEGORY_LABELS = {
  ads: 'Ads',
  trackers: 'Trackers',
  malicious: 'Malicious',
  miners: 'Miners',
  popups: 'Popups',
  annoyances: 'Annoyances',
  redirects: 'Redirects',
  fixes: 'Site fixes',
  other: 'Other',
};

// ---- Phase 2: state schema, validation, import/export ----

export const SCHEMA_VERSION = 4;
export const EXPORT_APP = 'samrev-adblock-shield';
export const EXPORT_VERSION = 1;
export const MAX_CUSTOM_RULES = 5000;
export const MAX_PAUSED_SITES = 1000;
export const MAX_SITE_MODES = 1000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_SELECTOR_LENGTH = 500;

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export function isValidHostname(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase();
  if (h === 'localhost') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    return h.split('.').every((part) => Number(part) <= 255);
  }
  return HOSTNAME_RE.test(h);
}

export function normalizeHostnameInput(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim().toLowerCase();
  if (!value) return null;
  if (!value.includes('://')) value = `https://${value}`;
  const host = hostnameOf(value);
  return host && isValidHostname(host) ? host : null;
}

const PROCEDURAL_PSEUDOS = [
  ':has-text(', ':contains(', ':-abp-contains(', ':-abp-has(', ':xpath(',
  ':matches-css', ':matches-attr(', ':matches-path(', ':matches-media(',
  ':min-text-length(', ':upward(', ':remove(', ':remove-attr(',
  ':remove-class(', ':others(', ':style(', ':watch-attr(', ':shadow(',
  ':void(', ':-abp-properties(', ':contains-text(',
];

// Returns an error string, or null when the selector is acceptable as a
// custom cosmetic rule. Syntax-level only; the dashboard additionally
// checks the selector against the live CSS parser before saving.
export function validateSelector(selector) {
  if (typeof selector !== 'string' || !selector.trim()) return 'Selector is empty.';
  const sel = selector.trim();
  if (sel.length > MAX_SELECTOR_LENGTH) return `Selector is longer than ${MAX_SELECTOR_LENGTH} characters.`;
  if (/[\n\r]/.test(sel)) return 'Selector must be a single line.';
  const lower = sel.toLowerCase();
  for (const pseudo of PROCEDURAL_PSEUDOS) {
    if (lower.includes(pseudo)) return `Procedural selector ${pseudo.replace(/\($/, '')} is not supported yet.`;
  }
  let quote = null;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < sel.length; i += 1) {
    const ch = sel[i];
    if (quote) {
      if (ch === quote && sel[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === '{' || ch === '}' || ch === ';') {
      // Braces/semicolons outside quotes could break out of the injected
      // cosmetic rule (e.g. an unquoted attribute value containing '}').
      return 'Selector contains declaration characters ({ } ;).';
    }
    if (paren < 0 || bracket < 0) return 'Selector has unbalanced brackets.';
  }
  if (quote || paren !== 0 || bracket !== 0) return 'Selector has unbalanced brackets or quotes.';
  if (/^[>+~]/.test(sel)) return 'Selector must not start with a combinator.';
  if (/^(\*|html|body|:root)(\s*[>+~]\s*(\*|html|body|:root))*$/i.test(sel)
    || /^(html|body)\s+\*$/i.test(sel) || sel.includes('/*')) {
    return 'Selector is too broad: it would hide the whole page.';
  }
  return null;
}

export function sanitizeCustomRule(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const hostname = typeof raw.hostname === 'string' ? raw.hostname.trim().toLowerCase() : '';
  const selector = typeof raw.selector === 'string' ? raw.selector.trim() : '';
  if (!isValidHostname(hostname) || validateSelector(selector)) return null;
  return {
    id: typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.id) ? raw.id : fallbackId,
    hostname,
    selector,
    enabled: raw.enabled !== false,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt.length <= 40
      && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : new Date(0).toISOString(),
    source: ['picker', 'manual', 'import'].includes(raw.source) ? raw.source : 'manual',
  };
}

// Migration-safe state normalization: a 0.1.x stored state (no customRules,
// no schemaVersion, theme possibly 'auto') upgrades in place without losing
// mode, theme, paused sites, or stats.
export function normalizeState(raw) {
  const base = structuredClone(DEFAULT_STATE);
  if (!raw || typeof raw !== 'object') return base;
  const state = { ...base, ...raw };
  state.schemaVersion = SCHEMA_VERSION;
  state.mode = raw.mode === 'max' ? 'max' : 'balanced';
  state.siteModes = {};
  if (raw.siteModes && typeof raw.siteModes === 'object' && !Array.isArray(raw.siteModes)) {
    for (const [host, mode] of Object.entries(raw.siteModes)) {
      if (Object.keys(state.siteModes).length >= MAX_SITE_MODES) break;
      if (isValidHostname(host) && ['balanced', 'max'].includes(mode)) {
        state.siteModes[host.toLowerCase()] = mode;
      }
    }
  }
  state.theme = ['dark', 'light', 'auto'].includes(raw.theme) ? raw.theme : 'dark';
  state.pausedSites = Array.isArray(raw.pausedSites)
    ? [...new Set(raw.pausedSites.filter((h) => isValidHostname(h)).map((h) => h.toLowerCase()))]
      .sort().slice(0, MAX_PAUSED_SITES)
    : [];
  // Hostile/corrupt pausedRuleIds must never reach updateDynamicRules:
  // only valid hosts with small integer ids below the site-Max ID base.
  state.pausedRuleIds = {};
  if (raw.pausedRuleIds && typeof raw.pausedRuleIds === 'object' && !Array.isArray(raw.pausedRuleIds)) {
    for (const [host, ids] of Object.entries(raw.pausedRuleIds)) {
      if (!isValidHostname(host) || !Array.isArray(ids)) continue;
      const clean = [...new Set(ids.filter((id) =>
        Number.isInteger(id) && id > 0 && id < 100000))].slice(0, 4);
      if (clean.length) state.pausedRuleIds[host.toLowerCase()] = clean;
    }
  }
  state.nextDynamicRuleId = Number.isInteger(raw.nextDynamicRuleId)
    && raw.nextDynamicRuleId > 0 && raw.nextDynamicRuleId < 100000
    ? raw.nextDynamicRuleId : 1;
  const seenRules = new Set();
  state.customRules = (Array.isArray(raw.customRules) ? raw.customRules : [])
    .map((rule, i) => sanitizeCustomRule(rule, `rule-${i + 1}`))
    .filter((rule) => {
      if (!rule) return false;
      const key = `${rule.hostname}\n${rule.selector}`;
      if (seenRules.has(key)) return false;
      seenRules.add(key);
      return true;
    })
    .slice(0, MAX_CUSTOM_RULES);
  const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  // Daily history: real local counts only, sanitized and capped at the
  // most recent 90 days so storage stays bounded forever.
  const byDay = {};
  if (stats.byDay && typeof stats.byDay === 'object') {
    for (const day of Object.keys(stats.byDay).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-90)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(stats.byDay[day])) {
        byDay[day] = Math.max(0, Math.floor(stats.byDay[day]));
      }
    }
  }
  const byCategory = {};
  if (stats.byCategory && typeof stats.byCategory === 'object') {
    for (const [key, value] of Object.entries(stats.byCategory)) {
      if (key in CATEGORY_LABELS && Number.isFinite(value)) {
        byCategory[key] = Math.max(0, Math.floor(value));
      }
    }
  }
  state.stats = {
    totalBlocked: Number.isFinite(stats.totalBlocked) ? Math.max(0, Math.floor(stats.totalBlocked)) : 0,
    byDay,
    byCategory,
  };
  // Onboarding: fresh installs see the welcome page once. Existing users
  // upgrading from a pre-Phase-5 schema already know the extension, so
  // they are marked as seen instead of being interrupted.
  if (typeof raw.onboardingSeen === 'boolean') {
    state.onboardingSeen = raw.onboardingSeen;
  } else {
    state.onboardingSeen = Number.isInteger(raw.schemaVersion)
      ? raw.schemaVersion < 4
      : Object.keys(raw).length > 0;
  }
  return state;
}

export function buildExport(state, exportedAt = new Date().toISOString()) {
  const normalized = normalizeState(state);
  return {
    app: EXPORT_APP,
    version: EXPORT_VERSION,
    exportedAt,
    settings: {
      mode: normalized.mode,
      theme: normalized.theme === 'light' ? 'light' : 'dark',
    },
    siteModes: normalized.siteModes,
    pausedSites: normalized.pausedSites,
    customRules: normalized.customRules,
  };
}

// Validates an import payload. Accepts the Phase 2 export shape and a raw
// 0.1.x shieldState shape (migration-safe). Returns {ok, errors, value}.
export function validateImport(data) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: ['File does not contain a settings object.'], value: null };
  }
  // Legacy 0.1.x state shape: {mode, theme, pausedSites, stats, ...}
  const isLegacy = data.app === undefined
    && ('pausedSites' in data || 'mode' in data || 'theme' in data);
  if (!isLegacy) {
    if (data.app !== EXPORT_APP) errors.push(`Not a SamRev AdBlock Shield export (app: ${String(data.app ?? 'missing')}).`);
    if (!Number.isInteger(data.version) || data.version < 1 || data.version > EXPORT_VERSION) {
      errors.push(`Unsupported export version: ${String(data.version ?? 'missing')}.`);
    }
  }
  const settings = isLegacy ? data : (data.settings ?? {});
  const mode = settings.mode ?? 'balanced';
  const theme = settings.theme ?? 'dark';
  if (!['balanced', 'max'].includes(mode)) errors.push(`Invalid mode: ${String(mode)}.`);
  if (!['dark', 'light', 'auto'].includes(theme)) errors.push(`Invalid theme: ${String(theme)}.`);
  const pausedSites = data.pausedSites ?? [];
  if (!Array.isArray(pausedSites)) errors.push('pausedSites must be a list.');
  else if (pausedSites.length > MAX_PAUSED_SITES) {
    errors.push(`Too many paused sites: ${pausedSites.length} (max ${MAX_PAUSED_SITES}).`);
  }
  else {
    for (const host of pausedSites) {
      if (!isValidHostname(host)) errors.push(`Invalid paused hostname: ${String(host)}.`);
    }
  }
  const siteModes = data.siteModes ?? {};
  if (!siteModes || typeof siteModes !== 'object' || Array.isArray(siteModes)) {
    errors.push('siteModes must be an object.');
  } else if (Object.keys(siteModes).length > MAX_SITE_MODES) {
    errors.push(`Too many siteModes entries (max ${MAX_SITE_MODES}).`);
  } else {
    for (const [host, mode] of Object.entries(siteModes)) {
      if (!isValidHostname(host)) errors.push(`Invalid siteModes hostname: ${host}.`);
      if (!['balanced', 'max'].includes(mode)) errors.push(`Invalid siteModes mode for ${host}: ${String(mode)}.`);
    }
  }
  const customRules = data.customRules ?? [];
  if (!Array.isArray(customRules)) errors.push('customRules must be a list.');
  else if (customRules.length > MAX_CUSTOM_RULES) {
    errors.push(`Too many custom rules: ${customRules.length} (max ${MAX_CUSTOM_RULES}).`);
  } else {
    customRules.forEach((rule, i) => {
      if (!sanitizeCustomRule(rule, `import-${i + 1}`)) {
        errors.push(`Custom rule ${i + 1} is invalid (hostname or selector).`);
      }
    });
  }
  if (errors.length) return { ok: false, errors: errors.slice(0, 20), value: null };
  return {
    ok: true,
    errors: [],
    value: {
      mode,
      theme: theme === 'light' ? 'light' : 'dark',
      pausedSites: [...new Set(pausedSites.map((h) => h.toLowerCase()))].sort(),
      siteModes: Object.fromEntries(
        Object.entries(siteModes).map(([h, m]) => [h.toLowerCase(), m])),
      customRules: customRules.map((rule, i) => sanitizeCustomRule(
        { ...rule, source: rule.source ?? 'import' }, `import-${i + 1}`,
      )),
      legacy: isLegacy,
    },
  };
}

// Merge: union paused sites and custom rules, keep current mode/theme.
// Replace: imported settings, paused sites and custom rules win.
// Stats are never imported.
export function applyImport(state, imported, strategy) {
  const current = normalizeState(state);
  if (strategy === 'replace') {
    return {
      ...current,
      mode: imported.mode,
      theme: imported.theme,
      pausedSites: imported.pausedSites,
      siteModes: imported.siteModes ?? {},
      customRules: imported.customRules,
    };
  }
  const ruleKeys = new Set(current.customRules.map((r) => `${r.hostname}\n${r.selector}`));
  const mergedRules = [...current.customRules];
  for (const rule of imported.customRules) {
    const key = `${rule.hostname}\n${rule.selector}`;
    if (!ruleKeys.has(key)) {
      mergedRules.push(rule);
      ruleKeys.add(key);
    }
  }
  return {
    ...current,
    pausedSites: [...new Set([...current.pausedSites, ...imported.pausedSites])].sort(),
    siteModes: { ...(imported.siteModes ?? {}), ...current.siteModes },
    customRules: mergedRules.slice(0, MAX_CUSTOM_RULES),
  };
}

// ---- Cosmetic dataset lookup (service worker copy of the compiler logic) ----

export function hostMatchesDomain(hostname, domain) {
  if (domain === '*') return true;
  if (domain.endsWith('.*')) {
    const prefix = domain.slice(0, -2);
    const labels = hostname.split('.');
    for (let take = 2; take <= 3 && take <= labels.length; take += 1) {
      if (labels.slice(-take).join('.').startsWith(`${prefix}.`)) return true;
    }
    return false;
  }
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function selectorsForHost(dataset, hostname, mode) {
  const host = hostname.toLowerCase();
  const hideAll = dataset.hideExceptions.all.some((d) => hostMatchesDomain(host, d));
  const hideGeneric = hideAll
    || dataset.hideExceptions.generic.some((d) => hostMatchesDomain(host, d));
  const hideSpecific = hideAll
    || dataset.hideExceptions.specific.some((d) => hostMatchesDomain(host, d));

  const exceptionSet = new Set();
  for (const [domain, selectors] of Object.entries(dataset.exceptions)) {
    if (hostMatchesDomain(host, domain)) selectors.forEach((s) => exceptionSet.add(s));
  }
  for (const [pattern, selectors] of Object.entries(dataset.entityExceptions)) {
    if (hostMatchesDomain(host, pattern)) selectors.forEach((s) => exceptionSet.add(s));
  }

  const collect = (entries) => entries
    .filter((e) => {
      const selector = typeof e === 'string' ? e : e.s;
      if (exceptionSet.has(selector)) return false;
      const not = typeof e === 'string' ? [] : (e.not ?? []);
      return !not.some((d) => hostMatchesDomain(host, d));
    })
    .map((e) => (typeof e === 'string' ? e : e.s));

  const generic = hideGeneric ? [] : collect([
    ...dataset.genericBalanced,
    ...(mode === 'max' ? dataset.genericMaxExtra : []),
  ]);

  const site = [];
  if (!hideSpecific) {
    const labels = host.split('.');
    const siteMaps = [dataset.sites];
    const entityMaps = [dataset.entitySites];
    if (mode === 'max') {
      if (dataset.sitesMax) siteMaps.push(dataset.sitesMax);
      if (dataset.entitySitesMax) entityMaps.push(dataset.entitySitesMax);
    }
    for (const map of siteMaps) {
      for (let i = 0; i < labels.length - 1; i += 1) {
        const domain = labels.slice(i).join('.');
        if (map[domain]) site.push(...collect(map[domain]));
      }
      if (labels.length === 1 && map[host]) site.push(...collect(map[host]));
    }
    for (const map of entityMaps) {
      for (const [pattern, entries] of Object.entries(map)) {
        if (hostMatchesDomain(host, pattern)) site.push(...collect(entries));
      }
    }
  }

  const genericSet = new Set(generic);
  const siteOnly = [...new Set(site)].filter((s) => !genericSet.has(s));
  return {
    selectors: [...generic, ...siteOnly],
    genericCount: generic.length,
    siteCount: siteOnly.length,
    exceptionCount: exceptionSet.size,
    hideGeneric,
    hideSpecific,
  };
}

// ---- Picker selector generation (descriptor form, unit-tested; the content
// script carries the DOM form of the same logic) ----

const HASHED_CLASS_RE = /(^|[-_])[a-f0-9]{8,}($|[-_])|^css-[a-z0-9]{5,}$|^[a-z]{1,3}[0-9]{4,}$/i;

export function stableClasses(classes) {
  return (classes ?? []).filter((c) =>
    /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(c) && !HASHED_CLASS_RE.test(c) && c.length <= 40);
}

export function cssEscapeIdent(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`)
    .replace(/^([0-9])/, '\\3$1 ');
}

// descriptor: {tag, id, classes, attrs: {name: value}, nthOfType}
// ancestors: array of descriptors, nearest first.
export function selectorForDescriptor(descriptor, ancestors = []) {
  const part = (d) => {
    if (d.id && /^[A-Za-z][A-Za-z0-9_-]*$/.test(d.id)) return `#${cssEscapeIdent(d.id)}`;
    const classes = stableClasses(d.classes).slice(0, 3);
    let sel = d.tag ? d.tag.toLowerCase() : 'div';
    if (classes.length) sel += classes.map((c) => `.${cssEscapeIdent(c)}`).join('');
    else if (d.attrs) {
      const attr = ['data-testid', 'data-ad', 'data-slot', 'role', 'aria-label']
        .find((name) => d.attrs[name]);
      if (attr) sel += `[${attr}="${String(d.attrs[attr]).replace(/"/g, '\\"')}"]`;
    }
    return sel;
  };
  let selector = part(descriptor);
  if (selector.startsWith('#')) return selector;
  for (const ancestor of ancestors.slice(0, 3)) {
    selector = `${part(ancestor)} > ${selector}`;
    if (part(ancestor).startsWith('#')) break;
  }
  return selector;
}


// ---- Phase 3: malicious warning, popup and redirect guard ----

// Validates a warning-page target. Only http/https URLs with a real
// hostname may ever be proceeded to; anything else (javascript:, data:,
// chrome:, extension pages, credentials-in-URL tricks) is rejected so the
// warning page can never become an open-redirect or script gadget.
export function validateWarningTarget(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) {
    return { ok: false, error: 'Missing or oversized target URL.' };
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'Target is not a valid URL.' };
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return { ok: false, error: `Refused non-web target scheme: ${url.protocol}` };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Refused target URL with embedded credentials.' };
  }
  const hostname = url.hostname.toLowerCase();
  if (!isValidHostname(hostname)) {
    return { ok: false, error: 'Target hostname is not valid.' };
  }
  return { ok: true, url: url.href, hostname };
}

// Malicious dataset lookup: exact host or any parent domain in the set
// (the redirect regex also matches subdomains, so lookup mirrors it).
export function maliciousLookup(dataset, hostname) {
  if (!dataset?.domains || !hostname) return null;
  if (!dataset._index) {
    dataset._index = new Map(dataset.domains.map((entry) => [entry.d, entry]));
  }
  const host = hostname.toLowerCase();
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i += 1) {
    const candidate = parts.slice(i).join('.');
    const hit = dataset._index.get(candidate);
    if (hit) return { domain: candidate, category: hit.c, source: hit.s };
  }
  return null;
}

// Redirect-chain evaluation. Entries are top-frame page loads reported by
// the content script: {host, t} in order, already reset on trusted user
// clicks by the caller. A chain is abusive when many rapid cross-origin
// hops happen without a user gesture, especially ending at a known
// malicious/popup/ad host. Thresholds are deliberately conservative in
// Balanced so SSO, payment and download flows (few hops, user-driven)
// pass; Max is stricter.
export const REDIRECT_THRESHOLDS = {
  balanced: { rapidHops: 4, badEndHops: 3, windowMs: 10000, hopGapMs: 3000 },
  max: { rapidHops: 3, badEndHops: 2, windowMs: 10000, hopGapMs: 3000 },
};

export function evaluateRedirectChain(entries, mode, isBadHost) {
  const th = REDIRECT_THRESHOLDS[mode === 'max' ? 'max' : 'balanced'];
  if (!Array.isArray(entries) || entries.length < 2) return { flagged: false, hops: 0 };
  const last = entries[entries.length - 1];
  // Walk backwards while hops are rapid and inside the window.
  let hops = 0;
  const hosts = [last.host];
  for (let i = entries.length - 1; i > 0; i -= 1) {
    const gap = entries[i].t - entries[i - 1].t;
    if (gap < 0 || gap > th.hopGapMs) break;
    if (last.t - entries[i - 1].t > th.windowMs) break;
    if (entries[i].host === entries[i - 1].host) continue; // same-site hop: not a redirect hop
    hops += 1;
    hosts.unshift(entries[i - 1].host);
  }
  if (!hops) return { flagged: false, hops: 0 };
  const badEnd = typeof isBadHost === 'function' && isBadHost(last.host);
  const flagged = hops >= th.rapidHops || (badEnd && hops >= th.badEndHops);
  return { flagged, hops, hosts, badEnd, reason: flagged ? (badEnd ? 'bad-end' : 'rapid-chain') : null };
}

// Session allows live in chrome.storage.session + DNR session rules, both
// cleared by the browser at session end. Records are pruned defensively
// (shape validation) whenever read.
export function sanitizeSessionAllows(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [host, record] of Object.entries(raw)) {
    if (!isValidHostname(host) || !record || typeof record !== 'object') continue;
    out[host.toLowerCase()] = {
      reason: ['malicious', 'miners', 'redirect'].includes(record.reason) ? record.reason : 'malicious',
      at: Number.isFinite(record.at) ? record.at : 0,
      ruleIds: Array.isArray(record.ruleIds)
        ? record.ruleIds.filter((id) => Number.isInteger(id) && id > 0)
        : [],
    };
  }
  return out;
}

// Chunk malicious domains into small regex alternations that stay inside
// the RE2 memory budget (measured in Chromium; the service worker also
// validates each chunk with isRegexSupported and splits failures).
export function chunkDomains(list, maxCount = 6, maxChars = 95) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (const domain of list) {
    if (current.length && (current.length >= maxCount || chars + domain.length > maxChars)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(domain);
    chars += domain.length;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// DNR redirect regex capturing the full original URL as group 1.
export function warningRedirectRegex(domains) {
  const alternation = domains.map(escapeRegExp).join('|');
  return `^(https?://(?:[^/]*\\.)?(?:${alternation})(?::[0-9]+)?(?:/.*)?)$`;
}

// ---- Phase 4: per-site modes, scriptlet registry spec, procedural ----

// Effective mode for a hostname: paused wins, then the per-site override
// (exact host or nearest parent entry), then the global default.
export function siteModeFor(state, hostname) {
  if (!hostname) return state.mode;
  const host = hostname.toLowerCase();
  if ((state.pausedSites ?? []).some((h) => hostMatchesDomain(host, h))) return 'paused';
  const modes = state.siteModes ?? {};
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i += 1) {
    const candidate = labels.slice(i).join('.');
    if (modes[candidate]) return modes[candidate];
  }
  if (modes[host]) return modes[host];
  return state.mode;
}

// Curated scriptlet registry spec. Only these names can ever run, each
// with a fixed argument schema. Implementations are bundled in
// extension/scriptlets.js (MAIN world) and written by us; filter lists can
// only pick a name and supply constrained string arguments. There is no
// eval, no Function constructor, and no remote fetch anywhere in the path.
// tier: 'balanced' scriptlets are low-risk DOM/constant fixes; 'max'
// scriptlets hook page APIs (anti-adblock) and only run in Max Shield.
export const SCRIPTLET_SPECS = {
  set: { tier: 'balanced', args: ['propertyPath', 'constant'] },
  rmnt: { tier: 'balanced', args: ['selector', 'pattern?'] },
  ra: { tier: 'balanced', args: ['attrName', 'selector?'] },
  rc: { tier: 'balanced', args: ['classNames', 'selector?', 'stay?'] },
  nobab: { tier: 'balanced', args: [] },
  nofab: { tier: 'balanced', args: [] },
  'refresh-defuser': { tier: 'balanced', args: [] },
  'popads-dummy': { tier: 'balanced', args: [] },
  aopr: { tier: 'max', args: ['propertyPath'] },
  aopw: { tier: 'max', args: ['propertyPath'] },
  acs: { tier: 'max', args: ['propertyPath', 'pattern?', 'pattern?'] },
  aeld: { tier: 'max', args: ['eventPattern', 'pattern?'] },
  aost: { tier: 'max', args: ['propertyPath', 'pattern?'] },
  nowoif: { tier: 'max', args: ['pattern?'] },
  nostif: { tier: 'max', args: ['pattern?', 'delay?'] },
  nosiif: { tier: 'max', args: ['pattern?', 'delay?'] },
  'noeval-if': { tier: 'max', args: ['pattern?'] },
  'no-fetch-if': { tier: 'max', args: ['pattern?'] },
  'no-xhr-if': { tier: 'max', args: ['pattern?'] },
  'json-prune': { tier: 'max', args: ['prunePaths', 'requiredPaths?'] },
  nowebrtc: { tier: 'max', args: [] },
};

export const SCRIPTLET_CONSTANTS = new Set([
  'true', 'false', 'null', 'undefined', 'noopFunc', 'trueFunc', 'falseFunc',
  'noopPromiseResolve', 'emptyArr', 'emptyObj', 'emptyStr', 'zero', 'one', '{}', '[]',
  '-1', 'yes', 'no',
]);

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const PROPERTY_PATH_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const MAX_SCRIPTLET_ARG_LENGTH = 300;

function isSafeRegexPattern(value) {
  // Patterns come from filter lists and are compiled with RegExp in the
  // page. Bound length and reject nested-quantifier shapes that risk
  // catastrophic backtracking on page-controlled strings.
  if (value.length > MAX_SCRIPTLET_ARG_LENGTH) return false;
  if (/(\([^)]*[+*][^)]*\))[+*{]/.test(value)) return false;
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

function validateScriptletArg(kind, value) {
  if (typeof value !== 'string' || value.length > MAX_SCRIPTLET_ARG_LENGTH) return false;
  switch (kind.replace(/\?$/, '')) {
    case 'propertyPath': {
      if (!PROPERTY_PATH_RE.test(value)) return false;
      const segments = value.split('.');
      // __proto__/constructor are never allowed. A middle 'prototype'
      // segment (Date.prototype.toUTCString) is a legitimate hook target;
      // a final 'prototype' segment would replace a prototype object.
      return !segments.some((seg, i) =>
        seg === '__proto__' || seg === 'constructor'
        || (seg === 'prototype' && i === segments.length - 1));
    }
    case 'constant':
      return SCRIPTLET_CONSTANTS.has(value)
        || /^-?\d{1,6}$/.test(value)
        || /^'[^'<>]{0,60}'$/.test(value);
    case 'pattern': {
      // uBlock pattern args: plain substring, or /regex/flags.
      const m = value.match(/^\/(.*)\/([a-z]*)$/s);
      if (m) return isSafeRegexPattern(m[1]) && /^[imsu]*$/.test(m[2]);
      return !/[<>]/.test(value);
    }
    case 'selector':
      return validateSelector(value) === null;
    case 'attrName':
      return /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/.test(value);
    case 'classNames':
      return value.split('|').every((c) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(c));
    case 'eventPattern': {
      if (value === '') return true; // empty = any event type
      const m = value.match(/^\/(.*)\/([a-z]*)$/s);
      if (m) return isSafeRegexPattern(m[1]) && /^[imsu]*$/.test(m[2]);
      return /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/.test(value);
    }
    case 'delay':
      return /^\d{1,6}$/.test(value);
    case 'stay':
      return value === 'stay';
    case 'prunePaths':
    case 'requiredPaths':
      return value.split(/\s+/).every((path) =>
        /^[A-Za-z0-9_$]+(\.[A-Za-z0-9_$]+|\.\[\])*$/.test(path)
        && !path.split('.').some((seg) => FORBIDDEN_PATH_SEGMENTS.has(seg)));
    default:
      return false;
  }
}

// Validates one scriptlet call {name, args}. Returns an error string or
// null. Used at build time (compiler), in the service worker before
// dispatch, and mirrored in the MAIN-world runtime.
export function validateScriptletCall(name, args) {
  const spec = SCRIPTLET_SPECS[name];
  if (!spec) return `scriptlet not in curated registry: ${String(name)}`;
  if (!Array.isArray(args)) return 'scriptlet args must be a list';
  const required = spec.args.filter((a) => !a.endsWith('?')).length;
  if (args.length < required || args.length > spec.args.length) {
    return `scriptlet ${name} expects ${required}-${spec.args.length} args, got ${args.length}`;
  }
  for (let i = 0; i < args.length; i += 1) {
    if (!validateScriptletArg(spec.args[i], args[i])) {
      return `scriptlet ${name} arg ${i + 1} (${spec.args[i]}) failed validation`;
    }
  }
  return null;
}

// Splits +js(name, arg, /regex, with comma/, 'quoted, arg') argument text.
// Commas inside /regex/ or quotes do not split.
export function splitScriptletArgs(text) {
  const parts = [];
  let current = '';
  let inRegex = false;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; current += ch; continue; }
    if (ch === '/' && text[i - 1] !== '\\') {
      // A slash opens a regex only at the start of an argument (after a
      // comma/space) so division-like text inside args stays literal.
      const before = current.trimEnd();
      if (!inRegex && (before === '' || before.endsWith(','))) inRegex = true;
      else if (inRegex) inRegex = false;
      current += ch;
      continue;
    }
    if (ch === ',' && !inRegex) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

// Parses the part after +js( ... ) into {name, args} or null.
export function parseScriptletCall(inner) {
  const parts = splitScriptletArgs(inner);
  if (!parts.length) return null;
  const [name, ...args] = parts;
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return null;
  return { name, args };
}

// Procedural cosmetic subset: baseSelector:has-text(text) or
// baseSelector:has-text(/regex/) with optional :upward(n). Anything else
// procedural stays deferred. Returns {base, text, regex, upward} or null.
export function parseProceduralSelector(selector) {
  if (typeof selector !== 'string' || selector.length > 500) return null;
  let rest = selector.trim();
  let upwardRaw = null;
  const upwardMatch = rest.match(/:upward\((\d{1,2})\)$/);
  if (upwardMatch) {
    upwardRaw = upwardMatch[1];
    rest = rest.slice(0, upwardMatch.index);
  }
  const m = rest.match(/^(.+?):has-text\((.+)\)$/s);
  if (!m) return null;
  const [, base, rawText] = m;
  if (validateSelector(base.trim())) return null;
  if (base.includes(':has-text(') || base.includes(':contains(')) return null;
  const text = rawText.trim();
  if (!text || text.length > 200) return null;
  const regexMatch = text.match(/^\/(.*)\/([a-z]*)$/s);
  if (regexMatch) {
    if (!isSafeRegexPattern(regexMatch[1])) return null;
    if (!/^[imsu]*$/.test(regexMatch[2])) return null;
    return {
      base: base.trim(), text: regexMatch[1], regex: true,
      flags: regexMatch[2].replace(/[gy]/g, ''),
      upward: upwardRaw ? Math.min(Number(upwardRaw), 6) : 0,
    };
  }
  if (/[<>]/.test(text)) return null;
  return {
    base: base.trim(), text, regex: false, flags: '',
    upward: upwardRaw ? Math.min(Number(upwardRaw), 6) : 0,
  };
}

// Scriptlet lookup for a hostname and effective mode. Re-validates every
// call before dispatch: the dataset is bundled, but defense in depth
// costs nothing and a tampered dataset still cannot run arbitrary code.
export function scriptletsForHost(dataset, hostname, mode) {
  if (!dataset || !hostname) return [];
  const host = hostname.toLowerCase();
  const calls = [];
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i += 1) {
    const domain = labels.slice(i).join('.');
    if (dataset.sites?.[domain]) calls.push(...dataset.sites[domain]);
  }
  if (dataset.sites?.[host]) calls.push(...dataset.sites[host]);
  for (const [pattern, entries] of Object.entries(dataset.entitySites ?? {})) {
    if (hostMatchesDomain(host, pattern)) calls.push(...entries);
  }
  calls.push(...(dataset.generic ?? []));
  const seen = new Set();
  return calls.filter((call) => {
    const key = JSON.stringify(call);
    if (seen.has(key)) return false;
    seen.add(key);
    const spec = SCRIPTLET_SPECS[call.n];
    if (!spec) return false;
    if (mode !== 'max' && spec.tier !== 'balanced') return false;
    return validateScriptletCall(call.n, call.a) === null;
  });
}

// Procedural entries applicable to a hostname and mode, capped so a
// hostile or heavy page cannot make the engine scan unbounded rules.
export const MAX_PROCEDURAL_PER_PAGE = 250;
export function proceduralForHost(dataset, hostname, mode) {
  const procedural = dataset?.procedural;
  if (!procedural || !hostname) return [];
  const host = hostname.toLowerCase();
  const entries = [...(procedural.balanced ?? [])];
  if (mode === 'max') entries.push(...(procedural.max ?? []));
  return entries
    .filter((entry) => entry.domains.some((d) => hostMatchesDomain(host, d))
      && !(entry.not ?? []).some((d) => hostMatchesDomain(host, d)))
    .slice(0, MAX_PROCEDURAL_PER_PAGE);
}


// ---- Phase 5: YouTube Shield module (shared copy of the prune logic) ----
// extension/youtube.js carries the MAIN-world implementation; this copy
// exists for unit tests and must stay behaviorally identical.

export const YOUTUBE_AD_KEYS = ['adPlacements', 'playerAds', 'adSlots'];

export const YOUTUBE_COSMETIC_SELECTORS = [
  '#masthead-ad', '#player-ads', 'ytd-ad-slot-renderer',
  'ytd-in-feed-ad-layout-renderer', 'ytd-banner-promo-renderer',
  'ytd-statement-banner-renderer', 'ytd-companion-slot-renderer',
  'ytd-display-ad-renderer', 'ytd-promoted-sparkles-web-renderer',
  'ytd-promoted-video-renderer', 'ytd-search-pyv-renderer',
  'ytd-video-masthead-ad-v3-renderer', 'ytd-primetime-promo-renderer',
  '.ytp-ad-overlay-container', '.ytp-ad-image-overlay',
  'ytd-enforcement-message-view-model',
  'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)',
];

export const YOUTUBE_MAX_SELECTORS = [
  'ytd-mealbar-promo-renderer', 'ytd-merch-shelf-renderer',
  'ytd-premium-upsell-dialog-renderer', 'ytmusic-mealbar-promo-renderer',
];

// Bounded recursive prune, fail-open: returns the number of ad fields /
// ad-slot entries removed. Depth and node caps stop pruning deeper
// instead of throwing or freezing on hostile payloads.
export function pruneYouTubeAds(node, depth = 0, budget = { nodes: 30000 }) {
  if (!node || typeof node !== 'object' || depth > 24 || budget.nodes <= 0) return 0;
  budget.nodes -= 1;
  let removed = 0;
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i -= 1) {
      const item = node[i];
      if (item && typeof item === 'object' && 'adSlotRenderer' in item) {
        try { node.splice(i, 1); removed += 1; } catch { /* frozen array */ }
      } else {
        removed += pruneYouTubeAds(item, depth + 1, budget);
      }
    }
    return removed;
  }
  for (const key of YOUTUBE_AD_KEYS) {
    if (key in node) {
      try { delete node[key]; removed += 1; } catch { /* frozen: leave it */ }
    }
  }
  for (const key of Object.keys(node)) {
    let value;
    try { value = node[key]; } catch { continue; } // throwing getter: skip
    if (value && typeof value === 'object') {
      removed += pruneYouTubeAds(value, depth + 1, budget);
    }
  }
  return removed;
}

// ---- Phase 6: message authorization + dynamic rule ID allocation ----
// Privileged operations (mode, pause, import, reset, state) may only come
// from our own extension pages. Content scripts may only send page-scoped
// reports and picker rule creation for their own hostname (checked by the
// caller against senderHost). A web page cannot send runtime messages at
// all (no externally_connectable), so this is defense in depth against a
// compromised or confused content script.
const EXTENSION_ONLY_MESSAGES = new Set([
  'setMode', 'clearSiteMode', 'getSiteMaxInfo', 'pauseSite', 'unpauseSite',
  'setTheme', 'resetStats', 'setOnboardingSeen', 'resetAll', 'getState',
  'updateCustomRule', 'importState', 'pauseSiteValidated',
  'getSessionAllows', 'removeSessionAllow', 'getLastSafe', 'getPhase3Info',
  'warningShown', 'proceedWarning',
]);
const CONTENT_ONLY_MESSAGES = new Set([
  'getCosmetic', 'navReport', 'clickReport', 'metaRefreshCheck',
  'metaRefreshBlocked',
]);
const SHARED_MESSAGES = new Set(['addCustomRule', 'deleteCustomRule']);

export function authorizeMessage(type, sender, extensionId) {
  if (typeof type !== 'string' || !sender || sender.id !== extensionId) {
    return { ok: false, error: 'unknown sender' };
  }
  const url = typeof sender.url === 'string' ? sender.url : '';
  const isExtensionPage = url.startsWith(`chrome-extension://${extensionId}/`);
  const isContentScript = Number.isInteger(sender.tabId)
    && /^https?:\/\//.test(url);
  const senderHost = isContentScript ? hostnameOf(url) : null;
  if (EXTENSION_ONLY_MESSAGES.has(type)) {
    return isExtensionPage
      ? { ok: true, senderHost: null }
      : { ok: false, error: `${type} is extension-page only` };
  }
  if (CONTENT_ONLY_MESSAGES.has(type)) {
    return isContentScript
      ? { ok: true, senderHost }
      : { ok: false, error: `${type} is content-script only` };
  }
  if (SHARED_MESSAGES.has(type)) {
    if (isExtensionPage) return { ok: true, senderHost: null };
    if (isContentScript) return { ok: true, senderHost };
    return { ok: false, error: `${type} sender not recognized` };
  }
  return { ok: false, error: 'unknown message' };
}

// Lowest free dynamic rule IDs below the site-Max base (100000), reusing
// IDs freed by unpausing so the counter can never grow into the reserved
// site-Max/warning ranges no matter how often sites are paused.
export function allocateDynamicRuleIds(state, count) {
  const used = new Set(Object.values(state.pausedRuleIds ?? {}).flat());
  const ids = [];
  for (let id = 1; id < 100000 && ids.length < count; id += 1) {
    if (!used.has(id)) ids.push(id);
  }
  return ids;
}
