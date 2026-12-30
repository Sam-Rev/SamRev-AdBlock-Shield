// Phase 7 publish asset capture: fresh screenshots + GIF frames with demo data.
// Demo/sample data only, clearly not real browsing. Run: node tools/capture-publish.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'publish/assets/screenshots');
const gifDir = join(root, 'publish/assets/gif-frames');
mkdirSync(outDir, { recursive: true });
mkdirSync(gifDir, { recursive: true });
const cache = join(homedir(), '.cache/ms-playwright');
const chromiumDir = readdirSync(cache).find((d) => /^chromium-\d+$/.test(d));
const executablePath = join(cache, chromiumDir, 'chrome-linux64', 'chrome');

const demoPage = `<!DOCTYPE html><html><head><title>Demo News Site</title>
<style>body{font-family:system-ui;margin:0;background:#f4f4f8;color:#17171d}
header{background:#17171d;color:#fff;padding:18px 28px;font-size:22px;font-weight:800}
main{max-width:880px;margin:24px auto;padding:0 20px}
.card{background:#fff;border-radius:14px;padding:22px;margin:16px 0;box-shadow:0 2px 10px rgba(0,0,0,.06)}
.adbox{background:repeating-linear-gradient(45deg,#ffe1e1,#ffe1e1 12px,#ffd0d0 12px,#ffd0d0 24px);
border:2px dashed #e5484d;border-radius:12px;padding:28px;text-align:center;font-weight:800;color:#b42318;margin:16px 0}
.cookie{position:fixed;left:20px;right:20px;bottom:20px;background:#17171d;color:#fff;border-radius:14px;padding:18px 22px;display:flex;justify-content:space-between;align-items:center}
.cookie button{background:#7c3aed;color:#fff;border:0;border-radius:99px;padding:10px 20px;font-weight:700}
h1{font-size:34px;line-height:1.15} p{line-height:1.65;color:#3c3c46}</style></head><body>
<header>Demo News</header><main>
<div class="adbox ADbox">ADVERTISEMENT BANNER</div>
<h1>Sample article headline for the demo</h1>
<p>This is sample content used only to demonstrate SamRev AdBlock Shield. The article text stays readable while ad placeholders, cookie banners and annoyances are hidden around it.</p>
<div class="card picker-target"><b>Promoted story</b><p>Sponsored content block that the element picker can hide with one click.</p></div>
<div class="card zap-target"><b>Newsletter popup teaser</b><p>Annoyance block that the zapper removes for this session only.</p></div>
<p>More sample paragraphs follow here so the page looks like a real article page during the screenshot tour.</p>
</main>
<div class="cookie" id="cookie-banner"><span>We value your privacy. Accept cookies?</span><button>Accept all</button></div>
</body></html>`;

const ytPage = `<!DOCTYPE html><html><head><title>Demo Video - YouTube fixture</title>
<style>body{font-family:system-ui;margin:0;background:#0f0f0f;color:#f1f1f1}
header{padding:16px 24px;font-size:20px;font-weight:800}main{max-width:960px;margin:0 auto;padding:0 20px}
.player{background:#000;border-radius:14px;aspect-ratio:16/9;display:grid;place-items:center;font-size:64px}
.yt-ad{background:#3a1414;border:2px dashed #e5484d;border-radius:12px;padding:24px;text-align:center;font-weight:800;margin:16px 0}
h1{font-size:24px}p{color:#aaa;line-height:1.6}</style></head><body>
<header>YouTube fixture (demo)</header><main>
<div class="player">&#9654;</div>
<div class="yt-ad" id="masthead-ad">MASTHEAD AD</div>
<ytd-companion-slot-renderer class="yt-ad" style="display:block">COMPANION AD</ytd-companion-slot-renderer>
<h1>Sample video title</h1>
<p id="ytStatus">Player response loading...</p>
</main><script>
setTimeout(()=>fetch('/youtubei/v1/player?prettyPrint=false',{method:'POST',body:'{}'})
 .then(r=>r.json()).then(j=>{
   const clean = !('adPlacements' in j) && !('playerAds' in j) && !('adSlots' in j);
   document.getElementById('ytStatus').textContent = clean
     ? 'YouTube Shield cleaned this player response: adPlacements, playerAds and adSlots removed, video fields intact.'
     : 'Ads still present in player response.';
 }),900);
</script></body></html>`;

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(demoPage);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const userDataDir = mkdtempSync(join(tmpdir(), 'samrev-shield-publish-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath,
  headless: false,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    '--headless=new',
    `--disable-extensions-except=${join(root, 'extension')}`,
    `--load-extension=${join(root, 'extension')}`,
    '--no-sandbox', '--no-proxy-server',
    '--host-resolver-rules=MAP demo-news.example 127.0.0.1,MAP www.youtube.com 127.0.0.1',
  ],
});
const errors = [];
context.on('page', (page) => {
  page.on('console', (m) => { if (m.type() === 'error' && page.url().startsWith('chrome-extension://')) errors.push(m.text()); });
  page.on('pageerror', (e) => { if (page.url().startsWith('chrome-extension://')) errors.push(e.message); });
});

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(sw.url()).host;
const ext = (p) => `chrome-extension://${extId}/${p}`;

