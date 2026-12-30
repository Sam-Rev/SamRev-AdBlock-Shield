// SamRev AdBlock Shield - Phase 4 build (Privacy and annoyance Max Shield).
// Deterministic from pinned lists in lists/:
//  1. Pins Fanboy Annoyance + Fanboy Social + EasyList Cookie in the lock
//     file (CC BY 3.0 headers verified 2026-12-30, see PHASE4-REPORT.md).
//  2. Compiles annoyance network rules (deduped against Phase 1-3 lists)
//     into Balanced (annoyance) and Max-extra (annoyance-max) rulesets.
//  3. Rebuilds the cosmetic dataset including annoyance lists; Fanboy
//     Social compiles first as Max-only so social widgets lean Max.
//  4. Compiles the curated scriptlet dataset (allowlisted names only).
//  5. Builds tracking-parameter removal rulesets (params / params-max).
//  6. Merges everything into extension/rules-meta.json.
// Run: node tools/build-phase4.mjs

import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileLists, validateRules } from './rules-compiler/compiler.mjs';
import { compileCosmetic, BALANCED_GENERIC_CAP } from './cosmetic-compiler.mjs';
import { compileScriptlets } from './scriptlet-compiler.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listsDir = join(root, 'lists');
const readList = (file) => readFileSync(join(listsDir, file), 'utf8');

const OLD_LIST_FILES = [
  ['EasyList', 'ads', ['easylist.txt']],
  ['EasyPrivacy', 'trackers', ['easyprivacy.txt']],
  ['uBlock filters', 'ads', ['filters', 'filters-general', 'filters-2020', 'filters-2021',
    'filters-2022', 'filters-2023', 'filters-2024', 'filters-2025', 'filters-2026',
    'filters-2027', 'ubo-link-shorteners', 'filters-mobile'].map((f) => `ublock-${f}.txt`)],
  ['uBlock filters - Privacy', 'trackers', ['ublock-privacy.txt']],
  ['uBlock filters - Unbreak', 'fixes', ['ublock-unbreak.txt']],
  ['uBlock filters - Quick fixes', 'ads', ['ublock-quick-fixes.txt']],
  ['uBlock filters - Badware risks', 'malicious', ['ublock-badware.txt']],
  ['uBlock filters - Resource abuse', 'miners', ['ublock-resource-abuse.txt']],
  ['NoCoin', 'miners', ['nocoin.txt', 'nocoin-ublock.txt']],
];

// New Phase 4 lists. License headers verified in the downloaded files:
// all three carry "http://creativecommons.org/licenses/by/3.0/".
const NEW_LISTS = [
  {
    name: 'Fanboy Annoyance',
    category: 'annoyances',
    license: 'CC BY 3.0',
    purpose: 'Cookie banners, newsletter/notification/app-install popups, social widgets',
    downloadDate: '2026-12-30',
    files: [{
      file: 'fanboy-annoyance.txt',
      url: 'https://easylist-downloads.adblockplus.org/fanboy-annoyance.txt',
      bytes: 1767945,
      sha256: '90b98b2c90dba6f12bbbe3165cf93afa7769a8bd8cf1fd0afcb55b98f53c1ff9',
      title: "Fanboy's Annoyance List",
      version: '202612300212',
      lastModified: '30 Dec 2026 02:12 UTC',
    }],
  },
  {
    name: 'Fanboy Social',
    category: 'annoyances',
    license: 'CC BY 3.0',
    purpose: 'Social media widgets and share buttons (Max-leaning)',
    downloadDate: '2026-12-30',
    files: [{
      file: 'fanboy-social.txt',
      url: 'https://easylist-downloads.adblockplus.org/fanboy-social.txt',
      bytes: 408143,
      sha256: '24a80f76a803e1f32b419ddc7ec468947b51b97ba4966a8810c3b3fb4d2bcffa',
      title: "Fanboy's Social Blocking List",
      version: '202612300212',
      lastModified: '30 Dec 2026 02:12 UTC',
    }],
  },
  {
    name: 'EasyList Cookie',
    category: 'annoyances',
    license: 'CC BY 3.0',
    purpose: 'Cookie consent banners (hiding only, never auto-click consent)',
    downloadDate: '2026-12-30',
    files: [{
      file: 'easylist-cookie.txt',
      url: 'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt',
      bytes: 914904,
      sha256: 'bbd02e6159155b4e87ee42f405c122faffb1d037b25e266f2d7dbdeb69d1cbe8',
      title: 'Easylist Cookie List',
      version: null,
      lastModified: '2026-12-28 21:35 UTC',
    }],
  },
];

