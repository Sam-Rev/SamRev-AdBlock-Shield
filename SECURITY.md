# Security Policy

## Reporting a vulnerability

Please report security issues privately to the project owner through GitHub (security advisory or direct contact on the Sam-Rev profile) instead of opening a public issue with exploit details. Include the extension version, browser and version, steps to reproduce, and impact. You will get an acknowledgement and a fix timeline; please allow a reasonable window before public disclosure.

## Scope

In scope: the extension code in `extension/`, the compilers in `tools/`, message handling between pages/content scripts/service worker, import/export parsing, scriptlet argument validation, the YouTube module, and the warning-page flow.

Out of scope: filter-list content itself (report false positives as normal issues), browser vulnerabilities, and sites that break under Max Shield (use Balanced/Paused and file a broken-site report).

## Security design notes

- No remote code, no `eval`/`Function`, strict CSP on extension pages (`script-src 'self'`).
- Scriptlets: allowlisted names only, validated arguments, bundled implementations; a filter list cannot inject arbitrary code.
- Service worker authorizes message senders: privileged operations are extension-page only; picker rule changes are host-matched to the sender.
- Hostile state and import files are capped and sanitized; import size limit 5 MB; prototype-pollution payloads rejected.
- YouTube module fails open and ships no attestation spoofing, fake Premium state or auto-click techniques.
- Zero runtime dependencies. Internal hardening review completed for the 1.0.0 release (12 findings fixed with regression tests); this is not an independent audit.

## Safe testing

Never test the malicious-site warning by visiting a real malicious site. Use the local fixtures in `tests/` instead.
