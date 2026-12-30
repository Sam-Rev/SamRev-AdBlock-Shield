// SamRev AdBlocker Shield - Phase 1 build.
// Compiles the pinned lists in lists/ into Balanced (core) and Max (extra)
// declarativeNetRequest rulesets inside extension/rules/, writes the list
// lock file, rules metadata for stats categories, and a compile report.
// Run: node tools/build-phase1.mjs

import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { compileLists, splitIntoRulesets, validateRules } from './rules-compiler/compiler.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listsDir = join(root, 'lists');

const UASSETS = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters';
const LIST_DEFS = [
  {
    name: 'EasyList', category: 'ads', license: 'GPL-3.0 or CC BY-SA 3.0',
    purpose: 'Ads',
    files: [{ file: 'easylist.txt', url: 'https://easylist-downloads.adblockplus.org/easylist.txt' }],
  },
  {
    name: 'EasyPrivacy', category: 'trackers', license: 'GPL-3.0 or CC BY-SA 3.0',
    purpose: 'Trackers',
    files: [{ file: 'easyprivacy.txt', url: 'https://easylist-downloads.adblockplus.org/easyprivacy.txt' }],
  },
  {
    name: 'uBlock filters', category: 'ads', license: 'GPL-3.0-or-later',
    purpose: 'Ads, anti-adblock and site fixes (main file plus its !#include subfiles)',
    files: ['filters', 'filters-general', 'filters-2020', 'filters-2021', 'filters-2022',
      'filters-2023', 'filters-2024', 'filters-2025', 'filters-2026', 'filters-2027',
      'ubo-link-shorteners', 'filters-mobile']
      .map((f) => ({ file: `ublock-${f}.txt`, url: `${UASSETS}/${f}.txt` })),
  },
  {
    name: 'uBlock filters - Privacy', category: 'trackers', license: 'GPL-3.0-or-later',
    purpose: 'Trackers and privacy (its resource-abuse include is compiled as its own list)',
    files: [{ file: 'ublock-privacy.txt', url: `${UASSETS}/privacy.txt` }],
  },
  {
    name: 'uBlock filters - Unbreak', category: 'fixes', license: 'GPL-3.0-or-later',
    purpose: 'Site-breakage fixes and badfilters',
    files: [{ file: 'ublock-unbreak.txt', url: `${UASSETS}/unbreak.txt` }],
  },
  {
    name: 'uBlock filters - Quick fixes', category: 'ads', license: 'GPL-3.0-or-later',
    purpose: 'Immediate temporary fixes',
    files: [{ file: 'ublock-quick-fixes.txt', url: `${UASSETS}/quick-fixes.txt` }],
  },
  {
    name: 'uBlock filters - Badware risks', category: 'malicious', license: 'GPL-3.0-or-later',
    purpose: 'Malware, scam and fake-download domains',
    files: [{ file: 'ublock-badware.txt', url: `${UASSETS}/badware.txt` }],
  },
  {
    name: 'uBlock filters - Resource abuse', category: 'miners', license: 'GPL-3.0-or-later',
    purpose: 'CPU/bandwidth abuse and miner scripts',
    files: [{ file: 'ublock-resource-abuse.txt', url: `${UASSETS}/resource-abuse.txt` }],
  },
  {
    name: 'NoCoin', category: 'miners', license: 'MIT',
    purpose: 'Crypto miners (main file plus uBlock include)',
    files: [
      { file: 'nocoin.txt', url: 'https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt' },
      { file: 'nocoin-ublock.txt', url: 'https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin-ublock.txt' },
    ],
  },
];

function headerValue(text, key) {
  const m = text.match(new RegExp(`^!\\s*${key}:\\s*(.+)$`, 'mi'));
  return m ? m[1].trim() : null;
}

const downloadDate = new Date().toISOString().slice(0, 10);
const lock = { generated: downloadDate, note: 'Pinned Phase 1 list snapshots. Peter Lowe and URLhaus intentionally not used (Phase 0 license audit).', lists: [] };
const compileInput = [];

for (const def of LIST_DEFS) {
  const texts = [];
  const fileEntries = [];
  for (const { file, url } of def.files) {
    const path = join(listsDir, file);
    const buf = readFileSync(path);
    const text = buf.toString('utf8');
    if (buf.length < 50 || !(text.includes('||') || text.includes('##') || text.includes('! Title:'))) throw new Error(`${file} does not look like a filter list`);
    texts.push(text);
    fileEntries.push({
      file,
      url,
      bytes: statSync(path).size,
      sha256: createHash('sha256').update(buf).digest('hex'),
      title: headerValue(text, 'Title'),
      version: headerValue(text, 'Version'),
      lastModified: headerValue(text, 'Last modified'),
    });
  }
  lock.lists.push({
    name: def.name, category: def.category, license: def.license,
    purpose: def.purpose, downloadDate, files: fileEntries,
  });
  compileInput.push({ name: def.name, category: def.category, text: texts.join('\n') });
}