// Refresh metadata from the pinned files on disk (Phase 7 list refresh).
for (const list of NEW_LISTS) {
  list.downloadDate = new Date().toISOString().slice(0, 10);
  for (const f of list.files) {
    const buf = readFileSync(join(listsDir, f.file));
    const text = buf.toString('utf8');
    const hv = (k) => text.match(new RegExp(`^!\\s*${k}:\\s*(.+)$`, 'mi'))?.[1].trim() ?? null;
    f.bytes = buf.length;
    f.sha256 = createHash('sha256').update(buf).digest('hex');
    f.title = hv('Title') ?? f.title;
    f.version = hv('Version');
    f.lastModified = hv('Last modified');
  }
}

// ---- 1. Lock file ----
const lock = JSON.parse(readList('lists.lock.json'));
for (const list of NEW_LISTS) {
  const i = lock.lists.findIndex((l) => l.name === list.name);
  if (i >= 0) lock.lists[i] = list; else lock.lists.push(list);
}
lock.generated = new Date().toISOString().slice(0, 10);
lock.note = 'Pinned list snapshots. Phase 1 lists pinned 2026-12-29; '
  + 'Fanboy Annoyance/Social and EasyList Cookie pinned 2026-12-30 (CC BY 3.0). '
  + 'Peter Lowe and URLhaus intentionally not used (Phase 0 license audit).';
writeFileSync(join(listsDir, 'lists.lock.json'), JSON.stringify(lock, null, 2));

// ---- 2. Annoyance network rules ----
// Compile old + new together so the shared dedupe set removes every line
// already shipped in Phase 1-3; only genuinely new annoyance rules ship.
const networkInput = [
  ...OLD_LIST_FILES.map(([name, category, files]) => ({
    name, category, text: files.map(readList).join('\n'),
  })),
  ...NEW_LISTS.map((list) => ({
    name: list.name,
    category: 'annoyances',
    text: list.files.map((f) => readList(f.file)).join('\n'),
  })),
];
const { results } = compileLists(networkInput, { compilePopup: true });
const annoyanceResults = results.filter(
  (r) => NEW_LISTS.some((l) => l.name === r.name));
const annoyanceRules = annoyanceResults.flatMap((r) => r.rules);

// Balanced-safe: every allow exception, important rules, host-anchored
// blocks, and site-scoped (initiator-restricted) pattern blocks from
// Annoyance/Cookie. Max extra: generic pattern blocks (they can match
// normal navigations to consent/newsletter paths) and all Social blocks.
const isBalancedAnnoyance = (rule) => {
  const m = rule._meta;
  if (m.allow || m.important) return true;
  if (m.source === 'Fanboy Social') return false;
  if (m.kind === 'host') return true;
  if (rule.condition.initiatorDomains?.length) return true;
  return false;
};
const finalize = (rules, category) => {
  const sorted = [...rules].sort((a, b) =>
    (b.priority - a.priority) || ((b._meta?.specificity ?? 0) - (a._meta?.specificity ?? 0)));
  sorted.forEach((rule, i) => { rule.id = i + 1; });
  return {
    rules: sorted.map(({ _meta, ...rule }) => rule),
    ranges: sorted.length ? [{ start: 1, end: sorted.length, category }] : [],
  };
};
const annoyanceBalanced = finalize(annoyanceRules.filter(isBalancedAnnoyance), 'annoyances');
const annoyanceMax = finalize(
  annoyanceRules.filter((r) => !isBalancedAnnoyance(r)), 'annoyances');

