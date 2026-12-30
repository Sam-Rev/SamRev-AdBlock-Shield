// SamRev AdBlocker Shield - rules compiler (Phase 1).
// Converts Adblock Plus / uBlock filter syntax into declarativeNetRequest
// rules + a cosmetic selector map. Unsupported filters are always reported
// with a reason, never silently dropped. The compiler must never crash on
// real-world lists: every line is classified one way or another.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RESOURCE_TYPES = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  websocket: 'websocket',
  media: 'media',
  font: 'font',
  object: 'object',
  'object-subrequest': 'object',
  ping: 'ping',
  beacon: 'ping',
  other: 'other',
  document: 'main_frame',
  doc: 'main_frame',
};

// Options that only affect cosmetic filtering. Phase 1 has no cosmetic
// engine (Phase 2), so pure cosmetic-option filters are counted + deferred.
const COSMETIC_OPTIONS = new Set([
  'elemhide', 'generichide', 'genericblock', 'ghide', 'shide', 'specifichide',
]);

// Options with no DNR equivalent in Phase 1. Each maps to a report reason.
const UNSUPPORTED_OPTIONS = {
  redirect: 'redirect option deferred to curated resource registry (Phase 4)',
  'redirect-rule': 'redirect-rule option deferred to curated resource registry (Phase 4)',
  csp: 'csp option not supported by declarativeNetRequest',
  replace: 'replace option needs response rewriting, not supported in MV3 DNR',
  rewrite: 'rewrite option not supported by declarativeNetRequest',
  header: 'header option not supported by declarativeNetRequest',
  cookie: 'cookie option not supported by declarativeNetRequest',
  permissions: 'permissions option not supported by declarativeNetRequest',
  urlskip: 'urlskip option not supported by declarativeNetRequest',
  method: 'method option not supported by declarativeNetRequest',
  ipaddress: 'ipaddress option needs DNS resolution, not supported',
  strict1p: 'strict1p option not supported by declarativeNetRequest',
  strict3p: 'strict3p option not supported by declarativeNetRequest',
  cname: 'cname option needs CNAME uncloaking, not available to MV3 extensions',
  'inline-script': 'inline-script option not supported by declarativeNetRequest',
  'inline-font': 'inline-font option not supported by declarativeNetRequest',
  mp4: 'mp4 option deferred to curated resource registry (Phase 4)',
  empty: 'empty option deferred to curated resource registry (Phase 4)',
  badfilter: 'badfilter handled separately', // resolved before conversion
};

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const DOMAINS_PER_RULE = 500;

// Preprocessor environment: we are a Chromium MV3 extension, closest to the
// uBlock Origin Lite profile the lists already target with ext_ubol.
const PREPROCESSOR_ENV = {
  env_chromium: true,
  env_mv3: true,
  ext_ubol: true,
  env_firefox: false,
  env_safari: false,
  env_mobile: false,
  cap_html_filtering: false,
  cap_ipaddress: false,
  ext_devbuild: false,
  ext_abp: false,
};

function evalPreprocessorCondition(expr) {
  // Supports: name, !name, a && b, a || b (no parentheses in real lists).
  return expr.split('||').some((orPart) =>
    orPart.split('&&').every((raw) => {
      const term = raw.trim();
      if (!term) return true;
      if (term.startsWith('!')) return !PREPROCESSOR_ENV[term.slice(1).trim()];
      return Boolean(PREPROCESSOR_ENV[term]);
    }));
}

// Applies !#if / !#else / !#endif blocks. !#include lines are returned
// separately so the caller can resolve them against downloaded files.
export function preprocess(text) {
  const kept = [];
  const includes = [];
  let droppedByPreprocessor = 0;
  const stack = []; // {parentActive, condition, inElse}
  const isActive = () => stack.every((f) => (f.inElse ? !f.condition : f.condition) && f.parentActive);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('!#if ')) {
      const parentActive = isActive();
      stack.push({ parentActive, condition: evalPreprocessorCondition(line.slice(5).trim()), inElse: false });
      continue;
    }
    if (line === '!#else') {
      if (stack.length) stack[stack.length - 1].inElse = true;
      continue;
    }
    if (line === '!#endif') {
      stack.pop();
      continue;
    }
    if (line.startsWith('!#include ')) {
      if (isActive()) includes.push(line.slice(10).trim());
      continue;
    }
    if (!isActive()) {
      if (line && !line.startsWith('!')) droppedByPreprocessor += 1;
      continue;
    }
    kept.push(rawLine);
  }
  return { text: kept.join('\n'), includes, droppedByPreprocessor };
}