// Seed clearly-sample demo data.
const days = {};
const base = [412, 538, 491, 664, 720, 589, 843, 902, 771, 958, 1044, 887, 1120, 1265];
base.forEach((v, i) => { days[`2026-12-${String(17 + i).padStart(2, '0')}`] = v; });
await sw.evaluate(async (byDay) => {
  await chrome.storage.local.set({
    shieldState: {
      schemaVersion: 4, mode: 'balanced', theme: 'dark', onboardingSeen: true,
      siteModes: { 'demo-news.example': 'balanced', 'video-site.example': 'max', 'social.example': 'max' },
      pausedSites: ['supported-site.example'], pausedRuleIds: {}, nextDynamicRuleId: 1,
      customRules: [
        { id: 'demo1', hostname: 'demo-news.example', selector: '.promoted-story', enabled: true, createdAt: '2026-12-28T10:00:00.000Z', source: 'picker' },
        { id: 'demo2', hostname: 'shop.example', selector: '#exit-popup', enabled: true, createdAt: '2026-12-29T10:00:00.000Z', source: 'manual' },
      ],
      stats: {
        totalBlocked: 12480, byDay,
        byCategory: { ads: 5210, trackers: 4380, annoyances: 1640, popups: 620, malicious: 410, miners: 220 },
      },
    },
  });
}, days);

const shot = async (page, name, opts = {}) => {
  await page.screenshot({ path: join(outDir, name), ...opts });
  console.log('shot', name);
};

// Demo site tab (for popup host + picker/zapper).
const site = await context.newPage();
await site.setViewportSize({ width: 1280, height: 860 });
await site.goto(`http://demo-news.example:${port}/`, { waitUntil: 'load' });
await site.waitForTimeout(1200);
const tabId = await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  return tabs.find((t) => t.url?.includes('demo-news'))?.id;
});

// Popup in three modes, dark then light.
const popup = await context.newPage();
await popup.setViewportSize({ width: 400, height: 780 });
for (const mode of ['balanced', 'max', 'paused']) {
  await popup.goto(ext(`popup.html?host=demo-news.example&tabId=${tabId}`));
  await popup.waitForTimeout(800);
  if (mode !== 'balanced') {
    await popup.click(`#modes button[data-mode="${mode}"]`);
    await popup.waitForTimeout(2500);
  }
  console.log('popup mode', mode, await popup.textContent('#statusText'));
  await shot(popup, `popup-${mode}-dark.png`);
}
// back to balanced, light theme
await popup.goto(ext(`popup.html?host=demo-news.example&tabId=${tabId}`));
await popup.waitForTimeout(700);
await popup.click('#modes button[data-mode="balanced"]');
await popup.waitForTimeout(500);
await popup.click('#themeToggle');
await popup.waitForTimeout(600);
await shot(popup, 'popup-balanced-light.png');
await popup.click('#themeToggle');
await popup.waitForTimeout(400);

// GIF frames: popup Balanced -> Max -> Paused -> Balanced (ring visible).
let frame = 0;
const gifShot = async (page) => {
  await page.screenshot({ path: join(gifDir, `frame-${String(frame++).padStart(3, '0')}.png`) });
};
await popup.setViewportSize({ width: 400, height: 780 });
await popup.goto(ext(`popup.html?host=demo-news.example&tabId=${tabId}`));
await popup.waitForTimeout(900);
for (let i = 0; i < 8; i++) { await gifShot(popup); await popup.waitForTimeout(140); }
await popup.click('#modes button[data-mode="max"]');
await popup.waitForTimeout(1600);
for (let i = 0; i < 10; i++) { await gifShot(popup); await popup.waitForTimeout(140); }
await popup.click('#modes button[data-mode="paused"]');
await popup.waitForTimeout(1600);
for (let i = 0; i < 8; i++) { await gifShot(popup); await popup.waitForTimeout(140); }
await popup.click('#modes button[data-mode="balanced"]');
await popup.waitForTimeout(1600);
for (let i = 0; i < 6; i++) { await gifShot(popup); await popup.waitForTimeout(140); }
console.log('gif popup frames', frame);