// ---- 5. Tracking-parameter removal ----
// Balanced: universal click/campaign IDs that are never functional.
// Max: extended known tracking parameters plus tracking-shaped names
// extracted from removeparam filters in the pinned lists. Auth, session
// and payment parameters are denylisted and auth hosts are excluded, so
// SSO/payment flows keep their parameters (proven by e2e fixtures).
const PARAM_DENYLIST = new Set([
  'code', 'state', 'session', 'sessionid', 'session_id', 'token', 'auth',
  'access_token', 'id_token', 'refresh_token', 'password', 'key', 'api_key',
  'signature', 'sig', 'amount', 'currency', 'order', 'order_id', 'payment',
  'id', 'q', 'query', 'search', 'page', 'lang', 'locale', 'redirect',
  'redirect_uri', 'return', 'returnurl', 'next', 'url', 'ref', 'referrer',
  'source', 'campaign', 'medium', 'term', 'content', 'name', 'email',
]);
const BALANCED_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_id', 'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid',
  'igshid', '_ga', 'yclid', 'twclid',
];
const MAX_CURATED_PARAMS = [
  'ttclid', 'wbraid', 'gbraid', 'srsltid', 'rb_clickid', 'wickedid',
  'vero_id', 'vero_conv', 'oly_anon_id', 'oly_enc_id', '__s', 'hsCtaTracking',
  'hsa_acc', 'hsa_cam', 'hsa_grp', 'hsa_ad', 'hsa_src', 'hsa_tgt', 'hsa_kw',
  'hsa_mt', 'hsa_net', 'hsa_ver', 'pk_campaign', 'pk_kwd', 'pk_source',
  'pk_medium', 'mtm_campaign', 'mtm_source', 'mtm_medium', 'mtm_keyword',
  'mtm_content', 'mtm_cid', 'matomo_campaign', 'matomo_source',
  'matomo_medium', 'spm', 'scm', 'ncid', 'cmpid', 'icid', 'soc_src',
  'soc_trk', 'share_id', 'share_source', 'share_medium', 'guccounter',
  'guce_referrer', 'guce_referrer_sig',
];
const extractedParams = new Set();
for (const list of lock.lists) {
  for (const f of list.files) {
    for (const match of readList(f.file).matchAll(/removeparam=([A-Za-z0-9_.-]+)/g)) {
      const name = match[1];
      if (/^[A-Za-z][A-Za-z0-9_]{2,40}$/.test(name)) extractedParams.add(name);
    }
  }
}
const TRACKING_SHAPE = /(click|track|campaign|clid$|_cid$|_eid$|utm_|pk_|mtm_|hsa_|vero_|sfmc_|mc_|igsh|fbclid|gclid|msclkid|yclid|adgroup|adid|affiliate|partner_id|sub_id|subid)/i;
const maxExtractedParams = [...extractedParams]
  .filter((name) => TRACKING_SHAPE.test(name)
    && !BALANCED_PARAMS.includes(name)
    && !MAX_CURATED_PARAMS.includes(name)
    && !PARAM_DENYLIST.has(name.toLowerCase()))
  .sort();
const MAX_PARAMS = [...new Set([...MAX_CURATED_PARAMS, ...maxExtractedParams])]
  .filter((name) => !PARAM_DENYLIST.has(name.toLowerCase()));

const AUTH_HOSTS = [
  'accounts.google.com', 'login.microsoftonline.com', 'appleid.apple.com',
  'login.live.com', 'auth0.com', 'okta.com',
];
function paramsRules(params, resourceTypes) {
  // Chunked: one giant alternation regex exceeds the DNR RE2 memory
  // budget for redirect rules (measured in Chromium e2e: the 79-param
  // single rule never fired, and a 12-param chunk with long names still
  // exceeded it). Chunks cap the alternation at ~100 chars.
  const rules = [];
  const chunks = [];
  let current = [];
  let currentLength = 0;
  for (const param of params) {
    if (current.length && currentLength + param.length > 100) {
      chunks.push(current);
      current = [];
      currentLength = 0;
    }
    current.push(param);
    currentLength += param.length + 1;
  }
  if (current.length) chunks.push(current);
  for (const chunk of chunks) {
    const names = chunk.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    rules.push({
      id: rules.length + 1,
      priority: 2,
      action: {
        type: 'redirect',
        redirect: { transform: { queryTransform: { removeParams: chunk } } },
      },
      condition: {
        regexFilter: `[?&](${names})=`,
        resourceTypes,
        excludedRequestDomains: AUTH_HOSTS,
      },
    });
  }
  return {
    rules,
    ranges: [{ start: 1, end: rules.length, category: 'trackers' }],
  };
}
const paramsBalanced = paramsRules(BALANCED_PARAMS, ['main_frame']);
const paramsMax = paramsRules(MAX_PARAMS, ['main_frame', 'sub_frame']);

