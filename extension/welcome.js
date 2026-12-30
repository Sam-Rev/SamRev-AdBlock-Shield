import { getState, applyTheme, nextTheme } from './shared.js';

async function send(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res?.ok) throw new Error(res?.error ?? 'service worker error');
  return res.state;
}

async function render() {
  const state = await getState();
  applyTheme(state.theme);
}

document.getElementById('themeToggle').addEventListener('click', async () => {
  const state = await getState();
  await send({ type: 'setTheme', theme: nextTheme(state.theme) });
  render();
});

document.getElementById('getStartedBtn').addEventListener('click', async () => {
  await send({ type: 'setOnboardingSeen' });
  chrome.runtime.openOptionsPage();
});

document.getElementById('closeBtn').addEventListener('click', async () => {
  await send({ type: 'setOnboardingSeen' });
  window.close();
});

render();
