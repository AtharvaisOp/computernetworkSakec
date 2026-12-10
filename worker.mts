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
 YOUTUBE_API_KEY?:string; // WS-F video search; unset means "Find videos" answers 503
 RUNNER_SECRET?:string; // HMAC key shared with the Render runner; unset means /internal/* answers 503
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
 "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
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
 const [id=null,sub]=url.pathname==='/syllabi'?[]:url.pathname.slice('/syllabi/'.length).split('/');
 if(id!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))return reply({error:'Not found'},404);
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
 let pick:{item:number;videoId:string|null}|null=null;
 if(id&&sub==='picks'&&request.method==='PUT'){
  if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')return reply({},415);
  const read=await readProgressJSON(request,1000);
  if(read.status)return reply({},read.status);
  const {item,videoId}=(read.data??{}) as {item?:unknown;videoId?:unknown};
  if(!Number.isInteger(item)||(item as number)<0||(item as number)>999||(videoId!==null&&(typeof videoId!=='string'||!/^[\w-]{11}$/.test(videoId))))return reply({error:'Invalid pick'},400);
  pick={item:item as number,videoId:videoId as string|null};
 }
 try{return await withDb(env,async db=>{
  if(id===null&&request.method==='GET'){
   const picks=new Map<string,Record<number,PickedVideo>>();
   for(const p of (await db.query(`SELECT p.syllabus_id, p.item, p.yt_video_id, v.title, v.channel, v.duration_s, v.made_for_kids
    FROM syllabus_pick p JOIN saved_syllabus s ON s.id=p.syllabus_id LEFT JOIN video v ON v.yt_video_id=p.yt_video_id WHERE s.user_id=$1`,[user])).rows)
    picks.set(p.syllabus_id,{...picks.get(p.syllabus_id),[p.item]:{id:p.yt_video_id,title:p.title,channel:p.channel,duration:p.duration_s,madeForKids:p.made_for_kids}});
   return reply((await db.query('SELECT id, title, report, created_at FROM saved_syllabus WHERE user_id=$1 ORDER BY created_at DESC',[user])).rows
    .map(r=>({id:r.id,title:r.title,report:r.report,savedAt:new Date(r.created_at).toISOString(),picks:picks.get(r.id)??{}})));
  }
  if(id===null&&request.method==='POST'){
   // shortcut: the per-user cap is checked in the same statement but not locked, so racing saves can pass it by one or two; fine for a soft cap.
   const row=(await db.query(`INSERT INTO saved_syllabus (user_id, title, report)
    SELECT $1, $2, $3::jsonb WHERE (SELECT count(*) FROM saved_syllabus WHERE user_id=$1) < $4 RETURNING id`,[user,...body as string[],syllabusSaveLimit])).rows[0];
   return row?reply({id:row.id},201):reply({error:'You can keep '+syllabusSaveLimit+' saved syllabi; delete one first.'},409);
  }
  if(id&&!sub&&request.method==='DELETE')
   return (await db.query('DELETE FROM saved_syllabus WHERE id=$1 AND user_id=$2 RETURNING id',[id,user])).rows.length
    ?new Response(null,{status:204,headers:safeHeaders}):reply({error:'Not found'},404);
  if(pick){
   const own=(await db.query("SELECT jsonb_array_length(report->'items') AS n FROM saved_syllabus WHERE id=$1 AND user_id=$2",[id,user])).rows[0];
   if(!own)return reply({error:'Not found'},404);
   if(pick.item>=own.n)return reply({error:'Invalid pick'},400);
   if(pick.videoId===null)await db.query('DELETE FROM syllabus_pick WHERE syllabus_id=$1 AND item=$2',[id,pick.item]);
   else{
    // Only a video a YouTube search returned can be picked, never an ID typed by the client.
    if(!(await db.query('SELECT 1 FROM video WHERE yt_video_id=$1',[pick.videoId])).rows.length)return reply({error:'Search for this topic again, then pick.'},400);
    await db.query(`INSERT INTO syllabus_pick (syllabus_id, item, yt_video_id) VALUES ($1,$2,$3)
     ON CONFLICT (syllabus_id, item) DO UPDATE SET yt_video_id=EXCLUDED.yt_video_id, picked_at=now()`,[id,pick.item,pick.videoId]);
   }
   return new Response(null,{status:204,headers:safeHeaders});
  }
  return reply({},!id||(sub&&sub!=='picks')?404:405);
 })}catch{return reply({error:'Storage unavailable'},503)}
}
// WS-F: YouTube Data API. Results are shown unmodified, in YouTube's order; nothing is ranked or filtered.
// API data is display-only and is refreshed or deleted before it is ytMaxAgeDays old (policy limit: 30).
const ytSearchDailyCap=80; // 100 units each: 8,000 of the default 10,000 daily units, leaving room for videos.list
const ytUserDailyCap=15; // new (uncached) searches per student per day, so one account cannot use the whole cap
const ytMaxAgeDays=28,ytRefreshDays=20;
const ytSeconds=(iso:unknown)=>{const m=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso??''));return m?Number(m[1]??0)*3600+Number(m[2]??0)*60+Number(m[3]??0):null};
async function ytGet(env:Environment,path:string,params:Record<string,string>):Promise<any>{
 const u=new URL('https://www.googleapis.com/youtube/v3/'+path);
 u.search=new URLSearchParams({...params,key:env.YOUTUBE_API_KEY!}).toString();
 const res=await fetch(u);
 if(!res.ok)throw new Error('YouTube API '+res.status);
 return res.json();
}
// videos.list: 1 unit per 50 IDs; supplies duration, embeddability and the Made-for-Kids flag.
async function ytDetails(env:Environment,ids:string[]):Promise<Map<string,any>>{
 const out=new Map<string,any>();
 for(let i=0;i<ids.length;i+=50)for(const v of (await ytGet(env,'videos',{part:'snippet,contentDetails,status',id:ids.slice(i,i+50).join(',')})).items??[])out.set(v.id,v);
 return out;
}
const ytVideo=(id:string,v:any,snippet?:any):FoundVideo=>({id,title:String(v?.snippet?.title??snippet?.title??''),channel:String(v?.snippet?.channelTitle??snippet?.channelTitle??''),
 duration:ytSeconds(v?.contentDetails?.duration),madeForKids:typeof v?.status?.madeForKids==='boolean'?v.status.madeForKids:null,embeddable:typeof v?.status?.embeddable==='boolean'?v.status.embeddable:null});
