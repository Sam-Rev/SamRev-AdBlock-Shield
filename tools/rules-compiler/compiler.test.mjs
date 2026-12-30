import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFilters, compileLists, splitIntoRulesets, preprocess, validateRules, parseOptions } from './compiler.mjs';

const fixture = readFileSync(new URL('./fixtures/sample-filters.txt', import.meta.url), 'utf8');
const { rules, cosmetic, cosmeticExceptions, report } = compileFilters(fixture, 'fixture');

test('plain host filters group into requestDomains rules', () => {
  const grouped = rules.filter((r) => r.condition.requestDomains);
  const allDomains = grouped.flatMap((r) => r.condition.requestDomains);
  assert.ok(allDomains.includes('ads.example.net'));
  assert.ok(allDomains.includes('miner.example.io'));
  // 9 plain host filters grouped by option signature into fewer rules
  // (includes the removeparam host filter, now converted to a redirect rule)
  assert.equal(report.groupedHostFilters, 9);
  assert.ok(grouped.length < report.groupedHostFilters, `expected grouping, got ${grouped.length} grouped rules`);
});

test('duplicate filter lines are removed and counted', () => {
  assert.equal(report.duplicatesRemoved, 1);
});

test('exceptions become allow rules with higher priority than blocks', () => {
  const allow = rules.filter((r) => r.action.type === 'allow');
  assert.equal(allow.length, 2);
  assert.ok(allow.every((r) => r.priority === 2));
});

test('important block gets priority 3 and main_frame resource type', () => {
  const scam = rules.find((r) => r.condition.requestDomains?.includes('scam-download.example.net'));
  assert.ok(scam);
  assert.equal(scam.priority, 3);
  assert.deepEqual(scam.condition.resourceTypes, ['main_frame']);
});

test('domain option maps to initiatorDomains and exclusions', () => {
  const analytics = rules.find((r) => r.condition.urlFilter?.includes('analytics.example.com'));
  assert.deepEqual(analytics.condition.initiatorDomains, ['news.example.com', 'blog.example.com']);
  const social = rules.find((r) => r.condition.urlFilter?.includes('social.example.com'));
  assert.deepEqual(social.condition.excludedInitiatorDomains, ['private.example.com']);
});

test('third-party and resource types map correctly', () => {
  const video = rules.find((r) => r.condition.requestDomains?.includes('video.example.com'));
  assert.equal(video.condition.domainType, 'thirdParty');
  assert.deepEqual(video.condition.resourceTypes, ['sub_frame']);
});

test('RE2-incompatible regex is reported unsupported, compatible regex kept', () => {
  const regexRules = rules.filter((r) => r.condition.regexFilter);
  assert.equal(regexRules.length, 1);
  assert.ok(report.unsupported.some((u) => u.reason.includes('RE2')));
});

test('unsupported options are reported, never silently dropped', () => {
  const reasons = report.unsupported.map((u) => u.reason).join(' ');
  assert.match(reasons, /redirect/);
  assert.match(reasons, /csp/);
  // removeparam is supported in Phase 1 via DNR queryTransform
  const rp = rules.find((r) => r.action.type === 'redirect');
  assert.deepEqual(rp.action.redirect.transform.queryTransform.removeParams, ['utm_source']);
});

test('cosmetic filters, exceptions, scriptlets and procedural are separated', () => {
  assert.deepEqual(cosmetic['news.example.com'], ['.ad-banner', '.sponsored-box']);
  assert.deepEqual(cosmetic['*'], ['.generic-ad-slot']);
  assert.deepEqual(cosmeticExceptions['news.example.com'], ['.house-promo']);
  assert.equal(report.scriptlets, 1);
  assert.ok(report.unsupported.some((u) => u.reason.includes('procedural')));
});

test('all generated rules validate', () => {
  assert.deepEqual(validateRules(rules), []);
  assert.equal(report.dnrRules, rules.length);
});

test('parseOptions handles negation and unknown options', () => {
  const opts = parseOptions('~script,third-party,bogusoption');
  assert.deepEqual(opts.excludedResourceTypes, ['script']);
  assert.equal(opts.domainType, 'thirdParty');
  assert.ok(opts.unsupported.some((u) => u.includes('bogusoption')));
});


test('resource type and party aliases map correctly', () => {
  const { rules: r } = compileFilters([
    '||a.example.com^$doc',
    '||b.example.com^$xhr,3p',
    '||c.example.com^$frame,1p',
    '||d.example.com^$css',
  ].join('\n'), 'aliases');
  const byHost = (h) => r.find((x) => x.condition.requestDomains?.includes(h));
  assert.deepEqual(byHost('a.example.com').condition.resourceTypes, ['main_frame']);
  assert.deepEqual(byHost('b.example.com').condition.resourceTypes, ['xmlhttprequest']);
  assert.equal(byHost('b.example.com').condition.domainType, 'thirdParty');
  assert.deepEqual(byHost('c.example.com').condition.resourceTypes, ['sub_frame']);
  assert.equal(byHost('c.example.com').condition.domainType, 'firstParty');
  assert.deepEqual(byHost('d.example.com').condition.resourceTypes, ['stylesheet']);
});

