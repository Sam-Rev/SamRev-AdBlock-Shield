// SamRev AdBlock Shield - service worker (Phase 5 dashboard, polish, YouTube module).
// Responsibilities: mode logic (Balanced core+popup rulesets / Max extras),
// per-site pause via dynamic allow rules, badge counts, local stats,
// cosmetic dataset lookup for content scripts, custom rules, import/export,
// malicious warning redirect rules, session allows, redirect-chain guard.
// No telemetry, no remote code, no network requests of its own. The cosmetic
// dataset is a bundled file; hostnames from content scripts are used only
// to look up selectors locally and are never stored or sent anywhere.

import {
  getState, setState, getRulesMeta, categoryForRule, selectorsForHost,
  hostMatchesDomain, isValidHostname, validateSelector, sanitizeCustomRule,
  validateImport, applyImport, MAX_CUSTOM_RULES,
  validateWarningTarget, maliciousLookup, evaluateRedirectChain,
  sanitizeSessionAllows, chunkDomains, warningRedirectRegex,
  siteModeFor, scriptletsForHost, proceduralForHost,
  authorizeMessage, allocateDynamicRuleIds, MAX_PAUSED_SITES,
} from './shared.js';

const PAUSED_PRIORITY = 10000;

const MAX_RULESETS = ['max', 'popup-max', 'annoyance-max', 'params-max'];
const ALWAYS_RULESETS = ['core', 'popup', 'annoyance', 'params'];

async function applyMode(mode) {
  // Static rulesets are global in DNR. The global default mode controls
  // them; per-site Max on top of a Balanced default is approximated with
  // dynamic copies scoped to the site (syncSiteMaxRules below).
  if (mode === 'max') {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: [...ALWAYS_RULESETS, ...MAX_RULESETS],
    });
  } else {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: ALWAYS_RULESETS,
      disableRulesetIds: MAX_RULESETS,
    });
  }
}

// ---- Phase 4: per-site Max network approximation ----
// DNR static rulesets cannot be enabled per site. When the global
// default is Balanced, each per-site Max host gets dynamic copies of the
// Max block/allow rules scoped with initiatorDomains=[host], so Max
// network rules fire only for requests that site initiates. Redirect
// rules (tracking-parameter removal) are not copied: DNR caps unsafe
// dynamic rules at 5,000 and params-max is a single global rule; the
// Balanced params set still applies on per-site Max sites. A full copy
// is about 4,800 rules per host, so at most 3 hosts get the network
// copy; cosmetic, scriptlet and procedural strictness is per-site for
// every host regardless. When the global default is Max, static rules
// already cover every site and a per-site Balanced override cannot
// subtract static network rules (stated in the UI).
const SITE_MAX_ID_BASE = 100000;
const SITE_MAX_HOST_CAP = 3;
let maxRulesPromise = null;
function getMaxRules() {
  if (!maxRulesPromise) {
    maxRulesPromise = Promise.all(
      ['max', 'popup-max', 'annoyance-max'].map((id) =>
        fetch(chrome.runtime.getURL(`rules/${id}.json`)).then((r) => r.json())),
    ).then((sets) => sets.flat())
      .catch((err) => { maxRulesPromise = null; throw err; });
  }
  return maxRulesPromise;
}