const ytStore=(db:Queryable,videos:FoundVideo[])=>videos.length?db.query(`INSERT INTO video (yt_video_id, title, channel, duration_s, made_for_kids, embeddable, fetched_at)
 SELECT v->>'id', v->>'title', v->>'channel', (v->>'duration')::int, (v->>'madeForKids')::boolean, (v->>'embeddable')::boolean, now() FROM jsonb_array_elements($1::jsonb) v
 ON CONFLICT (yt_video_id) DO UPDATE SET title=EXCLUDED.title, channel=EXCLUDED.channel, duration_s=EXCLUDED.duration_s,
  made_for_kids=EXCLUDED.made_for_kids, embeddable=EXCLUDED.embeddable, fetched_at=now()`,[JSON.stringify(videos)]):Promise.resolve();
/** "Find videos" for a topic the site does not cover: YouTube's own results, cached and shared per query. */
async function findVideos(request:Request,url:URL,env:Environment,user:string):Promise<Response>{
 const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{...safeHeaders,'cache-control':'private, no-store'}});
 if(!user)return reply({error:'Sign-in required'},401);
 if(request.headers.get('X-Notebook-Account')!==encodeURIComponent(user))return reply({error:'Account changed'},409);
 if(request.method!=='GET')return reply({},405);
 if(!env.YOUTUBE_API_KEY)return reply({error:'Video search is not set up yet.'},503);
 if(!env.DB&&!env.HYPERDRIVE)return reply({error:'Storage unavailable'},503);
 const q=(url.searchParams.get('q')??'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim().slice(0,100);
 if(q.length<2)return reply({error:'Search text missing'},400);
 try{return await withDb(env,async db=>{
  const hit=(await db.query('SELECT results FROM search_cache WHERE query_norm=$1 AND fetched_at > now() - make_interval(days => $2)',[q,ytMaxAgeDays])).rows[0];
  if(hit)return reply({results:hit.results});
  if(Number((await db.query("SELECT count(*) AS n FROM video_search WHERE user_id=$1 AND searched_at > now() - interval '1 day'",[user])).rows[0].n)>=ytUserDailyCap)
   return reply({error:'You have used today\'s '+ytUserDailyCap+' video searches. Try again tomorrow.'},429);
  if(Number((await db.query("SELECT count(*) AS n FROM search_cache WHERE fetched_at > now() - interval '1 day'")).rows[0].n)>=ytSearchDailyCap)
   return reply({error:'Video search has reached today\'s limit. Try again tomorrow.'},429);
  const found:any[]=(await ytGet(env,'search',{part:'snippet',type:'video',videoEmbeddable:'true',relevanceLanguage:'en',maxResults:'10',q:q+' lecture'})).items??[];
  const ids=found.map(f=>f?.id?.videoId).filter((id):id is string=>typeof id==='string'&&/^[\w-]{11}$/.test(id));
  const details=await ytDetails(env,ids);
  const results=ids.map(id=>ytVideo(id,details.get(id),found.find(f=>f.id.videoId===id)?.snippet));
  await ytStore(db,results);
  await db.query('INSERT INTO video_search (user_id) VALUES ($1)',[user]);
  await db.query(`INSERT INTO search_cache (query_norm, results, fetched_at) VALUES ($1,$2::jsonb,now())
   ON CONFLICT (query_norm) DO UPDATE SET results=EXCLUDED.results, fetched_at=now()`,[q,JSON.stringify(results)]);
  return reply({results});
 })}catch{return reply({error:'Video search failed. Try again later.'},502)}
}
/** Curated lecture videos YouTube marks Made for Kids; the player embeds those without its tracking API. Public, like the lectures. */
async function kidsVideos(request:Request,env:Environment):Promise<Response>{
 const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{...safeHeaders,'cache-control':status===200?'public, max-age=3600':'no-store'}});
 if(request.method!=='GET')return reply({},405);
 try{return await withDb(env,async db=>reply({madeForKids:(await db.query(
  'SELECT DISTINCT v.yt_video_id FROM video v JOIN playlist_item p ON p.yt_video_id=v.yt_video_id WHERE v.made_for_kids')).rows.map(r=>r.yt_video_id)}))}
 catch{return reply({error:'Storage unavailable'},503)}
}
// ── Internal job API for the Render runner (design §6.3, §9). Contract version 1. ──
// Every request is signed: hex HMAC-SHA256(RUNNER_SECRET, METHOD + "\n" + path + "\n" + timestamp + "\n" + nonce + "\n" + hex sha256(body)),
// sent as x-runner-signature with x-runner-timestamp (Unix seconds, ±60 s) and x-runner-nonce (16–64 of [A-Za-z0-9_-], fresh per request).
// Each nonce is accepted once. Example: test/fixtures/runner-signing-v1.json.
const runnerLeaseMinutes=5,runnerMaxAttempts=3,runnerBodyLimit=1000000,runnerSkewSeconds=60;
const hex=(bytes:ArrayBuffer)=>[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
async function runnerApi(request:Request,url:URL,env:Environment):Promise<Response>{
 const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{...safeHeaders,'cache-control':'no-store'}});
 const done=()=>new Response(null,{status:204,headers:safeHeaders});
 if(!env.RUNNER_SECRET)return reply({error:'Runner API is not configured'},503);
 // Browsers always send one of these on cross-site requests; the runner never does.
 if(request.headers.has('origin')||request.headers.has('sec-fetch-site'))return reply({},403);
 if(Number(request.headers.get('content-length')??0)>runnerBodyLimit)return reply({},413);
 const body=await request.arrayBuffer();
 if(body.byteLength>runnerBodyLimit)return reply({},413);
 const timestamp=request.headers.get('x-runner-timestamp')??'',nonce=request.headers.get('x-runner-nonce')??'',signature=request.headers.get('x-runner-signature')??'';
 if(!/^\d{1,12}$/.test(timestamp)||Math.abs(Date.now()/1000-Number(timestamp))>runnerSkewSeconds||!/^[\w-]{16,64}$/.test(nonce)||!/^[0-9a-f]{64}$/.test(signature))return reply({error:'Unsigned'},401);
 const message=request.method+'\n'+url.pathname+'\n'+timestamp+'\n'+nonce+'\n'+hex(await crypto.subtle.digest('SHA-256',body));
 if(!await crypto.subtle.verify('HMAC',await hmacKey(env.RUNNER_SECRET),Uint8Array.from(signature.match(/../g)!,h=>parseInt(h,16)),encoder.encode(message)))return reply({error:'Unsigned'},401);
 let data:Record<string,any>={};
 if(body.byteLength){try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body))}catch{return reply({error:'Invalid JSON'},400)}}
 if(!data||typeof data!=='object'||Array.isArray(data))return reply({error:'Invalid JSON'},400);
 const route=/^\/internal\/jobs\/(?:(claim)|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(heartbeat|finish|drafts\/content|steps\/([a-z][a-z0-9_]{0,39})))$/.exec(url.pathname);
 if(!route)return reply({error:'Not found'},404);
 const [,claim,id,action,step]=route;
 const draft=action==='drafts/content';
 if(request.method!==(step||draft?'PUT':'POST'))return reply({},405);
 const attempt=data.attempt;
 if(!claim&&!(Number.isInteger(attempt)&&attempt>=1&&attempt<=runnerMaxAttempts))return reply({error:'attempt missing'},400);
 const count=(v:unknown)=>v===undefined||v===null?null:Number.isInteger(v)&&(v as number)>=0&&(v as number)<2**31?v as number:NaN;
 if(step){
  const nums=['tokens_in','tokens_out','yt_units','ms'].map(k=>count(data[k]));
  if(typeof data.input_sha256!=='string'||!/^[0-9a-f]{64}$/.test(data.input_sha256)||data.output===undefined||nums.some(Number.isNaN)
   ||(data.model!==undefined&&data.model!==null&&(typeof data.model!=='string'||data.model.length>200)))return reply({error:'Invalid step'},400);
 }
 const content=draft?contentDraft(data):null;
 if(draft&&!content)return reply({error:'Invalid draft'},400);
 if(action==='finish'&&(!['done','failed','waiting'].includes(data.status)||(data.reason!==undefined&&data.reason!==null&&(typeof data.reason!=='string'||data.reason.length>500))))
  return reply({error:'Invalid finish'},400);
 if(action==='heartbeat'&&data.spend!==undefined&&(typeof data.spend!=='object'||data.spend===null||Array.isArray(data.spend)||JSON.stringify(data.spend).length>2000))
  return reply({error:'Invalid spend'},400);
 try{return await withDb(env,async db=>{
  await db.query("DELETE FROM internal_nonce WHERE seen_at < now() - interval '5 minutes'");
  if(!(await db.query('INSERT INTO internal_nonce (nonce) VALUES ($1) ON CONFLICT DO NOTHING RETURNING nonce',[nonce])).rows.length)
   return reply({error:'Replayed request'},409);
  if(claim){
   await db.query(`UPDATE job SET status='failed', reason='Gave up after ${runnerMaxAttempts} attempts', lease_until=NULL, updated_at=now()
    WHERE status='running' AND lease_until < now() AND attempts >= $1`,[runnerMaxAttempts]);
   // Oldest claimable job: queued, or running with an expired lease (its runner died); SKIP LOCKED keeps two claims apart.
   const job=(await db.query(`UPDATE job SET status='running', attempts=attempts+1, lease_until=now()+make_interval(mins => $1), updated_at=now()
    WHERE id=(SELECT id FROM job WHERE (status='queued' OR (status='running' AND lease_until < now())) AND attempts < $2
     ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id, kind, input, attempts, lease_until`,[runnerLeaseMinutes,runnerMaxAttempts])).rows[0];
   if(!job)return done();
   const steps=(await db.query('SELECT step, input_sha256, output FROM job_step WHERE job_id=$1 ORDER BY created_at',[job.id])).rows;
   return reply({job:{id:job.id,kind:job.kind,input:job.input,attempt:job.attempts,leaseUntil:new Date(job.lease_until).toISOString()},stepsDone:steps});
  }
  // Every write names its attempt: a runner whose lease expired and was re-claimed is refused.
  const owns=`id=$1 AND status='running' AND attempts=$2 AND lease_until > now()`;
  if(action==='heartbeat')return (await db.query(`UPDATE job SET lease_until=now()+make_interval(mins => $3), spend=coalesce($4::jsonb, spend), updated_at=now() WHERE ${owns} RETURNING id`,
   [id,attempt,runnerLeaseMinutes,data.spend===undefined?null:JSON.stringify(data.spend)])).rows.length?done():reply({error:'Lease lost'},409);
  if(action==='finish')return (await db.query(`UPDATE job SET status=$3, reason=$4, lease_until=NULL, updated_at=now() WHERE ${owns} RETURNING id`,
   [id,attempt,data.status,data.reason??null])).rows.length?done():reply({error:'Lease lost'},409);
  if(!(await db.query(`SELECT 1 FROM job WHERE ${owns}`,[id,attempt])).rows.length)return reply({error:'Lease lost'},409);
  // One draft per (job, concept): a resumed job replaying this write never duplicates or changes it.
  if(content){
   await db.query(`INSERT INTO content_draft (job_id, concept, module, note, cards, dropped, model, prompt_version)
    VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8) ON CONFLICT DO NOTHING`,
    [id,content.concept,content.module,JSON.stringify(content.note),JSON.stringify(content.cards),JSON.stringify(content.dropped),content.model,content.prompt_version]);
   return done();
  }
  // Idempotent: the first output stored for (step, input) wins, so a replayed step never duplicates or overwrites.
  await db.query(`INSERT INTO job_step (job_id, step, input_sha256, output, model, tokens_in, tokens_out, yt_units, ms)
   VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
   [id,step,data.input_sha256,JSON.stringify(data.output),data.model??null,count(data.tokens_in),count(data.tokens_out),count(data.yt_units),count(data.ms)]);
  return done();
 })}catch{return reply({error:'Storage unavailable'},503)}
}
// Generated text is shown to people later: plain text only, no links or HTML (design §8, threat 5). The runner checks the same rules.
const plainText=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/:\/\/|www\.|<[a-z\/!]/i.test(v);
/** A runner's concept draft, re-validated here because the Worker owns what is stored; null if anything is off. */
function contentDraft(d:Record<string,any>){
 const n=d.note,cards=d.cards,dropped=d.dropped;
 if(typeof d.concept!=='string'||!/^[a-z0-9-]{1,64}$/.test(d.concept)||!plainText(d.module,200)||!plainText(d.prompt_version,100))return null;
 if(d.model!==undefined&&d.model!==null&&(typeof d.model!=='string'||d.model.length>200))return null;
 if(!n||typeof n!=='object'||!plainText(n.summary,1200)||!Array.isArray(n.key_points)||n.key_points.length<1||n.key_points.length>6||!n.key_points.every((p:unknown)=>plainText(p,300))
  ||!(n.formula===null||plainText(n.formula,300))||!plainText(n.common_exam_question,300))return null;
 if(!Array.isArray(cards)||cards.length>5||!cards.every((c:any)=>c&&['definition','why','compare','numerical'].includes(c.kind)&&plainText(c.front,200)&&plainText(c.back,400)
  &&(c.nli===undefined||(typeof c.nli==='number'&&c.nli>=0&&c.nli<=1))))return null;
 if(!Array.isArray(dropped)||dropped.length>20||!dropped.every((x:any)=>x&&typeof x.front==='string'&&x.front.length<=400&&typeof x.reason==='string'&&x.reason.length<=100))return null;
 return {concept:d.concept as string,module:d.module.trim() as string,prompt_version:d.prompt_version as string,model:(d.model??null) as string|null,
  note:{summary:n.summary.trim(),key_points:n.key_points.map((p:string)=>p.trim()),formula:n.formula===null?null:n.formula.trim(),common_exam_question:n.common_exam_question.trim()},
  cards:cards.map((c:any)=>({kind:c.kind,front:c.front.trim(),back:c.back.trim(),...(c.nli===undefined?{}:{nli:c.nli})})),
  dropped:dropped.map((x:any)=>({front:x.front,reason:x.reason}))};
}
/** Daily cron: no YouTube API data reaches ytMaxAgeDays in the database (RULES.md 24). */
async function refreshYouTube(env:Environment){
 await withDb(env,async db=>{
  await db.query('DELETE FROM search_cache WHERE fetched_at <= now() - make_interval(days => $1)',[ytMaxAgeDays]);
  await db.query("DELETE FROM video_search WHERE searched_at <= now() - interval '2 days'");
  // Every video the app embeds (curated lectures) or a student picked gets its Made-for-Kids status looked up (RULES.md 25)
  // and refreshed; other search results were only needed while their search was cached.
  const ids=(await db.query(`SELECT id FROM (SELECT yt_video_id AS id FROM syllabus_pick UNION SELECT yt_video_id FROM playlist_item) x
   WHERE id ~ '^[A-Za-z0-9_-]{11}$' AND NOT EXISTS (SELECT 1 FROM video v WHERE v.yt_video_id=x.id AND v.fetched_at > now() - make_interval(days => $1))
   LIMIT 5000`,[ytRefreshDays])).rows.map(r=>r.id as string);
  if(ids.length&&env.YOUTUBE_API_KEY){
   try{const details=await ytDetails(env,ids);await ytStore(db,[...details].map(([id,v])=>ytVideo(id,v)))}
   catch{} // the delete below still runs, so a failed refresh can only remove data, never keep it too long
  }
  // Deleted on YouTube, refresh failed, or never picked: the metadata goes; a pick keeps only its video ID.
  await db.query('DELETE FROM video WHERE fetched_at <= now() - make_interval(days => $1)',[ytMaxAgeDays]);
 });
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
 if(google&&url.pathname==='/videos/search')return findVideos(request,url,env,user);
 // ChatGPT Sites mode has no lookups: an empty list, so the player's request does not 404 on every page.
 // The runner API needs Postgres, so ChatGPT Sites mode serves it as unknown paths.
 if(google&&url.pathname.startsWith('/internal/'))return runnerApi(request,url,env);
 if(url.pathname==='/videos/kids')return google?kidsVideos(request,env):Response.json({madeForKids:[]},{headers:{...safeHeaders,'cache-control':'public, max-age=3600'}});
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
},
async scheduled(_controller:unknown,env:Environment):Promise<void>{
 if(!env.GOOGLE_CLIENT_ID)return;
 // Jobs parked on a provider's daily cap resume after 00:00 UTC with fresh attempts (design §6.3).
 await withDb(env,db=>db.query("UPDATE job SET status='queued', attempts=0, updated_at=now() WHERE status='waiting'"));
 await refreshYouTube(env);
}}
