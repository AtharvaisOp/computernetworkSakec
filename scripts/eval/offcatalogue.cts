// Offline baseline: what the syllabus matcher claims for syllabi of subjects that are NOT in the catalogue.
// A measurement, not a gate: it exits 0 whatever the numbers are, and 2 only when the fixture no longer fits
// (an unknown catalogue id). Run after a build: npm run build && node .build/scripts/eval/offcatalogue.cjs [--json]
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
const fixture=JSON.parse(readFileSync(join(fixtures,'offcatalogue.json'),'utf8')) as Fixture;

const bad=[...Object.values(fixture.labels).flatMap(rows=>rows.flatMap(([,ids])=>ids)),...fixture.borderline.flatMap(b=>b.candidates)]
  .filter(id=>!title.has(full(id)));
if(bad.length){console.error('offcatalogue.json names catalogue ids that no longer exist: '+[...new Set(bad)].join(', '));process.exit(2);}

// Wilson score interval: honest bounds for a small count over a few hundred phrases.
const wilson=(k:number,n:number)=>{
  if(!n)return [0,0];
  const z=1.96,p=k/n,d=1+z*z/n,c=(p+z*z/(2*n))/d,h=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
  return [Math.max(0,c-h),Math.min(1,c+h)];
};
const pct=(k:number,n:number)=>{const [lo,hi]=wilson(k,n);return `${k}/${n} = ${(100*k/(n||1)).toFixed(1)}% (95% CI ${(100*lo).toFixed(1)}–${(100*hi).toFixed(1)}%)`;};

const neg={resolved:0,ambiguous:0,unknown:0}, pos={right:0,wrong:0,offered:0,missed:0};
const falseResolutions:{subject:string;phrase:string;entry:string;coverage:number}[]=[];
const borderline:{subject:string;phrase:string;status:string;top:string|null;candidates:string[]}[]=[];
const unlabelled:string[]=[], stale:string[]=[], perSubject:Record<string,{phrases:number;negatives:number;resolved:number;ambiguous:number}>={};

for(const [subject,rows] of Object.entries(fixture.labels)){
  const items=resolve(readFileSync(join(fixtures,subject+'.txt'),'utf8')).items;
  const labels=new Map(rows.map(([p,ids])=>[p,ids.map(full)]));
  const held=new Map(fixture.borderline.filter(b=>b.subject===subject).map(b=>[b.phrase,b]));
  const row=perSubject[subject]={phrases:items.length,negatives:0,resolved:0,ambiguous:0};
  for(const item of items){
    const top=item.matches[0]?.id??null;
    const b=held.get(item.phrase);
    if(b){borderline.push({subject,phrase:item.phrase,status:item.status,top:top&&short(top),candidates:b.candidates});continue;}
    const expected=labels.get(item.phrase);
    if(!expected){unlabelled.push(`${subject}: ${item.phrase}`);continue;}
    if(!expected.length){
      neg[item.status]++;row.negatives++;
      if(item.status==='resolved'){row.resolved++;falseResolutions.push({subject,phrase:item.phrase,entry:title.get(top!)!,coverage:item.matches[0].coverage});}
      if(item.status==='ambiguous')row.ambiguous++;
    }else if(item.status==='resolved')expected.includes(top!)?pos.right++:pos.wrong++;
    else if(item.status==='ambiguous'&&item.matches.some(m=>expected.includes(m.id)))pos.offered++;
    else pos.missed++;
  }
  const produced=new Set(items.map(i=>i.phrase));
  for(const [p] of rows)if(!produced.has(p))stale.push(`${subject}: ${p}`);
  for(const p of held.keys())if(!produced.has(p))stale.push(`${subject}: ${p} (borderline)`);
}

const negatives=neg.resolved+neg.ambiguous+neg.unknown, positives=pos.right+pos.wrong+pos.offered+pos.missed;
const result={negatives,positives,borderline:borderline.length,neg,pos,falseResolutions,perSubject,borderlineItems:borderline,unlabelled,stale};
if(process.argv.includes('--json')){console.log(JSON.stringify(result,null,1));process.exit(0);}

console.log(`Off-catalogue matching baseline (${Object.keys(fixture.labels).length} syllabi, ${negatives+positives+borderline.length} phrases)`);
console.log(`Phrases no catalogue entry teaches: ${negatives}`);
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
