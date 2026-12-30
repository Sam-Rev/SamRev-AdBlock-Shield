// Phase 6 hardening regression tests: message authorization, hostile
// state/import fuzz, selector breakout, dynamic ID allocation, YouTube
// prune fuzz, and upgrade migration fixtures from every shipped version.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeMessage, allocateDynamicRuleIds, normalizeState, validateImport,
  validateSelector, sanitizeCustomRule, validateScriptletCall,
  validateWarningTarget, pruneYouTubeAds, MAX_PAUSED_SITES,
} from '../extension/shared.js';

const EXT = 'abcdefghijklmnopabcdefghijklmnop';
const extPage = { id: EXT, url: `chrome-extension://${EXT}/dashboard.html`, tabId: 7 };
const popup = { id: EXT, url: `chrome-extension://${EXT}/popup.html`, tabId: undefined };
const content = { id: EXT, url: 'https://news.example/article', tabId: 9 };
const foreign = { id: 'other-extension', url: `chrome-extension://${EXT}/dashboard.html`, tabId: 7 };

test('privileged messages are extension-page only', () => {
  for (const type of ['resetAll', 'importState', 'setMode', 'pauseSite', 'getState', 'setTheme']) {
    assert.equal(authorizeMessage(type, extPage, EXT).ok, true, type);
    assert.equal(authorizeMessage(type, popup, EXT).ok, true, type);
    assert.equal(authorizeMessage(type, content, EXT).ok, false, type);
    assert.equal(authorizeMessage(type, foreign, EXT).ok, false, type);
  }
});

test('content messages require a web tab sender and expose its host', () => {
  for (const type of ['getCosmetic', 'navReport', 'clickReport', 'metaRefreshCheck']) {
    const res = authorizeMessage(type, content, EXT);
    assert.equal(res.ok, true, type);
    assert.equal(res.senderHost, 'news.example');
    assert.equal(authorizeMessage(type, extPage, EXT).ok, false, type);
  }
  assert.equal(authorizeMessage('addCustomRule', content, EXT).senderHost, 'news.example');
  assert.equal(authorizeMessage('addCustomRule', extPage, EXT).ok, true);
  assert.equal(authorizeMessage('deleteCustomRule', content, EXT).ok, true);
  assert.equal(authorizeMessage('nonsense', extPage, EXT).ok, false);
  assert.equal(authorizeMessage(undefined, extPage, EXT).ok, false);
  assert.equal(authorizeMessage('getState', null, EXT).ok, false);
  assert.equal(authorizeMessage('getState', { id: EXT, url: 'https://evil.example/' }, EXT).ok, false);
});

test('dynamic rule IDs are reused and never enter reserved ranges', () => {
  const state = { pausedRuleIds: { 'a.example': [1, 2], 'b.example': [5, 6] } };
  assert.deepEqual(allocateDynamicRuleIds(state, 2), [3, 4]);
  assert.deepEqual(allocateDynamicRuleIds({ pausedRuleIds: {} }, 2), [1, 2]);
  const many = { pausedRuleIds: {} };
  for (let i = 0; i < 2000; i += 1) {
    const ids = allocateDynamicRuleIds(many, 2);
    assert.ok(ids.every((id) => id < 100000));
    many.pausedRuleIds[`h${i}.example`] = ids;
    if (i % 3 === 0) delete many.pausedRuleIds[`h${i}.example`];
  }
});

