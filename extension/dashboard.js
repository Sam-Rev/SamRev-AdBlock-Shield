import {
  getState, applyTheme, nextTheme, getRulesMeta, CATEGORY_LABELS,
  normalizeHostnameInput, validateSelector, buildExport,
} from './shared.js';

const CAT_COLORS = {
  ads: 'var(--violet)', trackers: 'var(--blue)', malicious: 'var(--danger)',
  miners: 'var(--lime)', popups: 'var(--cyan)', redirects: 'var(--violet2)', annoyances: 'var(--lime)',
  fixes: 'var(--cyan)', other: 'var(--muted)',
};

async function send(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res?.ok) throw new Error(res?.error ?? 'service worker error');
  return res.state;
}

async function sendFull(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res?.ok) throw new Error(res?.error ?? 'service worker error');
  return res;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function render() {
  const [state, meta] = await Promise.all([getState(), getRulesMeta()]);
  applyTheme(state.theme);

  document.getElementById('rulesVersion').textContent =
    `Dashboard, Protection and YouTube Shield - lists pinned ${meta.generated}`;
  document.getElementById('statTotal').textContent = state.stats.totalBlocked.toLocaleString();
  const rs = (id) => meta.rulesets[id]?.rules ?? 0;
  const balancedActive = rs('core') + rs('popup') + rs('annoyance') + rs('params');
  const maxExtra = rs('max') + rs('popup-max') + rs('annoyance-max') + rs('params-max');
  const activeRules = balancedActive + (state.mode === 'max' ? maxExtra : 0);
  document.getElementById('statRules').textContent = activeRules.toLocaleString();
  document.getElementById('statRulesNote').textContent = state.mode === 'max'
    ? `Balanced sets + ${maxExtra.toLocaleString()} Max extra rules`
    : `Balanced rulesets (${maxExtra.toLocaleString()} more in Max)`;
  document.getElementById('statPaused').textContent = String(state.pausedSites.length);
  document.getElementById('statMode').textContent = state.mode === 'max' ? 'Max Shield' : 'Balanced';
  const overrideCount = Object.keys(state.siteModes ?? {}).length;
  document.getElementById('statModeNote').textContent =
    `Global default${overrideCount ? ` + ${overrideCount} per-site override${overrideCount === 1 ? '' : 's'}` : '; per-site modes in Sites'}`;

  // Last 14 days chart from real local stats.
  const chart = document.getElementById('dayChart');
  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    const date = new Date(Date.now() - i * 86400000);
    const key = date.toISOString().slice(0, 10);
    days.push({ key, label: key.slice(8), value: state.stats.byDay[key] ?? 0 });
  }
  const maxValue = Math.max(1, ...days.map((d) => d.value));
  chart.replaceChildren(...days.map((day) => {
    const col = el('div', 'day-col');
    col.append(
      el('div', 'day-value', day.value ? String(day.value) : ''),
    );
    const bar = el('div', 'day-bar');
    bar.style.height = `${Math.max(2, Math.round((day.value / maxValue) * 130))}px`;
    col.append(bar, el('div', 'day-label', day.label));
    return col;
  }));

  // Category rows from real local stats.
  const catMax = Math.max(1, ...Object.values(state.stats.byCategory));
  document.getElementById('categoryRows').replaceChildren(
    ...['ads', 'trackers', 'annoyances', 'malicious', 'miners', 'popups', 'redirects'].map((key) => {
      const row = el('div', 'cat-row');
      const dot = el('span', 'dot');
      dot.style.background = CAT_COLORS[key];
      const bar = el('div', 'cat-bar');
      const fill = el('i');
      fill.style.width = `${Math.round(((state.stats.byCategory[key] ?? 0) / catMax) * 100)}%`;
      fill.style.background = CAT_COLORS[key];
      bar.append(fill);
      row.append(dot, el('span', '', CATEGORY_LABELS[key]), bar,
        el('b', '', String(state.stats.byCategory[key] ?? 0)));
      return row;
    }),
  );

  // Rule budget bar: core + max + reserve inside the 30,000 guarantee.
  const totalStatic = Object.values(meta.rulesets).reduce((sum, r) => sum + r.rules, 0);
  const reserve = meta.budget.guaranteedStatic - totalStatic;
  document.getElementById('budgetTitle').textContent =
    `Rule budget - ${totalStatic.toLocaleString()} of ${meta.budget.guaranteedStatic.toLocaleString()} guaranteed`;
  const segments = [
    { value: rs('core'), color: 'var(--violet)', label: 'Core' },
    { value: rs('annoyance') + rs('annoyance-max'), color: 'var(--lime)', label: 'Annoyance' },
    { value: rs('popup') + rs('popup-max'), color: 'var(--danger)', label: 'Popup' },
    { value: rs('max') + rs('params') + rs('params-max'), color: 'var(--cyan)', label: 'Max extra' },
    { value: reserve, color: 'var(--track2)', label: 'Reserve' },
  ];
  document.getElementById('budgetBar').replaceChildren(...segments.map((seg) => {
    const i = el('i');
    i.style.width = `${(seg.value / meta.budget.guaranteedStatic) * 100}%`;
    i.style.background = seg.color;
    return i;
  }));
  document.getElementById('budgetLegend').replaceChildren(...segments.map((seg) => {
    const div = el('div');
    div.append(el('b', '', seg.value.toLocaleString()), el('span', '', seg.label));
    return div;
  }));

  // Lists table from bundled metadata.
  document.getElementById('listsBody').replaceChildren(...meta.lists.map((list) => {
    const tr = el('tr');
    const licenseChip = el('span', `chip ${list.license === 'MIT' ? 'mit' : list.license.startsWith('CC') ? 'cc' : 'gpl'}`, list.license);
    const licenseTd = el('td');
    licenseTd.append(licenseChip);
    tr.append(
      el('td', '', list.name),
      el('td', '', list.purpose),
      licenseTd,
      el('td', '', list.version ?? list.lastModified ?? 'pinned snapshot'),
      el('td', '', `${Math.round(list.bytes / 1024).toLocaleString()} KB`),
    );
    return tr;
  }));

  // Per-site modes.
  const siteModesList = document.getElementById('siteModesList');
  const siteModeEntries = Object.entries(state.siteModes ?? {}).sort();
  if (!siteModeEntries.length) {
    siteModesList.replaceChildren(el('div', 'empty',
      'No per-site modes. Every site follows the global default. Use the popup switch on a site, or add one below.'));
  } else {
    siteModesList.replaceChildren(...siteModeEntries.map(([host, mode]) => {
      const row = el('div', 'paused-row');
      const flip = el('button', 'btn-ghost', mode === 'max' ? 'Set Balanced' : 'Set Max Shield');
      flip.addEventListener('click', async () => {
        await send({ type: 'setMode', mode: mode === 'max' ? 'balanced' : 'max', host });
        render();
      });
      const clear = el('button', 'btn-ghost', 'Use global default');
      clear.addEventListener('click', async () => {
        await send({ type: 'clearSiteMode', host });
        render();
      });
      row.append(
        el('b', '', host),
        el('span', `chip ${mode === 'max' ? 'gpl' : 'mit'}`, mode === 'max' ? 'Max Shield' : 'Balanced'),
        el('span', 'spacer'), flip, clear,
      );
      return row;
    }));
  }

  // Paused sites.
  const pausedList = document.getElementById('pausedList');
  if (!state.pausedSites.length) {
    pausedList.replaceChildren(el('div', 'empty', 'No paused sites. Shield is on everywhere.'));
  } else {
    pausedList.replaceChildren(...state.pausedSites.map((host) => {
      const row = el('div', 'paused-row');
      const btn = el('button', 'btn-ghost', 'Resume Shield');
      btn.addEventListener('click', async () => {
        await send({ type: 'unpauseSite', host });
        render();
      });
      row.append(el('b', '', host), el('span', 'spacer'), btn);
      return row;
    }));
  }

  // Session allows from the warning page (session-only, removable).
  try {
    const { allows } = await sendFull({ type: 'getSessionAllows' });
    const hosts = Object.keys(allows).sort();
    const list = document.getElementById('sessionAllowsList');
    if (!hosts.length) {
      list.replaceChildren(el('div', 'empty', 'No session allows. The warning page has not been bypassed this session.'));
    } else {
      list.replaceChildren(...hosts.map((host) => {
        const row = el('div', 'paused-row');
        const btn = el('button', 'btn-ghost', 'Remove allow');
        btn.addEventListener('click', async () => {
          await sendFull({ type: 'removeSessionAllow', host });
          render();
        });
        const when = allows[host].at ? new Date(allows[host].at).toLocaleTimeString() : '';
        row.append(
          el('b', '', host),
          el('span', 'stat-note', `${allows[host].reason}${when ? ` - allowed ${when}` : ''} - this session only`),
          el('span', 'spacer'), btn,
        );
        return row;
      }));
    }
  } catch {
    document.getElementById('sessionAllowsList')
      .replaceChildren(el('div', 'empty', 'Session allows unavailable.'));
  }

  renderCustomRules(state);

  document.querySelectorAll('#themeSegmented button').forEach((btn) => {
    const active = btn.dataset.theme === document.documentElement.dataset.theme;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('#modeSegmented button').forEach((btn) => {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const ytPaused = state.pausedSites.some((h) => h === 'youtube.com' || h.endsWith('.youtube.com'));
  const ytStatus = document.getElementById('youtubeStatus');
  ytStatus.textContent = ytPaused ? 'Paused on YouTube' : 'On';
  ytStatus.className = `chip ${ytPaused ? 'gpl' : 'mit'}`;
  renderProtection(state, meta);
}

document.querySelectorAll('#dashNav button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#dashNav button').forEach((b) => {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');
    for (const section of ['overview', 'protection', 'lists', 'sites', 'rules', 'settings']) {
      document.getElementById(`section-${section}`).hidden = section !== btn.dataset.section;
    }
  });
});

document.getElementById('themeToggle').addEventListener('click', async () => {
  const state = await getState();
  await send({ type: 'setTheme', theme: nextTheme(state.theme) });
  render();
});
document.querySelectorAll('#themeSegmented button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await send({ type: 'setTheme', theme: btn.dataset.theme });
    render();
  });
});
document.querySelectorAll('#modeSegmented button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    await send({ type: 'setMode', mode: btn.dataset.mode });
    render();
  });
});
document.getElementById('resetStatsBtn').addEventListener('click', async () => {
  await send({ type: 'resetStats' });
  render();
});
document.getElementById('pauseAddBtn').addEventListener('click', async () => {
  const input = document.getElementById('pauseInput');
  const errorEl = document.getElementById('pauseError');
  const host = normalizeHostnameInput(input.value);
  if (!host) {
    errorEl.textContent = 'Enter a valid hostname, for example example.com.';
    return;
  }
  try {
    await send({ type: 'pauseSiteValidated', host });
    input.value = '';
    errorEl.textContent = '';
    render();
  } catch (err) {
    errorEl.textContent = String(err.message ?? err);
  }
});

