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
 const engine=['resolve/index-format.js','resolve/parse.js','resolve/match.js'].reduce((s,p)=>s+size(p),0),ui=size('syllabus-ui.js');
 const pdf=size('pdf.min.mjs')+size('pdf.worker.min.mjs');
 const bundle=gzipSync(readFileSync(dist('server/index.js'))).length;
 t.diagnostic(`engine ${engine} B · page UI ${ui} B · pdf.js ${pdf} B · Worker bundle ${bundle} B gzipped`);
 assert.ok(engine<=16*1024,`engine ${engine}`);
 assert.ok(ui<=24*1024,`page UI ${ui}`);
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

// WS-F: "Find videos". YouTube is stubbed; the stub records every call so quota use is checked too.
function stubYouTube(videos:Record<string,{title:string;kids?:boolean;duration?:string}>,order:string[]){
 const calls:URL[]=[];
 const real=globalThis.fetch;
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  const u=new URL(String(input instanceof Request?input.url:input));
  if(u.hostname!=='www.googleapis.com')return real(input);
  calls.push(u);
  if(u.searchParams.get('key')!=='yt-key')return new Response('{}',{status:403});
  if(u.pathname.endsWith('/search'))return Response.json({items:order.map(id=>({id:{kind:'youtube#video',videoId:id},snippet:{title:'escaped &amp; '+id,channelTitle:'C'}}))});
  return Response.json({items:u.searchParams.get('id')!.split(',').filter(id=>videos[id]).map(id=>({id,
   snippet:{title:videos[id].title,channelTitle:'Chan '+id},contentDetails:{duration:videos[id].duration??'PT1H2M3S'},status:{embeddable:true,madeForKids:videos[id].kids??false}}))});
 }) as typeof fetch;
 return {calls,restore:()=>{globalThis.fetch=real}};
}
const vid=(n:number)=>('video'+n).padEnd(11,'x');

test('Find videos shows YouTube results unmodified, caches them per query and keeps a daily cap', async () => {
 const {db,env,user}=await savedSetup();
 const alice=await user('alice');
 assert.equal((await alice('GET','/videos/search?q=berkeley sockets')).status,503,'no API key yet');
 Object.assign(env,{YOUTUBE_API_KEY:'yt-key'});
 const yt=stubYouTube({[vid(1)]:{title:'B <one>'},[vid(2)]:{title:'A two',kids:true,duration:'PT4M5S'},[vid(3)]:{title:'C three'}},[vid(3),vid(1),vid(2)]);
 try{
  const res=await alice('GET','/videos/search?q='+encodeURIComponent('  Berkeley   SOCKETS '));
  assert.equal(res.status,200);
  const {results}=await res.json();
  assert.deepEqual(results.map((r:FoundVideo)=>r.id),[vid(3),vid(1),vid(2)],'YouTube order, nothing dropped or re-ranked');
  assert.deepEqual(results[2],{id:vid(2),title:'A two',channel:'Chan '+vid(2),duration:245,madeForKids:true,embeddable:true});
  assert.equal(results[1].duration,3723);
  const search=yt.calls[0];
  assert.deepEqual(Object.fromEntries(['part','type','videoEmbeddable','relevanceLanguage','maxResults','q'].map(k=>[k,search.searchParams.get(k)])),
   {part:'snippet',type:'video',videoEmbeddable:'true',relevanceLanguage:'en',maxResults:'10',q:'berkeley sockets lecture'});
  assert.equal(yt.calls[1].searchParams.get('id'),[vid(3),vid(1),vid(2)].join(','),'one videos.list call for the Made-for-Kids lookup');
  assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM video')).rows[0].n,3);
  const again=await (await alice('GET','/videos/search?q=berkeley%20sockets')).json();
  assert.deepEqual(again.results,results);
  assert.equal(yt.calls.length,2,'the repeat was served from the cache');

  await db.query("INSERT INTO search_cache (query_norm, results) SELECT 'q'||g, '[]' FROM generate_series(1,79) g");
  assert.equal((await alice('GET','/videos/search?q=new topic')).status,429,'80 new searches a day at most');
  assert.equal(yt.calls.length,2);
  await db.query("DELETE FROM search_cache WHERE query_norm LIKE 'q%'");
  Object.assign(env,{YOUTUBE_API_KEY:'wrong'});
  const failed=await alice('GET','/videos/search?q=other topic');
  assert.equal(failed.status,502);
  assert.doesNotMatch(await failed.text(),/wrong|yt-key/);
 }finally{yt.restore()}
 assert.equal((await alice('GET','/videos/search?q=x')).status,400);
 assert.equal((await alice('POST','/videos/search?q=xyz',{})).status,405);
});

