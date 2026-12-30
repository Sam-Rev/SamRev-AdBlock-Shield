// SamRev AdBlock Shield - YouTube Shield module (MAIN world, Phase 5).
// Written for this project from scratch. Same technique family as other
// blockers (prune ad fields from player responses before the player reads
// them), own reviewed code, nothing copied from any competitor.
//
// Design rules:
// - Fail-open everywhere: any error leaves the original response, object
//   or page exactly as YouTube sent it. The video must never break.
// - Paused-respecting: hooks install synchronously at document_start but
//   stay inert until the isolated bridge (youtube-bridge.js) confirms
//   this site is not paused. The bridge reads local storage directly, so
//   the enable signal normally lands within milliseconds, before the
//   player consumes its first response. Inline data is trapped with a
//   getter that prunes at read time, so an enable that arrives after the
//   inline assignment still applies.
// - No attestation spoofing, no fake Premium state, no account-risk
//   tricks, no auto-clicking skip buttons. Enforcement dialogs are
//   hidden cosmetically by the bridge; nothing here impersonates the
//   user or the client.
// - Balanced and Max both enable this module: YouTube video ads are a
//   core expectation, not a strict-mode extra. Max additionally hides
//   Premium upsell annoyances via the bridge stylesheet.

(() => {
  if (window.__samrevYouTube) return;

  const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots'];
  const MARKERS = ['adPlacements', 'playerAds', 'adSlots', 'adSlotRenderer'];
  const API_RE = /\/youtubei\/v1\/(player|next|browse|search|guide|reel|get_watch)|\/api\/stats\/|player\?/;
  let enabled = false;
  let prunedResponses = 0;
  let prunedKeys = 0;

  function publish() {
    try {
      const root = document.documentElement;
      if (root) {
        root.dataset.samrevYoutubeEnabled = enabled ? '1' : '0';
        root.dataset.samrevYoutubePruned = String(prunedResponses);
        root.dataset.samrevYoutubeKeys = String(prunedKeys);
      }
    } catch { /* dataset is diagnostics only */ }
  }

  // Bounded recursive prune. Removes ad fields wherever they sit in a
  // player/browse response and drops adSlotRenderer entries from arrays
  // (in-feed ads). Depth and node caps keep a hostile or huge payload
  // from turning this into a page freeze; hitting a cap just stops
  // pruning deeper, it never throws into page code.
  function prune(node, depth, budget) {
    if (!node || typeof node !== 'object' || depth > 24 || budget.nodes <= 0) return 0;
    budget.nodes -= 1;
    let removed = 0;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) {
        const item = node[i];
        if (item && typeof item === 'object' && 'adSlotRenderer' in item) {
          try { node.splice(i, 1); removed += 1; } catch { /* frozen array */ }
        } else {
          removed += prune(item, depth + 1, budget);
        }
      }
      return removed;
    }
    for (const key of AD_KEYS) {
      if (key in node) {
        try { delete node[key]; removed += 1; } catch { /* frozen object: leave it */ }
      }
    }
    for (const key of Object.keys(node)) {
      let value;
      try { value = node[key]; } catch { continue; } // throwing getter: skip
      if (value && typeof value === 'object') removed += prune(value, depth + 1, budget);
    }
    return removed;
  }

  function pruneObject(obj) {
    if (!enabled || !obj || typeof obj !== 'object') return obj;
    try {
      const removed = prune(obj, 0, { nodes: 30000 });
      if (removed) {
        prunedResponses += 1;
        prunedKeys += removed;
        publish();
      }
    } catch { /* fail-open: return the object untouched */ }
    return obj;
  }

  function hasMarkers(text) {
    return typeof text === 'string'
      && MARKERS.some((marker) => text.includes(marker));
  }

  // Prune a JSON text payload. Returns the original text on any problem
  // (malformed JSON, unexpected shape, serialization failure).
  function pruneText(text) {
    if (!enabled || !hasMarkers(text)) return text;
    try {
      const parsed = nativeParse(text);
      if (!parsed || typeof parsed !== 'object') return text;
      const before = prunedKeys;
      pruneObject(parsed);
      if (prunedKeys === before) return text;
      return JSON.stringify(parsed);
    } catch {
      return text;
    }
  }

  // ---- JSON.parse hook (covers player responses parsed by page code) ----
  const nativeParse = JSON.parse;
  JSON.parse = function (text, reviver) {
    const result = nativeParse.call(JSON, text, reviver);
    if (enabled && typeof text === 'string' && hasMarkers(text)
      && result && typeof result === 'object') {
      pruneObject(result);
    }
    return result;
  };

  // ---- fetch hook (Innertube player/next/browse responses) ----
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input?.url ?? '');
      const promise = nativeFetch.call(window, input, init);
      if (!enabled || !API_RE.test(url)) return promise;
      return promise.then(async (response) => {
        try {
          const text = await response.clone().text();
          if (!hasMarkers(text)) return response;
          const cleaned = pruneText(text);
          if (cleaned === text) return response;
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          headers.delete('content-encoding');
          return new Response(cleaned, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        } catch {
          return response; // fail-open
        }
      });
    };
  }

  // ---- XHR hook (responseText / response getters) ----
  try {
    const proto = XMLHttpRequest.prototype;
    const nativeOpen = proto.open;
    proto.open = function (method, url, ...rest) {
      try { this.__samrevUrl = String(url ?? ''); } catch { /* ignore */ }
      return nativeOpen.call(this, method, url, ...rest);
    };
    for (const prop of ['responseText', 'response']) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
      if (!descriptor?.get || !descriptor.configurable) continue;
      Object.defineProperty(proto, prop, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() {
          const value = descriptor.get.call(this);
          try {
            if (!enabled || !API_RE.test(this.__samrevUrl ?? '')) return value;
            if (prop === 'responseText' && typeof value === 'string') {
              if (this.__samrevCleanedFor !== value) {
                this.__samrevCleaned = pruneText(value);
                this.__samrevCleanedFor = value;
              }
              return this.__samrevCleaned;
            }
            if (prop === 'response' && value && typeof value === 'object') {
              return pruneObject(value);
            }
          } catch { /* fail-open below */ }
          return value;
        },
      });
    }
  } catch { /* XHR hooks are best-effort; fetch/JSON paths still apply */ }

  // ---- Inline data traps (ytInitialPlayerResponse / ytInitialData) ----
  // The getter prunes at read time, so the enable signal only has to
  // arrive before the player reads the object, not before assignment.
  for (const name of ['ytInitialPlayerResponse', 'ytInitialData']) {
    try {
      let stored;
      let assigned = false;
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get() {
          if (assigned) pruneObject(stored);
          return stored;
        },
        set(value) {
          stored = value;
          assigned = true;
        },
      });
    } catch { /* page defined it first: leave it alone */ }
  }

  // ytplayer config sometimes carries raw_player_response as a JSON
  // string. Prune it on assignment when present; ignore every failure.
  try {
    let ytplayerValue;
    Object.defineProperty(window, 'ytplayer', {
      configurable: true,
      enumerable: true,
      get() { return ytplayerValue; },
      set(value) {
        ytplayerValue = value;
        try {
          const args = value?.config?.args;
          if (enabled && args && typeof args.raw_player_response === 'string') {
            args.raw_player_response = pruneText(args.raw_player_response);
          }
        } catch { /* fail-open */ }
      },
    });
  } catch { /* leave page property alone */ }

  const bootAt = Date.now();
  window.addEventListener('samrev-youtube', (event) => {
    const next = Boolean(event.detail?.enabled);
    // Phase 6 latch: the enable signal travels via a page-visible
    // CustomEvent, so the page itself could forge a disable to restore
    // its ads. The bridge's initial decision lands within milliseconds;
    // after a 3s boot window a disable is ignored for this page load
    // (pausing YouTube then applies on reload, cosmetic hiding still
    // toggles live via the bridge stylesheet). Enabling always applies.
    if (enabled && !next && Date.now() - bootAt > 3000) return;
    enabled = next;
    publish();
    // Inline data assigned before the enable signal gets pruned now too,
    // in case the player already holds a reference to the same object.
    if (enabled) {
      try { pruneObject(window.ytInitialPlayerResponse); } catch { /* ignore */ }
      try { pruneObject(window.ytInitialData); } catch { /* ignore */ }
    }
  });

  window.__samrevYouTube = {
    prune: pruneObject,
    pruneText,
    setEnabled(value) { enabled = Boolean(value); publish(); },
    stats: () => ({ enabled, prunedResponses, prunedKeys }),
  };
  publish();
})();
