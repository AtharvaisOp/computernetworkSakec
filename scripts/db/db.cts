// Database chores for Render Postgres. The free database expires 30 days after creation and has no
// backups, so `backup` before the expiry and `restore` into the replacement (runbook in the PR / hub log).
// Usage: DATABASE_URL=… node .build/scripts/db/db.cjs migrate | seed | backup <file> | restore <file>
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {loadContent,seed,type Queryable} from '../seed/seed.cjs';

const migrations=path.join(__dirname,'../../../migrations');

// Parents before children, so restore can insert in this order. The test checks it lists every table.
export const tables=['app_user','institute','branch','subject','syllabus_version','module','topic','playlist',
  'playlist_section','playlist_item','deck','card','revision_concept','topic_note','exam','progress_doc','review_log','saved_syllabus','syllabus_pick','video_search','job','job_step','content_draft'];
// YouTube API data (WS-F): never backed up, so no copy outlives the 30-day policy limit.
export const transientTables=['video','search_cache','internal_nonce'];

// pg runs a multi-statement string through query(); PGlite (tests) needs exec() for that.
export async function migrate(db:Queryable&{exec?(sql:string):Promise<unknown>}):Promise<string[]> {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done=new Set((await db.query('SELECT name FROM schema_migration')).rows.map(r=>r.name));
  const applied:string[]=[];
  for(const name of readdirSync(migrations).filter(f=>f.endsWith('.sql')).sort()){
    if(done.has(name))continue;
    await db.query('BEGIN');
    try {
      const sql=readFileSync(path.join(migrations,name),'utf8');
      await (db.exec?db.exec(sql):db.query(sql));
      await db.query('INSERT INTO schema_migration (name) VALUES ($1)',[name]);
      await db.query('COMMIT');
    } catch(error){
      await db.query('ROLLBACK');
      throw error;
    }
    applied.push(name);
  }
  return applied;
}

export interface Backup {migrations:string[];tables:Record<string,unknown[]>}

// One snapshot, so rows written while the backup runs can't leave a child without its parent.
export async function backup(db:Queryable):Promise<Backup> {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const out:Backup={migrations:(await db.query('SELECT name FROM schema_migration ORDER BY name')).rows.map(r=>r.name),tables:{}};
    for(const t of tables)out.tables[t]=(await db.query(`SELECT coalesce(json_agg(t),'[]') AS rows FROM ${t} t`)).rows[0].rows;
    return out;
  } finally {
    await db.query('COMMIT');
  }
}

// Restores into a database that has the same migrations applied and no rows yet.
export async function restore(db:Queryable,b:Backup):Promise<void> {
  const have=(await db.query('SELECT name FROM schema_migration ORDER BY name')).rows.map(r=>r.name);
  if(JSON.stringify(have)!==JSON.stringify(b.migrations))throw new Error('Run migrate first: the backup was taken at '+b.migrations.join(', '));
  await db.query('BEGIN');
  try {
    for(const t of tables){
      if(!b.tables[t]?.length)continue;
      const cols=(await db.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name=$1 AND is_generated='NEVER' ORDER BY ordinal_position`,[t])).rows.map(r=>r.column_name).join(',');
      await db.query(`INSERT INTO ${t} (${cols}) SELECT ${cols} FROM json_populate_recordset(null::${t},$1)`,[JSON.stringify(b.tables[t])]);
    }
    await db.query('COMMIT');
  } catch(error){
    await db.query('ROLLBACK');
    throw error;
  }
}

async function main([command,file]:string[]){
  if(!process.env.DATABASE_URL)throw new Error('Set DATABASE_URL (the external URL from the Render dashboard).');
  const {Client}=await import('pg');
  const db=new Client({connectionString:process.env.DATABASE_URL,ssl:true});
  await db.connect();
  try {
    if(command==='migrate')console.log('applied:',await migrate(db));
    else if(command==='seed'){await seed(db,loadContent());console.log('seeded');}
    else if(command==='backup'&&file){writeFileSync(file,JSON.stringify(await backup(db)));console.log('wrote',file);}
    else if(command==='restore'&&file){await restore(db,JSON.parse(readFileSync(file,'utf8')));console.log('restored',file);}
    else throw new Error('Usage: db.cjs migrate | seed | backup <file> | restore <file>');
  } finally {
    await db.end();
  }
}

if(require.main===module)main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exit(1);});
