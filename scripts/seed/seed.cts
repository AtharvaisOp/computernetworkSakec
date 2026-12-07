// Seeds Postgres from the compiled content: the same scripts the browser and Worker load today.
// Which institute, branch and subject owns each content global is data in catalogue.json; modules
// are discovered from their own subjectId. A new subject with content of the same shape needs only
// a catalogue entry. Usage: DATABASE_URL=… node .build/scripts/db/db.cjs seed (fresh database, run once).
import {readFileSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export interface Queryable {query(sql:string,params?:unknown[]):Promise<{rows:Record<string,any>[]}>}
interface SubjectEntry {slug:string;name:string;semester?:number;quizCards?:string[];topicNotes?:string[];recallContent?:string[]}
export interface Catalogue {
  scripts:string[];modules:string;sourceRows:string;syllabusLabel:string;
  institutes:{slug:string;name:string;university:string;branches:{slug:string;name:string;
    exams?:{semester:number;from:string}[];subjects:SubjectEntry[]}[]}[];
}

export const catalogue:Catalogue=JSON.parse(readFileSync(path.join(__dirname,'../../../scripts/seed/catalogue.json'),'utf8'));

export function loadContent(dir=path.join(__dirname,'../../src'),cat=catalogue):Record<string,any> {
  const context=vm.createContext({});
  for(const name of cat.scripts)vm.runInContext(readFileSync(path.join(dir,name),'utf8'),context,{filename:name});
  const names=new Set([cat.modules,cat.sourceRows,...cat.institutes.flatMap(i=>i.branches.flatMap(b=>[
    ...(b.exams??[]).map(e=>e.from),...b.subjects.flatMap(s=>[...s.quizCards??[],...s.topicNotes??[],...s.recallContent??[]])]))]);
  // A JSON round trip gives plain objects from this realm, in exactly the form Postgres stores.
  return JSON.parse(vm.runInContext(`JSON.stringify({${[...names].join(',')}})`,context));
}

// Postgres jsonb rejects what JSON.stringify would silently turn into null.
const json=(v:unknown)=>JSON.stringify(v,(_k,x)=>{
  if(typeof x==='number'&&!Number.isFinite(x))throw new Error('Cannot store a non-finite number: '+x);
  return x;
});
const num=(v:number|null|undefined)=>v==null?null:JSON.parse(json(v)) as number;

export async function seed(db:Queryable,content:Record<string,any>,cat=catalogue):Promise<void> {
  const id=async(sql:string,params:unknown[])=>(await db.query(sql+' RETURNING id',params)).rows[0].id as string;
  const subjects=new Map<string,{id:string;version:string;playlist:string;entry:SubjectEntry}>();
  const sources=new Map<string,unknown>((content[cat.sourceRows]??[]).map((row:{id:string})=>[row.id,row]));
  await db.query('BEGIN');
  try {
    for(const inst of cat.institutes){
      const institute=await id('INSERT INTO institute (slug,name,university) VALUES ($1,$2,$3)',[inst.slug,inst.name,inst.university]);
      for(const b of inst.branches){
        const branch=await id('INSERT INTO branch (institute_id,slug,name) VALUES ($1,$2,$3)',[institute,b.slug,b.name]);
        for(const e of b.exams??[])for(const [i,exam] of (content[e.from] as {code:string}[]).entries())
          await db.query('INSERT INTO exam (branch_id,semester,slug,ordinal,data) VALUES ($1,$2,$3,$4,$5)',[branch,e.semester,exam.code,i,json(exam)]);
        for(const s of b.subjects){
          if(subjects.has(s.slug))throw new Error(`Subject slug ${s.slug} appears twice in the catalogue`);
          const subject=await id('INSERT INTO subject (branch_id,slug,name,semester) VALUES ($1,$2,$3,$4)',[branch,s.slug,s.name,s.semester??null]);
          const version=await id(`INSERT INTO syllabus_version (subject_id,label,source_kind,status,visibility) VALUES ($1,$2,'seed','published','public')`,[subject,cat.syllabusLabel]);
          const playlist=await id(`INSERT INTO playlist (syllabus_version_id,kind) VALUES ($1,'public')`,[version]);
          subjects.set(s.slug,{id:subject,version,playlist,entry:s});
        }
      }
    }
    const topics=new Map<string,string>();  // `${subject}|${code}` → topic id
    for(const {id:slug,subjectId,number,name,marks,sections,topics:titles,lectures:_derived,...data} of Object.values(content[cat.modules] as Record<string,StudyModule>)){
      const s=subjects.get(subjectId);
      if(!s)throw new Error(`Module ${slug} belongs to subject ${subjectId}, which catalogue.json does not list`);
      const module=await id('INSERT INTO module (syllabus_version_id,slug,number,name,marks,data) VALUES ($1,$2,$3,$4,$5,$6)',[s.version,slug,number,name,num(marks),json(data)]);
      for(const [i,title] of titles.entries())
        topics.set(`${subjectId}|${number}.${i+1}`,await id('INSERT INTO topic (module_id,ordinal,code,title) VALUES ($1,$2,$3,$4)',[module,i,`${number}.${i+1}`,title]));
      for(const [o,section] of sections.entries()){
        const sec=await id('INSERT INTO playlist_section (playlist_id,module_id,ordinal,name) VALUES ($1,$2,$3,$4)',[s.playlist,module,o,section.name]);
        for(const [i,lecture] of section.rows.entries())
          await db.query('INSERT INTO playlist_item (playlist_id,section_id,ordinal,data,provenance) VALUES ($1,$2,$3,$4,$5)',
            [s.playlist,sec,i,json(lecture),sources.has(lecture.uid)?json(sources.get(lecture.uid)):null]);
      }
    }
    const card=(subject:string,slug:string,kind:string,deck:string|null,ordinal:number,data:unknown)=>db.query(
      'INSERT INTO card (subject_id,slug,kind,deck_id,ordinal,data) VALUES ($1,$2,$3,$4,$5,$6)',[subject,slug,kind,deck,ordinal,json(data)]);
    for(const [slug,{id:subject,entry}] of subjects){
      for(const g of entry.quizCards??[])for(const [i,c] of (content[g] as QuizCard[]).entries())await card(subject,c.id,'quiz',null,i,c);
      for(const g of entry.recallContent??[]){
        const {decks,quick,concepts}=content[g] as {decks:RecallDeck[];quick:RecallCard[];concepts:RevisionConcept[]};
        for(const [i,{cards,...deck}] of decks.entries()){
          const d=await id('INSERT INTO deck (subject_id,slug,ordinal,data) VALUES ($1,$2,$3,$4)',[subject,deck.id,i,json(deck)]);
          for(const [j,c] of cards.entries())await card(subject,c.id,'recall',d,j,c);
        }
        for(const [i,c] of quick.entries())await card(subject,c.id,'quick',null,i,c);
        for(const [i,c] of concepts.entries())
          await db.query('INSERT INTO revision_concept (subject_id,slug,ordinal,data) VALUES ($1,$2,$3,$4)',[subject,c.id,i,json(c)]);
      }
      for(const g of entry.topicNotes??[])for(const [code,note] of Object.entries(content[g] as Record<string,TopicNote>)){
        const topic=topics.get(`${slug}|${code}`);
        if(!topic)throw new Error(`Note ${g}.${code} has no topic ${code} in subject ${slug}`);
        await db.query('INSERT INTO topic_note (topic_id,data) VALUES ($1,$2)',[topic,json(note)]);
      }
    }
    await db.query('COMMIT');
  } catch(error){
    await db.query('ROLLBACK');
    throw error;
  }
}