test('hostile stored state is sanitized and capped', () => {
  const raw = {
    mode: 'max',
    pausedSites: Array.from({ length: 5000 }, (_, i) => `h${i}.example.com`),
    siteModes: Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`s${i}.example.com`, 'max'])),
    pausedRuleIds: {
      'ok.example': [3, 4, 999999, -1, 'x', 3],
      'bad host!': [1, 2],
      '__proto__': [1],
      'arr.example': 'nope',
    },
    nextDynamicRuleId: 999999999,
    stats: {
      totalBlocked: -5,
      byDay: { '2026-12-30': 7 },
      byCategory: { ads: 3, __proto__: 99, evil: 5 },
    },
    customRules: [{ id: 'x'.repeat(500), hostname: 'a.example', selector: '.ad', createdAt: 'junk' }],
  };
  const state = normalizeState(raw);
  assert.equal(state.pausedSites.length, MAX_PAUSED_SITES);
  assert.equal(Object.keys(state.siteModes).length, 1000);
  assert.deepEqual(state.pausedRuleIds, { 'ok.example': [3, 4] });
  assert.equal(state.nextDynamicRuleId, 1);
  assert.equal(state.stats.totalBlocked, 0);
  assert.deepEqual(state.stats.byCategory, { ads: 3 });
  assert.equal({}.polluted, undefined);
  assert.equal(state.customRules[0].id, 'rule-1');
  assert.equal(state.customRules[0].createdAt, new Date(0).toISOString());
});

test('corrupt state shapes never throw', () => {
  for (const raw of [null, undefined, 42, 'x', [], { stats: [] }, { customRules: {} },
    { pausedSites: 'a.example' }, { siteModes: [] }, { pausedRuleIds: [] }]) {
    const state = normalizeState(raw);
    assert.equal(state.schemaVersion, 4);
    assert.ok(Array.isArray(state.pausedSites));
  }
});

test('hostile imports are capped and rejected', () => {
  const base = { app: 'samrev-adblock-shield', version: 1, settings: {}, customRules: [] };
  const tooManyPaused = validateImport({
    ...base, pausedSites: Array.from({ length: 2000 }, (_, i) => `h${i}.example.com`),
  });
  assert.equal(tooManyPaused.ok, false);
  const tooManyModes = validateImport({
    ...base,
    siteModes: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`s${i}.example.com`, 'max'])),
  });
  assert.equal(tooManyModes.ok, false);
  const proto = validateImport(JSON.parse(
    '{"app":"samrev-adblock-shield","version":1,"settings":{},"siteModes":{"__proto__":"max"},"customRules":[]}'));
  assert.equal(proto.ok, false);
  assert.equal({}.polluted, undefined);
  const manyErrors = validateImport({
    ...base, pausedSites: Array.from({ length: 900 }, () => 'bad host!'),
  });
  assert.equal(manyErrors.ok, false);
  assert.ok(manyErrors.errors.length <= 20);
  const scriptRule = validateImport({
    ...base,
    customRules: [{ hostname: 'a.example', selector: 'div{}</style><script>alert(1)</script>' }],
  });
  assert.equal(scriptRule.ok, false);
});

test('selector breakout and whole-page selectors are rejected', () => {
  for (const sel of ['[data-x=}]body{display:block}', 'div{color:red}', 'a;b',
    '*', 'html', 'body', ':root', 'html > body', 'body *', 'html *',
    '* > *', 'div /* comment */']) {
    assert.notEqual(validateSelector(sel), null, sel);
  }
  for (const sel of ['.ad-banner', '#masthead-ad', 'div[data-ad="1"]',
    'ytd-ad-slot-renderer', '.a > .b:hover', '[href="https://x.example/a;b"]']) {
    assert.equal(validateSelector(sel), null, sel);
  }
});

test('custom rule ids are constrained', () => {
  assert.equal(sanitizeCustomRule(
    { id: 'ok-id_1', hostname: 'a.example', selector: '.ad' }, 'fb').id, 'ok-id_1');
  assert.equal(sanitizeCustomRule(
    { id: '"><script>', hostname: 'a.example', selector: '.ad' }, 'fb').id, 'fb');
});

test('scriptlet injection attempts stay rejected', () => {
  assert.notEqual(validateScriptletCall('set', ['a.__proto__.polluted', 'true']), null);
  assert.notEqual(validateScriptletCall('set', ['a.constructor', 'true']), null);
  assert.notEqual(validateScriptletCall('trusted-set', ['a', 'true']), null);
  assert.notEqual(validateScriptletCall('set', ['a', 'alert(1)']), null);
  assert.notEqual(validateScriptletCall('json-prune', ['__proto__.x']), null);
  assert.notEqual(validateScriptletCall('nostif', ['/(a+)+$/']), null);
  assert.equal(validateScriptletCall('set', ['canRunAds', 'false']), null);
});