let siteMaxSyncPromise = null;
function syncSiteMaxRules() {
  if (!siteMaxSyncPromise) {
    siteMaxSyncPromise = (async () => {
      const state = await getState();
      const existing = await chrome.declarativeNetRequest.getDynamicRules();
      const staleIds = existing
        .filter((r) => r.id >= SITE_MAX_ID_BASE && r.id < 500000)
        .map((r) => r.id);
      const hosts = state.mode === 'max'
        ? []
        : Object.entries(state.siteModes ?? {})
          .filter(([, mode]) => mode === 'max')
          .map(([host]) => host)
          .filter((host) => !state.pausedSites.some((h) => hostMatchesDomain(host, h)))
          .sort()
          .slice(0, SITE_MAX_HOST_CAP);
      const addRules = [];
      if (hosts.length) {
        const maxRules = await getMaxRules();
        for (const host of hosts) {
          for (const rule of maxRules) {
            if (!['block', 'allow'].includes(rule.action.type)) continue;
            const cond = { ...rule.condition };
            if (cond.initiatorDomains?.length
              && !cond.initiatorDomains.some((d) => hostMatchesDomain(host, d))) continue;
            if (cond.excludedInitiatorDomains?.some(
              (d) => hostMatchesDomain(host, d))) continue;
            cond.initiatorDomains = [host];
            addRules.push({
              id: SITE_MAX_ID_BASE + addRules.length,
              priority: rule.priority,
              action: rule.action,
              condition: cond,
            });
          }
        }
      }
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: staleIds,
        addRules,
      });
      const info = {
        hosts, ruleCount: addRules.length, cap: SITE_MAX_HOST_CAP, at: Date.now(),
      };
      await chrome.storage.session.set({ siteMaxInfo: info });
      return info;
    })().catch((err) => { siteMaxSyncPromise = null; throw err; });
  }
  return siteMaxSyncPromise;
}
function resyncSiteMaxRules() {
  siteMaxSyncPromise = null;
  return syncSiteMaxRules();
}

function pausedRulesFor(host, ids) {
  return [
    {
      // Allow every subresource request initiated by the paused site.
      id: ids[0],
      priority: PAUSED_PRIORITY,
      action: { type: 'allow' },
      condition: { initiatorDomains: [host] },
    },
    {
      // Allow navigating to the paused site itself (and its frames) even if
      // a badware main-frame rule would block it.
      id: ids[1],
      priority: PAUSED_PRIORITY,
      action: { type: 'allow' },
      condition: { requestDomains: [host], resourceTypes: ['main_frame', 'sub_frame'] },
    },
  ];
}

async function pauseSite(host) {
  if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
  const state = await getState();
  if (state.pausedSites.includes(host)) return state;
  if (state.pausedSites.length >= MAX_PAUSED_SITES) {
    throw new Error(`Paused-site limit reached (${MAX_PAUSED_SITES}).`);
  }
  const rules = pausedRulesFor(host, allocateDynamicRuleIds(state, 2));
  await chrome.declarativeNetRequest.updateDynamicRules({ addRules: rules });
  return setState({
    pausedSites: [...state.pausedSites, host].sort(),
    pausedRuleIds: { ...state.pausedRuleIds, [host]: rules.map((r) => r.id) },
  });
}

async function unpauseSite(host) {
  if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
  const state = await getState();
  const ids = state.pausedRuleIds[host] ?? [];
  if (ids.length) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids });
  }
  const pausedRuleIds = { ...state.pausedRuleIds };
  delete pausedRuleIds[host];
  return setState({
    pausedSites: state.pausedSites.filter((h) => h !== host),
    pausedRuleIds,
  });
}

// Re-assert mode + paused rules after install/update/browser restart.
// Dynamic rules persist on their own, but re-adding is idempotent-safe
// because we remove the stored ids first.
async function syncFromState() {
  const state = await getState();
  await applyMode(state.mode);
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const existingIds = new Set(existing.map((r) => r.id));
  const missing = state.pausedSites.filter(
    (host) => !(state.pausedRuleIds[host] ?? []).every((id) => existingIds.has(id)),
  );
  for (const host of missing) {
    const current = await getState();
    const rules = pausedRulesFor(host, allocateDynamicRuleIds(current, 2));
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: current.pausedRuleIds[host] ?? [],
      addRules: rules,
    });
    await setState({
      pausedRuleIds: { ...current.pausedRuleIds, [host]: rules.map((r) => r.id) },
    });
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  syncFromState().catch(() => {}); syncWarningRedirectRules().catch(() => {}); resyncSiteMaxRules().catch(() => {});
  // First-run welcome, shown once. Updates never interrupt: existing
  // users are migrated to onboardingSeen=true in normalizeState.
  if (details.reason === 'install') {
    const state = await getState();
    if (!state.onboardingSeen) {
      chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
    }
  }
});
chrome.runtime.onStartup.addListener(() => { syncFromState().catch(() => {}); syncWarningRedirectRules().catch(() => {}); resyncSiteMaxRules().catch(() => {}); });

