<div align="center">

<img src="assets/logo.png" alt="SamRev AdBlock Shield logo" width="180">

<h1>SamRev AdBlock Shield</h1>

<p><strong>Ads, trackers, popups, miners, cookie banners and YouTube ads — blocked locally.</strong><br>
<strong>No account. No telemetry. Nothing about your browsing leaves your browser.</strong></p>

<p><a href="README.md">English</a> · <a href="README.ar.md">العربية</a></p>

<p>
<img src="https://img.shields.io/badge/version-1.0.0-7c3aed" alt="Version 1.0.0">
<img src="https://img.shields.io/badge/Manifest-V3-17171d" alt="Manifest V3">
<img src="https://img.shields.io/badge/Brave-supported-fb542b" alt="Brave supported">
<img src="https://img.shields.io/badge/Chrome-supported-4285f4" alt="Chrome supported">
<img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue" alt="License GPL-3.0-or-later">
</p>

<img src="assets/samrev-adblock-shield-tour.gif" alt="SamRev AdBlock Shield tour: Balanced, Max Shield, Paused, then the Protection dashboard" width="520">

<p><em>The energy ring around the logo tells you the mode at a glance: lime and calm in Balanced, violet and faster in Max Shield, orange and slow when Paused. Screenshots use sample demo data.</em></p>

</div>

---

## Tired of ads running your browser?

You open a video and sit through two unskippable ads. You open an article and fight a cookie banner, a newsletter popup, an autoplay box and a fake download button before you read one line. Trackers follow you from site to site, and some pages try to sneak you into popunders, redirect chains or outright scam downloads.

**SamRev AdBlock Shield is the answer that comes to you.** One extension for Brave and Chrome that blocks the noise at every layer it can reach — network, page, popup, redirect and player — and then gets out of your way. Strong protection by default, a stricter Max Shield per site when a page fights back, and a one-click pause when you want to support a site or something breaks.

It is honest about what it does, too: every count it shows is measured locally, every filter list is credited with its license, and the limits below are stated plainly instead of hidden behind marketing.

## Why people need it

| Problem | What SamRev AdBlock Shield does |
|---|---|
| YouTube video ads | **YouTube Shield** cleans ad fields (`adPlacements`, `playerAds`, `adSlots`) out of player responses before the player sees them, and hides page ad slots. Works in Balanced and Max. |
| Banner and placeholder ads | 18,000 core network rules plus **41,189** generic cosmetic selectors hide ads and the empty boxes they leave behind. |
| Trackers and fingerprinting scripts | EasyPrivacy + uBlock Privacy rules, plus tracking-parameter stripping (`utm_*`, `fbclid`, `gclid`, …): 16 parameters in Balanced, **79 in Max**. |
| Cookie, newsletter and notification popups | Fanboy Annoyance/Social + EasyList Cookie rules: **3,295** annoyance network rules plus cosmetic hiding. Banners are hidden, never auto-clicked. |
| Popups, popunders, redirect chains | **172** popup rules compiled from 2,693 popup filters, plus a redirect guard that stops rapid hop chains while letting normal links, downloads and logins through. |
| Malware, phishing, scam and miner sites | **3,253** known bad domains stop at a clear warning page before they load, with a safe way back. |
| Anti-adblock tricks | **21 curated local scriptlets** (8,414 filters) written and reviewed in this project. No remote code, no `eval`, allowlisted names only. |
| A site breaks | Switch that one site to Balanced or Paused from the popup. One click fixes it; everything else stays protected. |

## Measured, not promised

Numbers from the current build (lists pinned 2026-12-30), verified by the test suites in this repo:

- **23,891** static blocking rules bundled, inside Chrome's guaranteed 30,000 budget with 6,109 to spare, **0 dropped**.
- Balanced activates **18,884** rules; Max adds 5,007 more.
- Test corpus (11 site families: news, video, social, shopping, payment form, forum, file hosting, Arabic RTL, SSO, SPA, iframe): Balanced hides **5/8** ad targets, Max hides **8/8**, Paused restores everything, and **11/11 normal controls** (article, login, checkout, download…) keep working in every mode.
- Popup renders in about **196 ms** with no visible layout shift.
- **88/88** unit tests and **137/137** Chromium end-to-end tests pass, 0 console errors.
- Zero runtime dependencies. `npm audit --omit=dev`: 0 vulnerabilities.

