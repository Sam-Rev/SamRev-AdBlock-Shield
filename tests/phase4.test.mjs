// Phase 4 unit tests: scriptlet validation/injection resistance,
// per-site mode migration, procedural parsing, annoyance compile split,
// tracking-parameter rules, and scriptlet dataset compilation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateScriptletCall, parseScriptletCall, splitScriptletArgs,
  parseProceduralSelector, siteModeFor, normalizeState, buildExport,
  validateImport, applyImport, scriptletsForHost, proceduralForHost,
  SCRIPTLET_SPECS,
} from '../extension/shared.js';
import { compileCosmetic } from '../tools/cosmetic-compiler.mjs';
import { compileScriptlets } from '../tools/scriptlet-compiler.mjs';
import { compileLists, validateRules } from '../tools/rules-compiler/compiler.mjs';

test('scriptlet registry accepts well-formed curated calls', () => {
  assert.equal(validateScriptletCall('set', ['config.adblock', 'false']), null);
  assert.equal(validateScriptletCall('aopr', ['Date.prototype.toUTCString']), null);
  assert.equal(validateScriptletCall('acs', ['fetch', '_0x', '/^data:/']), null);
  assert.equal(validateScriptletCall('aeld', ['', 'pop']), null);
  assert.equal(validateScriptletCall('nobab', []), null);
  assert.equal(validateScriptletCall('json-prune', ['ads.servers.[].apiAddress']), null);
});

test('scriptlet registry rejects unknown and trusted scriptlets', () => {
  assert.match(validateScriptletCall('trusted-set-cookie', ['x', 'y']), /not in curated registry/);
  assert.match(validateScriptletCall('eval-code', ['alert(1)']), /not in curated registry/);
  assert.match(validateScriptletCall('set-cookie', ['a', 'b']), /not in curated registry/);
});

test('scriptlet validation blocks prototype pollution paths', () => {
  assert.ok(validateScriptletCall('set', ['__proto__.polluted', 'true']));
  assert.ok(validateScriptletCall('set', ['a.constructor.prototype', 'true']));
  assert.ok(validateScriptletCall('set', ['a.prototype', 'true']));
  assert.ok(validateScriptletCall('aopr', ['__proto__']));
});

test('scriptlet validation blocks code-shaped arguments', () => {
  assert.ok(validateScriptletCall('set', ['x', 'alert(1)']));
  assert.ok(validateScriptletCall('set', ['x;alert(1)', 'true']));
  assert.ok(validateScriptletCall('set', ['x', 'true', 'extra']));
  assert.ok(validateScriptletCall('nowoif', ['<script>alert(1)</script>']));
  assert.ok(validateScriptletCall('rmnt', ['div{color:red}', 'x']));
  assert.ok(validateScriptletCall('set', ['x', 'x'.repeat(301)]));
});

test('scriptlet validation rejects catastrophic regex patterns', () => {
  assert.ok(validateScriptletCall('nowoif', ['/(a+)+$/']));
  assert.ok(validateScriptletCall('nowoif', ['/[invalid/']));
  assert.equal(validateScriptletCall('nowoif', ['/pop|ads/']), null);
});

test('scriptlet arg splitting respects regex and quotes', () => {
  assert.deepEqual(splitScriptletArgs('acs, fetch, /a,b/, x'),
    ['acs', 'fetch', '/a,b/', 'x']);
  assert.deepEqual(parseScriptletCall("set, a.b, 'hi, there'"),
    { name: 'set', args: ['a.b', "'hi, there'"] });
  assert.equal(parseScriptletCall('Bad Name, x'), null);
});

test('every registry scriptlet has a tier and bounded args', () => {
  for (const [name, spec] of Object.entries(SCRIPTLET_SPECS)) {
    assert.ok(['balanced', 'max'].includes(spec.tier), name);
    assert.ok(spec.args.length <= 3, name);
  }
  assert.equal(SCRIPTLET_SPECS.aopr.tier, 'max');
  assert.equal(SCRIPTLET_SPECS.set.tier, 'balanced');
});

test('per-site mode: paused wins, then override, then global default', () => {
  const state = normalizeState({
    mode: 'balanced',
    siteModes: { 'example.com': 'max', 'news.site': 'balanced' },
    pausedSites: ['paused.example'],
  });
  assert.equal(siteModeFor(state, 'example.com'), 'max');
  assert.equal(siteModeFor(state, 'www.example.com'), 'max');
  assert.equal(siteModeFor(state, 'news.site'), 'balanced');
  assert.equal(siteModeFor(state, 'other.example'), 'balanced');
  assert.equal(siteModeFor(state, 'paused.example'), 'paused');
  const globalMax = normalizeState({ mode: 'max', siteModes: { 'a.example': 'balanced' } });
  assert.equal(siteModeFor(globalMax, 'a.example'), 'balanced');
  assert.equal(siteModeFor(globalMax, 'b.example'), 'max');
});

