// SamRev AdBlock Shield - YouTube bridge (isolated world, Phase 5).
// Reads local state directly (no service-worker round-trip, so the
// enable signal reaches the MAIN-world module within milliseconds),
// tells youtube.js whether this site is paused, and injects the curated
// YouTube cosmetic stylesheet. Nothing read here leaves the browser.

(() => {
  if (window.__samrevYouTubeBridge) return;
  window.__samrevYouTubeBridge = true;

  const hostname = location.hostname.toLowerCase();

  // Curated page-ad selectors (own list, reviewed). The compiled
  // cosmetic dataset from filter lists also applies on YouTube via
  // content.js; this sheet covers the player-adjacent slots that must
  // hide even in Balanced. Keep in sync with YOUTUBE_COSMETIC_SELECTORS
  // in shared.js (unit-tested).
  const BALANCED_SELECTORS = [
    '#masthead-ad',
    '#player-ads',
    'ytd-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-companion-slot-renderer',
    'ytd-display-ad-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer',
    'ytd-search-pyv-renderer',
    'ytd-video-masthead-ad-v3-renderer',
    'ytd-primetime-promo-renderer',
    '.ytp-ad-overlay-container',
    '.ytp-ad-image-overlay',
    // Anti-adblock enforcement dialog: hide only, never click anything.
    'ytd-enforcement-message-view-model',
    'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)',
  ];
  // Max-only annoyances: Premium upsells and merch shelves.
  const MAX_SELECTORS = [
    'ytd-mealbar-promo-renderer',
    'ytd-merch-shelf-renderer',
    'ytd-premium-upsell-dialog-renderer',
    'ytmusic-mealbar-promo-renderer',
  ];

  let styleEl = null;

  function hostMatches(host, domain) {
    return host === domain || host.endsWith(`.${domain}`);
  }

  function effectiveMode(state) {
    const paused = (state?.pausedSites ?? [])
      .some((h) => hostMatches(hostname, String(h).toLowerCase()));
    if (paused) return 'paused';
    const modes = state?.siteModes ?? {};
    const labels = hostname.split('.');
    for (let i = 0; i < labels.length - 1; i += 1) {
      const candidate = labels.slice(i).join('.');
      if (modes[candidate]) return modes[candidate];
    }
    if (modes[hostname]) return modes[hostname];
    return state?.mode === 'max' ? 'max' : 'balanced';
  }

  function apply(state) {
    const mode = effectiveMode(state);
    const enabled = mode !== 'paused';
    window.dispatchEvent(new CustomEvent('samrev-youtube', {
      detail: { enabled, mode },
    }));
    if (styleEl) {
      styleEl.remove();
      styleEl = null;
    }
    if (!enabled) return;
    const selectors = mode === 'max'
      ? [...BALANCED_SELECTORS, ...MAX_SELECTORS]
      : BALANCED_SELECTORS;
    styleEl = document.createElement('style');
    styleEl.id = 'samrev-youtube-cosmetic';
    // Enforcement dialogs also lock page scroll; restore it while the
    // dialog is hidden. Scoped to pages that actually show one.
    styleEl.textContent = `${selectors.join(',')}{display:none!important}`
      + 'html:has(ytd-enforcement-message-view-model),'
      + 'body:has(ytd-enforcement-message-view-model)'
      + '{overflow:auto!important}';
    (document.head || document.documentElement).appendChild(styleEl);
    const root = document.documentElement;
    if (root) root.dataset.samrevYoutubeMode = mode;
  }

  function refresh() {
    try {
      chrome.storage.local.get('shieldState', (stored) => {
        try { apply(stored?.shieldState ?? {}); } catch { /* never break page */ }
      });
    } catch { /* extension context gone: stay inert */ }
  }

  refresh();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.shieldState) refresh();
    });
  } catch { /* ignore */ }
})();
