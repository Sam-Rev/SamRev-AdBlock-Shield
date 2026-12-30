// SamRev AdBlock Shield - Phase 1 + 2 + 3 extension end-to-end test.
// Loads the unpacked extension in full Chromium (Chrome for Testing),
// verifies blocking, pause, Max toggle, matched-rules feedback, cosmetic
// hiding (generic/site/entity/exception/paused), picker, zapper, custom
// rules, import/export, heavy-page cost, popup and dashboard rendering in
// dark and light, and saves screenshots.
// Run: node tests/extension.e2e.mjs

import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extensionPath = join(root, 'extension');
const cache = join(homedir(), '.cache/ms-playwright');
const chromiumDir = readdirSync(cache).find((d) => /^chromium-\d+$/.test(d));
if (!chromiumDir) {
  console.error('Full Chromium not found. Run: npx playwright-core install chromium');
  process.exit(2);
}
const executablePath = join(cache, chromiumDir, 'chrome-linux64', 'chrome');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`FAIL ${name}${detail ? ` (${detail})` : ''}`);
  }
}

// Local test page: control script from localhost, ad + tracker scripts from
// well-known blocked hosts. Blocked requests fail before any network I/O.
const server = createServer((req, res) => {
  if (req.url === '/control-fixture.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('window.__controlLoaded = true;');
    return;
  }
  const chainHosts = ['hop1.example', 'hop2.example', 'hop3.example', 'hop4.example'];
  if (req.url === '/chain-start') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>chain</title><script>
      setTimeout(() => location.replace('http://hop1.example:${port}/chain?n=1'), 120);
    </script>chain start`);
    return;
  }
  if (req.url.startsWith('/chain?')) {
    const n = Number(new URL(req.url, 'http://x').searchParams.get('n'));
    const next = n < 4 ? `http://${chainHosts[n]}:${port}/chain?n=${n + 1}`
      : `http://safe-target.example:${port}/landing`;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>hop</title><script>
      setTimeout(() => location.replace('${next}'), 120);
    </script>hop ${n}`);
    return;
  }
  if (req.url === '/normal1') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>normal</title><script>
      setTimeout(() => location.replace('http://safe-target.example:${port}/landing'), 120);
    </script>normal redirect`);
    return;
  }
  if (req.url === '/landing') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!DOCTYPE html><title>Landing</title><h1 id="landing">Safe landing</h1>');
    return;
  }
  if (req.url === '/meta-bad') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>meta</title>
      <meta http-equiv="refresh" content="2;url=http://vlc.de:${port}/">
      <h1 id="metaBad">meta refresh page</h1>`);
    return;
  }
  if (req.url === '/meta-ok') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>meta ok</title>
      <meta http-equiv="refresh" content="1;url=/landing">
      <h1>meta ok page</h1>`);
    return;
  }
  if (req.url === '/download') {
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="shield-test.txt"',
    });
    res.end('download fixture');
    return;
  }
  if (req.url === '/safe') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>Safe page</title><h1 id="safe">Safe page</h1>
      <a id="blankSafe" href="http://safe-target.example:${port}/landing" target="_blank">safe blank</a>
      <a id="blankPopup" href="http://0i0i0i0.com:${port}/" target="_blank">popup blank</a>
      <a id="normalRedirect" href="http://hop1.example:${port}/normal1">normal redirect</a>
      <a id="downloadLink" href="/download">download</a>
      <a id="chainStart" href="/chain-start">chain</a>
      <button id="openPopup">open popup</button>
      <button id="openGeneric">open generic</button>
      <script>
        document.getElementById('openPopup').onclick = () =>
          window.open('http://0i0i0i0.com:${port}/', '_blank');
        document.getElementById('openGeneric').onclick = () =>
          window.open('http://safe-target.example:${port}/popunder/in/click/x', '_blank');
      </script>`);
    return;
  }
  if (req.url.startsWith('/popunder/')) {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!DOCTYPE html><title>popunder</title><h1 id="popunder">popunder fixture</h1>');
    return;
  }
  if (req.url === '/corpus2') {
    // Phase 6 expanded corpus: one fixture per site family. Targets use
    // selectors the shipped datasets hide; controls must always pass.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html lang="en"><head><title>Corpus2</title>
      <style>.slot{height:48px;margin:6px 0;background:#e8e8f0;font:14px sans-serif;padding:6px}</style>
      </head><body>
      <section data-family="news"><article data-control="news-article">News article body</article>
      <div class="ADbox slot" data-target="news-ad">news ad</div></section>
      <section data-family="video"><video data-control="video-player" width="160" height="90"></video>
      <div id="COOKIE_BANNER" class="slot" data-target="video-cookie">cookie banner</div></section>
      <section data-family="social"><div data-control="social-post">Friend post</div>
      <div class="addthis_toolbox slot" data-target="social-widget">share widget</div></section>
      <section data-family="shopping"><form data-control="checkout-form">
      <label>Card <input name="card" autocomplete="cc-number"></label>
      <label>Amount <input name="amount" value="10"></label>
      <button type="button">Pay</button></form>
      <div class="ADBAR slot" data-target="shop-ad">shop ad max</div></section>
      <section data-family="forum"><div data-control="forum-post">Forum reply text</div>
      <div id="app_newsletter" class="slot" data-target="forum-newsletter">newsletter</div></section>
      <section data-family="filehosting"><a data-control="download-link" href="/download">Download file</a>
      <div class="share-bar slot" data-target="filehost-share">share bar</div></section>
      <section data-family="rtl" dir="rtl" lang="ar">
      <article data-control="rtl-article">&#1575;&#1604;&#1605;&#1602;&#1575;&#1604;</article>
      <div class="ADbox slot" data-target="rtl-ad">rtl ad</div></section>
      <section data-family="sso"><form data-control="sso-form">
      <label>Email <input type="email"></label><button type="button">Continue with SSO</button></form></section>
      <section data-family="spa"><div id="spaRoot" data-control="spa-root">SPA home</div>
      <button id="spaNav" type="button">Navigate</button></section>
      <section data-family="iframe"><iframe data-control="content-frame" src="/landing" width="200" height="60"></iframe>
      <div class="ADbox slot" data-target="iframe-ad-slot">iframe ad slot</div></section>
      <section data-family="shadow"><div id="shadowHost" data-control="shadow-host"></div></section>
      <script>
        document.getElementById('spaNav').onclick = () => {
          document.getElementById('spaRoot').textContent = 'SPA second view';
          const ad = document.createElement('div');
          ad.className = 'ADbox slot'; ad.dataset.target = 'spa-ad'; ad.textContent = 'spa ad';
          document.body.appendChild(ad);
        };
        const shadow = document.getElementById('shadowHost').attachShadow({ mode: 'open' });
        shadow.innerHTML = '<div class="ADbox">shadow ad</div><p>shadow control</p>';
      </script>
      </body></html>`);
    return;
  }
  if (req.url.startsWith('/corpus')) {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head><title>Corpus</title>
      <style>.slot{height:56px;margin:8px 0;background:#e8e8f0;font:15px sans-serif;padding:8px}</style>
      </head><body>
      <h1>Test corpus</h1>
      <div class="ADbox slot" data-corpus="ad-balanced">generic ad (Balanced)</div>
      <div class="ADBAR slot" data-corpus="ad-max">generic ad (Max only)</div>
      <div id="COOKIE_BANNER" class="slot" data-corpus="cookie">We use cookies. Accept all?</div>
      <div id="app_newsletter" class="slot" data-corpus="newsletter-balanced">Join our newsletter</div>
      <div id="NewsletterOverlay" class="slot" data-corpus="newsletter-max">Newsletter overlay</div>
      <div class="share-bar slot" data-corpus="social-share">Share on social</div>
      <div class="addthis_toolbox slot" data-corpus="social-addthis">AddThis widget</div>
      <article class="real-content slot" data-corpus="control-article">Real article content stays readable.</article>
      <form id="loginForm"><label>User <input id="loginUser" type="text"></label>
      <label>Pass <input id="loginPass" type="password"></label>
      <button id="loginBtn" type="button">Log in</button></form>
      <a id="corpusDownload" href="/download">Download fixture</a>
      <a id="corpusNormal" href="/landing">Normal link</a>
      <script src="/control-fixture.js"></script>
      <script src="https://googleads.g.doubleclick.net/pagead/js/adsbygoogle.js"></script>
      <script src="https://www.google-analytics.com/analytics.js"></script>
      <script src="https://addtoany.com/menu.js"></script>
      <script src="https://seamly.io/wp-content/plugins/cookiez/assets/build/banner.js"></script>
      </body></html>`);
    return;
  }
  if (req.url === '/scriptlet') {
    // adsafelink.com has real list scriptlets: set(blurred,false) in
    // Balanced, aopr(app_vars.force_disable_adblock) + nowoif in Max.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>Scriptlet fixture</title><h1>Anti-adblock fixture</h1>
      <div id="antiAdblockMsg">Please disable your ad blocker</div>
      <script>
        window.__probe = () => {
          const out = { blurred: window.blurred, aoprThrew: false, openDummy: false };
          try { void window.app_vars.force_disable_adblock; }
          catch (err) { out.aoprThrew = err instanceof ReferenceError; }
          const w = window.open('http://safe-target.example:${port}/landing', '_blank');
          out.openDummy = Boolean(w) && typeof w.close === 'function' && !w.document?.title;
          return out;
        };
      </script>`);
    return;
  }
  if (req.url === '/procedural') {
    // blockchair.com has a real :has-text(Sponsored) procedural filter.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><title>Procedural fixture</title>
      <div class="justify-items-start flex-col" id="procSponsored">Sponsored</div>
      <div class="justify-items-start flex-col" id="procReal">Real story headline</div>`);
    return;
  }

  if (req.url.startsWith('/youtubei/v1/player')) {
    if (req.url.includes('malformed=1')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"adPlacements": [broken json');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      playabilityStatus: { status: 'OK' },
      videoDetails: { videoId: 'fixture1', title: 'Fixture video', isLive: false },
      streamingData: { formats: [{ itag: 18 }] },
      adPlacements: [{ adPlacementRenderer: {} }],
      playerAds: [{ x: 1 }],
      adSlots: [{ adSlotRenderer: {} }],
    }));
    return;
  }
  if (req.url.startsWith('/youtubei/v1/next')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ contents: [
      { videoRenderer: { videoId: 'keep1' } },
      { adSlotRenderer: { ad: true } },
      { videoRenderer: { videoId: 'keep2' } },
    ] }));
    return;
  }
  if (req.url.startsWith('/watch')) {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head><title>Fixture - YouTube</title></head><body>
      <h1>Fixture video page</h1>
      <div id="player-ads" style="height:60px;background:#f60">player ad slot</div>
      <ytd-ad-slot-renderer style="display:block;height:60px;background:#fa0">in-feed ad</ytd-ad-slot-renderer>
      <ytd-mealbar-promo-renderer style="display:block;height:50px;background:#0af">premium upsell</ytd-mealbar-promo-renderer>
      <tp-yt-paper-dialog><ytd-enforcement-message-view-model>
        Ad blockers are not allowed
      </ytd-enforcement-message-view-model></tp-yt-paper-dialog>
      <article id="ytControl">Real video description stays</article>
      <script>
        var ytInitialPlayerResponse = {
          videoDetails: { videoId: 'inline1', title: 'Inline fixture' },
          adPlacements: [{ a: 1 }], playerAds: [{ b: 2 }], adSlots: [{ c: 3 }],
        };
        window.__ytProbe = async () => {
          const out = {};
          const fetchRes = await fetch('/youtubei/v1/player?prettyPrint=false', { method: 'POST', body: '{}' });
          const fetchJson = await fetchRes.json();
          out.fetchAds = ['adPlacements','playerAds','adSlots'].filter((k) => k in fetchJson);
          out.fetchTitle = fetchJson.videoDetails?.title;
          const nextJson = await (await fetch('/youtubei/v1/next', { method: 'POST', body: '{}' })).json();
          out.nextIds = nextJson.contents.map((c) => c.videoRenderer?.videoId).filter(Boolean);
          out.nextAdSlots = nextJson.contents.filter((c) => 'adSlotRenderer' in c).length;
          out.xhrAds = await new Promise((resolve) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/youtubei/v1/player');
            xhr.onload = () => {
              try {
                const parsed = JSON.parse(xhr.responseText);
                resolve(['adPlacements','playerAds','adSlots'].filter((k) => k in parsed));
              } catch { resolve(['parse-error']); }
            };
            xhr.onerror = () => resolve(['xhr-error']);
            xhr.send('{}');
          });
          const parsed = JSON.parse('{"videoDetails":{"videoId":"j1"},"adPlacements":[1],"adSlots":[2]}');
          out.jsonParseAds = ['adPlacements','adSlots'].filter((k) => k in parsed);
          out.inlineAds = ['adPlacements','playerAds','adSlots']
            .filter((k) => k in (window.ytInitialPlayerResponse ?? {}));
          out.inlineTitle = window.ytInitialPlayerResponse?.videoDetails?.title;
          const malformed = await (await fetch('/youtubei/v1/player?malformed=1')).text();
          out.malformedUntouched = malformed === '{"adPlacements": [broken json';
          out.stats = window.__samrevYouTube?.stats();
          return out;
        };
      </script>
    </body></html>`);
    return;
  }
  if (req.url === '/heavy') {
    const nodes = Array.from({ length: 10000 }, (_, i) =>
      `<div class="card item-${i % 100}"><span>content ${i}</span></div>`).join('');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head><title>Heavy</title></head><body>
      <div class="ADbox" style="height:90px;background:#f60">generic ad</div>${nodes}
    </body></html>`);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<!DOCTYPE html><html><head><title>Shield test page</title>
    <style>.slot{height:70px;margin:10px 0;background:#ddd;font:16px sans-serif}</style>
    </head><body>
    <h1>Shield test page</h1>
    <div class="ADbox slot">generic balanced ad</div>
    <div id="ad-carousel" class="slot">carousel ad</div>
    <div class="ADBAR slot">max only ad</div>
    <div class="is-premium-hide slot">entity site ad</div>
    <div class="picker-target slot">picker target promo</div>
    <div class="zap-target slot">zap target promo</div>
    <div class="manual-target slot">manual target promo</div>
    <div class="imported-target slot">imported target promo</div>
    <div class="real-content slot">real content stays</div>
    <script src="/control-fixture.js"></script>
    <script src="https://googleads.g.doubleclick.net/pagead/js/adsbygoogle.js"></script>
    <script src="https://www.google-analytics.com/analytics.js"></script>
    <img src="https://googleads.g.doubleclick.net/pagead/id" alt="">
  </body></html>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const testUrl = `http://localhost:${port}/`;

const userDataDir = mkdtempSync(join(tmpdir(), 'samrev-shield-e2e-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath,
  headless: false,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    '--headless=new',
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-sandbox',
    '--no-proxy-server',
    '--host-resolver-rules=MAP shield-test.example 127.0.0.1,MAP dez.ro 127.0.0.1,MAP www.softonic.com 127.0.0.1,MAP vlc.de 127.0.0.1,MAP 0i0i0i0.com 127.0.0.1,MAP safe-target.example 127.0.0.1,MAP hop1.example 127.0.0.1,MAP hop2.example 127.0.0.1,MAP hop3.example 127.0.0.1,MAP hop4.example 127.0.0.1,MAP adsafelink.com 127.0.0.1,MAP blockchair.com 127.0.0.1,MAP tenant.okta.com 127.0.0.1,MAP addtoany.com 127.0.0.1,MAP seamly.io 127.0.0.1,MAP www.youtube.com 127.0.0.1',
  ],
});