// ---- Cosmetic dataset (bundled, loaded once per worker lifetime) ----

let cosmeticDataPromise = null;
function getCosmeticData() {
  if (!cosmeticDataPromise) {
    cosmeticDataPromise = fetch(chrome.runtime.getURL('cosmetic-data.json'))
      .then((res) => res.json())
      .catch((err) => { cosmeticDataPromise = null; throw err; });
  }
  return cosmeticDataPromise;
}

let scriptletDataPromise = null;
function getScriptletData() {
  if (!scriptletDataPromise) {
    scriptletDataPromise = fetch(chrome.runtime.getURL('scriptlet-data.json'))
      .then((res) => res.json())
      .catch((err) => { scriptletDataPromise = null; throw err; });
  }
  return scriptletDataPromise;
}

async function cosmeticForHost(hostname) {
  const state = await getState();
  const effectiveMode = siteModeFor(state, hostname);
  if (effectiveMode === 'paused') {
    return {
      paused: true, mode: 'paused', globalMode: state.mode,
      selectors: [], genericCount: 0, siteCount: 0, customCount: 0,
      procedural: [], scriptlets: [],
    };
  }
  const dataset = await getCosmeticData();
  const result = selectorsForHost(dataset, hostname, effectiveMode);
  const custom = state.customRules
    .filter((rule) => rule.enabled && hostMatchesDomain(hostname, rule.hostname))
    .map((rule) => rule.selector);
  const seen = new Set(result.selectors);
  const customOnly = custom.filter((sel) => !seen.has(sel));
  const scriptletDataset = await getScriptletData();
  return {
    paused: false,
    mode: effectiveMode,
    globalMode: state.mode,
    selectors: [...result.selectors, ...customOnly],
    genericCount: result.genericCount,
    siteCount: result.siteCount,
    customCount: customOnly.length,
    exceptionCount: result.exceptionCount,
    procedural: proceduralForHost(dataset, hostname, effectiveMode),
    scriptlets: scriptletsForHost(scriptletDataset, hostname, effectiveMode),
  };
}

// ---- Custom rules + import ----

function newRuleId() {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function addCustomRule({ hostname, selector, source }) {
  const host = String(hostname ?? '').trim().toLowerCase();
  const sel = String(selector ?? '').trim();
  if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
  const problem = validateSelector(sel);
  if (problem) throw new Error(problem);
  const state = await getState();
  if (state.customRules.length >= MAX_CUSTOM_RULES) throw new Error('Custom rule limit reached.');
  const existing = state.customRules.find((r) => r.hostname === host && r.selector === sel);
  if (existing) return { state, rule: existing, duplicate: true };
  const rule = sanitizeCustomRule({
    id: newRuleId(), hostname: host, selector: sel, enabled: true,
    createdAt: new Date().toISOString(), source: source ?? 'manual',
  }, newRuleId());
  const next = await setState({ customRules: [...state.customRules, rule] });
  return { state: next, rule, duplicate: false };
}

async function syncPausedRules() {
  // After import, dynamic pause rules must match the stored paused list.
  const state = await getState();
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const wanted = new Set(state.pausedSites);
  const removeRuleIds = [];
  const pausedRuleIds = { ...state.pausedRuleIds };
  for (const [host, ids] of Object.entries(pausedRuleIds)) {
    if (!wanted.has(host)) {
      removeRuleIds.push(...ids);
      delete pausedRuleIds[host];
    }
  }
  if (removeRuleIds.length) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    await setState({ pausedRuleIds });
  }
  await syncFromState();
}


// ---- Phase 3: malicious warning, session allows, redirect guard ----
// Mechanism (measured in Chromium, see phase3/PHASE3-REPORT.md): tab URLs
// and webNavigation events are not available without broad new permissions,
// and DNR redirect needs host access for the request URL. So the worker
// creates dynamic DNR redirect rules (main_frame only, priority 100, below
// pause 10000 and session-allow 20000) that send malicious/miner host
// navigations to warning.html with the original URL captured. The static
// block rules stay as the safety net underneath. host_permissions are
// exactly the http/https origins the Phase 2 content script already runs
// on; no webNavigation/tabs/history permission is added.

