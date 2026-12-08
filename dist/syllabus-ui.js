"use strict";
/** "My syllabus" (design §R2.2, Tier 0): paste text or choose a PDF; it is parsed and matched on this device and never uploaded.
 * shortcut: parsing and matching run on the main thread (milliseconds for one subject); move them into a Web Worker when embeddings arrive. */
const syllabusPdfMaxBytes = 15 * 1024 * 1024;
// Fewer extracted characters than this per page means a scanned PDF with no text layer; OCR is Phase 5.
const syllabusScannedCharsPerPage = 40;
const syllabusEsc = (s) => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
async function syllabusPdfText(data) {
    const url = '/pdf.min.mjs';
    const pdfjs = await import(url);
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
    const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false });
    try {
        const doc = await task.promise;
        let text = '';
        for (let p = 1; p <= doc.numPages; p++) {
            const content = await (await doc.getPage(p)).getTextContent();
            for (const item of content.items)
                if ('str' in item)
                    text += item.str + (item.hasEOL ? '\n' : '');
            text += '\n';
        }
        return { text, pages: doc.numPages };
    }
    finally {
        await task.destroy();
    }
}
const syllabusPdfLooksScanned = (text, pages) => text.replace(/\s/g, '').length < syllabusScannedCharsPerPage * Math.max(1, pages);
function syllabusReportHTML(report, index, modules) {
    const entries = new Map(index.entries.map(e => [e.id, e]));
    const where = (id) => {
        const e = entries.get(id);
        if (!e)
            return '';
        const m = modules[e.module];
        return syllabusEsc(e.title) + (m ? ' <small>· ' + (e.subject === 'cn' ? 'Computer Networks' : 'Compiler Design') + ' M' + String(m.number).padStart(2, '0') + '</small>' : '');
    };
    const label = { resolved: 'Matched', ambiguous: 'Choose one', unknown: 'Not on this site yet' };
    const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    const byModule = new Map();
    for (const item of report.items)
        byModule.set(item.module, [...(byModule.get(item.module) ?? []), item]);
    return '<div class="panelHead"><h2>Results</h2></div>'
        + '<p class="info">' + count(report.modules, 'module') + ' · ' + count(report.topics, 'topic') + ' · ' + report.counts.resolved + ' matched · ' + report.counts.ambiguous + ' to choose · ' + report.counts.unknown + ' not on this site yet</p>'
        + report.warnings.map(w => '<p class="info syllabusWarning" role="alert">' + syllabusEsc(w) + '</p>').join('')
        + [...byModule].map(([n, items]) => '<div class="block"><h3>Module ' + n + '</h3>' + items.map(i => '<div class="setting syllabusItem"><span>' + (i.code ? '<b>' + syllabusEsc(i.code) + '</b> ' : '') + syllabusEsc(i.phrase) + '</span>'
            + '<small class="resolveStatus ' + i.status + '"><b>' + label[i.status] + '</b>'
            + (i.status === 'resolved' ? ': ' + where(i.matches[0].id) : i.status === 'ambiguous' ? ': ' + i.matches.map(m => where(m.id)).join(' / ') : '')
            + '</small></div>').join('') + '</div>').join('');
}
function mountSyllabusPage(root, getIndex, modules) {
    root.innerHTML = '<div class="eyebrow"><span class="tick"></span> MY SYLLABUS</div><h1 id="syllabusHeading">Map your syllabus</h1>'
        + '<p class="sub">Paste one subject\'s syllabus or choose its PDF. It is read on this device and never uploaded. Each topic is matched to the lectures and notes already on this site.</p>'
        + '<div class="block syllabusInput"><label for="syllabusText">Syllabus text</label>'
        + '<textarea id="syllabusText" rows="10" spellcheck="false" placeholder="Module   Content   Hrs&#10;1 Introduction to Networking 4&#10;1.1 Network topology, protocol hierarchies, ..."></textarea>'
        + '<div class="syllabusActions"><label class="fileButton">Choose PDF<input id="syllabusFile" type="file" accept="application/pdf,.pdf"></label>'
        + '<button id="syllabusRun" type="button">Match topics</button></div></div>'
        + '<p id="syllabusStatus" class="info" role="status" aria-live="polite"></p><div id="syllabusReport"></div>';
    const text = mustQuery('#syllabusText', root), file = mustQuery('#syllabusFile', root);
    const status = mustQuery('#syllabusStatus', root), out = mustQuery('#syllabusReport', root);
    const run = () => {
        if (!text.value.trim()) {
            status.textContent = 'Paste the syllabus text or choose a PDF first.';
            out.replaceChildren();
            return;
        }
        const index = getIndex();
        out.innerHTML = syllabusReportHTML(resolveSyllabus(text.value, index), index, modules);
        status.textContent = 'Done. Nothing left this device.';
    };
    mustQuery('#syllabusRun', root).onclick = run;
    file.onchange = async () => {
        const pdf = file.files?.[0];
        if (!pdf)
            return;
        file.value = '';
        if (pdf.size > syllabusPdfMaxBytes) {
            status.textContent = 'That PDF is over 15 MB. Paste the syllabus text instead.';
            return;
        }
        status.textContent = 'Reading ' + pdf.name + '…';
        try {
            const { text: pdfText, pages } = await syllabusPdfText(await pdf.arrayBuffer());
            if (syllabusPdfLooksScanned(pdfText, pages)) {
                status.textContent = 'This PDF looks scanned (no text layer). Paste the syllabus text instead.';
                return;
            }
            text.value = pdfText;
            run();
        }
        catch {
            status.textContent = 'Could not read that PDF. Paste the syllabus text instead.';
        }
    };
}