test('preprocessor keeps Chromium MV3 branches, drops Firefox branches', () => {
  const text = [
    '!#if env_firefox',
    '||firefox-only.example.com^',
    '!#else',
    '||chromium.example.com^',
    '!#endif',
    '!#if ext_ubol',
    '||mv3.example.com^',
    '!#endif',
    '!#include other.txt',
  ].join('\n');
  const { text: kept, includes, droppedByPreprocessor } = preprocess(text);
  assert.ok(!kept.includes('firefox-only'));
  assert.ok(kept.includes('chromium.example.com'));
  assert.ok(kept.includes('mv3.example.com'));
  assert.deepEqual(includes, ['other.txt']);
  assert.equal(droppedByPreprocessor, 1);
});

test('badfilter in one list disables the matching filter in another list', () => {
  const { results, badfilterTargetCount } = compileLists([
    { name: 'ads', category: 'ads', text: '||ads.example.com^\n||keep.example.com^' },
    { name: 'unbreak', category: 'fixes', text: '||ads.example.com^$badfilter' },
  ]);
  assert.equal(badfilterTargetCount, 1);
  assert.equal(results[0].report.badfiltersApplied, 1);
  const hosts = results[0].rules.flatMap((r) => r.condition.requestDomains ?? []);
  assert.deepEqual(hosts, ['keep.example.com']);
  assert.equal(results[1].report.badfilterLines, 1);
});

test('denyallow maps to excludedRequestDomains', () => {
  const { rules: r } = compileFilters(
    '*$script,3p,denyallow=cdn.example.com|lib.example.com,domain=site.example.com', 'deny');
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].condition.excludedRequestDomains, ['cdn.example.com', 'lib.example.com']);
  assert.deepEqual(r[0].condition.initiatorDomains, ['site.example.com']);
});

test('cosmetic-option and popup-only filters are deferred with reasons', () => {
  const { rules: r, report: rep } = compileFilters([
    '@@||site.example.com^$ghide',
    '||pop.example.com^$popup',
    '||both.example.com^$script,popup',
  ].join('\n'), 'defer');
  assert.equal(rep.cosmeticOptionFilters, 1);
  assert.equal(rep.popupFilters, 1);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].condition.resourceTypes, ['script']);
});

test('entity domain options are dropped with a note, concrete domains kept', () => {
  const { rules: r, report: rep } = compileFilters(
    '||ads.example.com/banner$domain=news.example.com|google.*', 'entity');
  assert.deepEqual(r[0].condition.initiatorDomains, ['news.example.com']);
  assert.ok(rep.notes.some((n) => n.note.includes('entity')));
});

test('aggressive whole-TLD regex is excluded, normal regex kept', () => {
  const { rules: r, report: rep } = compileFilters([
    String.raw`/^https?:\/\/([a-z]+)\.(accountant|bid|cf|club|cricket|date|download|faith|fun|ga|gdn|gq|loan|men|ml)\//`,
    String.raw`/miner\.js/$script`,
  ].join('\n'), 'tld');
  assert.equal(r.length, 1);
  assert.ok(rep.unsupported.some((u) => u.reason.includes('whole-TLD')));
});

test('splitIntoRulesets respects caps and prioritizes allow/host over patterns', () => {
  const lines = ['@@||allow.example.com^', '||host.example.com^'];
  for (let i = 0; i < 30; i += 1) lines.push(`||cdn${i}.example.com/ads/banner-${i}.js$script`);
  lines.push('/tracking[0-9]+\\.js$script');
  const { rules: pool } = compileFilters(lines.join('\n'), 'split');
  const { core, max, dropped } = splitIntoRulesets(pool, { coreCap: 10, maxCap: 10 });
  assert.equal(core.rules.length, 10);
  assert.equal(max.rules.length, 10);
  assert.equal(dropped.length, pool.length - 20);
  assert.ok(core.rules.some((r) => r.action.type === 'allow'));
  assert.ok(core.rules.some((r) => r.condition.requestDomains?.includes('host.example.com')));
  // block regex goes to Max, not Balanced
  assert.ok(!core.rules.some((r) => r.condition.regexFilter));
  assert.deepEqual(validateRules(core.rules), []);
  assert.deepEqual(validateRules(max.rules), []);
});

test('compiler never crashes on garbage lines', () => {
  const garbage = ['', '   ', '$$$', '||', '@@', '/', '##', '$script', '||a^$domain=', 'x'.repeat(5000), '||ok.example.com^'].join('\n');
  const { report: rep } = compileFilters(garbage, 'garbage');
  assert.ok(rep.totalLines >= 10);
});
