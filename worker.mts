// These names are supplied by the generated build preamble, not the hosting environment.
declare const assets:Readonly<Record<string,string>>;
declare const assetAliases:Readonly<Record<string,string>>;
interface ProgressObject {etag:string;json():Promise<unknown>}
type Match = {etagMatches:string}|{etagDoesNotMatch:'*'};
interface ProgressBucket {
 get(key:string):Promise<ProgressObject|null>;
 put(key:string,value:string,options:{onlyIf:Match}):Promise<{etag:string}|null>;
 logReviews?(key:string,delta:Record<string,unknown>):Promise<void>;
}
interface Queryable {query(sql:string,params?:unknown[]):Promise<{rows:Record<string,any>[]}>}
// Two hosts, chosen by GOOGLE_CLIENT_ID. Unset (ChatGPT Sites): the platform signs users in, sends
// their ID in a header and binds R2 as BUCKET. Set (Cloudflare): Google sign-in, a signed cookie, and
// progress in Postgres through Hyperdrive. The platform header is never trusted in Cloudflare mode.
interface Environment {
 BUCKET?:ProgressBucket;
 GOOGLE_CLIENT_ID?:string;
 GOOGLE_CLIENT_SECRET?:string;
 SESSION_SECRET?:string;
 HYPERDRIVE?:{connectionString:string};
 DB?:Queryable; // tests: an in-process Postgres in place of Hyperdrive
}
type BodyResult = {status:400|413;data?:never}|{data:unknown;status?:never};
// Build injects the assets and the same validation used by the dashboard.
const progressByteLimit=1500000;
const pagePolicy=[
 "default-src 'none'",
 "script-src 'self' https://www.youtube.com",
 "style-src 'self' 'unsafe-inline'",
 "img-src 'self' https://i.ytimg.com",
 "connect-src 'self'",
 "frame-src https://www.youtube.com",
 "object-src 'none'",
 "base-uri 'none'",
 "form-action 'none'"
].join('; ');
const safeHeaders={'x-content-type-options':'nosniff','referrer-policy':'strict-origin-when-cross-origin'};
async function readProgressJSON(request:Request,limit=progressByteLimit):Promise<BodyResult>{
 const reader=request.body?.getReader();
 if(!reader)return {status:400};
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let bytes=0,text='';
 try{
  while(true){
   const {value,done}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>limit){
    await reader.cancel().catch(()=>{});
    return {status:413};
   }
   text+=decoder.decode(value,{stream:true});
  }
  return {data:JSON.parse(text+decoder.decode())};
 }catch{
  await reader.cancel().catch(()=>{});
  return {status:400};
 }finally{reader.releaseLock()}
}
const sessionCookie='__Host-sid',oauthCookie='__Host-oauth',sessionMs=30*86400000;
const syllabusByteLimit=300000,syllabusSaveLimit=20;
let syllabusIndex:ConceptIndex|null=null;
// Keeps only the report fields validResolutionReport checked, so nothing unvalidated is stored.
const cleanReport=(r:ResolutionReport):ResolutionReport=>({version:1,modules:r.modules,topics:r.topics,warnings:[...r.warnings],
 counts:{resolved:r.counts.resolved,ambiguous:r.counts.ambiguous,unknown:r.counts.unknown},
 items:r.items.map(i=>({module:i.module,code:i.code,phrase:i.phrase,status:i.status,matches:i.matches.map(m=>({id:m.id,score:m.score,coverage:m.coverage}))}))});