const consoleErrors = [];
context.on('page', (page) => {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && page.url().startsWith('chrome-extension://')) {
      consoleErrors.push(`${page.url()}: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    if (page.url().startsWith('chrome-extension://')) consoleErrors.push(`${page.url()}: ${err.message}`);
  });
});

try {
  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(serviceWorker.url()).host;
  check('extension service worker registered', Boolean(extensionId), extensionId);

  const enabled = await serviceWorker.evaluate(
    () => chrome.declarativeNetRequest.getEnabledRulesets(),
  );
  check('Balanced rulesets enabled, Max rulesets disabled by default',
    enabled.includes('core') && enabled.includes('popup')
      && enabled.includes('annoyance') && enabled.includes('params')
      && !enabled.includes('max') && !enabled.includes('popup-max')
      && !enabled.includes('annoyance-max') && !enabled.includes('params-max'),
    enabled.join(','));

  const available = await serviceWorker.evaluate(
    () => chrome.declarativeNetRequest.getAvailableStaticRuleCount(),
  );
  check('static rule budget headroom reported', available > 0, `available=${available}`);

  // Every bundled regex must be RE2-supported or Chrome would reject rules.
  const regexCheck = await serviceWorker.evaluate(async () => {
    let total = 0;
    let unsupported = 0;
    const examples = [];
    for (const file of ['rules/core.json', 'rules/max.json', 'rules/popup.json', 'rules/popup-max.json', 'rules/annoyance.json', 'rules/annoyance-max.json', 'rules/params.json', 'rules/params-max.json']) {
      const rules = await (await fetch(chrome.runtime.getURL(file))).json();
      for (const rule of rules) {
        const regex = rule.condition?.regexFilter;
        if (!regex) continue;
        total += 1;
        const result = await chrome.declarativeNetRequest.isRegexSupported({ regex });
        if (!result.isSupported) {
          unsupported += 1;
          if (examples.length < 5) examples.push({ regex: regex.slice(0, 80), reason: result.reason });
        }
      }
    }
    return { total, unsupported, examples };
  });
  check('all bundled regex rules RE2-supported', regexCheck.unsupported === 0,
    `${regexCheck.total} regex rules, ${regexCheck.unsupported} unsupported ${JSON.stringify(regexCheck.examples)}`);

  // Blocking behaviour on the test page.
  const page = await context.newPage();
  const failedRequests = [];
  const okRequests = [];
  page.on('requestfailed', (req) => failedRequests.push({ url: req.url(), error: req.failure()?.errorText ?? '' }));
  page.on('response', (res) => { if (res.ok()) okRequests.push(res.url()); });
  await page.goto(testUrl, { waitUntil: 'load' });
  await page.waitForTimeout(1500);

  const blockedByClient = failedRequests.filter((r) => r.error.includes('ERR_BLOCKED_BY_CLIENT'));
  check('ad request blocked (doubleclick gpt)',
    blockedByClient.some((r) => r.url.includes('googleads.g.doubleclick.net')),
    JSON.stringify(failedRequests));
  check('tracker request blocked (google-analytics)',
    blockedByClient.some((r) => r.url.includes('google-analytics.com')));
  check('control request allowed (localhost /control-fixture.js)',
    okRequests.some((u) => u.endsWith('/control-fixture.js')) &&
    await page.evaluate(() => window.__controlLoaded === true));

  // Matched-rules feedback for the tab.
  const matched = await serviceWorker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => (t.url ?? '').startsWith(url)) ?? tabs[tabs.length - 1];
    const { rulesMatchedInfo } = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
    return { tabId: tab.id, count: rulesMatchedInfo.length };
  }, testUrl);
  check('getMatchedRules reports blocked requests for tab', matched.count >= 2, `count=${matched.count}`);

  // Badware main-frame navigation lands on the warning page (Phase 3);
  // the malicious page itself never loads. vlc.de is mapped to the local
  // fixture server, so this is a safe test domain, never real malware.
  const badPage = await context.newPage();
  await badPage.goto(`http://vlc.de:${port}/`, { timeout: 10000 }).catch(() => {});
  await badPage.waitForTimeout(600);
  check('badware main-frame navigation lands on warning page',
    badPage.url().includes('/warning.html?target='), badPage.url().slice(0, 140));
  await badPage.close();

  // Dashboard page for messages + screenshots.
  const dash = await context.newPage();
  await dash.setViewportSize({ width: 1440, height: 1000 });
  await dash.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await dash.waitForTimeout(800);
  const dashTitle = await dash.textContent('h2');
  check('dashboard renders', dashTitle.includes('Shield Protection Overview'), dashTitle);

  const sendFromDash = (message) => dash.evaluate(
    (msg) => chrome.runtime.sendMessage(msg), message,
  );

  // Pause localhost: ad request must no longer be blocked by the client.
  const pauseRes = await sendFromDash({ type: 'pauseSite', host: 'localhost' });
  check('pauseSite message ok', pauseRes.ok === true);
  const dynamicRules = await serviceWorker.evaluate(
    () => chrome.declarativeNetRequest.getDynamicRules(),
  );
  const pauseRules = dynamicRules.filter((r) => r.priority === 10000);
  check('paused site creates 2 dynamic allow rules', pauseRules.length === 2,
    JSON.stringify(pauseRules.map((r) => r.id)));

  failedRequests.length = 0;
  await page.reload({ waitUntil: 'load' }).catch(() => {});
  await page.waitForTimeout(2500);
  check('paused site: ad request not blocked by client',
    !failedRequests.some((r) => r.url.includes('googleads.g.doubleclick.net') && r.error.includes('ERR_BLOCKED_BY_CLIENT')),
    JSON.stringify(failedRequests));

  // Unpause: blocking returns.
  const unpauseRes = await sendFromDash({ type: 'unpauseSite', host: 'localhost' });
  check('unpauseSite message ok', unpauseRes.ok === true);
  failedRequests.length = 0;
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1500);
  check('unpaused site: ad request blocked again',
    failedRequests.some((r) => r.url.includes('googleads.g.doubleclick.net') && r.error.includes('ERR_BLOCKED_BY_CLIENT')));

  // Max toggle.
  await sendFromDash({ type: 'setMode', mode: 'max' });
  const enabledMax = await serviceWorker.evaluate(
    () => chrome.declarativeNetRequest.getEnabledRulesets(),
  );
  check('Max mode enables extra rulesets',
    enabledMax.includes('core') && enabledMax.includes('max') && enabledMax.includes('popup-max')
      && enabledMax.includes('annoyance-max') && enabledMax.includes('params-max'),
    enabledMax.join(','));
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  const enabledBalanced = await serviceWorker.evaluate(
    () => chrome.declarativeNetRequest.getEnabledRulesets(),
  );
  check('Balanced mode disables extra rulesets',
    !enabledBalanced.includes('max') && !enabledBalanced.includes('popup-max')
      && !enabledBalanced.includes('annoyance-max') && !enabledBalanced.includes('params-max')
      && enabledBalanced.includes('popup') && enabledBalanced.includes('annoyance'));

  // Stats counted via onRuleMatchedDebug (unpacked only).
  await page.waitForTimeout(2500);
  const state = await sendFromDash({ type: 'getState' });
  check('local stats counted blocked requests', state.state.stats.totalBlocked >= 2,
    `total=${state.state.stats.totalBlocked} byCategory=${JSON.stringify(state.state.stats.byCategory)}`);

  // ---- Phase 2: Cosmetic Shield ----
  const cosmeticUrl = `http://shield-test.example:${port}/`;
  const cosPage = await context.newPage();
  const cosPageErrors = [];
  cosPage.on('pageerror', (err) => cosPageErrors.push(err.message));
  await cosPage.setViewportSize({ width: 1100, height: 850 });
  const isHidden = async (pg, selector) => pg.evaluate((sel) => {
    const el = document.querySelector(sel);
    return Boolean(el) && getComputedStyle(el).display === 'none';
  }, selector);
  const waitHidden = async (pg, selector, expected) => {
    await pg.waitForFunction(({ sel, exp }) => {
      const el = document.querySelector(sel);
      return Boolean(el) && (getComputedStyle(el).display === 'none') === exp;
    }, { sel: selector, exp: expected }, { timeout: 8000 });
  };

  await cosPage.goto(cosmeticUrl, { waitUntil: 'load' });
  await waitHidden(cosPage, '.ADbox', true);
  check('cosmetic generic Balanced hides ad placeholder', await isHidden(cosPage, '.ADbox'));
  check('cosmetic generic hides carousel in Balanced', await isHidden(cosPage, '#ad-carousel'));
  check('Max-only generic selector visible in Balanced', !(await isHidden(cosPage, '.ADBAR')));
  check('real content stays visible', !(await isHidden(cosPage, '.real-content')));
  const cosDataset = await cosPage.evaluate(() => ({ ...document.documentElement.dataset }));
  check('cosmetic hidden count published', Number(cosDataset.samrevHidden) >= 2,
    `hidden=${cosDataset.samrevHidden} selectors=${cosDataset.samrevSelectors} ms=${cosDataset.samrevCosmeticMs}`);

  await sendFromDash({ type: 'setMode', mode: 'max' });
  await waitHidden(cosPage, '.ADBAR', true);
  check('Max cosmetic hides extra generic selector', await isHidden(cosPage, '.ADBAR'));
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  await waitHidden(cosPage, '.ADBAR', false);
  check('Balanced restores Max-only selector visibility', !(await isHidden(cosPage, '.ADBAR')));

  // Exception: dez.ro has #@##ad-carousel, so the carousel must stay.
  const dezPage = await context.newPage();
  await dezPage.goto(`http://dez.ro:${port}/`, { waitUntil: 'load' });
  await waitHidden(dezPage, '.ADbox', true);
  check('cosmetic exception respected on dez.ro',
    !(await isHidden(dezPage, '#ad-carousel')) && await isHidden(dezPage, '.ADbox'));
  await dezPage.close();

  // Entity domain: softonic.* site-specific selector on www.softonic.com.
  const softPage = await context.newPage();
  await softPage.goto(`http://www.softonic.com:${port}/`, { waitUntil: 'load' });
  await waitHidden(softPage, '.is-premium-hide', true);
  check('entity-domain site selector hides element', await isHidden(softPage, '.is-premium-hide'));
  await softPage.close();

  // Paused site: no cosmetic hiding.
  await sendFromDash({ type: 'pauseSite', host: 'shield-test.example' });
  await cosPage.reload({ waitUntil: 'load' });
  await cosPage.waitForTimeout(900);
  check('paused site cosmetic hiding off', !(await isHidden(cosPage, '.ADbox')));
  await sendFromDash({ type: 'unpauseSite', host: 'shield-test.example' });
  await cosPage.reload({ waitUntil: 'load' });
  await waitHidden(cosPage, '.ADbox', true);
  check('unpaused site cosmetic hiding back', await isHidden(cosPage, '.ADbox'));

  await cosPage.bringToFront();
  const cosTabId = await serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id;
  });

  // Picker flow through the real popup button.
  const pickerPopup = await context.newPage();
  await pickerPopup.setViewportSize({ width: 400, height: 760 });
  await pickerPopup.goto(
    `chrome-extension://${extensionId}/popup.html?host=shield-test.example&tabId=${cosTabId}`);
  await pickerPopup.waitForTimeout(700);
  const cosmeticLine = await pickerPopup.textContent('#cosmeticLine');
  check('popup shows cosmetic hidden count', /elements hidden/.test(cosmeticLine),
    cosmeticLine.trim());
  await cosPage.bringToFront();
  const pickerBox = await cosPage.locator('.picker-target').boundingBox();
  await pickerPopup.click('#pickerBtn');
  await pickerPopup.waitForEvent('close', { timeout: 5000 }).catch(() => {});
  await cosPage.mouse.move(pickerBox.x + pickerBox.width / 2, pickerBox.y + pickerBox.height / 2);
  await cosPage.waitForTimeout(600);
  await cosPage.screenshot({ path: join(root, 'screenshots/phase2-picker-overlay.png') });
  const pickerLabel = await cosPage.evaluate(() => {
    const host = document.getElementById('samrev-shield-overlay');
    return host?.shadowRoot?.querySelector('.label')?.textContent ?? '';
  });
  check('picker hover highlight label shows', pickerLabel.includes('picker-target'), pickerLabel);
  await cosPage.mouse.click(pickerBox.x + pickerBox.width / 2, pickerBox.y + pickerBox.height / 2);
  await cosPage.waitForTimeout(500);
  const panelText = await cosPage.evaluate(() => {
    const host = document.getElementById('samrev-shield-overlay');
    return host?.shadowRoot?.querySelector('.panel')?.textContent ?? '';
  });
  check('picker confirm panel shows selector', panelText.includes('picker-target'),
    panelText.replace(/\s+/g, ' ').slice(0, 140));
  await cosPage.screenshot({ path: join(root, 'screenshots/phase2-picker-confirm.png') });
  await cosPage.getByRole('button', { name: 'Create rule' }).click();
  await cosPage.waitForTimeout(900);
  await cosPage.reload({ waitUntil: 'load' });
  await waitHidden(cosPage, '.picker-target', true);
  check('picker rule hides element after reload', await isHidden(cosPage, '.picker-target'));
  let stateNow = await sendFromDash({ type: 'getState' });
  check('picker created one custom rule',
    stateNow.state.customRules.length === 1
      && stateNow.state.customRules[0].hostname === 'shield-test.example',
    JSON.stringify(stateNow.state.customRules));

  // Zapper: session only, no rule.
  const zapPopup = await context.newPage();
  await zapPopup.setViewportSize({ width: 400, height: 760 });
  await zapPopup.goto(
    `chrome-extension://${extensionId}/popup.html?host=shield-test.example&tabId=${cosTabId}`);
  await zapPopup.waitForTimeout(700);
  await cosPage.bringToFront();
  const zapBox = await cosPage.locator('.zap-target').boundingBox();
  await zapPopup.click('#zapperBtn');
  await zapPopup.waitForEvent('close', { timeout: 5000 }).catch(() => {});
  await cosPage.mouse.move(zapBox.x + zapBox.width / 2, zapBox.y + zapBox.height / 2);
  await cosPage.waitForTimeout(400);
  await cosPage.mouse.click(zapBox.x + zapBox.width / 2, zapBox.y + zapBox.height / 2);
  await cosPage.waitForTimeout(500);
  check('zapper hides element immediately', await isHidden(cosPage, '.zap-target'));
  await cosPage.reload({ waitUntil: 'load' });
  await cosPage.waitForTimeout(900);
  check('zapper does not persist after reload', !(await isHidden(cosPage, '.zap-target')));
  stateNow = await sendFromDash({ type: 'getState' });
  check('zapper created no custom rule', stateNow.state.customRules.length === 1);

  // Dashboard custom rules: screenshot, disable, enable, edit, delete.
  await dash.bringToFront();
  await dash.reload();
  await dash.waitForTimeout(800);
  await dash.click('#dashNav button[data-section="rules"]');
  await dash.waitForTimeout(400);
  const ruleRows = await dash.$$eval('#customRulesList .rule-row', (rows) => rows.length);
  check('dashboard lists custom rule', ruleRows === 1, `rows=${ruleRows}`);
  await dash.screenshot({ path: join(root, 'screenshots/phase2-dashboard-rules-dark.png'), fullPage: true });

  await dash.getByRole('button', { name: 'Disable' }).click();
  await dash.waitForTimeout(500);
  await cosPage.reload({ waitUntil: 'load' });
  await cosPage.waitForTimeout(900);
  check('disabled custom rule stops hiding', !(await isHidden(cosPage, '.picker-target')));
  await dash.bringToFront();
  await dash.getByRole('button', { name: 'Enable' }).click();
  await dash.waitForTimeout(500);
  await cosPage.reload({ waitUntil: 'load' });
  await waitHidden(cosPage, '.picker-target', true);
  check('re-enabled custom rule hides again', await isHidden(cosPage, '.picker-target'));

  await dash.bringToFront();
  await dash.getByRole('button', { name: 'Edit' }).click();
  await dash.fill('.rule-edit-row input', '.manual-target');
  await dash.getByRole('button', { name: 'Save' }).click();
  await dash.waitForTimeout(500);
  await cosPage.reload({ waitUntil: 'load' });
  await waitHidden(cosPage, '.manual-target', true);
  check('edited custom rule applies new selector',
    await isHidden(cosPage, '.manual-target') && !(await isHidden(cosPage, '.picker-target')));

  await dash.bringToFront();
  await dash.getByRole('button', { name: 'Delete' }).click();
  await dash.waitForTimeout(500);
  await cosPage.reload({ waitUntil: 'load' });
  await cosPage.waitForTimeout(900);
  check('deleted custom rule stops hiding', !(await isHidden(cosPage, '.manual-target')));

  // Manual add through dashboard form.
  await dash.bringToFront();
  await dash.fill('#ruleHostInput', 'shield-test.example');
  await dash.fill('#ruleSelectorInput', '.manual-target');
  await dash.click('#ruleAddBtn');
  await dash.waitForTimeout(500);
  await cosPage.reload({ waitUntil: 'load' });
  await waitHidden(cosPage, '.manual-target', true);
  check('manual custom rule hides element', await isHidden(cosPage, '.manual-target'));
  await dash.bringToFront();
  await dash.getByRole('button', { name: 'Delete' }).click();
  await dash.waitForTimeout(400);

  // Export, invalid import, valid merge import.
  await dash.click('#dashNav button[data-section="settings"]');
  await dash.waitForTimeout(300);
  const [download] = await Promise.all([
    dash.waitForEvent('download', { timeout: 8000 }),
    dash.click('#exportBtn'),
  ]);
  const exportPath = await download.path();
  const exported = JSON.parse(readFileSync(exportPath, 'utf8'));
  check('export JSON shape valid',
    exported.app === 'samrev-adblock-shield' && exported.version === 1
      && Array.isArray(exported.customRules) && !('stats' in exported),
    JSON.stringify({ app: exported.app, version: exported.version }));

  await dash.setInputFiles('#importFile', {
    name: 'bad.json', mimeType: 'application/json',
    buffer: Buffer.from('{"app":"other","version":1}'),
  });
  await dash.waitForTimeout(600);
  const importError = await dash.textContent('#importMessage');
  check('invalid import rejected with error', /Import rejected/.test(importError), importError.trim());

  await dash.setInputFiles('#importFile', {
    name: 'good.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      app: 'samrev-adblock-shield', version: 1,
      exportedAt: '2026-12-29T00:00:00.000Z',
      settings: { mode: 'max', theme: 'light' },
      pausedSites: ['other.example.com'],
      customRules: [{
        id: 'imported-1', hostname: 'shield-test.example', selector: '.imported-target',
        enabled: true, createdAt: '2026-12-29T00:00:00.000Z', source: 'import',
      }],
    })),
  });
  await dash.waitForTimeout(700);
  const importOk = await dash.textContent('#importMessage');
  check('merge import succeeds', /Import complete \(merge\)/.test(importOk), importOk.trim());
  await cosPage.reload({ waitUntil: 'load' });
  await waitHidden(cosPage, '.imported-target', true);
  check('imported rule hides element', await isHidden(cosPage, '.imported-target'));
  stateNow = await sendFromDash({ type: 'getState' });
  check('merge kept current mode, unioned paused sites',
    stateNow.state.mode === 'balanced'
      && stateNow.state.pausedSites.includes('other.example.com'),
    JSON.stringify({ mode: stateNow.state.mode, paused: stateNow.state.pausedSites }));
  // Cleanup imported rule + paused site for later screenshots.
  await sendFromDash({ type: 'deleteCustomRule', id: 'imported-1' });
  await sendFromDash({ type: 'unpauseSite', host: 'other.example.com' });

  // Heavy page cost: 10,000 nodes, Balanced generic set.
  const heavyPage = await context.newPage();
  await heavyPage.goto(`http://shield-test.example:${port}/heavy`, { waitUntil: 'load' });
  await heavyPage.waitForFunction(
    () => document.documentElement.dataset.samrevHidden !== undefined,
    null, { timeout: 10000 });
  await heavyPage.waitForTimeout(600);
  const heavy = await heavyPage.evaluate(() => ({ ...document.documentElement.dataset }));
  check('heavy page cosmetic apply measured',
    Number(heavy.samrevHidden) >= 1 && Number(heavy.samrevCosmeticMs) < 1000,
    `hidden=${heavy.samrevHidden} selectors=${heavy.samrevSelectors} ms=${heavy.samrevCosmeticMs} insertMs=${heavy.samrevInsertMs} countMs=${heavy.samrevCountMs}`);
  await heavyPage.evaluate(() => {
    const div = document.createElement('div');
    div.className = 'ADbox';
    div.textContent = 'late ad';
    document.body.appendChild(div);
  });
  await heavyPage.waitForTimeout(400);
  const lateHidden = await heavyPage.evaluate(() =>
    [...document.querySelectorAll('.ADbox')]
      .every((el) => getComputedStyle(el).display === 'none'));
  check('SPA-added ad element hidden by CSS', lateHidden);
  // Max generic set on the same heavy page.
  await sendFromDash({ type: 'setMode', mode: 'max' });
  await heavyPage.reload({ waitUntil: 'load' });
  await heavyPage.waitForTimeout(700);
  const heavyMax = await heavyPage.evaluate(() => ({ ...document.documentElement.dataset }));
  check('heavy page Max cosmetic apply measured',
    Number(heavyMax.samrevSelectors) > 13000 && Number(heavyMax.samrevCosmeticMs) < 1500,
    `hidden=${heavyMax.samrevHidden} selectors=${heavyMax.samrevSelectors} ms=${heavyMax.samrevCosmeticMs} insertMs=${heavyMax.samrevInsertMs} countMs=${heavyMax.samrevCountMs}`);
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  await heavyPage.close();

  // Every shipped cosmetic selector must parse in Chromium CSS.
  const selectorValidity = await dash.evaluate(async () => {
    const data = await (await fetch(chrome.runtime.getURL('cosmetic-data.json'))).json();
    const name = (x) => (typeof x === 'string' ? x : x.s);
    const all = new Set([...data.genericBalanced, ...data.genericMaxExtra].map(name));
    for (const obj of [data.sites, data.entitySites, data.sitesMax ?? {}, data.entitySitesMax ?? {}]) {
      for (const arr of Object.values(obj)) arr.map(name).forEach((sel) => all.add(sel));
    }
    const invalid = [...all].filter((sel) => {
      try { return !CSS.supports(`selector(${sel})`); } catch { return true; }
    });
    return { total: all.size, invalid: invalid.length, examples: invalid.slice(0, 3) };
  });
  check('all shipped cosmetic selectors parse in Chromium',
    selectorValidity.invalid === 0,
    `${selectorValidity.total} selectors, ${selectorValidity.invalid} invalid`);
  check('no page errors from content script', cosPageErrors.length === 0, cosPageErrors.join(' | '));


  // ---- Phase 3: Malicious, popup and redirect protection ----
  await sendFromDash({ type: 'setTheme', theme: 'dark' });
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  const phase3Info = await sendFromDash({ type: 'getPhase3Info' });
  check('warning redirect rules installed as dynamic rules',
    phase3Info.warningRules.ruleCount > 400 && phase3Info.warningRules.domainCount > 3000,
    JSON.stringify(phase3Info.warningRules));

  let safePage = await context.newPage();
  await safePage.setViewportSize({ width: 1100, height: 850 });
  await safePage.goto(`http://shield-test.example:${port}/safe`, { waitUntil: 'load' });
  await safePage.waitForTimeout(600);

  // Warning page: badware fixture domain, go-back, two-step proceed.
  await safePage.goto(`http://vlc.de:${port}/download?x=1`).catch(() => {});
  await safePage.waitForTimeout(700);
  check('warning page shows domain, category and source',
    safePage.url().includes('/warning.html')
      && (await safePage.textContent('#metaDomain')) === 'vlc.de'
      && (await safePage.textContent('#metaCategory')).length > 2
      && (await safePage.textContent('#metaSource')).length > 2,
    `${safePage.url().slice(0, 110)} cat=${await safePage.textContent('#metaCategory')} src=${await safePage.textContent('#metaSource')}`);
  await safePage.screenshot({ path: join(root, 'screenshots/phase3-warning-dark.png') });
  await safePage.click('#goBackBtn');
  await safePage.waitForTimeout(700);
  check('go back safely returns to last safe page, no loop',
    safePage.url().includes('/safe') && await safePage.locator('#safe').count() === 1,
    safePage.url());

  await safePage.goto(`http://vlc.de:${port}/download?x=1`).catch(() => {});
  await safePage.waitForTimeout(700);
  await safePage.click('#proceedStep1Btn');
  await safePage.waitForTimeout(300);
  const continueDisabled = await safePage.evaluate(
    () => document.getElementById('proceedStep2Btn').disabled);
  check('proceed requires explicit risk confirmation (step 2 disabled first)',
    continueDisabled === true && safePage.url().includes('/warning.html'));
  await safePage.check('#riskCheck');
  await safePage.click('#proceedStep2Btn');
  await safePage.waitForTimeout(900);
  check('session allow lets the confirmed site load',
    safePage.url().startsWith(`http://vlc.de:${port}/download`), safePage.url());

  // Session allow visible + removable in dashboard Sites; warning returns.
  await dash.bringToFront();
  await dash.reload();
  await dash.waitForTimeout(800);
  await dash.click('#dashNav button[data-section="sites"]');
  await dash.waitForTimeout(400);
  const sessionAllowText = await dash.textContent('#sessionAllowsList');
  check('session allow visible in dashboard Sites', sessionAllowText.includes('vlc.de'),
    sessionAllowText.replace(/\s+/g, ' ').slice(0, 120));
  await dash.screenshot({ path: join(root, 'screenshots/phase3-dashboard-sites-dark.png'), fullPage: true });
  await dash.getByRole('button', { name: 'Remove allow' }).click();
  await dash.waitForTimeout(500);
  await safePage.goto(`http://vlc.de:${port}/`).catch(() => {});
  await safePage.waitForTimeout(700);
  check('warning returns after session allow removed',
    safePage.url().includes('/warning.html'), safePage.url().slice(0, 110));

  // Tamper cases: invalid target and unflagged proceed are refused.
  await safePage.goto(`chrome-extension://${extensionId}/warning.html?target=${encodeURIComponent('javascript:alert(1)')}`);
  await safePage.waitForTimeout(500);
  check('tampered warning target rejected, no proceed offered',
    await safePage.evaluate(() => document.getElementById('proceedStep1Btn').hidden)
      && (await safePage.textContent('#warnTitle')).includes('Blocked'));
  const tamperProceed = await safePage.evaluate(() => chrome.runtime.sendMessage({
    type: 'proceedWarning', target: 'http://safe-target.example/',
  }));
  check('worker refuses session allow for unflagged domain', tamperProceed.ok === false,
    JSON.stringify(tamperProceed));

  // Paused site: warning does not fire for a paused malicious host.
  await sendFromDash({ type: 'pauseSite', host: 'vlc.de' });
  await safePage.goto(`http://vlc.de:${port}/`).catch(() => {});
  await safePage.waitForTimeout(700);
  check('paused malicious host loads without warning (user choice)',
    safePage.url().startsWith(`http://vlc.de:${port}/`), safePage.url());
  await sendFromDash({ type: 'unpauseSite', host: 'vlc.de' });

  // Popup guard: listed popup destination blocked, safe _blank works.
  await safePage.close();
  safePage = await context.newPage();
  await safePage.setViewportSize({ width: 1100, height: 850 });
  await safePage.goto(`http://shield-test.example:${port}/safe`, { waitUntil: 'load' });
  await safePage.bringToFront();
  await safePage.waitForTimeout(500);
  const blankBox = await safePage.locator('#blankSafe').boundingBox();
  const [safeBlank] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    safePage.mouse.click(blankBox.x + blankBox.width / 2, blankBox.y + blankBox.height / 2),
  ]);
  await safeBlank.waitForLoadState('load').catch(() => {});
  await safeBlank.waitForTimeout(500);
  check('normal target=_blank link works',
    safeBlank.url().includes('/landing'), safeBlank.url());
  await safeBlank.close();

  const [popupBlank] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    safePage.click('#blankPopup'),
  ]);
  await popupBlank.waitForTimeout(1200);
  check('listed popup destination blocked in new tab',
    !popupBlank.url().startsWith('http://0i0i0i0.com')
      || popupBlank.url().includes('chrome-error'),
    popupBlank.url());
  await popupBlank.close().catch(() => {});

  // Generic popup pattern: passes Balanced, blocked in Max.
  await safePage.bringToFront();
  const [genericBalanced] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    safePage.click('#openGeneric'),
  ]);
  await genericBalanced.waitForTimeout(800);
  check('generic popup pattern allowed in Balanced',
    genericBalanced.url().includes('/popunder/'), genericBalanced.url());
  await genericBalanced.close();
  await sendFromDash({ type: 'setMode', mode: 'max' });
  await safePage.bringToFront();
  const [genericMax] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    safePage.click('#openGeneric'),
  ]);
  await genericMax.waitForTimeout(1200);
  check('generic popup pattern blocked in Max',
    !genericMax.url().includes('/popunder/') || genericMax.url().includes('chrome-error'),
    genericMax.url());
  await genericMax.close().catch(() => {});
  await sendFromDash({ type: 'setMode', mode: 'balanced' });

  // Download fixture passes.
  await safePage.bringToFront();
  const [fixtureDownload] = await Promise.all([
    safePage.waitForEvent('download', { timeout: 8000 }),
    safePage.click('#downloadLink'),
  ]);
  check('legitimate download works',
    fixtureDownload.suggestedFilename() === 'shield-test.txt',
    fixtureDownload.suggestedFilename());

  // Normal redirect (user click, one JS hop) passes.
  await safePage.click('#normalRedirect');
  await safePage.waitForTimeout(1500);
  check('normal clicked redirect passes',
    safePage.url().includes('/landing'), safePage.url());

  // Abusive rapid cross-origin chain stopped on the warning page.
  await safePage.goto(`http://shield-test.example:${port}/safe`, { waitUntil: 'load' });
  await safePage.bringToFront();
  await safePage.waitForTimeout(500);
  await safePage.click('#chainStart').catch(() => {});
  await safePage.waitForTimeout(4000);
  check('rapid redirect chain stopped on warning page',
    safePage.url().includes('/warning.html') && safePage.url().includes('reason=redirect'),
    safePage.url().slice(0, 140));
  await safePage.screenshot({ path: join(root, 'screenshots/phase3-warning-redirect-dark.png') });

  // Meta-refresh to malicious host removed; same-site meta refresh works.
  await safePage.goto(`http://shield-test.example:${port}/meta-bad`, { waitUntil: 'load' });
  await safePage.waitForTimeout(3200);
  check('meta-refresh to malicious host blocked, page stays',
    safePage.url().includes('/meta-bad'), safePage.url());
  await safePage.goto(`http://shield-test.example:${port}/meta-ok`, { waitUntil: 'load' });
  await safePage.waitForTimeout(2200);
  check('same-site meta refresh still works',
    safePage.url().includes('/landing'), safePage.url());

  // Stats: malicious + popups + redirects counted locally.
  const statsState = await sendFromDash({ type: 'getState' });
  check('phase 3 stats counted (malicious, popups, redirects)',
    (statsState.state.stats.byCategory.malicious ?? 0) >= 1
      && (statsState.state.stats.byCategory.redirects ?? 0) >= 1,
    JSON.stringify(statsState.state.stats.byCategory));


  // ---- Phase 4: Privacy and annoyance Max Shield ----
  await sendFromDash({ type: 'setTheme', theme: 'dark' });
  await sendFromDash({ type: 'setMode', mode: 'balanced' });

  const corpusPage = await context.newPage();
  await corpusPage.setViewportSize({ width: 1100, height: 900 });
  const corpusFailed = [];
  corpusPage.on('requestfailed', (req) => corpusFailed.push(
    { url: req.url(), error: req.failure()?.errorText ?? '' }));
  const measureCorpus = async () => {
    await corpusPage.waitForTimeout(1200);
    return corpusPage.evaluate(() => {
      const hidden = {};
      for (const el of document.querySelectorAll('[data-corpus]')) {
        hidden[el.dataset.corpus] = getComputedStyle(el).display === 'none';
      }
      return {
        hidden,
        hiddenTotal: Object.values(hidden).filter(Boolean).length,
        controlLoaded: window.__controlLoaded === true,
        loginVisible: getComputedStyle(document.getElementById('loginForm')).display !== 'none',
        dataset: { ...document.documentElement.dataset },
      };
    });
  };
  const blockedUrls = () => [...new Set(corpusFailed
    .filter((r) => r.error.includes('ERR_BLOCKED_BY_CLIENT'))
    .map((r) => new URL(r.url).hostname))].sort();

  corpusFailed.length = 0;
  await corpusPage.goto(`http://shield-test.example:${port}/corpus`, { waitUntil: 'load' });
  const corpusBalanced = await measureCorpus();
  const blockedBalanced = blockedUrls();
  check('corpus Balanced hides ad + cookie + newsletter',
    corpusBalanced.hidden['ad-balanced'] && corpusBalanced.hidden.cookie
      && corpusBalanced.hidden['newsletter-balanced'],
    JSON.stringify(corpusBalanced.hidden));
  check('corpus Balanced keeps Max-only elements visible',
    !corpusBalanced.hidden['ad-max'] && !corpusBalanced.hidden['newsletter-max']
      && !corpusBalanced.hidden['social-share'] && !corpusBalanced.hidden['social-addthis']);
  check('corpus Balanced blocks ad/tracker/annoyance hosts, not Max pattern',
    blockedBalanced.includes('googleads.g.doubleclick.net')
      && blockedBalanced.includes('www.google-analytics.com')
      && blockedBalanced.includes('addtoany.com')
      && !blockedBalanced.includes('seamly.io'),
    blockedBalanced.join(','));
  check('corpus controls work in Balanced',
    !corpusBalanced.hidden['control-article'] && corpusBalanced.controlLoaded
      && corpusBalanced.loginVisible);
  await corpusPage.screenshot({ path: join(root, 'screenshots/phase4-corpus-balanced.png'), fullPage: true });

  corpusFailed.length = 0;
  await sendFromDash({ type: 'setMode', mode: 'max' });
  await corpusPage.reload({ waitUntil: 'load' });
  const corpusMax = await measureCorpus();
  const blockedMax = blockedUrls();
  check('corpus Max hides social + newsletter overlay + Max ad too',
    corpusMax.hidden['ad-max'] && corpusMax.hidden['newsletter-max']
      && corpusMax.hidden['social-share'] && corpusMax.hidden['social-addthis'],
    JSON.stringify(corpusMax.hidden));
  check('corpus Max blocks annoyance pattern host too',
    blockedMax.includes('seamly.io') && blockedMax.includes('addtoany.com'),
    blockedMax.join(','));
  check('corpus Max clearly stronger than Balanced (hidden + blocked hosts)',
    corpusMax.hiddenTotal > corpusBalanced.hiddenTotal
      && blockedMax.length > blockedBalanced.length,
    `hidden balanced=${corpusBalanced.hiddenTotal} max=${corpusMax.hiddenTotal}; `
      + `blockedHosts balanced=${blockedBalanced.length} max=${blockedMax.length}`);
  check('corpus controls work in Max',
    !corpusMax.hidden['control-article'] && corpusMax.controlLoaded && corpusMax.loginVisible,
    JSON.stringify({ controlLoaded: corpusMax.controlLoaded, loginVisible: corpusMax.loginVisible, failed: corpusFailed }));
  await corpusPage.screenshot({ path: join(root, 'screenshots/phase4-corpus-max.png'), fullPage: true });
  await sendFromDash({ type: 'setMode', mode: 'balanced' });

  // Paused restores the corpus.
  await sendFromDash({ type: 'pauseSite', host: 'shield-test.example' });
  await corpusPage.reload({ waitUntil: 'load' });
  const corpusPaused = await measureCorpus();
  check('corpus Paused restores every element',
    corpusPaused.hiddenTotal === 0 && corpusPaused.controlLoaded,
    JSON.stringify(corpusPaused.hidden));
  await sendFromDash({ type: 'unpauseSite', host: 'shield-test.example' });

  // Tracking parameters: Balanced set stripped, functional params kept.
  await corpusPage.goto(
    `http://shield-test.example:${port}/corpus?utm_source=news&fbclid=abc123&page=2&code=oauthcode&state=xyz&amount=50`,
    { waitUntil: 'load' });
  await corpusPage.waitForTimeout(600);
  const strippedUrl = new URL(corpusPage.url());
  check('tracking params stripped in Balanced, SSO/payment params kept',
    !strippedUrl.searchParams.has('utm_source') && !strippedUrl.searchParams.has('fbclid')
      && strippedUrl.searchParams.get('page') === '2'
      && strippedUrl.searchParams.get('code') === 'oauthcode'
      && strippedUrl.searchParams.get('state') === 'xyz'
      && strippedUrl.searchParams.get('amount') === '50',
    corpusPage.url());
  // Max-only parameter needs global Max.
  await corpusPage.goto(
    `http://shield-test.example:${port}/corpus?ttclid=xyz&page=3`, { waitUntil: 'load' });
  await corpusPage.waitForTimeout(500);
  check('Max-only tracking param kept in Balanced',
    new URL(corpusPage.url()).searchParams.has('ttclid'), corpusPage.url());
  await sendFromDash({ type: 'setMode', mode: 'max' });
  await corpusPage.goto(
    `http://shield-test.example:${port}/corpus?ttclid=xyz&page=3`, { waitUntil: 'load' });
  await corpusPage.waitForTimeout(500);
  check('Max-only tracking param stripped in Max, page kept',
    !new URL(corpusPage.url()).searchParams.has('ttclid')
      && new URL(corpusPage.url()).searchParams.get('page') === '3',
    corpusPage.url());
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  // Auth host excluded entirely: even utm stays, so SSO flows are untouched.
  await corpusPage.goto(
    `http://tenant.okta.com:${port}/corpus?utm_source=x&code=oauthcode`,
    { waitUntil: 'load' });
  await corpusPage.waitForTimeout(500);
  check('auth host excluded from parameter removal',
    new URL(corpusPage.url()).searchParams.get('utm_source') === 'x'
      && new URL(corpusPage.url()).searchParams.get('code') === 'oauthcode',
    corpusPage.url());

  // Scriptlets on a real list domain (mapped locally): Balanced set,
  // Max anti-adblock hooks, Paused none.
  const scriptletPage = await context.newPage();
  await scriptletPage.goto(`http://adsafelink.com:${port}/scriptlet`, { waitUntil: 'load' });
  await scriptletPage.waitForTimeout(1200);
  const probeBalanced = await scriptletPage.evaluate(() => window.__probe());
  const scriptletsBalanced = await scriptletPage.evaluate(
    () => document.documentElement.dataset.samrevScriptlets);
  check('scriptlet Balanced: set(blurred,false) applied, Max hooks absent',
    probeBalanced.blurred === false && probeBalanced.aoprThrew === false
      && Number(scriptletsBalanced) >= 1,
    JSON.stringify({ probeBalanced, scriptletsBalanced }));
  await sendFromDash({ type: 'setMode', mode: 'max', host: 'adsafelink.com' });
  await scriptletPage.reload({ waitUntil: 'load' });
  await scriptletPage.waitForTimeout(1200);
  const probeMax = await scriptletPage.evaluate(() => window.__probe());
  const scriptletsMax = await scriptletPage.evaluate(
    () => document.documentElement.dataset.samrevScriptlets);
  check('scriptlet Max (per-site): aopr throws, nowoif dummies window.open',
    probeMax.aoprThrew === true && probeMax.openDummy === true
      && Number(scriptletsMax) > Number(scriptletsBalanced),
    JSON.stringify({ probeMax, scriptletsMax }));
  await sendFromDash({ type: 'clearSiteMode', host: 'adsafelink.com' });
  await sendFromDash({ type: 'pauseSite', host: 'adsafelink.com' });
  await scriptletPage.reload({ waitUntil: 'load' });
  await scriptletPage.waitForTimeout(1000);
  const probePaused = await scriptletPage.evaluate(() => window.__probe());
  check('scriptlets do not run on Paused site',
    probePaused.blurred === undefined && probePaused.aoprThrew === false,
    JSON.stringify(probePaused));
  await sendFromDash({ type: 'unpauseSite', host: 'adsafelink.com' });
  await scriptletPage.close();

  // Procedural :has-text on a real list domain.
  const procPage = await context.newPage();
  await procPage.goto(`http://blockchair.com:${port}/procedural`, { waitUntil: 'load' });
  await procPage.waitForTimeout(1200);
  check('procedural has-text hides Sponsored, keeps real headline',
    await isHidden(procPage, '#procSponsored') && !(await isHidden(procPage, '#procReal')));
  const procDataset = await procPage.evaluate(() => ({ ...document.documentElement.dataset }));
  check('procedural hidden count published',
    Number(procDataset.samrevProceduralHidden) >= 1,
    `proceduralHidden=${procDataset.samrevProceduralHidden} ms=${procDataset.samrevProceduralMs}`);
  await procPage.close();

  // Per-site Max: applies only to that site under a Balanced global.
  const siteMaxRes = await sendFromDash(
    { type: 'setMode', mode: 'max', host: 'shield-test.example' });
  check('per-site Max installs scoped dynamic network rules',
    siteMaxRes.ok && siteMaxRes.siteMax.ruleCount > 4000
      && siteMaxRes.siteMax.hosts.includes('shield-test.example'),
    JSON.stringify(siteMaxRes.siteMax));
  await corpusPage.goto(`http://shield-test.example:${port}/corpus`, { waitUntil: 'load' });
  const corpusSiteMax = await measureCorpus();
  check('per-site Max hides Max elements on that site',
    corpusSiteMax.hidden['ad-max'] && corpusSiteMax.hidden['social-share'],
    JSON.stringify(corpusSiteMax.hidden));
  const otherPage = await context.newPage();
  await otherPage.goto(`http://safe-target.example:${port}/corpus`, { waitUntil: 'load' });
  await otherPage.waitForTimeout(1200);
  check('per-site Max does not leak to other sites',
    !(await isHidden(otherPage, '.ADBAR')) && await isHidden(otherPage, '.ADbox'));
  await otherPage.close();
  await sendFromDash({ type: 'clearSiteMode', host: 'shield-test.example' });
  await corpusPage.reload({ waitUntil: 'load' });
  await corpusPage.waitForTimeout(1200);
  check('clearing per-site Max restores Balanced on that site',
    !(await isHidden(corpusPage, '.ADBAR')) && await isHidden(corpusPage, '.ADbox'));
  await corpusPage.close();

  // Popup switch sets per-site mode; energy ring follows effective mode.
  await cosPage.bringToFront();
  await cosPage.reload({ waitUntil: 'load' }).catch(() => {});
  await cosPage.waitForTimeout(1000);
  const phase4TabId = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((t) => (t.url ?? '').includes('shield-test.example'))?.id;
  });
  const phase4Popup = await context.newPage();
  await phase4Popup.setViewportSize({ width: 400, height: 700 });
  await phase4Popup.goto(
    `chrome-extension://${extensionId}/popup.html?host=shield-test.example&tabId=${phase4TabId}`);
  await phase4Popup.waitForTimeout(1500);
  const ringBalanced = await phase4Popup.evaluate(
    () => document.getElementById('shieldRing').className);
  check('energy ring present in Balanced', ringBalanced.includes('shield-ring')
    && !ringBalanced.includes('max') && !ringBalanced.includes('paused'), ringBalanced);
  await phase4Popup.click('#modes button[data-mode="max"]');
  await phase4Popup.waitForTimeout(1500);
  const popupSiteState = await sendFromDash({ type: 'getState' });
  const ringMax = await phase4Popup.evaluate(
    () => document.getElementById('shieldRing').className);
  const popupMaxStatus = await phase4Popup.textContent('#statusText');
  check('popup Max switch sets per-site mode only, ring turns Max',
    popupSiteState.state.siteModes['shield-test.example'] === 'max'
      && popupSiteState.state.mode === 'balanced'
      && ringMax.includes('max') && popupMaxStatus === 'Max Shield',
    JSON.stringify({ siteModes: popupSiteState.state.siteModes, ringMax, popupMaxStatus }));
  await phase4Popup.screenshot({ path: join(root, 'screenshots/phase4-popup-dark.png'), fullPage: true });
  await phase4Popup.click('#modes button[data-mode="balanced"]');
  await phase4Popup.waitForTimeout(1200);

  // Dashboard Sites shows the per-site mode; Lists shows CC BY lists.
  await dash.bringToFront();
  await dash.reload();
  await dash.waitForTimeout(800);
  await dash.click('#dashNav button[data-section="sites"]');
  await dash.waitForTimeout(400);
  const siteModesText = await dash.textContent('#siteModesList');
  check('dashboard Sites shows per-site mode',
    siteModesText.includes('shield-test.example') && siteModesText.includes('Balanced'),
    siteModesText.replace(/\s+/g, ' ').slice(0, 140));
  await dash.screenshot({ path: join(root, 'screenshots/phase4-dashboard-sites-dark.png'), fullPage: true });
  await dash.click('#dashNav button[data-section="lists"]');
  await dash.waitForTimeout(400);
  const listsText = await dash.textContent('#listsBody');
  check('dashboard Lists shows annoyance lists with CC BY 3.0',
    listsText.includes('Fanboy Annoyance') && listsText.includes('Fanboy Social')
      && listsText.includes('EasyList Cookie') && listsText.includes('CC BY 3.0'));
  await dash.screenshot({ path: join(root, 'screenshots/phase4-dashboard-lists-dark.png'), fullPage: true });
  await dash.click('#dashNav button[data-section="overview"]');
  await dash.waitForTimeout(400);
  await dash.screenshot({ path: join(root, 'screenshots/phase4-dashboard-dark.png'), fullPage: true });
  await sendFromDash({ type: 'clearSiteMode', host: 'shield-test.example' });

  // Popup light theme + ring still present.
  await sendFromDash({ type: 'setTheme', theme: 'light' });
  await phase4Popup.reload();
  await phase4Popup.waitForTimeout(1000);
  const ringLight = await phase4Popup.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    ring: document.getElementById('shieldRing').className,
  }));
  check('popup light theme with energy ring present',
    ringLight.theme === 'light' && ringLight.ring.includes('shield-ring'),
    JSON.stringify(ringLight));
  await phase4Popup.screenshot({ path: join(root, 'screenshots/phase4-popup-light.png'), fullPage: true });
  await phase4Popup.close();
  await sendFromDash({ type: 'setTheme', theme: 'dark' });

  // Warning page light theme screenshot.
  await sendFromDash({ type: 'setTheme', theme: 'light' });
  await safePage.goto(`http://vlc.de:${port}/`).catch(() => {});
  await safePage.waitForTimeout(700);
  const warnTheme = await safePage.evaluate(() => document.documentElement.dataset.theme);
  check('warning page follows saved light theme', warnTheme === 'light');
  await safePage.screenshot({ path: join(root, 'screenshots/phase3-warning-light.png') });
  await safePage.close();

  // Popup screenshots dark + light. Normalize mode state first: the
  // Phase 4 popup clicks are async and can race this section.
  await sendFromDash({ type: 'clearSiteMode', host: 'shield-test.example' });
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  await cosPage.bringToFront();
  await cosPage.reload({ waitUntil: 'load' }).catch(() => {});
  await cosPage.waitForTimeout(1500);
  const freshCosTabId = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((t) => (t.url ?? '').includes('shield-test.example'))?.id;
  });
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 400, height: 700 });
  await sendFromDash({ type: 'setTheme', theme: 'dark' });
  await popup.goto(`chrome-extension://${extensionId}/popup.html?host=shield-test.example&tabId=${freshCosTabId}`);
  await popup.waitForTimeout(3000);
  const popupStatus = await popup.textContent('#statusText');
  const popupCount = await popup.textContent('#blockedCount');
  check('popup renders Protected with count', popupStatus === 'Protected' && Number(popupCount) >= 2,
    `status=${popupStatus} count=${popupCount}`);
  await popup.screenshot({ path: join(root, 'screenshots/phase2-popup-dark.png'), fullPage: true });
  await popup.screenshot({ path: join(root, 'screenshots/phase3-popup-dark.png'), fullPage: true });

  await sendFromDash({ type: 'setTheme', theme: 'light' });
  await popup.reload();
  await popup.waitForTimeout(700);
  const popupTheme = await popup.evaluate(() => document.documentElement.dataset.theme);
  check('popup light theme applies', popupTheme === 'light');
  await popup.screenshot({ path: join(root, 'screenshots/phase2-popup-light.png'), fullPage: true });

  // Dashboard screenshots light + dark.
  await dash.reload();
  await dash.waitForTimeout(800);
  const dashTheme = await dash.evaluate(() => document.documentElement.dataset.theme);
  check('dashboard light theme applies', dashTheme === 'light');
  await dash.screenshot({ path: join(root, 'screenshots/phase2-dashboard-light.png'), fullPage: true });

  await dash.click('#dashNav button[data-section="rules"]');
  await dash.waitForTimeout(300);
  await dash.screenshot({ path: join(root, 'screenshots/phase2-dashboard-rules-light.png'), fullPage: true });

  await sendFromDash({ type: 'setTheme', theme: 'dark' });
  await dash.reload();
  await dash.waitForTimeout(800);
  await dash.screenshot({ path: join(root, 'screenshots/phase2-dashboard-dark.png'), fullPage: true });
  await dash.screenshot({ path: join(root, 'screenshots/phase3-dashboard-dark.png'), fullPage: true });

  // Lists + Sites + Settings sections render.
  await dash.click('#dashNav button[data-section="lists"]');
  await dash.waitForTimeout(300);
  const listRows = await dash.$$eval('#listsBody tr', (rows) => rows.length);
  check('dashboard lists table has 12 lists', listRows === 12, `rows=${listRows}`);
  await dash.screenshot({ path: join(root, 'screenshots/phase2-dashboard-lists-dark.png'), fullPage: true });

  await dash.click('#dashNav button[data-section="settings"]');
  await dash.waitForTimeout(300);
  await dash.screenshot({ path: join(root, 'screenshots/phase2-dashboard-settings-dark.png'), fullPage: true });

  // ---- Phase 5: YouTube Shield module fixture ----
  await sendFromDash({ type: 'setTheme', theme: 'dark' });
  await sendFromDash({ type: 'setMode', mode: 'balanced' });
  const ytPage = await context.newPage();
  await ytPage.setViewportSize({ width: 1100, height: 760 });
  // youtube.com is HSTS-preloaded, so the fixture is served by route
  // interception instead of the local HTTP server. Content scripts,
  // MAIN-world hooks and fetch/XHR all behave as on the real origin.
  await ytPage.route('**://www.youtube.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/youtubei/v1/player')) {
      if (url.searchParams.get('malformed') === '1') {
        await route.fulfill({ contentType: 'application/json', body: '{"adPlacements": [broken json' });
        return;
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
        playabilityStatus: { status: 'OK' },
        videoDetails: { videoId: 'fixture1', title: 'Fixture video', isLive: false },
        streamingData: { formats: [{ itag: 18 }] },
        adPlacements: [{ adPlacementRenderer: {} }],
        playerAds: [{ x: 1 }],
        adSlots: [{ adSlotRenderer: {} }],
      }) });
      return;
    }
    if (url.pathname.startsWith('/youtubei/v1/next')) {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ contents: [
        { videoRenderer: { videoId: 'keep1' } },
        { adSlotRenderer: { ad: true } },
        { videoRenderer: { videoId: 'keep2' } },
      ] }) });
      return;
    }
    const fixture = await fetch(`http://127.0.0.1:${port}/watch`).then((r) => r.text());
    await route.fulfill({ contentType: 'text/html', body: fixture });
  });
  await ytPage.goto('https://www.youtube.com/watch?v=fixture1', { waitUntil: 'load' });
  await ytPage.waitForTimeout(1200);
  const ytProbe = await ytPage.evaluate(() => window.__ytProbe());
  check('youtube fetch player response pruned, video fields intact',
    ytProbe.fetchAds.length === 0 && ytProbe.fetchTitle === 'Fixture video',
    JSON.stringify(ytProbe));
  check('youtube next response drops in-feed ad slots, keeps videos',
    ytProbe.nextAdSlots === 0 && ytProbe.nextIds.join(',') === 'keep1,keep2');
  check('youtube XHR and JSON.parse paths pruned',
    ytProbe.xhrAds.length === 0 && ytProbe.jsonParseAds.length === 0);
  check('youtube inline ytInitialPlayerResponse pruned at read',
    ytProbe.inlineAds.length === 0 && ytProbe.inlineTitle === 'Inline fixture');
  check('youtube malformed JSON fails open untouched', ytProbe.malformedUntouched === true);
  check('youtube module enabled with prune counters',
    ytProbe.stats?.enabled === true && ytProbe.stats.prunedResponses >= 3,
    JSON.stringify(ytProbe.stats));
  const ytCosmetic = await ytPage.evaluate(() => {
    const hidden = (sel) => {
      const el = document.querySelector(sel);
      return !el || getComputedStyle(el).display === 'none';
    };
    return {
      playerAds: hidden('#player-ads'),
      inFeed: hidden('ytd-ad-slot-renderer'),
      enforcement: hidden('ytd-enforcement-message-view-model'),
      upsellVisibleBalanced: !hidden('ytd-mealbar-promo-renderer'),
      control: !hidden('#ytControl'),
    };
  });
  check('youtube cosmetic hides ad slots and enforcement, keeps control',
    ytCosmetic.playerAds && ytCosmetic.inFeed && ytCosmetic.enforcement && ytCosmetic.control,
    JSON.stringify(ytCosmetic));
  check('youtube premium upsell stays in Balanced (Max-only annoyance)',
    ytCosmetic.upsellVisibleBalanced === true);
  await ytPage.screenshot({ path: join(root, 'screenshots/phase5-youtube-fixture.png') });

  // SPA second video: another player fetch stays pruned.
  const ytSecond = await ytPage.evaluate(async () => {
    const res = await fetch('/youtubei/v1/player', { method: 'POST', body: '{"videoId":"second"}' });
    const json = await res.json();
    return { ads: 'adPlacements' in json, title: json.videoDetails?.title };
  });
  check('youtube SPA second video response pruned',
    ytSecond.ads === false && ytSecond.title === 'Fixture video');

  // Max hides the Premium upsell; Paused disables the whole module.
  await sendFromDash({ type: 'setMode', mode: 'max', host: 'www.youtube.com' });
  await ytPage.reload({ waitUntil: 'load' });
  await ytPage.waitForTimeout(1000);
  check('youtube Max hides premium upsell',
    await ytPage.evaluate(() =>
      getComputedStyle(document.querySelector('ytd-mealbar-promo-renderer')).display === 'none'));
  await sendFromDash({ type: 'clearSiteMode', host: 'www.youtube.com' });
  await sendFromDash({ type: 'pauseSite', host: 'www.youtube.com' });
  await ytPage.reload({ waitUntil: 'load' });
  await ytPage.waitForTimeout(1000);
  const ytPaused = await ytPage.evaluate(async () => {
    const res = await fetch('/youtubei/v1/player', { method: 'POST', body: '{}' });
    const json = await res.json();
    return {
      adsPresent: 'adPlacements' in json,
      enabled: window.__samrevYouTube?.stats().enabled,
      enforcementVisible: getComputedStyle(
        document.querySelector('ytd-enforcement-message-view-model')).display !== 'none',
    };
  });
  check('youtube Paused disables pruning and cosmetic hiding',
    ytPaused.adsPresent === true && ytPaused.enabled === false && ytPaused.enforcementVisible,
    JSON.stringify(ytPaused));
  await sendFromDash({ type: 'unpauseSite', host: 'www.youtube.com' });
  await ytPage.close();

  // ---- Phase 5: welcome onboarding ----
  const welcome = await context.newPage();
  await welcome.setViewportSize({ width: 1100, height: 900 });
  await welcome.goto(`chrome-extension://${extensionId}/welcome.html`);
  await welcome.waitForTimeout(600);
  const welcomeText = await welcome.textContent('body');
  check('welcome page explains modes, paused and privacy',
    welcomeText.includes('Balanced') && welcomeText.includes('Max Shield')
      && welcomeText.includes('Paused') && welcomeText.includes('no telemetry'));
  await welcome.screenshot({ path: join(root, 'screenshots/phase5-welcome-dark.png'), fullPage: true });
  await sendFromDash({ type: 'setTheme', theme: 'light' });
  await welcome.reload();
  await welcome.waitForTimeout(500);
  check('welcome light theme applies',
    await welcome.evaluate(() => document.documentElement.dataset.theme) === 'light');
  await welcome.screenshot({ path: join(root, 'screenshots/phase5-welcome-light.png'), fullPage: true });
  await sendFromDash({ type: 'setTheme', theme: 'dark' });
  const welcomeClosed = welcome.waitForEvent('close', { timeout: 5000 }).catch(() => null);
  await welcome.click('#closeBtn');
  await welcomeClosed;
  const onboardingState = await sendFromDash({ type: 'getState' });
  check('welcome Start browsing marks onboarding seen',
    onboardingState.state.onboardingSeen === true);

  // ---- Phase 5: dashboard Protection + every screen dark/light ----
  await dash.bringToFront();
  await dash.setViewportSize({ width: 1280, height: 900 });
  await dash.reload();
  await dash.waitForTimeout(800);
  await dash.click('#dashNav button[data-section="protection"]');
  await dash.waitForTimeout(600);
  const protectionCards = await dash.$$eval('.protection-card', (els) => els.length);
  const protectionText = await dash.textContent('#protectionGrid');
  check('dashboard Protection shows 9 layer cards incl YouTube',
    protectionCards === 9 && protectionText.includes('YouTube Shield')
      && protectionText.includes('Network Shield'), `cards=${protectionCards}`);
  await dash.screenshot({ path: join(root, 'screenshots/phase5-dashboard-protection-dark.png'), fullPage: true });
  for (const section of ['overview', 'lists', 'sites', 'rules', 'settings']) {
    await dash.click(`#dashNav button[data-section="${section}"]`);
    await dash.waitForTimeout(350);
    await dash.screenshot({
      path: join(root, `screenshots/phase5-dashboard-${section}-dark.png`), fullPage: true,
    });
  }
  const settingsText = await dash.textContent('#section-settings');
  check('settings shows YouTube status, welcome and reset',
    settingsText.includes('YouTube Shield') && settingsText.includes('Welcome guide')
      && settingsText.includes('Reset everything'));
  await sendFromDash({ type: 'setTheme', theme: 'light' });
  await dash.reload();
  await dash.waitForTimeout(800);
  for (const section of ['overview', 'protection', 'lists', 'sites', 'rules', 'settings']) {
    await dash.click(`#dashNav button[data-section="${section}"]`);
    await dash.waitForTimeout(350);
    await dash.screenshot({
      path: join(root, `screenshots/phase5-dashboard-${section}-light.png`), fullPage: true,
    });
  }
  await sendFromDash({ type: 'setTheme', theme: 'dark' });

  // ---- Phase 5: popup speed, layout shift, screenshots ----
  const popup5 = await context.newPage();
  await popup5.setViewportSize({ width: 400, height: 760 });
  await popup5.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const popupStarted = Date.now();
  await popup5.goto(`chrome-extension://${extensionId}/popup.html?host=shield-test.example&tabId=${freshCosTabId}`);
  await popup5.waitForFunction(
    () => document.querySelectorAll('#cats .cat').length === 6, null, { timeout: 10000 });
  const popupMs = Date.now() - popupStarted;
  await popup5.waitForTimeout(1200);
  const popupCls = await popup5.evaluate(() => window.__cls);
  check('popup renders categories fast with no layout shift',
    popupMs < 4000 && popupCls < 0.05, `ms=${popupMs} cls=${popupCls.toFixed(4)}`);
  const popupAria = await popup5.evaluate(() =>
    [...document.querySelectorAll('#modes button')].map((b) => b.getAttribute('aria-pressed')));
  check('popup mode buttons expose aria-pressed',
    popupAria.filter((v) => v === 'true').length === 1, popupAria.join(','));
  await popup5.screenshot({ path: join(root, 'screenshots/phase5-popup-dark.png'), fullPage: true });
  await sendFromDash({ type: 'setTheme', theme: 'light' });
  await popup5.reload();
  await popup5.waitForTimeout(900);
  await popup5.screenshot({ path: join(root, 'screenshots/phase5-popup-light.png'), fullPage: true });
  await popup5.close();
  await sendFromDash({ type: 'setTheme', theme: 'dark' });

  // ---- Phase 5: icon sizes proof (actual size + enlarged, badge mock) ----
  const iconPage = await context.newPage();
  await iconPage.setViewportSize({ width: 900, height: 460 });
  await iconPage.goto(`chrome-extension://${extensionId}/welcome.html`);
  await iconPage.evaluate((extId) => {
    document.body.innerHTML = '';
    document.body.style.background = '#101016';
    document.body.style.color = '#fff';
    document.body.style.fontFamily = 'sans-serif';
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;gap:34px;padding:30px;align-items:flex-end'; document.body.style.padding = '0'; document.body.style.margin = '0';
    for (const size of [16, 32, 48, 128]) {
      const cell = document.createElement('div');
      cell.style.textAlign = 'center';
      const img = document.createElement('img');
      img.src = `chrome-extension://${extId}/icons/icon${size}.png`;
      img.width = size; img.height = size;
      const big = document.createElement('img');
      big.src = img.src;
      big.width = 128; big.height = 128;
      big.style.imageRendering = 'pixelated';
      big.style.display = 'block';
      big.style.margin = '18px auto 0';
      const label = document.createElement('div');
      label.textContent = `${size}px`;
      label.style.marginTop = '10px';
      cell.append(img, big, label);
      wrap.append(cell);
    }
    const badgeCell = document.createElement('div');
    badgeCell.style.textAlign = 'center';
    const badgeWrap = document.createElement('div');
    badgeWrap.style.cssText = 'position:relative;width:32px;height:32px;margin:0 auto';
    const badgeImg = document.createElement('img');
    badgeImg.src = `chrome-extension://${extId}/icons/icon32.png`;
    badgeImg.width = 32; badgeImg.height = 32;
    const badge = document.createElement('span');
    badge.textContent = '12';
    badge.style.cssText = 'position:absolute;right:-9px;bottom:-6px;background:#6d28d9;color:#fff;'
      + 'font:700 10px sans-serif;padding:1px 5px;border-radius:99px';
    badgeWrap.append(badgeImg, badge);
    const badgeLabel = document.createElement('div');
    badgeLabel.textContent = 'toolbar + badge';
    badgeLabel.style.marginTop = '26px';
    badgeCell.append(badgeWrap, badgeLabel);
    wrap.append(badgeCell);
    document.body.append(wrap);
  }, extensionId);
  await iconPage.waitForTimeout(600);
  await iconPage.screenshot({ path: join(root, 'screenshots/phase5-icon-sizes-dark.png') });
  await iconPage.evaluate(() => {
    document.body.style.background = '#f4f4f9';
    document.body.style.color = '#14141a';
  });
  await iconPage.waitForTimeout(300);
  await iconPage.screenshot({ path: join(root, 'screenshots/phase5-icon-sizes-light.png') });
  await iconPage.close();

  // ---- Phase 5: reset everything two-step confirm ----
  await dash.bringToFront();
  await dash.reload();
  await dash.waitForTimeout(700);
  await dash.click('#dashNav button[data-section="settings"]');
  await dash.waitForTimeout(300);
  await dash.click('#resetAllBtn');
  await dash.waitForTimeout(300);
  const resetArmed = await dash.textContent('#resetAllBtn');
  check('reset everything requires second confirm click',
    resetArmed.includes('Click again'));
  await dash.click('#resetAllBtn');
  await dash.waitForTimeout(900);
  const resetState = await sendFromDash({ type: 'getState' });
  check('reset everything restores defaults, keeps theme',
    resetState.state.mode === 'balanced'
      && resetState.state.pausedSites.length === 0
      && resetState.state.customRules.length === 0
      && Object.keys(resetState.state.siteModes).length === 0
      && resetState.state.stats.totalBlocked === 0
      && resetState.state.theme === 'dark',
    JSON.stringify({ mode: resetState.state.mode, theme: resetState.state.theme }));


  // ---- Phase 6: hardening (auth, corpus2, perf budgets, forgery) ----
  const authProbe = await sendFromDash({ type: 'getCosmetic', hostname: 'shield-test.example' });
  check('phase6 content-only message rejected from dashboard sender',
    authProbe.ok === false, JSON.stringify(authProbe));
  const unknownProbe = await sendFromDash({ type: 'definitelyNotReal' });
  check('phase6 unknown message rejected', unknownProbe.ok === false);

  const corpus2 = await context.newPage();
  const corpus2Url = `http://shield-test.example:${port}/corpus2`;
  const probeCorpus2 = async () => corpus2.evaluate(() => {
    const vis = (el) => Boolean(el) && getComputedStyle(el).display !== 'none';
    const targets = {};
    document.querySelectorAll('[data-target]').forEach((el) => {
      targets[el.dataset.target] = vis(el);
    });
    const controls = {};
    document.querySelectorAll('[data-control]').forEach((el) => {
      controls[el.dataset.control] = vis(el);
    });
    const shadowAd = document.getElementById('shadowHost')
      ?.shadowRoot?.querySelector('.ADbox');
    return {
      targets, controls,
      hiddenTargets: Object.values(targets).filter((v) => !v).length,
      totalTargets: Object.keys(targets).length,
      controlsPass: Object.values(controls).every(Boolean),
      shadowAdVisible: vis(shadowAd),
      cosmeticMs: Number(document.documentElement.dataset.samrevCosmeticMs ?? -1),
      insertMs: Number(document.documentElement.dataset.samrevInsertMs ?? -1),
    };
  });
  const loadStarted = Date.now();
  await corpus2.goto(corpus2Url, { waitUntil: 'load' });
  await corpus2.waitForTimeout(900);
  const corpusLoadMs = Date.now() - loadStarted;
  const balanced2 = await probeCorpus2();
  check('phase6 corpus2 Balanced hides ad targets, controls pass',
    balanced2.hiddenTargets >= 5 && balanced2.controlsPass,
    JSON.stringify(balanced2));
  await corpus2.click('#spaNav');
  await corpus2.waitForTimeout(500);
  const spa2 = await probeCorpus2();
  check('phase6 corpus2 SPA-added ad hidden without reload',
    spa2.targets['spa-ad'] === false && spa2.controls['spa-root'] === true,
    JSON.stringify(spa2.targets));
  await sendFromDash({ type: 'setMode', mode: 'max', host: 'shield-test.example' });
  await corpus2.reload({ waitUntil: 'load' });
  await corpus2.waitForTimeout(900);
  const max2 = await probeCorpus2();
  check('phase6 corpus2 Max hides at least as much as Balanced, controls pass',
    max2.hiddenTargets >= balanced2.hiddenTargets && max2.controlsPass,
    `balanced=${balanced2.hiddenTargets}/${balanced2.totalTargets} max=${max2.hiddenTargets}/${max2.totalTargets}`);
  check('phase6 shadow DOM ad remains visible (documented limit)',
    max2.shadowAdVisible === true);
  await sendFromDash({ type: 'clearSiteMode', host: 'shield-test.example' });
  await sendFromDash({ type: 'pauseSite', host: 'shield-test.example' });
  await corpus2.reload({ waitUntil: 'load' });
  await corpus2.waitForTimeout(700);
  const paused2 = await probeCorpus2();
  check('phase6 corpus2 Paused restores every target',
    paused2.hiddenTargets === 0 && paused2.controlsPass, JSON.stringify(paused2.targets));
  await sendFromDash({ type: 'unpauseSite', host: 'shield-test.example' });

  // Forged page events: invalid scriptlet args must not apply.
  const forge = await corpus2.evaluate(() => {
    window.dispatchEvent(new CustomEvent('samrev-scriptlets', {
      detail: { calls: [
        { n: 'set', a: ['__proto__.samrevPolluted', 'true'] },
        { n: 'set', a: ['samrevForged', 'alert(1)'] },
        { n: 'trusted-set', a: ['samrevForged2', 'true'] },
      ] },
    }));
    return {
      polluted: ({}).samrevPolluted, forged: window.samrevForged,
      forged2: window.samrevForged2,
    };
  });
  check('phase6 forged scriptlet event with invalid args does not apply',
    forge.polluted === undefined && forge.forged === undefined && forge.forged2 === undefined,
    JSON.stringify(forge));
  await corpus2.close();

  // Performance budgets (local fixture numbers, generous ceilings).
  const perf = await serviceWorker.evaluate(async () => {
    const started = performance.now();
    const sizes = {};
    for (const file of ['cosmetic-data.json', 'scriptlet-data.json', 'malicious-data.json']) {
      const res = await fetch(chrome.runtime.getURL(file));
      sizes[file] = (await res.text()).length;
    }
    return { datasetFetchMs: performance.now() - started, sizes };
  });
  check('phase6 dataset fetch+parse within budget',
    perf.datasetFetchMs < 5000, JSON.stringify(perf));
  check('phase6 corpus page load + cosmetic within budget',
    corpusLoadMs < 8000 && balanced2.cosmeticMs >= 0 && balanced2.cosmeticMs < 2000,
    `loadMs=${corpusLoadMs} cosmeticMs=${balanced2.cosmeticMs} insertMs=${balanced2.insertMs}`);
  const swLatency = await dash.evaluate(async () => {
    const started = performance.now();
    await chrome.runtime.sendMessage({ type: 'getState' });
    return performance.now() - started;
  });
  check('phase6 service worker message latency within budget',
    swLatency < 2000, `ms=${swLatency.toFixed(1)}`);
  console.log(`PHASE6 corpus2 balanced=${balanced2.hiddenTargets}/${balanced2.totalTargets}`
    + ` max=${max2.hiddenTargets}/${max2.totalTargets} paused=${paused2.hiddenTargets}`
    + ` loadMs=${corpusLoadMs} cosmeticMs=${balanced2.cosmeticMs}`
    + ` datasetMs=${perf.datasetFetchMs.toFixed(0)} swMs=${swLatency.toFixed(1)}`);

  check('no extension console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
} finally {
  await context.close();
  server.close();
}

console.log(`\nE2E: ${passed} passed, ${failed} failed`);
if (failures.length) console.log(`Failures: ${failures.join('; ')}`);
process.exit(failed ? 1 : 0);
