"use strict";
const studyModules = {
    m3: { id: 'm3', subjectId: 'cn', number: 3, name: 'Network Layer', marks: 22.4, weight: '37.33%', sections, topics, practice, practiceLabel: 'Numerical practice', masteryLabel: 'numerical skills', stages: ['Not started', 'Practising', 'Mastered'], lectures: [] },
    m4: { id: 'm4', subjectId: 'cn', number: 4, name: 'Transport Layer', marks: 19.6, weight: '32.67%', sections: m4Sections, topics: m4Topics, practice: m4Concepts, practiceLabel: 'Concept mastery', masteryLabel: 'concepts', stages: ['Not started', 'Learning', 'Practising', 'Mastered'], lectures: [] },
    ...(typeof compilerModuleData === 'undefined' ? {} : compilerModuleData)
};
for (const mod of Object.values(studyModules))
    mod.lectures = mod.sections.flatMap(s => s.rows);
const lectures = studyModules.m3.lectures;
const speeds = [1, 1.25, 1.5, 1.75, 2];
const defaults = { theme: 'light', speed: 1, 'm4/speed': 1, lastSubject: 'cn' };
const lectureModule = (l) => l.uid.slice(0, l.uid.lastIndexOf('-l'));
const key = (lecture, field) => `${lectureModule(lecture)}/${lecture.uid}/${field}`;
const pk = (p, mod = 'm3') => `${mod}/practice/${p.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
const speedKey = (mod) => mod === 'm3' ? 'speed' : `${mod}/speed`;
for (const mod of Object.values(studyModules)) {
    defaults[`${mod.id}/lastActive`] = '';
    defaults[speedKey(mod.id)] = 1;
    for (const l of mod.lectures) {
        defaults[key(l, 'done')] = false;
        defaults[key(l, 'revision')] = false;
        defaults[key(l, 'note')] = '';
        defaults[key(l, 'position')] = 0;
    }
    for (const p of mod.practice)
        defaults[pk(p, mod.id)] = mod.stages[0];
}
// A removed lecture may still exist in earlier browser/account records and backup files.
defaults[`cd-m4/${retiredCompilerLecture}/done`] = false;
defaults[`cd-m4/${retiredCompilerLecture}/revision`] = false;
defaults[`cd-m4/${retiredCompilerLecture}/note`] = '';
defaults[`cd-m4/${retiredCompilerLecture}/position`] = 0;
function valid(data, strict = false) {
    return data !== null && typeof data === 'object' && !Array.isArray(data) && Object.entries(data).every(([k, v]) => {
        if (!Object.hasOwn(defaults, k))
            return false;
        if (k === 'lastSubject')
            return typeof v === 'string' && ['cn', 'cd', 'bi', 'mad', 'ml', 'nlp'].includes(v);
        if (k.startsWith('recall/'))
            return validateRecallValue(k, v);
        if (k.startsWith('quiz/'))
            return validQuizValue(k, v, strict);
        if (k.startsWith('concept/') && k.endsWith('/note'))
            return typeof v === 'string' && v.length <= 8000;
        if (k === 'theme')
            return ['dark', 'light'].includes(v);
        if (k === 'speed' || k.endsWith('/speed'))
            return typeof v === 'number' && speeds.includes(v);
        const mod = studyModules[k.split('/')[0]];
        if (k.endsWith('/lastActive'))
            return v === '' || (mod.id === 'cd-m4' && v === retiredCompilerLecture) || mod.lectures.some(l => l.uid === v);
        if (k.endsWith('/position'))
            return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 86400;
        if (k.includes('/practice/'))
            return typeof v === 'string' && mod.stages.includes(v);
        if (k.endsWith('/note'))
            return typeof v === 'string' && v.length <= 8000;
        return typeof v === 'boolean';
    });
}
const aliases = new Map();
for (const l of lectures)
    for (const id of [l.id, l.legacyVideo].filter(Boolean))
        for (const field of ['done', 'revision', 'note'])
            aliases.set('m3/' + id + '/' + field, key(l, field));
function migrate(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return data;
    const result = { ...data };
    for (const [old, current] of aliases)
        if (Object.hasOwn(result, old)) {
            if (!Object.hasOwn(result, current))
                result[current] = result[old];
            delete result[old];
        }
    migrateRetiredRecall(result);
    return result;
}
function nextLecture(items, record, last) {
    return items.find(l => l.uid === last && !record[key(l, 'done')]) || items.find(l => !record[key(l, 'done')]);
}
function initialLectureSection(mod, record) {
    const next = nextLecture(mod.lectures, record, record[`${mod.id}/lastActive`]);
    return next ? mod.sections.find(section => section.rows.some(lecture => lecture.uid === next.uid))?.name ?? null : null;
}
function viewingSummary(mod, record) {
    const remaining = mod.lectures.filter(l => !record[key(l, 'done')]);
    const unknown = remaining.filter(l => !l.time).length;
    const seconds = remaining.reduce((sum, l) => {
        if (l.durationSeconds != null)
            return sum + l.durationSeconds;
        const parts = String(l.time || '0').split(':').map(Number);
        return sum + parts.reduce((acc, p) => acc * 60 + p, 0);
    }, 0);
    const core = mod.lectures.filter(l => !l.workedExample);
    const covered = mod.topics.filter((_, i) => {
        const id = mod.number + '.' + (i + 1), matches = core.filter(l => l.topicIds.includes(id));
        return matches.length && matches.every(l => record[key(l, 'done')]);
    }).length;
    return { remaining, unknown, covered, seconds, coreTotal: core.length, coreDone: core.filter(l => record[key(l, 'done')]).length, minutes: Math.ceil(seconds / 60 / (record[speedKey(mod.id)] || 1)), done: mod.lectures.length - remaining.length };
}
function playbackStart(l, position) {
    const start = l.startSeconds ?? 0, end = l.endSeconds ?? Infinity;
    const saved = Math.floor(Number(position) || 0);
    return saved >= start && saved < end - 1 ? saved : start;
}
function youtubeWatch(l, position = 0) {
    const url = new URL('https://www.youtube.com/watch');
    url.searchParams.set('v', l.id);
    const start = playbackStart(l, position);
    if (start)
        url.searchParams.set('t', start + 's');
    return url.href;
}
// madeForKids (RULES.md 25): the no-cookie host and no player API, so nothing about the viewer is tracked.
function youtubeEmbed(l, origin, position = 0, madeForKids = false) {
    const url = new URL('https://www.' + (madeForKids ? 'youtube-nocookie' : 'youtube') + '.com/embed/' + encodeURIComponent(l.id));
    url.search = new URLSearchParams({ ...(madeForKids ? {} : { enablejsapi: '1', origin }), playsinline: '1', start: String(playbackStart(l, position)) }).toString();
    if (l.endSeconds != null)
        url.searchParams.set('end', String(l.endSeconds));
    return url.href;
}
function progressPercent(done, total) {
    return Math.max(0, Math.min(100, total ? Math.round(100 * done / total) : 0));
}
function progressFrame(value, elapsed) {
    const t = Math.max(0, Math.min(1, elapsed / 720));
    return Math.min(value, Math.floor(value * (1 - (1 - t) ** 3) + Number.EPSILON));
}
