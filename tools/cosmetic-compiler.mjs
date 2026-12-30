// SamRev AdBlock Shield - Phase 2 cosmetic compiler.
// Compiles cosmetic filters from the pinned lists into a shippable dataset:
// generic selectors split into a Balanced safe subset and a Max extra set,
// site-specific selectors by domain (entity domains kept as patterns),
// cosmetic exceptions, and generichide/elemhide/specifichide host sets.
// Procedural and scriptlet filters are classified and deferred, never
// silently dropped and never fake-supported.

import { preprocess } from './rules-compiler/compiler.mjs';
import { parseProceduralSelector } from '../extension/shared.js';

export const BALANCED_GENERIC_CAP = 8000;

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const ENTITY_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.\*$/i;

// Extended/procedural pseudo-classes that plain CSS cannot express.
// :has(), :not(), :is(), :nth-*() are standard CSS and stay supported.
const PROCEDURAL_PSEUDOS = [
  ':has-text(', ':contains(', ':-abp-contains(', ':-abp-has(', ':xpath(',
  ':matches-css', ':matches-attr(', ':matches-path(', ':matches-media(',
  ':min-text-length(', ':upward(', ':remove(', ':remove-attr(',
  ':remove-class(', ':others(', ':style(', ':watch-attr(', ':shadow(',
  ':void(', ':-abp-properties(', ':contains-text(',
];

