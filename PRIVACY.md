# Privacy Policy — SamRev AdBlock Shield

Last updated: 2026-12-30

SamRev AdBlock Shield is built local-first. This policy describes exactly what the extension does with data, in plain language.

## What we collect

**Nothing.** The extension has no account, no telemetry, no analytics, no crash reporting, and no server of its own. No browsing history, page content, settings, statistics or identifiers are transmitted anywhere by the extension.

## What is stored, and where

Only in your browser profile (`chrome.storage.local` / `chrome.storage.session`):

- your global default mode, per-site modes and paused sites;
- your custom hide rules;
- your Dark/Light theme choice;
- local blocked counts (totals, per-day and per-category) used by the popup and dashboard;
- session-only allows you grant from the malicious-site warning page (cleared when the browser session ends).

Statistics are never exported. Settings export (JSON) contains only settings and custom rules, created only when you click Export.

## Network behavior

- Filter lists are pinned snapshots bundled with the extension. **No list is fetched at runtime**, so no list server sees your browsing.
- No remote code is downloaded or executed. Scriptlets are a local, reviewed registry bundled in the extension.
- The only network requests on a page are the ones the page itself makes; the extension's job is to stop the advertising, tracking, popup, miner and badware ones before they leave.

## Permissions

| Permission | Purpose |
|---|---|
| `declarativeNetRequest` | Apply bundled blocking rules. |
| `declarativeNetRequestFeedback` | Count matched rules for local statistics. |
| `storage` | Save settings, rules and local statistics. |
| `activeTab` | Identify the current site for per-site modes in the popup. |
| Host access `http://*/*`, `https://*/*` | Cosmetic hiding, scriptlets, YouTube Shield and the malicious-site redirect run on pages you visit. Page structure is read locally to hide elements; nothing read leaves the browser. |

## Third parties

Filter lists are bundled data from EasyList, EasyPrivacy, uBlock filters, Fanboy, EasyList Cookie and NoCoin, credited in the README with their licenses. Because lists are bundled, using the extension sends no data to those projects.

## Your control

Pause any site, delete custom rules, reset statistics, export/import settings, or reset everything from the dashboard Settings tab. Uninstalling the extension removes its local storage with the browser profile data.

## Changes

Any future change to this policy will be published in this file in the repository, with the date updated. A version that collected data would say so here first.
