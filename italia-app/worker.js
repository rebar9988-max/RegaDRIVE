export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'regaplatform.com') {
      url.hostname = 'www.regaplatform.com';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === '/api/dr/request-code' || url.pathname === '/api/dr/verify-code') {
      return Response.json({ok:false,error:'code_email_not_configured',message:'Admin code email delivery is not configured yet.'},{status:503,headers:{'cache-control':'no-store'}});
    }
    if (url.pathname === '/dr' || url.pathname === '/dr/') {
      url.pathname = '/index.html';
      request = new Request(url.toString(), request);
    }
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    headers.set('x-content-type-options','nosniff');
    headers.set('referrer-policy','strict-origin-when-cross-origin');
    if (url.pathname === '/' || url.pathname.endsWith('.html')) headers.set('cache-control','public, max-age=0, must-revalidate');
    else if (url.pathname.startsWith('/assets/it/figures/')) headers.set('cache-control','public, max-age=2592000, immutable');
    else if (url.pathname.startsWith('/assets/')) headers.set('cache-control','public, max-age=86400');
    return new Response(res.body,{status:res.status,statusText:res.statusText,headers});
  }
};
