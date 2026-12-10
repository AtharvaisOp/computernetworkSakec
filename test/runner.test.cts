// WS-A internal job API for the Render runner (design §6.3, §9): signing, leases, checkpoints.
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

const root=join(__dirname,'../..');
const vector=JSON.parse(readFileSync(join(root,'test/fixtures/runner-signing-v1.json'),'utf8'));
const origin='https://planner.test';

async function setup(secret=vector.secret){
 const {PGlite}=await import('@electric-sql/pglite');
 const {migrate}=await import('../scripts/db/db.cjs');
 const worker=(await import('data:text/javascript;base64,'+readFileSync(join(root,'dist/server/index.js')).toString('base64'))).default;
 const db=new PGlite();await migrate(db);
 const env={GOOGLE_CLIENT_ID:'client-1',GOOGLE_CLIENT_SECRET:'s',SESSION_SECRET:'test-session-secret-0123456789abcdef',RUNNER_SECRET:secret,DB:db};
 // Signs like the runner must: see test/fixtures/runner-signing-v1.json.
 const call=(method:string,path:string,data?:unknown,opts:{timestamp?:string;headers?:Record<string,string>;signWith?:string}={})=>{
  const body=data===undefined?'':typeof data==='string'?data:JSON.stringify(data);
  const timestamp=opts.timestamp??String(Math.floor(Date.now()/1000));
  const nonce=randomBytes(16).toString('base64url');
  const signature=createHmac('sha256',opts.signWith??vector.secret).update([method,path,timestamp,nonce,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
  return worker.fetch(new Request(origin+path,{method,headers:{'x-runner-timestamp':timestamp,'x-runner-nonce':nonce,'x-runner-signature':signature,...opts.headers},...(body?{body}:{})}),env) as Promise<Response>;
 };
 const addJob=async(input:unknown={concepts:['tcp']})=>(await db.query<{id:string}>("INSERT INTO job (kind, input) VALUES ('concept_content', $1) RETURNING id",[JSON.stringify(input)])).rows[0].id;
 const expire=(id:string)=>db.query("UPDATE job SET lease_until=now()-interval '1 second' WHERE id=$1",[id]);
 return {worker,db,env,call,addJob,expire};
}
const sha=(n:number)=>String(n).padStart(64,'0');

test('the published signing example is accepted once, and anything else unsigned is refused', async () => {
 const {worker,env,call}=await setup();
 const request=(headers:Record<string,string>={},body=vector.body)=>worker.fetch(new Request(origin+vector.path,{method:vector.method,body,
  headers:{'x-runner-timestamp':vector.timestamp,'x-runner-nonce':vector.nonce,'x-runner-signature':vector.signature,...headers}}),env) as Promise<Response>;
 assert.equal(createHash('sha256').update(vector.body).digest('hex'),vector.bodySha256);
 const realNow=Date.now;Date.now=()=>Number(vector.timestamp)*1000+30000;
 try{
  assert.equal((await request()).status,204,'the example verifies; no jobs queued');
  assert.equal((await request()).status,409,'each nonce is accepted only once');
  assert.equal((await request({'x-runner-nonce':'nonce-0123456789abcdeX'})).status,401,'the nonce is signed');
  assert.equal((await request({},'{"x":1}')).status,401,'a changed body breaks the signature');
  assert.equal((await request({origin})).status,403,'browser requests are refused');
  assert.equal((await request({'sec-fetch-site':'same-origin'})).status,403);
  assert.equal((await request({'x-runner-nonce':''})).status,401,'a nonce is required');
 }finally{Date.now=realNow}
 assert.equal((await request()).status,401,'a timestamp more than 60 s off is refused');
 assert.equal((await call('POST','/internal/jobs/claim',{},{signWith:'wrong-secret'})).status,401);
 assert.equal((await call('GET','/internal/jobs/claim')).status,405);
 assert.equal((await call('POST','/internal/nothing',{})).status,404);
 assert.equal((await call('POST','/internal/jobs/claim','not json')).status,400);
 const off=await setup('');
 assert.equal((await off.call('POST','/internal/jobs/claim',{})).status,503,'no RUNNER_SECRET, no runner API');
});

test('a runner killed mid-job resumes from its checkpoints without duplicates, and the dead runner cannot write', async () => {
 const {db,call,addJob,expire}=await setup();
 const id=await addJob();
 const first=await (await call('POST','/internal/jobs/claim',{})).json();
 assert.equal(first.job.id,id);assert.equal(first.job.attempt,1);assert.deepEqual(first.job.input,{concepts:['tcp']});assert.deepEqual(first.stepsDone,[]);
 assert.equal((await call('POST','/internal/jobs/claim',{})).status,204,'a leased job is not handed out twice');
 const step={attempt:1,input_sha256:sha(1),output:{notes:'first'},model:'m',tokens_in:10,tokens_out:20,ms:5};
 assert.equal((await call('PUT',`/internal/jobs/${id}/steps/notes`,step)).status,204);
 assert.equal((await call('POST',`/internal/jobs/${id}/heartbeat`,{attempt:1,spend:{tokens:30}})).status,204);
 // The runner dies (Render sleep, OOM, deploy): its lease runs out and the next claim resumes the job.
 await expire(id);
 const second=await (await call('POST','/internal/jobs/claim',{})).json();
 assert.equal(second.job.attempt,2);
 assert.deepEqual(second.stepsDone,[{step:'notes',input_sha256:sha(1),output:{notes:'first'}}]);
 assert.equal((await call('PUT',`/internal/jobs/${id}/steps/cards`,{...step,input_sha256:sha(2)})).status,409,'the old attempt lost its lease');
 assert.equal((await call('POST',`/internal/jobs/${id}/finish`,{attempt:1,status:'done'})).status,409);
 // Replaying a stored step is accepted but never overwrites or duplicates it.
 assert.equal((await call('PUT',`/internal/jobs/${id}/steps/notes`,{...step,attempt:2,output:{notes:'second'}})).status,204);
 assert.equal((await call('PUT',`/internal/jobs/${id}/steps/cards`,{attempt:2,input_sha256:sha(2),output:[1,2]})).status,204);
 const rows=(await db.query<{step:string;output:unknown}>('SELECT step, output FROM job_step WHERE job_id=$1 ORDER BY step',[id])).rows;
 assert.deepEqual(rows.map(r=>[r.step,r.output]),[['cards',[1,2]],['notes',{notes:'first'}]]);
 assert.equal((await call('POST',`/internal/jobs/${id}/finish`,{attempt:2,status:'done'})).status,204);
 assert.equal((await call('POST','/internal/jobs/claim',{})).status,204,'a finished job is never claimed again');
 const job=(await db.query<{status:string;spend:unknown;lease_until:unknown}>('SELECT status, spend, lease_until FROM job WHERE id=$1',[id])).rows[0];
 assert.deepEqual([job.status,job.spend,job.lease_until],['done',{tokens:30},null]);
});

test('a job fails after 3 attempts, bad writes are refused, and the cron requeues jobs parked on a daily cap', async () => {
 const {worker,db,env,call,addJob,expire}=await setup();
 const id=await addJob();
 for(let n=1;n<=3;n++){assert.equal((await (await call('POST','/internal/jobs/claim',{})).json()).job.attempt,n);await expire(id)}
 assert.equal((await call('POST','/internal/jobs/claim',{})).status,204);
 assert.deepEqual((await db.query('SELECT status, reason FROM job WHERE id=$1',[id])).rows[0],{status:'failed',reason:'Gave up after 3 attempts'});

 const other=await addJob();
 await call('POST','/internal/jobs/claim',{});
 for(const bad of [{input_sha256:sha(1),output:1},{attempt:1,input_sha256:'abc',output:1},{attempt:1,input_sha256:sha(1)},{attempt:1,input_sha256:sha(1),output:1,tokens_in:-1}])
  assert.equal((await call('PUT',`/internal/jobs/${other}/steps/notes`,bad)).status,400,JSON.stringify(bad));
 assert.equal((await call('PUT',`/internal/jobs/${other}/steps/Bad-Step`,{attempt:1,input_sha256:sha(1),output:1})).status,404);
 assert.equal((await call('POST',`/internal/jobs/${other}/finish`,{attempt:1,status:'published'})).status,400,'a job can never publish');
 assert.equal((await call('POST',`/internal/jobs/${other}/finish`,{attempt:1,status:'waiting',reason:'OpenRouter daily cap'})).status,204);
 const realFetch=globalThis.fetch;globalThis.fetch=async()=>{throw new Error('offline')};
 try{await worker.scheduled({},env)}finally{globalThis.fetch=realFetch}
 assert.deepEqual((await db.query('SELECT status, attempts FROM job WHERE id=$1',[other])).rows[0],{status:'queued',attempts:0});
 assert.equal((await (await call('POST','/internal/jobs/claim',{})).json()).job.id,other);
});

test('a runner stores a checked concept draft once per job, only while it holds the lease', async () => {
 const {db,call,addJob,expire}=await setup();
 const id=await addJob();
 await call('POST','/internal/jobs/claim',{});
 const note={summary:'A socket is an endpoint.',key_points:['IP address plus port','socket, bind, listen, accept'],formula:null,common_exam_question:'Describe the socket calls.'};
 const draft={attempt:1,concept:'berkeley-sockets',module:'Transport Layer',prompt_version:'notes.v1+cards.v1',model:'m',note,
  cards:[{kind:'definition',front:'What is a socket?',back:'A communication endpoint.',nli:0.97}],dropped:[{front:'Where are the docs?',reason:'contains a link or HTML'}]};
 const path=`/internal/jobs/${id}/drafts/content`;
 assert.equal((await call('PUT',path,draft)).status,204);
 assert.equal((await call('PUT',path,{...draft,module:'Changed on replay'})).status,204,'a replayed write is accepted');
 const rows=(await db.query<{module:string;status:string;cards:unknown}>('SELECT module, status, cards FROM content_draft WHERE job_id=$1',[id])).rows;
 assert.deepEqual(rows,[{module:'Transport Layer',status:'draft',cards:draft.cards}],'one draft, never overwritten, never published');
 for(const bad of [
  {...draft,concept:'Bad Id'},
  {...draft,note:{...note,summary:'See https://example.com'}},
  {...draft,note:{...note,key_points:[]}},
  {...draft,cards:[{kind:'trivia',front:'Q?',back:'A'}]},
  {...draft,cards:[{kind:'why',front:'<b>Q</b>?',back:'A'}]},
  {...draft,cards:[{kind:'why',front:'Q?',back:'A',nli:2}]},
  {...draft,cards:Array(6).fill(draft.cards[0])},
 ])assert.equal((await call('PUT',path,bad)).status,400,JSON.stringify(bad).slice(0,80));
 assert.equal((await call('POST',path,draft)).status,405);
 await expire(id);
 assert.equal((await call('PUT',path,{...draft,concept:'tcp-timers'})).status,409,'a runner that lost its lease cannot write drafts');
});
