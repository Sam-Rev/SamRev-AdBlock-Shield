// SamRev AdBlock Shield - Phase 3 build.
// Compiles the deferred popup/popunder filters from the same pinned lists
// into Balanced (popup) and Max-extra (popup-max) DNR rulesets, extracts
// the malicious/miner host dataset used by the warning page from the
// shipped Phase 1 rulesets, merges both into rules-meta.json, and writes
// a machine-readable compile report. Deterministic from pinned lists.
// Run: node tools/build-phase3.mjs

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileLists, validateRules } from './rules-compiler/compiler.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listsDir = join(root, 'lists');

// Same list grouping as build-phase1.mjs (files only; metadata lives there).
const LIST_FILES = [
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

const compileInput = LIST_FILES.map(([name, category, files]) => ({
  name,
  category,
  text: files.map((f) => readFileSync(join(listsDir, f), 'utf8')).join('\n'),
}));

const { results, allRules } = compileLists(compileInput, { compilePopup: true });
const popupRules = allRules.filter((r) => r._meta?.popup);

// Balanced: host-anchored popup destinations + every popup exception.
// Max extra: generic path/query patterns and regex popup patterns, which
// would also match typed or normally-clicked cross-site navigations.
const balanced = popupRules.filter((r) => ['host', 'exception'].includes(r._meta.popupKind));
const maxExtra = popupRules.filter((r) => ['generic', 'regex'].includes(r._meta.popupKind));

function finalize(rules) {
  const sorted = [...rules].sort((a, b) =>
    (b.priority - a.priority) || ((b._meta?.specificity ?? 0) - (a._meta?.specificity ?? 0)));
  sorted.forEach((rule, i) => { rule.id = i + 1; });
  return {
    rules: sorted.map(({ _meta, ...rule }) => rule),
    ranges: sorted.length ? [{ start: 1, end: sorted.length, category: 'popups' }] : [],
  };
}

const popup = finalize(balanced);
const popupMax = finalize(maxExtra);
const errors = [...validateRules(popup.rules), ...validateRules(popupMax.rules)];
if (errors.length) {
  console.error('Validation errors:', errors.slice(0, 20));
  process.exit(1);
}

// ---- Malicious/miner host dataset from the shipped Phase 1 rulesets ----
// The warning page redirect rules are built from these hosts, so coverage
// is exactly what the shipped rules block at host level. Path-specific
// malicious pattern rules stay block-only (browser error page) and are
// counted honestly below.
const meta = JSON.parse(readFileSync(join(root, 'extension/rules-meta.json'), 'utf8'));
const categoryOf = (rulesetId, ruleId) => {
  for (const range of meta.rulesets[rulesetId].ranges) {
    if (ruleId >= range.start && ruleId <= range.end) return range.category;
  }
  return 'other';
};

const allowHosts = new Set();
const shipped = {};
for (const rulesetId of ['core', 'max']) {
  shipped[rulesetId] = JSON.parse(
    readFileSync(join(root, `extension/rules/${rulesetId}.json`), 'utf8'));
  for (const rule of shipped[rulesetId]) {
    if (rule.action.type === 'allow' && rule.condition.requestDomains) {
      rule.condition.requestDomains.forEach((d) => allowHosts.add(d));
    }
  }
}

const SOURCE_BY_CATEGORY = {
  malicious: 'uBlock filters - Badware risks',
  miners: 'NoCoin / uBlock Resource abuse',
};
const hostMap = new Map(); // domain -> {category, source}
const coverage = {};
for (const category of ['malicious', 'miners']) {
  coverage[category] = {
    rules: 0, blockRules: 0, allowRules: 0, hostEntries: 0,
    urlFilterRules: 0, regexRules: 0, mainFrameRules: 0,
  };
}
let pathSpecificSkipped = 0;
for (const rulesetId of ['core', 'max']) {
  for (const rule of shipped[rulesetId]) {
    const category = categoryOf(rulesetId, rule.id);
    if (!coverage[category]) continue;
    const c = coverage[category];
    c.rules += 1;
    if (rule.action.type === 'allow') { c.allowRules += 1; continue; }
    if (rule.action.type !== 'block') continue;
    c.blockRules += 1;
    const cond = rule.condition;
    if (!cond.resourceTypes || cond.resourceTypes.includes('main_frame')) c.mainFrameRules += 1;
    if (cond.requestDomains) {
      c.hostEntries += cond.requestDomains.length;
      for (const domain of cond.requestDomains) {
        if (!hostMap.has(domain)) {
          hostMap.set(domain, { category, source: SOURCE_BY_CATEGORY[category] });
        }
      }
    }
    if (cond.urlFilter) {
      c.urlFilterRules += 1;
      // Host-only anchored patterns (||host^ or ||host^$...) join the
      // warning set; path-specific patterns stay block-only.
      const m = cond.urlFilter.match(/^\|\|([a-z0-9.-]+)\^$/i)
        ?? cond.urlFilter.match(/^\|\|([a-z0-9.-]+)\/$/i);
      if (m) {
        const domain = m[1].toLowerCase();
        if (!hostMap.has(domain)) {
          hostMap.set(domain, { category, source: SOURCE_BY_CATEGORY[category] });
        }
      } else {
        pathSpecificSkipped += 1;
      }
    }
    if (cond.regexFilter) c.regexRules += 1;
  }
}

// Never redirect a host that an allow rule deliberately unbreaks.
let allowOverlapExcluded = 0;
for (const domain of [...hostMap.keys()]) {
  if (allowHosts.has(domain)) {
    hostMap.delete(domain);
    allowOverlapExcluded += 1;
  }
}

// Prune hosts already covered by a parent host in the set (the redirect
// regex matches subdomains), unless the category differs from the parent.
let subdomainRedundantPruned = 0;
for (const domain of [...hostMap.keys()]) {
  const parts = domain.split('.');
  for (let i = 1; i < parts.length - 1; i += 1) {
    const parent = parts.slice(i).join('.');
    if (hostMap.has(parent) && hostMap.get(parent).category === hostMap.get(domain).category) {
      hostMap.delete(domain);
      subdomainRedundantPruned += 1;
      break;
    }
  }
}

const domains = [...hostMap.entries()]
  .map(([d, v]) => ({ d, c: v.category, s: v.source }))
  .sort((a, b) => a.d.localeCompare(b.d));

// Redirect-rule chunking shared with the service worker: small regex
// alternation chunks stay inside the RE2 memory budget (measured in
// Chromium: chunks above ~5-8 long domains exceed it).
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
const redirectChunks = chunkDomains(domains.map((x) => x.d));

const maliciousData = {
  generated: meta.generated,
  note: 'Malicious/miner hosts extracted from shipped Phase 1 rulesets. '
    + 'Warning-page redirect rules are created dynamically by the service worker.',
  domains,
  coverage,
  pathSpecificPatternRulesBlockOnly: pathSpecificSkipped,
  allowOverlapExcluded,
  subdomainRedundantPruned,
  redirectRuleChunks: redirectChunks.length,
};

// ---- Write outputs + merge meta ----
mkdirSync(join(root, 'extension/rules'), { recursive: true });
mkdirSync(join(root, 'phase3'), { recursive: true });
writeFileSync(join(root, 'extension/rules/popup.json'), JSON.stringify(popup.rules));
writeFileSync(join(root, 'extension/rules/popup-max.json'), JSON.stringify(popupMax.rules));
writeFileSync(join(root, 'extension/malicious-data.json'), JSON.stringify(maliciousData));

meta.rulesets.popup = { rules: popup.rules.length, ranges: popup.ranges };
meta.rulesets['popup-max'] = { rules: popupMax.rules.length, ranges: popupMax.ranges };
meta.budget.popupCap = 4000;
meta.budget.popupMaxCap = 1000;
writeFileSync(join(root, 'extension/rules-meta.json'), JSON.stringify(meta, null, 2));

const unsupportedByReason = (report) => {
  const counts = {};
  for (const u of report.unsupported) counts[u.reason] = (counts[u.reason] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
};
const kindCounts = (rules) => rules.reduce((acc, r) => {
  acc[r._meta.popupKind] = (acc[r._meta.popupKind] ?? 0) + 1;
  return acc;
}, {});
const actionCounts = (rules) => rules.reduce((acc, r) => {
  acc[r.action.type] = (acc[r.action.type] ?? 0) + 1;
  return acc;
}, {});

const report = {
  generated: meta.generated,
  popupFiltersIn: results.reduce((sum, r) => sum + r.report.popupFilters, 0),
  popupRulesCompiled: popupRules.length,
  popupByKind: kindCounts(popupRules),
  popupByAction: actionCounts(popupRules),
  balancedRules: popup.rules.length,
  balancedByKind: kindCounts(balanced),
  maxExtraRules: popupMax.rules.length,
  maxExtraByKind: kindCounts(maxExtra),
  groupedHostEntries: popupRules.reduce(
    (sum, r) => sum + (r.condition.requestDomains?.length ?? 0), 0),
  popupFiltersRepresented: popupRules.reduce(
    (sum, r) => sum + (r.condition.requestDomains?.length ?? 1), 0),
  perList: results.map(({ name, report: r }) => ({
    name,
    popupFilters: r.popupFilters,
    duplicatesRemoved: r.duplicatesRemoved,
    unsupportedTotal: r.unsupported.length,
    unsupportedByReason: unsupportedByReason(r),
  })),
  malicious: {
    domains: domains.length,
    byCategory: domains.reduce((acc, x) => {
      acc[x.c] = (acc[x.c] ?? 0) + 1;
      return acc;
    }, {}),
    coverage,
    pathSpecificPatternRulesBlockOnly: pathSpecificSkipped,
    allowOverlapExcluded,
    subdomainRedundantPruned,
    redirectRuleChunks: redirectChunks.length,
  },
  validationErrors: 0,
};
writeFileSync(join(root, 'phase3/popup-compile-report.json'), JSON.stringify(report, null, 2));

console.log(`popupIn=${report.popupFiltersIn} compiled=${popupRules.length} `
  + `balanced=${popup.rules.length} maxExtra=${popupMax.rules.length} `
  + `kinds=${JSON.stringify(report.popupByKind)} actions=${JSON.stringify(report.popupByAction)}`);
console.log(`popupRepresented=${report.popupFiltersRepresented} unrepresented=${report.popupFiltersIn - report.popupFiltersRepresented}`);
console.log(`maliciousDomains=${domains.length} byCategory=${JSON.stringify(report.malicious.byCategory)} `
  + `chunks=${redirectChunks.length} pathSpecificBlockOnly=${pathSpecificSkipped} allowOverlap=${allowOverlapExcluded}`);
console.log(`coverage=${JSON.stringify(coverage)}`);
