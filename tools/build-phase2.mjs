// SamRev AdBlock Shield - Phase 2 cosmetic build.
// Compiles cosmetic filters from the pinned lists in lists/ (same snapshots
// as Phase 1, recorded in lists/lists.lock.json) into
// extension/cosmetic-data.json plus a machine-readable compile report.
// Run: node tools/build-phase2.mjs

import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCosmetic, BALANCED_GENERIC_CAP } from './cosmetic-compiler.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(join(root, 'lists/lists.lock.json'), 'utf8'));

const lists = lock.lists.map((list) => ({
  name: list.name,
  text: list.files.map((f) => readFileSync(join(root, 'lists', f.file), 'utf8')).join('\n'),
}));

const { dataset, perList, totals } = compileCosmetic(lists);
dataset.generated = lock.generated;

mkdirSync(join(root, 'phase2'), { recursive: true });
const datasetPath = join(root, 'extension/cosmetic-data.json');
writeFileSync(datasetPath, JSON.stringify(dataset));
const datasetBytes = statSync(datasetPath).size;

const report = {
  generated: lock.generated,
  listsPinned: lock.generated,
  balancedGenericCap: BALANCED_GENERIC_CAP,
  datasetBytes,
  totals,
  perList,
};
writeFileSync(join(root, 'phase2/cosmetic-compile-report.json'), JSON.stringify(report, null, 2));

console.log(`cosmeticIn=${totals.cosmeticIn} exceptionsIn=${totals.exceptionsIn} genericUnique=${totals.genericUniqueSelectors} balanced=${totals.genericBalancedSelectors} maxExtra=${totals.genericMaxExtraSelectors}`);
console.log(`siteDomains=${totals.siteDomains} siteEntries=${totals.siteSelectorEntries} entityPatterns=${totals.entityPatterns} entityEntries=${totals.entitySelectorEntries}`);
console.log(`exceptionDomains=${totals.exceptionDomains} exceptionEntries=${totals.exceptionEntries} unsupported=${totals.unsupportedTotal} datasetBytes=${datasetBytes}`);
for (const r of perList) {
  console.log(`${r.name}: cosmetic=${r.cosmeticIn} generic=${r.generic} site=${r.siteSpecific} exceptions=${r.exceptionsIn} options=${r.cosmeticOptionApplied}/${r.cosmeticOptionFilters} dup=${r.duplicatesRemoved} unsupported=${Object.values(r.unsupported).reduce((a, b) => a + b, 0)}`);
}
console.log('unsupported by reason:', JSON.stringify(totals.unsupported, null, 2));
