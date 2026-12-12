# Dead-API Guard, vendored copy (pinned)

Copied from the private OsakaSaul/lcncagents repo, packages/dead-api-guard, version 0.2.2,
commit 8b4604180f15544ce3f7e84031fbfc2ee7b95ae4 (2026-12-12, 61 registry entries). Only bin/, lib/,
data/, package.json and LICENSE are kept; no dependencies (Node 18+ built-ins only).
Not published: package.json "files" is ["dist"].

Run by .github/workflows/dead-api-guard.yml on pushes to main that touch code:
    node scripts/vendor/dead-api-guard/bin/dead-api-guard.mjs --strict nodes credentials test
Fails on any BLOCK or WARN finding. To keep a line on purpose, add the comment
"dead-api-guard: ignore" on that line. Local: npm run check:dead-api.
