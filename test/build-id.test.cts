import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publicRevision,runGit,withRevisionMarker,type Git} from '../scripts/build-id.cjs';

const SHA='0123456789abcdef0123456789abcdef01234567';
const fake=(over:Record<string,string|null>={}):Git=>args=>{
  const answers:Record<string,string|null>={'rev-parse':SHA,status:'',remote:'https://github.com/AtharvaisOp/computernetworkSakec.git','merge-base':'',...over};
  return answers[args[0]] ?? null;
};

test('a clean public checkout on origin/main yields its full commit',()=>{
  assert.equal(publicRevision(fake()),SHA);
  assert.equal(publicRevision(fake({status:' M dist/index.html\n M dist/server/index.js'})),SHA,'a repeated release build only rewrites dist/');
  assert.equal(publicRevision(fake({remote:'git@github.com:AtharvaisOp/computernetworkSakec.git'})),SHA);
});

test('no marker without reliable provenance',()=>{
  assert.equal(publicRevision(fake({status:' M src/app.ts'})),null,'dirty tree');
  assert.equal(publicRevision(fake({status:'?? stray.js'})),null,'untracked file');
  assert.equal(publicRevision(fake({status:' M dist/index.html\n?? notes.txt'})),null,'untracked file beside dist changes');
  assert.equal(publicRevision(fake({status:'?? dist/stale.js'})),null,'untracked file in dist/');
  assert.equal(publicRevision(fake({status:'R  dist/a.js -> src/a.js'})),null,'rename out of dist/');
  assert.equal(publicRevision(fake({remote:'https://github.com/someone/fork.git'})),null,'other origin');
  assert.equal(publicRevision(fake({remote:null})),null,'no origin');
  assert.equal(publicRevision(fake({'merge-base':null})),null,'HEAD not on origin/main');
  assert.equal(publicRevision(fake({'rev-parse':null})),null,'not a git checkout');
  assert.equal(publicRevision(fake({'rev-parse':'abc123'})),null,'short id');
});

test('the marker holds only the commit id, inside <head>',()=>{
  const html=withRevisionMarker('<html><head><title>x</title></head><body></body></html>',SHA);
  assert.equal(html,'<html><head><title>x</title><meta name="build-revision" content="'+SHA+'"></head><body></body></html>');
  assert.throws(()=>withRevisionMarker('<head></head>','not-a-sha'));
  assert.throws(()=>withRevisionMarker('<body></body>',SHA));
});

test('real git: marker only while the tree is clean and HEAD is on origin/main',()=>{
  const dir=mkdtempSync(join(tmpdir(),'build-id-'));
  try{
    const git=(...a:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...a],{cwd:dir,encoding:'utf8'}).trim();
    git('init','-q');git('remote','add','origin','https://github.com/AtharvaisOp/computernetworkSakec');
    writeFileSync(join(dir,'a.txt'),'a');git('add','a.txt');git('commit','-qm','a');
    const head=git('rev-parse','HEAD');
    assert.equal(publicRevision(runGit(dir)),null,'not yet on origin/main');
    git('update-ref','refs/remotes/origin/main',head);
    assert.equal(publicRevision(runGit(dir)),head);
    mkdirSync(join(dir,'dist'));writeFileSync(join(dir,'dist','index.html'),'old');git('add','dist');git('commit','-qm','dist');
    const next=git('rev-parse','HEAD');git('update-ref','refs/remotes/origin/main',next);
    writeFileSync(join(dir,'dist','index.html'),'marked by an earlier release build');
    assert.equal(publicRevision(runGit(dir)),next,'modified tracked dist/ (first status line) still counts as clean');
    writeFileSync(join(dir,'b.txt'),'b');
    assert.equal(publicRevision(runGit(dir)),null,'untracked file makes it dirty');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('ordinary builds (npm test builds first) leave the marker out',()=>{
  if(process.env.PUBLIC_BUILD_ID==='1')return;
  assert.doesNotMatch(readFileSync('dist/index.html','utf8'),/build-revision/);
  assert.doesNotMatch(readFileSync('dist/server/index.js','utf8'),/build-revision" content=/);
});