const WARNING_RULE_ID_BASE = 500000;
const WARNING_PRIORITY = 100;
const SESSION_ALLOW_PRIORITY = 20000;

let maliciousDataPromise = null;
function getMaliciousData() {
  if (!maliciousDataPromise) {
    maliciousDataPromise = fetch(chrome.runtime.getURL('malicious-data.json'))
      .then((res) => res.json())
      .catch((err) => { maliciousDataPromise = null; throw err; });
  }
  return maliciousDataPromise;
}

let popupHostsPromise = null;
function getPopupHosts() {
  if (!popupHostsPromise) {
    popupHostsPromise = fetch(chrome.runtime.getURL('rules/popup.json'))
      .then((res) => res.json())
      .then((rules) => {
        const hosts = new Set();
        for (const rule of rules) {
          if (rule.action.type === 'block' && rule.condition.requestDomains) {
            rule.condition.requestDomains.forEach((d) => hosts.add(d));
          }
        }
        return hosts;
      })
      .catch((err) => { popupHostsPromise = null; throw err; });
  }
  return popupHostsPromise;
}

async function buildWarningRules() {
  const dataset = await getMaliciousData();
  const domains = dataset.domains.map((entry) => entry.d);
  const warningUrl = chrome.runtime.getURL('warning.html');
  const rules = [];
  let skipped = 0;
  const addChunk = async (chunk) => {
    const regex = warningRedirectRegex(chunk);
    // requireCapturing matters: the redirect substitution uses group 1,
    // and capturing compiles to more memory than the plain check reports.
    const support = await chrome.declarativeNetRequest.isRegexSupported(
      { regex, requireCapturing: true });
    if (!support.isSupported) {
      if (chunk.length === 1) { skipped += 1; return; }
      const mid = Math.floor(chunk.length / 2);
      await addChunk(chunk.slice(0, mid));
      await addChunk(chunk.slice(mid));
      return;
    }
    rules.push({
      id: WARNING_RULE_ID_BASE + rules.length,
      priority: WARNING_PRIORITY,
      action: {
        type: 'redirect',
        redirect: { regexSubstitution: `${warningUrl}?target=\\1` },
      },
      condition: { regexFilter: regex, resourceTypes: ['main_frame'] },
    });
  };
  for (const chunk of chunkDomains(domains)) await addChunk(chunk);
  return { rules, skipped, domainCount: domains.length };
}

let warningSyncPromise = null;
function syncWarningRedirectRules() {
  if (!warningSyncPromise) {
    warningSyncPromise = (async () => {
      const { rules, skipped, domainCount } = await buildWarningRules();
      const existing = await chrome.declarativeNetRequest.getDynamicRules();
      const staleIds = existing
        .filter((r) => r.id >= WARNING_RULE_ID_BASE)
        .map((r) => r.id);
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: staleIds,
        addRules: rules,
      });
      const info = { ruleCount: rules.length, skipped, domainCount, at: Date.now() };
      await chrome.storage.session.set({ warningRuleInfo: info });
      return info;
    })().catch((err) => { warningSyncPromise = null; throw err; });
  }
  return warningSyncPromise;
}

// Session allows: DNR session rules + a record in storage.session. Both
// are cleared by the browser when the session ends, so the warning
// returns next session by construction.
async function getSessionAllows() {
  const stored = await chrome.storage.session.get('sessionAllows');
  return sanitizeSessionAllows(stored.sessionAllows);
}

async function grantSessionAllow(host, reason) {
  const allows = await getSessionAllows();
  if (allows[host]) return allows;
  const stored = await chrome.storage.session.get('nextSessionRuleId');
  const firstId = Number.isInteger(stored.nextSessionRuleId) ? stored.nextSessionRuleId : 1;
  const rules = [
    {
      id: firstId,
      priority: SESSION_ALLOW_PRIORITY,
      action: { type: 'allow' },
      condition: { requestDomains: [host], resourceTypes: ['main_frame', 'sub_frame'] },
    },
    {
      id: firstId + 1,
      priority: SESSION_ALLOW_PRIORITY,
      action: { type: 'allow' },
      condition: { initiatorDomains: [host] },
    },
  ];
  await chrome.declarativeNetRequest.updateSessionRules({ addRules: rules });
  allows[host] = { reason, at: Date.now(), ruleIds: rules.map((r) => r.id) };
  await chrome.storage.session.set({
    sessionAllows: allows,
    nextSessionRuleId: firstId + rules.length,
  });
  return allows;
}