// ---- 3. Cosmetic dataset rebuild ----
// Fanboy Social compiles before Annoyance as Max-only: identical social
// lines inside Annoyance then dedupe away instead of entering Balanced.
const cosmeticLists = [
  ...lock.lists
    .filter((l) => !NEW_LISTS.some((n) => n.name === l.name))
    .map((list) => ({
      name: list.name,
      text: list.files.map((f) => readList(f.file)).join('\n'),
    })),
  { name: 'Fanboy Social', maxOnly: true, text: readList('fanboy-social.txt') },
  { name: 'Fanboy Annoyance', text: readList('fanboy-annoyance.txt') },
  { name: 'EasyList Cookie', text: readList('easylist-cookie.txt') },
];
const cosmetic = compileCosmetic(cosmeticLists);
cosmetic.dataset.generated = '2026-12-30';

// ---- 4. Scriptlet dataset ----
const scriptletLists = lock.lists.map((list) => ({
  name: list.name,
  text: list.files.map((f) => readList(f.file)).join('\n'),
}));
const scriptlets = compileScriptlets(scriptletLists);
scriptlets.dataset.generated = '2026-12-30';

// ---- Validate + write ----
const errors = [
  ...validateRules(annoyanceBalanced.rules),
  ...validateRules(annoyanceMax.rules),
  ...validateRules(paramsBalanced.rules),
  ...validateRules(paramsMax.rules),
];
if (errors.length) {
  console.error('Validation errors:', errors.slice(0, 20));
  process.exit(1);
}
mkdirSync(join(root, 'extension/rules'), { recursive: true });
mkdirSync(join(root, 'phase4'), { recursive: true });
writeFileSync(join(root, 'extension/rules/annoyance.json'), JSON.stringify(annoyanceBalanced.rules));
writeFileSync(join(root, 'extension/rules/annoyance-max.json'), JSON.stringify(annoyanceMax.rules));
writeFileSync(join(root, 'extension/rules/params.json'), JSON.stringify(paramsBalanced.rules));
writeFileSync(join(root, 'extension/rules/params-max.json'), JSON.stringify(paramsMax.rules));
writeFileSync(join(root, 'extension/cosmetic-data.json'), JSON.stringify(cosmetic.dataset));
writeFileSync(join(root, 'extension/scriptlet-data.json'), JSON.stringify(scriptlets.dataset));

// ---- Merge rules-meta ----
const meta = JSON.parse(readFileSync(join(root, 'extension/rules-meta.json'), 'utf8'));
meta.generated = '2026-12-30';
meta.rulesets.annoyance = { rules: annoyanceBalanced.rules.length, ranges: annoyanceBalanced.ranges };
meta.rulesets['annoyance-max'] = { rules: annoyanceMax.rules.length, ranges: annoyanceMax.ranges };
meta.rulesets.params = { rules: paramsBalanced.rules.length, ranges: paramsBalanced.ranges };
meta.rulesets['params-max'] = { rules: paramsMax.rules.length, ranges: paramsMax.ranges };
meta.budget.annoyanceCap = 4000;
meta.budget.annoyanceMaxCap = 4000;
meta.budget.paramsCap = 10;
meta.budget.paramsMaxCap = 10;
for (const list of NEW_LISTS) {
  if (!meta.lists.some((l) => l.name === list.name)) {
    meta.lists.push({
      name: list.name,
      category: list.category,
      license: list.license,
      purpose: list.purpose,
      version: list.files[0].version ?? `pinned ${list.downloadDate}`,
      lastModified: list.files[0].lastModified,
      files: list.files.length,
      bytes: list.files.reduce((s, f) => s + f.bytes, 0),
    });
  }
}
const totalStatic = Object.values(meta.rulesets).reduce((s, r) => s + r.rules, 0);
meta.totalStaticRules = totalStatic;
meta.reserve = meta.budget.guaranteedStatic - totalStatic;
writeFileSync(join(root, 'extension/rules-meta.json'), JSON.stringify(meta, null, 2));

