// SamRev AdBlock Shield - Phase 2 unit tests.
// Cosmetic compile cases, selector generation, import validation,
// migration from the 0.1.1 state shape, hostname/selector validation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileCosmetic, classifySelector, genericSelectorScore, splitSelectorList,
  hostMatchesDomain, selectorsForHost,
} from '../tools/cosmetic-compiler.mjs';
import {
  normalizeState, validateImport, applyImport, buildExport,
  validateSelector, isValidHostname, normalizeHostnameInput,
  selectorForDescriptor, stableClasses,
} from '../extension/shared.js';

const fixture = [
  '##.generic-ad-slot',
  '##.ad-banner',
  'news.example.com##.sponsored-box',
  'news.example.com,blog.example.com##.promo-rail',
  'softonic.*##.bundle-promo',
  '~vip.example.com##.position-absolute',
  'shop.example.com##.deal-box',
  'shop.example.com#@#.deal-box',
  'dez.example.com#@#.ad-carousel',
  '##.ad-carousel',
  'video.example.com#?#.player:has-text(Sponsored)',
  'video.example.com##.overlay:style(display:none)',
  'video.example.com##+js(set, adblock, false)',
  '@@||tube.example.com^$generichide',
  '@@*$ghide,domain=quiet.example.com|calm.example.com',
  '@@||path.example.com/search^$generichide',
  'broken.example.com##.x[style="width:100%;height:100%"]',
  '##.generic-ad-slot',
].join('\n');

const { dataset, perList, totals } = compileCosmetic(
  [{ name: 'fixture', text: fixture }], { balancedCap: 2 },
);

test('cosmetic compile separates generic, site, entity and exceptions', () => {
  assert.equal(perList[0].generic, 4); // generic-ad-slot, ad-banner, ~vip, ad-carousel
  assert.equal(perList[0].siteSpecific, 5);
  assert.equal(perList[0].exceptionsIn, 2);
  assert.ok(dataset.sites['news.example.com'].includes('.sponsored-box'));
  assert.ok(dataset.sites['blog.example.com'].includes('.promo-rail'));
  assert.ok(dataset.entitySites['softonic.*'].includes('.bundle-promo'));
  assert.equal(totals.duplicatesRemoved, 1);
});

test('procedural has-text ships (Phase 4); style and scriptlet lines defer here', () => {
  const reasons = Object.keys(perList[0].unsupported).join(' ');
  assert.match(reasons, /:style/);
  assert.match(reasons, /scriptlet/);
  // :has-text is compiled into structured procedural entries, never as a
  // raw selector string; scriptlets ship via the Phase 4 registry dataset.
  assert.ok(!JSON.stringify(dataset).includes(':has-text'));
  assert.ok(!JSON.stringify(dataset).includes('+js('));
  const procedural = [...dataset.procedural.balanced, ...dataset.procedural.max];
  assert.ok(procedural.length >= 1);
});

test('attribute selectors with semicolons inside quotes stay valid', () => {
  assert.ok(dataset.sites['broken.example.com']
    .includes('.x[style="width:100%;height:100%"]'));
  assert.equal(classifySelector('.x[style="a:b;c:d"]'), null);
  assert.match(classifySelector('.x{display:none}'), /declaration/);
  assert.match(classifySelector('.x:not(.y'), /unbalanced/);
});

test('generichide hosts apply, path-restricted exceptions defer', () => {
  assert.ok(dataset.hideExceptions.generic.includes('tube.example.com'));
  assert.ok(dataset.hideExceptions.generic.includes('quiet.example.com'));
  assert.ok(dataset.hideExceptions.generic.includes('calm.example.com'));
  assert.ok(!dataset.hideExceptions.generic.includes('path.example.com'));
  assert.ok(Object.keys(perList[0].unsupported).some((r) => r.includes('path-restricted')));
});

