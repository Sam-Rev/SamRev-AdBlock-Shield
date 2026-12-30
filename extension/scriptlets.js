// SamRev AdBlock Shield - curated scriptlet runtime (MAIN world, Phase 4).
// Every implementation below was written for this project. Filter lists
// can only select a function by allowlisted name and pass constrained
// string arguments (validated in the service worker and re-validated
// here). There is no eval, no Function constructor, and no remote code:
// a malicious list line cannot inject arbitrary JavaScript through this
// file. Calls arrive via a CustomEvent from our isolated content script
// after the service worker looked them up for this hostname and mode.

(() => {
  if (window.__samrevScriptlets) return;
  window.__samrevScriptlets = true;

  const ALLOWED = new Set([
    'set', 'rmnt', 'ra', 'rc', 'nobab', 'nofab', 'refresh-defuser',
    'popads-dummy', 'aopr', 'aopw', 'acs', 'aeld', 'aost', 'nowoif',
    'nostif', 'nosiif', 'noeval-if', 'no-fetch-if', 'no-xhr-if',
    'json-prune', 'nowebrtc',
  ]);
  const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor']);
  const PATH_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;

  // Full argument-schema mirror of shared.js SCRIPTLET_SPECS (Phase 6):
  // calls arrive via a page-visible CustomEvent, so a page forging the
  // event must still be unable to pass arguments outside the schema.
  // Forgery can only affect the forging page itself (same origin, no
  // privilege gain), but paused sites and argument safety hold anyway.
  const SPECS = {
    set: ['propertyPath', 'constant'], rmnt: ['selector', 'pattern?'],
    ra: ['attrName', 'selector?'], rc: ['classNames', 'selector?', 'stay?'],
    nobab: [], nofab: [], 'refresh-defuser': [], 'popads-dummy': [],
    aopr: ['propertyPath'], aopw: ['propertyPath'],
    acs: ['propertyPath', 'pattern?', 'pattern?'],
    aeld: ['eventPattern', 'pattern?'], aost: ['propertyPath', 'pattern?'],
    nowoif: ['pattern?'], nostif: ['pattern?', 'delay?'],
    nosiif: ['pattern?', 'delay?'], 'noeval-if': ['pattern?'],
    'no-fetch-if': ['pattern?'], 'no-xhr-if': ['pattern?'],
    'json-prune': ['prunePaths', 'requiredPaths?'], nowebrtc: [],
  };
  const CONSTANT_RE = /^(true|false|null|undefined|noopFunc|trueFunc|falseFunc|noopPromiseResolve|emptyArr|emptyObj|emptyStr|zero|one|-1|yes|no|\{\}|\[\])$/;
  function safePattern(value) {
    const m = value.match(/^\/(.*)\/([a-z]*)$/s);
    if (m) {
      if (!/^[imsu]*$/.test(m[2])) return false;
      if (/(\([^)]*[+*][^)]*\))[+*{]/.test(m[1])) return false;
      try { new RegExp(m[1]); return true; } catch { return false; }
    }
    return !/[<>]/.test(value);
  }
  function validArg(kind, value) {
    if (typeof value !== 'string' || value.length > 300) return false;
    switch (kind.replace(/\?$/, '')) {
      case 'propertyPath': {
        if (!PATH_RE.test(value)) return false;
        const seg = value.split('.');
        return !seg.some((x, i) => FORBIDDEN_SEGMENTS.has(x)
          || (x === 'prototype' && i === seg.length - 1));
      }
      case 'constant':
        return CONSTANT_RE.test(value) || /^-?\d{1,6}$/.test(value)
          || /^'[^'<>]{0,60}'$/.test(value);
      case 'pattern': return safePattern(value);
      case 'selector':
        return value.length <= 500 && !/[\n\r{};]/.test(value)
          && !/^\s*[>+~]/.test(value);
      case 'attrName': return /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/.test(value);
      case 'classNames':
        return value.split('|').every((c) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(c));
      case 'eventPattern':
        return value === '' || safePattern(value);
      case 'delay': return /^\d{1,6}$/.test(value);
      case 'stay': return value === 'stay';
      case 'prunePaths':
      case 'requiredPaths':
        return value.split(/\s+/).every((path) =>
          /^[A-Za-z0-9_$]+(\.[A-Za-z0-9_$]+|\.\[\])*$/.test(path)
          && !path.split('.').some((x) => FORBIDDEN_SEGMENTS.has(x) || x === 'prototype'));
      default: return false;
    }
  }
  function validCall(call) {
    if (!call || !ALLOWED.has(call.n) || !Array.isArray(call.a)) return false;
    const spec = SPECS[call.n];
    const required = spec.filter((a) => !a.endsWith('?')).length;
    if (call.a.length < required || call.a.length > spec.length) return false;
    return call.a.every((arg, i) => validArg(spec[i], arg));
  }

  function patternRegExp(arg) {
    if (!arg) return null;
    const m = String(arg).match(/^\/(.*)\/([a-z]*)$/s);
    try {
      if (m) return new RegExp(m[1], m[2].replace(/[gy]/g, ''));
      return new RegExp(String(arg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    } catch {
      return null;
    }
  }
  function matchesPattern(arg, text) {
    if (!arg) return true;
    const re = patternRegExp(arg);
    return re ? re.test(String(text ?? '')) : false;
  }

  function resolveParent(path, create) {
    if (!PATH_RE.test(path)) return null;
    const segments = path.split('.');
    if (segments.some((seg, i) =>
      FORBIDDEN_SEGMENTS.has(seg)
      || (seg === 'prototype' && i === segments.length - 1))) return null;
    let obj = window;
    for (const seg of segments.slice(0, -1)) {
      if (obj == null) return null;
      if (!(seg in obj) || obj[seg] == null) {
        if (!create) return null;
        try {
          Object.defineProperty(obj, seg, {
            value: {}, writable: true, configurable: true, enumerable: true,
          });
        } catch {
          return null;
        }
      }
      obj = obj[seg];
    }
    return { obj, key: segments[segments.length - 1] };
  }

  const noop = function () {};
  const CONSTANTS = {
    true: true, false: false, null: null, undefined: undefined,
    noopFunc: noop, trueFunc: () => true, falseFunc: () => false,
    noopPromiseResolve: () => Promise.resolve(),
    emptyArr: [], emptyObj: {}, emptyStr: '', zero: 0, one: 1, '-1': -1,
    yes: 'yes', no: 'no', '{}': {}, '[]': [],
  };
  function constantValue(raw) {
    if (raw in CONSTANTS) return CONSTANTS[raw];
    if (/^-?\d{1,6}$/.test(raw)) return Number(raw);
    const quoted = raw.match(/^'([^'<>]{0,60})'$/);
    if (quoted) return quoted[1];
    return undefined;
  }

  function defineConstant(path, rawValue) {
    const target = resolveParent(path, true);
    if (!target) return;
    const value = constantValue(rawValue);
    try {
      Object.defineProperty(target.obj, target.key, {
        get: () => value,
        set: noop,
        configurable: true,
        enumerable: true,
      });
    } catch { /* non-configurable page property: leave it alone */ }
  }

  function abortOnAccess(path, onRead, onWrite) {
    const target = resolveParent(path, true);
    if (!target) return;
    try {
      Object.defineProperty(target.obj, target.key, {
        get() {
          if (onRead) throw new ReferenceError(target.key);
          return undefined;
        },
        set() {
          if (onWrite) throw new ReferenceError(target.key);
        },
        configurable: true,
        enumerable: true,
      });
    } catch { /* leave non-configurable properties alone */ }
  }

  function wrapFunction(path, wrapper) {
    const target = resolveParent(path, false);
    if (!target || typeof target.obj[target.key] !== 'function') return;
    const original = target.obj[target.key];
    try {
      Object.defineProperty(target.obj, target.key, {
        value: wrapper(original),
        writable: true,
        configurable: true,
      });
    } catch { /* ignore */ }
  }

  function observeDom(callback) {
    const run = () => { try { callback(); } catch { /* never break page */ } };
    run();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run, { once: true });
    }
    const observer = new MutationObserver(() => run());
    const start = () => {
      if (document.documentElement) {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
    };
    start();
    setTimeout(() => observer.disconnect(), 30000);
  }

  const IMPLEMENTATIONS = {
    set: ([path, value]) => defineConstant(path, value),
    aopr: ([path]) => abortOnAccess(path, true, false),
    aopw: ([path]) => abortOnAccess(path, false, true),
    acs: ([path, pattern, exception]) => wrapFunction(path, (original) =>
      function (...args) {
        const script = document.currentScript;
        const text = script?.textContent ?? '';
        if (script && matchesPattern(pattern, text)
          && !(exception && matchesPattern(exception, text))) {
          throw new ReferenceError('acs');
        }
        return original.apply(this, args);
      }),
    aost: ([path, pattern]) => wrapFunction(path, (original) =>
      function (...args) {
        if (matchesPattern(pattern, new Error().stack ?? '')) {
          throw new ReferenceError('aost');
        }
        return original.apply(this, args);
      }),
    aeld: ([eventPattern, handlerPattern]) => {
      const original = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        const typeMatches = !eventPattern || matchesPattern(eventPattern, type);
        const handlerText = typeof listener === 'function'
          ? Function.prototype.toString.call(listener) : '';
        if (typeMatches && matchesPattern(handlerPattern, handlerText)) return;
        return original.call(this, type, listener, options);
      };
    },
    rmnt: ([selector, pattern]) => observeDom(() => {
      for (const el of document.querySelectorAll(selector)) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
          if (matchesPattern(pattern, node.textContent)) node.remove();
        }
      }
    }),
    ra: ([attr, selector]) => observeDom(() => {
      const els = selector
        ? document.querySelectorAll(selector)
        : document.querySelectorAll(`[${attr}]`);
      for (const el of els) el.removeAttribute(attr);
    }),
    rc: ([classes, selector, stay]) => {
      const names = classes.split('|');
      const strip = () => {
        const els = selector
          ? document.querySelectorAll(selector)
          : document.querySelectorAll(names.map((c) => `.${c}`).join(','));
        for (const el of els) el.classList.remove(...names);
      };
      if (stay === 'stay') observeDom(strip);
      else { strip(); document.addEventListener('DOMContentLoaded', strip, { once: true }); }
    },
    nobab: () => {
      const dummy = function () {
        return {
          onDetected: noop, onNotDetected: noop, setOption: noop,
          check: noop, emitEvent: noop,
        };
      };
      try {
        Object.defineProperty(window, 'BlockAdBlock', { value: dummy, configurable: true });
        Object.defineProperty(window, 'blockAdBlock', { value: new dummy(), configurable: true });
      } catch { /* ignore */ }
    },
    nofab: () => {
      const dummy = function () {
        return { onDetected: noop, onNotDetected: noop, setOption: noop, check: noop };
      };
      try {
        Object.defineProperty(window, 'FuckAdBlock', { value: dummy, configurable: true });
        Object.defineProperty(window, 'fuckAdBlock', { value: new dummy(), configurable: true });
      } catch { /* ignore */ }
    },
    'refresh-defuser': () => observeDom(() => {
      for (const meta of document.querySelectorAll('meta[http-equiv="refresh" i]')) {
        meta.remove();
      }
    }),
    'popads-dummy': () => {
      try {
        Object.defineProperty(window, 'PopAds', { value: {}, configurable: true });
      } catch { /* ignore */ }
    },
    nowoif: ([pattern]) => {
      const original = window.open;
      window.open = function (url, ...rest) {
        if (matchesPattern(pattern, url ?? '')) {
          return {
            closed: false, close: noop, focus: noop, blur: noop,
            postMessage: noop, location: { href: '' }, document: { write: noop },
          };
        }
        return original.call(window, url, ...rest);
      };
    },
    nostif: ([pattern]) => {
      const original = window.setTimeout;
      window.setTimeout = function (callback, delay, ...args) {
        const text = typeof callback === 'function'
          ? Function.prototype.toString.call(callback) : String(callback ?? '');
        if (pattern && matchesPattern(pattern, text)) return 0;
        return original.call(window, callback, delay, ...args);
      };
    },
    nosiif: ([pattern]) => {
      const original = window.setInterval;
      window.setInterval = function (callback, delay, ...args) {
        const text = typeof callback === 'function'
          ? Function.prototype.toString.call(callback) : String(callback ?? '');
        if (pattern && matchesPattern(pattern, text)) return 0;
        return original.call(window, callback, delay, ...args);
      };
    },
    'noeval-if': ([pattern]) => {
      const original = window.eval;
      window.eval = function (code) {
        if (matchesPattern(pattern, code ?? '')) return undefined;
        return original.call(window, code);
      };
    },
    'no-fetch-if': ([pattern]) => {
      const original = window.fetch;
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input?.url ?? '');
        if (matchesPattern(pattern, url)) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return original.call(window, input, init);
      };
    },
    'no-xhr-if': ([pattern]) => {
      const original = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        if (matchesPattern(pattern, url ?? '')) {
          this.__samrevBlocked = true;
          return original.call(this, method, 'about:blank', ...rest);
        }
        return original.call(this, method, url, ...rest);
      };
    },
    'json-prune': ([prunePaths, requiredPaths]) => {
      const prune = prunePaths.split(/\s+/).filter(Boolean);
      const required = (requiredPaths ?? '').split(/\s+/).filter(Boolean);
      const original = JSON.parse;
      const deletePath = (obj, segments) => {
        if (!obj || typeof obj !== 'object' || !segments.length) return;
        const [head, ...rest] = segments;
        if (head === '[]') {
          if (Array.isArray(obj)) obj.forEach((item) => deletePath(item, rest));
          return;
        }
        if (!rest.length) {
          try { delete obj[head]; } catch { /* ignore */ }
          return;
        }
        deletePath(obj[head], rest);
      };
      const hasPath = (obj, segments) => {
        let current = obj;
        for (const seg of segments) {
          if (seg === '[]') return Array.isArray(current) && current.length > 0;
          if (!current || typeof current !== 'object' || !(seg in current)) return false;
          current = current[seg];
        }
        return true;
      };
      JSON.parse = function (text, reviver) {
        const result = original.call(JSON, text, reviver);
        if (result && typeof result === 'object'
          && required.every((path) => hasPath(result, path.split('.')))) {
          for (const path of prune) deletePath(result, path.split('.'));
        }
        return result;
      };
    },
    nowebrtc: () => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
        try {
          Object.defineProperty(window, name, { value: undefined, configurable: true });
        } catch { /* ignore */ }
      }
    },
  };

  let applied = 0;
  window.addEventListener('samrev-scriptlets', (event) => {
    const calls = event.detail?.calls;
    if (!Array.isArray(calls)) return;
    for (const call of calls.slice(0, 100)) {
      if (!validCall(call)) continue;
      try {
        IMPLEMENTATIONS[call.n](call.a);
        applied += 1;
      } catch { /* one bad call must never break the page or the rest */ }
    }
    if (document.documentElement) {
      document.documentElement.dataset.samrevScriptlets = String(applied);
    }
  });
})();
