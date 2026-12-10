import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publicRevision,runGit,withRevisionMarker,type Git} from '../scripts/build-id.cjs';

const SHA='0123456789abcdef0123456789abcdef01234567';
const OUT=new Set(['dist/index.html','dist/server/index.js','dist/style.css']);
const fake=(over:Record<string,string|null>={}):Git=>args=>{
  const answers:Record<string,string|null>={'rev-parse':SHA,status:'',remote:'https://github.com/AtharvaisOp/computernetworkSakec.git','merge-base':'',...over};
  return answers[args[0]] ?? null;
};

test('a clean public checkout on origin/main yields its full commit',()=>{
  assert.equal(publicRevision(fake()),SHA);
  assert.equal(publicRevision(fake({status:' M dist/index.html\nM  dist/server/index.js\n D dist/style.css'}),OUT),SHA,'a repeated release build only rewrites its own outputs');
  assert.equal(publicRevision(fake({remote:'git@github.com:AtharvaisOp/computernetworkSakec.git'})),SHA);
});

test('no marker without reliable provenance',()=>{
  assert.equal(publicRevision(fake({status:' M src/app.ts'})),null,'dirty tree');
  assert.equal(publicRevision(fake({status:'?? stray.js'})),null,'untracked file');
  assert.equal(publicRevision(fake({status:' M dist/index.html\n?? notes.txt'})),null,'untracked file beside dist changes');
  assert.equal(publicRevision(fake({status:'?? dist/stale.js'})),null,'untracked file in dist/');
  assert.equal(publicRevision(fake({status:'R  dist/a.js -> src/a.js'}),OUT),null,'rename out of dist/');
  assert.equal(publicRevision(fake({status:' M dist/index.html'})),null,'no outputs given: dist/ changes count');
  // Regressions: files the build does not rewrite must not ship under the marker.
  assert.equal(publicRevision(fake({status:'A  dist/injected.js'}),OUT),null,'staged new file in dist/');
  assert.equal(publicRevision(fake({status:'A  dist/index.html'}),OUT),null,'staged addition, even at an output path');
  assert.equal(publicRevision(fake({status:' M dist/legacy.js'}),OUT),null,'tracked dist/ file the build no longer writes');
  assert.equal(publicRevision(fake({status:' T dist/style.css'}),OUT),null,'output replaced by a symlink');
  assert.equal(publicRevision(fake({status:'UU dist/index.html'}),OUT),null,'merge conflict');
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
    const out=new Set(['dist/index.html']);
    assert.equal(publicRevision(runGit(dir),out),next,'modified build output (first status line) still counts as clean');
    writeFileSync(join(dir,'dist','injected.js'),'alert(1)');git('add','dist/injected.js');
    assert.equal(publicRevision(runGit(dir),out),null,'staged injected file in dist/ blocks the marker');
    git('rm','-q','--cached','dist/injected.js');rmSync(join(dir,'dist','injected.js'));
    rmSync(join(dir,'dist','index.html'));symlinkSync('../a.txt',join(dir,'dist','index.html'));
    assert.equal(publicRevision(runGit(dir),out),null,'output swapped for a symlink blocks the marker');
    rmSync(join(dir,'dist','index.html'));writeFileSync(join(dir,'dist','index.html'),'old');
    assert.equal(publicRevision(runGit(dir),out),next);
    writeFileSync(join(dir,'b.txt'),'b');
    assert.equal(publicRevision(runGit(dir)),null,'untracked file makes it dirty');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('ordinary builds (npm test builds first) leave the marker out',()=>{
  if(process.env.PUBLIC_BUILD_ID==='1')return;
  assert.doesNotMatch(readFileSync('dist/index.html','utf8'),/build-revision/);
  assert.doesNotMatch(readFileSync('dist/server/index.js','utf8'),/build-revision/);
});
