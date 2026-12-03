# RegaDRIVE — working rules

- **Project identity:** this repository is `rebar9988-max/RegaDRIVE` (target `www.regaplatform.com`, Worker `regadrive`). It is independent of Rega24 (`rebar9988-max/Rega`, `rega24.com`) and R&L (`rebar9988-max/rega-cargo`, `rlgo.net`). Never share code, Workers, D1/KV/R2, secrets, auth or pipelines with them. On any mixed identifier: stop and ask the owner.
- **Never without separate owner approval:** enabling payments/checkout/webhooks, binding or migrating a production D1, paid AI or infrastructure, DNS/domain changes, publishing unlicensed official exam content.
- **Brand (owner rule, 2026-11-26):** the identity is green and white. The red-and-white logo was removed from the project and must not come back, in any file, icon or artwork. The green mark in `public/brand` (source `docs/brand/regadrive-green-source.webp`) is the only logo: preserve it, the palette tokens in `src/styles/app.css`, Kurdish-first content with German as the second line, all four learner languages (ckb, kmr, ar, de — `src/app/i18n.ts`), and the fixed RTL layout: switching language changes only the words and their own text direction, never the position of the layout (owner rule, 2026-11-07).
- **Language isolation (owner rule, 2026-11-26):** every language in the app is self-contained. Italian text is standard Italian only, Duhok Badini (`kmr-arab`) is Arabic-script Badini only — never Sorani forms and never Latin-script Kurmanji — and no screen, question, answer, explanation or message may fall back to another language. Proper names, codes and technical identifiers (RegaDRIVE, Cloudflare, JSON, API, STOP, Patente B) are outside the language checks. `tests/unit/italy-language-purity.test.ts` enforces this for the Italian section; a new string is not done until it passes.
- **Content:** original questions keep `questionCode: null` and stay `reviewStatus` ≠ `approved` until a qualified human review (`docs/CONTENT_REVIEW.md`).
- **Before merging:** `npm run lint && npm run typecheck && npm test && npm run check:migrations && npm run build && npm run check:worker && node scripts/preflight.mjs && npm run test:e2e`.
- Report only verified results.

## Permanent owner rule — speed, cost, quality, security (owner instruction, 2026-12-03)

**Maximum Speed • Minimum Tokens • Minimum Cost • Maximum Quality • Maximum Security.** Applies to every session and task. It adds to, and never replaces or relaxes, the other rules in this file (project isolation, approval gates, required checks, protections).

- Work without delays or unnecessary questions. Read only relevant files and information; avoid repeated work and wasted tokens.
- Reuse existing code and systems. Run independent tasks in parallel. Use the fastest model and lowest effort that fit the task.
- Never trade quality, security or stability for speed. Obtain needed permissions the official way; never bypass a protection.
- Stages, as relevant and within this project's permissions: UNDERSTAND → INSPECT → PLAN → IMPLEMENT → OPTIMIZE (speed, efficiency, cost) → SECURITY CHECK → TEST → FIX → BUILD → COMMIT → PUSH → PR & CI/CD → MERGE → DEPLOY → LIVE VERIFY → short FINAL REPORT. Skip unneeded stages without asking.
- On an error: find the root cause, fix it, test again. State a permission blocker clearly.
- Nothing is done until the required stages are verified with real evidence.
