import {
  getState, applyTheme, nextTheme, validateWarningTarget, CATEGORY_LABELS,
} from './shared.js';

const params = new URLSearchParams(location.search);
const reason = params.get('reason') === 'redirect' ? 'redirect' : 'malicious';
const validated = validateWarningTarget(params.get('target') ?? '');

const els = Object.fromEntries(
  ['warnTitle', 'warnText', 'metaDomain', 'metaCategory', 'metaSource', 'metaAction',
    'targetUrl', 'warnError', 'goBackBtn', 'copyBtn', 'proceedStep1Btn', 'proceedBox',
    'riskCheck', 'proceedStep2Btn', 'proceedCancelBtn', 'dashboardSitesLink', 'themeToggle']
    .map((id) => [id, document.getElementById(id)]),
);

async function send(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res?.ok) throw new Error(res?.error ?? 'service worker error');
  return res;
}

async function init() {
  const state = await getState();
  applyTheme(state.theme);

  if (!validated.ok) {
    els.warnTitle.textContent = 'Blocked navigation';
    els.warnText.textContent = 'This warning link is invalid, so there is nowhere safe to continue to. Go back instead.';
    els.warnError.textContent = validated.error;
    els.proceedStep1Btn.hidden = true;
    els.copyBtn.hidden = true;
    return;
  }

  els.metaDomain.textContent = validated.hostname;
  els.targetUrl.textContent = validated.url;
  els.dashboardSitesLink.href = `dashboard.html?section=sites&pause=${encodeURIComponent(validated.hostname)}`;

  if (reason === 'redirect') {
    els.warnTitle.textContent = 'Redirect chain stopped';
    els.warnText.textContent = 'This tab was bounced through several sites in a few seconds without a click from you, which is how abusive redirect chains work. SamRev AdBlock Shield stopped it here. The check happened locally; nothing was sent anywhere.';
    els.metaCategory.textContent = 'Abusive redirect chain';
    els.metaSource.textContent = 'Redirect guard (local heuristic)';
    els.metaAction.textContent = 'Chain stopped at this page';
  } else {
    // Ask the worker which list/category flagged this host; it also
    // counts the warning in local stats exactly once per page load.
    try {
      const res = await send({ type: 'warningShown', target: validated.url });
      if (res.hit) {
        els.metaCategory.textContent = CATEGORY_LABELS[res.hit.category] ?? res.hit.category;
        els.metaSource.textContent = res.hit.source;
        if (res.hit.category === 'miners') {
          els.warnText.textContent = 'SamRev AdBlock Shield stopped this page before it loaded because the domain is listed as a crypto-mining or resource-abuse site. The check happened locally in your browser; nothing was sent anywhere.';
        }
      } else {
        els.metaCategory.textContent = 'Malicious / scam';
        els.metaSource.textContent = 'Badware list';
      }
    } catch {
      els.metaCategory.textContent = 'Malicious / scam';
      els.metaSource.textContent = 'Badware list';
    }
  }
}

els.themeToggle.addEventListener('click', async () => {
  const state = await getState();
  await send({ type: 'setTheme', theme: nextTheme(state.theme) });
  applyTheme(nextTheme(state.theme));
});

els.goBackBtn.addEventListener('click', async () => {
  // Deterministic safe return: the last safe URL the worker recorded for
  // this tab, never history.back() into the blocked navigation (loop).
  try {
    const tab = await chrome.tabs.getCurrent();
    const res = await send({ type: 'getLastSafe', tabId: tab?.id });
    location.replace(res.url ?? 'about:blank');
  } catch {
    location.replace('about:blank');
  }
});

els.copyBtn.addEventListener('click', async () => {
  if (!validated.ok) return;
  const details = [
    'SamRev AdBlock Shield false-positive details (kept locally, not sent)',
    `Domain: ${validated.hostname}`,
    `URL: ${validated.url}`,
    `Category: ${els.metaCategory.textContent}`,
    `Source list: ${els.metaSource.textContent}`,
    `Reason: ${reason}`,
    `Time: ${new Date().toISOString()}`,
  ].join('\n');
  try {
    await navigator.clipboard.writeText(details);
    els.copyBtn.textContent = 'Details copied';
  } catch {
    const area = document.createElement('textarea');
    area.value = details;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    els.copyBtn.textContent = 'Details copied';
  }
});

// Two-step proceed: reveal the risk box, require the checkbox, then the
// worker re-validates the target and the flag before granting a
// session-only allow. One accidental click can never bypass this page.
els.proceedStep1Btn.addEventListener('click', () => {
  els.proceedBox.hidden = false;
  els.proceedStep1Btn.hidden = true;
  els.riskCheck.focus();
});
els.proceedCancelBtn.addEventListener('click', () => {
  els.proceedBox.hidden = true;
  els.proceedStep1Btn.hidden = false;
  els.riskCheck.checked = false;
  els.proceedStep2Btn.disabled = true;
});
els.riskCheck.addEventListener('change', () => {
  els.proceedStep2Btn.disabled = !els.riskCheck.checked;
});
els.proceedStep2Btn.addEventListener('click', async () => {
  if (!validated.ok || !els.riskCheck.checked) return;
  els.proceedStep2Btn.disabled = true;
  try {
    const res = await send({ type: 'proceedWarning', target: validated.url });
    location.replace(res.url);
  } catch (err) {
    els.warnError.textContent = String(err?.message ?? err);
    els.proceedStep2Btn.disabled = false;
  }
});

init();
