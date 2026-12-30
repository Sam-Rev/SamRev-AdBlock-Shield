import {
  getState, hostnameOf, applyTheme, nextTheme, getRulesMeta, categoryForRule, CATEGORY_LABELS, siteModeFor,
} from './shared.js';

const params = new URLSearchParams(location.search);
let host = params.get('host');
let tabId = params.get('tabId') ? Number(params.get('tabId')) : null;

const CATS = [
  { key: 'ads', color: 'var(--violet)' },
  { key: 'trackers', color: 'var(--blue)' },
  { key: 'malicious', color: 'var(--danger)' },
  { key: 'miners', color: 'var(--lime)' },
  { key: 'popups', color: 'var(--cyan)' },
  { key: 'annoyances', color: 'var(--violet2)' },
];

async function send(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res?.ok) throw new Error(res?.error ?? 'service worker error');
  return res.state;
}

async function pageCounts() {
  const counts = Object.fromEntries(CATS.map((c) => [c.key, 0]));
  if (tabId === null) return counts;
  try {
    // getMatchedRules has a per-interval quota shared with badge
    // updates; retry a few times so the popup count stays honest
    // instead of showing zeros.
    let matched;
    for (let attempt = 0; ; attempt += 1) {
      try {
        matched = await chrome.declarativeNetRequest.getMatchedRules({ tabId });
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    const [{ rulesMatchedInfo }, meta] = [matched, await getRulesMeta()];
    for (const info of rulesMatchedInfo) {
      const category = categoryForRule(meta, info.rule.rulesetId, info.rule.ruleId);
      if (category in counts) counts[category] += 1;
    }
  } catch {
    // Feedback unavailable: show zeros rather than inventing numbers.
  }
  return counts;
}

async function render() {
  const state = await getState();
  applyTheme(state.theme);

  const effective = host ? siteModeFor(state, host) : state.mode;
  const siteOverride = host ? state.siteModes?.[host] : null;

  document.getElementById('statusText').textContent =
    effective === 'paused' ? 'Paused here' : effective === 'max' ? 'Max Shield' : 'Protected';
  document.getElementById('domainText').textContent = host ?? 'No web page in this tab';
  document.getElementById('shieldRing').className =
    `shield-ring${effective === 'paused' ? ' paused' : effective === 'max' ? ' max' : ''}`;
  document.getElementById('totalText').textContent =
    `${state.stats.totalBlocked.toLocaleString()} blocked in total - stored locally only`;
  document.getElementById('modeNote').textContent =
    effective === 'paused'
      ? 'Shield is paused on this site only. Pick Balanced or Max to resume.'
      : effective === 'max'
        ? (siteOverride === 'max' && state.mode !== 'max'
          ? 'Max Shield is on for this site only: extra network, annoyance, cosmetic and scriptlet rules. It can break this site; Balanced or Paused fixes it.'
          : 'Max Shield is the global default: extra network, annoyance, cosmetic and scriptlet rules. It can break some sites.')
        : (siteOverride === 'balanced' && state.mode === 'max'
          ? 'Balanced on this site. Note: global Max network rules still apply; cosmetic and scriptlet strictness is Balanced here.'
          : 'Balanced on this site. Switch to Max Shield here for stricter blocking on this site only.');

  document.querySelectorAll('#modes button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === effective);
    btn.classList.toggle('paused-btn', btn.dataset.mode === 'paused');
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === effective));
    btn.disabled = !host && btn.dataset.mode === 'paused';
  });

  // Cosmetic hidden count from the content script, when it is present.
  const cosmeticLine = document.getElementById('cosmeticLine');
  if (tabId !== null && host) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'getCosmeticCount' });
      cosmeticLine.textContent = res?.ok
        ? (res.paused
          ? 'Cosmetic Shield is paused on this site.'
          : `${res.hiddenCount + (res.proceduralHidden ?? 0)} elements hidden on this page`
            + (res.scriptletCount ? `, ${res.scriptletCount} scriptlets active` : '')
            + (res.youtubePruned ? `, ${res.youtubePruned} YouTube ad responses cleaned.` : '.'))
        : 'Cosmetic Shield count unavailable on this page.';
    } catch {
      cosmeticLine.textContent = 'Cosmetic Shield count unavailable on this page.';
    }
  } else {
    cosmeticLine.textContent = 'Cosmetic Shield works on web pages.';
  }
  document.getElementById('pickerBtn').disabled = !host || tabId === null;
  document.getElementById('zapperBtn').disabled = !host || tabId === null;

  const counts = await pageCounts();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  document.getElementById('blockedCount').textContent = String(total);
  const maxCount = Math.max(1, ...Object.values(counts));
  const catsEl = document.getElementById('cats');
  catsEl.replaceChildren(...CATS.map(({ key, color }) => {
    const cat = document.createElement('div');
    cat.className = 'cat';
    const top = document.createElement('div');
    top.className = 'top';
    const label = document.createElement('span');
    label.textContent = CATEGORY_LABELS[key].toUpperCase();
    const dot = document.createElement('span');
    dot.textContent = '\u25CF';
    dot.style.color = color;
    top.append(label, dot);
    const num = document.createElement('div');
    num.className = 'num';
    num.textContent = String(counts[key]);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    fill.style.width = `${Math.round((counts[key] / maxCount) * 100)}%`;
    fill.style.background = color;
    bar.append(fill);
    cat.append(top, num, bar);
    return cat;
  }));
}

async function init() {
  if (!host || tabId === null) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      tabId = tab.id;
      host = hostnameOf(tab.url ?? '');
    }
  }
  await render();
}

document.querySelectorAll('#modes button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const mode = btn.dataset.mode;
    if (mode === 'paused') {
      if (host) await send({ type: 'pauseSite', host });
    } else {
      await send({ type: 'setMode', mode, host });
    }
    await render();
  });
});

document.getElementById('themeToggle').addEventListener('click', async () => {
  const state = await getState();
  await send({ type: 'setTheme', theme: nextTheme(state.theme) });
  await render();
});

document.getElementById('dashboardBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

async function startPicking(type) {
  const footnote = document.getElementById('footnote');
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type });
    if (!res?.ok) throw new Error('not available');
    window.close();
  } catch {
    footnote.textContent = 'Picker needs a normal web page. Reload the page once after updating the extension, then try again.';
  }
}
document.getElementById('pickerBtn').addEventListener('click', () => startPicking('startPicker'));
document.getElementById('zapperBtn').addEventListener('click', () => startPicking('startZapper'));

init();