async function setSiteModeFromInput(mode) {
  const input = document.getElementById('siteModeInput');
  const errorEl = document.getElementById('siteModeError');
  const host = normalizeHostnameInput(input.value);
  if (!host) {
    errorEl.textContent = 'Enter a valid hostname, for example example.com.';
    return;
  }
  try {
    await send({ type: 'setMode', mode, host });
    input.value = '';
    errorEl.textContent = '';
    render();
  } catch (err) {
    errorEl.textContent = String(err.message ?? err);
  }
}
document.getElementById('siteModeBalancedBtn')
  .addEventListener('click', () => setSiteModeFromInput('balanced'));
document.getElementById('siteModeMaxBtn')
  .addEventListener('click', () => setSiteModeFromInput('max'));

// ---- Custom rules manager ----

function selectorParses(selector) {
  try {
    document.querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

function renderCustomRules(state) {
  const list = document.getElementById('customRulesList');
  if (!state.customRules.length) {
    list.replaceChildren(el('div', 'empty',
      'No custom rules yet. Use the element picker in the popup, or add a rule below.'));
    return;
  }
  list.replaceChildren(...state.customRules.map((rule) => {
    const row = el('div', `rule-row${rule.enabled ? '' : ' disabled'}`);
    const main = el('div', 'rule-main');
    const created = rule.createdAt?.slice(0, 10) ?? '';
    main.append(
      el('div', 'rule-host', rule.hostname),
      el('div', 'rule-selector', rule.selector),
      el('div', 'rule-meta', `${rule.source} - created ${created} - ${rule.enabled ? 'enabled' : 'disabled'}`),
    );
    const toggle = el('button', 'btn-ghost', rule.enabled ? 'Disable' : 'Enable');
    toggle.addEventListener('click', async () => {
      await send({ type: 'updateCustomRule', id: rule.id, enabled: !rule.enabled });
      render();
    });
    const edit = el('button', 'btn-ghost', 'Edit');
    edit.addEventListener('click', () => {
      if (row.querySelector('.rule-edit-row')) return;
      const editRow = el('div', 'rule-edit-row');
      const input = document.createElement('input');
      input.value = rule.selector;
      input.setAttribute('aria-label', 'Edit selector');
      const save = el('button', 'btn-primary', 'Save');
      const cancel = el('button', 'btn-ghost', 'Cancel');
      const errorEl = document.getElementById('ruleError');
      save.addEventListener('click', async () => {
        const selector = input.value.trim();
        const problem = validateSelector(selector)
          ?? (selectorParses(selector) ? null : 'Selector does not parse as CSS.');
        if (problem) {
          errorEl.textContent = problem;
          return;
        }
        try {
          await send({ type: 'updateCustomRule', id: rule.id, selector });
          errorEl.textContent = '';
          render();
        } catch (err) {
          errorEl.textContent = String(err.message ?? err);
        }
      });
      cancel.addEventListener('click', () => editRow.remove());
      editRow.append(input, save, cancel);
      row.appendChild(editRow);
      input.focus();
    });
    const del = el('button', 'btn-ghost', 'Delete');
    del.addEventListener('click', async () => {
      await send({ type: 'deleteCustomRule', id: rule.id });
      render();
    });
    row.append(main, toggle, edit, del);
    return row;
  }));
}

document.getElementById('ruleAddBtn').addEventListener('click', async () => {
  const hostInput = document.getElementById('ruleHostInput');
  const selectorInput = document.getElementById('ruleSelectorInput');
  const errorEl = document.getElementById('ruleError');
  const hostname = normalizeHostnameInput(hostInput.value);
  const selector = selectorInput.value.trim();
  if (!hostname) {
    errorEl.textContent = 'Enter a valid hostname, for example example.com.';
    return;
  }
  const problem = validateSelector(selector)
    ?? (selectorParses(selector) ? null : 'Selector does not parse as CSS.');
  if (problem) {
    errorEl.textContent = problem;
    return;
  }
  try {
    await send({ type: 'addCustomRule', hostname, selector, source: 'manual' });
    hostInput.value = '';
    selectorInput.value = '';
    errorEl.textContent = '';
    render();
  } catch (err) {
    errorEl.textContent = String(err.message ?? err);
  }
});

// ---- Import / export ----

let importStrategy = 'merge';
document.querySelectorAll('#importStrategy button').forEach((btn) => {
  btn.addEventListener('click', () => {
    importStrategy = btn.dataset.strategy;
    document.querySelectorAll('#importStrategy button').forEach((b) =>
      b.classList.toggle('active', b === btn));
  });
});

document.getElementById('exportBtn').addEventListener('click', async () => {
  const state = await getState();
  const data = buildExport(state);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'samrev-adblock-shield-settings.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

document.getElementById('importFile').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  const messageEl = document.getElementById('importMessage');
  messageEl.classList.remove('ok');
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('Import rejected: file is larger than 5 MB.');
    }
    const text = await file.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('Import rejected: file is not valid JSON.');
    }
    const res = await chrome.runtime.sendMessage({
      type: 'importState', data, strategy: importStrategy,
    });
    if (!res?.ok) throw new Error(`Import rejected: ${res?.error ?? 'unknown error'}`);
    messageEl.classList.add('ok');
    messageEl.textContent = `Import complete (${importStrategy}). ${res.state.customRules.length} custom rules, ${res.state.pausedSites.length} paused sites.`;
    render();
  } catch (err) {
    messageEl.textContent = String(err.message ?? err);
  } finally {
    event.target.value = '';
  }
});



