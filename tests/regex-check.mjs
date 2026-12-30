import { chromium } from 'playwright-core';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const ext = join(process.cwd(), 'extension');
const exe = join(homedir(), '.cache/ms-playwright/chromium-1260/chrome-linux64/chrome');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(),'rx-')), {
  executablePath: exe, headless: false, ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const results = await sw.evaluate(async () => {
  const out = [];
  for (const file of ['rules/core.json', 'rules/max.json']) {
    const rules = await (await fetch(chrome.runtime.getURL(file))).json();
    for (const rule of rules) {
      const regex = rule.condition?.regexFilter;
      if (!regex) continue;
      const r = await chrome.declarativeNetRequest.isRegexSupported({ regex });
      out.push({ regex, supported: r.isSupported, reason: r.reason ?? null });
    }
  }
  return out;
});
writeFileSync('/tmp/regex-results.json', JSON.stringify(results));
console.log('total', results.length, 'unsupported', results.filter(r=>!r.supported).length);
await ctx.close();
