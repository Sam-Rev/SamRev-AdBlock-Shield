// SamRev AdBlock Shield - content script (Phase 4 cosmetic/procedural/scriptlet bridge,
// Phase 3 redirect guard reports).
// Runs at document_start on http/https pages. Asks the service worker for
// the selector set for this hostname (generic per mode + site-specific +
// custom rules, exceptions already subtracted), then hides matches with
// one injected stylesheet: CSS matching handles SPA/dynamic DOM additions
// natively, no per-node work. Also hosts the element picker and zapper UI
// in a shadow root so page styles cannot break it and it cannot break the
// page. Nothing read here leaves the browser: the only message sent is
// this page hostname to our own service worker for selector lookup, plus
// custom rules the user explicitly creates with the picker.

(() => {
  if (window.__samrevShieldContent) return;
  window.__samrevShieldContent = true;

  const hostname = location.hostname.toLowerCase();
  const isTopFrame = window.top === window;
  let styleEl = null;
  let currentSelectors = [];
  let hiddenCount = 0;
  let paused = false;
  let applyMs = 0;
  let countMs = 0;
  let insertMs = 0;
  let refreshTimer = null;
  let recountTimer = null;
  let currentProcedural = [];
  let proceduralHidden = 0;
  let proceduralMs = 0;
  let dispatchedScriptlets = '';

  // ---- Cosmetic engine ----

  function insertChunk(sheet, selectors) {
    if (!selectors.length) return 0;
    try {
      sheet.insertRule(`${selectors.join(',')}{display:none!important}`, sheet.cssRules.length);
      return selectors.length;
    } catch {
      if (selectors.length === 1) return 0; // invalid selector: skip it alone
      const mid = Math.floor(selectors.length / 2);
      return insertChunk(sheet, selectors.slice(0, mid))
        + insertChunk(sheet, selectors.slice(mid));
    }
  }

  // Hidden-element counting without querySelectorAll over thousands of
  // selectors (measured 2.3s on a 10,000-node page). One DOM scan builds
  // id/class/tag/attribute token sets; simple selectors match by token,
  // complex selectors are only queried when every token they require is
  // present in the page.
  function countMatches(selectors) {
    const started = performance.now();
    const simpleIds = new Map(); // id -> Set of tags (null = any)
    const simpleClasses = new Map();
    const complex = [];
    const simpleRe = /^(?:([a-z][a-z0-9]*))?([.#])([A-Za-z0-9_-]+)$/i;
    for (const selector of selectors) {
      const m = selector.match(simpleRe);
      if (m) {
        const map = m[2] === '#' ? simpleIds : simpleClasses;
        if (!map.has(m[3])) map.set(m[3], new Set());
        map.get(m[3]).add(m[1] ? m[1].toLowerCase() : null);
      } else {
        complex.push(selector);
      }
    }
    const found = new Set();
    const idTokens = new Set();
    const classTokens = new Set();
    const tagTokens = new Set();
    const attrTokens = new Set();
    const overlay = document.getElementById('samrev-shield-overlay');
    for (const el of document.querySelectorAll('*')) {
      if (el === overlay) continue;
      const tag = el.tagName.toLowerCase();
      tagTokens.add(tag);
      if (el.id) {
        idTokens.add(el.id);
        const tags = simpleIds.get(el.id);
        if (tags && (tags.has(null) || tags.has(tag))) found.add(el);
      }
      for (const cls of el.classList) {
        classTokens.add(cls);
        const tags = simpleClasses.get(cls);
        if (tags && (tags.has(null) || tags.has(tag))) found.add(el);
      }
      for (const attr of el.attributes) attrTokens.add(attr.name);
    }
    for (const selector of complex) {
      const ids = [...selector.matchAll(/#([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
      const classes = [...selector.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
      const attrs = [...selector.matchAll(/\[([a-zA-Z-]+)/g)].map((m) => m[1].toLowerCase());
      if (ids.some((id) => !idTokens.has(id))) continue;
      if (classes.some((cls) => !classTokens.has(cls))) continue;
      if (attrs.some((attr) => !attrTokens.has(attr))) continue;
      try {
        for (const el of document.querySelectorAll(selector)) {
          if (el !== overlay) found.add(el);
        }
      } catch {
        // Invalid selector: already skipped at insert time.
      }
    }
    countMs = performance.now() - started;
    return found.size;
  }

  function publishStats() {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.samrevHidden = String(hiddenCount);
    root.dataset.samrevCosmeticMs = applyMs.toFixed(1);
    root.dataset.samrevCountMs = countMs.toFixed(1);
    root.dataset.samrevInsertMs = insertMs.toFixed(1);
    root.dataset.samrevPaused = paused ? '1' : '0';
    root.dataset.samrevSelectors = String(currentSelectors.length);
    root.dataset.samrevProceduralHidden = String(proceduralHidden);
    root.dataset.samrevProceduralMs = proceduralMs.toFixed(1);
  }

  // ---- Phase 4: procedural cosmetic subset (:has-text) ----
  // Bounded: at most 250 entries reach the page (worker cap), each base
  // selector is queried once, text length is capped, and re-evaluation
  // on DOM mutation is throttled. Matching elements (or their :upward
  // ancestor) get display:none via inline style with a marker attribute
  // so Pause/refresh can restore them exactly.
  function applyProcedural() {
    const started = performance.now();
    for (const el of document.querySelectorAll('[data-samrev-procedural]')) {
      el.style.removeProperty('display');
      el.removeAttribute('data-samrev-procedural');
    }
    proceduralHidden = 0;
    if (!paused && currentProcedural.length) {
      const hidden = new Set();
      for (const entry of currentProcedural) {
        let matcher;
        if (entry.regex) {
          try { matcher = new RegExp(entry.text, entry.flags ?? ''); } catch { continue; }
        }
        let candidates;
        try {
          candidates = document.querySelectorAll(entry.base);
        } catch {
          continue;
        }
        let checked = 0;
        for (const el of candidates) {
          if (checked >= 500) break;
          checked += 1;
          const text = (el.textContent ?? '').slice(0, 2000);
          const hit = entry.regex ? matcher.test(text) : text.includes(entry.text);
          if (!hit) continue;
          let target = el;
          for (let i = 0; i < (entry.upward ?? 0) && target.parentElement; i += 1) {
            target = target.parentElement;
          }
          if (target === document.body || target === document.documentElement) continue;
          hidden.add(target);
        }
      }
      for (const el of hidden) {
        el.style.setProperty('display', 'none', 'important');
        el.setAttribute('data-samrev-procedural', '1');
      }
      proceduralHidden = hidden.size;
    }
    proceduralMs = performance.now() - started;
  }

  // ---- Phase 4: scriptlet dispatch ----
  // Validated calls from the worker are handed to the bundled MAIN-world
  // runtime (scriptlets.js) via CustomEvent. Paused sites receive none.
  // Re-dispatch only when the call set changes (mode switch), so hooks
  // are not wrapped twice on cosmetic refreshes.
  function dispatchScriptlets(calls) {
    const key = JSON.stringify(calls ?? []);
    if (key === dispatchedScriptlets) return;
    dispatchedScriptlets = key;
    if (!calls?.length) return;
    window.dispatchEvent(new CustomEvent('samrev-scriptlets', {
      detail: { calls },
    }));
  }

  async function applyCosmetic() {
    const started = performance.now();
    let cosmetic;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'getCosmetic', hostname });
      if (!res?.ok) return;
      cosmetic = res.cosmetic;
    } catch {
      return; // extension reloaded/updating: stay silent, never break page
    }
    paused = cosmetic.paused;
    currentSelectors = cosmetic.selectors ?? [];
    currentProcedural = cosmetic.procedural ?? [];
    dispatchScriptlets(paused ? [] : (cosmetic.scriptlets ?? []));
    if (styleEl) {
      styleEl.remove();
      styleEl = null;
    }
    if (!paused && currentSelectors.length) {
      styleEl = document.createElement('style');
      styleEl.id = 'samrev-shield-cosmetic';
      (document.head || document.documentElement).appendChild(styleEl);
      const sheet = styleEl.sheet;
      const insertStarted = performance.now();
      sheet.disabled = true; // avoid a style recalc per inserted chunk
      for (let i = 0; i < currentSelectors.length; i += 250) {
        insertChunk(sheet, currentSelectors.slice(i, i + 250));
      }
      sheet.disabled = false;
      insertMs = performance.now() - insertStarted;
      hiddenCount = countMatches(currentSelectors);
    } else {
      hiddenCount = 0;
    }
    applyProcedural();
    applyMs = performance.now() - started;
    publishStats();
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(applyCosmetic, 150);
  }

  function scheduleRecount() {
    if (paused || !currentSelectors.length) return;
    clearTimeout(recountTimer);
    recountTimer = setTimeout(() => {
      if (styleEl && !styleEl.isConnected) {
        scheduleRefresh();
        return;
      }
      hiddenCount = countMatches(currentSelectors);
      applyProcedural();
      publishStats();
    }, 3000);
  }

  // SPA/dynamic DOM: CSS already hides new matches; the observer only
  // keeps the count honest and re-inserts the sheet if the page removes it.
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.removedNodes) {
        if (node === styleEl) {
          scheduleRefresh();
          return;
        }
      }
    }
    scheduleRecount();
  });
  const startObserver = () => {
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  };
  startObserver();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.shieldState) scheduleRefresh();
  });

  applyCosmetic();

  // ---- Phase 3: redirect guard reports (top frame only) ----
  // Each top-frame load reports its URL to our own service worker, which
  // tracks rapid cross-origin chains per tab. A trusted user click resets
  // the chain. Meta-refresh to a different host is reported and, when the
  // worker flags the chain, stopped by removing the meta element. Nothing
  // is stored as history and nothing leaves the browser.
  if (isTopFrame) {
    chrome.runtime.sendMessage({ type: 'navReport', url: location.href }).catch(() => {});

    let lastClickReport = 0;
    document.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      const now = Date.now();
      if (now - lastClickReport < 500) return;
      lastClickReport = now;
      chrome.runtime.sendMessage({ type: 'clickReport' }).catch(() => {});
    }, true);

    const checkMetaRefresh = () => {
      for (const meta of document.querySelectorAll('meta[http-equiv="refresh" i]')) {
        if (meta.dataset.samrevChecked) continue;
        meta.dataset.samrevChecked = '1';
        const content = meta.getAttribute('content') ?? '';
        const match = content.match(/url\s*=\s*['"]?([^'";]+)/i);
        if (!match) continue;
        let target;
        try {
          target = new URL(match[1].trim(), location.href);
        } catch {
          continue;
        }
        if (!['http:', 'https:'].includes(target.protocol)) continue;
        if (target.hostname.toLowerCase() === hostname) continue;
        // Cross-origin meta refresh: ask the worker; it flags abusive
        // chains and navigates to the warning page. Removing the meta
        // element here stops the refresh itself when the target host is
        // one the worker would flag as malicious via navReport on load.
        chrome.runtime.sendMessage({ type: 'metaRefreshCheck', url: target.href })
          .then((res) => {
            if (res?.block) {
              meta.remove();
              // Removing the element alone does not cancel Chromium's
              // already-scheduled refresh (measured); window.stop() does.
              window.stop();
              chrome.runtime.sendMessage({ type: 'metaRefreshBlocked' }).catch(() => {});
            }
          })
          .catch(() => {});
      }
    };
    checkMetaRefresh();
    if (document.readyState === 'loading') {
      // The meta element may be parsed after this document_start script;
      // watch for it so a fast refresh cannot beat the check.
      const metaObserver = new MutationObserver(() => checkMetaRefresh());
      metaObserver.observe(document.documentElement, { childList: true, subtree: true });
      document.addEventListener('DOMContentLoaded', () => {
        checkMetaRefresh();
        metaObserver.disconnect();
      }, { once: true });
    }
  }

  // ---- Picker + zapper ----

  let overlayHost = null;
  let overlayRoot = null;
  let pickMode = null; // 'picker' | 'zapper' | null
  let hoverEl = null;
  let rafPending = false;
  let lastMouse = null;

  const OVERLAY_CSS = `
    :host{all:initial}
    .box{position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #8b5cf6;
      background:rgba(139,92,246,.16);border-radius:4px;box-sizing:border-box}
    .box.zapper{border-color:#ff4d5e;background:rgba(255,77,94,.14)}
    .label{position:fixed;z-index:2147483647;pointer-events:none;background:#14141a;color:#f5f5f7;
      border:1px solid #8b5cf6;border-radius:999px;padding:5px 12px;
      font:600 12px/1.4 system-ui,sans-serif;max-width:70vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .panel{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;
      background:#14141a;color:#f5f5f7;border:1px solid #3a3a48;border-radius:18px;
      padding:16px 18px;width:min(520px,92vw);box-sizing:border-box;
      font:400 14px/1.5 system-ui,sans-serif;box-shadow:0 18px 44px rgba(0,0,0,.55)}
    .panel h3{margin:0 0 6px;font-size:15px}
    .panel .sel{background:#0d0d12;border:1px solid #26262f;border-radius:10px;padding:9px 12px;
      font:12.5px ui-monospace,monospace;word-break:break-all;margin:8px 0;color:#c4b5fd}
    .panel .note{color:#9c9ca8;font-size:12.5px}
    .row{display:flex;gap:9px;margin-top:13px;flex-wrap:wrap;align-items:center}
    button{border-radius:999px;padding:9px 17px;font:700 13px system-ui,sans-serif;cursor:pointer}
    .primary{background:linear-gradient(180deg,#a78bfa,#8b5cf6);color:#fff;border:0}
    .ghost{background:transparent;color:#c9c9d4;border:1px solid #3a3a48}
    label.preview{display:inline-flex;gap:7px;align-items:center;color:#c9c9d4;font-size:13px;cursor:pointer}
    .toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;
      background:#14141a;color:#f5f5f7;border:1px solid #3a3a48;border-radius:999px;
      padding:10px 12px 10px 18px;display:flex;gap:12px;align-items:center;
      font:600 13.5px system-ui,sans-serif;box-shadow:0 18px 44px rgba(0,0,0,.55)}
    .toast button{padding:6px 14px}
  `;

  function ensureOverlay() {
    if (overlayHost && overlayHost.isConnected) return overlayRoot;
    overlayHost = document.createElement('div');
    overlayHost.id = 'samrev-shield-overlay';
    overlayRoot = overlayHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    overlayRoot.appendChild(style);
    (document.body || document.documentElement).appendChild(overlayHost);
    return overlayRoot;
  }

  function clearOverlayUi() {
    if (!overlayRoot) return;
    overlayRoot.querySelectorAll('.box,.label,.panel,.toast').forEach((n) => n.remove());
  }

  const HASHED_CLASS_RE = /(^|[-_])[a-f0-9]{8,}($|[-_])|^css-[a-z0-9]{5,}$|^[a-z]{1,3}[0-9]{4,}$/i;
  function stableClasses(el) {
    return [...el.classList].filter((c) =>
      /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(c) && !HASHED_CLASS_RE.test(c) && c.length <= 40);
  }
  function escapeIdent(value) {
    if (window.CSS?.escape) return CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
  }
  function selectorPart(el) {
    if (el.id && /^[A-Za-z][A-Za-z0-9_-]*$/.test(el.id)) return `#${escapeIdent(el.id)}`;
    const classes = stableClasses(el).slice(0, 3);
    let sel = el.tagName.toLowerCase();
    if (classes.length) {
      sel += classes.map((c) => `.${escapeIdent(c)}`).join('');
    } else {
      const attr = ['data-testid', 'data-ad', 'data-slot', 'role', 'aria-label']
        .find((name) => el.getAttribute(name));
      if (attr) sel += `[${attr}="${el.getAttribute(attr).replace(/"/g, '\\"')}"]`;
    }
    return sel;
  }
  function isUnique(selector, el) {
    try {
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === el;
    } catch {
      return false;
    }
  }
  function generateSelector(el) {
    let selector = selectorPart(el);
    if (isUnique(selector, el)) return selector;
    let current = el;
    for (let depth = 0; depth < 4 && current.parentElement; depth += 1) {
      current = current.parentElement;
      if (current === document.body || current === document.documentElement) break;
      selector = `${selectorPart(current)} > ${selector}`;
      if (isUnique(selector, el)) return selector;
    }
    // Last resort: nth-of-type chain from a stable ancestor.
    const parts = [];
    let node = el;
    while (node && node !== document.body && parts.length < 5) {
      const parent = node.parentElement;
      if (!parent) break;
      const sameTag = [...parent.children].filter((c) => c.tagName === node.tagName);
      const index = sameTag.indexOf(node) + 1;
      parts.unshift(sameTag.length > 1
        ? `${node.tagName.toLowerCase()}:nth-of-type(${index})`
        : node.tagName.toLowerCase());
      const candidate = parts.join(' > ');
      if (isUnique(candidate, el)) return candidate;
      node = parent;
    }
    return selector;
  }

  function describeEl(el) {
    const id = el.id ? `#${el.id}` : '';
    const classes = stableClasses(el).slice(0, 2).map((c) => `.${c}`).join('');
    return `${el.tagName.toLowerCase()}${id}${classes}`;
  }

  function positionBox(box, label, el) {
    const rect = el.getBoundingClientRect();
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    label.style.left = `${Math.max(8, rect.left)}px`;
    label.style.top = `${Math.max(8, rect.top - 34)}px`;
  }

  function onMouseMove(event) {
    lastMouse = event;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (!pickMode || !lastMouse) return;
      const target = document.elementFromPoint(lastMouse.clientX, lastMouse.clientY);
      if (!target || target === overlayHost || target === document.documentElement
        || target === document.body) return;
      hoverEl = target;
      const root = ensureOverlay();
      let box = root.querySelector('.box');
      let label = root.querySelector('.label');
      if (!box) {
        box = document.createElement('div');
        label = document.createElement('div');
        label.className = 'label';
        root.append(box, label);
      }
      box.className = `box${pickMode === 'zapper' ? ' zapper' : ''}`;
      label.textContent = pickMode === 'zapper'
        ? `Zap ${describeEl(target)} - hidden for this session only`
        : `Pick ${describeEl(target)} - click to create a rule`;
      positionBox(box, label, target);
    });
  }

  function stopPicking() {
    pickMode = null;
    hoverEl = null;
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onPickClick, true);
    document.removeEventListener('keydown', onPickKey, true);
    clearOverlayUi();
  }

  function onPickKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      stopPicking();
    }
  }

  function showToast(text, undoLabel, onUndo) {
    const root = ensureOverlay();
    clearOverlayUi();
    const toast = document.createElement('div');
    toast.className = 'toast';
    const span = document.createElement('span');
    span.textContent = text;
    toast.appendChild(span);
    if (onUndo) {
      const undo = document.createElement('button');
      undo.className = 'primary';
      undo.textContent = undoLabel;
      undo.addEventListener('click', async () => {
        await onUndo();
        toast.remove();
      });
      toast.appendChild(undo);
    }
    const close = document.createElement('button');
    close.className = 'ghost';
    close.textContent = 'Done';
    close.addEventListener('click', () => toast.remove());
    toast.appendChild(close);
    root.appendChild(toast);
    setTimeout(() => toast.remove(), 10000);
  }

  function zapElement(el) {
    const previous = el.style.getPropertyValue('display');
    const previousPriority = el.style.getPropertyPriority('display');
    el.style.setProperty('display', 'none', 'important');
    showToast('Zapped for this session only. Reload brings it back.', 'Undo zap', () => {
      if (previous) el.style.setProperty('display', previous, previousPriority);
      else el.style.removeProperty('display');
    });
  }

  function confirmPicker(el) {
    const selector = generateSelector(el);
    const root = ensureOverlay();
    clearOverlayUi();
    const panel = document.createElement('div');
    panel.className = 'panel';
    const title = document.createElement('h3');
    title.textContent = 'Hide this element on this site?';
    const selBox = document.createElement('div');
    selBox.className = 'sel';
    selBox.textContent = selector;
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = paused
      ? `Rule for ${hostname}. Shield is paused here, so it applies when you resume.`
      : `Rule for ${hostname} and its subdomains. Manage it anytime in the dashboard Rules tab.`;
    const row = document.createElement('div');
    row.className = 'row';
    const previewLabel = document.createElement('label');
    previewLabel.className = 'preview';
    const preview = document.createElement('input');
    preview.type = 'checkbox';
    preview.checked = true;
    previewLabel.append(preview, document.createTextNode('Preview hidden'));
    const previousDisplay = el.style.getPropertyValue('display');
    const previousPriority = el.style.getPropertyPriority('display');
    const setPreview = () => {
      if (preview.checked) el.style.setProperty('display', 'none', 'important');
      else if (previousDisplay) el.style.setProperty('display', previousDisplay, previousPriority);
      else el.style.removeProperty('display');
    };
    preview.addEventListener('change', setPreview);
    setPreview();
    const restore = () => {
      if (previousDisplay) el.style.setProperty('display', previousDisplay, previousPriority);
      else el.style.removeProperty('display');
    };
    const create = document.createElement('button');
    create.className = 'primary';
    create.textContent = 'Create rule';
    create.addEventListener('click', async () => {
      create.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'addCustomRule', hostname, selector, source: 'picker',
        });
        if (!res?.ok) throw new Error(res?.error ?? 'Could not create rule.');
        restore();
        panel.remove();
        scheduleRefresh();
        showToast(
          res.duplicate ? 'That rule already exists.' : 'Rule created. Element stays hidden.',
          'Undo rule',
          async () => {
            await chrome.runtime.sendMessage({ type: 'deleteCustomRule', id: res.rule.id });
            scheduleRefresh();
          },
        );
      } catch (err) {
        note.textContent = String(err.message ?? err);
        create.disabled = false;
      }
    });
    const cancel = document.createElement('button');
    cancel.className = 'ghost';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      restore();
      panel.remove();
    });
    row.append(previewLabel, create, cancel);
    panel.append(title, selBox, note, row);
    root.appendChild(panel);
  }

  function onPickClick(event) {
    if (!pickMode) return;
    if (event.composedPath().includes(overlayHost)) return;
    const target = hoverEl
      ?? document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target === overlayHost || target === document.body
      || target === document.documentElement) return;
    event.preventDefault();
    event.stopPropagation();
    const mode = pickMode;
    stopPicking();
    if (mode === 'zapper') zapElement(target);
    else confirmPicker(target);
  }

  function startPicking(mode) {
    if (!isTopFrame) return false;
    stopPicking();
    pickMode = mode;
    ensureOverlay();
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onPickClick, true);
    document.addEventListener('keydown', onPickKey, true);
    showToast(
      mode === 'zapper'
        ? 'Zapper: click an element to hide it for this session. Esc cancels.'
        : 'Element picker: click an element to create a hide rule. Esc cancels.',
      null,
      null,
    );
    return true;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'startPicker' || message.type === 'startZapper') {
      if (!isTopFrame) return false;
      sendResponse({ ok: startPicking(message.type === 'startPicker' ? 'picker' : 'zapper') });
      return false;
    }
    if (message.type === 'getCosmeticCount') {
      if (!isTopFrame) return false;
      sendResponse({
        ok: true, hiddenCount, paused,
        selectorCount: currentSelectors.length,
        proceduralHidden,
        scriptletCount: Number(document.documentElement?.dataset.samrevScriptlets ?? 0),
        youtubePruned: Number(document.documentElement?.dataset.samrevYoutubePruned ?? 0),
      });
      return false;
    }
    if (message.type === 'refreshCosmetic') {
      scheduleRefresh();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