// ---- Phase 5: Protection summary cards ----
const PROTECTION_CARDS = [
  { key: 'network', title: 'Network Shield', color: 'var(--violet)',
    icon: '<path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3Z"/>',
    text: 'Ads, trackers, miners and badware stopped at the network layer by bundled declarative rules.' },
  { key: 'cosmetic', title: 'Cosmetic Shield', color: 'var(--cyan)',
    icon: '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z"/><circle cx="12" cy="12" r="3"/>',
    text: 'Ad placeholders, banners and empty slots hidden in the page, plus your picker and custom rules.' },
  { key: 'annoyance', title: 'Annoyance Shield', color: 'var(--lime)',
    icon: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    text: 'Cookie banners, newsletter and notification popups and social widgets. Banners are hidden, never auto-clicked.' },
  { key: 'scriptlets', title: 'Scriptlet Shield', color: 'var(--blue)',
    icon: '<path d="M8 6l-5 6 5 6M16 6l5 6-5 6"/>',
    text: '21 curated local scriptlets against anti-adblock tricks. Allowlisted names only, no remote code, no eval.' },
  { key: 'malicious', title: 'Malicious Shield', color: 'var(--danger)',
    icon: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="4"/>',
    text: 'Known malicious and miner domains stop at a warning page before they load, with a safe way back.' },
  { key: 'popup', title: 'Popup and Redirect Guard', color: '#ff8a00',
    icon: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 9h16"/>',
    text: 'Known popup and popunder hosts blocked, rapid redirect chains stopped, normal links and downloads untouched.' },
  { key: 'youtube', title: 'YouTube Shield', color: '#ff4d2e',
    icon: '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="M10 9.5l5 2.5-5 2.5v-5Z" fill="currentColor" stroke="none"/>',
    text: 'Video ad fields cleaned from player responses in Balanced and Max, page ad slots hidden, enforcement dialogs hidden without clicking. Server-side ads can still appear.' },
  { key: 'privacy', title: 'Privacy', color: 'var(--violet2)',
    icon: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    text: 'Tracking parameters stripped from URLs, trackers blocked, and everything stored only in this browser. No account, no telemetry.' },
  { key: 'control', title: 'Your control', color: 'var(--cyan)',
    icon: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    text: 'Per-site Balanced, Max or Paused, element picker, zapper, custom rules and import/export. One click fixes a broken site.' },
];