No blocker stops 100% of ads, and this one does not claim to. First-party and server-side inserted ads (including some YouTube SSAP ads) can still appear, shadow-DOM ads are a known limit, and sites change often. What you get instead is strong, layered, measurable protection with honest limits — see [Known limits](#known-limits).

## Three modes, one click

The popup is the whole control panel. The rotating energy ring around the logo changes color and speed with the mode, so you always know your protection level.

| Balanced (default) | Max Shield (per site) | Paused (per site) |
|---|---|---|
| ![Popup Balanced](assets/screenshots/popup-balanced-dark.png) | ![Popup Max Shield](assets/screenshots/popup-max-dark.png) | ![Popup Paused](assets/screenshots/popup-paused-dark.png) |
| Strong everyday protection tuned so normal sites keep working. | Stricter network, annoyance, cosmetic and scriptlet rules for ad-heavy sites. Can break some sites; Balanced fixes it. | Shield off for one site only — support a creator, or fix a broken page. Everything else stays protected. |

Modes are **per site**: put Max on the aggressive sites, keep Balanced everywhere else, pause the ones you trust. The popup shows what was blocked on the current page by category, how many elements were hidden, and honest totals stored only in your browser.

Dark and Light themes are both first-class, with a simple two-way switch — one click always visibly flips.

![Popup in light theme](assets/screenshots/popup-balanced-light.png)

## YouTube Shield

YouTube ads do not come from an outside ad network; they arrive inside the player response from YouTube's own servers, which is why ordinary network blocking cannot separate them from the video. SamRev AdBlock Shield ships its own local module that:

- removes `adPlacements`, `playerAds` and `adSlots` from player responses (fetch, XHR, inline data) before the player reads them;
- hides masthead, companion, in-feed and overlay ad slots on the page;
- hides the anti-adblock enforcement dialog without clicking anything;
- **fails open**: if anything unexpected happens, the original response is untouched and your video still plays. Premium and live responses are left alone.

It deliberately does **not** spoof attestation, fake Premium state, or auto-click skip buttons — techniques that can put your account at risk. Server-side inserted ads may still appear sometimes, and YouTube changes its player often, so this module is maintained like a cat-and-mouse game, the same way every serious blocker maintains theirs.

![YouTube Shield fixture: player response cleaned, ad slots hidden](assets/screenshots/youtube-shield-fixture.png)

*Demo fixture on the real youtube.com origin: the player response was cleaned and the ad slots hidden, video fields intact.*

## The dashboard, tab by tab

Open it from the popup's **Dashboard** button. Everything is local; there is no account and nothing syncs anywhere.

### Overview — your protection at a glance

Totals, active rules, paused sites and current mode, plus blocked-per-day and per-category charts and the rule-budget bar. Stats are counted locally from matched rules and can undercount; the dashboard says so instead of pretending to be exact.

![Dashboard Overview](assets/screenshots/dashboard-overview-dark.png)

### Protection — every layer, with real counts

Nine cards, one per shield layer, each with its bundled rule or dataset size: Network, Cosmetic, Annoyance, Scriptlet, Malicious, Popup and Redirect Guard, YouTube Shield, Privacy, and Your control.

![Dashboard Protection](assets/screenshots/dashboard-protection-dark.png)

### Lists — full credit, full transparency

Every bundled filter list with its purpose, license, pinned version and size. Lists are pinned snapshots compiled into the extension; nothing is fetched at runtime, so no list server ever sees your browsing.

![Dashboard Lists](assets/screenshots/dashboard-lists-dark.png)

### Sites — per-site control

Set Balanced or Max per hostname, pause sites you trust, and review session allows granted from the warning page. The exact behavior (including the per-site Max network cap) is explained in plain language right on the tab.

![Dashboard Sites](assets/screenshots/dashboard-sites-dark.png)

### Rules — your own hide rules

Rules you create with the element picker live here: enable, disable, edit or delete them, or add one manually by hostname and selector.

![Dashboard Rules](assets/screenshots/dashboard-rules-dark.png)

### Settings — theme, default mode, your data

Dark/Light theme, global default mode, YouTube Shield status, export/import of your settings and rules as JSON, statistics reset, and a guarded full reset. Statistics are never exported.

![Dashboard Settings](assets/screenshots/dashboard-settings-dark.png)

Light theme versions of every tab are in [`assets/screenshots/`](assets/screenshots/), for example:

![Dashboard Overview in light theme](assets/screenshots/dashboard-overview-light.png)

## Element picker and zapper

Still see something annoying? Hide it yourself.

- **Element picker** — click any element, preview it hidden, and create a permanent rule for that site.
- **Zapper** — click to hide an element for this session only. Nothing is saved.

![Element picker confirm panel](assets/screenshots/element-picker-confirm.png)

![Zapper targeting an annoyance block](assets/screenshots/zapper.png)

## Malicious-site warning page

When a navigation targets a known malicious, scam or miner domain, it stops before loading. You see the domain, category and source list, a clear **Go back safely** button, and a deliberately two-step path if you truly trust the site (session-only allow, removable in the dashboard). The check is local; the domain is never sent anywhere.

![Warning page](assets/screenshots/warning-dark.png)

## Welcome page

First install opens a short welcome that explains the three modes, what to do if a site breaks, and where your data lives. It shows once and can be reopened from Settings.

![Welcome page](assets/screenshots/welcome-dark.png)

## Privacy first, by construction

- **Local only.** Settings, custom rules and statistics live in your browser profile (`chrome.storage.local`). No account, no telemetry, no analytics, no browsing history leaves the device.
- **No remote code.** Filter lists are pinned, compiled and bundled. Scriptlets are a local, reviewed registry. Nothing is downloaded at runtime.
- **Minimal permissions**, each justified:

| Permission | Why it is needed |
|---|---|
| `declarativeNetRequest` | Apply the bundled blocking rules (ads, trackers, popups, annoyances, tracking parameters). |
| `declarativeNetRequestFeedback` | Count matched rules so the popup and dashboard can show honest local statistics. |
| `storage` | Save your modes, paused sites, custom rules, theme and local statistics. |
| `activeTab` | Know the current site when you open the popup, so per-site modes work. |
| Host access `http://*/*`, `https://*/*` | Cosmetic hiding, scriptlets, the YouTube module and the malicious-site redirect need to run on the pages you visit. Nothing read there leaves the browser. |

See [PRIVACY.md](PRIVACY.md) for the full policy.

## Install

SamRev AdBlock Shield is a Manifest V3 extension for **Brave** and **Chrome** (Chromium 111+). SamRev AdBlock Shield is distributed through GitHub releases. Install the release zip as an unpacked extension:

### Brave

1. Download `samrev-adblock-shield-1.0.0.zip` from the release and extract it into a **permanent folder** (for example `Documents/SamRev-AdBlock-Shield`). Do not delete or move this folder afterwards — the extension ID is tied to its path.
2. Open `brave://extensions` and enable **Developer mode** (top right).
3. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).
4. Pin the SamRev AdBlock Shield icon to the toolbar.
5. Optional: verify the download against `SHA256SUMS` before installing.