// Dashboard tabs dark + light (overview/protection light, rest dark; full light set too).
const dash = await context.newPage();
await dash.setViewportSize({ width: 1440, height: 980 });
await dash.goto(ext('dashboard.html'));
await dash.waitForTimeout(1000);
for (const section of ['overview', 'protection', 'lists', 'sites', 'rules', 'settings']) {
  await dash.click(`#dashNav button[data-section="${section}"]`);
  await dash.waitForTimeout(650);
  await shot(dash, `dashboard-${section}-dark.png`);
}
// GIF tail: protection tab frames (scaled later).
await dash.click('#dashNav button[data-section="protection"]');
await dash.waitForTimeout(700);
for (let i = 0; i < 8; i++) { await gifShot(dash); await dash.waitForTimeout(160); }
console.log('gif total frames', frame);
// Light set
await dash.click('#themeToggle');
await dash.waitForTimeout(600);
for (const section of ['overview', 'protection', 'lists', 'sites', 'rules', 'settings']) {
  await dash.click(`#dashNav button[data-section="${section}"]`);
  await dash.waitForTimeout(500);
  await shot(dash, `dashboard-${section}-light.png`);
}
await dash.click('#themeToggle');
await dash.waitForTimeout(400);

// Welcome + warning.
const welcome = await context.newPage();
await welcome.setViewportSize({ width: 1440, height: 980 });
await welcome.goto(ext('welcome.html'));
await welcome.waitForTimeout(900);
await shot(welcome, 'welcome-dark.png');
await welcome.click('#themeToggle').catch(() => {});
await welcome.waitForTimeout(600);
await shot(welcome, 'welcome-light.png');

const warning = await context.newPage();
await warning.setViewportSize({ width: 1440, height: 980 });
// vlc.de is a mapped fixture in e2e; here use a flagged domain from malicious-data via query params the page accepts.
await warning.goto(ext('warning.html?target=' + encodeURIComponent('http://vlc.de/') + '&category=malicious&source=' + encodeURIComponent('uBlock filters - Badware risks')));
await warning.waitForTimeout(1000);
if ((await warning.evaluate(() => document.documentElement.dataset.theme)) !== 'dark') {
  await warning.click('#themeToggle'); await warning.waitForTimeout(600);
}
await shot(warning, 'warning-dark.png');
await warning.click('#themeToggle').catch(() => {});
await warning.waitForTimeout(600);
await shot(warning, 'warning-light.png');

// Picker + zapper on demo site.
await site.bringToFront();
await site.reload({ waitUntil: 'load' });
await site.waitForTimeout(1100);
const pickerPopup = await context.newPage();
await pickerPopup.setViewportSize({ width: 400, height: 780 });
await pickerPopup.goto(ext(`popup.html?host=demo-news.example&tabId=${tabId}`));
await pickerPopup.waitForTimeout(800);
await site.bringToFront();
const box = await site.locator('.picker-target').boundingBox();
await pickerPopup.click('#pickerBtn');
await pickerPopup.waitForEvent('close', { timeout: 5000 }).catch(() => {});
await site.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await site.waitForTimeout(600);
await shot(site, 'element-picker.png');
await site.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await site.waitForTimeout(600);
await shot(site, 'element-picker-confirm.png');
await site.keyboard.press('Escape');
await site.waitForTimeout(400);

const zapPopup = await context.newPage();
await zapPopup.setViewportSize({ width: 400, height: 780 });
await zapPopup.goto(ext(`popup.html?host=demo-news.example&tabId=${tabId}`));
await zapPopup.waitForTimeout(800);
await site.bringToFront();
const zbox = await site.locator('.zap-target').boundingBox();
await zapPopup.click('#zapperBtn');
await zapPopup.waitForEvent('close', { timeout: 5000 }).catch(() => {});
await site.mouse.move(zbox.x + zbox.width / 2, zbox.y + zbox.height / 2);
await site.waitForTimeout(500);
await shot(site, 'zapper.png');
await site.keyboard.press('Escape');

// YouTube fixture cleaned state.
const yt = await context.newPage();
await yt.setViewportSize({ width: 1280, height: 900 });
await yt.route('**://www.youtube.com/**', async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/youtubei/v1/player')) {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        videoDetails: { videoId: 'demo', title: 'Sample video' },
        adPlacements: [{ adPlacementRenderer: {} }],
        playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
        adSlots: [{ adSlotRenderer: {} }],
        streamingData: { formats: [] },
      }),
    });
  } else {
    await route.fulfill({ contentType: 'text/html', body: ytPage });
  }
});
await yt.goto('https://www.youtube.com/watch?v=demo', { waitUntil: 'load' });
await yt.waitForTimeout(1500);
const ytText = await yt.textContent('#ytStatus');
console.log('youtube fixture:', ytText);
await shot(yt, 'youtube-shield-fixture.png');

writeFileSync(join(root, 'publish/assets/capture-meta.json'), JSON.stringify({
  captured: new Date().toISOString(), gifFrames: frame, consoleErrors: errors, youtubeFixture: ytText,
}, null, 2));
console.log('console errors:', errors.length, errors.slice(0, 5));
await context.close();
server.close();
