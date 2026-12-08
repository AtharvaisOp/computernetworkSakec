export {};
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {createContext,runInContext} from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from '../scripts/db/db.cjs';

// WS-C (design §3.3): an old-site backup restored on the new host must give the same study state,
// and its recall reviews must land in review_log.
const root=join(__dirname,'../..'), origin='https://planner.test', secret='test-session-secret-0123456789abcdef';
const ctx=createContext({URL,URLSearchParams});
for(const x of ['data','m4-data','compiler-content','compiler-lectures','compiler','schema','recall-model','quiz-schema','cards']){
 const filename=join(root,'.build/src',x+'.js');
 runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const read=(code:string)=>runInContext(code,ctx);
const plain=(x:unknown)=>JSON.stringify(x);

// The records other tests use as legacy or mixed-version progress, each exported the way the app does: {...defaults, ...record}.
const fixtures:Record<string,unknown>[]=JSON.parse(read(`JSON.stringify([
 {'m3/m3-l01/done':true,'quiz/card/m4-01':[4,2,true],'cd-m2/cd-m2-l01/done':true,lastSubject:'cd',
  [recallKey('cd',compilerContent.quick[0].id)]:scheduleRecall(null,'Easy',1000000000,'guest',compilerContent.quick[0].id)},
 {'m3/mCo7Zg_0PP0/note':'old',[key(lectures.find(l=>l.uid==='m3-l19'),'note')]:'edited after migration','quiz/card/m4-01':[4,3,true],
  [pk('Variable Length Subnet Masking (VLSM)')]:'Practising'},
 {'m4/m4-l11/done':true,'m4/practice/tcp-timers':'Mastered','m4/speed':2,'m4/m4-l11/note':'Résumé · अभ्यास 📘','m4/lastActive':'m4-l11'},
 {[recallSessionKey('cd')]:{title:'Optimization techniques',cards:['cd-optimization-06',retiredCompilerCard,'cd-optimization-08'],index:1,flipped:true},
  ['cd-m4/'+retiredCompilerLecture+'/note']:'keep my notes on this lecture','cd-m4/lastActive':retiredCompilerLecture,
  [recallKey('cd',retiredCompilerCard)]:scheduleRecall(null,'Good',1000000000,'guest',retiredCompilerCard),
  [conceptKey(compilerContent.concepts[0].id)]:true},
].map(record=>({...defaults,...record})))`));

// Everything the dashboard derives from progress: per-module viewing summaries and Compiler Design deck unlocks.
const derived=(record:unknown)=>plain(read(`(record=>({
 summaries:Object.values(studyModules).map(m=>viewingSummary(m,record)),
 unlocks:compilerContent.decks.map(d=>requirementsMet(deckRequirements('cd',d,record))),
}))`)(record));

async function setup(){
 const worker=(await import('data:text/javascript;base64,'+readFileSync(join(root,'dist/server/index.js')).toString('base64'))).default;
 const db=new PGlite();
 await migrate(db);
 const env={GOOGLE_CLIENT_ID:'client-1',SESSION_SECRET:secret,DB:db};
 const uid:string=(await db.query<{id:string}>(`INSERT INTO app_user (google_sub) VALUES ('sub-1') RETURNING id`)).rows[0].id;
 // The session cookie the worker issues after Google sign-in.
 const body=Buffer.from(JSON.stringify({k:'sid',uid,exp:Date.now()+60000})).toString('base64url');
 const cookie=`__Host-sid=${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`;
 const send=(method:string,data?:unknown)=>worker.fetch(new Request(origin+'/progress',{method,
  headers:{origin,cookie,'content-type':'application/json','x-notebook-account':uid},...(data?{body:JSON.stringify(data)}:{})}),env);
 return {db,send,uid};
}

test('every backup fixture restores through the new host with identical study state', async () => {
 for(const [i,backup] of fixtures.entries()){
  const {send,uid}=await setup();
  const data=read('migrate')(backup);  // what the restore button sends
  assert.equal(read('valid')(data,true),true,`fixture ${i} is a valid backup`);
  assert.equal((await send('PATCH',data)).status,200,`fixture ${i} saves`);
  const remote=await (await send('GET')).json();
  // The server stamps each recall review with the signed-in account (worker.mts), and jsonb reorders keys;
  // apart from that the state must match exactly.
  const expected=JSON.parse(plain(read('migrate')(data)));
  for(const [k,v] of Object.entries(expected))if(k.startsWith('recall/')&&k.includes('/card/')&&v)(v as {userId:string}).userId=uid;
  assert.deepEqual(JSON.parse(plain(read('migrate')(remote))),expected,`fixture ${i} state`);
  assert.equal(derived(remote),derived(data),`fixture ${i} summaries and unlocks`);
 }
});

test('recall reviews are expanded into review_log once per review', async () => {
 const {db,send}=await setup();
 const rows=async()=>(await db.query<{card_slug:string;ts:string;rating:string}>('SELECT card_slug, ts::text, rating FROM review_log ORDER BY ts')).rows;
 assert.equal((await send('PATCH',read('migrate')(fixtures[0]))).status,200);
 const card=read('compilerContent.quick[0].id');
 assert.deepEqual(await rows(),[{card_slug:card,ts:'1000000000',rating:'Easy'}]);
 assert.equal((await send('PATCH',read('migrate')(fixtures[0]))).status,200);
 assert.equal((await rows()).length,1,'re-saving the same review adds nothing');
 const next=JSON.parse(read(`JSON.stringify(scheduleRecall(${JSON.stringify(fixtures[0][`recall/cd/card/${card}`])},'Hard',1100000000,'x','${card}'))`));
 assert.equal((await send('PATCH',{[`recall/cd/card/${card}`]:next})).status,200);
 assert.deepEqual((await rows()).map(r=>[r.ts,r.rating]),[['1000000000','Easy'],['1100000000','Hard']]);
 assert.equal((await send('PATCH',{[`recall/cd/card/${card}`]:null})).status,200,'resetting a card');
 assert.equal((await rows()).length,2,'history survives a reset');
});