function renderProtection(state, meta) {
  const grid = document.getElementById('protectionGrid');
  if (!grid) return;
  const rs = (id) => meta.rulesets[id]?.rules ?? 0;
  const totalStatic = Object.values(meta.rulesets).reduce((sum, r) => sum + r.rules, 0);
  const counts = {
    network: [totalStatic, 'static rules bundled'],
    cosmetic: [41189, 'generic selectors, Max full set'],
    annoyance: [rs('annoyance') + rs('annoyance-max'), 'annoyance network rules'],
    scriptlets: [21, 'curated scriptlets, 8,414 filters'],
    malicious: [3253, 'warning domains'],
    popup: [rs('popup') + rs('popup-max'), 'popup rules, 2,693 filters'],
    youtube: [null, state.pausedSites.some((h) => h.endsWith('youtube.com'))
      ? 'paused on YouTube by you' : 'on in Balanced and Max'],
    privacy: [79, 'tracking parameters in Max, 16 in Balanced'],
    control: [state.customRules.length, 'custom rules created by you'],
  };
  const maxCount = Math.max(...Object.values(counts).map(([v]) => v ?? 0), 1);
  grid.replaceChildren(...PROTECTION_CARDS.map((card) => {
    const [value, unit] = counts[card.key];
    const elCard = el('article', 'protection-card');
    const head = el('div', 'p-head');
    const icon = el('span', 'p-icon');
    icon.style.background = card.color;
    icon.innerHTML = `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${card.icon}</svg>`;
    head.append(icon, el('h3', '', card.title));
    const count = el('div', 'p-count');
    count.append(document.createTextNode(value === null ? 'On' : value.toLocaleString()));
    count.append(el('small', '', ` ${unit}`));
    const bar = el('div', 'p-bar');
    const fill = el('i');
    fill.style.background = card.color;
    bar.append(fill);
    elCard.append(head, count, el('p', '', card.text), bar);
    requestAnimationFrame(() => {
      fill.style.width = `${value === null ? 100 : Math.max(4, Math.round((value / maxCount) * 100))}%`;
    });
    return elCard;
  }));
}

