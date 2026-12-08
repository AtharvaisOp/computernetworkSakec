"use strict";
const resolveStopwords = new Set('a an and are as at be by for from in into is it its of on or the to with vs versus via their such using used basic basics concept concepts introduction overview types type various different need'.split(' '));
const resolvePhraseMax = 200;
// A phrase is resolved when one entry covers this share of the phrase's word weight and no runner-up scores within
// resolveTieShare of it. A partial match (resolvePartialCoverage or more) is ambiguous: its candidates go to the next tier.
const resolveMinCoverage = 0.6, resolvePartialCoverage = 0.25, resolveTieShare = 0.8;
function resolveTokens(text) {
    return text.toLowerCase().replace(/[`'’]/g, '').split(/[^a-z0-9]+/).filter(w => w && !resolveStopwords.has(w)).map(w => w.length <= 3 || /(ss|us|is)$/.test(w) ? w : w.endsWith('sses') ? w.slice(0, -2) : w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.endsWith('s') ? w.slice(0, -1) : w);
}
/** Splits topic text into phrases at commas, semicolons, ". " and ": " outside parentheses. */
function resolvePhrases(text) {
    const out = [];
    let depth = 0, cur = '';
    for (let i = 0; i < text.length; i++) {
        const ch = text[i], after = text[i + 1] ?? ' ';
        if (ch === '(')
            depth++;
        else if (ch === ')')
            depth = Math.max(0, depth - 1);
        if (depth === 0 && (ch === ',' || ch === ';' || ((ch === '.' || ch === ':') && /\s/.test(after)))) {
            out.push(cur);
            cur = '';
            continue;
        }
        cur += ch;
    }
    out.push(cur);
    return out.map(p => p.replace(/^[\s\-–]+|[\s\-–.]+$/g, '').slice(0, resolvePhraseMax)).filter(p => resolveTokens(p).length);
}
function resolveMatcher(index) {
    const docs = index.entries.map(e => resolveTokens([e.title, ...e.aliases].join(' ')));
    const avg = docs.reduce((s, d) => s + d.length, 0) / Math.max(1, docs.length), df = new Map();
    for (const d of docs)
        for (const w of new Set(d))
            df.set(w, (df.get(w) ?? 0) + 1);
    const idf = (w) => Math.log(1 + (docs.length - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
    return (phrase) => {
        const q = [...new Set(resolveTokens(phrase))], weight = q.reduce((s, w) => s + idf(w), 0);
        return docs.map((d, i) => {
            let score = 0, covered = 0;
            for (const w of q) {
                const tf = d.filter(x => x === w).length;
                if (!tf)
                    continue;
                covered += idf(w);
                score += idf(w) * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * d.length / avg));
            }
            return { id: index.entries[i].id, score: Math.round(score * 1000) / 1000, coverage: weight ? Math.round(covered / weight * 1000) / 1000 : 0 };
        }).filter(m => m.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
    };
}
function resolveStatus(matches) {
    const [top, second] = matches;
    if (!top || top.coverage < resolvePartialCoverage)
        return 'unknown';
    if (top.coverage < resolveMinCoverage)
        return 'ambiguous';
    return second && second.coverage >= resolveMinCoverage && second.score >= top.score * resolveTieShare ? 'ambiguous' : 'resolved';
}
function resolveSyllabus(text, index) {
    const tree = parseSyllabus(text), match = resolveMatcher(index), items = [];
    for (const m of tree.modules)
        for (const t of m.topics)
            for (const phrase of resolvePhrases(t.text)) {
                const matches = match(phrase);
                items.push({ module: m.n, code: t.code, phrase, status: resolveStatus(matches), matches });
            }
    const counts = { resolved: 0, ambiguous: 0, unknown: 0 };
    for (const i of items)
        counts[i.status]++;
    return { version: 1, modules: tree.modules.length, topics: tree.modules.reduce((s, m) => s + m.topics.length, 0), items, warnings: tree.warnings, counts };
}
/** The Worker's check of a browser report: the browser is untrusted, so shapes, sizes and entry IDs are revalidated. */
function validResolutionReport(x, index) {
    const ids = new Set(index.entries.map(e => e.id)), statuses = ['resolved', 'ambiguous', 'unknown'];
    const num = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
    if (!x || typeof x !== 'object' || x.version !== 1 || !num(x.modules, 50) || !num(x.topics, 500) || !Array.isArray(x.items) || x.items.length > 2000
        || !Array.isArray(x.warnings) || x.warnings.length > 100 || !x.warnings.every((w) => typeof w === 'string' && w.length <= 200))
        return false;
    const counts = { resolved: 0, ambiguous: 0, unknown: 0 };
    for (const i of x.items) {
        if (!i || typeof i !== 'object' || !num(i.module, 99) || !(i.code === null || typeof i.code === 'string' && /^\d{1,2}\.\d{1,2}$/.test(i.code))
            || typeof i.phrase !== 'string' || !i.phrase || i.phrase.length > resolvePhraseMax || !statuses.includes(i.status)
            || !Array.isArray(i.matches) || i.matches.length > 3 || !i.matches.every((m) => m && ids.has(m.id) && Number.isFinite(m.score) && m.coverage >= 0 && m.coverage <= 1)
            || (i.status !== 'unknown' && !i.matches.length))
            return false;
        counts[i.status]++;
    }
    return !!x.counts && statuses.every(s => x.counts[s] === counts[s]);
}
