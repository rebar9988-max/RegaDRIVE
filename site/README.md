# Live site snapshot (2026-12-20)

Static files downloaded from https://www.regaplatform.com on 2026-12-20, so the version that is live is kept in git.
It contains the pages, the 16 question files (7,020 questions), 238 sign SVGs, 407 figures, the manifest and the service worker.

Not included, because it cannot be read from the site: the Cloudflare Worker code. The live Worker serves at least
`/api/visit`, `/api/session` and `/api/dr/*`, the apex redirect and the security headers. That code must be added from
Cloudflare before this folder can be deployed; deploying without it would break those features.

Badini was removed from this snapshot on 2026-12-20 (owner instruction: Sorani + Italian only). The live site still carries it until a new deploy path exists.

## Weakness audit 2026-12-20

Fixed in this folder (not live until a deploy path exists):
- Student session cookie is now host-only (was shared with every `*.regaplatform.com` subdomain); the old cookie is expired automatically.
- Fonts are self-hosted (`assets/fonts`, OFL), so no visitor IP goes to Google Fonts (GDPR); the page looks pixel-identical.
- CSP allows Cloudflare Web Analytics (it was blocked) and no longer allows Google Fonts.
- `/api/session` answers guests with 200 `{ok:false}` instead of a 401 error on every page load, and writes to KV at most once a day per student.
- Accessibility: the install dialog has a name, and the language button's name includes its visible text.

Open, needs the owner:
- `/impressum`, `/privacy` and `/terms` are still placeholders (`[___]`): legally required details are missing.
- `/api/dr/stats` reads every KV key on each call; it will slow down as students grow.
- The postcode lookup sends the postcode to api.zippopotam.us; mention it in the privacy page.
