/** The concept index the browser downloads to resolve a syllabus (design §R2.2). It holds first-party data only:
 * catalogue concept titles and aliases with the module they belong to. YouTube titles are never indexed. */
interface ConceptIndexEntry {id:string;subject:string;module:string;title:string;aliases:string[]}
interface ConceptIndex {version:1;entries:ConceptIndexEntry[]}

/** Each subject's finest catalogue unit becomes an entry: revision concepts where a subject has them (Compiler Design),
 * otherwise its module syllabus topics (Computer Networks). */
function buildConceptIndex(modules:Record<string,StudyModule>,concepts:{id:string;module:number;title:string}[],conceptSubject:string):ConceptIndex{
 const entries:ConceptIndexEntry[]=[];
 for(const m of Object.values(modules))if(m.subjectId!==conceptSubject)
  m.topics.forEach((title,i)=>entries.push({id:`topic/${m.id}/${i+1}`,subject:m.subjectId,module:m.id,title,aliases:[]}));
 for(const c of concepts)entries.push({id:`concept/${c.id}`,subject:conceptSubject,module:`${conceptSubject}-m${c.module}`,title:c.title,aliases:[]});
 return {version:1,entries};
}