test('migration from 0.3.x global-mode state keeps settings', () => {
  const legacy = {
    schemaVersion: 2, mode: 'max', theme: 'light',
    pausedSites: ['keep.example'], pausedRuleIds: {}, nextDynamicRuleId: 7,
    customRules: [], stats: { totalBlocked: 5, byDay: {}, byCategory: {} },
  };
  const migrated = normalizeState(legacy);
  assert.equal(migrated.schemaVersion, 4);
  assert.equal(migrated.mode, 'max');
  assert.equal(migrated.theme, 'light');
  assert.deepEqual(migrated.pausedSites, ['keep.example']);
  assert.deepEqual(migrated.siteModes, {});
  assert.equal(migrated.stats.totalBlocked, 5);
});

test('siteModes survive export/import and invalid entries are rejected', () => {
  const state = normalizeState({
    mode: 'balanced', siteModes: { 'example.com': 'max' },
  });
  const exported = buildExport(state);
  assert.deepEqual(exported.siteModes, { 'example.com': 'max' });
  const validation = validateImport(exported);
  assert.equal(validation.ok, true);
  const replaced = applyImport(normalizeState({}), validation.value, 'replace');
  assert.deepEqual(replaced.siteModes, { 'example.com': 'max' });
  const bad = validateImport({ ...exported, siteModes: { 'bad host!': 'max' } });
  assert.equal(bad.ok, false);
  const badMode = validateImport({ ...exported, siteModes: { 'example.com': 'ultra' } });
  assert.equal(badMode.ok, false);
});

test('procedural selector subset parses has-text and upward only', () => {
  assert.deepEqual(parseProceduralSelector('div.ad:has-text(Sponsored):upward(2)'), {
    base: 'div.ad', text: 'Sponsored', regex: false, flags: '', upward: 2,
  });
  const re = parseProceduralSelector('div:has-text(/ad|promo/i)');
  assert.equal(re.regex, true);
  assert.equal(re.flags, 'i');
  assert.equal(parseProceduralSelector('div:contains(Sponsored)'), null);
  assert.equal(parseProceduralSelector('div:has-text(<b>x</b>)'), null);
  assert.equal(parseProceduralSelector('div:style(display:none)'), null);
});

test('scriptlet compiler ships curated calls and defers the rest', () => {
  const text = [
    'example.com##+js(set, adblock, false)',
    'example.com##+js(aopr, LieDetector)',
    'example.com##+js(trusted-set-cookie, x, y)',
    'example.com##+js(set, __proto__.x, true)',
    'other.example##+js(nobab)',
    'example.com#@#+js(set, adblock, false)',
  ].join('\n');
  const { dataset, totals, registry } = compileScriptlets([{ name: 'fixture', text }]);
  assert.equal(totals.scriptletFilters, 6);
  assert.equal(totals.shippedFilters, 3);
  assert.equal(totals.deferredTotal, 2);
  // Exception removed the set call for example.com.
  assert.deepEqual(dataset.sites['example.com'], [{ n: 'aopr', a: ['LieDetector'] }]);
  assert.equal(registry.find((r) => r.name === 'trusted-set-cookie').implemented, false);
});

test('scriptletsForHost respects tier and re-validates', () => {
  const dataset = {
    sites: {
      'example.com': [
        { n: 'set', a: ['adblock', 'false'] },
        { n: 'aopr', a: ['LieDetector'] },
        { n: 'evil', a: ['x'] },
        { n: 'set', a: ['__proto__.x', 'true'] },
      ],
    },
    entitySites: {},
    generic: [],
  };
  assert.deepEqual(scriptletsForHost(dataset, 'www.example.com', 'balanced'),
    [{ n: 'set', a: ['adblock', 'false'] }]);
  assert.equal(scriptletsForHost(dataset, 'example.com', 'max').length, 2);
});

