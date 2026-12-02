# Audit item 11: vulnerable dependencies (Medium)

## Change
- `npm audit fix` (no --force: in-range upgrades only). package.json unchanged; lockfile only. Notable: react-router-dom 7.18.1 → 7.18.7, vite 8.1.2 → 8.4.0, zod 4.4.3 → 4.6.7, shadcn 4.12.0 → 4.23.1.
- Production dependency findings: 31 (2 critical, 17 high) → 4 moderate.

## Remaining (deliberately not fixed)
- 4 moderate, all inside vite-plugin-pwa's build-time tooling (workbox-build → glob/minimatch). Not shipped to users. The fix is a major vite-plugin-pwa upgrade (service-worker generation changes) → needs its own PWA/offline regression pass.
- Dev-only findings not counted.

## Acceptance criteria
- AC1 no critical/high production advisories. AC2 tsc, full vitest and production build pass on the upgraded lockfile.