async function removeSessionAllow(host) {
  const allows = await getSessionAllows();
  const record = allows[host];
  if (record?.ruleIds?.length) {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: record.ruleIds });
  }
  delete allows[host];
  await chrome.storage.session.set({ sessionAllows: allows });
  return allows;
}

async function bumpCategoryStat(category) {
  const state = await getState();
  const stats = state.stats;
  const today = new Date().toISOString().slice(0, 10);
  stats.totalBlocked += 1;
  stats.byDay[today] = (stats.byDay[today] ?? 0) + 1;
  stats.byCategory[category] = (stats.byCategory[category] ?? 0) + 1;
  await setState({ stats });
}

// Redirect-chain tracking from content-script top-frame load reports.
// In-memory per tab (a worker restart simply resets chains) plus the
// last safe URL per tab in session storage for the warning page's
// Go back safely action. No browsing history is stored: one URL per
// open tab, session only.
const navChains = new Map(); // tabId -> [{host, t}]
const redirectCooldown = new Map(); // tabId -> timestamp

async function handleNavReport(tabId, rawUrl) {
  const validated = validateWarningTarget(rawUrl);
  if (!validated.ok || !Number.isInteger(tabId)) return { flagged: false };
  const { url, hostname } = validated;
  const [state, dataset, popupHosts, allows] = await Promise.all([
    getState(), getMaliciousData(), getPopupHosts(), getSessionAllows(),
  ]);
  const paused = state.pausedSites.some((h) => hostMatchesDomain(hostname, h));
  const malicious = maliciousLookup(dataset, hostname);
  if (paused || allows[hostname]) {
    navChains.delete(tabId);
    await setLastSafe(tabId, url);
    return { flagged: false, paused };
  }
  if (malicious) {
    // The DNR redirect rule sends this navigation to the warning page;
    // never record it as a safe place to return to.
    navChains.delete(tabId);
    return { flagged: false, malicious: malicious.category };
  }
  const now = Date.now();
  const entries = [...(navChains.get(tabId) ?? []), { host: hostname, t: now }]
    .filter((e) => now - e.t <= 30000)
    .slice(-12);
  navChains.set(tabId, entries);
  const isBadHost = (host) => Boolean(maliciousLookup(dataset, host)) || popupHosts.has(host);
  const verdict = evaluateRedirectChain(entries, siteModeFor(state, hostname), isBadHost);
  if (!verdict.flagged) {
    await setLastSafe(tabId, url);
    return { flagged: false, hops: verdict.hops };
  }
  if (now - (redirectCooldown.get(tabId) ?? 0) < 30000) {
    return { flagged: true, alreadyWarned: true, hops: verdict.hops };
  }
  redirectCooldown.set(tabId, now);
  navChains.delete(tabId);
  const stored = await chrome.storage.session.get('redirectFlags');
  const flags = stored.redirectFlags ?? {};
  flags[hostname] = { at: now, hops: verdict.hops, hosts: verdict.hosts };
  await chrome.storage.session.set({ redirectFlags: flags });
  await bumpCategoryStat('redirects');
  const warningUrl = `${chrome.runtime.getURL('warning.html')}?reason=redirect&target=${encodeURIComponent(url)}`;
  await chrome.tabs.update(tabId, { url: warningUrl });
  return { flagged: true, hops: verdict.hops, hosts: verdict.hosts };
}

async function setLastSafe(tabId, url) {
  const stored = await chrome.storage.session.get('lastSafeByTab');
  const map = stored.lastSafeByTab ?? {};
  map[tabId] = url;
  await chrome.storage.session.set({ lastSafeByTab: map });
}

