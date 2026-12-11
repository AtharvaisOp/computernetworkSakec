import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {publicRevision,runGit,withRevisionMarker} from './scripts/build-id.cjs';
const assets:Record<string,string>={},assetAliases:Record<string,string>={};
for(const name of ['index.html','style.css','data.js','m4-data.js','compiler-content.js','compiler-lectures.js','compiler.js','schema.js','recall-model.js','quiz-schema.js','cards.js','quiz.js','topic-notes.js','m4-notes.js','player.js','exams.js','recall-ui.js','resolve/index-format.js','resolve/parse.js','resolve/match.js','syllabus-ui.js','app.js'])assets['/'+name]=await readFile((name.endsWith('.js')?'.build/src/':'src/')+name,'utf8');
// New documents select the exact scripts and CSS for this build across a rolling deploy.
assets['/index.html']=assets['/index.html'].replace(/((?:src|href)=")(\/(?:[-a-z0-9/]+\.js|style\.css))(")/g,(match,open,url,close)=>{
 if(!(url in assets))return match;
 const digest=createHash('sha256').update(assets[url]).digest('hex').slice(0,12);
 const versioned=url.replace(/\.(js|css)$/,'-' + digest + '.$1');
 assetAliases[versioned]=url;
 return open+versioned+close;
});
// pdf.js stays at fixed URLs: it is loaded by dynamic import and as a module worker, not from index.html.
for(const name of ['pdf.min.mjs','pdf.worker.min.mjs'])assets['/'+name]=await readFile('node_modules/pdfjs-dist/build/'+name,'utf8');
// Release builds only (PUBLIC_BUILD_ID=1): mark the verified public commit; skip it when that cannot be proven.
if(process.env.PUBLIC_BUILD_ID==='1'){
 const sha=publicRevision(runGit(process.cwd()),new Set([...Object.keys(assets).map(path=>'dist'+path),'dist/server/index.js','dist/.openai/hosting.json']));
 if(sha)assets['/index.html']=withRevisionMarker(assets['/index.html'],sha);
 else console.warn('PUBLIC_BUILD_ID: no build-revision marker (tree not clean, origin not the public repo, or HEAD not on origin/main).');
}
await mkdir('dist/resolve',{recursive:true});
for(const [path,body] of Object.entries(assets))await writeFile('dist'+path,body);
await mkdir('dist/server',{recursive:true});
await mkdir('dist/.openai',{recursive:true});
await writeFile('dist/server/index.js',['const assets='+JSON.stringify(assets)+';const assetAliases='+JSON.stringify(assetAliases)+';',assets['/data.js'],assets['/m4-data.js'],assets['/compiler-content.js'],assets['/compiler-lectures.js'],assets['/compiler.js'],assets['/schema.js'],assets['/recall-model.js'],assets['/quiz-schema.js'],assets['/resolve/index-format.js'],assets['/resolve/match.js'],await readFile('.build/worker.mjs','utf8')].join('\n'));
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