test('Balanced generic is a capped safe subset, Max gets the rest', () => {
  assert.equal(dataset.genericBalanced.length, 2);
  assert.ok(dataset.genericMaxExtra.length >= 1);
  const balanced = selectorsForHost(dataset, 'random.example.org', 'balanced');
  const max = selectorsForHost(dataset, 'random.example.org', 'max');
  assert.ok(max.genericCount > balanced.genericCount);
  // Complex selectors never enter Balanced.
  assert.equal(genericSelectorScore('div > .ad'), -1);
  assert.equal(genericSelectorScore('[class*="ad"]'), -1);
  assert.ok(genericSelectorScore('.ad-banner') > genericSelectorScore('.container'));
});

test('exceptions subtract exact selectors per host', () => {
  const dez = selectorsForHost(dataset, 'dez.example.com', 'max');
  assert.ok(!dez.selectors.includes('.ad-carousel'));
  const other = selectorsForHost(dataset, 'other.example.com', 'max');
  assert.ok(other.selectors.includes('.ad-carousel'));
  const shop = selectorsForHost(dataset, 'shop.example.com', 'balanced');
  assert.ok(!shop.selectors.includes('.deal-box'));
});

test('generichide host gets site selectors but no generic', () => {
  const tube = selectorsForHost(dataset, 'www.tube.example.com', 'max');
  assert.equal(tube.genericCount, 0);
  assert.equal(tube.hideGeneric, true);
});

test('entity domains match any TLD and subdomains', () => {
  assert.ok(hostMatchesDomain('softonic.com', 'softonic.*'));
  assert.ok(hostMatchesDomain('www.softonic.co.uk', 'softonic.*'));
  assert.ok(hostMatchesDomain('read.amazon.co.uk', 'amazon.*'));
  assert.ok(!hostMatchesDomain('notsoftonic.com', 'softonic.*'));
  const soft = selectorsForHost(dataset, 'www.softonic.de', 'balanced');
  assert.ok(soft.selectors.includes('.bundle-promo'));
});

test('negative domains exclude generic selectors', () => {
  const vip = selectorsForHost(dataset, 'vip.example.com', 'max');
  assert.ok(!vip.selectors.includes('.position-absolute'));
  const other = selectorsForHost(dataset, 'other.example.com', 'max');
  assert.ok(other.selectors.includes('.position-absolute'));
});

test('selector generation prefers id, then stable classes, then ancestors', () => {
  assert.equal(selectorForDescriptor({ tag: 'div', id: 'ad-slot', classes: ['x'] }), '#ad-slot');
  assert.equal(
    selectorForDescriptor({ tag: 'div', classes: ['sponsored-box', 'css-abc1234', 'a1b2c3d4e5'] }),
    'div.sponsored-box',
  );
  assert.equal(
    selectorForDescriptor(
      { tag: 'span', classes: ['promo'] },
      [{ tag: 'aside', id: 'rail', classes: [] }],
    ),
    '#rail > span.promo',
  );
  assert.deepEqual(stableClasses(['ad-banner', 'css-1a2b3c', 'x']), ['ad-banner', 'x']);
});

test('hostname and selector validation', () => {
  assert.ok(isValidHostname('example.com'));
  assert.ok(isValidHostname('localhost'));
  assert.ok(isValidHostname('192.168.1.1'));
  assert.ok(!isValidHostname('not a host'));
  assert.ok(!isValidHostname('-bad.com'));
  assert.equal(normalizeHostnameInput('https://www.Example.com/path'), 'www.example.com');
  assert.equal(normalizeHostnameInput('example.com'), 'example.com');
  assert.equal(normalizeHostnameInput(''), null);
  assert.equal(validateSelector('.ad-banner'), null);
  assert.match(validateSelector(''), /empty/);
  assert.match(validateSelector('*'), /too broad/);
  assert.match(validateSelector('div:has-text(Ad)'), /Procedural/);
  assert.match(validateSelector('.x{color:red}'), /declaration/);
});