// Splits an option string on commas that are not inside /regex/ values or
// quoted strings (replace=, csp= etc. can contain commas).
function splitOptions(optionString) {
  const parts = [];
  let current = '';
  let inRegex = false;
  let inQuote = false;
  for (let i = 0; i < optionString.length; i += 1) {
    const ch = optionString[i];
    if (ch === '/' && optionString[i - 1] !== '\\' && !inQuote) inRegex = !inRegex;
    else if (ch === "'" && !inRegex) inQuote = !inQuote;
    if (ch === ',' && !inRegex && !inQuote) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

export function parseOptions(optionString) {
  const parsed = {
    resourceTypes: [],
    excludedResourceTypes: [],
    domainType: null,
    initiatorDomains: [],
    excludedInitiatorDomains: [],
    excludedRequestDomains: [],
    requestDomains: [],
    important: false,
    badfilter: false,
    cosmeticOnly: false,
    popupOnly: false,
    removeParams: [],
    matchCase: false,
    unsupported: [],
    notes: [],
  };
  if (!optionString) return parsed;

  let sawCosmetic = false;
  let sawPopup = false;
  let sawNetwork = false;

  for (const raw of splitOptions(optionString)) {
    const opt = raw.trim();
    if (!opt) continue;
    const negated = opt.startsWith('~');
    const name = negated ? opt.slice(1) : opt;
    const eq = name.indexOf('=');
    const key = eq === -1 ? name : name.slice(0, eq);
    const value = eq === -1 ? null : name.slice(eq + 1);

    if (key in RESOURCE_TYPES) {
      sawNetwork = true;
      (negated ? parsed.excludedResourceTypes : parsed.resourceTypes).push(RESOURCE_TYPES[key]);
    } else if (key === 'third-party' || key === '3p') {
      sawNetwork = true;
      parsed.domainType = negated ? 'firstParty' : 'thirdParty';
    } else if (key === 'first-party' || key === '1p') {
      sawNetwork = true;
      parsed.domainType = negated ? 'thirdParty' : 'firstParty';
    } else if (key === 'match-case') {
      sawNetwork = true;
      parsed.matchCase = !negated;
    } else if (key === 'reason') {
      parsed.notes.push('reason metadata option ignored');
    } else if (key === 'important') {
      parsed.important = true;
    } else if (key === 'badfilter') {
      parsed.badfilter = true;
    } else if (key === 'all') {
      // uBlock $all = every resource type including document. Omitting
      // resourceTypes in DNR matches all types, so just mark network.
      sawNetwork = true;
      parsed.notes.push('all option mapped to unrestricted resource types');
    } else if (key === 'domain' && value) {
      sawNetwork = true;
      let positiveSeen = 0;
      let positiveKept = 0;
      for (const d of value.split('|')) {
        const domain = d.trim().toLowerCase();
        if (!domain) continue;
        const bare = domain.startsWith('~') ? domain.slice(1) : domain;
        if (domain.startsWith('~')) {
          if (HOST_RE.test(bare)) parsed.excludedInitiatorDomains.push(bare);
          else parsed.notes.push(`entity/regex domain exclusion dropped: ${domain}`);
        } else {
          positiveSeen += 1;
          if (HOST_RE.test(bare) && !bare.includes('*')) {
            parsed.initiatorDomains.push(bare);
            positiveKept += 1;
          } else {
            parsed.notes.push(`entity/regex domain option dropped: ${domain}`);
          }
        }
      }
      // Phase 4 compiler fix: if every positive domain= entry was an
      // entity/regex domain DNR cannot express, shipping the rule
      // unscoped would block everywhere (measured: a site-scoped
      // *.js first-party rule became a global first-party script
      // block in Max). Defer the filter instead.
      if (positiveSeen > 0 && positiveKept === 0) {
        parsed.unsupported.push(
          'domain option has only entity/regex domains, unscoped rule refused');
      }
    } else if (key === 'denyallow' && value) {
      sawNetwork = true;
      for (const d of value.split('|')) {
        const domain = d.trim().toLowerCase();
        if (HOST_RE.test(domain)) parsed.excludedRequestDomains.push(domain);
        else parsed.notes.push(`invalid denyallow domain dropped: ${domain}`);
      }
    } else if (key === 'to' && value) {
      sawNetwork = true;
      for (const d of value.split('|')) {
        const domain = d.trim().toLowerCase().replace(/^~/, '');
        if (HOST_RE.test(domain) && !d.trim().startsWith('~')) parsed.requestDomains.push(domain);
        else if (HOST_RE.test(domain)) parsed.excludedRequestDomains.push(domain);
        else parsed.notes.push(`invalid to= domain dropped: ${d}`);
      }
    } else if (key === 'from' && value) {
      sawNetwork = true;
      for (const d of value.split('|')) {
        const domain = d.trim().toLowerCase();
        const bare = domain.replace(/^~/, '');
        if (!HOST_RE.test(bare)) { parsed.notes.push(`invalid from= domain dropped: ${d}`); continue; }
        if (domain.startsWith('~')) parsed.excludedInitiatorDomains.push(bare);
        else parsed.initiatorDomains.push(bare);
      }
    } else if (key === 'removeparam' && value) {
      sawNetwork = true;
      if (/^[a-zA-Z0-9_.\-~]+$/.test(value)) {
        parsed.removeParams.push(value);
      } else {
        parsed.unsupported.push(`removeparam value not a plain parameter name: ${value}`);
      }
    } else if (COSMETIC_OPTIONS.has(key)) {
      sawCosmetic = true;
    } else if (key === 'popup' || key === 'popunder') {
      sawPopup = true;
    } else if (key in UNSUPPORTED_OPTIONS) {
      parsed.unsupported.push(UNSUPPORTED_OPTIONS[key]);
    } else {
      parsed.unsupported.push(`unknown option $${opt}`);
    }
  }

  parsed.cosmeticOnly = sawCosmetic && !sawNetwork && !sawPopup;
  parsed.popupOnly = sawPopup && !sawNetwork && !sawCosmetic;
  if (sawCosmetic && sawNetwork) parsed.notes.push('cosmetic option stripped, network part kept (Phase 2 cosmetic)');
  if (sawPopup && sawNetwork) parsed.notes.push('popup option stripped, network part kept (Phase 3 popup guard)');
  return parsed;
}

function splitPatternAndOptions(line) {
  // Options start at the $ that introduces a known-looking option list.
  // Regex filters: /pattern/$options. Patterns may contain $ inside the
  // regex, so anchor on the closing slash.
  if (line.startsWith('/') || line.startsWith('@@/')) {
    const body = line.startsWith('@@') ? line.slice(2) : line;
    // Find closing unescaped slash that is followed by $ or end.
    for (let i = body.length - 1; i > 0; i -= 1) {
      if (body[i] === '/' && body[i - 1] !== '\\') {
        if (i === body.length - 1) return [line, ''];
        if (body[i + 1] === '$') {
          const prefix = line.startsWith('@@') ? '@@' : '';
          return [prefix + body.slice(0, i + 1), body.slice(i + 2)];
        }
      }
    }
    // No closing slash: this is a /path pattern, not a regex. Fall through
    // to normal option splitting below.
  }
  const idx = line.lastIndexOf('$');
  if (idx === -1) return [line, ''];
  const tail = line.slice(idx + 1);
  // A $ inside a URL pattern (e.g. /path/$file) is not an option list
  // unless the tail looks like options: starts with ~, letter, and has no /.
  if (!/^[~a-zA-Z]/.test(tail) || tail.includes('/')) {
    // Could still be options with regex values (replace=/.../): check the
    // first option key before any = or ,.
    const firstKey = tail.split(/[=,]/)[0].replace(/^~/, '');
    const known = firstKey in RESOURCE_TYPES || firstKey in UNSUPPORTED_OPTIONS ||
      COSMETIC_OPTIONS.has(firstKey) ||
      ['third-party', 'first-party', '3p', '1p', 'important', 'badfilter', 'domain',
       'denyallow', 'to', 'from', 'removeparam', 'popup', 'popunder', 'all'].includes(firstKey);
    if (!known) return [line, ''];
  }
  return [line.slice(0, idx), tail];
}

function isRegexCompatible(pattern) {
  // RE2 (used by DNR) rejects lookarounds, backreferences, atomic groups,
  // possessive quantifiers and \K.
  if (/\(\?<?[=!]/.test(pattern)) return 'lookaround';
  if (/\\[1-9]/.test(pattern)) return 'backreference';
  if (/\(\?>/.test(pattern)) return 'atomic group';
  if (/[*+?}]\+/.test(pattern)) return 'possessive quantifier';
  if (/\\K/.test(pattern)) return '\\K';
  if (/\(\?P</.test(pattern)) return 'named group syntax';
  // RE2 memory budget: Chrome isRegexSupported rejects regexes whose counted
  // repetitions blow the compiled-program memory limit (measured on the real
  // lists 2026-12-29: 103 of 387 regex rules). This heuristic, fitted to that
  // measurement, excludes them at build time instead of shipping dead rules.
  const reps = [...pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g)]
    .flatMap((m) => [Number(m[1]), m[2] ? Number(m[2]) : 0]);
  const maxRep = reps.length ? Math.max(...reps) : 0;
  const sumRep = reps.reduce((a, b) => a + b, 0);
  const alternations = (pattern.match(/\|/g) ?? []).length;
  if (maxRep >= 20 || sumRep >= 27 || pattern.length > 100 || alternations > 5) {
    return 'counted repetitions beyond RE2 memory budget';
  }
  return null;
}

function isAggressiveTldRegex(pattern) {
  // NoCoin-style regex blocking whole TLDs: a long TLD alternation group.
  const m = pattern.match(/\(([a-z]{2,}(?:\|[a-z]{2,}){9,})\)/);
  return Boolean(m);
}

function encodePattern(pattern) {
  // DNR urlFilter must be ASCII. Percent-encode non-ASCII and spaces the
  // same way they appear in request URLs.
  let out = '';
  for (const ch of pattern) {
    if (ch === ' ') out += '%20';
    else if (ch.codePointAt(0) > 127) out += encodeURIComponent(ch);
    else out += ch;
  }
  return out;
}

// Normalizes a filter line for badfilter matching: the badfilter twin is the
// same filter with the badfilter option added.
export function badfilterTarget(line) {
  return line
    .replace(/,badfilter(?=,|$)/, '')
    .replace(/\$badfilter,/, '$')
    .replace(/\$badfilter$/, '');
}

export function compileFilters(text, sourceName = 'fixture', options = {}) {
  const {
    seen = new Set(),
    badfilterTargets = new Set(),
    collectCosmetic = true,
    category = 'other',
    compilePopup = false,
  } = options;

  const report = {
    source: sourceName,
    totalLines: 0,
    comments: 0,
    networkFilters: 0,
    cosmeticFilters: 0,
    cosmeticExceptions: 0,
    cosmeticOptionFilters: 0,
    scriptlets: 0,
    proceduralCosmetic: 0,
    popupFilters: 0,
    duplicatesRemoved: 0,
    badfiltersApplied: 0,
    badfilterLines: 0,
    groupedHostFilters: 0,
    dnrRules: 0,
    unsupported: [],
    notes: [],
  };
  const cosmetic = {};
  const cosmeticExceptions = {};
  const hostGroups = new Map();
  const individualRules = [];

  const pushCosmetic = (map, domains, selector) => {
    if (!collectCosmetic) return;
    for (const d of domains) {
      if (!map[d]) map[d] = [];
      if (!map[d].includes(selector)) map[d].push(selector);
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    report.totalLines += 1;
    if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('# ')) {
      report.comments += 1;
      continue;
    }
    if (seen.has(line)) {
      report.duplicatesRemoved += 1;
      continue;
    }
    seen.add(line);

    if (/(^|,|\$)badfilter(,|$)/.test(line) && !line.includes('##')) {
      report.badfilterLines += 1;
      continue; // resolved globally by the caller via badfilterTargets
    }
    if (badfilterTargets.has(line)) {
      report.badfiltersApplied += 1;
      continue;
    }

    // Cosmetic / scriptlet filters. Network filters never contain ##, #@#
    // or #?# outside a regex, and regex filters start with / or @@/.
    const isRegexLine = /^(@@)?\/.*\/(\$.*)?$/.test(line) && !line.includes('##');
    const cosmeticMatch = !isRegexLine && line.match(/^([^#]*)(#@\?#|#\?#|#@#|##|#\$#|#%#)(.+)$/);
    if (cosmeticMatch) {
      const [, domainPart, marker, selector] = cosmeticMatch;
      if (selector.startsWith('+js(') || selector.startsWith('script:inject')) {
        report.scriptlets += 1;
        report.unsupported.push({ line, reason: 'scriptlet deferred to curated registry (Phase 4)' });
        continue;
      }
      if (marker.includes('?') || selector.includes(':has-text(') || selector.includes(':xpath(') ||
          selector.includes(':matches-css') || selector.includes(':min-text-length')) {
        report.proceduralCosmetic += 1;
        report.unsupported.push({ line, reason: 'procedural cosmetic filter deferred (Phase 2 decision)' });
        continue;
      }
      if (marker === '#$#' || marker === '#%#') {
        report.unsupported.push({ line, reason: 'style/script cosmetic injection deferred (Phase 2/4)' });
        continue;
      }
      const domains = domainPart
        ? domainPart.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean)
        : ['*'];
      const positive = domains.filter((d) => !d.startsWith('~'));
      const negative = domains.filter((d) => d.startsWith('~'));
      if (negative.length && collectCosmetic) {
        report.notes.push({ line, note: `cosmetic domain exclusions recorded: ${negative.join(',')}` });
      }
      if (marker === '#@#') {
        report.cosmeticExceptions += 1;
        pushCosmetic(cosmeticExceptions, positive.length ? positive : ['*'], selector);
      } else {
        report.cosmeticFilters += 1;
        pushCosmetic(cosmetic, positive.length ? positive : ['*'], selector);
      }
      continue;
    }

    // Network filters
    report.networkFilters += 1;
    const isException = line.startsWith('@@');
    const body = isException ? line.slice(2) : line;
    const [pattern, optionString] = splitPatternAndOptions(body);
    const opts = parseOptions(optionString);

    if (opts.cosmeticOnly) {
      report.cosmeticOptionFilters += 1;
      report.unsupported.push({ line, reason: 'cosmetic-option filter deferred to Phase 2 cosmetic engine' });
      continue;
    }
    const isPopup = opts.popupOnly;
    if (isPopup) {
      report.popupFilters += 1;
      if (!compilePopup) {
        report.unsupported.push({ line, reason: 'popup/popunder filter deferred to Phase 3 popup guard' });
        continue;
      }
      // Phase 3 popup guard: a popup filter matches the destination of a
      // popup/popunder navigation. DNR has no popup resource type, so it
      // compiles to a main_frame rule. domainType thirdParty keeps
      // same-site navigations working; measured in Chromium, a typed
      // navigation also counts as thirdParty, so generic patterns are
      // Max-only in the Phase 3 split and host-anchored popup domains
      // (ad/popup networks) ship in Balanced.
      if (opts.unsupported.length) {
        report.unsupported.push({ line, reason: [...new Set(opts.unsupported)].join('; ') });
        continue;
      }
    }
    if (opts.unsupported.length) {
      report.unsupported.push({ line, reason: [...new Set(opts.unsupported)].join('; ') });
      continue;
    }
    for (const note of opts.notes) {
      if (collectCosmetic || report.notes.length < 20) report.notes.push({ line, note });
    }

    const priority = opts.important ? (isException ? 4 : 3) : isException ? 2 : 1;
    let action = { type: isException ? 'allow' : 'block' };
    if (opts.removeParams.length && !isException && !isPopup) {
      action = {
        type: 'redirect',
        redirect: { transform: { queryTransform: { removeParams: opts.removeParams } } },
      };
    }
    const baseCondition = {};
    if (opts.resourceTypes.length) baseCondition.resourceTypes = [...new Set(opts.resourceTypes)];
    if (opts.excludedResourceTypes.length) baseCondition.excludedResourceTypes = [...new Set(opts.excludedResourceTypes)];
    if (opts.domainType) baseCondition.domainType = opts.domainType;
    if (opts.initiatorDomains.length) baseCondition.initiatorDomains = [...new Set(opts.initiatorDomains)];
    if (opts.excludedInitiatorDomains.length) baseCondition.excludedInitiatorDomains = [...new Set(opts.excludedInitiatorDomains)];
    if (opts.excludedRequestDomains.length) baseCondition.excludedRequestDomains = [...new Set(opts.excludedRequestDomains)];
    if (opts.matchCase) baseCondition.isUrlFilterCaseSensitive = true;

    if (isPopup) {
      baseCondition.resourceTypes = ['main_frame'];
      delete baseCondition.excludedResourceTypes;
      if (!baseCondition.domainType) baseCondition.domainType = 'thirdParty';
    }
    const meta = {
      source: sourceName,
      category: isPopup ? 'popups' : category,
      allow: isException,
      important: opts.important,
      mainFrame: baseCondition.resourceTypes?.includes('main_frame') ?? false,
      popup: isPopup,
      popupKind: !isPopup ? null
        : isException ? 'exception'
        : pattern.startsWith('||') ? 'host'
        : (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) ? 'regex'
        : 'generic',
    };

    // $to= restricts destination domains; combine with pattern if specific.
    if (opts.requestDomains.length && (pattern === '*' || pattern === '')) {
      individualRules.push({
        priority, action,
        condition: { ...baseCondition, requestDomains: opts.requestDomains },
        _meta: { ...meta, kind: 'host' },
      });
      continue;
    }
    if (opts.requestDomains.length) baseCondition.requestDomains = opts.requestDomains;

    // Plain host filter: ||host^ -> group into requestDomains.
    const hostMatch = pattern.match(/^\|\|([a-z0-9.-]+)\^?$/i);
    if (hostMatch && HOST_RE.test(hostMatch[1]) && !baseCondition.requestDomains) {
      const signature = JSON.stringify({ action, priority, baseCondition });
      if (!hostGroups.has(signature)) {
        hostGroups.set(signature, { domains: new Set(), action, priority, baseCondition, meta });
      }
      const group = hostGroups.get(signature);
      const host = hostMatch[1].toLowerCase();
      if (group.domains.has(host)) {
        report.duplicatesRemoved += 1;
      } else {
        group.domains.add(host);
        report.groupedHostFilters += 1;
      }
      continue;
    }

    // Regex filter: /pattern/
    if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) {
      const regex = pattern.slice(1, -1);
      if (isAggressiveTldRegex(regex)) {
        report.unsupported.push({ line, reason: 'aggressive whole-TLD regex excluded per Phase 0 audit' });
        continue;
      }
      const incompatible = isRegexCompatible(regex);
      if (incompatible) {
        report.unsupported.push({ line, reason: `regex uses ${incompatible}, RE2 incompatible` });
        continue;
      }
      if (regex.length > 2000) {
        report.unsupported.push({ line, reason: 'regex longer than 2000 chars' });
        continue;
      }
      individualRules.push({
        priority, action,
        condition: { ...baseCondition, regexFilter: regex },
        _meta: { ...meta, kind: 'regex', specificity: regex.length },
      });
      continue;
    }

    // URL pattern filter -> urlFilter (DNR supports ||, |, ^, * anchors).
    if (!pattern && !(baseCondition.initiatorDomains || baseCondition.resourceTypes)) {
      report.unsupported.push({ line, reason: 'empty pattern without restricting options' });
      continue;
    }
    if (!pattern) {
      // $options-only filter: match everything under the restrictions.
      individualRules.push({
        priority, action,
        condition: { ...baseCondition },
        _meta: { ...meta, kind: 'pattern', specificity: 0 },
      });
      continue;
    }
    if (/["<>`\\{}]/.test(pattern)) {
      report.unsupported.push({ line, reason: 'pattern contains characters invalid in DNR urlFilter' });
      continue;
    }
    if (pattern === '*') {
      // Match-everything pattern: the other conditions carry the meaning.
      // DNR accepts a condition with initiator/resource restrictions and no
      // URL matcher; keep an explicit regex only if nothing else restricts.
      if (baseCondition.initiatorDomains || baseCondition.resourceTypes || baseCondition.requestDomains) {
        individualRules.push({
          priority, action,
          condition: { ...baseCondition },
          _meta: { ...meta, kind: 'pattern', specificity: 0 },
        });
      } else {
        report.unsupported.push({ line, reason: 'unrestricted match-all pattern refused for safety' });
      }
      continue;
    }
    let sanitized = pattern;
    if (sanitized.startsWith('||')) {
      const hostSegment = sanitized.slice(2).split(/[\/^*:]/)[0];
      if (!hostSegment || sanitized[2] === '*') {
        // DNR domain anchor must be followed by a literal domain; a wildcard
        // host pattern degrades to a plain substring pattern.
        sanitized = sanitized.slice(2);
        if (report.notes.length < 20) report.notes.push({ line, note: 'wildcard domain anchor degraded to substring pattern' });
      }
    }
    const innerPipe = sanitized.replace(/^\|\|/, '').replace(/^\|/, '').replace(/\|$/, '');
    if (innerPipe.includes('|')) {
      report.unsupported.push({ line, reason: 'pipe character inside pattern, invalid in DNR urlFilter' });
      continue;
    }
    const urlFilter = encodePattern(sanitized);
    const specificity =
      urlFilter.length +
      (urlFilter.startsWith('||') ? 20 : 0) +
      (urlFilter.includes('/') ? 10 : 0) +
      (baseCondition.initiatorDomains ? 15 : 0) +
      (baseCondition.resourceTypes ? 5 : 0);
    individualRules.push({
      priority, action,
      condition: { ...baseCondition, urlFilter },
      _meta: { ...meta, kind: 'pattern', specificity },
    });
  }

  const rules = [];
  for (const group of hostGroups.values()) {
    const domains = [...group.domains].sort();
    for (let i = 0; i < domains.length; i += DOMAINS_PER_RULE) {
      rules.push({
        priority: group.priority,
        action: group.action,
        condition: { ...group.baseCondition, requestDomains: domains.slice(i, i + DOMAINS_PER_RULE) },
        _meta: { ...group.meta, kind: 'host', specificity: 1000 },
      });
    }
  }
  rules.push(...individualRules);
  rules.forEach((rule, i) => { rule.id = i + 1; });
  report.dnrRules = rules.length;

  return { rules, cosmetic, cosmeticExceptions, report };
}

// Compiles several lists together: shared dedupe set and global badfilter
// resolution (unbreak badfilters disable filters from other lists).
export function compileLists(lists, options = {}) {
  const badfilterTargets = new Set();
  const prepared = lists.map(({ name, text, category }) => {
    const { text: kept, includes, droppedByPreprocessor } = preprocess(text);
    for (const line of kept.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/(^|,|\$)badfilter(,|$)/.test(trimmed) && !trimmed.includes('##')) {
        badfilterTargets.add(badfilterTarget(trimmed));
      }
    }
    return { name, text: kept, category, includes, droppedByPreprocessor };
  });

  const seen = new Set();
  const results = prepared.map(({ name, text, category, includes, droppedByPreprocessor }) => {
    const { rules, report } = compileFilters(text, name, {
      seen, badfilterTargets, collectCosmetic: false, category,
      compilePopup: options.compilePopup ?? false,
    });
    report.includes = includes;
    report.droppedByPreprocessor = droppedByPreprocessor;
    return { name, category, rules, report };
  });

  const allRules = results.flatMap((r) => r.rules);
  return { results, allRules, badfilterTargetCount: badfilterTargets.size };
}

// Splits the merged rule pool into Balanced (core) and Max (extra) rulesets
// inside the guaranteed static budget. Selection order: allow/exception and
// important first, then main-frame (badware) rules, grouped host rules, then
// pattern rules by specificity. Block regex rules go to Max (expensive);
// allow/important regex stays in Balanced. Anything beyond both caps is
// dropped and returned for honest counting.
export function splitIntoRulesets(allRules, { coreCap = 18000, maxCap = 9500 } = {}) {
  const rank = (rule) => {
    const m = rule._meta ?? {};
    if (m.allow) return 0;
    if (m.important) return 1;
    if (m.mainFrame) return 2;
    if (m.kind === 'host') return 3;
    if (m.kind === 'pattern') return 4;
    return 5; // block regex
  };
  const sorted = [...allRules].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return (b._meta?.specificity ?? 0) - (a._meta?.specificity ?? 0);
  });

  const core = [];
  const max = [];
  const dropped = [];
  for (const rule of sorted) {
    const isBlockRegex = rank(rule) === 5;
    if (!isBlockRegex && core.length < coreCap) core.push(rule);
    else if (max.length < maxCap) max.push(rule);
    else if (core.length < coreCap) core.push(rule);
    else dropped.push(rule);
  }

  const finalize = (rules) => {
    // Sort by category so rule id ranges map to categories for stats.
    const byCategory = [...rules].sort((a, b) =>
      (a._meta?.category ?? '').localeCompare(b._meta?.category ?? ''));
    const ranges = [];
    byCategory.forEach((rule, i) => {
      rule.id = i + 1;
      const cat = rule._meta?.category ?? 'other';
      const last = ranges[ranges.length - 1];
      if (last && last.category === cat && last.end === i) last.end = i + 1;
      else ranges.push({ start: i + 1, end: i + 1, category: cat });
    });
    const clean = byCategory.map(({ _meta, ...rule }) => rule);
    return { rules: clean, ranges };
  };

  return { core: finalize(core), max: finalize(max), dropped };
}

export function validateRules(rules) {
  const errors = [];
  const ids = new Set();
  const validActions = ['block', 'allow', 'allowAllRequests', 'redirect', 'upgradeScheme', 'modifyHeaders'];
  for (const rule of rules) {
    if (!Number.isInteger(rule.id) || rule.id < 1) errors.push(`bad id: ${rule.id}`);
    if (ids.has(rule.id)) errors.push(`duplicate id: ${rule.id}`);
    ids.add(rule.id);
    if (!validActions.includes(rule.action?.type)) errors.push(`rule ${rule.id}: bad action`);
    const c = rule.condition ?? {};
    // urlFilter and regexFilter are mutually exclusive; requestDomains can
    // legitimately combine with either (both conditions must match).
    if (c.urlFilter && c.regexFilter) errors.push(`rule ${rule.id}: both urlFilter and regexFilter`);
    const matchers = ['urlFilter', 'regexFilter', 'requestDomains'].filter((k) => k in c);
    if (matchers.length === 0 && !c.initiatorDomains && !c.resourceTypes) {
      errors.push(`rule ${rule.id}: no matcher and no restricting condition`);
    }
    if (c.urlFilter !== undefined) {
      if (!c.urlFilter || c.urlFilter === '*') errors.push(`rule ${rule.id}: empty urlFilter`);
      if (/[^\x21-\x7E]/.test(c.urlFilter)) errors.push(`rule ${rule.id}: non-ASCII urlFilter`);
      if (/["<>`\\{}]/.test(c.urlFilter)) errors.push(`rule ${rule.id}: invalid urlFilter characters`);
      if (c.urlFilter.startsWith('||*')) errors.push(`rule ${rule.id}: wildcard after domain anchor`);
      const inner = c.urlFilter.replace(/^\|\|/, '').replace(/^\|/, '').replace(/\|$/, '');
      if (inner.includes('|')) errors.push(`rule ${rule.id}: pipe inside urlFilter`);
    }
    for (const key of ['requestDomains', 'excludedRequestDomains', 'initiatorDomains', 'excludedInitiatorDomains']) {
      if (c[key]) {
        for (const d of c[key]) {
          if (!HOST_RE.test(d)) errors.push(`rule ${rule.id}: invalid ${key} entry ${d}`);
        }
      }
    }
    if (c.regexFilter && c.regexFilter.length > 2000) errors.push(`rule ${rule.id}: regex too long`);
    if (c.resourceTypes && c.excludedResourceTypes) {
      errors.push(`rule ${rule.id}: both resourceTypes and excludedResourceTypes`);
    }
  }
  return errors;
}

function main() {
  const [input, outDir] = process.argv.slice(2);
  if (!input || !outDir) {
    console.error('Usage: node compiler.mjs <filters.txt> <output-dir>');
    process.exit(2);
  }
  const text = readFileSync(input, 'utf8');
  const { rules, cosmetic, cosmeticExceptions, report } = compileFilters(text, input);
  const errors = validateRules(rules);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'rules.json'), JSON.stringify(rules.map(({ _meta, ...r }) => r), null, 2));
  writeFileSync(join(outDir, 'cosmetic.json'), JSON.stringify({ cosmetic, cosmeticExceptions }, null, 2));
  writeFileSync(join(outDir, 'report.json'), JSON.stringify({ ...report, validationErrors: errors }, null, 2));
  console.log(JSON.stringify({ ...report, validationErrors: errors }, null, 2));
  if (errors.length) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