test('a student picks one searched video per uncovered topic of their own saved syllabus', async () => {
 const {db,env,user,report}=await savedSetup();
 Object.assign(env,{YOUTUBE_API_KEY:'yt-key'});
 const alice=await user('alice'),bob=await user('bob');
 const unknown=report.items.findIndex((i:ResolutionItem)=>i.status==='unknown');
 assert.ok(unknown>=0);
 const {id}=await (await alice('POST','/syllabi',{title:'CN',report})).json();
 const picks=()=>alice('GET').then(r=>r.json()).then(list=>list[0].picks);
 assert.equal((await alice('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:vid(1)})).status,400,'only a video a search returned');
 const yt=stubYouTube({[vid(1)]:{title:'Sockets <b>'}},[vid(1)]);
 try{await alice('GET','/videos/search?q=berkeley sockets')}finally{yt.restore()}
 assert.equal((await bob('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:vid(1)})).status,404,'not your syllabus');
 assert.equal((await alice('PUT',`/syllabi/${id}/picks`,{item:report.items.length,videoId:vid(1)})).status,400);
 assert.equal((await alice('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:'bad id"><x'})).status,400);
 assert.equal((await alice('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:vid(1)},{origin:'https://evil.test'})).status,403);
 assert.equal((await alice('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:vid(1)})).status,204);
 assert.deepEqual(await picks(),{[unknown]:{id:vid(1),title:'Sockets <b>',channel:'Chan '+vid(1),duration:3723,madeForKids:false}});
 assert.equal((await alice('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:null})).status,204);
 assert.deepEqual(await picks(),{});
 await alice('PUT',`/syllabi/${id}/picks`,{item:unknown,videoId:vid(1)});
 assert.equal((await alice('DELETE','/syllabi/'+id)).status,204);
 assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM syllabus_pick')).rows[0].n,0,'picks go with their syllabus');
 assert.equal((await alice('PUT','/syllabi/not-a-uuid/picks',{item:0,videoId:null})).status,404);
});

test('the daily cron leaves no YouTube API data 28 days old or older', async () => {
 const {db,env,worker,user,report}=await savedSetup();
 const alice=await user('alice');
 const {id}=await (await alice('POST','/syllabi',{title:'CN',report})).json();
 const age=async(table:string,where:string,days:number)=>db.query(`UPDATE ${table} SET fetched_at=now()-make_interval(days=>${days}) WHERE ${where}`);
 await db.query(`INSERT INTO video (yt_video_id,title,channel) VALUES ('${vid(1)}','picked','c'),('${vid(2)}','picked, gone from YouTube','c'),('${vid(3)}','not picked','c'),('${vid(4)}','fresh','c')`);
 await db.query(`INSERT INTO syllabus_pick (syllabus_id,item,yt_video_id) VALUES ($1,0,'${vid(1)}'),($1,1,'${vid(2)}')`,[id]);
 await db.query(`INSERT INTO search_cache (query_norm,results) VALUES ('old','[]'),('new','[]')`);
 await age('video',`yt_video_id IN ('${vid(1)}','${vid(3)}')`,21);
 await age('video',`yt_video_id='${vid(2)}'`,27);
 await age('search_cache',"query_norm='old'",28);
 Object.assign(env,{YOUTUBE_API_KEY:'yt-key'});
 const yt=stubYouTube({[vid(1)]:{title:'picked, renamed'}},[]);
 try{
  await worker.scheduled({},env);
  assert.deepEqual(yt.calls.map(u=>u.searchParams.get('id')?.split(',').sort().join(',')),[[vid(1),vid(2)].join(',')],'one videos.list call for picked stale videos only');
  // A day later the cron runs again: everything it could not refresh is now at the limit.
  await db.query("UPDATE video SET fetched_at=fetched_at-interval '1 day'");
  await worker.scheduled({},env);
 }finally{yt.restore()}
 const rows=(await db.query('SELECT yt_video_id, title FROM video ORDER BY yt_video_id')).rows;
 assert.deepEqual(rows,[{yt_video_id:vid(1),title:'picked, renamed'},{yt_video_id:vid(3),title:'not picked'},{yt_video_id:vid(4),title:'fresh'}]);
 assert.deepEqual((await db.query('SELECT query_norm FROM search_cache')).rows,[{query_norm:'new'}]);
 for(const t of ['video','search_cache'])
  assert.equal((await db.query<{n:number}>(`SELECT count(*)::int AS n FROM ${t} WHERE fetched_at <= now() - interval '28 days'`)).rows[0].n,0,t);
 const picks=(await (await alice('GET')).json())[0].picks;
 assert.equal(picks[1].id,vid(2),'a pick keeps its video ID');
 assert.equal(picks[1].title,null,'but not stale YouTube metadata');
 // An outage still deletes: a failed refresh never keeps data past the limit.
 await db.query("UPDATE video SET fetched_at=now()-interval '28 days'");
 Object.assign(env,{YOUTUBE_API_KEY:'wrong'});
 await worker.scheduled({},env);
 assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM video')).rows[0].n,0);
});

test('video results and picks render escaped, with YouTube attribution', () => {
 const html=run('syllabusVideosHTML')([{id:vid(1),title:'<img src=x onerror=alert(1)>',channel:'Ch "1"',duration:65,madeForKids:true,embeddable:true}],4) as string;
 assert.match(html,/Results from YouTube, in YouTube's order/);
 assert.match(html,/href="https:\/\/www\.youtube\.com\/t\/terms"/);
 assert.match(html,/&#60;img src=x onerror=alert\(1\)&#62;/);
 assert.doesNotMatch(html,/<img src=x/);
 assert.match(html,/Ch &#34;1&#34; · 1:05 · Made for kids/);
 assert.match(html,new RegExp('data-pick="'+vid(1)+'" data-item="4"'));
 assert.doesNotMatch(html,/safe|suitable/i);
 const page=(picks:unknown)=>run(`(picks=>{const index=buildConceptIndex(studyModules,compilerContent.concepts,'cd');
  return syllabusReportHTML(resolveSyllabus(['Module Content Hrs','4 Transport Layer 6','4.1 TCP timers, Berkeley Sockets'].join('\\n'),index),index,studyModules,picks)})`)(picks) as string;
 assert.doesNotMatch(page(null),/data-find/,'an unsaved result cannot keep picks');
 const saved=page({1:{id:vid(2),title:'</a><script>',channel:'C',duration:3600,madeForKids:false}});
 assert.equal((saved.match(/data-find=/g)??[]).length,1,'only the uncovered topic offers videos');
 assert.match(saved,/<b>Your pick<\/b>: <a href="https:\/\/www\.youtube\.com\/watch\?v=video2xxxxx" target="_blank" rel="noopener">&#60;\/a&#62;&#60;script&#62;<\/a> <small>C · 1:00:00<\/small>/);
 assert.match(saved,/Change video/);
});

// WS-F slice 2: Made-for-Kids lookup for every embedded lecture, tracking off for those, per-student search cap.
test('the cron looks up Made-for-Kids for every curated lecture and the player list exposes only those', async () => {
 const {db,env,worker}=await savedSetup();
 const {loadContent,seed}=await import('../scripts/seed/seed.cjs');
 await seed(db as never,loadContent());
 const curated=(await db.query<{id:string}>('SELECT DISTINCT yt_video_id AS id FROM playlist_item ORDER BY 1')).rows.map(r=>r.id);
 assert.ok(curated.length>50);
 const kids=curated[3];
 Object.assign(env,{YOUTUBE_API_KEY:'yt-key'});
 const yt=stubYouTube(Object.fromEntries(curated.map(id=>[id,{title:'T '+id,kids:id===kids}])),[]);
 try{
  await worker.scheduled({},env);
  assert.equal(yt.calls.length,Math.ceil(curated.length/50),'50 IDs per videos.list call');
  await worker.scheduled({},env);
  assert.equal(yt.calls.length,Math.ceil(curated.length/50),'fresh lookups are not repeated');
 }finally{yt.restore()}
 assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM video WHERE made_for_kids IS NOT NULL')).rows[0].n,curated.length);
 const res=await worker.fetch(new Request('https://planner.test/videos/kids'),env);
 assert.equal(res.status,200);
 assert.match(res.headers.get('cache-control')??'',/public/);
 assert.deepEqual(await res.json(),{madeForKids:[kids]});
 assert.deepEqual(await (await worker.fetch(new Request('https://planner.test/videos/kids'),{})).json(),{madeForKids:[]},'ChatGPT Sites mode: an empty list');
});

test('Made-for-Kids lectures embed from the no-cookie host without the player API', () => {
 const lecture=run('studyModules.m3.lectures[0]') as Lecture;
 const normal=new URL(run('youtubeEmbed')(lecture,'https://planner.test',0));
 const kids=new URL(run('youtubeEmbed')(lecture,'https://planner.test',0,true));
 assert.equal(normal.hostname,'www.youtube.com');
 assert.equal(normal.searchParams.get('enablejsapi'),'1');
 assert.equal(kids.hostname,'www.youtube-nocookie.com');
 assert.equal(kids.searchParams.get('enablejsapi'),null);
 assert.equal(kids.searchParams.get('origin'),null);
 assert.equal(kids.pathname,normal.pathname);
 assert.equal(kids.searchParams.get('start'),normal.searchParams.get('start'));
});

test('each student gets at most 15 new video searches a day; cached ones are free', async () => {
 const {env,user}=await savedSetup();
 Object.assign(env,{YOUTUBE_API_KEY:'yt-key'});
 const alice=await user('alice'),bob=await user('bob');
 const yt=stubYouTube({[vid(1)]:{title:'one'}},[vid(1)]);
 try{
  for(let i=0;i<15;i++)assert.equal((await alice('GET','/videos/search?q=topic '+i)).status,200);
  assert.equal((await alice('GET','/videos/search?q=topic 0')).status,200,'a cached search does not count');
  const over=await alice('GET','/videos/search?q=topic 99');
  assert.equal(over.status,429);
  assert.match((await over.json()).error,/15 video searches/);
  assert.equal((await bob('GET','/videos/search?q=topic 99')).status,200,'other students are unaffected');
  assert.equal(yt.calls.filter(u=>u.pathname.endsWith('/search')).length,16);
 }finally{yt.restore()}
});

test('a pick plays in the site from the no-cookie host, without the player API, escaped', () => {
 const html=run('syllabusPlayerHTML')('Berkeley <Sockets>',{id:vid(2),title:'"><script>x</script>',channel:'C',duration:65,madeForKids:true}) as string;
 const src=/<iframe id="pickFrame" src="([^"]+)"/.exec(html)?.[1].replaceAll('&#38;','&');
 assert.ok(src);
 const url=new URL(src);
 assert.equal(url.hostname,'www.youtube-nocookie.com');
 assert.equal(url.pathname,'/embed/'+vid(2));
 assert.equal(url.searchParams.get('enablejsapi'),null);
 assert.doesNotMatch(html,/<script>/);
 assert.match(html,/Your pick · Berkeley &#60;Sockets&#62;/);
 assert.match(html,/C · 1:05 · Made for kids/);
 assert.match(html,/href="https:\/\/www\.youtube\.com\/watch\?v=video2xxxxx"/);
 const stale=run('syllabusPlayerHTML')('t',{id:vid(2),title:null,channel:null,duration:null,madeForKids:null}) as string;
 assert.match(stale,/<h2 id="pickTitle" tabindex="-1">YouTube video<\/h2>/,'metadata the cron removed is not shown');
});