test('warning target tampering stays rejected', () => {
  for (const target of ['javascript:alert(1)', 'data:text/html,x',
    'chrome://settings', 'https://user:pass@evil.example/',
    `https://evil.example/${'a'.repeat(5000)}`, 'not a url', '']) {
    assert.equal(validateWarningTarget(target).ok, false, target.slice(0, 40));
  }
  assert.equal(validateWarningTarget('https://evil.example/path').ok, true);
});

test('youtube prune fuzz: cyclic, frozen, huge, getter-throwing', () => {
  const cyclic = { adPlacements: [1], videoDetails: { title: 't' } };
  cyclic.self = cyclic;
  assert.ok(pruneYouTubeAds(cyclic) >= 1);
  assert.equal(cyclic.videoDetails.title, 't');
  const frozen = Object.freeze({ adSlots: [1], keep: 1 });
  assert.doesNotThrow(() => pruneYouTubeAds(frozen));
  const frozenArr = Object.freeze([{ adSlotRenderer: {} }, { videoRenderer: {} }]);
  assert.doesNotThrow(() => pruneYouTubeAds({ contents: frozenArr }));
  const evil = { keep: 1 };
  Object.defineProperty(evil, 'boom', { enumerable: true, get() { throw new Error('x'); } });
  assert.doesNotThrow(() => pruneYouTubeAds(evil));
  assert.equal(evil.keep, 1);
  const huge = { contents: Array.from({ length: 20000 }, (_, i) => (
    i % 2 ? { adSlotRenderer: {} } : { videoRenderer: { id: i } })) };
  const started = performance.now();
  const removed = pruneYouTubeAds(huge);
  const ms = performance.now() - started;
  assert.ok(removed > 0 && ms < 1000, `removed=${removed} ms=${ms.toFixed(1)}`);
});

test('upgrade fixtures from every shipped version migrate without loss', () => {
  const v011 = normalizeState({
    mode: 'balanced', theme: 'auto', pausedSites: ['a.example'],
    stats: { totalBlocked: 12, byDay: {}, byCategory: { ads: 12 } },
  });
  assert.equal(v011.stats.totalBlocked, 12);
  assert.deepEqual(v011.pausedSites, ['a.example']);
  assert.equal(v011.onboardingSeen, true);
  const v031 = normalizeState({
    schemaVersion: 2, mode: 'max', theme: 'light', pausedSites: [],
    customRules: [{ id: 'r1', hostname: 'a.example', selector: '.ad', enabled: true }],
    stats: { totalBlocked: 3, byDay: {}, byCategory: {} },
  });
  assert.equal(v031.mode, 'max');
  assert.equal(v031.customRules.length, 1);
  const v040 = normalizeState({
    schemaVersion: 3, mode: 'balanced', siteModes: { 'a.example': 'max' },
    theme: 'dark', pausedSites: [], customRules: [],
    stats: { totalBlocked: 1, byDay: {}, byCategory: {} },
  });
  assert.equal(v040.siteModes['a.example'], 'max');
  assert.equal(v040.onboardingSeen, true);
  const v050 = normalizeState({
    schemaVersion: 4, mode: 'balanced', siteModes: {}, theme: 'dark',
    pausedSites: [], customRules: [], onboardingSeen: false,
    stats: { totalBlocked: 0, byDay: {}, byCategory: {} },
  });
  assert.equal(v050.onboardingSeen, false);
  // Downgrade safety: a newer schema with unknown fields normalizes to a
  // valid current state instead of crashing an older build's reader.
  const future = normalizeState({ schemaVersion: 99, mode: 'max', futureField: { x: 1 } });
  assert.equal(future.schemaVersion, 4);
  assert.equal(future.mode, 'max');
});
