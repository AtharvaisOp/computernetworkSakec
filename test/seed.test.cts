import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {backup,migrate,restore,tables,transientTables} from '../scripts/db/db.cjs';
import {loadContent,seed} from '../scripts/seed/seed.cjs';

// PGlite is real Postgres compiled to WASM: the same migration and seed code Render will run.
type Content={studyModules:Record<string,StudyModule>;compilerRows:CompilerLectureRow[];quizCards:QuizCard[];
  compilerContent:{concepts:RevisionConcept[];decks:RecallDeck[];quick:RecallCard[]};
  topicNotes:Record<string,TopicNote>;m4Notes:Record<string,TopicNote>;examSchedule:Exam[]};
const content=loadContent() as Content;
type Row=Record<string,any>;
const byId=<T extends {id:string}>(items:T[])=>[...items].sort((a,b)=>a.id.localeCompare(b.id));

async function fresh(){
  const db=new PGlite();
  await migrate(db);
  return db;
}
const seeded=(async()=>{const db=await fresh();await seed(db,content);return db;})();

async function rebuild(db:PGlite):Promise<Content> {
  const all=async(sql:string,...params:unknown[])=>(await db.query<Row>(sql,params)).rows;
  const data=(r:Row)=>r.data;
  const modules=await all(`SELECT m.*, s.slug AS subject FROM module m JOIN syllabus_version v ON v.id=m.syllabus_version_id
    JOIN subject s ON s.id=v.subject_id`);
  const studyModules:Record<string,any>={};
  for(const m of modules){
    const sections=[];
    for(const s of await all('SELECT id, name FROM playlist_section WHERE module_id=$1 ORDER BY ordinal',m.id))
      sections.push({name:s.name,rows:(await all('SELECT data FROM playlist_item WHERE section_id=$1 ORDER BY ordinal',s.id)).map(data)});
    studyModules[m.slug]={...m.data,id:m.slug,subjectId:m.subject,number:m.number,name:m.name,marks:m.marks,
      topics:(await all('SELECT title FROM topic WHERE module_id=$1 ORDER BY ordinal',m.id)).map(t=>t.title),sections,lectures:sections.flatMap(s=>s.rows)};
  }
  const notes=async(module:string)=>Object.fromEntries((await all(`SELECT t.code, n.data FROM topic_note n JOIN topic t ON t.id=n.topic_id
    JOIN module m ON m.id=t.module_id WHERE m.slug=$1`,module)).map(r=>[r.code,r.data]));
  const decks=[];
  for(const d of await all('SELECT id, data FROM deck ORDER BY ordinal'))
    decks.push({...d.data,cards:(await all('SELECT data FROM card WHERE deck_id=$1 ORDER BY ordinal',d.id)).map(data)});
  return {
    studyModules,
    compilerRows:(await all('SELECT provenance FROM playlist_item WHERE provenance IS NOT NULL')).map(r=>r.provenance),
    quizCards:(await all("SELECT data FROM card WHERE kind='quiz' ORDER BY ordinal")).map(data),
    compilerContent:{
      concepts:(await all('SELECT data FROM revision_concept ORDER BY ordinal')).map(data),
      decks,
      quick:(await all("SELECT data FROM card WHERE kind='quick' ORDER BY ordinal")).map(data),
    },
    topicNotes:await notes('m3'),
    m4Notes:await notes('m4'),
    examSchedule:(await all('SELECT data FROM exam ORDER BY ordinal')).map(data),
  };
}

test('Postgres rebuilds every piece of compiled content exactly', async () => {
  const rebuilt=await rebuild(await seeded);
  assert.equal(Object.keys(rebuilt.studyModules).length,6);
  // Compiler source rows have no order of their own; studyModules fixes lecture order.
  assert.deepStrictEqual(byId(rebuilt.compilerRows),byId(content.compilerRows));
  for(const key of Object.keys(content) as (keyof Content)[])
    if(key!=='compilerRows')assert.deepStrictEqual(rebuilt[key],content[key],key);
});

test('rows get generated IDs and slugs stay queryable through unique indexes', async () => {
  const db=await seeded;
  const {rows:[item]}=await db.query<Row>("SELECT id, yt_video_id FROM playlist_item WHERE legacy_uid='m3-l19'");
  assert.match(item.id,/^[0-9a-f-]{36}$/);
  assert.equal(item.yt_video_id,'6gx9cmqJZ_g');
  assert.equal((await db.query<Row>('SELECT count(*)::int AS n FROM playlist_item')).rows[0].n,74);
  await assert.rejects(db.query(`INSERT INTO subject (branch_id,slug,name) SELECT branch_id,slug,'Duplicate' FROM subject WHERE slug='cn'`),/unique/);
});

test('seed is driven by the catalogue and rejects content it cannot place', async () => {
  const unknown=structuredClone(content);
  unknown.studyModules.m3.subjectId='os' as never;
  await assert.rejects(seed(await fresh(),unknown),/subject os, which catalogue.json does not list/);
  const nan=structuredClone(content);
  nan.studyModules.m3.marks=Number.NaN;
  const db=await fresh();
  await assert.rejects(seed(db,nan),/non-finite/);
  assert.equal((await db.query<Row>('SELECT count(*)::int AS n FROM institute')).rows[0].n,0,'a failed seed leaves nothing behind');
});

test('backup lists every table and restores into a fresh database unchanged', async () => {
  const db=await seeded;
  const {rows}=await db.query<Row>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name<>'schema_migration'");
  assert.deepEqual(rows.map(r=>r.table_name).sort(),[...tables,...transientTables].sort());
  await db.query(`INSERT INTO app_user (google_sub) VALUES ('sub-1')`);
  await db.query(`INSERT INTO progress_doc (user_id,scope,version,json) SELECT id,'cn',3,'{"done":["m3-l01"]}' FROM app_user`);
  const copy=await fresh();
  await restore(copy,await backup(db));
  assert.deepStrictEqual(await backup(copy),await backup(db));
  assert.deepStrictEqual(await rebuild(copy),await rebuild(db));
  assert.equal(await migrate(copy).then(a=>a.length),0,'migrate is idempotent');
});
