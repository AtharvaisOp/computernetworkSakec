export {};
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {createContext,runInContext} from 'node:vm';
import {gzipSync} from 'node:zlib';

// WS-D slice 2: the "My syllabus" page, the shipped resolve scripts and pdf.js, and their size budgets.
const root=join(__dirname,'../..'), dist=(p:string)=>join(root,'dist',p);
const ctx=createContext({URL,URLSearchParams});
for(const x of ['data','m4-data','compiler-content','compiler-lectures','compiler','schema','resolve/index-format','resolve/parse','resolve/match','syllabus-ui']){
 const filename=join(root,'.build/src',x+'.js');
 runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const run=(code:string)=>runInContext(code,ctx);
const report=(text:string)=>run(`(text=>{const index=buildConceptIndex(studyModules,compilerContent.concepts,'cd');
 return syllabusReportHTML(resolveSyllabus(text,index),index,studyModules)})`)(text) as string;

test('the report shows each phrase with its match and escapes syllabus text', () => {
 const html=report('Module Content Hrs\n4 Transport Layer 6\n4.1 TCP timers, <img src=x onerror=alert(1)>, Berkeley Sockets\n4.2 DNS');
 assert.match(html,/1 module · 2 topics · 2 matched · 0 to choose · 2 not on this site yet/);
 assert.match(html,/<b>4\.1<\/b> TCP timers<\/span><small class="resolveStatus resolved"><b>Matched<\/b>: TCP Timers <small>· Computer Networks M04<\/small>/);
 assert.match(html,/&#60;img src=x onerror=alert\(1\)&#62;/);
 assert.doesNotMatch(html,/<img/);
 assert.match(html,/<b>Not on this site yet<\/b>/);
});

test('parse warnings reach the page and an empty report still renders', () => {
 const html=report('Just some notes without a module table');
 assert.match(html,/0 modules · 0 topics/);
 assert.match(html,/role="alert">No &#34;Module&#34; table header found/);
});

test('a PDF with almost no text per page is treated as scanned', () => {
 const scanned=run('syllabusPdfLooksScanned') as (t:string,p:number)=>boolean;
 assert.equal(scanned('',1),true);
 assert.equal(scanned('x'.repeat(39),1),true);
 assert.equal(scanned('x'.repeat(40),1),false);
 assert.equal(scanned('x'.repeat(100)+' \n'.repeat(500),3),true,'whitespace does not count');
 assert.equal(scanned('Module Content Hrs\n4 Transport Layer 6\n4.1 Transport service primitives',1),false);
});

test('the page, its scripts and pdf.js are served as JavaScript under the same strict policy', async () => {
 const worker=(await import('data:text/javascript;base64,'+readFileSync(dist('server/index.js')).toString('base64'))).default;
 const get=(p:string)=>worker.fetch(new Request('https://notebook.test'+p),{});
 const page=await get('/');
 const html=await page.text();
 assert.match(page.headers.get('content-security-policy')!,/script-src 'self' https:\/\/www\.youtube\.com/);
 assert.match(html,/<section class="wrap syllabusPage" id="syllabusPage" aria-labelledby="syllabusHeading" hidden><\/section>/);
 const scripts=[...html.matchAll(/<script src="([^"]+)"/g)].map(m=>m[1]);
 for(const name of ['resolve/index-format','resolve/parse','resolve/match','syllabus-ui']){
  const src=scripts.find(s=>new RegExp('^/'+name+'-[0-9a-f]{12}\\.js$').test(s));
  assert.ok(src,`${name} is versioned in index.html`);
  assert.ok(scripts.indexOf(src!)<scripts.findIndex(s=>s.startsWith('/app-')),`${name} loads before app.js`);
  const r=await get(src!);
  assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'text/javascript; charset=utf-8');
 }
 for(const p of ['/pdf.min.mjs','/pdf.worker.min.mjs']){
  const r=await get(p);
  assert.equal(r.status,200,p);assert.equal(r.headers.get('content-type'),'text/javascript; charset=utf-8',p);
 }
});

test('the browser engine, pdf.js and the Worker bundle stay within their size budgets', t => {
 const size=(p:string)=>statSync(dist(p)).size;
 const engine=['resolve/index-format.js','resolve/parse.js','resolve/match.js','syllabus-ui.js'].reduce((s,p)=>s+size(p),0);
 const pdf=size('pdf.min.mjs')+size('pdf.worker.min.mjs');
 const bundle=gzipSync(readFileSync(dist('server/index.js'))).length;
 t.diagnostic(`engine ${engine} B · pdf.js ${pdf} B · Worker bundle ${bundle} B gzipped`);
 assert.ok(engine<=24*1024,`engine ${engine}`);
 // pdf.js is downloaded only when a student picks a PDF; the budget stops an accidental non-minified or legacy build.
 assert.ok(pdf<=2*1024*1024,`pdf.js ${pdf}`);
 // Cloudflare's free plan rejects Workers over 3 MB gzipped; keep headroom for content growth.
 assert.ok(bundle<=2.5*1024*1024,`bundle ${bundle}`);
});