export function splitSelectorList(selector) {
  const parts = [];
  let current = '';
  let paren = 0;
  let bracket = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      current += ch;
      if (ch === quote && selector[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    if (ch === ',' && paren === 0 && bracket === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function classifySelector(selector) {
  const lower = selector.toLowerCase();
  for (const pseudo of PROCEDURAL_PSEUDOS) {
    if (lower.includes(pseudo)) return `procedural selector ${pseudo.replace(/\($/, '')} deferred`;
  }
  if (!selector.trim()) return 'empty selector';
  if (selector.trim().startsWith('^')) return 'uBlock caret selector syntax deferred';
  if (/:has\([^)]*:has\(/.test(selector)) return 'nested :has selector not supported by Chromium CSS';
  if (selector.length > 1000) return 'selector longer than 1000 chars';
  // Declaration characters are only invalid outside attribute values:
  // [style="width:100%;height:100%"] is a perfectly valid selector.
  {
    let q = null; let brackets = 0;
    for (let i = 0; i < selector.length; i += 1) {
      const ch = selector[i];
      if (q) { if (ch === q && selector[i - 1] !== '\\') q = null; continue; }
      if (ch === '"' || ch === "'") q = ch;
      else if (ch === '[') brackets += 1;
      else if (ch === ']') brackets -= 1;
      else if (brackets === 0 && (ch === '{' || ch === '}' || ch === ';')) {
        return 'selector contains declaration characters';
      }
    }
  }
  // Balanced brackets/parens/quotes, otherwise the CSS rule would be invalid
  // and could poison a whole selector group at runtime.
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === quote && selector[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen -= 1;
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket -= 1;
    if (depthParen < 0 || depthBracket < 0) return 'unbalanced selector syntax';
  }
  if (quote || depthParen !== 0 || depthBracket !== 0) return 'unbalanced selector syntax';
  return null;
}

// Balanced generic selection: only simple, specific selectors, scored so
// ad-specific tokens win. Anything with combinators, attribute substring
// matching, :has(), or broad element names goes to Max only.
const AD_KEYWORDS = new Set([
  'ad', 'ads', 'advert', 'advertisement', 'banner', 'sponsor', 'sponsored',
  'promo', 'promotion', 'popunder', 'popup', 'cookie', 'newsletter',
  'adsense', 'adslot', 'adbox', 'adunit', 'gpt', 'dfp', 'taboola', 'outbrain',
]);
const BROAD_WORDS = new Set([
  'container', 'wrapper', 'box', 'content', 'header', 'footer', 'sidebar',
  'main', 'page', 'section', 'block', 'item', 'list', 'text', 'image',
]);

export function genericSelectorScore(selector) {
  const simple = selector.match(/^(?:([a-z][a-z0-9]*))?([.#])([A-Za-z0-9_-]+)$/i);
  if (!simple) return -1; // not Balanced-eligible
  const [, tag, kind, token] = simple;
  if (tag && ['html', 'body', 'main', 'header', 'footer', 'nav'].includes(tag.toLowerCase())) return -1;
  let score = kind === '#' ? 60 : 55;
  const segments = token.toLowerCase().split(/[-_]+/).filter(Boolean);
  if (segments.some((s) => AD_KEYWORDS.has(s))) score += 40;
  if (segments.some((s) => BROAD_WORDS.has(s)) && !segments.some((s) => AD_KEYWORDS.has(s))) score -= 25;
  // Shorter tokens are the common, reused ad-slot names; very long tokens
  // are site-specific leftovers that belong in Max.
  score += Math.max(0, 14 - Math.min(token.length, 14));
  score += Math.min(segments.length - 1, 4) * 3;
  if (/\d/.test(token)) score += 5;
  return score;
}

function parseDomainList(domainPart) {
  if (!domainPart) return { positive: ['*'], negative: [] };
  const domains = domainPart.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  return {
    positive: domains.filter((d) => !d.startsWith('~')),
    negative: domains.filter((d) => d.startsWith('~')).map((d) => d.slice(1)),
  };
}

function isValidDomainEntry(domain) {
  return domain === '*' || HOST_RE.test(domain) || ENTITY_RE.test(domain) || domain === 'localhost';
}

// Extracts the host from a cosmetic-option exception line such as
// @@||example.com^$generichide or @@://localhost/$generichide.
// Returns null for path-restricted lines, which are deferred honestly
// instead of over-applying the exception to the whole host.
function cosmeticOptionHosts(line) {
  const hosts = [];
  const body = line.replace(/^@@/, '').split('$')[0];
  let m = body.match(/^\|\|([a-z0-9.*-]+)\^?$/i);
  if (m) hosts.push(m[1].toLowerCase());
  m = body.match(/^:\/\/([a-z0-9.-]+)(?::\d+)?\/?$/i);
  if (m) hosts.push(m[1].toLowerCase());
  const domainOpt = line.match(/domain=([^,]+)/);
  if (domainOpt) {
    for (const d of domainOpt[1].split('|')) {
      const domain = d.trim().toLowerCase();
      if (domain && !domain.startsWith('~')) hosts.push(domain);
    }
  }
  return hosts.filter((h) => HOST_RE.test(h) || ENTITY_RE.test(h) || h === 'localhost');
}

export function compileCosmetic(lists, { balancedCap = BALANCED_GENERIC_CAP } = {}) {
  const seen = new Set();
  const generic = new Map(); // selector -> Set of excluded domains
  const sites = new Map(); // domain -> Map selector -> Set excluded
  const entitySites = new Map();
  const sitesMax = new Map(); // Max-only lists (e.g. Fanboy Social)
  const entitySitesMax = new Map();
  const maxOnlyGeneric = new Set();
  const proceduralBalanced = new Map(); // key -> entry (site-specific)
  const proceduralMax = new Map(); // key -> entry (generic or Max-only list)
  const exceptions = new Map(); // domain -> Set selectors
  const entityExceptions = new Map();
  const hideExceptions = { generic: new Set(), specific: new Set(), all: new Set() };
  const perList = [];

  const addTo = (map, domain, selector, negative) => {
    if (!map.has(domain)) map.set(domain, new Map());
    const bySelector = map.get(domain);
    if (!bySelector.has(selector)) bySelector.set(selector, new Set());
    for (const n of negative) bySelector.get(selector).add(n);
  };
  const addException = (map, domain, selector) => {
    if (!map.has(domain)) map.set(domain, new Set());
    map.get(domain).add(selector);
  };

  for (const { name, text, maxOnly = false } of lists) {
    const report = {
      name,
      cosmeticIn: 0, // ## hiding filters
      exceptionsIn: 0, // #@# filters
      generic: 0,
      siteSpecific: 0,
      entityDomainFilters: 0,
      negativeDomainFilters: 0,
      cosmeticOptionFilters: 0,
      cosmeticOptionApplied: 0,
      duplicatesRemoved: 0,
      unsupported: {},
    };
    const unsupported = (reason) => {
      report.unsupported[reason] = (report.unsupported[reason] ?? 0) + 1;
    };
    const { text: kept } = preprocess(text);

    for (const rawLine of kept.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('# ')) continue;
      if (seen.has(line)) {
        // Only count duplicates of cosmetic-relevant lines here; network
        // duplicates were already counted by the Phase 1 compiler.
        if (line.includes('#')) report.duplicatesRemoved += 1;
        continue;
      }
      seen.add(line);

      // Cosmetic-option exceptions: @@||host^$generichide and friends.
      const optionMatch = line.match(/\$(elemhide|generichide|genericblock|ghide|shide|specifichide)(,|$)/);
      if (optionMatch && !line.includes('##')) {
        report.cosmeticOptionFilters += 1;
        if (!line.startsWith('@@')) {
          unsupported('non-exception cosmetic-option filter deferred');
          continue;
        }
        const hosts = cosmeticOptionHosts(line);
        if (!hosts.length) {
          unsupported('path-restricted or unparseable cosmetic-option exception deferred');
          continue;
        }
        const kind = optionMatch[1];
        for (const host of hosts) {
          if (kind === 'elemhide') hideExceptions.all.add(host);
          else if (kind === 'specifichide' || kind === 'shide') hideExceptions.specific.add(host);
          else hideExceptions.generic.add(host); // generichide, ghide, genericblock
        }
        report.cosmeticOptionApplied += 1;
        continue;
      }

      const isRegexLine = /^(@@)?\/.*\/(\$.*)?$/.test(line) && !line.includes('##');
      const m = !isRegexLine && line.match(/^([^#]*)(#@\?#|#\?#|#@#|##|#\$#|#%#)(.+)$/);
      if (!m) continue; // network filter: Phase 1 compiler owns it
      const [, domainPart, marker, selectorRaw] = m;
      const selector = selectorRaw.trim();

      if (selector.startsWith('+js(') || selector.startsWith('script:inject') || marker === '#%#') {
        unsupported('scriptlet deferred to curated registry (Phase 4)');
        continue;
      }
      if (marker === '#$#') {
        unsupported('style injection filter deferred');
        continue;
      }
      // Procedural subset (Phase 4): :has-text(...) with optional
      // :upward(n), plain or #?# marker. Everything else procedural
      // stays deferred with a reason.
      const procedural = parseProceduralSelector(selector);
      if (procedural && marker !== '#@#') {
        const { positive, negative } = parseDomainList(domainPart);
        const validPositive = positive.filter(isValidDomainEntry);
        const isGenericProc = validPositive.length === 0 || validPositive.includes('*');
        const entry = {
          ...procedural,
          domains: isGenericProc ? ['*'] : validPositive,
          not: negative,
        };
        const key = JSON.stringify(entry);
        const target = (isGenericProc || maxOnly) ? proceduralMax : proceduralBalanced;
        if (!target.has(key)) target.set(key, entry);
        report.cosmeticIn += 1;
        report.proceduralApplied = (report.proceduralApplied ?? 0) + 1;
        continue;
      }
      if (marker.includes('?')) {
        unsupported('procedural cosmetic filter (#?#) deferred');
        continue;
      }
      const selectorParts = splitSelectorList(selector);
      const validParts = [];
      for (const part of selectorParts) {
        const problem = classifySelector(part);
        if (problem) unsupported(problem);
        else validParts.push(part);
      }
      if (!validParts.length) continue;

      const { positive, negative } = parseDomainList(domainPart);
      if (negative.length) report.negativeDomainFilters += 1;
      const validPositive = positive.filter(isValidDomainEntry);
      const invalidCount = positive.length - validPositive.length;
      if (invalidCount) unsupported(`invalid domain entry dropped (${invalidCount} in line)`);
      if (!validPositive.length && negative.length === 0) {
        unsupported('no valid domain in cosmetic filter');
        continue;
      }
      if (validPositive.some((d) => ENTITY_RE.test(d))) report.entityDomainFilters += 1;

      if (marker === '#@#') {
        report.exceptionsIn += 1;
        for (const domain of validPositive.length ? validPositive : ['*']) {
          for (const part of validParts) {
            if (ENTITY_RE.test(domain)) addException(entityExceptions, domain, part);
            else addException(exceptions, domain, part);
          }
        }
        continue;
      }

      report.cosmeticIn += 1;
      const isGeneric = validPositive.length === 0 || validPositive.includes('*');
      if (isGeneric) {
        report.generic += 1;
        for (const part of validParts) {
          if (!generic.has(part)) generic.set(part, new Set());
          for (const n of negative) generic.get(part).add(n);
          if (maxOnly) maxOnlyGeneric.add(part);
        }
      } else {
        report.siteSpecific += 1;
        for (const domain of validPositive) {
          for (const part of validParts) {
            if (ENTITY_RE.test(domain)) addTo(maxOnly ? entitySitesMax : entitySites, domain, part, negative);
            else addTo(maxOnly ? sitesMax : sites, domain, part, negative);
          }
        }
      }
    }
    perList.push(report);
  }

  // Global exceptions (#@# with no domain) remove the selector everywhere.
  const globalExceptions = exceptions.get('*') ?? new Set();
  for (const selector of globalExceptions) generic.delete(selector);
  exceptions.delete('*');

  // Split generic into Balanced safe subset + Max extra.
  const genericEntries = [...generic.entries()].map(([selector, not]) => ({
    selector,
    not: [...not].sort(),
    score: genericSelectorScore(selector),
  }));
  const eligible = genericEntries
    .filter((e) => e.score >= 0)
    .sort((a, b) => b.score - a.score || a.selector.localeCompare(b.selector));
  const balancedSet = new Set(
    eligible.filter((e) => !maxOnlyGeneric.has(e.selector))
      .slice(0, balancedCap).map((e) => e.selector));
  const toEntry = (e) => (e.not.length ? { s: e.selector, not: e.not } : e.selector);
  const genericBalanced = genericEntries.filter((e) => balancedSet.has(e.selector)).map(toEntry).sort();
  const genericMaxExtra = genericEntries.filter((e) => !balancedSet.has(e.selector)).map(toEntry).sort();

  const mapToObject = (map) => Object.fromEntries(
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([domain, bySelector]) => [
      domain,
      [...bySelector.entries()]
        .map(([selector, not]) => (not.size ? { s: selector, not: [...not].sort() } : selector))
        .sort((a, b) => String(a.s ?? a).localeCompare(String(b.s ?? b))),
    ]),
  );
  const exceptionObject = (map) => Object.fromEntries(
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([domain, selectors]) => [domain, [...selectors].sort()]),
  );

  const dataset = {
    version: 1,
    genericBalanced,
    genericMaxExtra,
    sites: mapToObject(sites),
    entitySites: mapToObject(entitySites),
    sitesMax: mapToObject(sitesMax),
    entitySitesMax: mapToObject(entitySitesMax),
    procedural: {
      balanced: [...proceduralBalanced.values()],
      max: [...proceduralMax.values()],
    },
    exceptions: exceptionObject(exceptions),
    entityExceptions: exceptionObject(entityExceptions),
    hideExceptions: {
      generic: [...hideExceptions.generic].sort(),
      specific: [...hideExceptions.specific].sort(),
      all: [...hideExceptions.all].sort(),
    },
  };

  const countEntries = (obj) => Object.values(obj).reduce((sum, arr) => sum + arr.length, 0);
  const totals = {
    cosmeticIn: perList.reduce((s, r) => s + r.cosmeticIn, 0),
    exceptionsIn: perList.reduce((s, r) => s + r.exceptionsIn, 0),
    genericFilters: perList.reduce((s, r) => s + r.generic, 0),
    siteSpecificFilters: perList.reduce((s, r) => s + r.siteSpecific, 0),
    entityDomainFilters: perList.reduce((s, r) => s + r.entityDomainFilters, 0),
    negativeDomainFilters: perList.reduce((s, r) => s + r.negativeDomainFilters, 0),
    cosmeticOptionFilters: perList.reduce((s, r) => s + r.cosmeticOptionFilters, 0),
    cosmeticOptionApplied: perList.reduce((s, r) => s + r.cosmeticOptionApplied, 0),
    duplicatesRemoved: perList.reduce((s, r) => s + r.duplicatesRemoved, 0),
    genericUniqueSelectors: generic.size,
    genericBalancedSelectors: genericBalanced.length,
    genericMaxExtraSelectors: genericMaxExtra.length,
    genericBalancedEligible: eligible.length,
    siteMaxDomains: Object.keys(dataset.sitesMax).length,
    siteMaxSelectorEntries: countEntries(dataset.sitesMax),
    entityMaxPatterns: Object.keys(dataset.entitySitesMax).length,
    entityMaxSelectorEntries: countEntries(dataset.entitySitesMax),
    proceduralBalanced: dataset.procedural.balanced.length,
    proceduralMax: dataset.procedural.max.length,
    siteDomains: Object.keys(dataset.sites).length,
    siteSelectorEntries: countEntries(dataset.sites),
    entityPatterns: Object.keys(dataset.entitySites).length,
    entitySelectorEntries: countEntries(dataset.entitySites),
    exceptionDomains: Object.keys(dataset.exceptions).length,
    exceptionEntries: countEntries(dataset.exceptions),
    entityExceptionPatterns: Object.keys(dataset.entityExceptions).length,
    entityExceptionEntries: countEntries(dataset.entityExceptions),
    globalExceptionSelectors: globalExceptions.size,
    hideExceptionHosts: {
      generic: dataset.hideExceptions.generic.length,
      specific: dataset.hideExceptions.specific.length,
      all: dataset.hideExceptions.all.length,
    },
    unsupported: perList.reduce((acc, r) => {
      for (const [reason, count] of Object.entries(r.unsupported)) {
        acc[reason] = (acc[reason] ?? 0) + count;
      }
      return acc;
    }, {}),
  };
  totals.unsupportedTotal = Object.values(totals.unsupported).reduce((a, b) => a + b, 0);

  return { dataset, perList, totals };
}

// ---- Runtime lookup helpers (also used by unit tests; the service worker
// carries its own copy because MV3 workers cannot import from tools/). ----

export function hostMatchesDomain(hostname, domain) {
  if (domain === '*') return true;
  if (domain.endsWith('.*')) {
    const prefix = domain.slice(0, -2);
    const labels = hostname.split('.');
    // example.* matches example.com, example.co.uk, www.example.com,
    // read.amazon.* matches read.amazon.com / read.amazon.co.uk.
    for (let take = 2; take <= 3 && take <= labels.length; take += 1) {
      const candidate = labels.slice(-take).join('.');
      if (candidate.startsWith(`${prefix}.`)) return true;
    }
    return false;
  }
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function selectorsForHost(dataset, hostname, mode) {
  const host = hostname.toLowerCase();
  const hideAll = dataset.hideExceptions.all.some((d) => hostMatchesDomain(host, d));
  const hideGeneric = hideAll
    || dataset.hideExceptions.generic.some((d) => hostMatchesDomain(host, d));
  const hideSpecific = hideAll
    || dataset.hideExceptions.specific.some((d) => hostMatchesDomain(host, d));

  const exceptionSet = new Set();
  for (const [domain, selectors] of Object.entries(dataset.exceptions)) {
    if (hostMatchesDomain(host, domain)) selectors.forEach((s) => exceptionSet.add(s));
  }
  for (const [pattern, selectors] of Object.entries(dataset.entityExceptions)) {
    if (hostMatchesDomain(host, pattern)) selectors.forEach((s) => exceptionSet.add(s));
  }

  const collect = (entries) => entries
    .filter((e) => {
      const selector = typeof e === 'string' ? e : e.s;
      if (exceptionSet.has(selector)) return false;
      const not = typeof e === 'string' ? [] : (e.not ?? []);
      return !not.some((d) => hostMatchesDomain(host, d));
    })
    .map((e) => (typeof e === 'string' ? e : e.s));

  const generic = hideGeneric ? [] : collect([
    ...dataset.genericBalanced,
    ...(mode === 'max' ? dataset.genericMaxExtra : []),
  ]);

  const site = [];
  if (!hideSpecific) {
    const labels = host.split('.');
    for (let i = 0; i < labels.length - 1; i += 1) {
      const domain = labels.slice(i).join('.');
      if (dataset.sites[domain]) site.push(...collect(dataset.sites[domain]));
    }
    if (dataset.sites[host]) site.push(...collect(dataset.sites[host]));
    for (const [pattern, entries] of Object.entries(dataset.entitySites)) {
      if (hostMatchesDomain(host, pattern)) site.push(...collect(entries));
    }
  }

  const genericSet = new Set(generic);
  const siteOnly = [...new Set(site)].filter((s) => !genericSet.has(s));
  return {
    selectors: [...generic, ...siteOnly],
    genericCount: generic.length,
    siteCount: siteOnly.length,
    exceptionCount: exceptionSet.size,
    hideGeneric,
    hideSpecific,
  };
}
