"use strict";
/** Each subject's finest catalogue unit becomes an entry: revision concepts where a subject has them (Compiler Design),
 * otherwise its module syllabus topics (Computer Networks). */
function buildConceptIndex(modules, concepts, conceptSubject) {
    const entries = [];
    for (const m of Object.values(modules))
        if (m.subjectId !== conceptSubject)
            m.topics.forEach((title, i) => entries.push({ id: `topic/${m.id}/${i + 1}`, subject: m.subjectId, module: m.id, title, aliases: [] }));
    for (const c of concepts)
        entries.push({ id: `concept/${c.id}`, subject: conceptSubject, module: `${conceptSubject}-m${c.module}`, title: c.title, aliases: [] });
    return { version: 1, entries };
}