document.getElementById('welcomeBtn')?.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
});

// Reset everything: two-step inline confirm, no modal, no accidents.
{
  const btn = document.getElementById('resetAllBtn');
  const messageEl = document.getElementById('resetMessage');
  let armed = false;
  let armTimer = null;
  btn?.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      btn.classList.add('confirm');
      btn.textContent = 'Click again to reset everything';
      messageEl.classList.remove('ok');
      messageEl.textContent = 'This clears modes, paused sites, custom rules and statistics. Theme is kept.';
      armTimer = setTimeout(() => {
        armed = false;
        btn.classList.remove('confirm');
        btn.textContent = 'Reset everything';
        messageEl.textContent = '';
      }, 6000);
      return;
    }
    clearTimeout(armTimer);
    armed = false;
    btn.classList.remove('confirm');
    btn.textContent = 'Reset everything';
    try {
      await send({ type: 'resetAll' });
      messageEl.classList.add('ok');
      messageEl.textContent = 'Reset complete. Balanced everywhere, no paused sites, no custom rules, statistics cleared.';
      render();
    } catch (err) {
      messageEl.textContent = String(err.message ?? err);
    }
  });
}

// Deep link from the warning page (permanent allowlist route): open the
// requested section and prefill the pause input, but never auto-pause.
{
  const params = new URLSearchParams(location.search);
  const section = params.get('section');
  if (section && ['overview', 'protection', 'lists', 'sites', 'rules', 'settings'].includes(section)) {
    document.querySelector(`#dashNav button[data-section="${section}"]`)?.click();
  }
  const pause = params.get('pause');
  if (pause) {
    const input = document.getElementById('pauseInput');
    input.value = pause;
    document.getElementById('pauseError').textContent =
      'Warning: pausing this site permanently disables the shield there, including the malicious warning. Only continue if you fully trust it.';
  }
}

render();
