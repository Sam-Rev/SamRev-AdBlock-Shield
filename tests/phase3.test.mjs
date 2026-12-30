// Phase 3 unit tests: warning target validation, malicious lookup,
// redirect-chain logic, session-allow records, redirect regex chunking,
// and popup filter compilation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateWarningTarget, maliciousLookup, evaluateRedirectChain,
  sanitizeSessionAllows, chunkDomains, warningRedirectRegex,
} from '../extension/shared.js';
import { compileFilters, validateRules } from '../tools/rules-compiler/compiler.mjs';

test('warning target accepts http/https with a real hostname', () => {
  assert.equal(validateWarningTarget('https://vlc.de/download?x=1').ok, true);
  assert.equal(validateWarningTarget('http://sub.bad.example:8080/a').hostname, 'sub.bad.example');
});

test('warning target rejects script/data/extension schemes and tampering', () => {
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'chrome://settings',
    'chrome-extension://abc/warning.html',
    'file:///etc/passwd',
    'https://user:pass@vlc.de/',
    'not a url',
    '',
    'https://',
    `https://vlc.de/${'a'.repeat(5000)}`,
  ]) {
    assert.equal(validateWarningTarget(bad).ok, false, bad.slice(0, 60));
  }
});

test('malicious lookup matches host and subdomains, not lookalikes', () => {
  const dataset = {
    domains: [
      { d: 'vlc.de', c: 'malicious', s: 'Badware' },
      { d: 'miner.example', c: 'miners', s: 'NoCoin' },
    ],
  };
  assert.equal(maliciousLookup(dataset, 'vlc.de').category, 'malicious');
  assert.equal(maliciousLookup(dataset, 'www.vlc.de').domain, 'vlc.de');
  assert.equal(maliciousLookup(dataset, 'deep.sub.miner.example').category, 'miners');
  assert.equal(maliciousLookup(dataset, 'notvlc.de'), null);
  assert.equal(maliciousLookup(dataset, 'vlc.de.evil.example'), null);
  assert.equal(maliciousLookup(dataset, 'example.com'), null);
});

const chain = (hosts, gapMs = 800, start = 100000) =>
  hosts.map((host, i) => ({ host, t: start + i * gapMs }));

test('redirect chain: rapid cross-origin hops flag in Balanced', () => {
  const verdict = evaluateRedirectChain(
    chain(['a.example', 'b.example', 'c.example', 'd.example', 'e.example']),
    'balanced', () => false);
  assert.equal(verdict.flagged, true);
  assert.equal(verdict.hops, 4);
});

test('redirect chain: SSO-like two hops pass in Balanced and Max', () => {
  const entries = chain(['app.example', 'login.example', 'app.example']);
  assert.equal(evaluateRedirectChain(entries, 'balanced', () => false).flagged, false);
  assert.equal(evaluateRedirectChain(entries, 'max', () => false).flagged, false);
});

test('redirect chain: bad ending flags earlier, Max stricter than Balanced', () => {
  const entries = chain(['a.example', 'b.example', 'c.example', 'bad.example']);
  const isBad = (h) => h === 'bad.example';
  assert.equal(evaluateRedirectChain(entries, 'balanced', isBad).flagged, true);
  const twoHops = chain(['a.example', 'b.example', 'bad.example']);
  assert.equal(evaluateRedirectChain(twoHops, 'balanced', isBad).flagged, false);
  assert.equal(evaluateRedirectChain(twoHops, 'max', isBad).flagged, true);
});

test('redirect chain: slow hops and same-site hops do not flag', () => {
  const slow = chain(['a.example', 'b.example', 'c.example', 'd.example', 'e.example'], 9000);
  assert.equal(evaluateRedirectChain(slow, 'max', () => true).flagged, false);
  const sameSite = chain(['a.example', 'a.example', 'a.example', 'a.example', 'a.example'], 300);
  assert.equal(evaluateRedirectChain(sameSite, 'max', () => false).flagged, false);
  assert.equal(evaluateRedirectChain([], 'max', () => true).flagged, false);
  assert.equal(evaluateRedirectChain(chain(['a.example']), 'max', () => true).flagged, false);
});

test('session allows sanitize drops invalid records', () => {
  const cleaned = sanitizeSessionAllows({
    'vlc.de': { reason: 'malicious', at: 123, ruleIds: [1, 2, 'x', -1] },
    'bad host!': { reason: 'malicious', at: 1, ruleIds: [3] },
    'ok.example': { reason: 'nonsense', at: 'soon', ruleIds: 'nope' },
    junk: 'string',
  });
  assert.deepEqual(Object.keys(cleaned).sort(), ['ok.example', 'vlc.de']);
  assert.deepEqual(cleaned['vlc.de'].ruleIds, [1, 2]);
  assert.equal(cleaned['ok.example'].reason, 'malicious');
  assert.deepEqual(sanitizeSessionAllows(null), {});
  assert.deepEqual(sanitizeSessionAllows([]), {});
});

test('domain chunking respects count and character caps', () => {
  const domains = Array.from({ length: 25 }, (_, i) => `bad-${i}.example`);
  const chunks = chunkDomains(domains);
  assert.equal(chunks.flat().length, 25);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 6);
    assert.ok(chunk.reduce((a, d) => a + d.length, 0) <= 95 || chunk.length === 1);
  }
});

test('warning redirect regex captures the full original URL only for listed hosts', () => {
  const re = new RegExp(warningRedirectRegex(['vlc.de', 'bad2.example']));
  assert.equal(re.exec('http://vlc.de/download?x=1')[1], 'http://vlc.de/download?x=1');
  assert.equal(re.exec('https://www.vlc.de:8443/a')[1], 'https://www.vlc.de:8443/a');
  assert.equal(re.test('http://notvlc.de/'), false);
  assert.equal(re.test('http://vlc.de.evil.example/'), false);
  assert.equal(re.test('http://example.com/vlc.de'), false);
});

test('popup filters compile to main_frame third-party rules with kinds', () => {
  const text = [
    '||popup-ads.example^$popup',
    '||tracker.example/banner$popup',
    '/popunder.js?zone=$popup',
    '@@||accounts.google.com^$popup',
    '||normal-ads.example^$script',
  ].join('\n');
  const { rules, report } = compileFilters(text, 'fixture', { compilePopup: true });
  assert.equal(report.popupFilters, 4);
  const popup = rules.filter((r) => r._meta.popup);
  assert.equal(popup.length, 4);
  for (const rule of popup) {
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    assert.equal(rule.condition.domainType, 'thirdParty');
    assert.equal(rule._meta.category, 'popups');
  }
  const kinds = Object.fromEntries(popup.map((r) => [
    r.condition.requestDomains?.[0] ?? r.condition.urlFilter, r._meta.popupKind,
  ]));
  assert.equal(kinds['popup-ads.example'], 'host');
  assert.equal(kinds['accounts.google.com'], 'exception');
  assert.equal(popup.find((r) => r._meta.popupKind === 'exception').action.type, 'allow');
  assert.equal(popup.find((r) => r._meta.popupKind === 'generic').action.type, 'block');
  assert.deepEqual(validateRules(rules.map(({ _meta, ...r }) => r)), []);
});

test('popup filters stay deferred without the Phase 3 compile flag', () => {
  const { rules, report } = compileFilters('||popup-ads.example^$popup', 'fixture');
  assert.equal(rules.length, 0);
  assert.equal(report.popupFilters, 1);
  assert.match(report.unsupported[0].reason, /deferred to Phase 3/);
});
