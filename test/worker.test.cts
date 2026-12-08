import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from '../scripts/db/db.cjs';

// Cloudflare mode: Google sign-in and Postgres progress, with Google's token endpoint stubbed.
const root=path.join(__dirname,'../..'), origin='https://planner.test';
const load=async()=>(await import('data:text/javascript;base64,'+readFileSync(path.join(root,'dist/server/index.js')).toString('base64'))).default;
const b64url=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString('base64url');

async function setup(){
 const worker=await load(), db=new PGlite();
 await migrate(db);
 const env={GOOGLE_CLIENT_ID:'client-1',GOOGLE_CLIENT_SECRET:'secret-1',SESSION_SECRET:'test-session-secret-0123456789abcdef',DB:db};
 const get=(p:string,headers:Record<string,string>={})=>worker.fetch(new Request(origin+p,{headers,redirect:'manual'}),env);
 const cookieOf=(r:Response,name:string)=>r.headers.getSetCookie().find(c=>c.startsWith(name+'='))!.split(';')[0];
 async function signIn(sub:string,returnTo='/m3'){
  const login=await get('/auth/login?return_to='+encodeURIComponent(returnTo));
  const google=new URL(login.headers.get('location')!), oauth=cookieOf(login,'__Host-oauth');
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
   assert.equal(String(input),'https://oauth2.googleapis.com/token');
   const body=new URLSearchParams(String(init!.body));
   // PKCE: the verifier Google receives must hash to the challenge sent at login.
   assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'),google.searchParams.get('code_challenge'));
   assert.equal(body.get('client_secret'),'secret-1');
   return Response.json({id_token:'h.'+b64url({iss:'https://accounts.google.com',aud:'client-1',sub,nonce:google.searchParams.get('nonce'),exp:Date.now()/1000+60})+'.s'});
  };
  try{
   const callback=await get(`/auth/callback?code=c&state=${google.searchParams.get('state')}`,{cookie:oauth});
   return {login,google,oauth,callback,sid:callback.status===302?cookieOf(callback,'__Host-sid'):''};
  }finally{globalThis.fetch=realFetch}
 }
 return {worker,db,env,get,signIn};
}

test('Google sign-in uses PKCE with the openid scope only and sets a hardened session cookie', async () => {
 const {get,signIn}=await setup();
 const {login,google,callback,sid}=await signIn('google-sub-1');
 assert.equal(login.status,302);
 assert.equal(google.origin+google.pathname,'https://accounts.google.com/o/oauth2/v2/auth');
 assert.equal(google.searchParams.get('scope'),'openid');
 assert.equal(google.searchParams.get('code_challenge_method'),'S256');
 assert.equal(google.searchParams.get('redirect_uri'),origin+'/auth/callback');
 assert.equal(callback.status,302);
 assert.equal(callback.headers.get('location'),'/m3');
 assert.match(callback.headers.getSetCookie().join('\n'),/__Host-sid=[^;]+; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax/);
 const page=await (await get('/',{cookie:sid})).text();
 assert.match(page,/name="notebook-account" content="[0-9a-f-]{36}"/);
 const again=await signIn('google-sub-1');
 assert.equal(again.sid.split('.')[0].length>0,true);
 assert.equal((await (await get('/',{cookie:again.sid})).text()).match(/notebook-account" content="([^"]+)"/)![1],
  page.match(/notebook-account" content="([^"]+)"/)![1],'the same Google account maps to the same user');
});

test('callback rejects a wrong state, a missing attempt cookie and a token for another client', async () => {
 const {get,signIn,env}=await setup();
 const {google,oauth}=await signIn('google-sub-2');
 assert.equal((await get(`/auth/callback?code=c&state=wrong`,{cookie:oauth})).status,400);
 assert.equal((await get(`/auth/callback?code=c&state=${google.searchParams.get('state')}`)).status,400);
 env.GOOGLE_CLIENT_ID='client-2';
 assert.equal((await signIn('google-sub-2')).callback.status,400,'aud must match this client');
});

test('progress is stored per signed-in user in Postgres; platform headers and forged cookies are ignored', async () => {
 const {worker,env,db,signIn}=await setup();
 const alice=await signIn('alice-sub'), bob=await signIn('bob-sub');
 const uid=async(sid:string)=>(await (await worker.fetch(new Request(origin+'/',{headers:{cookie:sid}}),env)).text()).match(/notebook-account" content="([^"]*)"/)![1];
 const send=async(sid:string,method:string,data?:unknown,extra:Record<string,string>={})=>worker.fetch(new Request(origin+'/progress',{method,
  headers:{origin,'content-type':'application/json',cookie:sid,'x-notebook-account':sid?await uid(sid):'',...extra},...(data?{body:JSON.stringify(data)}:{})}),env);
 assert.equal((await send(alice.sid,'PATCH',{'m3/m3-l01/done':true})).status,200);
 assert.equal((await send(alice.sid,'PATCH',{'m4/m4-l02/done':true})).status,200);
 assert.deepEqual(await (await send(alice.sid,'GET')).json(),{'m3/m3-l01/done':true,'m4/m4-l02/done':true});
 assert.deepEqual(await (await send(bob.sid,'GET')).json(),{});
 assert.equal((await db.query<{version:number}>('SELECT version FROM progress_doc')).rows[0].version,2);
 assert.equal((await send('','GET',undefined,{'oai-authenticated-user-id':'alice'})).status,401);
 const [body,mac]=alice.sid.split('=')[1].split('.');
 const forged=JSON.parse(Buffer.from(body,'base64url').toString());
 forged.uid=await uid(bob.sid);
 assert.equal((await send(`__Host-sid=${b64url(forged)}.${mac}`,'GET')).status,401);
});

test('sign-in reports "not configured" instead of sending users to Google when a secret is missing', async () => {
 const {worker,env}=await setup();
 for(const missing of ['GOOGLE_CLIENT_SECRET','SESSION_SECRET']){
  const r=await worker.fetch(new Request(origin+'/auth/login',{redirect:'manual'}),{...env,[missing]:undefined});
  assert.equal(r.status,503,missing);
  assert.equal(await r.text(),'Sign-in is not configured');
 }
});

test('logout clears the session, return paths stay on this site, and ChatGPT Sites keeps its own routes', async () => {
 const {get}=await setup();
 const out=await get('/auth/logout?return_to=/m4');
 assert.equal(out.headers.get('location'),'/m4');
 assert.match(out.headers.getSetCookie()[0],/^__Host-sid=; Path=\/; Max-Age=0/);
 assert.equal((await get('/auth/logout?return_to=https://evil.test/x')).headers.get('location'),'/');
 const attempt=(await get('/auth/login?return_to=//evil.test')).headers.getSetCookie()[0].split(/[=.;]/)[1];
 assert.equal(JSON.parse(Buffer.from(attempt,'base64url').toString()).back,'/');
 const sites=await (await load()).fetch(new Request(origin+'/auth/login?return_to=/m3'),{});
 assert.equal(sites.headers.get('location'),'/signin-with-chatgpt?return_to=%2Fm3');
});
