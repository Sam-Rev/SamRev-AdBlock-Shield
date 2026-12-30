# Changelog

All notable changes to SamRev AdBlock Shield. Dates are the build dates; versions before 1.0.0 were pre-release builds tested by the owner.

## [1.0.0] — 2026-12-30 (first stable public release)

- First stable public release on GitHub under **GPL-3.0-or-later**.
- Owner-verified on Brave: real YouTube playback test passed with uBlock Origin Lite disabled; YouTube Shield cleans video ads in Balanced and Max.
- Same hardened engine as the 0.6.0 release candidate: 23,891 bundled rules, 41,189 generic cosmetic selectors, 3,253 warning domains, 8,414 scriptlet filters shipped, per-site Balanced/Max/Paused, element picker, zapper, warning page, Dark/Light themes.
- Distribution is GitHub-only: deterministic release zip `samrev-adblock-shield-1.0.0.zip` with `SHA256SUMS`. No Chrome Web Store listing.
- Unit 88/88, e2e 137/137.

## [0.6.0] — 2026-12-30 (release candidate, list refresh)

- Filter lists refreshed to current pinned snapshots (EasyList 202612300312, EasyPrivacy 202612300321, Fanboy Annoyance 202612300322, Fanboy Social 202612300321, uBlock quick-fixes/badware/general updated); licenses re-verified.
- Recompiled: 23,891 static rules (0 dropped), 41,189 generic cosmetic selectors, 3,253 warning domains, 8,414 scriptlet filters shipped.
- Hardening: 12 security findings fixed with regression tests (message sender authorization, YouTube disable-event forgery latch, hostile state/import caps, selector breakout, rule-ID allocation).
- Performance budgets verified: popup ~196 ms, cosmetic apply ~52 ms, YouTube prune ~8 ms per 5,000 nodes.
- Corpus: Balanced 5/8, Max 8/8, controls 11/11. Unit 88/88, e2e 137/137.
- `minimum_chrome_version: 111`. Deterministic release zip.

## [0.5.0] — 2026-12-30

- YouTube Shield module (own code): prunes adPlacements/playerAds/adSlots fail-open, page ad cosmetics, enforcement dialog hidden without clicking; no attestation spoofing, fake Premium or auto-click skip.
- Dashboard Protection tab (9 layer cards), onboarding welcome page, tighter 16/32px icon crop, accessibility contrast fixes.
- Unit 76/76, e2e 126/126.

## [0.4.0] — 2026-12-30

- Privacy and annoyance Max Shield: Fanboy Annoyance/Social + EasyList Cookie (CC BY 3.0), 3,295 annoyance rules, cookie banners hidden never auto-clicked.
- 21 curated local scriptlets (8,414 filters shipped, rest deferred with reasons), procedural `:has-text`/`:upward`.
- Tracking-parameter removal: 16 Balanced / 79 Max, auth/payment parameters protected.
- Per-site Max. Corpus Balanced 3/7 vs Max 7/7. Unit 66/66, e2e 106/106.

## [0.3.1] — 2026-12-30

- UI-only rotating energy ring around the popup logo in mode colors (lime Balanced calm, violet Max faster, orange Paused slow). Logic untouched.

## [0.3.0] — 2026-12-29

- Malicious/miner warning page for 3,201 domains with two-step session-only proceed.
- Popup/popunder rules (2,693 filters → 172 rules) and redirect guard.
- Unit 48/48, e2e 79/79. Owner Brave test passed.

## [0.2.0] — 2026-12-29

- Cosmetic Shield: 30,529 hiding filters compiled, element picker, session zapper, custom rules manager, import/export.
- Unit 36/36, e2e 58/58.

## [0.1.1] — 2026-12-29

- Owner's logo, Dark/Light-only theme switch, renamed to SamRev AdBlock Shield.

## [0.1.0] — 2026-12-29

- Core Network Shield: 20,538 DNR rules from pinned EasyList/EasyPrivacy/uBlock/NoCoin, Balanced/Max/Paused, popup and dashboard.
- Unit 20/20, e2e 23/23. Owner tested in Brave: works very well.
