import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {loadContent,seedSql,type Content} from '../scripts/seed/seed.cjs';

// D1 is SQLite, so the same migration and seed files D1 will run are applied here.
const root=path.join(__dirname,'../..'), migrations=path.join(root,'migrations');
const content=loadContent();
const db=new DatabaseSync(':memory:');
for(const file of readdirSync(migrations).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(path.join(migrations,file),'utf8'));
db.exec(seedSql(content));

type Row=Record<string,any>;
const all=(sql:string,...params:(string|number)[])=>db.prepare(sql).all(...params) as Row[];
const data=(row:Row)=>JSON.parse(row.data);
const byId=<T extends {id:string}>(items:T[])=>[...items].sort((a,b)=>a.id.localeCompare(b.id));

function rebuild():Content {
  const studyModules=Object.fromEntries(all('SELECT m.*, v.subject_id FROM module m JOIN syllabus_version v ON v.id=m.syllabus_version_id').map(m=>{
    const sections=all('SELECT ordinal, name FROM playlist_section WHERE module_id=? ORDER BY ordinal',m.id).map(s=>({name:s.name,
      rows:all('SELECT data FROM playlist_item WHERE module_id=? AND section_ordinal=? ORDER BY ordinal',m.id,s.ordinal).map(data)}));
    return [m.id,{...data(m),id:m.id,subjectId:m.subject_id,number:m.number,name:m.name,marks:m.marks,
      topics:all('SELECT title FROM topic WHERE module_id=? ORDER BY ordinal',m.id).map(t=>t.title),sections,lectures:sections.flatMap(s=>s.rows)}];
  }));
  const notes=(module:string)=>Object.fromEntries(all('SELECT code, data FROM topic_note WHERE module_id=?',module).map(r=>[r.code,data(r)]));
  return {
    studyModules,
    compilerRows:all('SELECT provenance FROM playlist_item WHERE provenance IS NOT NULL').map(r=>JSON.parse(r.provenance)),
    quizCards:all("SELECT data FROM card WHERE kind='quiz' ORDER BY ordinal").map(data),
    compilerContent:{
      concepts:all('SELECT data FROM revision_concept ORDER BY ordinal').map(data),
      decks:all('SELECT id, data FROM deck ORDER BY ordinal').map(d=>({...data(d),cards:all('SELECT data FROM card WHERE deck_id=? ORDER BY ordinal',d.id).map(data)})),
      quick:all("SELECT data FROM card WHERE kind='quick' ORDER BY ordinal").map(data),
    },
    topicNotes:notes('m3'),
    m4Notes:notes('m4'),
    examSchedule:all('SELECT data FROM exam ORDER BY ordinal').map(data),
  };
}

test('D1 rebuilds every piece of compiled content exactly', () => {
  const rebuilt=rebuild();
  assert.equal(Object.keys(rebuilt.studyModules).length,6);
  // Compiler source rows have no order of their own; studyModules fixes lecture order.
  assert.deepStrictEqual(byId(rebuilt.compilerRows),byId(content.compilerRows));
  for(const key of Object.keys(content) as (keyof Content)[])
    if(key!=='compilerRows')assert.deepStrictEqual(rebuilt[key],content[key],key);
});

test('seeded rows satisfy every foreign key and keep legacy IDs queryable', () => {
  assert.deepEqual(all('PRAGMA foreign_key_check'),[]);
  assert.equal(all("SELECT yt_video_id FROM playlist_item WHERE legacy_uid='m3-l19'")[0].yt_video_id,'6gx9cmqJZ_g');
  assert.equal(all('SELECT COUNT(*) AS n FROM playlist_item')[0].n,74);
});

test('seed SQL escapes quotes and rejects values D1 cannot store', () => {
  const tricky=structuredClone(content);
  tricky.examSchedule[0].label="O'Brien's exam";
  const copy=new DatabaseSync(':memory:');
  for(const file of readdirSync(migrations).filter(f=>f.endsWith('.sql')).sort())copy.exec(readFileSync(path.join(migrations,file),'utf8'));
  copy.exec(seedSql(tricky));
  assert.equal(JSON.parse((copy.prepare('SELECT data FROM exam ORDER BY ordinal').get() as Row).data).label,"O'Brien's exam");
  tricky.studyModules.m3.marks=Number.NaN;
  assert.throws(()=>seedSql(tricky),/non-finite/);
});
