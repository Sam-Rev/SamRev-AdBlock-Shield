# SamRev AdBlock Shield 1.0.0 — first stable release

**Tired of ads running your browser? The answer comes to you.**

SamRev AdBlock Shield is a local-first Manifest V3 ad blocker for **Brave** and **Chrome**. Ads, trackers, popups, miners, cookie banners and YouTube ads are blocked locally in your browser — no account, no telemetry, nothing about your browsing leaves your device.

## Highlights

- **23,891 bundled blocking rules** from pinned, credited filter lists (refreshed 2026-12-30), 0 dropped beyond budget, plus 41,189 generic cosmetic selectors.
- **YouTube Shield**: cleans `adPlacements` / `playerAds` / `adSlots` out of player responses before the player sees them, hides page ad slots, and fails open so videos keep playing. Works in Balanced and Max. Verified by the owner on Brave with uBlock Origin Lite disabled.
- **Balanced / per-site Max Shield / per-site Paused**, with the rotating energy ring around the logo showing your mode at a glance (lime calm, violet faster, orange slow).
- **Element picker, session zapper, custom rules, import/export.**
- **Malicious/miner warning page** for 3,253 known domains, with a safe way back; popup and redirect guard stops popunders and rapid redirect chains while normal navigation, downloads and SSO keep working.
- **Cookie, newsletter and social annoyance hiding** — banners are hidden, never auto-clicked.
- **Tracking-parameter stripping**: 16 parameters in Balanced, 79 in Max, with auth/payment parameters protected.
- **Dashboard** with Overview, Protection, Lists, Sites, Rules and Settings; Dark and Light themes.
- **21 curated local scriptlets**, allowlisted names with validated arguments only; no remote code, no `eval`.
- **88 unit + 137 end-to-end tests green**, internal hardening review (12 findings fixed), deterministic release zip.

## Install

1. Download `samrev-adblock-shield-1.0.0.zip` below and verify it against `SHA256SUMS`.
2. Extract it into a **permanent folder** and do not move or delete that folder afterwards — the extension ID is tied to its path.
3. Open `brave://extensions` or `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder (the one containing `manifest.json`).
4. Pin the SamRev AdBlock Shield icon to the toolbar.

Updating later: replace the contents of the same folder with the new release, then click **Reload** on the extension card. Settings, rules and statistics are preserved.

## License

GPL-3.0-or-later. Bundled filter lists keep their own licenses and are credited in the README.

## Known limits

No blocker stops 100% of ads. First-party sponsored content and server-side inserted ads (including some YouTube SSAP ads) can still appear, shadow-DOM ads are a known limit, and filter lists are pinned per release rather than auto-updated — a deliberate privacy and integrity choice. Max Shield can break some sites; Balanced or Paused on that site is the fix. The security review so far is internal, not an independent audit.
