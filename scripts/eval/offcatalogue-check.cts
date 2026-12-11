// Offline self-check for the off-catalogue evaluation's label join (not a metric gate): broken copies of the
// fixture must stop the run or be reported, never change the numbers silently.
// Run after a build: npm run build && node .build/scripts/eval/offcatalogue-check.cjs
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

type Fixture={labels:Record<string,[string,string[]][]>;borderline:{subject:string;phrase:string;candidates:string[];note:string}[]};
const root=join(__dirname,'../../..'), dir=mkdtempSync(join(tmpdir(),'offcat-'));
const original=readFileSync(join(root,'test/fixtures/syllabi/offcatalogue.json'),'utf8');
const run=(edit:(f:Fixture)=>void)=>{
  const f=JSON.parse(original) as Fixture;edit(f);
  const file=join(dir,'fixture.json');writeFileSync(file,JSON.stringify(f));
  const r=spawnSync(process.execPath,[join(__dirname,'offcatalogue.cjs'),'--json','--fixture',file],{encoding:'utf8'});
  return {status:r.status,err:r.stderr,json:r.status===0?JSON.parse(r.stdout):null};
};
const nth=(rows:[string,string[]][],phrase:string,n:number)=>rows.map((r,i)=>[r,i] as const).filter(([r])=>r[0]===phrase)[n][1];

try{
  const base=run(()=>{});
  assert.equal(base.status,0);
  assert.deepEqual([base.json.unlabelled.length,base.json.stale.length],[0,0],'the committed fixture covers every parsed phrase once');
  const again=run(()=>{});
  assert.equal(JSON.stringify(again.json),JSON.stringify(base.json),'same input, same output');

  let r=run(f=>{f.labels.tcs[nth(f.labels.tcs,'Definition',1)]=['Definition',['cd-automata']];});
  assert.equal(r.status,2);assert.match(r.err,/"Definition" has conflicting labels/);
  r=run(f=>{f.labels.tcs.push(['Parse tree',[]]);});
  assert.equal(r.status,2);assert.match(r.err,/"Parse tree" is both labelled and borderline/);
  r=run(f=>{f.borderline.push({subject:'xyz',phrase:'x',candidates:[],note:''});});
  assert.equal(r.status,2);assert.match(r.err,/borderline subject xyz/);
  r=run(f=>{f.borderline.push({...f.borderline[0]});});
  assert.equal(r.status,2);assert.match(r.err,/is borderline twice/);
  r=run(f=>{f.labels.tcs[0]=['Importance of TCS',['m9/9']];});
  assert.equal(r.status,2);assert.match(r.err,/unknown catalogue id m9\/9/);

  // Repeated phrases join by occurrence: a missing or surplus copy is reported and leaves the other counts alone.
  r=run(f=>{f.labels.tcs.splice(nth(f.labels.tcs,'Closure properties',1),1);});
  assert.equal(r.status,0);assert.deepEqual(r.json.unlabelled,['tcs: Closure properties']);
  assert.equal(r.json.negatives,base.json.negatives-1);
  r=run(f=>{f.labels.tcs.push(['Closure properties',[]]);});
  assert.equal(r.status,0);assert.deepEqual(r.json.stale,['tcs: Closure properties']);
  assert.equal(r.json.negatives,base.json.negatives);
  console.log('offcatalogue-check: 9 checks passed');
}finally{rmSync(dir,{recursive:true,force:true});}
