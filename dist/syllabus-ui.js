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
const syllabusDuration = (s) => s === null ? '' : Math.floor(s / 3600) ? Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const syllabusWatch = (id) => 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
// Picks keep no playback position, so they play without the player API from the no-cookie host: nothing is tracked.
const syllabusEmbed = (id) => 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) + '?playsinline=1';
/** Dialog body for playing a student's pick inside the site. */
function syllabusPlayerHTML(phrase, p) {
    return '<div class="eyebrow">Your pick · ' + syllabusEsc(phrase) + '</div><h2 id="pickTitle" tabindex="-1">' + syllabusEsc(p.title ?? 'YouTube video') + '</h2>'
        + '<iframe id="pickFrame" src="' + syllabusEsc(syllabusEmbed(p.id)) + '" title="' + syllabusEsc((p.title ?? 'Video') + ' · YouTube video player') + '" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>'
        + (p.title ? '<p class="muted">' + syllabusVideoMeta(p) + '</p>' : '')
        + '<p><a class="quiet" href="' + syllabusWatch(p.id) + '" target="_blank" rel="noopener">Open on YouTube</a></p>';
}
const syllabusVideoMeta = (v) => [v.channel, syllabusDuration(v.duration), v.madeForKids ? 'Made for kids' : ''].filter(Boolean).map(syllabusEsc).join(' · ');
/** YouTube's results for one topic, unmodified and in YouTube's order (RULES.md 23). */
function syllabusVideosHTML(results, item) {
    return '<p class="muted">Results from YouTube, in YouTube\'s order. Pick one to keep it with this topic. '
        + '<a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a></p>'
        + (results.length ? results.map(v => '<div class="setting syllabusVideo"><img src="https://i.ytimg.com/vi/' + encodeURIComponent(v.id) + '/mqdefault.jpg" alt="" width="120" height="68" loading="lazy">'
            + '<span><a href="' + syllabusWatch(v.id) + '" target="_blank" rel="noopener">' + syllabusEsc(v.title) + '</a><small class="muted">' + syllabusVideoMeta(v) + '</small></span>'
            + '<button type="button" data-pick="' + syllabusEsc(v.id) + '" data-item="' + item + '" aria-label="Pick ' + syllabusEsc(v.title) + '">Pick</button></div>').join('')
            : '<p class="info">YouTube found no videos for this topic.</p>');
}
function syllabusReportHTML(report, index, modules, picks = null) {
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
    report.items.forEach((item, n) => byModule.set(item.module, [...(byModule.get(item.module) ?? []), [item, n]]));
    // Only a saved syllabus (picks !== null) can keep picks, so only it offers "Find videos".
    const videos = (i, n) => {
        if (!picks || i.status !== 'unknown')
            return '';
        const p = picks[n];
        return (p ? '<small class="resolveStatus picked"><b>Your pick</b>: <a href="' + syllabusWatch(p.id) + '" target="_blank" rel="noopener">' + syllabusEsc(p.title ?? 'YouTube video') + '</a>'
            + (p.title ? ' <small>' + syllabusVideoMeta(p) + '</small>' : '') + '</small>' : '')
            + '<span class="syllabusActions">' + (p ? '<button type="button" data-play="' + n + '">Play</button>' : '') + '<button type="button" data-find="' + n + '">' + (p ? 'Change video' : 'Find videos') + '</button>'
            + (p ? '<button type="button" class="quiet" data-unpick="' + n + '">Remove pick</button>' : '') + '</span>';
    };
    return '<div class="panelHead"><h2>Results</h2></div>'
        + '<p class="info">' + count(report.modules, 'module') + ' · ' + count(report.topics, 'topic') + ' · ' + report.counts.resolved + ' matched · ' + report.counts.ambiguous + ' to choose · ' + report.counts.unknown + ' not on this site yet</p>'
        + report.warnings.map(w => '<p class="info syllabusWarning" role="alert">' + syllabusEsc(w) + '</p>').join('')
        + [...byModule].map(([m, items]) => '<div class="block"><h3>Module ' + m + '</h3>' + items.map(([i, n]) => '<div class="setting syllabusItem"><span>' + (i.code ? '<b>' + syllabusEsc(i.code) + '</b> ' : '') + syllabusEsc(i.phrase) + '</span>'
            + '<small class="resolveStatus ' + i.status + '"><b>' + label[i.status] + '</b>'
            + (i.status === 'resolved' ? ': ' + where(i.matches[0].id) : i.status === 'ambiguous' ? ': ' + i.matches.map(m => where(m.id)).join(' / ') : '')
            + '</small>' + videos(i, n) + '</div>' + (picks && i.status === 'unknown' ? '<div class="syllabusVideos" id="syllabusVideos' + n + '" hidden></div>' : '')).join('') + '</div>').join('');
}
function syllabusSavedHTML(saved) {
    return saved.map(s => '<div class="setting syllabusItem"><span><b>' + syllabusEsc(s.title) + '</b> <small class="muted">' + syllabusEsc(new Date(s.savedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))
        + ' · ' + s.report.counts.resolved + ' matched, ' + s.report.counts.ambiguous + ' to choose, ' + s.report.counts.unknown + ' not on site</small></span>'
        + '<span class="syllabusActions"><button type="button" data-open="' + syllabusEsc(s.id) + '">Open</button><button type="button" data-delete="' + syllabusEsc(s.id) + '" aria-label="Delete ' + syllabusEsc(s.title) + '">Delete</button></span></div>').join('');
}
function mountSyllabusPage(root, getIndex, modules, account) {
    root.innerHTML = '<div class="eyebrow"><span class="tick"></span> MY SYLLABUS</div><h1 id="syllabusHeading">Map your syllabus</h1>'
        + '<p class="sub">Paste one subject\'s syllabus or choose its PDF. It is read on this device, and nothing is sent anywhere unless you save the result to your account. Each topic is matched to the lectures and notes already on this site.</p>'
        + '<div class="block syllabusInput"><label for="syllabusText">Syllabus text</label>'
        + '<textarea id="syllabusText" rows="10" spellcheck="false" placeholder="Module   Content   Hrs&#10;1 Introduction to Networking 4&#10;1.1 Network topology, protocol hierarchies, ..."></textarea>'
        + '<div class="syllabusActions"><label class="fileButton">Choose PDF<input id="syllabusFile" type="file" accept="application/pdf,.pdf"></label>'
        + '<button id="syllabusRun" type="button">Match topics</button></div></div>'
        + '<p id="syllabusStatus" class="info" role="status" aria-live="polite"></p>'
        + '<div id="syllabusSave" class="block syllabusInput" hidden><label for="syllabusTitle">Save this result to your account</label>'
        + '<div class="syllabusActions"><input id="syllabusTitle" maxlength="80" autocomplete="off" placeholder="e.g. Computer Network, Sem 5"><button id="syllabusSaveButton" type="button">Save</button></div>'
        + '<small class="muted">Saves the topics and matches below, not your file or pasted text.</small></div>'
        + '<div id="syllabusReport"></div><section id="syllabusSaved" hidden><div class="panelHead"><h2>Saved syllabi</h2></div><div id="syllabusSavedList" class="block"></div></section>';
    const text = mustQuery('#syllabusText', root), file = mustQuery('#syllabusFile', root);
    const status = mustQuery('#syllabusStatus', root), out = mustQuery('#syllabusReport', root);
    const saveBox = mustQuery('#syllabusSave', root), title = mustQuery('#syllabusTitle', root);
    const savedBox = mustQuery('#syllabusSaved', root), savedList = mustQuery('#syllabusSavedList', root);
    let current = null, saved = [], openId = '';
    const api = (method, path, body) => fetch(path, { method, credentials: 'same-origin',
        headers: { 'X-Notebook-Account': account, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const show = (report, picks = null) => { const index = getIndex(); out.innerHTML = syllabusReportHTML(report, index, modules, picks); };
    const showOpen = () => { const s = saved.find(x => x.id === openId); if (s)
        show(s.report, s.picks); };
    const loadSaved = async () => {
        if (!account)
            return;
        try {
            const res = await api('GET', '/syllabi');
            if (!res.ok)
                return; // ChatGPT Sites mode has no saved syllabi.
            saved = await res.json();
            savedList.innerHTML = syllabusSavedHTML(saved);
            savedBox.hidden = !saved.length;
        }
        catch { }
    };
    const run = () => {
        if (!text.value.trim()) {
            status.textContent = 'Paste the syllabus text or choose a PDF first.';
            out.replaceChildren();
            saveBox.hidden = true;
            current = null;
            return;
        }
        current = resolveSyllabus(text.value, getIndex());
        openId = '';
        show(current);
        saveBox.hidden = !account;
        status.textContent = 'Done. Nothing left this device.' + (account ? '' : ' Sign in to save results.');
    };
    mustQuery('#syllabusSaveButton', root).onclick = async () => {
        if (!current)
            return;
        if (!title.value.trim()) {
            status.textContent = 'Give this syllabus a name to save it.';
            title.focus();
            return;
        }
        status.textContent = 'Saving…';
        try {
            const res = await api('POST', '/syllabi', { title: title.value.trim(), report: current });
            if (!res.ok) {
                status.textContent = res.status === 409 ? ((await res.json()).error ?? 'Could not save.') : 'Could not save. Try again after signing in again.';
                return;
            }
            status.textContent = 'Saved "' + title.value.trim() + '" to your account.';
            title.value = '';
            saveBox.hidden = true;
            await loadSaved();
        }
        catch {
            status.textContent = 'Could not save. Check your connection.';
        }
    };
    savedList.onclick = async (e) => {
        const button = e.target instanceof Element ? e.target.closest('button[data-open],button[data-delete]') : null;
        const item = saved.find(s => s.id === (button?.dataset.open ?? button?.dataset.delete));
        if (!button || !item)
            return;
        if (button.dataset.open) {
            current = null;
            openId = item.id;
            saveBox.hidden = true;
            showOpen();
            status.textContent = 'Showing saved "' + item.title + '". Topics not on this site can get a video from YouTube.';
            out.scrollIntoView({ block: 'start' });
            return;
        }
        if (!confirm('Delete "' + item.title + '"? This cannot be undone.'))
            return;
        const res = await api('DELETE', '/syllabi/' + encodeURIComponent(item.id)).catch(() => null);
        status.textContent = res?.ok ? 'Deleted "' + item.title + '".' : 'Could not delete. Try again.';
        if (res?.ok && openId === item.id) {
            openId = '';
            out.replaceChildren();
        }
        await loadSaved();
    };
    out.onclick = async (e) => {
        const button = e.target instanceof Element ? e.target.closest('button[data-find],button[data-pick],button[data-unpick],button[data-play]') : null;
        const open = saved.find(s => s.id === openId);
        if (!button || !open)
            return;
        if (button.dataset.play) {
            const n = Number(button.dataset.play), pick = open.picks[n];
            if (!pick)
                return;
            modal(syllabusPlayerHTML(open.report.items[n].phrase, pick));
            const dialog = mustQuery('#dialog');
            dialog.classList.add('playerDialog');
            // Closing removes the iframe with the rest of the dialog body, which stops playback.
            dialog.addEventListener('close', () => { dialog.classList.remove('playerDialog'); mustQuery('#dialogBody').replaceChildren(); button.focus(); }, { once: true });
            mustQuery('#pickTitle').focus({ preventScroll: true });
            return;
        }
        if (button.dataset.find) {
            const n = Number(button.dataset.find), box = mustQuery('#syllabusVideos' + n, out);
            box.hidden = false;
            box.textContent = 'Searching YouTube…';
            try {
                const res = await api('GET', '/videos/search?q=' + encodeURIComponent(open.report.items[n].phrase));
                const data = await res.json();
                if (!res.ok || !data.results) {
                    box.innerHTML = '<p class="info">' + syllabusEsc(data.error ?? 'Video search failed. Try again later.') + '</p>';
                    return;
                }
                box.innerHTML = syllabusVideosHTML(data.results, n);
            }
            catch {
                box.innerHTML = '<p class="info">Video search failed. Check your connection.</p>';
            }
            return;
        }
        const n = Number(button.dataset.pick ? button.dataset.item : button.dataset.unpick);
        const res = await api('PUT', '/syllabi/' + encodeURIComponent(open.id) + '/picks', { item: n, videoId: button.dataset.pick ?? null }).catch(() => null);
        if (!res?.ok) {
            status.textContent = res ? ((await res.json().catch(() => ({}))).error ?? 'Could not save the pick.') : 'Could not save the pick. Check your connection.';
            return;
        }
        status.textContent = button.dataset.pick ? 'Saved your pick for "' + open.report.items[n].phrase + '".' : 'Removed the pick.';
        await loadSaved();
        showOpen();
        mustQuery('[data-find="' + n + '"]', out).focus();
    };
    void loadSaved();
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
