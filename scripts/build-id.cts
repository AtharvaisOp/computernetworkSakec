import {execFileSync} from 'node:child_process';

// Public build marker: only with PUBLIC_BUILD_ID=1, so the tracked dist/ (checked by CI) never holds it.
// It names the exact commit only when the checkout proves it: a clean tree (untracked files too, generated dist/ aside), an origin
// that is the public GitHub repository, and HEAD already on the fetched origin/main. Otherwise no marker.
export type Git=(args:string[])=>string|null;
const PUBLIC_ORIGIN=/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)AtharvaisOp\/computernetworkSakec(?:\.git)?\/?$/i;

export const runGit=(cwd:string):Git=>args=>{
  try{return execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trimEnd();}
  catch{return null;}
};

const regenerated=(line:string)=>!line.startsWith('??')&&!line.includes(' -> ')&&line.slice(3).startsWith('dist/');

export function publicRevision(git:Git):string|null{
  const sha=git(['rev-parse','--verify','HEAD^{commit}']);
  if(!sha||!/^[0-9a-f]{40}$/.test(sha))return null;
  // Changes to tracked dist/ files don't count: this build rewrites every one of them from HEAD (so a repeated
  // release build keeps its marker). Anything else, untracked files in dist/ included, does.
  const status=git(['status','--porcelain','--untracked-files=all']);
  if(status===null||status.split('\n').some(line=>line!==''&&!regenerated(line)))return null;
  if(!PUBLIC_ORIGIN.test(git(['remote','get-url','origin'])??''))return null;
  if(git(['merge-base','--is-ancestor',sha,'refs/remotes/origin/main'])===null)return null;
  return sha;
}

export function withRevisionMarker(html:string,sha:string):string{
  if(!/^[0-9a-f]{40}$/.test(sha)||!html.includes('</head>'))throw new Error('cannot place build revision marker');
  return html.replace('</head>','<meta name="build-revision" content="'+sha+'"></head>');
}
