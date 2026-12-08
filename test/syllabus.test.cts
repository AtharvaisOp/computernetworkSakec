export {};
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {createContext,runInContext} from 'node:vm';
import {gzipSync} from 'node:zlib';

// WS-D slice 2: the "My syllabus" page, the shipped resolve scripts and pdf.js, and their size budgets.
const root=join(__dirname,'../..'), dist=(p:string)=>join(root,'dist',p);
const ctx=createContext({URL,URLSearchParams});
for(const x of ['data','m4-data','compiler-content','compiler-lectures','compiler','schema','resolve/index-format','resolve/parse','resolve/match','syllabus-ui']){
 const filename=join(root,'.build/src',x+'.js');
 runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const run=(code:string)=>runInContext(code,ctx);
const report=(text:string)=>run(`(text=>{const index=buildConceptIndex(studyModules,compilerContent.concepts,'cd');
 return syllabusReportHTML(resolveSyllabus(text,index),index,studyModules)})`)(text) as string;

test('the report shows each phrase with its match and escapes syllabus text', () => {
 const html=report('Module Content Hrs\n4 Transport Layer 6\n4.1 TCP timers, <img src=x onerror=alert(1)>, Berkeley Sockets\n4.2 DNS');
 assert.match(html,/1 module · 2 topics · 2 matched · 0 to choose · 2 not on this site yet/);
 assert.match(html,/<b>4\.1<\/b> TCP timers<\/span><small class="resolveStatus resolved"><b>Matched<\/b>: TCP Timers <small>· Computer Networks M04<\/small>/);
 assert.match(html,/&#60;img src=x onerror=alert\(1\)&#62;/);
 assert.doesNotMatch(html,/<img/);
 assert.match(html,/<b>Not on this site yet<\/b>/);
});

test('parse warnings reach the page and an empty report still renders', () => {
 const html=report('Just some notes without a module table');
 assert.match(html,/0 modules · 0 topics/);
 assert.match(html,/role="alert">No &#34;Module&#34; table header found/);
});

test('a PDF with almost no text per page is treated as scanned', () => {
 const scanned=run('syllabusPdfLooksScanned') as (t:string,p:number)=>boolean;
 assert.equal(scanned('',1),true);
 assert.equal(scanned('x'.repeat(39),1),true);
 assert.equal(scanned('x'.repeat(40),1),false);
 assert.equal(scanned('x'.repeat(100)+' \n'.repeat(500),3),true,'whitespace does not count');
 assert.equal(scanned('Module Content Hrs\n4 Transport Layer 6\n4.1 Transport service primitives',1),false);
});

test('the page, its scripts and pdf.js are served as JavaScript under the same strict policy', async () => {
 const worker=(await import('data:text/javascript;base64,'+readFileSync(dist('server/index.js')).toString('base64'))).default;
 const get=(p:string)=>worker.fetch(new Request('https://notebook.test'+p),{});
 const page=await get('/');
 const html=await page.text();
 assert.match(page.headers.get('content-security-policy')!,/script-src 'self' https:\/\/www\.youtube\.com/);
 assert.match(html,/<section class="wrap syllabusPage" id="syllabusPage" aria-labelledby="syllabusHeading" hidden><\/section>/);
 const scripts=[...html.matchAll(/<script src="([^"]+)"/g)].map(m=>m[1]);
 for(const name of ['resolve/index-format','resolve/parse','resolve/match','syllabus-ui']){
  const src=scripts.find(s=>new RegExp('^/'+name+'-[0-9a-f]{12}\\.js$').test(s));
  assert.ok(src,`${name} is versioned in index.html`);
  assert.ok(scripts.indexOf(src!)<scripts.findIndex(s=>s.startsWith('/app-')),`${name} loads before app.js`);
  const r=await get(src!);
  assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'text/javascript; charset=utf-8');
 }
 for(const p of ['/pdf.min.mjs','/pdf.worker.min.mjs']){
  const r=await get(p);
  assert.equal(r.status,200,p);assert.equal(r.headers.get('content-type'),'text/javascript; charset=utf-8',p);
 }
});

test('the browser engine, pdf.js and the Worker bundle stay within their size budgets', t => {
 const size=(p:string)=>statSync(dist(p)).size;
 const engine=['resolve/index-format.js','resolve/parse.js','resolve/match.js','syllabus-ui.js'].reduce((s,p)=>s+size(p),0);
 const pdf=size('pdf.min.mjs')+size('pdf.worker.min.mjs');
 const bundle=gzipSync(readFileSync(dist('server/index.js'))).length;
 t.diagnostic(`engine ${engine} B · pdf.js ${pdf} B · Worker bundle ${bundle} B gzipped`);
 assert.ok(engine<=24*1024,`engine ${engine}`);
 // pdf.js is downloaded only when a student picks a PDF; the budget stops an accidental non-minified or legacy build.
 assert.ok(pdf<=2*1024*1024,`pdf.js ${pdf}`);
 // Cloudflare's free plan rejects Workers over 3 MB gzipped; keep headroom for content growth.
 assert.ok(bundle<=2.5*1024*1024,`bundle ${bundle}`);
});

// Saved syllabi: Cloudflare mode, Postgres (PGlite here), the same session cookie the worker issues after Google sign-in.
async function savedSetup(){
 const {PGlite}=await import('@electric-sql/pglite');
 const {migrate}=await import('../scripts/db/db.cjs');
 const {createHmac}=await import('node:crypto');
 const worker=(await import('data:text/javascript;base64,'+readFileSync(dist('server/index.js')).toString('base64'))).default;
 const db=new PGlite();await migrate(db);
 const origin='https://planner.test',secret='test-session-secret-0123456789abcdef';
 const env={GOOGLE_CLIENT_ID:'client-1',GOOGLE_CLIENT_SECRET:'s',SESSION_SECRET:secret,DB:db};
 const user=async(sub:string)=>{
  const uid:string=(await db.query<{id:string}>('INSERT INTO app_user (google_sub) VALUES ($1) RETURNING id',[sub])).rows[0].id;
  const body=Buffer.from(JSON.stringify({k:'sid',uid,exp:Date.now()+60000})).toString('base64url');
  const cookie=`__Host-sid=${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`;
  return (method:string,path='/syllabi',data?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request(origin+path,{method,
   headers:{origin,cookie,'x-notebook-account':uid,...(data===undefined?{}:{'content-type':'application/json'}),...headers},
   ...(data===undefined?{}:{body:typeof data==='string'?data:JSON.stringify(data)})}),env) as Promise<Response>;
 };
 const report=JSON.parse(JSON.stringify(run(`text=>resolveSyllabus(text,buildConceptIndex(studyModules,compilerContent.concepts,'cd'))`)(['Module Content Hrs','4 Transport Layer 6','4.1 TCP timers, Berkeley Sockets'].join('\n'))));
 return {worker,db,env,user,report};
}

test('a signed-in student saves, lists and deletes their own syllabi only', async () => {
 const {user,report}=await savedSetup();
 const alice=await user('alice'),bob=await user('bob');
 const created=await alice('POST','/syllabi',{title:'  Computer Network, Sem 5 ',report:{...report,extra:'dropped'}});
 assert.equal(created.status,201);
 const {id}=await created.json();
 const list=await (await alice('GET')).json();
 assert.equal(list.length,1);
 assert.equal(list[0].title,'Computer Network, Sem 5');
 assert.deepEqual(list[0].report,report,'stored report is the validated fields only');
 assert.match(list[0].savedAt,/^\d{4}-\d\d-\d\dT/);
 assert.deepEqual(await (await bob('GET')).json(),[],'other users see nothing');
 assert.equal((await bob('DELETE','/syllabi/'+id)).status,404,'other users cannot delete');
 assert.equal((await alice('DELETE','/syllabi/'+id)).status,204);
 assert.deepEqual(await (await alice('GET')).json(),[]);
 assert.equal((await alice('DELETE','/syllabi/'+id)).status,404);
 assert.equal((await alice('DELETE','/syllabi/not-a-uuid')).status,404);
});

test('saved syllabi reject bad input, cross-site writes and anonymous requests', async () => {
 const {worker,env,user,report}=await savedSetup();
 const alice=await user('alice');
 const bad=structuredClone(report);bad.items[0].matches=[{id:'topic/m9/1',score:1,coverage:1}];bad.items[0].status='resolved';
 assert.equal((await alice('POST','/syllabi',{title:'x',report:bad})).status,400,'unknown catalogue id');
 assert.equal((await alice('POST','/syllabi',{title:' ',report})).status,400,'blank title');
 assert.equal((await alice('POST','/syllabi',{title:'x'.repeat(81),report})).status,400,'long title');
 assert.equal((await alice('POST','/syllabi','{not json')).status,400);
 assert.equal((await alice('POST','/syllabi',{title:'x',report},{'content-type':'text/plain'})).status,415);
 assert.equal((await alice('POST','/syllabi',{title:'x',report},{origin:'https://evil.test'})).status,403);
 assert.equal((await alice('POST','/syllabi',{title:'x',report},{'x-notebook-account':'someone-else'})).status,409);
 assert.equal((await alice('POST','/syllabi',{title:'x'.repeat(10),report,pad:'y'.repeat(300001)})).status,413);
 assert.equal((await worker.fetch(new Request('https://planner.test/syllabi'),env)).status,401);
 assert.equal((await worker.fetch(new Request('https://planner.test/syllabi'),{})).status,404,'ChatGPT Sites mode has no saved syllabi');
 assert.deepEqual(await (await alice('GET')).json(),[],'nothing was stored');
});

test('each student keeps at most 20 saved syllabi', async () => {
 const {user,report}=await savedSetup();
 const alice=await user('alice');
 for(let i=0;i<20;i++)assert.equal((await alice('POST','/syllabi',{title:'S'+i,report})).status,201);
 const full=await alice('POST','/syllabi',{title:'one more',report});
 assert.equal(full.status,409);
 assert.match((await full.json()).error,/20 saved syllabi/);
 assert.equal((await (await alice('GET')).json()).length,20);
});

test('the saved list escapes titles and shows counts', () => {
 const html=run('syllabusSavedHTML')([{id:'a"b',title:'<b>CN</b> & co',savedAt:'2026-12-09T10:00:00Z',report:{counts:{resolved:3,ambiguous:1,unknown:2}}}]) as string;
 assert.match(html,/<b>&#60;b&#62;CN&#60;\/b&#62; &#38; co<\/b>/);
 assert.match(html,/3 matched, 1 to choose, 2 not on site/);
 assert.match(html,/data-open="a&#34;b"/);
 assert.doesNotMatch(html,/<b>CN<\/b>/);
});