function isExtensionPage(sender, page) {
  return sender.id === chrome.runtime.id
    && typeof sender.url === 'string'
    && sender.url.startsWith(chrome.runtime.getURL(page));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const auth = authorizeMessage(message?.type, {
        id: sender.id, url: sender.url, tabId: sender.tab?.id,
      }, chrome.runtime.id);
      if (!auth.ok) throw new Error(auth.error);
      const senderHost = auth.senderHost;
      if (message.type === 'setMode') {
        const mode = message.mode === 'max' ? 'max' : 'balanced';
        if (message.host) {
          // Per-site mode: choosing Balanced/Max also unpauses the site.
          const host = String(message.host).trim().toLowerCase();
          if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
          await unpauseSite(host);
          const current = await getState();
          const siteModes = { ...current.siteModes, [host]: mode };
          const state = await setState({ siteModes });
          await resyncSiteMaxRules();
          sendResponse({ ok: true, state, siteMax: await syncSiteMaxRules() });
        } else {
          // Global default mode (dashboard Settings).
          const state = await setState({ mode });
          await applyMode(mode);
          await resyncSiteMaxRules();
          sendResponse({ ok: true, state, siteMax: await syncSiteMaxRules() });
        }
      } else if (message.type === 'clearSiteMode') {
        const host = String(message.host ?? '').trim().toLowerCase();
        if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
        const current = await getState();
        const siteModes = { ...current.siteModes };
        delete siteModes[host];
        const state = await setState({ siteModes });
        await resyncSiteMaxRules();
        sendResponse({ ok: true, state, siteMax: await syncSiteMaxRules() });
      } else if (message.type === 'getSiteMaxInfo') {
        sendResponse({ ok: true, siteMax: await syncSiteMaxRules() });
      } else if (message.type === 'pauseSite') {
        const state = await pauseSite(message.host);
        await resyncSiteMaxRules();
        sendResponse({ ok: true, state });
      } else if (message.type === 'unpauseSite') {
        const state = await unpauseSite(message.host);
        await resyncSiteMaxRules();
        sendResponse({ ok: true, state });
      } else if (message.type === 'setTheme') {
        const theme = message.theme === 'light' ? 'light' : 'dark';
        sendResponse({ ok: true, state: await setState({ theme }) });
      } else if (message.type === 'resetStats') {
        sendResponse({ ok: true, state: await setState({ stats: { totalBlocked: 0, byDay: {}, byCategory: {} } }) });
      } else if (message.type === 'setOnboardingSeen') {
        sendResponse({ ok: true, state: await setState({ onboardingSeen: true }) });
      } else if (message.type === 'resetAll') {
        // Dashboard requires an inline two-step confirm before sending
        // this. Theme is kept; everything else returns to defaults and
        // dynamic pause rules are removed to match.
        const current = await getState();
        const existing = await chrome.declarativeNetRequest.getDynamicRules();
        const pauseIds = existing
          .filter((r) => r.id < SITE_MAX_ID_BASE)
          .map((r) => r.id);
        if (pauseIds.length) {
          await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: pauseIds });
        }
        const state = await setState({
          mode: 'balanced', siteModes: {}, pausedSites: [], pausedRuleIds: {},
          customRules: [], onboardingSeen: false,
          stats: { totalBlocked: 0, byDay: {}, byCategory: {} },
        });
        await applyMode('balanced');
        await resyncSiteMaxRules();
        sendResponse({ ok: true, state, keptTheme: current.theme });
      } else if (message.type === 'getState') {
        sendResponse({ ok: true, state: await getState() });
      } else if (message.type === 'getCosmetic') {
        const host = String(message.hostname ?? '').toLowerCase();
        if (!isValidHostname(host)) throw new Error('invalid hostname');
        if (senderHost && host !== senderHost) throw new Error('hostname does not match sender');
        sendResponse({ ok: true, cosmetic: await cosmeticForHost(host) });
      } else if (message.type === 'addCustomRule') {
        if (senderHost && String(message.hostname ?? '').toLowerCase() !== senderHost) {
          throw new Error('custom rule hostname does not match sender');
        }
        const { state, rule, duplicate } = await addCustomRule(message);
        sendResponse({ ok: true, state, rule, duplicate });
      } else if (message.type === 'updateCustomRule') {
        const state = await getState();
        const rule = state.customRules.find((r) => r.id === message.id);
        if (!rule) throw new Error('Custom rule not found.');
        const next = { ...rule };
        if (message.selector !== undefined) {
          const problem = validateSelector(String(message.selector).trim());
          if (problem) throw new Error(problem);
          next.selector = String(message.selector).trim();
        }
        if (message.enabled !== undefined) next.enabled = Boolean(message.enabled);
        const customRules = state.customRules.map((r) => (r.id === message.id ? next : r));
        sendResponse({ ok: true, state: await setState({ customRules }), rule: next });
      } else if (message.type === 'deleteCustomRule') {
        const state = await getState();
        if (senderHost) {
          const target = state.customRules.find((r) => r.id === message.id);
          if (!target || !hostMatchesDomain(senderHost, target.hostname)) {
            throw new Error('custom rule does not belong to sender site');
          }
        }
        const customRules = state.customRules.filter((r) => r.id !== message.id);
        sendResponse({ ok: true, state: await setState({ customRules }) });
      } else if (message.type === 'importState') {
        const validation = validateImport(message.data);
        if (!validation.ok) throw new Error(validation.errors.join(' '));
        const strategy = message.strategy === 'replace' ? 'replace' : 'merge';
        const merged = applyImport(await getState(), validation.value, strategy);
        await setState({
          mode: merged.mode, theme: merged.theme,
          pausedSites: merged.pausedSites, customRules: merged.customRules,
          siteModes: merged.siteModes ?? {},
        });
        await applyMode(merged.mode);
        await syncPausedRules();
        await resyncSiteMaxRules();
        sendResponse({ ok: true, state: await getState(), strategy });
      } else if (message.type === 'pauseSiteValidated') {
        const host = String(message.host ?? '').trim().toLowerCase();
        if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
        sendResponse({ ok: true, state: await pauseSite(host) });

      } else if (message.type === 'navReport') {
        const tabId = sender.tab?.id;
        const reported = validateWarningTarget(message.url);
        if (!reported.ok || reported.hostname !== senderHost) {
          throw new Error('navReport URL does not match sender');
        }
        sendResponse({ ok: true, ...(await handleNavReport(tabId, message.url)) });
      } else if (message.type === 'clickReport') {
        // A trusted user click resets the redirect chain for this tab:
        // user-driven navigation is not an abusive redirect chain.
        if (Number.isInteger(sender.tab?.id)) navChains.delete(sender.tab.id);
        sendResponse({ ok: true });
      } else if (message.type === 'metaRefreshCheck') {
        const validated = validateWarningTarget(message.url);
        if (!validated.ok) { sendResponse({ ok: true, block: false }); return; }
        const [state, dataset, allows] = await Promise.all([
          getState(), getMaliciousData(), getSessionAllows(),
        ]);
        const paused = state.pausedSites.some(
          (h) => hostMatchesDomain(validated.hostname, h));
        const hit = maliciousLookup(dataset, validated.hostname);
        sendResponse({
          ok: true,
          block: Boolean(hit) && !paused && !allows[validated.hostname],
          category: hit?.category ?? null,
        });
      } else if (message.type === 'metaRefreshBlocked') {
        await bumpCategoryStat('redirects');
        sendResponse({ ok: true });
      } else if (message.type === 'warningShown') {
        if (!isExtensionPage(sender, 'warning.html')) throw new Error('warning page only');
        const validated = validateWarningTarget(message.target);
        if (!validated.ok) throw new Error(validated.error);
        const dataset = await getMaliciousData();
        const hit = maliciousLookup(dataset, validated.hostname);
        if (hit) await bumpCategoryStat(hit.category);
        sendResponse({ ok: true, hit });
      } else if (message.type === 'proceedWarning') {
        if (!isExtensionPage(sender, 'warning.html')) throw new Error('warning page only');
        const validated = validateWarningTarget(message.target);
        if (!validated.ok) throw new Error(validated.error);
        const dataset = await getMaliciousData();
        const hit = maliciousLookup(dataset, validated.hostname);
        const stored = await chrome.storage.session.get('redirectFlags');
        const redirectFlagged = Boolean(stored.redirectFlags?.[validated.hostname]);
        if (!hit && !redirectFlagged) {
          throw new Error('Refused: this domain was not flagged by the shield.');
        }
        const reason = hit ? hit.category : 'redirect';
        const allows = await grantSessionAllow(validated.hostname, reason);
        sendResponse({ ok: true, url: validated.url, hostname: validated.hostname, allows });
      } else if (message.type === 'getSessionAllows') {
        sendResponse({ ok: true, allows: await getSessionAllows() });
      } else if (message.type === 'removeSessionAllow') {
        const host = String(message.host ?? '').trim().toLowerCase();
        if (!isValidHostname(host)) throw new Error(`Invalid hostname: ${host || '(empty)'}`);
        sendResponse({ ok: true, allows: await removeSessionAllow(host) });
      } else if (message.type === 'getLastSafe') {
        const stored = await chrome.storage.session.get('lastSafeByTab');
        const url = stored.lastSafeByTab?.[message.tabId] ?? null;
        const validated = url ? validateWarningTarget(url) : { ok: false };
        sendResponse({ ok: true, url: validated.ok ? validated.url : null });
      } else if (message.type === 'getPhase3Info') {
        const info = await syncWarningRedirectRules();
        sendResponse({
          ok: true,
          warningRules: info,
          allows: await getSessionAllows(),
        });
      } else {
        sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    }
  })();
  return true; // async response
});

