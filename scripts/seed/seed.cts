// Seeds D1 from the compiled content: the same scripts the browser and Worker load today.
// Usage: npm run build && node .build/scripts/seed/seed.cjs > .build/seed.sql
// Apply migrations/*.sql, then .build/seed.sql, to a fresh database (plain INSERTs, run once).
import {readFileSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export interface Content {
  studyModules:Record<string,StudyModule>;
  compilerRows:CompilerLectureRow[];
  quizCards:QuizCard[];
  compilerContent:{concepts:RevisionConcept[];decks:RecallDeck[];quick:RecallCard[]};
  topicNotes:Record<string,TopicNote>;
  m4Notes:Record<string,TopicNote>;
  examSchedule:Exam[];
}

const scripts=['data.js','m4-data.js','compiler-content.js','compiler-lectures.js','compiler.js','schema.js',
  'recall-model.js','quiz-schema.js','cards.js','topic-notes.js','m4-notes.js','exams.js'];

export function loadContent(dir=path.join(__dirname,'../../src')):Content {
  const context=vm.createContext({});
  for(const name of scripts)vm.runInContext(readFileSync(path.join(dir,name),'utf8'),context,{filename:name});
  // A JSON round trip gives plain objects from this realm, in exactly the form D1 stores.
  return JSON.parse(vm.runInContext(
    'JSON.stringify({studyModules,compilerRows,quizCards,compilerContent,topicNotes,m4Notes,examSchedule})',context));
}

const literal=(v:unknown):string=>{
  if(v==null)return 'NULL';
  if(typeof v==='number'){
    if(!Number.isFinite(v))throw new Error('Cannot store a non-finite number: '+v);
    return String(v);
  }
  return "'"+(typeof v==='string'?v:JSON.stringify(v)).replaceAll("'","''")+"'";
};
const insert=(table:string,row:Record<string,unknown>)=>
  `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(literal).join(', ')});`;

export function seedSql(c:Content):string {
  const out:string[]=[], add=(table:string,row:Record<string,unknown>)=>out.push(insert(table,row));
  add('institute',{id:'sakec',name:'Shah & Anchor Kutchhi Engineering College',university:'University of Mumbai'});
  // Assumption (hub AGENTS.md §8): the current subjects belong to Computer Engineering.
  add('branch',{id:'sakec-comp',institute_id:'sakec',name:'Computer Engineering'});
  for(const [id,name] of [['cn','Computer Networks'],['cd','Compiler Design']]){
    // Semester V: both exams sit in the AY 2026-27 Semester V schedule (src/exams.ts).
    add('subject',{id,branch_id:'sakec-comp',name,semester:5});
    add('syllabus_version',{id:`sv-${id}-seed`,subject_id:id,label:'SAKEC AY 2026-27 Semester V (seeded from compiled content)',
      source_kind:'seed',status:'published',visibility:'public',created_at:Date.UTC(2026,11,7)});
    add('playlist',{id:`pl-${id}-seed`,syllabus_version_id:`sv-${id}-seed`,kind:'public'});
  }
  const sources=new Map(c.compilerRows.map(row=>[row.id,row]));
  for(const {id,subjectId,number,name,marks,sections,topics,lectures,...data} of Object.values(c.studyModules)){
    const playlist=`pl-${subjectId}-seed`;
    add('module',{id,syllabus_version_id:`sv-${subjectId}-seed`,number,name,marks,data});
    topics.forEach((title,i)=>add('topic',{module_id:id,ordinal:i,code:`${number}.${i+1}`,title}));
    sections.forEach((section,s)=>{
      add('playlist_section',{playlist_id:playlist,module_id:id,ordinal:s,name:section.name});
      section.rows.forEach((lecture,i)=>add('playlist_item',{playlist_id:playlist,module_id:id,section_ordinal:s,ordinal:i,
        data:lecture,provenance:sources.get(lecture.uid)??null}));
    });
  }
  c.quizCards.forEach((card,i)=>add('card',{id:card.id,subject_id:'cn',kind:'quiz',ordinal:i,data:card}));
  c.compilerContent.decks.forEach(({cards,...deck},i)=>{
    add('deck',{id:deck.id,subject_id:'cd',ordinal:i,data:deck});
    cards.forEach((card,j)=>add('card',{id:card.id,subject_id:'cd',kind:'recall',deck_id:deck.id,ordinal:j,data:card}));
  });
  c.compilerContent.quick.forEach((card,i)=>add('card',{id:card.id,subject_id:'cd',kind:'quick',ordinal:i,data:card}));
  c.compilerContent.concepts.forEach((concept,i)=>add('revision_concept',{id:concept.id,subject_id:'cd',ordinal:i,data:concept}));
  for(const [module_id,notes] of [['m3',c.topicNotes],['m4',c.m4Notes]] as const)
    for(const [code,note] of Object.entries(notes))add('topic_note',{module_id,code,data:note});
  c.examSchedule.forEach((exam,i)=>add('exam',{code:exam.code,ordinal:i,data:exam}));
  return out.join('\n')+'\n';
}

if(require.main===module)process.stdout.write(seedSql(loadContent()));
