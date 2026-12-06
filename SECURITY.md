# Security audit exceptions

`pnpm audit` (workspace) and `npm audit` (`frontend/`) are expected to report
the following advisories. Each was reviewed and accepted; do not chase them
with risky major-version overrides.

## Workspace (`pnpm audit`) — 5 moderate, 1 low

| Advisory | Via | Why accepted |
| --- | --- | --- |
| `glob` 11.1.0 | `swagger-jsdoc` (dev) | ReDoS needs an attacker-controlled pattern; patterns here are ours, dev-only docs generation. Fix requires crossing to glob 14. |
| `glob` 13.0.7, `minimatch` 10.2.6 | `@sentry/react-native` 8.x build plugins (mobile) | Build-time source-map upload tooling, not shipped runtime code. Fix requires a major Sentry RN bump; track with the mobile app instead. |
| `minimatch` 10.2.6 | `glob` 11/13 (above), `@expo/fingerprint` | Same reasoning as the glob entries. |
| `node-forge` (low) | transitive dev tooling | Low severity, dev-only. |

## Frontend (`npm audit`) — 4 moderate

All four are `@opennextjs/cloudflare` advisories whose suggested "fix" is a
phantom downgrade to 0.2.1. No real fix exists; treat as audit noise.

## Baseline

As of 2026-12-06 (item 16): workspace 0 critical / 0 high, frontend 0 critical /
0 high. Keep it that way; new critical/high advisories must be fixed or
explicitly added here.