### Chrome

1. Download and extract the zip into a permanent folder, as above.
2. Open `chrome://extensions` and enable **Developer mode** (top right).
3. Click **Load unpacked** and select the extracted folder.
4. Pin the icon from the extensions menu.

### Updating

Replace the **contents** of the same folder with the new release, then click **Reload** on the extension card. Your settings, rules and statistics are preserved. Never load a second copy from a different folder.

### Build from source

```bash
git clone https://github.com/Sam-Rev/SamRev-AdBlock-Shield.git
cd SamRev-AdBlock-Shield
npm install          # dev dependency only: playwright-core for tests
npm test             # unit tests
npm run test:e2e     # Chromium end-to-end tests
```

Rebuild the datasets from the pinned lists in `lists/`:

```bash
node tools/build-phase1.mjs   # core + max network rules, list lock
node tools/build-phase3.mjs   # popup rules + malicious dataset
node tools/build-phase4.mjs   # annoyance, cosmetic, scriptlets, tracking params
python3 tools/package.py samrev-adblock-shield-1.0.0.zip   # deterministic release zip
```

Then load the `extension/` folder unpacked as above.

## How it works

1. **Pinned lists, compiled locally.** EasyList, EasyPrivacy, uBlock filters, NoCoin, Fanboy Annoyance/Social and EasyList Cookie snapshots in `lists/` (with `lists.lock.json` recording version, bytes and SHA-256 per file) are compiled by the tools in `tools/` into declarativeNetRequest rulesets, a cosmetic dataset, a scriptlet dataset and a malicious-domain dataset. Unsupported filters are counted with reasons, never silently dropped.
2. **Network layer.** The browser applies the bundled rules before requests leave: ads, trackers, miners, badware, popups, annoyances and tracking parameters.
3. **Page layer.** A content script hides ad placeholders and annoyances (generic, site-specific, entity and procedural `:has-text` rules), respecting exceptions, Paused sites and your custom rules.
4. **Scriptlet layer.** A local registry of 21 reviewed scriptlets counters anti-adblock and annoyance tricks. Only allowlisted names with validated arguments can run; a filter list cannot inject arbitrary code.
5. **YouTube layer.** The dedicated module described above.
6. **Safety layer.** Malicious navigations redirect to the warning page; popup and redirect guards stop popunders and rapid redirect chains while normal navigation, downloads and SSO keep working.