// ---- Badge + local stats (feedback API) ----
// getMatchedRules needs declarativeNetRequestFeedback. Counts are matched
// rules, so they can undercount (e.g. cached or service-worker responses);
// the UI says so honestly.

let lastBadgeCallAt = 0;
async function updateBadge(tabId) {
  // getMatchedRules quota is shared with the popup count; throttle badge
  // refreshes so opening the popup can still read its numbers.
  const now = Date.now();
  if (now - lastBadgeCallAt < 30000) return;
  lastBadgeCallAt = now;
  try {
    const { rulesMatchedInfo } = await chrome.declarativeNetRequest.getMatchedRules({ tabId });
    const meta = await getRulesMeta();
    const blocked = rulesMatchedInfo.filter(
      (info) => categoryForRule(meta, info.rule.rulesetId, info.rule.ruleId) !== 'fixes',
    ).length;
    await chrome.action.setBadgeText({ tabId, text: blocked ? String(blocked) : '' });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#6d28d9' });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    }
  } catch {
    // Tab may be gone or feedback unavailable; badge is best-effort.
  }
}

// Badge refreshes only on tab activation (throttled above): updating on
// every page load burns the shared getMatchedRules quota and starves the
// popup count, which matters more.
chrome.tabs.onActivated.addListener(({ tabId }) => updateBadge(tabId));