// ---- Reports ----
const unsupportedByReason = (report) => {
  const counts = {};
  for (const u of report.unsupported) counts[u.reason] = (counts[u.reason] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
};
const kindCounts = (rules) => rules.reduce((acc, r) => {
  const key = `${r._meta.kind}/${r.action.type}`;
  acc[key] = (acc[key] ?? 0) + 1;
  return acc;
}, {});

const report = {
  generated: '2026-12-30',
  annoyance: {
    perList: annoyanceResults.map(({ name, report: r, rules }) => ({
      name,
      totalLines: r.totalLines,
      networkFilters: r.networkFilters,
      cosmeticFilters: r.cosmeticFilters,
      cosmeticExceptions: r.cosmeticExceptions,
      scriptlets: r.scriptlets,
      popupFilters: r.popupFilters,
      duplicatesRemoved: r.duplicatesRemoved,
      badfiltersApplied: r.badfiltersApplied,
      rulesCompiled: rules.length,
      unsupportedTotal: r.unsupported.length,
      unsupportedByReason: unsupportedByReason(r),
    })),
    rulesCompiled: annoyanceRules.length,
    balancedRules: annoyanceBalanced.rules.length,
    balancedByKind: kindCounts(annoyanceRules.filter(isBalancedAnnoyance)),
    maxExtraRules: annoyanceMax.rules.length,
    maxByKind: kindCounts(annoyanceRules.filter((r) => !isBalancedAnnoyance(r))),
  },
  cosmetic: {
    balancedGenericCap: BALANCED_GENERIC_CAP,
    datasetBytes: statSync(join(root, 'extension/cosmetic-data.json')).size,
    totals: cosmetic.totals,
    perList: cosmetic.perList,
  },
  scriptlets: {
    datasetBytes: statSync(join(root, 'extension/scriptlet-data.json')).size,
    totals: scriptlets.totals,
    perList: scriptlets.perList,
    registry: scriptlets.registry,
  },
  params: {
    balancedParams: BALANCED_PARAMS,
    maxCuratedParams: MAX_CURATED_PARAMS,
    maxExtractedFromLists: maxExtractedParams,
    maxParamsTotal: MAX_PARAMS.length,
    extractedPlainNamesInLists: extractedParams.size,
    denylistSize: PARAM_DENYLIST.size,
    authHostsExcluded: AUTH_HOSTS,
  },
  budget: {
    guaranteedStatic: meta.budget.guaranteedStatic,
    rulesets: Object.fromEntries(
      Object.entries(meta.rulesets).map(([id, r]) => [id, r.rules])),
    totalStaticRules: totalStatic,
    reserve: meta.reserve,
    droppedBeyondBudget: 0,
  },
  validationErrors: 0,
};
writeFileSync(join(root, 'phase4/compile-report.json'), JSON.stringify(report, null, 2));

console.log(`annoyance rules=${annoyanceRules.length} balanced=${annoyanceBalanced.rules.length} max=${annoyanceMax.rules.length}`);
console.log(`cosmetic genericUnique=${cosmetic.totals.genericUniqueSelectors} balanced=${cosmetic.totals.genericBalancedSelectors} maxExtra=${cosmetic.totals.genericMaxExtraSelectors} siteDomains=${cosmetic.totals.siteDomains} sitesMaxDomains=${cosmetic.totals.siteMaxDomains} proceduralBalanced=${cosmetic.totals.proceduralBalanced} proceduralMax=${cosmetic.totals.proceduralMax} unsupported=${cosmetic.totals.unsupportedTotal}`);
console.log(`scriptlets filters=${scriptlets.totals.scriptletFilters} shipped=${scriptlets.totals.shippedFilters} deferred=${scriptlets.totals.deferredTotal} siteCalls=${scriptlets.totals.siteCalls} entityCalls=${scriptlets.totals.entityCalls}`);
console.log(`params balanced=${BALANCED_PARAMS.length} max=${MAX_PARAMS.length} (extracted ${maxExtractedParams.length})`);
console.log(`totalStatic=${totalStatic} reserve=${meta.reserve}`);