const { results, allRules, badfilterTargetCount } = compileLists(compileInput);
const { core, max, dropped } = splitIntoRulesets(allRules, { coreCap: 18000, maxCap: 9500 });

const coreErrors = validateRules(core.rules);
const maxErrors = validateRules(max.rules);
if (coreErrors.length || maxErrors.length) {
  console.error('Validation errors:', [...coreErrors.slice(0, 20), ...maxErrors.slice(0, 20)]);
  process.exit(1);
}

mkdirSync(join(root, 'extension/rules'), { recursive: true });
mkdirSync(join(root, 'phase1'), { recursive: true });
writeFileSync(join(listsDir, 'lists.lock.json'), JSON.stringify(lock, null, 2));
writeFileSync(join(root, 'extension/rules/core.json'), JSON.stringify(core.rules));
writeFileSync(join(root, 'extension/rules/max.json'), JSON.stringify(max.rules));

const unsupportedByReason = (report) => {
  const counts = {};
  for (const u of report.unsupported) counts[u.reason] = (counts[u.reason] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
};

const meta = {
  generated: downloadDate,
  budget: { guaranteedStatic: 30000, coreCap: 18000, maxCap: 9500, combinedCap: 27500 },
  rulesets: {
    core: { rules: core.rules.length, ranges: core.ranges },
    max: { rules: max.rules.length, ranges: max.ranges },
  },
  droppedBeyondBudget: dropped.length,
  lists: lock.lists.map((l) => ({
    name: l.name, category: l.category, license: l.license, purpose: l.purpose,
    version: l.files[0].version ?? (l.files[0].lastModified && !l.files[0].lastModified.includes('%') ? l.files[0].lastModified : `pinned ${downloadDate}`),
    lastModified: l.files[0].lastModified,
    files: l.files.length,
    bytes: l.files.reduce((sum, f) => sum + f.bytes, 0),
  })),
};
writeFileSync(join(root, 'extension/rules-meta.json'), JSON.stringify(meta, null, 2));

const compileReport = {
  generated: downloadDate,
  badfilterTargets: badfilterTargetCount,
  poolRules: allRules.length,
  coreRules: core.rules.length,
  maxRules: max.rules.length,
  droppedBeyondBudget: dropped.length,
  droppedByCategory: dropped.reduce((acc, r) => {
    const c = r._meta?.category ?? 'other';
    acc[c] = (acc[c] ?? 0) + 1;
    return acc;
  }, {}),
  validationErrors: 0,
  perList: results.map(({ name, category, report }) => ({
    name,
    category,
    totalLines: report.totalLines,
    comments: report.comments,
    droppedByPreprocessor: report.droppedByPreprocessor,
    includes: report.includes,
    networkFilters: report.networkFilters,
    cosmeticFilters: report.cosmeticFilters,
    cosmeticExceptions: report.cosmeticExceptions,
    cosmeticOptionFilters: report.cosmeticOptionFilters,
    scriptlets: report.scriptlets,
    proceduralCosmetic: report.proceduralCosmetic,
    popupFilters: report.popupFilters,
    duplicatesRemoved: report.duplicatesRemoved,
    badfilterLines: report.badfilterLines,
    badfiltersApplied: report.badfiltersApplied,
    groupedHostFilters: report.groupedHostFilters,
    dnrRulesGenerated: report.dnrRules,
    unsupportedTotal: report.unsupported.length,
    unsupportedByReason: unsupportedByReason(report),
  })),
};
writeFileSync(join(root, 'phase1/compile-report.json'), JSON.stringify(compileReport, null, 2));

console.log(`pool=${allRules.length} core=${core.rules.length} max=${max.rules.length} dropped=${dropped.length} badfilterTargets=${badfilterTargetCount}`);
for (const l of compileReport.perList) {
  console.log(`${l.name}: lines=${l.totalLines} network=${l.networkFilters} cosmetic=${l.cosmeticFilters} scriptlets=${l.scriptlets} dup=${l.duplicatesRemoved} unsupported=${l.unsupportedTotal} dnr=${l.dnrRulesGenerated}`);
}
