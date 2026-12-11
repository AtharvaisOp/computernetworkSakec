// Offline baseline: what the syllabus matcher claims for syllabi of subjects that are NOT in the catalogue.
// The numbers describe this fixed set of eight syllabi only. Its phrases are a census of these documents, not
// a sample of production or student traffic, so no confidence interval is given. A measurement, not a gate: it exits 0 whatever the numbers are, and 2 only when the fixture no longer fits
// (an unknown catalogue id, conflicting labels, a phrase both labelled and borderline, or a stray subject). Run after a build: npm run build && node .build/scripts/eval/offcatalogue.cjs [--json] [--fixture <file>]
// Labels: test/fixtures/syllabi/offcatalogue.json, a hand-labelled census of every parsed phrase; borderline
// phrases are reported separately and kept out of every rate.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createContext,runInContext} from 'node:vm';

type Match={id:string;score:number;coverage:number};
type Item={phrase:string;status:'resolved'|'ambiguous'|'unknown';matches:Match[]};
type Fixture={labels:Record<string,[string,string[]][]>;borderline:{subject:string;phrase:string;candidates:string[];note:string}[]};

const root=join(__dirname,'../../..'), fixtures=join(root,'test/fixtures/syllabi');
const ctx=createContext({URL,URLSearchParams});
for(const x of ['data','m4-data','compiler-content','compiler-lectures','compiler','schema','resolve/index-format','resolve/parse','resolve/match']){
  const filename=join(root,'.build/src',x+'.js');
  runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const index=JSON.parse(JSON.stringify(runInContext(`buildConceptIndex(studyModules,compilerContent.concepts,'cd')`,ctx))) as {entries:{id:string;title:string}[]};
const resolve=(text:string)=>JSON.parse(JSON.stringify(runInContext('resolveSyllabus',ctx)(text,index))) as {items:Item[]};
const full=(s:string)=>s.startsWith('cd-')?'concept/'+s:'topic/'+s;
const short=(id:string)=>id.replace(/^(topic|concept)\//,'');
const title=new Map(index.entries.map(e=>[e.id,e.title]));
const at=process.argv.indexOf('--fixture');  // another labels file, e.g. for offcatalogue-check
const fixture=JSON.parse(readFileSync(at>0?process.argv[at+1]:join(fixtures,'offcatalogue.json'),'utf8')) as Fixture;

// Fixture problems stop the run (exit 2): they would otherwise change the numbers silently.
const problems:string[]=[];
for(const id of new Set([...Object.values(fixture.labels).flatMap(rows=>rows.flatMap(([,ids])=>ids)),...fixture.borderline.flatMap(b=>b.candidates)]))
  if(!title.has(full(id)))problems.push(`unknown catalogue id ${id}`);
for(const [subject,rows] of Object.entries(fixture.labels)){
  const seen=new Map<string,string>();
  for(const [p,ids] of rows){const key=JSON.stringify([...ids].sort());if(seen.has(p)&&seen.get(p)!==key)problems.push(`${subject}: "${p}" has conflicting labels`);seen.set(p,key);}
}
const heldKeys=new Set<string>();
for(const b of fixture.borderline){
  const key=b.subject+'\u0000'+b.phrase;
  if(!(b.subject in fixture.labels))problems.push(`borderline subject ${b.subject} has no syllabus labels`);
  if(heldKeys.has(key))problems.push(`${b.subject}: "${b.phrase}" is borderline twice`);
  if(fixture.labels[b.subject]?.some(([p])=>p===b.phrase))problems.push(`${b.subject}: "${b.phrase}" is both labelled and borderline`);
  heldKeys.add(key);
}
if(problems.length){console.error('offcatalogue.json does not fit:\n  '+problems.join('\n  '));process.exit(2);}

const pct=(k:number,n:number)=>`${k}/${n} = ${(100*k/(n||1)).toFixed(1)}%`;

const neg={resolved:0,ambiguous:0,unknown:0}, pos={right:0,wrong:0,offered:0,missed:0};
const falseResolutions:{subject:string;phrase:string;entry:string;coverage:number}[]=[];
const borderline:{subject:string;phrase:string;status:string;top:string|null;candidates:string[]}[]=[];
const unlabelled:string[]=[], stale:string[]=[], perSubject:Record<string,{phrases:number;negatives:number;resolved:number;ambiguous:number}>={};

for(const [subject,rows] of Object.entries(fixture.labels)){
  const items=resolve(readFileSync(join(fixtures,subject+'.txt'),'utf8')).items;
  // Join by occurrence: the n-th parsed copy of a phrase takes the n-th label row for it, so a repeated phrase
  // needs one row per copy and any surplus or shortfall is reported.
  const queue=new Map<string,string[][]>();
  for(const [p,ids] of rows){if(!queue.has(p))queue.set(p,[]);queue.get(p)!.push(ids.map(full));}
  const held=new Map(fixture.borderline.filter(b=>b.subject===subject).map(b=>[b.phrase,b]));
  const heldUsed=new Set<string>();
  const row=perSubject[subject]={phrases:items.length,negatives:0,resolved:0,ambiguous:0};
  for(const item of items){
    const top=item.matches[0]?.id??null;
    const b=held.get(item.phrase);
    if(b){borderline.push({subject,phrase:item.phrase,status:item.status,top:top&&short(top),candidates:b.candidates});heldUsed.add(item.phrase);continue;}
    const expected=queue.get(item.phrase)?.shift();
    if(!expected){unlabelled.push(`${subject}: ${item.phrase}`);continue;}
    if(!expected.length){
      neg[item.status]++;row.negatives++;
      if(item.status==='resolved'){row.resolved++;falseResolutions.push({subject,phrase:item.phrase,entry:title.get(top!)!,coverage:item.matches[0].coverage});}
      if(item.status==='ambiguous')row.ambiguous++;
    }else if(item.status==='resolved')expected.includes(top!)?pos.right++:pos.wrong++;
    else if(item.status==='ambiguous'&&item.matches.some(m=>expected.includes(m.id)))pos.offered++;
    else pos.missed++;
  }
  for(const [p,left] of queue)for(let i=0;i<left.length;i++)stale.push(`${subject}: ${p}`);
  for(const p of held.keys())if(!heldUsed.has(p))stale.push(`${subject}: ${p} (borderline)`);
}

const negatives=neg.resolved+neg.ambiguous+neg.unknown, positives=pos.right+pos.wrong+pos.offered+pos.missed;
const result={negatives,positives,borderline:borderline.length,neg,pos,falseResolutions,perSubject,borderlineItems:borderline,unlabelled,stale};
if(process.argv.includes('--json')){console.log(JSON.stringify(result,null,1));process.exit(0);}

console.log(`Off-catalogue matching baseline: describes this fixed set of ${Object.keys(fixture.labels).length} syllabi (${negatives+positives+borderline.length} parsed phrases), not production traffic`);
console.log(`Phrases in this set that no catalogue entry teaches: ${negatives}`);
console.log(`  falsely resolved:          ${pct(neg.resolved,negatives)}`);
console.log(`  shown as ambiguous:        ${pct(neg.ambiguous,negatives)}`);
console.log(`  correctly unknown:         ${pct(neg.unknown,negatives)}`);
console.log(`Clear genuine overlaps: ${positives} (too few for a rate; listed for regressions)`);
console.log(`  resolved to a right entry ${pos.right}, resolved wrongly ${pos.wrong}, right entry offered as ambiguous ${pos.offered}, missed ${pos.missed}`);
console.log(`Borderline, excluded from rates: ${borderline.length} (see "borderline" in the fixture)`);
console.log('\nPer subject (negatives only): subject  phrases  negatives  resolved  ambiguous');
for(const [s,r] of Object.entries(perSubject))console.log(`  ${s.padEnd(5)} ${String(r.phrases).padStart(8)} ${String(r.negatives).padStart(10)} ${String(r.resolved).padStart(9)} ${String(r.ambiguous).padStart(10)}`);
console.log('\nFalse resolutions:');
for(const f of falseResolutions)console.log(`  [${f.subject}] "${f.phrase}" -> ${f.entry} (coverage ${f.coverage.toFixed(2)})`);
console.log('\nBorderline (status, top entry | labeller candidates):');
for(const b of borderline)console.log(`  [${b.subject}] "${b.phrase}": ${b.status}${b.top?' '+b.top:''} | ${b.candidates.join(', ')}`);
if(unlabelled.length)console.log(`\nWarning: ${unlabelled.length} parsed phrases have no label (parser output changed?) and were skipped:\n  `+unlabelled.join('\n  '));
if(stale.length)console.log(`\nWarning: ${stale.length} labels match no parsed phrase:\n  `+stale.join('\n  '));
