"use strict";
// Watermarks and page furniture that pdf text extraction drops into the middle of tables.
const syllabusNoise = /^(draft copy|page \d+( of \d+)?|\d+ of \d+)$/i;
// The table header: a "Module" cell (pdf text can split it as "Modul" / "e") or the "Content … Hrs" column row.
const syllabusTableStart = /^modul(e\b|$)|\b(contents?|topics)\b.*\b(hrs|hours)\b/i;
const syllabusTableEnd = /^(text ?books?|reference ?books?|references|assessment|useful links|suggested|total\b)/i;
function parseSyllabus(input) {
    const lines = input.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l && !syllabusNoise.test(l));
    const warnings = [];
    let start = lines.findIndex(l => syllabusTableStart.test(l));
    if (start < 0) {
        warnings.push('No "Module" table header found; read the whole text as the table.');
        start = -1;
    }
    const modules = [];
    let module = null, topic = null, body = [], titleOpen = false;
    const closeTopic = () => {
        if (module && body.length) {
            const text = body.join(' ').trim();
            if (topic)
                topic.text = text;
            else
                module.topics.push({ code: null, text });
        }
        body = [];
        topic = null;
    };
    for (const line of lines.slice(start + 1)) {
        if (syllabusTableEnd.test(line)) {
            if (modules.length)
                break;
            else
                continue;
        }
        const next = module ? module.n + 1 : null;
        const mod = /^(\d{1,2})(?:\.0)?\s+([A-Za-z].*?)(?:\s+(\d{1,2}))?$/.exec(line);
        const top = /^(\d{1,2})\.([1-9]\d?)(?:\s+(.*))?$/.exec(line);
        if (mod && !/^\d+\.[1-9]/.test(line) && (next === null || Number(mod[1]) === next)) {
            closeTopic();
            module = { n: Number(mod[1]), title: mod[2], hours: mod[3] ? Number(mod[3]) : null, topics: [] };
            modules.push(module);
            titleOpen = module.hours === null && /(\band|\bof|\bfor|\bthe|\bto|\bin|&|,|-)$/i.test(module.title);
            continue;
        }
        if (!module)
            continue;
        if (/^\d{1,3}$/.test(line)) {
            // A bare number is the module's hours when its title row had none; otherwise it is a total.
            if (module.hours === null && !module.topics.length && !body.length) {
                module.hours = Number(line);
                titleOpen = false;
            }
            continue;
        }
        if (top && Number(top[1]) === module.n) {
            closeTopic();
            topic = { code: `${top[1]}.${top[2]}`, text: '' };
            module.topics.push(topic);
            if (top[3])
                body.push(top[3]);
            titleOpen = false;
            continue;
        }
        if (titleOpen && !topic && !body.length) {
            module.title += ' ' + line;
            titleOpen = /(\band|\bof|\bfor|\bthe|\bto|\bin|&|,|-)$/i.test(line);
            continue;
        }
        body.push(line);
    }
    closeTopic();
    if (!modules.length)
        warnings.push('No modules found.');
    for (const m of modules) {
        if (!m.topics.length)
            warnings.push(`Module ${m.n} has no topics.`);
        if (m.hours === null)
            warnings.push(`Module ${m.n} has no hours.`);
        for (const t of m.topics)
            if (!t.text)
                warnings.push(`Topic ${t.code} has no text.`);
    }
    return { modules, warnings };
}
