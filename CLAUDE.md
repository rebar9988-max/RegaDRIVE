# RegaDRIVE — working rules

- **Project identity:** this repository is `rebar9988-max/RegaDRIVE` (target `www.regaplatform.com`, Worker `regadrive`). It is independent of Rega24 (`rebar9988-max/Rega`, `rega24.com`), R&L (`rebar9988-max/rega-cargo`, `rlgo.net`) and Regay Ramazan (`rebar9988-max/Regay.ramazan`). Never share code, Workers, D1/KV/R2, secrets, auth or pipelines with them. On any mixed identifier: stop and ask the owner.
- **State (owner instruction, 2026-12-20):** RegaDRIVE is the Italy app only (Patente B), in **Kurdish Sorani and Italian only**. The old app (Germany section, Badini, German, Arabic, English, Kurmanji, the old Worker, tests and migrations) was removed from `main`; it remains in git history only. The old GitHub workflows (deploy, CI, live checks) are disabled and must not be re-enabled.
- **Deploy:** the version live on `www.regaplatform.com` was deployed directly to Cloudflare and its source is not yet in this repository. Never deploy anything from this repository until that live source is committed here and a new deploy path is approved by the owner — otherwise an older version would replace the live one. Never republish code that is already live.
- **Never without separate owner approval:** enabling payments/checkout/webhooks, binding, migrating or deleting a production D1, paid AI or infrastructure, DNS/domain changes, publishing unlicensed official exam content, deleting user accounts.
- **Brand (owner rule, 2026-11-26):** the identity is green and white. The red-and-white logo must not come back. The green mark (master: `docs/brand/regadrive-green-source.webp`) is the only logo.
- **Admin (owner rule, 2026-12-20):** the only super admin of `/dr` is `2233rega@gmail.com`; the admin sign-in code goes only to that address (`site/worker.js` `ADMIN`, `site/index.html` `DR_OWNER_EMAIL`). Never change it without the owner.
- **Layout:** switching between Sorani and Italian changes only the words and their own text direction, never the position of the layout.
- Report only verified results, to the owner in concise Kurdish Sorani.

## Permanent owner rule — speed, cost, quality, security (owner instruction, 2026-12-03)

**Maximum Speed • Minimum Tokens • Minimum Cost • Maximum Quality • Maximum Security.** Applies to every session and task. It adds to, and never replaces or relaxes, the other rules in this file.

- Work without delays or unnecessary questions. Read only relevant files; avoid repeated work and wasted tokens.
- Reuse existing code. Run independent tasks in parallel.
- Never trade quality, security or stability for speed. Never bypass a protection.
- Nothing is done until it is verified with real evidence.
