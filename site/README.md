# Live site snapshot (2026-12-20)

Static files downloaded from https://www.regaplatform.com on 2026-12-20, so the version that is live is kept in git.
It contains the pages, the 16 question files (7,020 questions), 238 sign SVGs, 407 figures, the manifest and the service worker.

Not included, because it cannot be read from the site: the Cloudflare Worker code. The live Worker serves at least
`/api/visit`, `/api/session` and `/api/dr/*`, the apex redirect and the security headers. That code must be added from
Cloudflare before this folder can be deployed; deploying without it would break those features.

Still to do when a new deploy path exists (owner instruction 2026-12-20, Sorani + Italian only): the question files
still carry a Badini column, and `index.html` still has 3 Badini references.
