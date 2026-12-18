/**
 * Page routing for requests that match no static file. The app is a single-page application, so its routes are
 * answered with the app shell (index.html). Unknown paths (for example URLs of the domain's previous site, or
 * scanner probes such as /wp-login.php) get the same shell with HTTP 404 and noindex instead of a "soft 404"
 * 200, so search engines drop them. Missing files (a path with an extension) get a plain 404.
 * Idea and route list first proposed in PR #7 (fix/site-quality-audit).
 */
import { LESSONS } from "../src/content/lessons";

const LESSON_IDS = new Set(LESSONS.map((l) => l.id));
const PAGES = new Set(["", "italy", "italia", "learn", "signs", "sign-quiz", "practice", "exam", "progress", "incroci", "vocabulary", "services", "account", "access", "settings", "about", "more", "dr", "admin/import"]);

export function isAppRoute(pathname: string): boolean {
  const p = pathname.replace(/^\/+|\/+$/g, "");
  if (PAGES.has(p)) return true;
  if (p.startsWith("dr/")) return true; // owner control center: client-side sections, access enforced by the API
  if (p.startsWith("learn/")) {
    const id = p.slice(6);
    return !id.includes("/") && LESSON_IDS.has(id);
  }
  return false;
}

interface Assets { fetch(req: Request): Promise<Response> }

/** Static, indexable Italy landing page (the SPA itself is empty in a plain fetch). Honest counts only. */
export const ITALY_LANDING_HTML = `<!doctype html>
<html lang="ckb" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RegaDRIVE Italia — Patente B بە کوردی · Teoria patente B in curdo</title>
<meta name="description" content="RegaDRIVE: teoria della patente B (Italia) in curdo sorani e badini e in italiano. 16 lezioni, incroci, 31 segnali illustrati, vocabolario italiano. Domande d'esame in revisione umana, non ancora pubblicate.">
<link rel="canonical" href="https://www.regaplatform.com/italy">
<meta property="og:type" content="website"><meta property="og:site_name" content="RegaDRIVE">
<meta property="og:title" content="RegaDRIVE Italia — Patente B">
<meta property="og:description" content="Teoria patente B in curdo sorani, badini e italiano: lezioni, incroci, segnali e vocabolario.">
<meta property="og:url" content="https://www.regaplatform.com/italy">
<meta property="og:image" content="https://www.regaplatform.com/brand/regadrive-og.jpg">
<meta property="og:locale" content="ckb_IQ"><meta property="og:locale:alternate" content="it_IT">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Course","name":"RegaDRIVE Italia — Patente B","inLanguage":["ckb","it"],"provider":{"@type":"Organization","name":"RegaDRIVE","url":"https://www.regaplatform.com/"}}</script>
</head><body>
<h1>ئیتاڵیا · Patente B — خولی تیۆریی شۆفێری</h1>
<p lang="it" dir="ltr">Teoria della patente B in curdo sorani, badini e italiano.</p>
<ul>
<li>16 وانەی تیۆری (lezioni) بەپێی بەشەکانی پڕۆگرام</li>
<li>چوارڕێیان (incroci): مافی تێپەڕین بە وێنە</li>
<li>31 هێمای هاتوچۆی وێنەکراو (segnali stradali illustrati)</li>
<li>وشەکانی ئیتاڵی (vocabolario italiano)</li>
<li>تاقیکردنەوەی نموونەیی: 30 پرسیاری ڕاست/هەڵە · 20 خولەک · زۆرترین 3 هەڵە — دوای پەسەندکردنی مرۆڤ دەست پێ دەکات</li>
</ul>
<p>پرسیارەکان هێشتا لە پێداچوونەوەی پسپۆڕدان و بڵاو نەکراونەتەوە؛ پرسیاری فەرمی نین.</p>
<p><a href="/">RegaDRIVE بکەرەوە و ئیتاڵیا هەڵبژێرە</a></p>
</body></html>`;

export async function handlePage(req: Request, assets: Assets): Promise<Response> {
  const url = new URL(req.url);
  const fileLike = /\.[a-z0-9]{1,8}$/i.test(url.pathname);
  if (fileLike) {
    return new Response(req.method === "HEAD" ? null : "Not found", { status: 404, headers: {
      "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "x-frame-options": "DENY", "referrer-policy": "strict-origin-when-cross-origin",
    } });
  }
  if (url.pathname === "/italy" || url.pathname === "/italia") {
    return new Response(req.method === "HEAD" ? null : ITALY_LANDING_HTML, { status: 200, headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
      "x-frame-options": "DENY",
    } });
  }
  // The shell is the static index.html, so it carries the site's security headers from public/_headers.
  const shell = await assets.fetch(new Request(new URL("/", url), { method: req.method, headers: req.headers }));
  if (isAppRoute(url.pathname)) return shell;
  const headers = new Headers(shell.headers);
  headers.set("x-robots-tag", "noindex");
  headers.set("cache-control", "no-store");
  return new Response(req.method === "HEAD" ? null : shell.body, { status: 404, headers });
}