In Chrome, SamRev AdBlock Shield is your main shield. In Brave, it complements Brave Shields with per-site Max, the picker and zapper, custom rules, the warning page, annoyance blocking and a clear dashboard. A Manifest V3 extension cannot replicate every native browser protection (for example CNAME uncloaking or fingerprint randomization), and this README will not pretend otherwise.

## Known limits

- No blocker stops 100% of ads. First-party sponsored content and server-side inserted ads (including some YouTube SSAP ads) can still appear.
- Shadow-DOM ads can remain visible; the test corpus documents this.
- Per-site Max network rules are capped at 3 sites at a time while the global default is Balanced (cosmetic and scriptlet strictness is per-site without that cap). The dashboard explains this on the Sites tab.
- Statistics count matched rules and can undercount; treat them as a floor, not an audit.
- Filter lists are pinned snapshots bundled with each release, not auto-updated at runtime — a deliberate privacy and integrity choice. New releases refresh them.
- Max Shield can break some sites. Balanced or Paused on that site is the fix.
- The security review so far is internal, not an independent audit.

## FAQ

**Does it work with Brave Shields on?**
Yes. They complement each other. If a site breaks, try pausing one of them for that site to find the cause.

**Why does the browser ask for access to all websites?**
Cosmetic hiding, scriptlets, the YouTube module and the malicious redirect must run on pages you visit. The extension reads page structure locally to hide elements; nothing is sent anywhere. See the permissions table above.

**Are cookie banners auto-accepted?**
No. Banners are hidden, never clicked. Your consent choice stays yours.

**Can I support a site I like?**
Yes — pause the shield on that site from the popup. It stays paused until you resume.

**What if YouTube shows an ad anyway?**
Server-side inserted ads can slip past every blocker sometimes, and YouTube changes its player often. Report it with the video type (normal, live, Shorts, Music) and your mode, and the module will be updated.

**Where are my settings stored?**
Only in your browser profile. Export them anytime from Settings; statistics are never exported.

## Contributing

Bug reports, broken-site reports and filter suggestions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). For security issues, see [SECURITY.md](SECURITY.md). Please never test the warning page by visiting a real malicious site; use the fixtures in `tests/` instead.

## License

SamRev AdBlock Shield is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version** (GPL-3.0-or-later). See the [LICENSE](LICENSE) file for the full text.

This program is distributed in the hope that it will be useful, but **without any warranty**; without even the implied warranty of merchantability or fitness for a particular purpose. See the GNU General Public License for more details.

GPL-3.0-or-later keeps the project consistent with its filter-list heritage (the bundled uBlock filter lists are GPL-3.0-or-later and EasyList/EasyPrivacy are dual GPL-3.0 / CC BY-SA 3.0) and guarantees every user the same freedoms. The bundled third-party filter lists keep their own licenses, credited below.

## Credits and filter-list attribution

SamRev AdBlock Shield stands on the work of the filter-list community:

| List | License |
|---|---|
| [EasyList](https://easylist.to/) and [EasyPrivacy](https://easylist.to/) | GPL-3.0 or CC BY-SA 3.0 |
| [uBlock filters](https://github.com/uBlockOrigin/uAssets) (Ads, Privacy, Unbreak, Quick fixes, Badware risks, Resource abuse) | GPL-3.0-or-later |
| [Fanboy Annoyance](https://easylist.to/), [Fanboy Social](https://easylist.to/), [EasyList Cookie](https://easylist.to/) | CC BY 3.0 |
| [NoCoin](https://github.com/hoshsadiq/adblock-nocoin-list) | MIT |

Peter Lowe's list and abuse.ch URLhaus are intentionally **not** used, because their terms do not fit a public open-source release. The SamRev logo and all extension code, compilers, scriptlets and the YouTube module in this repo are original work by the project owner.

---

<div align="center">

**SamRev AdBlock Shield — your browser, your rules.**

Made by [Sam-Rev](https://github.com/Sam-Rev)

</div>
