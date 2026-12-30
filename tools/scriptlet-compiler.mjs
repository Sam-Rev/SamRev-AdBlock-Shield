// SamRev AdBlock Shield - Phase 4 scriptlet compiler.
// Parses +js(...) scriptlet filters from the pinned lists, validates every
// call against the curated registry spec in extension/shared.js, and
// emits a per-domain dataset. Only allowlisted names with schema-valid
// arguments ship; everything else is deferred with a counted reason.
// Filter lists can never inject code: they select a bundled function by
// name and supply constrained string arguments.

import { preprocess } from './rules-compiler/compiler.mjs';
import {
  SCRIPTLET_SPECS, validateScriptletCall, parseScriptletCall, isValidHostname,
} from '../extension/shared.js';

const ENTITY_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.\*$/i;

export function compileScriptlets(lists) {
  const seen = new Set();
  const sites = new Map(); // domain -> Map key -> {n, a}
  const entitySites = new Map();
  const generic = new Map();
  const exceptions = new Map(); // domain -> Set of keys (name+args)
  const perName = new Map(); // name -> {filters, shipped, deferred}
  const perList = [];

  const nameStat = (name) => {
    if (!perName.has(name)) {
      perName.set(name, {
        name,
        tier: SCRIPTLET_SPECS[name]?.tier ?? null,
        implemented: Boolean(SCRIPTLET_SPECS[name]),
        filters: 0,
        shippedCalls: 0,
        deferred: 0,
      });
    }
    return perName.get(name);
  };
  const addCall = (map, domain, call) => {
    if (!map.has(domain)) map.set(domain, new Map());
    const key = JSON.stringify(call);
    if (!map.get(domain).has(key)) map.get(domain).set(key, call);
  };

  for (const { name: listName, text } of lists) {
    const report = {
      name: listName, scriptletFilters: 0, shipped: 0, duplicatesRemoved: 0,
      exceptions: 0, deferred: {},
    };
    const defer = (reason) => {
      report.deferred[reason] = (report.deferred[reason] ?? 0) + 1;
    };
    const { text: kept } = preprocess(text);
    for (const rawLine of kept.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('!') || line.startsWith('[')) continue;
      const m = line.match(/^([^#]*)(#@#|##)\+js\((.*)\)$/s);
      if (!m) continue;
      if (seen.has(line)) {
        report.duplicatesRemoved += 1;
        continue;
      }
      seen.add(line);
      report.scriptletFilters += 1;
      const [, domainPart, marker, inner] = m;
      const call = parseScriptletCall(inner);
      if (!call) {
        defer('unparseable scriptlet call');
        continue;
      }
      const stat = nameStat(call.name);
      stat.filters += 1;
      const domains = domainPart
        ? domainPart.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean)
        : ['*'];
      const positive = domains.filter((d) => !d.startsWith('~'));
      const negative = domains.filter((d) => d.startsWith('~')).map((d) => d.slice(1));
      if (negative.length) {
        // Negative-domain scriptlets are rare; defer rather than guess.
        defer('negative-domain scriptlet deferred');
        stat.deferred += 1;
        continue;
      }
      const validDomains = positive.filter(
        (d) => d === '*' || isValidHostname(d) || ENTITY_RE.test(d));
      if (!validDomains.length) {
        defer('no valid domain in scriptlet filter');
        stat.deferred += 1;
        continue;
      }
      const entry = { n: call.name, a: call.args };
      if (marker === '#@#') {
        report.exceptions += 1;
        for (const domain of validDomains) {
          if (!exceptions.has(domain)) exceptions.set(domain, new Set());
          exceptions.get(domain).add(JSON.stringify(entry));
        }
        continue;
      }
      const problem = validateScriptletCall(call.name, call.args);
      if (problem) {
        defer(problem.startsWith('scriptlet not in curated registry')
          ? 'scriptlet not in curated registry'
          : 'scriptlet arguments failed validation');
        stat.deferred += 1;
        continue;
      }
      report.shipped += 1;
      stat.shippedCalls += 1;
      for (const domain of validDomains) {
        if (domain === '*') addCall(generic, '*', entry);
        else if (ENTITY_RE.test(domain)) addCall(entitySites, domain, entry);
        else addCall(sites, domain, entry);
      }
    }
    perList.push(report);
  }

  // Apply exceptions: remove matching calls per domain (and globally).
  const globalExceptions = exceptions.get('*') ?? new Set();
  const applyExceptions = (map) => {
    for (const [domain, calls] of map) {
      const domainExceptions = exceptions.get(domain) ?? new Set();
      for (const key of [...calls.keys()]) {
        if (globalExceptions.has(key) || domainExceptions.has(key)) calls.delete(key);
      }
      if (!calls.size) map.delete(domain);
    }
  };
  applyExceptions(sites);
  applyExceptions(entitySites);
  applyExceptions(generic);

  const mapToObject = (map) => Object.fromEntries(
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([domain, calls]) => [domain, [...calls.values()]]),
  );
  const dataset = {
    version: 1,
    sites: mapToObject(sites),
    entitySites: mapToObject(entitySites),
    generic: [...(generic.get('*')?.values() ?? [])],
  };
  const countCalls = (obj) => Object.values(obj).reduce((s, arr) => s + arr.length, 0);
  const totals = {
    scriptletFilters: perList.reduce((s, r) => s + r.scriptletFilters, 0),
    shippedFilters: perList.reduce((s, r) => s + r.shipped, 0),
    duplicatesRemoved: perList.reduce((s, r) => s + r.duplicatesRemoved, 0),
    exceptions: perList.reduce((s, r) => s + r.exceptions, 0),
    siteDomains: Object.keys(dataset.sites).length,
    siteCalls: countCalls(dataset.sites),
    entityPatterns: Object.keys(dataset.entitySites).length,
    entityCalls: countCalls(dataset.entitySites),
    genericCalls: dataset.generic.length,
    deferred: perList.reduce((acc, r) => {
      for (const [reason, count] of Object.entries(r.deferred)) {
        acc[reason] = (acc[reason] ?? 0) + count;
      }
      return acc;
    }, {}),
  };
  totals.deferredTotal = Object.values(totals.deferred).reduce((a, b) => a + b, 0);
  const registry = [...perName.values()].sort((a, b) => b.filters - a.filters);
  return { dataset, perList, totals, registry };
}
