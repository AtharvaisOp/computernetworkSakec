export {};
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {createContext,runInContext} from 'node:vm';

// WS-D (design §R2.2, Tier 0): rule parser, concept index and BM25 matching, scored on real Mumbai University syllabi.
const root=join(__dirname,'../..'), fixtures=join(root,'test/fixtures/syllabi');
const ctx=createContext({URL,URLSearchParams});
for(const x of ['data','m4-data','compiler-content','compiler-lectures','compiler','schema','resolve/index-format','resolve/parse','resolve/match']){
 const filename=join(root,'.build/src',x+'.js');
 runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const run=(code:string)=>runInContext(code,ctx);
const plain=<T,>(x:T):T=>JSON.parse(JSON.stringify(x));
const text=(name:string)=>readFileSync(join(fixtures,name+'.txt'),'utf8');
const index=plain(run(`buildConceptIndex(studyModules,compilerContent.concepts,'cd')`)) as {entries:{id:string}[]};
const parse=(t:string)=>plain(run('parseSyllabus')(t)) as {modules:{n:number;title:string;hours:number|null;topics:{code:string|null;text:string}[]}[];warnings:string[]};
const resolve=(t:string)=>plain(run('resolveSyllabus')(t,index)) as any;
const valid=(r:unknown)=>run('validResolutionReport')(r,index) as boolean;
// Topic text is compared as word tokens: spacing and punctuation from pdf extraction do not count.
const words=(s:string)=>s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(' ');
const gold=JSON.parse(readFileSync(join(fixtures,'gold.json'),'utf8'));
const labelled=['tcs','se','cn','dwm','spcc'], unseen=['css','mc','ai','iot','dsip'];

test('parser rebuilds the hand-labelled module and topic trees of 5 MU syllabi (F1)', t => {
 const items=(ms:any[])=>ms.flatMap(m=>[`M${m.n}|${words(m.title)}|${m.hours}`,...m.topics.map((x:any)=>`T${m.n}|${x.code}|${words(x.text)}`)]);
 let tp=0,predicted=0,expected=0;
 for(const s of labelled){
  const tree=parse(text(s)),p=new Set(items(tree.modules)),g=new Set(items(gold[s]));
  tp+=[...p].filter(x=>g.has(x)).length;predicted+=p.size;expected+=g.size;
  assert.deepEqual(tree.warnings,[],s);
 }
 const precision=tp/predicted,recall=tp/expected,f1=2*precision*recall/(precision+recall);
 t.diagnostic(`parser micro P=${precision.toFixed(3)} R=${recall.toFixed(3)} F1=${f1.toFixed(3)} over ${expected} modules+topics`);
 // These 5 subjects were in view while the rules were written; the unseen set below guards against overfitting.
 assert.ok(f1>=0.95,`F1 ${f1}`);
});

test('parser reads 5 unseen MU syllabi into 6 modules with hours and numbered topics', () => {
 for(const s of unseen){
  const tree=parse(text(s));
  assert.deepEqual(tree.warnings,[],s);
  assert.deepEqual(tree.modules.map(m=>m.n),[1,2,3,4,5,6],s);
  for(const m of tree.modules){
   assert.ok(m.hours!==null&&m.hours>0&&m.topics.length>0,`${s} module ${m.n}`);
   assert.ok(m.topics.every(x=>x.code?.startsWith(m.n+'.')&&x.text.length>0),`${s} module ${m.n} topics`);
  }
 }
});

test('parser warns instead of guessing silently', () => {
 assert.deepEqual(parse('').warnings,['No "Module" table header found; read the whole text as the table.','No modules found.']);
 const noHours=parse('Module Content Hrs\n1 Basics\n1.1 Alpha, beta\n2 More\nSome text');
 assert.deepEqual(noHours.modules.map(m=>[m.n,m.hours,m.topics]),[[1,null,[{code:'1.1',text:'Alpha, beta'}]],[2,null,[{code:null,text:'Some text'}]]]);
 assert.deepEqual(noHours.warnings,['Module 1 has no hours.','Module 2 has no hours.']);
});

test('the concept index holds first-party catalogue entries only, one per concept', () => {
 const ids=index.entries.map(e=>e.id);
 assert.equal(new Set(ids).size,ids.length);
 assert.equal(ids.filter(i=>i.startsWith('topic/')).length,19,'Computer Networks topics');
 assert.equal(ids.filter(i=>i.startsWith('concept/cd-')).length,30,'Compiler Design concepts');
 assert.ok(index.entries.every(e=>Object.keys(e).join()==='id,subject,module,title,aliases'),'no video metadata in the index');
});

test('matching on hand-labelled CN and SPCC phrases: precision, recall and candidate recall', t => {
 const labels=JSON.parse(readFileSync(join(fixtures,'matches.json'),'utf8'));
 const full=(s:string)=>s.startsWith('cd-')?'concept/'+s:'topic/'+s;
 let tp=0,fp=0,positives=0,offered=0;
 for(const s of ['cn','spcc']){
  const items=new Map<string,any>(resolve(text(s)).items.map((i:any)=>[i.phrase,i]));
  for(const [phrase,ids] of labels[s] as [string,string[]][]){
   const item=items.get(phrase),expected=ids.map(full);
   assert.ok(item,`phrase ${phrase} is produced`);
   if(expected.length)positives++;
   if(item.status==='resolved'){if(expected.includes(item.matches[0].id))tp++;else fp++}
   if(item.status!=='unknown'&&item.matches.some((m:any)=>expected.includes(m.id)))offered++;
  }
 }
 const precision=tp/(tp+fp),recall=tp/positives,candidates=offered/positives;
 t.diagnostic(`resolved P=${precision.toFixed(3)} R=${recall.toFixed(3)}; right entry offered (resolved or ambiguous) for ${candidates.toFixed(3)} of ${positives}`);
 // Floors just under the measured 0.92 / 0.73 / 0.95, so a regression fails the build.
 assert.ok(precision>=0.9&&recall>=0.7&&candidates>=0.9,JSON.stringify({precision,recall,candidates}));
});

test('every report passes the Worker check, and tampered reports do not', () => {
 for(const s of [...labelled,...unseen]){
  const r=resolve(text(s));
  assert.ok(valid(r),s);
  assert.equal(r.items.length,r.counts.resolved+r.counts.ambiguous+r.counts.unknown);
 }
 const base=resolve(text('cn')),first=base.items.findIndex((i:any)=>i.status==='resolved');
 const tamper=(f:(r:any)=>void)=>{const r=structuredClone(base);f(r);return valid(r)};
 assert.equal(tamper(r=>{r.items[first].matches[0].id='topic/m9/1'}),false,'unknown entry id');
 assert.equal(tamper(r=>{r.items[first].status='approved'}),false,'unknown status');
 assert.equal(tamper(r=>{r.items[first].phrase='x'.repeat(201)}),false,'phrase over 200 chars');
 assert.equal(tamper(r=>{r.items[first].matches=[]}),false,'resolved without a match');
 assert.equal(tamper(r=>{r.counts.resolved++}),false,'counts disagree with items');
 assert.equal(tamper(r=>{r.items[first].code='4.1; DROP'}),false,'malformed topic code');
 assert.equal(valid(null),false);
});

test('the resolve engine stays within its browser bundle budget', () => {
 const bytes=['index-format','parse','match'].reduce((s,x)=>s+statSync(join(root,'.build/src/resolve',x+'.js')).size,0);
 // shortcut: budget is checked on tsc output, unminified; move it to the shipped bundle once the engine is served to browsers.
 assert.ok(bytes<=16*1024,`${bytes} bytes`);
});
