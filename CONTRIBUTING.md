# Contributing

Thanks for helping make SamRev AdBlock Shield stronger and safer.

## Report a broken site

Open an issue with: the site URL, your mode for that site (Balanced/Max/Paused), browser and version, what broke, and whether Balanced or Paused fixes it. Screenshots help. Do not include personal data, account details or full page HTML with tokens.

## Report an unblocked ad

Include the page URL, where the ad appeared (banner, popup, video, cookie banner…), your mode, and a screenshot if safe. For YouTube, note the video type (normal, live, Shorts, Music) and whether other blockers were disabled.

## Code contributions

1. Fork and branch from the default branch.
2. Keep changes focused; match the existing plain-JavaScript style. No new runtime dependencies, no remote code, no telemetry — these are project rules, not preferences.
3. Add or update tests: `npm test` (unit) and `npm run test:e2e` (Chromium end-to-end) must pass.
4. If you touch lists or compilers, rebuild datasets (`tools/build-phase1.mjs`, `build-phase3.mjs`, `build-phase4.mjs`) and include the new exact numbers in your pull request.
5. Security-sensitive changes (scriptlets, YouTube module, message handling, import parsing) need a short threat note in the PR: what could a hostile page or file do before and after your change?

## Filter suggestions

Suggest the filter and the list it belongs to. SamRev-curated rules stay small and reviewed; broad rules belong upstream in EasyList/uBlock lists where everyone benefits.

## License note

The project license is pending the owner's final decision (GPL-3.0-or-later recommended). By contributing you agree your contribution can be released under the license ultimately chosen for the project.