test('annoyance cosmetic compile: social Max-only, cookie Balanced', () => {
  const { dataset, totals } = compileCosmetic([
    { name: 'social', maxOnly: true, text: '##.share-bar\nexample.com##.social-widget' },
    {
      name: 'annoyance',
      text: '##.cookie-banner\nexample.com##div:has-text(Subscribe now)\n##div:has-text(Ad):upward(1)',
    },
  ]);
  assert.ok(dataset.genericBalanced.includes('.cookie-banner'));
  assert.ok(!dataset.genericBalanced.includes('.share-bar'));
  assert.ok(dataset.genericMaxExtra.includes('.share-bar'));
  assert.deepEqual(dataset.sitesMax['example.com'], ['.social-widget']);
  assert.equal(totals.proceduralBalanced, 1);
  assert.equal(totals.proceduralMax, 1);
  assert.equal(proceduralForHost(dataset, 'example.com', 'balanced').length, 1);
  assert.equal(proceduralForHost(dataset, 'example.com', 'max').length, 2);
});

test('annoyance network compile dedupes against earlier lists', () => {
  const { results } = compileLists([
    { name: 'old', category: 'ads', text: '||ads.example.com^\n' },
    {
      name: 'Fanboy Annoyance', category: 'annoyances',
      text: '||ads.example.com^\n||cookie-consent.example.com^\n@@||example.com/consent.js$script\n/cookie-banner.*$script\n',
    },
  ], { compilePopup: true });
  const annoyance = results[1];
  assert.equal(annoyance.report.duplicatesRemoved, 1);
  assert.equal(annoyance.rules.length, 3);
  assert.ok(annoyance.rules.some((r) => r.action.type === 'allow'));
  assert.equal(validateRules(annoyance.rules.map((r, i) => {
    const { _meta, ...rule } = r;
    return { ...rule, id: i + 1 };
  })).length, 0);
});

test('shipped params rulesets strip tracking, never auth params', () => {
  const balanced = JSON.parse(readFileSync(
    new URL('../extension/rules/params.json', import.meta.url), 'utf8'));
  const max = JSON.parse(readFileSync(
    new URL('../extension/rules/params-max.json', import.meta.url), 'utf8'));
  const allParams = (rules) => rules.flatMap(
    (r) => r.action.redirect.transform.queryTransform.removeParams);
  const balancedParams = allParams(balanced);
  const maxParams = allParams(max);
  for (const expected of ['utm_source', 'fbclid', 'gclid']) {
    assert.ok(balancedParams.includes(expected), expected);
  }
  for (const forbidden of ['code', 'state', 'token', 'session', 'amount', 'id', 'q']) {
    assert.ok(!balancedParams.includes(forbidden), forbidden);
    assert.ok(!maxParams.includes(forbidden), forbidden);
  }
  assert.ok(maxParams.length > balancedParams.length);
  assert.ok(balanced[0].condition.excludedRequestDomains.includes('accounts.google.com'));
  assert.deepEqual(balanced[0].condition.resourceTypes, ['main_frame']);
  // Regex only matches when a listed parameter is present (no loop).
  const re = new RegExp(balanced[0].condition.regexFilter);
  assert.ok(re.test('https://example.com/?utm_source=x'));
  assert.ok(!re.test('https://example.com/?page=2&code=abc&state=xyz'));
});

test('shipped annoyance rulesets fit the guaranteed budget', () => {
  const meta = JSON.parse(readFileSync(
    new URL('../extension/rules-meta.json', import.meta.url), 'utf8'));
  const total = Object.values(meta.rulesets).reduce((s, r) => s + r.rules, 0);
  assert.ok(total <= meta.budget.guaranteedStatic, `${total} <= 30000`);
  assert.equal(meta.totalStaticRules, total);
  assert.equal(meta.reserve, meta.budget.guaranteedStatic - total);
  assert.ok(meta.rulesets.annoyance.rules > 0);
  assert.ok(meta.rulesets['annoyance-max'].rules > meta.rulesets.annoyance.rules);
  const names = meta.lists.map((l) => l.name);
  for (const expected of ['Fanboy Annoyance', 'Fanboy Social', 'EasyList Cookie']) {
    assert.ok(names.includes(expected), expected);
    assert.equal(meta.lists.find((l) => l.name === expected).license, 'CC BY 3.0');
  }
});

test('compiler refuses unscoped rule when domain option is entity-only', () => {
  const { results } = compileLists([{
    name: 'fixture', category: 'ads',
    text: '*.js|$script,1p,domain=isohuntz.*|isohunt.*\n||ads.example.com^\n',
  }]);
  assert.equal(results[0].rules.length, 1);
  assert.ok(results[0].report.unsupported.some(
    (u) => u.reason.includes('unscoped rule refused')));
});