// onRuleMatchedDebug only fires for unpacked extensions. In a packed build
// total stats therefore stay at whatever was counted while unpacked; the
// dashboard labels this limit instead of inventing numbers.
let pendingStats = [];
let statsTimer = null;

async function flushStats() {
  statsTimer = null;
  if (!pendingStats.length) return;
  const batch = pendingStats;
  pendingStats = [];
  const meta = await getRulesMeta();
  const state = await getState();
  const stats = state.stats;
  const today = new Date().toISOString().slice(0, 10);
  for (const info of batch) {
    const category = categoryForRule(meta, info.rule.rulesetId, info.rule.ruleId);
    if (category === 'fixes') continue;
    stats.totalBlocked += 1;
    stats.byDay[today] = (stats.byDay[today] ?? 0) + 1;
    stats.byCategory[category] = (stats.byCategory[category] ?? 0) + 1;
  }
  // Keep at most 90 days of history (matches normalizeState cap).
  const days = Object.keys(stats.byDay).sort();
  for (const day of days.slice(0, Math.max(0, days.length - 90))) delete stats.byDay[day];
  await setState({ stats });
}

if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
  chrome.declarativeNetRequest.onRuleMatchedDebug.addListener((info) => {
    if (info.rule.rulesetId === '_dynamic') return; // our own pause allows
    pendingStats.push(info);
    if (pendingStats.length >= 50) flushStats().catch(() => {});
    else if (!statsTimer) statsTimer = setTimeout(() => flushStats().catch(() => {}), 2000);
  });
}
