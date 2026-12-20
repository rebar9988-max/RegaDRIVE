const ADMIN='2233rega@gmail.com';
const SESSION_TTL=90*86400; /* 3 months, renewed every visit */
const CSP="default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://api.zippopotam.us https://cloudflareinsights.com; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests";
function secHeaders(h){h.set('content-security-policy',CSP);h.set('strict-transport-security','max-age=31536000; includeSubDomains');h.set('x-content-type-options','nosniff');h.set('x-frame-options','DENY');h.set('referrer-policy','strict-origin-when-cross-origin');h.set('permissions-policy','camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');h.set('cross-origin-opener-policy','same-origin');h.set('cross-origin-resource-policy','same-origin');h.set('x-permitted-cross-domain-policies','none');return h}
function wrap(res){const h=secHeaders(new Headers(res.headers));return new Response(res.body,{status:res.status,statusText:res.statusText,headers:h})}
async function sha(s){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('')}
function randHex(n){const a=new Uint8Array(n);crypto.getRandomValues(a);return [...a].map(x=>x.toString(16).padStart(2,'0')).join('')}
function timingEq(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0}
function studentCookie(token){return `student_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}`}
/* Clears the cookie that older versions set for every *.regaplatform.com subdomain. */
const LEGACY_DOMAIN_COOKIE_CLEAR='student_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Domain=.regaplatform.com; Max-Age=0';
function cookieVal(request,name){const m=(request.headers.get('cookie')||'').match(new RegExp('(?:^|; )'+name+'=([A-Za-z0-9._-]+)'));return m?m[1]:null}
async function studentSessionEmail(env,request){const t=cookieVal(request,'student_session');if(!t||t.length>128)return null;return await env.DR_KV.get('student-session:'+await sha(t))}
function json(o,st=200,extra={}){
  const h=new Headers({'cache-control':'no-store'});
  for(const [k,v] of Object.entries(extra))h.set(k,v);
  /* A new host-only session cookie also expires the old subdomain-wide one. */
  if(h.has('set-cookie')&&/^student_session=/.test(h.get('set-cookie')))h.append('set-cookie',LEGACY_DOMAIN_COOKIE_CLEAR);
  return wrap(Response.json(o,{status:st,headers:h}));
}
function clean(v,n){return String(v??'').replace(/[<>\u0000-\u001f\u007f]/g,'').trim().slice(0,n)}
async function readJson(request){
  const ct=(request.headers.get('content-type')||'').toLowerCase();
  if(!ct.includes('application/json'))return null;
  const len=Number(request.headers.get('content-length')||0);
  if(len>16384)return null;
  const text=await request.text();
  if(text.length>16384)return null;
  try{const b=JSON.parse(text||'{}');return (b&&typeof b==='object'&&!Array.isArray(b))?b:null}catch(e){return null}
}
function sameOrigin(request,url){
  const sfs=request.headers.get('sec-fetch-site');
  if(sfs&&sfs!=='same-origin'&&sfs!=='none')return false;
  const origin=request.headers.get('origin');
  if(origin){try{return new URL(origin).host===url.host}catch(e){return false}}
  return true;
}
async function rateLimit(env,request,bucket,limit,windowSec){
  const ip=request.headers.get('cf-connecting-ip')||'unknown';
  const win=Math.floor(Date.now()/1000/windowSec);
  const key=`rl:${bucket}:${win}:${await sha(ip)}`;
  const cur=Number(await env.DR_KV.get(key)||0);
  if(cur>=limit)return false;
  await env.DR_KV.put(key,String(cur+1),{expirationTtl:windowSec+60});
  return true;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'regaplatform.com') { url.hostname='www.regaplatform.com'; url.protocol='https:'; return wrap(Response.redirect(url.toString(),301)); }
    if (url.protocol!=='https:') { url.protocol='https:'; return wrap(Response.redirect(url.toString(),301)); }
    const isApi=url.pathname.startsWith('/api/');
    if(isApi&&request.method==='POST'&&!sameOrigin(request,url))return json({ok:false,error:'forbidden_origin'},403);
    if (url.pathname==='/api/dr/request-code' && request.method==='POST') {
      if(!(await rateLimit(env,request,'reqcode',3,3600)))return json({ok:false,error:'rate_limited'},429,{'retry-after':'3600'});
      const body=await readJson(request); if(!body)return json({ok:false,error:'bad_request'},400);
      if (clean(body.email,120).toLowerCase()!==ADMIN) return json({ok:false,error:'not_admin'},403);
      /* global cooldown: at most one code per 60s, prevents email bombing + brute-force cycling */
      const last=Number(await env.DR_KV.get('dr:code:last')||0);
      if(Date.now()-last<60000)return json({ok:false,error:'wait'},429,{'retry-after':'60'});
      if(!(await rateLimit(env,request,'reqcode-day',10,86400)))return json({ok:false,error:'rate_limited'},429);
      const code=String(100000+(crypto.getRandomValues(new Uint32Array(1))[0]%900000));
      const salt=randHex(16);
      const rec={hash:await sha(code+salt+ADMIN),salt,exp:Date.now()+10*60*1000,attempts:0};
      await env.DR_KV.put('dr:code',JSON.stringify(rec),{expirationTtl:600});
      await env.DR_KV.put('dr:code:last',String(Date.now()),{expirationTtl:3600});
      try{
        await env.ADMIN_EMAIL.send({to:ADMIN,from:{email:'admin@regaplatform.com',name:'RegaDRIVE'},subject:'RegaDRIVE — کۆدی چوونەژوورەوەی بەڕێوەبەر',text:`کۆدی چوونەژوورەوەکەت: ${code}\nئەم کۆدە بۆ ١٠ خولەک کاردەکات. ئەگەر تۆ داوات نەکردووە، پشتگوێی بخە.`,html:`<div style="font-family:sans-serif;text-align:center;padding:32px"><h2>RegaDRIVE</h2><p>کۆدی چوونەژوورەوەی بەڕێوەبەر</p><div style="font-size:40px;font-weight:800;letter-spacing:8px;color:#c40308">${code}</div><p>بۆ ١٠ خولەک کاردەکات</p></div>`});
      }catch(e){ await env.DR_KV.delete('dr:code'); return json({ok:false,error:'send_failed'},503); }
      return json({ok:true});
    }
    if (url.pathname==='/api/dr/verify-code' && request.method==='POST') {
      if(!(await rateLimit(env,request,'verify',10,600)))return json({ok:false,error:'rate_limited'},429,{'retry-after':'600'});
      const body=await readJson(request); if(!body)return json({ok:false,error:'bad_request'},400);
      if (clean(body.email,120).toLowerCase()!==ADMIN) return json({ok:false,error:'not_admin'},403);
      const code=clean(body.code,10); if(!/^\d{6}$/.test(code))return json({ok:false,error:'wrong'},400);
      const raw=await env.DR_KV.get('dr:code'); if(!raw) return json({ok:false,error:'expired'},400);
      const rec=JSON.parse(raw);
      if (Date.now()>rec.exp){await env.DR_KV.delete('dr:code');return json({ok:false,error:'expired'},400);}
      if (rec.attempts>=5){await env.DR_KV.delete('dr:code');return json({ok:false,error:'locked'},429);}
      const candidate=await sha(code+(rec.salt||'')+ADMIN);
      if (!timingEq(candidate,rec.hash)){rec.attempts++;await env.DR_KV.put('dr:code',JSON.stringify(rec),{expirationTtl:Math.max(60,Math.floor((rec.exp-Date.now())/1000))});return json({ok:false,error:'wrong',attemptsLeft:Math.max(0,5-rec.attempts)},400);}
      await env.DR_KV.delete('dr:code');
      const token=randHex(32);
      await env.DR_KV.put('dr:session:'+await sha(token),'1',{expirationTtl:86400});
      return json({ok:true},200,{'set-cookie':`__Host-dr_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`});
    }
    if (url.pathname==='/api/visit' && request.method==='POST') {
      if(!(await rateLimit(env,request,'visit',300,3600)))return json({ok:true});
      const b=await readJson(request); if(!b)return json({ok:false},400);
      const day=new Date().toISOString().slice(0,10); const id=clean(b.anonId,64); if(!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return json({ok:false},400);
      const key=`visit:${day}:${await sha(id)}`;
      if(!(await env.DR_KV.get(key))) await env.DR_KV.put(key,JSON.stringify({device:clean(b.device,30)||'unknown',t:Date.now()}),{expirationTtl:400*86400});
      return json({ok:true});
    }
    if (url.pathname==='/api/student/request-code' && request.method==='POST') {
      if(!(await rateLimit(env,request,'stu-reqcode',3,3600)))return json({ok:false,error:'rate_limited'},429,{'retry-after':'3600'});
      const b=await readJson(request); if(!b)return json({ok:false,error:'bad_request'},400);
      const email=clean(b.email,120).toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))return json({ok:false,error:'bad_email'},400);
      const name=clean(b.name,80),place=clean(b.place,80),dob=clean(b.dob,10);
      const gender=['male','female'].includes(b.gender)?b.gender:'';
      const postcode=clean(b.postcode||b.cap,10);
      if(name.split(/\s+/).filter(Boolean).length<3||place.length<2||!gender||!/^\d{5}$/.test(postcode))return json({ok:false,error:'bad_profile'},400);
      if(dob){const d=new Date(dob+'T00:00:00Z');const age=(Date.now()-d.getTime())/(365.25*86400e3);if(isNaN(d)||age<10||age>100)return json({ok:false,error:'bad_dob'},400);}
      const eh=await sha(email);
      const last=Number(await env.DR_KV.get('stu-code:last:'+eh)||0);
      if(Date.now()-last<60000)return json({ok:false,error:'wait'},429,{'retry-after':'60'});
      if(!(await rateLimit(env,request,'stu-reqcode-day',10,86400)))return json({ok:false,error:'rate_limited'},429);
      const dayCount=Number(await env.DR_KV.get('stu-code:day:'+eh+':'+new Date().toISOString().slice(0,10))||0);
      if(dayCount>=5)return json({ok:false,error:'rate_limited'},429,{'retry-after':'86400'});
      const code=String(100000+(crypto.getRandomValues(new Uint32Array(1))[0]%900000));
      const salt=randHex(16);
      const rec={hash:await sha(code+salt+email),salt,exp:Date.now()+10*60*1000,attempts:0,profile:{name,email,place,dob,gender,postcode,device:clean(b.device,30)}};
      await env.DR_KV.put('stu-code:'+eh,JSON.stringify(rec),{expirationTtl:600});
      await env.DR_KV.put('stu-code:last:'+eh,String(Date.now()),{expirationTtl:3600});
      await env.DR_KV.put('stu-code:day:'+eh+':'+new Date().toISOString().slice(0,10),String(dayCount+1),{expirationTtl:90000});
      try{
        const mailer=env.STUDENT_EMAIL||(email===ADMIN?env.ADMIN_EMAIL:null);
        if(!mailer)throw new Error('no_mailer');
        await mailer.send({to:email,from:{email:'admin@regaplatform.com',name:'RegaDRIVE'},subject:'RegaDRIVE — کۆدی پشتڕاستکردنەوە / Codice di verifica',text:`کۆدی پشتڕاستکردنەوەکەت: ${code}\nبۆ ١٠ خولەک کاردەکات. ئەگەر تۆ داوات نەکردووە، پشتگوێی بخە.\n\nIl tuo codice di verifica: ${code}\nValido per 10 minuti. Se non lo hai richiesto, ignoralo.`,html:`<div style="font-family:sans-serif;text-align:center;padding:32px"><h2>RegaDRIVE</h2><p>کۆدی پشتڕاستکردنەوە · Codice di verifica</p><div style="font-size:40px;font-weight:800;letter-spacing:8px;color:#0B4F3A">${code}</div><p>بۆ ١٠ خولەک کاردەکات · Valido per 10 minuti</p></div>`});
      }catch(e){await env.DR_KV.delete('stu-code:'+eh);return json({ok:false,error:'send_failed'},503);}
      return json({ok:true});
    }
    if (url.pathname==='/api/student/verify-code' && request.method==='POST') {
      if(!(await rateLimit(env,request,'stu-verify',10,600)))return json({ok:false,error:'rate_limited'},429,{'retry-after':'600'});
      const b=await readJson(request); if(!b)return json({ok:false,error:'bad_request'},400);
      const email=clean(b.email,120).toLowerCase();
      const code=clean(b.code,10); if(!/^\d{6}$/.test(code))return json({ok:false,error:'wrong'},400);
      const eh=await sha(email);
      const raw=await env.DR_KV.get('stu-code:'+eh); if(!raw)return json({ok:false,error:'expired'},400);
      const rec=JSON.parse(raw);
      if(Date.now()>rec.exp){await env.DR_KV.delete('stu-code:'+eh);return json({ok:false,error:'expired'},400);}
      if(rec.attempts>=5){await env.DR_KV.delete('stu-code:'+eh);return json({ok:false,error:'locked'},429);}
      const candidate=await sha(code+(rec.salt||'')+email);
      if(!timingEq(candidate,rec.hash)){rec.attempts++;await env.DR_KV.put('stu-code:'+eh,JSON.stringify(rec),{expirationTtl:Math.max(60,Math.floor((rec.exp-Date.now())/1000))});return json({ok:false,error:'wrong',attemptsLeft:Math.max(0,5-rec.attempts)},400);}
      await env.DR_KV.delete('stu-code:'+eh);
      const p=rec.profile,day=new Date().toISOString().slice(0,10);
      const existingRaw=await env.DR_KV.get('student:'+eh);
      const existing=existingRaw?JSON.parse(existingRaw):null;
      const student={name:p.name,email,place:p.place,dob:p.dob,gender:p.gender,postcode:p.postcode,device:p.device||'',registered:existing?existing.registered:day,lastSeen:day,progress:existing?existing.progress:null,emailVerified:true};
      await env.DR_KV.put('student:'+eh,JSON.stringify(student));
      const token=randHex(32);
      await env.DR_KV.put('student-session:'+await sha(token),email,{expirationTtl:SESSION_TTL});
      return json({ok:true,account:{name:student.name,email,place:student.place,postcode:student.postcode,dob:student.dob,gender:student.gender}},200,{'set-cookie':studentCookie(token)});
    }
    if (url.pathname==='/api/register' && request.method==='POST') {
      if(!(await rateLimit(env,request,'register',10,3600)))return json({ok:false,error:'rate_limited'},429,{'retry-after':'3600'});
      const b=await readJson(request); if(!b)return json({ok:false},400);
      const email=clean(b.email,120).toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ok:false,error:'bad_email'},400);
      const name=clean(b.name,80), place=clean(b.place,80), dob=clean(b.dob,10);
      const gender=['male','female'].includes(b.gender)?b.gender:'';
      const postcode=clean(b.postcode||b.cap,10);
      if(postcode&&!/^\d{5}$/.test(postcode))return json({ok:false,error:'bad_postcode'},400);
      if(dob){const d=new Date(dob+'T00:00:00Z');const age=(Date.now()-d.getTime())/(365.25*86400e3);if(isNaN(d)||age<10||age>100)return json({ok:false,error:'bad_dob'},400);}
      const day=new Date().toISOString().slice(0,10);
      const existingRaw=await env.DR_KV.get('student:'+await sha(email));
      const existing=existingRaw?JSON.parse(existingRaw):null;
      const sessionEmail=await studentSessionEmail(env,request);
      if(sessionEmail!==email)return json({ok:false,error:'code_required'},401);
      /* Existing account on a new device: identity must match, knowing only the email is not enough to overwrite/take over */
      if(existing&&sessionEmail!==email){
        const norm=s=>clean(s,80).toLowerCase().replace(/\s+/g,' ');
        if(norm(existing.name)!==norm(name)||(existing.dob&&existing.dob!==dob))return json({ok:false,error:'identity_mismatch'},409);
      }
      let progress=null;
      if(b.progress&&typeof b.progress==='object'&&JSON.stringify(b.progress).length<=8192)progress=b.progress;
      const rec={name,email,place,dob,gender,postcode,device:clean(b.device,30),registered:existing?existing.registered:day,lastSeen:day,progress:progress||(existing?existing.progress:null)};
      await env.DR_KV.put('student:'+await sha(email),JSON.stringify(rec));
      let token=cookieVal(request,'student_session');
      if(!token||sessionEmail!==email)token=randHex(32);
      await env.DR_KV.put('student-session:'+await sha(token),email,{expirationTtl:SESSION_TTL});
      return json({ok:true},200,{'set-cookie':studentCookie(token)});
    }
    if (url.pathname==='/api/session' && request.method==='GET') {
      const email=await studentSessionEmail(env,request);
      if(!email) return json({ok:false,error:'no_session'});
      const raw=await env.DR_KV.get('student:'+await sha(email));
      if(!raw) return json({ok:false,error:'no_student'});
      const rec=JSON.parse(raw); const day=new Date().toISOString().slice(0,10);
      const token=cookieVal(request,'student_session');
      /* Write to KV at most once a day per student, not on every page load. */
      if(rec.lastSeen!==day){
        rec.lastSeen=day; await env.DR_KV.put('student:'+await sha(email),JSON.stringify(rec));
        await env.DR_KV.put('student-session:'+await sha(token),email,{expirationTtl:SESSION_TTL});
      }
      return json({ok:true,account:{name:rec.name,email:rec.email,place:rec.place,postcode:rec.postcode,dob:rec.dob,gender:rec.gender}},200,{'set-cookie':studentCookie(token)});
    }
    if (url.pathname==='/api/activity' && request.method==='POST') {
      if(!(await rateLimit(env,request,'activity',300,3600)))return json({ok:true});
      const b=await readJson(request); if(!b)return json({ok:false},400);
      const day=new Date().toISOString().slice(0,10);
      /* identity comes from the session cookie only, never from the request body */
      const email=await studentSessionEmail(env,request)||'';
      const anon=clean(b.anonId,64);
      const id=email||(/^[A-Za-z0-9_-]{8,64}$/.test(anon)?anon:''); if(!id) return json({ok:false},400);
      const key=`activity:${day}:${await sha(id)}`;
      if(!(await env.DR_KV.get(key))) await env.DR_KV.put(key,JSON.stringify({device:clean(b.device,30)||'unknown',email,t:Date.now()}),{expirationTtl:400*86400});
      if(email){const raw=await env.DR_KV.get('student:'+await sha(email));if(raw){const rec=JSON.parse(raw);rec.lastSeen=day;if(b.device)rec.device=clean(b.device,30);await env.DR_KV.put('student:'+await sha(email),JSON.stringify(rec));}}
      const token=cookieVal(request,'student_session');
      const headers={};
      if(token&&email){await env.DR_KV.put('student-session:'+await sha(token),email,{expirationTtl:SESSION_TTL});headers['set-cookie']=studentCookie(token);}
      return json({ok:true},200,headers);
    }
    if (url.pathname==='/api/signout' && request.method==='POST') {
      const token=cookieVal(request,'student_session');
      if(token) await env.DR_KV.delete('student-session:'+await sha(token));
      return json({ok:true},200,{'set-cookie':'student_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'});
    }
    if (url.pathname==='/api/dr/stats' && request.method==='GET') {
      if(!(await rateLimit(env,request,'stats',60,600)))return json({ok:false,error:'rate_limited'},429);
      const m=cookieVal(request,'__Host-dr_session');
      if(!m || !(await env.DR_KV.get('dr:session:'+await sha(m)))) return json({ok:false,error:'unauthorized'},401);
      async function all(prefix){let out=[],cursor;do{const l=await env.DR_KV.list({prefix,cursor,limit:1000});cursor=l.list_complete?null:l.cursor;for(const k of l.keys){const v=await env.DR_KV.get(k.name);if(v){try{out.push({key:k.name,...JSON.parse(v)})}catch(e){}}}}while(cursor&&out.length<20000);return out}
      const visits=await all('visit:'); const students=await all('student:'); const acts=await all('activity:');
      const daily={}; for(const v of visits){const d=v.key.split(':')[1];daily[d]=daily[d]||{date:d,visitors:0,registrations:0};daily[d].visitors++}
      for(const st of students){const d=st.registered;if(d){daily[d]=daily[d]||{date:d,visitors:0,registrations:0};daily[d].registrations++}}
      for(const a of acts){const d=a.key.split(':')[1];daily[d]=daily[d]||{date:d,visitors:0,registrations:0};daily[d].active=(daily[d].active||0)+1}
      return json({ok:true,totalVisitors:visits.length,totalStudents:students.length,totalActivity:acts.length,daily:Object.values(daily).sort((a,b)=>a.date<b.date?-1:1),students:students.map(({key,progress,...r})=>r),devices:visits.reduce((a,v)=>(a[v.device]=(a[v.device]||0)+1,a),{})});
    }
    if(isApi)return json({ok:false,error:'not_found'},404);
    if (url.pathname==='/manifest.webmanifest') {
      return wrap(Response.json({
        name:'RegaDRIVE Italia — Patente B', short_name:'RegaDRIVE',
        description:'Italian driving theory (Patente B) in Sorani Kurdish and Italian: 7,020 Vero/Falso questions, mock exam, signs, lessons and vocabulary. Example questions, not official.',
        id:'/', start_url:'/?source=pwa', scope:'/', display:'standalone',
        orientation:'portrait', lang:'ckb', dir:'rtl',
        background_color:'#F0EEE9', theme_color:'#0B4F3A',
        categories:['education'],
        icons:[
          {src:'/assets/logo-emblem.png',sizes:'512x512',type:'image/png',purpose:'any'},
          {src:'/assets/logo-emblem.png',sizes:'512x512',type:'image/png',purpose:'maskable'}
        ]
      },{headers:{'content-type':'application/manifest+json','cache-control':'public, max-age=3600'}}));
    }
    if (url.pathname==='/sw.js') {
      const sw=`const CACHE='regadrive-shell-v3';
const SHELL=['/','/index.html','/manifest.webmanifest','/assets/logo-emblem.png','/assets/logo-emblem.webp','/assets/logo-full.webp','/assets/gender-male.webp','/assets/gender-female.webp'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);
 if(e.request.method!=='GET'||u.origin!==self.location.origin||u.pathname.startsWith('/api/'))return;
 if(e.request.mode==='navigate'){
  e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open(CACHE).then(x=>x.put('/',c));return r}).catch(()=>caches.match('/').then(r=>r||caches.match('/index.html'))));
  return;
 }
 e.respondWith(caches.match(e.request).then(hit=>{
  const net=fetch(e.request).then(r=>{if(r.ok){const c=r.clone();caches.open(CACHE).then(x=>x.put(e.request,c))}return r}).catch(()=>hit);
  return hit||net;
 }));
});`;
      return wrap(new Response(sw,{headers:{'content-type':'application/javascript; charset=utf-8','cache-control':'no-cache','service-worker-allowed':'/'}}));
    }
    if (url.pathname==='/robots.txt') return wrap(new Response('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /dr\n\nSitemap: https://www.regaplatform.com/sitemap.xml\n',{headers:{'content-type':'text/plain; charset=utf-8','cache-control':'public, max-age=86400'}}));
    if (url.pathname==='/sitemap.xml') return wrap(new Response('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://www.regaplatform.com/</loc>\n    <lastmod>2026-12-20</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n  <url>\n    <loc>https://www.regaplatform.com/about</loc>\n    <lastmod>2026-12-20</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>\n  <url>\n    <loc>https://www.regaplatform.com/impressum</loc>\n    <lastmod>2026-12-20</lastmod>\n    <changefreq>yearly</changefreq>\n    <priority>0.3</priority>\n  </url>\n  <url>\n    <loc>https://www.regaplatform.com/privacy</loc>\n    <lastmod>2026-12-20</lastmod>\n    <changefreq>yearly</changefreq>\n    <priority>0.3</priority>\n  </url>\n  <url>\n    <loc>https://www.regaplatform.com/terms</loc>\n    <lastmod>2026-12-20</lastmod>\n    <changefreq>yearly</changefreq>\n    <priority>0.3</priority>\n  </url>\n</urlset>\n',{headers:{'content-type':'application/xml; charset=utf-8','cache-control':'public, max-age=86400'}}));

    const LEGAL={
      '/about':['دەربارەی ئێمە · Chi siamo','<p>RegaDRIVE بەشێکە لە پلاتفۆرمی REGA | Powered by Regaplatform.com. فێربوونی تیۆریی شۆفێری ئیتاڵیا (Patente B) بە کوردی سۆرانی و ئیتاڵی: ٧٬٠٢٠ پرسیار، تاقیکردنەوەی نموونەیی، نیشانە، وانە و فلاشکارت — خۆڕایی.</p><p lang="it" dir="ltr">RegaDRIVE, parte della piattaforma REGA: teoria Patente B in curdo sorani e italiano, gratis.</p>'],
      '/impressum':['Impressum','<p><b>[PLACEHOLDER — owner to fill / خاوەن پڕی بکاتەوە]</b></p><p>ناوی کۆمپانیا / Nome: [___]<br>ناونیشان / Indirizzo: [___]<br>ئیمەیڵ / Email: [___]<br>تەلەفۆن / Telefono: [___]<br>ژمارەی تۆمار / Registro: [___]<br>VAT / P.IVA: [___]</p><p>بەپێی TMG § 5 / DDG و یاسای ئیتاڵیا.</p>'],
      '/privacy':['Privacy · تایبەتمەندی','<p>ئەم ئەپە ناو، ئیمەیڵ، بەرواری لەدایکبوون، شار و CAP، ڕەگەز و پێشکەوتنی خوێندن پاشەکەوت دەکات بۆ کارکردنی هەژمار و ئامارەکانی بەڕێوەبەر. هیچ پارەیەک وەرناگیرێت و وشەی نهێنی نییە.</p><p lang="it" dir="ltr">Raccogliamo nome, email, data di nascita, città e CAP, genere e progressi di studio per account e statistiche. Nessun pagamento, nessuna password. GDPR/DSGVO.</p><p><b>[PLACEHOLDER — owner contact / پەیوەندی خاوەن: ___]</b></p>'],
      '/terms':['Terms · مەرجەکان','<p>RegaDRIVE ئامرازێکی ڕاهێنانە بۆ تیۆریی Patente B و خۆڕاییە. بەکارهێنان بە بەرپرسیارێتی خۆتە؛ بۆ زانیاری فەرمی سەردانی وەزارەتی گواستنەوەی ئیتاڵیا بکە.</p><p lang="it" dir="ltr">RegaDRIVE è uno strumento di esercitazione gratuito per la teoria Patente B. Per informazioni ufficiali consultare il Ministero delle Infrastrutture e dei Trasporti.</p><p><b>[PLACEHOLDER — owner / خاوەن: ___]</b></p>']
    };
    if(LEGAL[url.pathname]){const [title,body]=LEGAL[url.pathname];return wrap(new Response('<!doctype html><html lang="ckb" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' — RegaDRIVE</title><link rel="canonical" href="https://www.regaplatform.com'+url.pathname+'"><style>body{margin:0;background:#F0EEE9;color:#14181d;font-family:system-ui,sans-serif;line-height:1.95}main{max-width:760px;margin:0 auto;padding:28px 18px 60px}a{color:#0B4F3A}h1{font-size:26px}</style></head><body><main><p><a href="/">← RegaDRIVE</a> — بەشێک لە پلاتفۆرمی REGA | Powered by Regaplatform.com</p><h1>'+title+'</h1>'+body+'<hr><nav><a href="/about">دەربارەی ئێمە</a> · <a href="/impressum">Impressum</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></nav></main></body></html>',{headers:{'content-type':'text/html; charset=utf-8','cache-control':'public, max-age=3600'}}));}
    if (url.pathname==='/dr'||url.pathname==='/dr/') return wrap(Response.redirect(url.origin+'/#/dr',302));
    if(request.method!=='GET'&&request.method!=='HEAD')return wrap(new Response('Method Not Allowed',{status:405,headers:{allow:'GET, HEAD'}}));
    const res=await env.ASSETS.fetch(request);
    const headers=secHeaders(new Headers(res.headers));
    headers.delete('access-control-allow-origin');
    if(url.pathname==='/'||url.pathname.endsWith('.html'))headers.set('cache-control','public, max-age=0, must-revalidate');
    else if(url.pathname.startsWith('/assets/it/figures/')||url.pathname.startsWith('/assets/it/signs/'))headers.set('cache-control','public, max-age=2592000, immutable');
    else if(url.pathname.startsWith('/assets/'))headers.set('cache-control','public, max-age=86400');
    return new Response(res.body,{status:res.status,statusText:res.statusText,headers});
  }
};