test('migration from 0.1.1 state shape preserves user data', () => {
  const legacy = {
    mode: 'max',
    theme: 'auto',
    pausedSites: ['Example.com', 'bad host'],
    pausedRuleIds: { 'example.com': [1, 2] },
    nextDynamicRuleId: 3,
    stats: { totalBlocked: 42, byDay: { '2026-12-29': 42 }, byCategory: { ads: 42 } },
  };
  const migrated = normalizeState(legacy);
  assert.equal(migrated.schemaVersion, 4); // Phase 4 siteModes schema
  assert.equal(migrated.mode, 'max');
  assert.equal(migrated.theme, 'auto'); // resolves once in UI, then explicit
  assert.deepEqual(migrated.pausedSites, ['example.com']);
  assert.deepEqual(migrated.customRules, []);
  assert.equal(migrated.stats.totalBlocked, 42);
  assert.equal(migrated.nextDynamicRuleId, 3);
});

test('export/import round-trip with merge and replace strategies', () => {
  const state = normalizeState({
    mode: 'max', theme: 'light', pausedSites: ['a.example.com'],
    customRules: [{
      id: 'r1', hostname: 'a.example.com', selector: '.ad', enabled: true,
      createdAt: '2026-12-29T00:00:00.000Z', source: 'picker',
    }],
    stats: { totalBlocked: 7, byDay: {}, byCategory: {} },
  });
  const exported = buildExport(state, '2026-12-29T01:00:00.000Z');
  assert.equal(exported.app, 'samrev-adblock-shield');
  assert.equal(exported.version, 1);
  assert.ok(!('stats' in exported));

  const validation = validateImport(exported);
  assert.ok(validation.ok, validation.errors.join(' '));

  const current = normalizeState({
    mode: 'balanced', theme: 'dark', pausedSites: ['b.example.com'],
    customRules: [{
      id: 'r2', hostname: 'b.example.com', selector: '.promo', enabled: true,
      createdAt: '2026-12-29T00:00:00.000Z', source: 'manual',
    }],
  });
  const merged = applyImport(current, validation.value, 'merge');
  assert.equal(merged.mode, 'balanced'); // merge keeps current settings
  assert.equal(merged.theme, 'dark');
  assert.deepEqual(merged.pausedSites, ['a.example.com', 'b.example.com']);
  assert.equal(merged.customRules.length, 2);

  const replaced = applyImport(current, validation.value, 'replace');
  assert.equal(replaced.mode, 'max');
  assert.equal(replaced.theme, 'light');
  assert.deepEqual(replaced.pausedSites, ['a.example.com']);
  assert.equal(replaced.customRules.length, 1);
});

test('invalid imports are rejected with clear errors', () => {
  assert.ok(!validateImport(null).ok);
  assert.ok(!validateImport({ app: 'other', version: 1 }).ok);
  assert.ok(!validateImport({ app: 'samrev-adblock-shield', version: 99 }).ok);
  const badRule = validateImport({
    app: 'samrev-adblock-shield', version: 1,
    settings: { mode: 'balanced', theme: 'dark' },
    pausedSites: ['not a host'],
    customRules: [{ hostname: 'x.example.com', selector: '*', enabled: true }],
  });
  assert.ok(!badRule.ok);
  assert.ok(badRule.errors.length >= 2);
});

test('legacy 0.1.x state shape imports as migration-safe payload', () => {
  const validation = validateImport({
    mode: 'balanced', theme: 'auto', pausedSites: ['example.com'],
    stats: { totalBlocked: 5 },
  });
  assert.ok(validation.ok, validation.errors.join(' '));
  assert.equal(validation.value.legacy, true);
  assert.deepEqual(validation.value.pausedSites, ['example.com']);
  assert.deepEqual(validation.value.customRules, []);
});

test('comma selector lists split at top level only', () => {
  assert.deepEqual(splitSelectorList('.a, .b > .c'), ['.a', '.b > .c']);
  assert.deepEqual(splitSelectorList('div:is(.a, .b), [data-x="a,b"]'),
    ['div:is(.a, .b)', '[data-x="a,b"]']);
  assert.match(classifySelector('^script.pmc'), /caret/);
});