/** Saved syllabi (WS-D): a signed-in student's resolution reports, Cloudflare mode only. */
async function savedSyllabi(request:Request,url:URL,env:Environment,user:string):Promise<Response>{
 const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{...safeHeaders,'cache-control':'private, no-store'}});
 if(!user)return reply({error:'Sign-in required'},401);
 if(request.headers.get('X-Notebook-Account')!==encodeURIComponent(user))return reply({error:'Account changed'},409);
 if(request.method!=='GET'&&request.headers.get('origin')!==url.origin)return reply({},403);
 if(!env.DB&&!env.HYPERDRIVE)return reply({error:'Storage unavailable'},503);
 const id=url.pathname==='/syllabi'?null:url.pathname.slice('/syllabi/'.length);
 let body:unknown;
 if(id===null&&request.method==='POST'){
  if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')return reply({},415);
  if(Number(request.headers.get('content-length')??0)>syllabusByteLimit)return reply({},413);
  const read=await readProgressJSON(request,syllabusByteLimit);
  if(read.status)return reply({},read.status);
  const {title,report}=(read.data??{}) as {title?:unknown;report?:unknown};
  syllabusIndex??=buildConceptIndex(studyModules,compilerContent.concepts,'cd');
  if(typeof title!=='string'||!title.trim()||title.trim().length>80||!validResolutionReport(report,syllabusIndex))return reply({error:'Invalid syllabus'},400);
  body=[title.trim(),JSON.stringify(cleanReport(report))];
 }
 try{return await withDb(env,async db=>{
  if(id===null&&request.method==='GET')return reply((await db.query(
   'SELECT id, title, report, created_at FROM saved_syllabus WHERE user_id=$1 ORDER BY created_at DESC',[user])).rows
   .map(r=>({id:r.id,title:r.title,report:r.report,savedAt:new Date(r.created_at).toISOString()})));
  if(id===null&&request.method==='POST'){
   // shortcut: the per-user cap is checked in the same statement but not locked, so racing saves can pass it by one or two; fine for a soft cap.
   const row=(await db.query(`INSERT INTO saved_syllabus (user_id, title, report)
    SELECT $1, $2, $3::jsonb WHERE (SELECT count(*) FROM saved_syllabus WHERE user_id=$1) < $4 RETURNING id`,[user,...body as string[],syllabusSaveLimit])).rows[0];
   return row?reply({id:row.id},201):reply({error:'You can keep '+syllabusSaveLimit+' saved syllabi; delete one first.'},409);
  }
  if(id&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)&&request.method==='DELETE')
   return (await db.query('DELETE FROM saved_syllabus WHERE id=$1 AND user_id=$2 RETURNING id',[id,user])).rows.length
    ?new Response(null,{status:204,headers:safeHeaders}):reply({error:'Not found'},404);
  return reply({},id&&request.method!=='DELETE'?405:404);
 })}catch{return reply({error:'Storage unavailable'},503)}
}
const encoder=new TextEncoder();
const b64url=(bytes:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64url=(text:string)=>Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const random=()=>b64url(crypto.getRandomValues(new Uint8Array(32)));
const hmacKey=(secret:string)=>crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
async function sign(secret:string,value:{k:string;exp:number}&Record<string,unknown>){
 const body=b64url(encoder.encode(JSON.stringify(value)));
 return body+'.'+b64url(await crypto.subtle.sign('HMAC',await hmacKey(secret),encoder.encode(body)));
}
// `kind` stops one signed cookie (the sign-in attempt) being replayed as another (the session).
async function unsign(secret:string,kind:string,token:string|undefined):Promise<Record<string,any>|null>{
 const [body,mac,extra]=token?.split('.')??[];
 if(!body||!mac||extra!==undefined)return null;
 try{
  if(!await crypto.subtle.verify('HMAC',await hmacKey(secret),unb64url(mac),encoder.encode(body)))return null;
  const value=JSON.parse(new TextDecoder().decode(unb64url(body)));
  return value?.k===kind&&typeof value.exp==='number'&&value.exp>Date.now()?value:null;
 }catch{return null}
}
const readCookie=(request:Request,name:string)=>request.headers.get('cookie')?.split(/;\s*/).find(c=>c.startsWith(name+'='))?.slice(name.length+1);
const cookie=(name:string,value:string,maxAge:number)=>`${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const localPath=(value:string|null,origin:string)=>{try{const u=new URL(value||'/',origin);return u.origin===origin?u.pathname+u.search+u.hash:'/'}catch{return '/'}};
const redirect=(to:string,...cookies:string[])=>{
 const headers=new Headers({...safeHeaders,location:to,'cache-control':'no-store'});
 for(const c of cookies)headers.append('set-cookie',c);
 return new Response(null,{status:302,headers});
};
async function withDb<T>(env:Environment,run:(db:Queryable)=>Promise<T>):Promise<T>{
 if(env.DB)return run(env.DB);
 if(!env.HYPERDRIVE)throw new Error('No database binding');
 const {Client}=(await import('pg')).default;
 const db=new Client({connectionString:env.HYPERDRIVE.connectionString});
 await db.connect();
 try{return await run(db)}finally{await db.end().catch(()=>{})}
}
// Postgres behind the R2 interface the merge loop already uses: the row version is the ETag.
const postgresProgress=(db:Queryable):ProgressBucket=>({
 get:async user=>{
  const row=(await db.query("SELECT version, json FROM progress_doc WHERE user_id=$1 AND scope='v1'",[user])).rows[0];
  return row?{etag:String(row.version),json:async()=>row.json}:null;
 },
 put:async(user,value,{onlyIf})=>{
  const {rows}='etagMatches' in onlyIf
   ?await db.query("UPDATE progress_doc SET json=$2, version=version+1, updated_at=now() WHERE user_id=$1 AND scope='v1' AND version=$3 RETURNING version",[user,value,Number(onlyIf.etagMatches)])
   :await db.query("INSERT INTO progress_doc (user_id,scope,version,json) VALUES ($1,'v1',1,$2) ON CONFLICT DO NOTHING RETURNING version",[user,value]);
  return rows[0]?{etag:String(rows[0].version)}:null;
 },
 // A saved recall card holds only its latest review; the primary key (user, card, ts) makes re-saves no-ops,
 // so each new review adds one row of spaced-repetition history (design §3.3).
 logReviews:async(user,delta)=>{
  const reviews=Object.entries(delta).filter(([k,v])=>/^recall\/[^/]+\/card\//.test(k)&&v&&typeof v==='object').map(([,v])=>v);
  if(reviews.length)await db.query(`INSERT INTO review_log (user_id,card_slug,ts,rating)
   SELECT $1, r->>'cardId', (r->>'lastReviewed')::bigint, r->>'rating' FROM jsonb_array_elements($2::jsonb) r ON CONFLICT DO NOTHING`,[user,JSON.stringify(reviews)]);
 }
});
async function googleAuth(request:Request,url:URL,env:Environment,secret:string):Promise<Response>{
 const back=localPath(url.searchParams.get('return_to'),url.origin),redirectUri=url.origin+'/auth/callback';
 if(url.pathname==='/auth/logout')return redirect(back,cookie(sessionCookie,'',0));
 if(url.pathname==='/auth/login'){
  const state=random(),verifier=random(),nonce=random();
  const google=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  // `openid` alone: the account is keyed by Google's opaque `sub`; no email or name is requested.
  google.search=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID!,redirect_uri:redirectUri,response_type:'code',scope:'openid',state,nonce,
   code_challenge:b64url(await crypto.subtle.digest('SHA-256',encoder.encode(verifier))),code_challenge_method:'S256'}).toString();
  return redirect(google.href,cookie(oauthCookie,await sign(secret,{k:'oauth',state,verifier,nonce,back,exp:Date.now()+600000}),600));
 }
 const fail=(status:number)=>new Response('Sign-in did not complete. Go back and try again.',{status,headers:{...safeHeaders,'set-cookie':cookie(oauthCookie,'',0)}});
 const attempt=await unsign(secret,'oauth',readCookie(request,oauthCookie)),code=url.searchParams.get('code');
 if(!attempt||!code||url.searchParams.get('state')!==attempt.state)return fail(400);
 const token=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({code,client_id:env.GOOGLE_CLIENT_ID!,
  client_secret:env.GOOGLE_CLIENT_SECRET??'',redirect_uri:redirectUri,grant_type:'authorization_code',code_verifier:attempt.verifier})});
 if(!token.ok)return fail(502);
 // The ID token comes straight from Google's token endpoint over TLS, which OIDC Core 3.1.3.7 accepts in place of a signature check.
 let claims:Record<string,any>;
 try{claims=JSON.parse(new TextDecoder().decode(unb64url(String((await token.json()).id_token).split('.')[1])))}catch{return fail(502)}
 if(!['https://accounts.google.com','accounts.google.com'].includes(claims.iss)||claims.aud!==env.GOOGLE_CLIENT_ID||claims.nonce!==attempt.nonce
  ||!(claims.exp*1000>Date.now())||typeof claims.sub!=='string'||!claims.sub)return fail(400);
 const uid=await withDb(env,async db=>(await db.query(
  'INSERT INTO app_user (google_sub) VALUES ($1) ON CONFLICT (google_sub) DO UPDATE SET google_sub=EXCLUDED.google_sub RETURNING id',[claims.sub])).rows[0].id);
 return redirect(attempt.back,cookie(oauthCookie,'',0),cookie(sessionCookie,await sign(secret,{k:'sid',uid,exp:Date.now()+sessionMs}),sessionMs/1000));
}
export default {async fetch(request:Request,env:Environment):Promise<Response>{
 const url=new URL(request.url);
 const google=Boolean(env.GOOGLE_CLIENT_ID);
 if(['/auth/login','/auth/logout','/auth/callback'].includes(url.pathname)){
  if(request.method!=='GET')return new Response(null,{status:405,headers:{...safeHeaders,allow:'GET'}});
  // ChatGPT Sites signs users in and out at its own routes.
  if(!google)return redirect((url.pathname==='/auth/logout'?'/signout-with-chatgpt':'/signin-with-chatgpt')+'?return_to='+encodeURIComponent(localPath(url.searchParams.get('return_to'),url.origin)));
  // Without either secret the Google round trip can only fail at the token exchange, so stop before sending users to Google.
  if(!env.SESSION_SECRET||!env.GOOGLE_CLIENT_SECRET)return new Response('Sign-in is not configured',{status:503,headers:safeHeaders});
  try{return await googleAuth(request,url,env,env.SESSION_SECRET)}catch{return new Response('Sign-in is unavailable',{status:503,headers:safeHeaders})}
 }
 const user:string=google
  ?(env.SESSION_SECRET&&(await unsign(env.SESSION_SECRET,'sid',readCookie(request,sessionCookie)))?.uid)||''
  :request.headers.get('oai-authenticated-user-id')||'';
 // Saved syllabi need Postgres, so ChatGPT Sites mode serves them as unknown paths.
 if(google&&(url.pathname==='/syllabi'||url.pathname.startsWith('/syllabi/')))return savedSyllabi(request,url,env,user);
 if(url.pathname!=='/progress'){
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...safeHeaders,allow:'GET, HEAD'}});
  const path=url.pathname==='/'?'/index.html':(assetAliases[url.pathname]??url.pathname);
  if(!Object.hasOwn(assets,path))return new Response('Page not found',{status:404,headers:safeHeaders});
  const type=/\.m?js$/.test(path)?'text/javascript':path.endsWith('.css')?'text/css':'text/html';
  if(path==='/index.html'){
   const html=assets[path].replace('name="notebook-account" content=""','name="notebook-account" content="'+encodeURIComponent(user)+'"');
   return new Response(request.method==='HEAD'?null:html,{headers:{...safeHeaders,'content-type':'text/html; charset=utf-8','cache-control':'private, no-store','content-security-policy':pagePolicy}});
  }
  return new Response(request.method==='HEAD'?null:assets[path],{headers:{...safeHeaders,'content-type':type+'; charset=utf-8','cache-control':'no-cache'}})
 }
 const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{...safeHeaders,'cache-control':'private, no-store'}});

 if(!user)return reply({error:'Sign-in required'},401);
 if(request.headers.get('X-Notebook-Account')!==encodeURIComponent(user))return reply({error:'Account changed'},409);
 const objectKey=google?user:'progress/v1/'+encodeURIComponent(user);
 const handle=async(store:ProgressBucket):Promise<Response>=>{
  if(request.method==='GET'){const obj=await store.get(objectKey);return reply(migrate(obj?await obj.json():{}))}
  if(request.method!=='PATCH')return reply({},405);
  if(request.headers.get('origin')!==url.origin)return reply({},403);
  if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')return reply({},415);
  const suppliedLength=request.headers.get('content-length');
  if(suppliedLength&&Number(suppliedLength)>progressByteLimit)return reply({},413);
  const body=await readProgressJSON(request);
  if(body.status)return reply({},body.status);
  const delta=migrate(body.data);
  if(!valid(delta,true))return reply({},400);
  for(const [key,value] of Object.entries(delta))if(key.startsWith('recall/')&&key.includes('/card/')&&value&&typeof value==='object'&&'userId' in value)
   value.userId=encodeURIComponent(user);
  for(let i=0;i<5;i++){
   const obj=await store.get(objectKey);
   const prior=migrate(obj?await obj.json():{});
   const source=prior as Record<string,unknown>|null;
   const merged=request.headers.get('X-Import-Guest')==='1'?{...delta,...source}:{...source,...delta};
   const saved=await store.put(objectKey,JSON.stringify(merged),{onlyIf:obj?{etagMatches:obj.etag}:{etagDoesNotMatch:'*'}});
   if(saved){await store.logReviews?.(objectKey,delta);return reply(merged)}
  }return reply({},409)
 };
 try{
  // One database connection for the whole request, merge retries included.
  if(google)return env.DB||env.HYPERDRIVE?await withDb(env,db=>handle(postgresProgress(db))):reply({error:'Storage unavailable'},503);
  return env.BUCKET?await handle(env.BUCKET):reply({error:'Storage unavailable'},503);
 }catch{return reply({error:'Storage unavailable'},503)}
}}
