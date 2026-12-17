// Performance Review (360).
// The Super Admin creates a cycle and picks the participants. When the cycle opens, every participant reviews
// themselves and every other participant on each core value (rating + written justification).
// Only the Super Admin sees results: peer averages per value, self vs peers, the overall score (peers only,
// which the Super Admin can adjust with a reason), strengths, development areas and every justification.
// Data: apps/review/{ values/<id>, cycles/<cid>, reviews/<cid>/<reviewerKey>/<revieweeKey>, overrides/<cid>/<revieweeKey> }
import { r, update, onValue, push, set, get, appPath } from '../../core/firebase.js';
import { can, session, actor, isSuperAdmin, roleName } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, todayStr, objToList, fmtDateTime, byText, daysBetween, downloadBlob, safeFileName } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, tabBar, pageHeader, statCards, badge } from '../../core/ui.js';
import { audit } from '../../core/store.js';

const MOD = 'Performance Review';
export const LEVELS = [
    { score: 1, label: 'Needs Improvement', tone: 'red' },
    { score: 2, label: 'Meeting the Bar', tone: 'amber' },
    { score: 3, label: 'Exceeds the Bar', tone: 'blue' },
    { score: 4, label: 'Top Performer', tone: 'green' }
];
export const MIN_JUSTIFICATION = 20;
export const DEFAULT_VALUES = [
    ['Patient Obsession', 'We start with the patient and work backward. Every process, decision, and improvement is driven by delivering a safer, smoother, and more reassuring patient experience.'],
    ['Insist on Accuracy', 'We do not compromise on results. We validate, double-check, and continuously improve to ensure every result is reliable and clinically sound.'],
    ['Raise the Quality Bar', 'We continuously elevate our standards across all operations, ensuring consistency and excellence in every step.'],
    ['Earn Trust', 'Trust is built through transparency, consistency, and reliability in every interaction with patients and partners.'],
    ['Protect What Matters', 'We treat patient data with the highest level of confidentiality, ensuring security and ethical responsibility at all times.'],
    ['Innovate with Purpose', 'We use technology and AI where it truly adds value—enhancing accuracy, efficiency, and decision-making.'],
    ['Think Bigger, Grow Faster', 'We challenge limits, embrace learning, and continuously evolve to expand our impact and capabilities.'],
    ['Deliver with Integrity', 'We move fast but never cut corners—balancing speed with accuracy, ethics, and accountability.'],
    ['Master Our Craft', 'We go deep in our expertise, continuously strengthening our knowledge and capabilities to deliver superior diagnostics.'],
    ['Care Beyond the Test', 'We handle every patient—especially special cases—with empathy, professionalism, and personalized attention.']
];
const CYCLE_STATUS = { draft: ['Draft', 'gray'], open: ['Open', 'green'], closed: ['Closed', 'violet'] };
const r2 = (n) => Math.round(n * 100) / 100;
const fmtS = (n) => n === null || n === undefined || Number.isNaN(n) ? '—' : r2(n).toFixed(2);
const mean = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
export const levelOf = (score) => score === null || score === undefined ? null : LEVELS[score < 1.75 ? 0 : score < 2.5 ? 1 : score < 3.25 ? 2 : 3];
const levelBadge = (score) => { const l = levelOf(score); return l ? badge(l.label, l.tone) : '<span class="muted small">—</span>'; };
const ratingLabel = (n) => (LEVELS.find(l => l.score === Number(n)) || {}).label || '—';
const ratingBadge = (n) => { const l = LEVELS.find(x => x.score === Number(n)); return l ? badge(l.label, l.tone) : '<span class="muted small">—</span>'; };
const cycleValues = (c) => (Array.isArray(c.values) ? c.values : objToList(c.values)).filter(Boolean);
const partList = (c) => Object.entries(c.participants || {}).map(([k, n]) => ({ key: k, name: n || k })).sort((a, b) => byText(a.name, b.name));

/** All results for one cycle. revs = { reviewerKey: { revieweeKey: review } }. Only submitted reviews count. */
export function computeResults(cycle, revs, overrides) {
    const people = partList(cycle), values = cycleValues(cycle), n = people.length;
    const out = people.map(p => {
        const peer = people.filter(q => q.key !== p.key).map(q => ({ by: q, rev: ((revs || {})[q.key] || {})[p.key] })).filter(x => x.rev && x.rev.status === 'submitted');
        const selfRev = ((revs || {})[p.key] || {})[p.key];
        const self = selfRev && selfRev.status === 'submitted' ? selfRev : null;
        const perValue = values.map(v => {
            const scores = peer.map(x => Number(((x.rev.ratings || {})[v.id] || {}).score)).filter(Boolean);
            const sv = self ? Number(((self.ratings || {})[v.id] || {}).score) || null : null;
            const avg = mean(scores);
            return { id: v.id, name: v.name, peerAvg: avg, min: scores.length ? Math.min(...scores) : null, max: scores.length ? Math.max(...scores) : null,
                dist: [1, 2, 3, 4].map(k => scores.filter(s => s === k).length), self: sv, gap: sv !== null && avg !== null ? sv - avg : null, count: scores.length };
        });
        const peerScore = mean(perValue.map(v => v.peerAvg).filter(v => v !== null));
        const selfScore = mean(perValue.map(v => v.self).filter(v => v !== null));
        const ov = (overrides || {})[p.key];
        const finalScore = ov && ov.score ? Number(ov.score) : peerScore;
        const given = people.filter(q => { const x = ((revs || {})[p.key] || {})[q.key]; return x && x.status === 'submitted'; }).length;
        const drafts = people.filter(q => { const x = ((revs || {})[p.key] || {})[q.key]; return x && x.status === 'draft'; }).length;
        const ranked = perValue.filter(v => v.peerAvg !== null).sort((a, b) => b.peerAvg - a.peerAvg);
        return { key: p.key, name: p.name, perValue, peerScore, selfScore, gap: selfScore !== null && peerScore !== null ? selfScore - peerScore : null,
            override: ov || null, finalScore, received: peer.length, expected: Math.max(0, n - 1), given, drafts, toGive: n,
            strengths: ranked.slice(0, 3), development: ranked.slice(-3).reverse(),
            peer, self };
    });
    const withScore = out.filter(x => x.finalScore !== null).sort((a, b) => b.finalScore - a.finalScore);
    out.forEach(x => { const i = withScore.indexOf(x); x.rank = i >= 0 ? i + 1 : null; });
    return out;
}

export function mount(el) {
    const SUPER = isSuperAdmin();
    const me = session.user.key;
    const base = appPath('review');
    const tabs = [['mine', 'Your reviews'], ...(SUPER ? [['results', 'Results'], ['cycles', 'Review cycles'], ['values', 'Core values']] : [])];
    let tab = tabs[0][0], table = null, table2 = null;
    let VALUES = [], CYCLES = [], USERS = [], MYREV = {}, ALLREV = {}, OVR = {};
    let myCycle = null, resCycle = null, unsubMine = null, unsubRes = [];
    const $ = (s) => el.querySelector(s);

    el.innerHTML = `${pageHeader({ title: 'Performance Review', subtitle: SUPER ? '360 reviews on the BioSenses core values · results are visible to you only' : '360 reviews on the BioSenses core values', icon: '🌟' })}
        <div id="pr-tabs"></div><div id="pr-body"></div>`;
    $('#pr-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; render(); } });

    let seeded = false;
    const unsubs = [
        onValue(r(base + '/values'), s => {
            VALUES = objToList(s.val()).sort((a, b) => (a.order || 0) - (b.order || 0));
            if (SUPER && !VALUES.length && !seeded) { seeded = true; seedValues(); }
            if (tab === 'values' && table) table.setRows(VALUES);
        }),
        onValue(r(base + '/cycles'), s => { CYCLES = objToList(s.val()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); onCycles(); })
    ];
    if (SUPER) unsubs.push(onValue(r('users'), s => { USERS = objToList(s.val()); }, () => {}));

    async function seedValues() {
        const upd = {};
        DEFAULT_VALUES.forEach(([name, desc], i) => { upd[`${base}/values/${push(r(base + '/values')).key}`] = { name, desc, order: i + 1 }; });
        await update(r('/'), upd);
        audit(MOD, 'Create', 'Added the 10 BioSenses core values');
    }

    // Cycles visible to me as a participant (open or closed); drafts only to the Super Admin.
    const myCycles = () => CYCLES.filter(c => c.status !== 'draft' && c.participants && c.participants[me]);
    function onCycles() {
        if (tab === 'mine') { if (!myCycle || !myCycles().some(c => c.id === myCycle)) pickMyCycle(); render(); }
        if (tab === 'cycles' && table) table.setRows(cycleRows());
        if (tab === 'results') { if (!resCycle || !CYCLES.some(c => c.id === resCycle)) pickResCycle(); render(); }
    }
    function pickMyCycle() {
        const list = myCycles();
        const open = list.filter(c => c.status === 'open').sort((a, b) => byText(a.deadline || '9', b.deadline || '9'));
        setMyCycle((open[0] || list[0] || {}).id || null);
    }
    function setMyCycle(id) {
        myCycle = id; unsubMine && unsubMine(); unsubMine = null; MYREV = {};
        if (id) unsubMine = onValue(r(`${base}/reviews/${id}/${me}`), s => { MYREV = s.val() || {}; if (tab === 'mine') renderMine(); }, () => {});
    }
    function pickResCycle() {
        const list = CYCLES.filter(c => c.status !== 'draft');
        setResCycle((list[0] || {}).id || null);
    }
    function setResCycle(id) {
        resCycle = id; unsubRes.forEach(u => u()); unsubRes = []; ALLREV = {}; OVR = {};
        if (id) unsubRes = [
            onValue(r(`${base}/reviews/${id}`), s => { ALLREV = s.val() || {}; if (tab === 'results') renderResults(); }),
            onValue(r(`${base}/overrides/${id}`), s => { OVR = s.val() || {}; if (tab === 'results') renderResults(); })
        ];
    }

    function render() {
        table = null; table2 = null;
        $('#pr-tabs').innerHTML = tabBar(tabs, tab);
        if (tab === 'mine') { if (!myCycle) pickMyCycle(); renderMine(); }
        if (tab === 'results') { if (!resCycle) pickResCycle(); renderResults(); }
        if (tab === 'cycles') buildCycles();
        if (tab === 'values') buildValues();
    }

    // ================= Your reviews =================
    function myRows(c) {
        const vals = cycleValues(c);
        const people = partList(c);
        return [...people.filter(p => p.key === me), ...people.filter(p => p.key !== me)].map(p => {
            const rv = MYREV[p.key];
            const rated = rv ? vals.filter(v => { const x = (rv.ratings || {})[v.id]; return x && x.score && String(x.note || '').trim().length >= MIN_JUSTIFICATION; }).length : 0;
            return { id: p.key, name: p.name, kind: p.key === me ? 'Self review' : 'Peer review', status: rv ? (rv.status === 'submitted' ? 'Submitted' : 'Draft') : 'Not started', rated, total: vals.length, updatedAt: rv ? rv.updatedAt : 0 };
        });
    }
    function renderMine() {
        const list = myCycles();
        const c = list.find(x => x.id === myCycle);
        if (!c) {
            $('#pr-body').innerHTML = `<div class="card"><div class="empty"><div class="empty-icon">🌟</div><p>You have no review cycle at the moment.</p><p class="muted small">When the Super Admin opens a cycle that includes you, your reviews appear here.</p></div></div>`;
            return;
        }
        const rows = myRows(c);
        const done = rows.filter(x => x.status === 'Submitted').length;
        const left = c.deadline ? daysBetween(todayStr(), c.deadline) : null;
        $('#pr-body').innerHTML = `
            <div class="card"><div class="row gap wrap" style="align-items:center">
                <div class="field" style="min-width:260px;margin:0"><label>Review cycle</label><select id="my-cycle">${list.map(x => `<option value="${esc(x.id)}" ${x.id === myCycle ? 'selected' : ''}>${esc(x.name)}${x.status === 'closed' ? ' (closed)' : ''}</option>`).join('')}</select></div>
                <div class="muted small" style="flex:1">${esc(c.period || '')}${c.deadline ? ` · Deadline <b>${esc(c.deadline)}</b>` : ''} · ${c.status === 'open' ? 'Your answers are private: only the Super Admin sees them.' : 'This cycle is closed: reviews can no longer be changed.'}</div></div></div>
            ${statCards([
                { label: 'Reviews left', value: rows.length - done, tone: rows.length - done ? 'amber' : 'green' },
                { label: 'Submitted', html: `${done} <small class="muted">/ ${rows.length}</small>`, tone: 'green' },
                { label: 'Drafts', value: rows.filter(x => x.status === 'Draft').length, tone: 'blue' },
                { label: 'Days to deadline', value: left === null ? '—' : left < 0 ? 'Passed' : left, tone: left !== null && left < 3 ? 'red' : 'violet' }
            ])}
            <div class="progress" style="margin:-6px 0 16px"><div style="width:${rows.length ? Math.round(done / rows.length * 100) : 0}%"></div></div>
            <div class="card"><div id="my-table"></div></div>`;
        $('#my-cycle').addEventListener('change', e => { setMyCycle(e.target.value); renderMine(); });
        table = new DataTable($('#my-table'), {
            exportName: 'My_reviews', noExport: true, searchPlaceholder: 'Search name…', pageSize: 0,
            columns: [
                { key: 'name', label: 'Person', render: x => `<b>${esc(x.name)}</b>${x.id === me ? ' <span class="muted small">(you)</span>' : ''}` },
                { key: 'kind', label: 'Type', filter: true, filterLabel: 'All types', render: x => badge(x.kind, x.id === me ? 'violet' : 'blue') },
                { key: 'status', label: 'Status', filter: true, filterLabel: 'All statuses', render: x => badge(x.status, x.status === 'Submitted' ? 'green' : x.status === 'Draft' ? 'amber' : 'gray') },
                { key: 'rated', label: 'Core values done', type: 'number', render: x => `<div class="row gap" style="align-items:center"><div class="progress" style="width:110px"><div style="width:${Math.round(x.rated / (x.total || 1) * 100)}%"></div></div><span class="small">${x.rated}/${x.total}</span></div>` },
                { key: 'updatedAt', label: 'Last saved', type: 'number', render: x => x.updatedAt ? esc(fmtDateTime(x.updatedAt)) : '—' }
            ],
            defaultOrder: (a, b) => (a.id === me ? -1 : b.id === me ? 1 : 0) || byText(a.status === 'Submitted' ? 'z' : a.status, b.status === 'Submitted' ? 'z' : b.status) || byText(a.name, b.name),
            onRowClick: x => openReviewForm(c, x.id),
            rowActions: x => `<button class="btn btn-sm ${x.status === 'Submitted' || c.status !== 'open' ? 'btn-ghost' : 'btn-primary'}" data-act="open">${x.status === 'Submitted' || c.status !== 'open' ? 'View' : x.status === 'Draft' ? 'Continue' : 'Start'}</button>`,
            onAction: (a, x) => openReviewForm(c, x.id)
        });
        table.setRows(rows);
    }

    function openReviewForm(c, ek, readonlyFor) {
        const vals = cycleValues(c);
        const rk = readonlyFor || me;
        const people = partList(c);
        const reviewee = people.find(p => p.key === ek) || { name: ek };
        const rv = readonlyFor ? ((ALLREV[rk] || {})[ek] || {}) : (MYREV[ek] || {});
        const locked = !!readonlyFor || rv.status === 'submitted' || c.status !== 'open';
        const ratings = rv.ratings || {};
        const isSelf = ek === rk;
        const m = modal({
            title: `${isSelf ? 'Self review' : 'Review of ' + reviewee.name}${readonlyFor ? ' · by ' + ((people.find(p => p.key === rk) || {}).name || rk) : ''} · ${c.name}`, size: 'lg',
            body: `<div class="notice ${locked ? '' : 'notice-info'}" style="margin-bottom:12px">${locked ? (rv.status === 'submitted' ? `Submitted ${esc(fmtDateTime(rv.submittedAt))}. It can no longer be changed.` : 'This cycle is closed.') :
                    `Rate ${isSelf ? 'yourself' : esc(reviewee.name)} on each core value and explain why with a real example (at least ${MIN_JUSTIFICATION} characters). ${isSelf ? '' : 'Only the Super Admin sees your answers.'} You can save a draft and come back.`}</div>
                <div class="row gap" style="align-items:center;margin-bottom:14px"><div class="progress" style="flex:1"><div id="rf-bar" style="width:0%"></div></div><span class="small" id="rf-count"></span></div>
                ${vals.map((v, i) => `<div class="card rf-value" data-v="${esc(v.id)}" style="margin-bottom:12px">
                    <div style="display:flex;justify-content:space-between;gap:10px"><div><b>${i + 1}. ${esc(v.name)}</b><div class="muted small" style="margin-top:2px">${esc(v.desc || '')}</div></div><span class="rf-ok" hidden>✔</span></div>
                    <div class="rf-rates">${LEVELS.map(l => `<label class="rf-rate rf-${l.tone}"><input type="radio" name="rt_${esc(v.id)}" value="${l.score}" ${Number((ratings[v.id] || {}).score) === l.score ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>${esc(l.label)}</span></label>`).join('')}</div>
                    <textarea rows="3" data-note="${esc(v.id)}" placeholder="Why this rating? Give a real example." ${locked ? 'readonly' : ''}>${esc((ratings[v.id] || {}).note || '')}</textarea>
                    <div class="muted small rf-len" data-len="${esc(v.id)}"></div></div>`).join('')}
                <div class="form-error" hidden></div>`,
            footer: locked ? '<button class="btn btn-ghost" data-close>Close</button>' : '<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-ghost" data-draft>Save draft</button><button class="btn btn-primary" data-submit>Submit review</button>'
        });
        const read = () => {
            const out = {};
            vals.forEach(v => {
                const sel = m.q(`input[name="rt_${CSS.escape(v.id)}"]:checked`);
                const note = m.q(`[data-note="${CSS.escape(v.id)}"]`).value.trim();
                if (sel || note) out[v.id] = { score: sel ? Number(sel.value) : null, note };
            });
            return out;
        };
        const progress = () => {
            const d = read(); let ok = 0;
            vals.forEach(v => {
                const x = d[v.id] || {}, len = (x.note || '').length, good = !!x.score && len >= MIN_JUSTIFICATION;
                if (good) ok++;
                m.q(`.rf-value[data-v="${CSS.escape(v.id)}"] .rf-ok`).hidden = !good;
                m.q(`[data-len="${CSS.escape(v.id)}"]`).textContent = locked ? '' : len >= MIN_JUSTIFICATION ? '' : `${len}/${MIN_JUSTIFICATION} characters`;
            });
            m.q('#rf-bar').style.width = Math.round(ok / (vals.length || 1) * 100) + '%';
            m.q('#rf-count').textContent = `${ok} of ${vals.length} done`;
            return ok;
        };
        m.el.addEventListener('input', progress); m.el.addEventListener('change', progress); progress();
        if (locked) return;
        const err = (t) => { const e = m.q('.form-error'); e.textContent = t; e.hidden = !t; };
        const save = async (submit) => {
            const d = read();
            if (submit) {
                const missing = vals.filter(v => !(d[v.id] && d[v.id].score && (d[v.id].note || '').length >= MIN_JUSTIFICATION));
                if (missing.length) { err(`Rate and justify every core value first (${missing.length} left: ${missing.map(v => v.name).join(', ')}).`); m.q(`.rf-value[data-v="${CSS.escape(missing[0].id)}"]`).scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
                if (!await confirmBox(`Submit your ${isSelf ? 'self review' : 'review of ' + reviewee.name}? After submitting you cannot change it.`, { title: 'Submit review', ok: 'Submit', tone: 'primary' })) return;
            }
            const now = Date.now();
            const ratingsOut = {}; Object.entries(d).forEach(([k, v]) => { ratingsOut[k] = { score: v.score || null, note: v.note || '' }; });
            try {
                await set(r(`${base}/reviews/${c.id}/${me}/${ek}`), { ratings: ratingsOut, status: submit ? 'submitted' : 'draft', reviewerKey: me, reviewerName: session.user.username || me,
                    revieweeKey: ek, revieweeName: reviewee.name, createdAt: rv.createdAt || now, updatedAt: now, submittedAt: submit ? now : null });
            } catch (e) { err('Could not save: ' + (e.message || e)); return; }
            if (submit) audit(MOD, 'Submit', `Submitted ${isSelf ? 'self review' : 'review of ' + reviewee.name} in ${c.name}`);
            m.close();
            toast(submit ? 'Review submitted. Thank you!' : 'Draft saved.');
        };
        m.q('[data-draft]').addEventListener('click', () => save(false));
        m.q('[data-submit]').addEventListener('click', () => save(true));
    }

    // ================= Results (Super Admin) =================
    function renderResults() {
        const list = CYCLES.filter(c => c.status !== 'draft');
        const c = list.find(x => x.id === resCycle);
        if (!c) { $('#pr-body').innerHTML = `<div class="card"><div class="empty"><div class="empty-icon">📊</div><p>No results yet.</p><p class="muted small">Open a review cycle under “Review cycles”. Results appear here as reviews are submitted.</p></div></div>`; return; }
        const res = computeResults(c, ALLREV, OVR);
        const vals = cycleValues(c);
        const n = res.length, submitted = res.reduce((s, x) => s + x.given, 0);
        const scored = res.filter(x => x.finalScore !== null);
        $('#pr-body').innerHTML = `
            <div class="card"><div class="row gap wrap" style="align-items:center">
                <div class="field" style="min-width:260px;margin:0"><label>Review cycle</label><select id="res-cycle">${list.map(x => `<option value="${esc(x.id)}" ${x.id === resCycle ? 'selected' : ''}>${esc(x.name)} (${CYCLE_STATUS[x.status][0]})</option>`).join('')}</select></div>
                <div class="muted small" style="flex:1">${esc(c.period || '')}${c.deadline ? ` · Deadline ${esc(c.deadline)}` : ''} · Overall score = average of the peer averages for the ${vals.length} core values (self review not included). Levels: under 1.75 Needs Improvement · under 2.5 Meeting the Bar · under 3.25 Exceeds the Bar · 3.25+ Top Performer.</div></div></div>
            ${statCards([
                { label: 'Participants', value: n, tone: 'blue' },
                { label: 'Reviews submitted', html: `${submitted} <small class="muted">/ ${n * n}</small>`, sub: `${n * n ? Math.round(submitted / (n * n) * 100) : 0}% complete`, tone: submitted === n * n ? 'green' : 'amber' },
                { label: 'Team average', value: fmtS(mean(scored.map(x => x.finalScore))), sub: (levelOf(mean(scored.map(x => x.finalScore))) || {}).label || '', tone: 'violet' },
                { label: 'Top Performers', value: scored.filter(x => levelOf(x.finalScore).score === 4).length, sub: `${scored.filter(x => levelOf(x.finalScore).score === 1).length} need improvement`, tone: 'green' }
            ])}
            <div class="card"><div class="card-head"><div><h2>Team results</h2><p>Click a person for the full profile with every justification.</p></div></div><div id="res-table"></div></div>
            <div class="card"><div class="card-head"><div><h2>Completion</h2><p>Who still has reviews to submit.</p></div></div><div id="comp-table"></div></div>`;
        $('#res-cycle').addEventListener('change', e => { setResCycle(e.target.value); renderResults(); });
        table = new DataTable($('#res-table'), {
            exportName: `360_results_${c.name}`, sheetName: 'Results', initialSort: { key: 'finalScore', dir: 'desc' }, searchPlaceholder: 'Search name…', pageSize: 0,
            columns: [
                { key: 'rank', label: '#', type: 'number', render: x => x.rank ? `<b>${x.rank}</b>` : '—' },
                { key: 'name', label: 'Person', render: x => `<b>${esc(x.name)}</b>` },
                { key: 'finalScore', label: 'Overall', type: 'number', render: x => `<b style="font-size:15px">${fmtS(x.finalScore)}</b>${x.override ? `<div class="muted small" title="${esc(x.override.reason || '')}">adjusted · calculated ${fmtS(x.peerScore)}</div>` : ''}`, exportValue: x => x.finalScore === null ? '' : r2(x.finalScore) },
                { key: 'level', label: 'Level', filter: true, filterLabel: 'All levels', value: x => (levelOf(x.finalScore) || {}).label || 'No peer reviews yet', render: x => levelBadge(x.finalScore) },
                { key: 'peerScore', label: 'Peers (calculated)', type: 'number', exportOnly: true, exportValue: x => x.peerScore === null ? '' : r2(x.peerScore) },
                { key: 'selfScore', label: 'Self', type: 'number', render: x => fmtS(x.selfScore), exportValue: x => x.selfScore === null ? '' : r2(x.selfScore) },
                { key: 'gap', label: 'Self vs peers', type: 'number', render: x => x.gap === null ? '—' : `<span style="color:${Math.abs(x.gap) >= 1 ? '#c2272d' : Math.abs(x.gap) >= .5 ? '#a66300' : 'inherit'}">${x.gap > 0 ? '+' : ''}${fmtS(x.gap)}</span>`, exportValue: x => x.gap === null ? '' : r2(x.gap) },
                { key: 'values', label: 'Core values (peer average)', search: false, noExport: true, render: x => `<div class="pr-heat">${x.perValue.map(v => `<span class="h${v.peerAvg === null ? 0 : levelOf(v.peerAvg).score}" title="${esc(v.name)}: ${fmtS(v.peerAvg)}">${v.peerAvg === null ? '' : r2(v.peerAvg).toFixed(1)}</span>`).join('')}</div>` },
                { key: 'received', label: 'Peer reviews', type: 'number', render: x => `${x.received}/${x.expected}` },
                ...vals.map(v => ({ key: 'v_' + v.id, label: v.name, exportOnly: true, value: x => { const p = x.perValue.find(q => q.id === v.id); return p && p.peerAvg !== null ? r2(p.peerAvg) : ''; } })),
                { key: 'adjust', label: 'Adjustment reason', exportOnly: true, value: x => x.override ? `${x.override.reason || ''} (by ${x.override.by || ''})` : '' }
            ],
            onRowClick: x => openProfile(c, x.key),
            rowActions: () => actBtn('open', '👁', 'Open profile'),
            onAction: (a, x) => openProfile(c, x.key)
        });
        table.setRows(res.map(x => ({ ...x, id: x.key })));
        table2 = new DataTable($('#comp-table'), {
            exportName: `360_completion_${c.name}`, sheetName: 'Completion', initialSort: { key: 'left', dir: 'desc' }, searchPlaceholder: 'Search name…', pageSize: 0,
            columns: [
                { key: 'name', label: 'Reviewer', render: x => `<b>${esc(x.name)}</b>` },
                { key: 'given', label: 'Submitted', type: 'number', render: x => `${x.given}/${x.toGive}` },
                { key: 'drafts', label: 'Drafts', type: 'number' },
                { key: 'left', label: 'Left', type: 'number', value: x => x.toGive - x.given, render: x => x.toGive - x.given ? badge(String(x.toGive - x.given), 'amber') : badge('Done', 'green') },
                { key: 'state', label: 'State', hidden: true, filter: true, filterLabel: 'Everyone', value: x => x.given === x.toGive ? 'Complete' : 'Not complete' },
                { key: 'missing', label: 'Still to review', tdClass: 'wide', value: x => partList(c).filter(p => { const rv = (ALLREV[x.key] || {})[p.key]; return !rv || rv.status !== 'submitted'; }).map(p => p.key === x.key ? 'Self' : p.name).join(', ') }
            ],
            rowActions: x => (x.given < x.toGive ? `<button class="btn btn-ghost btn-sm" data-act="remind">Copy reminder</button>` : '') + (x.given + x.drafts ? ` <button class="btn btn-ghost btn-sm" data-act="manage">Reviews</button>` : ''),
            onAction: async (a, x) => {
                if (a === 'manage') return manageReviewer(c, x);
                const txt = `Hi ${x.name}, please complete your 360 performance reviews for "${c.name}" in the BioSenses Portal (Performance Review)${c.deadline ? ` by ${c.deadline}` : ''}. You have ${x.toGive - x.given} left. Thank you!`;
                try { await navigator.clipboard.writeText(txt); toast('Reminder copied. Paste it in WhatsApp or email.'); } catch (e) { modal({ title: 'Reminder', body: `<div class="preview-msg">${esc(txt)}</div>` }); }
            }
        });
        table2.setRows(res.map(x => ({ ...x, id: x.key })));
    }


    // Super Admin: see one reviewer's reviews, open any of them, and reopen a submitted one so it can be corrected.
    function manageReviewer(c, x) {
        const mine = ALLREV[x.key] || {};
        const rows = partList(c).filter(p => mine[p.key]).map(p => ({ p, rv: mine[p.key] }));
        const m = modal({
            title: `Reviews written by ${x.name} · ${c.name}`, size: 'md',
            body: `<div class="dt-scroll"><table class="table"><thead><tr><th>About</th><th>Status</th><th>Saved</th><th></th></tr></thead><tbody>
                ${rows.map(({ p, rv }) => `<tr><td><b>${esc(p.key === x.key ? 'Self review' : p.name)}</b></td><td>${badge(rv.status === 'submitted' ? 'Submitted' : 'Draft', rv.status === 'submitted' ? 'green' : 'amber')}</td>
                    <td class="small">${esc(fmtDateTime(rv.submittedAt || rv.updatedAt))}</td>
                    <td class="col-actions"><button class="btn btn-ghost btn-sm" data-view="${esc(p.key)}">View</button>${rv.status === 'submitted' && c.status === 'open' ? ` <button class="btn btn-ghost btn-sm" data-reopen="${esc(p.key)}">Reopen</button>` : ''}</td></tr>`).join('')}
            </tbody></table></div><p class="muted small">Reopening turns a submitted review back into a draft so ${esc(x.name)} can change and submit it again.</p>`
        });
        m.el.addEventListener('click', async e => {
            const v = e.target.closest('[data-view]'); if (v) return openReviewForm(c, v.dataset.view, x.key);
            const ro = e.target.closest('[data-reopen]'); if (!ro) return;
            const p = partList(c).find(q => q.key === ro.dataset.reopen);
            if (!await confirmBox(`Reopen ${x.name}'s ${p.key === x.key ? 'self review' : 'review of ' + p.name}? It becomes a draft again and stops counting until it is submitted again.`, { ok: 'Reopen', tone: 'warn' })) return;
            await update(r(`${base}/reviews/${c.id}/${x.key}/${p.key}`), { status: 'draft', submittedAt: null, reopenedBy: actor(), reopenedAt: Date.now() });
            audit(MOD, 'Update', `Reopened ${x.name}'s review of ${p.name} in ${c.name}`);
            m.close(); toast('Review reopened.');
        });
    }

    async function openProfile(c, ek) {
        const res = computeResults(c, ALLREV, OVR);
        const x = res.find(p => p.key === ek); if (!x) return;
        // Previous cycle with this person, for the trend.
        const prev = CYCLES.filter(o => o.id !== c.id && o.status !== 'draft' && (o.createdAt || 0) < (c.createdAt || 0) && o.participants && o.participants[ek]).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
        let prevScore = null;
        if (prev) {
            try {
                const [rs, os] = await Promise.all([get(r(`${base}/reviews/${prev.id}`)), get(r(`${base}/overrides/${prev.id}`))]);
                const pr = computeResults(prev, rs.val() || {}, os.val() || {}).find(p => p.key === ek);
                prevScore = pr ? pr.finalScore : null;
            } catch (e) { /* trend not available */ }
        }
        const vals = cycleValues(c);
        const lvl = levelOf(x.finalScore);
        const trend = prevScore !== null && x.finalScore !== null ? x.finalScore - prevScore : null;
        const just = vals.map(v => {
            const entries = [...(x.self ? [{ who: 'Self review', self: true, rt: (x.self.ratings || {})[v.id] }] : []), ...x.peer.map(p => ({ who: p.by.name, self: false, rt: (p.rev.ratings || {})[v.id] }))].filter(e => e.rt);
            return { v, entries };
        });
        const m = modal({
            title: `${x.name} · ${c.name}`, size: 'xl',
            body: `${statCards([
                    { label: 'Overall score', html: `${fmtS(x.finalScore)}`, sub: lvl ? lvl.label + (x.override ? ' · adjusted' : '') : 'No peer reviews yet', tone: lvl ? lvl.tone === 'red' ? 'red' : lvl.tone === 'amber' ? 'amber' : lvl.tone === 'green' ? 'green' : 'blue' : 'gray' },
                    { label: 'Peers (calculated)', value: fmtS(x.peerScore), sub: `${x.received} of ${x.expected} peer reviews`, tone: 'blue' },
                    { label: 'Self', value: fmtS(x.selfScore), sub: x.gap === null ? '' : `${x.gap > 0 ? '+' : ''}${fmtS(x.gap)} vs peers`, tone: 'violet' },
                    { label: 'Team rank', value: x.rank ? `${x.rank} of ${res.filter(p => p.finalScore !== null).length}` : '—', sub: trend === null ? (prev ? 'No score last cycle' : 'First cycle') : `${trend >= 0 ? '▲' : '▼'} ${fmtS(Math.abs(trend))} vs ${prev.name}`, tone: 'green' }
                ])}
                <div class="card"><div class="card-head"><div><h2>Overall score</h2><p>${x.override ? `Adjusted to <b>${fmtS(x.override.score)}</b> by ${esc(x.override.by || '')} on ${esc(fmtDateTime(x.override.at))}: “${esc(x.override.reason || '')}”. Calculated from peers: ${fmtS(x.peerScore)}.` : `Calculated from peer reviews only: ${fmtS(x.peerScore)}.`}</p></div>
                    <div class="row gap"><button class="btn btn-ghost btn-sm" data-p="adjust">Adjust score</button>${x.override ? '<button class="btn btn-ghost btn-sm" data-p="clear">Use calculated score</button>' : ''}</div></div></div>
                <div class="card"><div class="card-head"><div><h2>By core value</h2><p>Peer average, lowest and highest peer rating, how many peers chose each rating, and self vs peers (a gap of 1 or more is flagged).</p></div></div>
                    <div class="dt-scroll"><table class="table"><thead><tr><th>Core value</th><th>Peers</th><th>Low–high</th><th>NI · MB · EB · TP</th><th>Self</th><th>Self vs peers</th></tr></thead><tbody>
                    ${x.perValue.map(v => `<tr><td><b>${esc(v.name)}</b></td><td>${v.peerAvg === null ? '—' : `<b>${fmtS(v.peerAvg)}</b> ${levelBadge(v.peerAvg)}`}</td><td>${v.min === null ? '—' : `${v.min}–${v.max}`}</td>
                        <td class="small">${v.dist.join(' · ')}</td><td>${v.self === null ? '—' : ratingBadge(v.self)}</td>
                        <td>${v.gap === null ? '—' : `<span style="color:${Math.abs(v.gap) >= 1 ? '#c2272d' : 'inherit'}">${v.gap > 0 ? '+' : ''}${fmtS(v.gap)}${Math.abs(v.gap) >= 1 ? (v.gap > 0 ? ' · sees self higher' : ' · sees self lower') : ''}</span>`}</td></tr>`).join('')}
                    </tbody></table></div></div>
                <div class="split">
                    <div class="card"><h3 style="margin-top:0">Top strengths</h3>${x.strengths.length ? `<ol>${x.strengths.map(v => `<li><b>${esc(v.name)}</b> · ${fmtS(v.peerAvg)}</li>`).join('')}</ol>` : '<p class="muted small">Not enough peer reviews yet.</p>'}</div>
                    <div class="card"><h3 style="margin-top:0">Areas to develop</h3>${x.development.length ? `<ol>${x.development.map(v => `<li><b>${esc(v.name)}</b> · ${fmtS(v.peerAvg)}</li>`).join('')}</ol>` : '<p class="muted small">Not enough peer reviews yet.</p>'}</div></div>
                <div class="card"><div class="card-head"><div><h2>Justifications</h2><p>Every submitted rating with the reviewer's explanation.</p></div>
                    <div class="row gap"><input type="search" id="pf-q" placeholder="Search text or reviewer…"><select id="pf-who"><option value="">Everyone</option><option value="self">Self only</option><option value="peers">Peers only</option></select></div></div>
                    <div id="pf-just">${just.map(({ v, entries }) => `<div class="pf-val" data-val><h4 style="margin:14px 0 6px">${esc(v.name)}</h4>${entries.length ? entries.map(e => `<div class="pf-entry" data-self="${e.self ? 1 : 0}" style="border:1px solid var(--border);border-radius:12px;padding:10px 12px;margin-bottom:8px">
                        <div class="row gap" style="align-items:center"><b>${esc(e.who)}</b>${e.self ? ' ' + badge('Self', 'violet') : ''} ${ratingBadge(e.rt.score)}</div><div style="white-space:pre-wrap;margin-top:6px">${esc(e.rt.note || '')}</div></div>`).join('') : '<p class="muted small">No submitted ratings yet.</p>'}</div>`).join('')}</div></div>`,
            footer: '<button class="btn btn-ghost" data-p="excel">⬇ Excel</button><button class="btn btn-ghost" data-p="print">🖨 Print / PDF</button><button class="btn btn-primary" data-close>Close</button>'
        });
        const filt = () => {
            const q = m.q('#pf-q').value.trim().toLowerCase(), who = m.q('#pf-who').value;
            m.qa('.pf-entry').forEach(e => { const ok = (!q || e.textContent.toLowerCase().includes(q)) && (!who || (who === 'self') === (e.dataset.self === '1')); e.hidden = !ok; });
        };
        m.q('#pf-q').addEventListener('input', filt); m.q('#pf-who').addEventListener('change', filt);
        m.el.addEventListener('click', async e => {
            const b = e.target.closest('[data-p]'); if (!b) return;
            const a = b.dataset.p;
            if (a === 'adjust') return adjust(c, x, m);
            if (a === 'clear') {
                if (!await confirmBox(`Remove the adjustment and use the calculated score (${fmtS(x.peerScore)}) for ${x.name}?`, { ok: 'Use calculated', tone: 'primary' })) return;
                await set(r(`${base}/overrides/${c.id}/${ek}`), null);
                audit(MOD, 'Update', `Removed score adjustment of ${x.name} in ${c.name}`);
                m.close(); return;
            }
            if (a === 'excel') return exportProfile(c, x, just);
            if (a === 'print') return printProfile(c, x, just, prevScore, prev);
        });
    }
    function adjust(c, x, pm) {
        formModal({
            title: `Adjust overall score · ${x.name}`, size: 'sm',
            fields: [
                { key: '_info', type: 'static', label: 'Calculated from peers', span: 3, html: `<b>${fmtS(x.peerScore)}</b> ${levelBadge(x.peerScore)}` },
                { key: 'score', label: 'Adjusted score (1.00–4.00)', type: 'number', min: 1, max: 4, step: '0.01', required: true, span: 3 },
                { key: 'reason', label: 'Reason (kept with the result)', type: 'textarea', rows: 3, required: true, span: 3 }
            ],
            values: { score: x.override ? x.override.score : (x.peerScore !== null ? r2(x.peerScore) : ''), reason: x.override ? x.override.reason : '' },
            onSave: async (d) => {
                if (!(d.score >= 1 && d.score <= 4)) return 'The score must be between 1 and 4.';
                await set(r(`${base}/overrides/${c.id}/${x.key}`), { score: r2(d.score), reason: d.reason.trim(), calculated: x.peerScore === null ? null : r2(x.peerScore), by: actor(), at: Date.now() });
                audit(MOD, 'Update', `Adjusted overall score of ${x.name} in ${c.name}: ${fmtS(x.peerScore)} → ${fmtS(d.score)} (${d.reason.trim()})`);
                toast('Score adjusted.'); pm.close();
            }
        });
    }
    function exportProfile(c, x, just) {
        if (typeof XLSX === 'undefined') return toast('Excel export is not available.', 'warn');
        const wb = XLSX.utils.book_new();
        const sum = [['Person', x.name], ['Cycle', c.name], ['Overall score', x.finalScore === null ? '' : r2(x.finalScore)], ['Level', (levelOf(x.finalScore) || {}).label || ''],
            ['Calculated from peers', x.peerScore === null ? '' : r2(x.peerScore)], ['Adjustment', x.override ? `${x.override.score} (${x.override.reason}) by ${x.override.by}` : ''],
            ['Self', x.selfScore === null ? '' : r2(x.selfScore)], ['Peer reviews', `${x.received}/${x.expected}`], [], ['Core value', 'Peer average', 'Low', 'High', 'Needs Improvement', 'Meeting the Bar', 'Exceeds the Bar', 'Top Performer', 'Self', 'Self vs peers'],
            ...x.perValue.map(v => [v.name, v.peerAvg === null ? '' : r2(v.peerAvg), v.min ?? '', v.max ?? '', ...v.dist, v.self ?? '', v.gap === null ? '' : r2(v.gap)])];
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), 'Summary');
        const rows = [['Core value', 'Reviewer', 'Self review', 'Rating', 'Justification']];
        just.forEach(({ v, entries }) => entries.forEach(e => rows.push([v.name, e.who, e.self ? 'Yes' : 'No', ratingLabel(e.rt.score), e.rt.note || ''])));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Justifications');
        XLSX.writeFile(wb, `${safeFileName(`360_${x.name}_${c.name}`)}.xlsx`);
    }
    function printProfile(c, x, just, prevScore, prev) {
        const w = window.open('', '_blank');
        if (!w) return toast('Allow pop-ups to print.', 'warn');
        const lv = levelOf(x.finalScore);
        w.document.write(`<!DOCTYPE html><html><head><title>${esc(x.name)} · ${esc(c.name)}</title><style>
            body{font-family:Inter,Arial,sans-serif;color:#0f2c39;margin:28px;font-size:12px}h1{font-size:20px;margin:0}h2{font-size:14px;margin:20px 0 6px;color:#05668d}
            table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #dbe7ea;padding:6px;text-align:left;vertical-align:top}th{font-size:10px;text-transform:uppercase;color:#5b7480}
            .kpi{display:flex;gap:24px;margin:14px 0}.kpi div{border:1px solid #dbe7ea;border-radius:10px;padding:8px 14px}.kpi b{display:block;font-size:18px}.e{border:1px solid #e3ecee;border-radius:8px;padding:6px 10px;margin:4px 0;white-space:pre-wrap}
            .muted{color:#5b7480}</style></head><body>
            <h1>${esc(x.name)}</h1><div class="muted">${esc(c.name)} · 360 performance review · Confidential</div>
            <div class="kpi"><div>Overall<b>${fmtS(x.finalScore)}</b>${esc(lv ? lv.label : '')}${x.override ? ' (adjusted)' : ''}</div><div>Peers<b>${fmtS(x.peerScore)}</b>${x.received}/${x.expected} reviews</div><div>Self<b>${fmtS(x.selfScore)}</b></div><div>Rank<b>${x.rank || '—'}</b>${prevScore !== null ? `Last cycle ${fmtS(prevScore)}` : ''}</div></div>
            ${x.override ? `<p><b>Adjustment:</b> ${esc(x.override.reason || '')} (by ${esc(x.override.by || '')}, calculated ${fmtS(x.peerScore)})</p>` : ''}
            <h2>By core value</h2><table><tr><th>Core value</th><th>Peers</th><th>Low–high</th><th>NI · MB · EB · TP</th><th>Self</th><th>Gap</th></tr>
            ${x.perValue.map(v => `<tr><td>${esc(v.name)}</td><td>${fmtS(v.peerAvg)}</td><td>${v.min === null ? '—' : v.min + '–' + v.max}</td><td>${v.dist.join(' · ')}</td><td>${v.self === null ? '—' : esc(ratingLabel(v.self))}</td><td>${v.gap === null ? '—' : fmtS(v.gap)}</td></tr>`).join('')}</table>
            <h2>Top strengths</h2><p>${x.strengths.map(v => esc(v.name) + ' (' + fmtS(v.peerAvg) + ')').join(' · ') || '—'}</p>
            <h2>Areas to develop</h2><p>${x.development.map(v => esc(v.name) + ' (' + fmtS(v.peerAvg) + ')').join(' · ') || '—'}</p>
            <h2>Justifications</h2>${just.map(({ v, entries }) => `<h3 style="font-size:12px;margin:12px 0 4px">${esc(v.name)}</h3>${entries.map(e => `<div class="e"><b>${esc(e.who)}</b> · ${esc(ratingLabel(e.rt.score))}<br>${esc(e.rt.note || '')}</div>`).join('') || '<div class="muted">—</div>'}`).join('')}
            </body></html>`);
        w.document.close(); setTimeout(() => { w.focus(); w.print(); }, 300);
    }

    // ================= Review cycles (Super Admin) =================
    function cycleRows() {
        return CYCLES.map(c => {
            const n = Object.keys(c.participants || {}).length;
            return { ...c, statusText: CYCLE_STATUS[c.status] ? CYCLE_STATUS[c.status][0] : c.status, nPart: n, expected: n * n };
        });
    }
    function buildCycles() {
        $('#pr-body').innerHTML = `<div class="notice notice-info">Create a cycle, choose who takes part, then <b>Open</b> it. Everyone in the cycle then reviews themselves and every other participant. The core values are copied into the cycle when it opens.</div><div class="card"><div id="cy-table"></div></div>`;
        table = new DataTable($('#cy-table'), {
            exportName: 'Review_cycles', initialSort: { key: 'createdAt', dir: 'desc' }, searchPlaceholder: 'Search cycle…',
            columns: [
                { key: 'name', label: 'Cycle', render: c => `<b>${esc(c.name)}</b><div class="muted small">${esc(c.period || '')}</div>` },
                { key: 'statusText', label: 'Status', filter: true, filterLabel: 'All statuses', render: c => badge(...(CYCLE_STATUS[c.status] || [c.status, 'gray'])) },
                { key: 'deadline', label: 'Deadline', filter: 'range' },
                { key: 'nPart', label: 'Participants', type: 'number', render: c => `${c.nPart}<div class="muted small" title="${esc(Object.values(c.participants || {}).join(', '))}">${esc(Object.values(c.participants || {}).slice(0, 4).join(', '))}${c.nPart > 4 ? '…' : ''}</div>` },
                { key: 'expected', label: 'Reviews expected', type: 'number' },
                { key: 'createdAt', label: 'Created', type: 'number', render: c => esc(fmtDateTime(c.createdAt).slice(0, 10)), exportValue: c => fmtDateTime(c.createdAt) }
            ],
            toolbarHtml: '<button class="btn btn-primary btn-sm" data-tool="add">+ New cycle</button>',
            onToolbar: () => editCycle(null),
            onRowClick: editCycle,
            rowActions: c => [
                actBtn('edit', '✏️', 'Edit'),
                c.status === 'draft' ? `<button class="btn btn-success btn-sm" data-act="open">Open</button>` : '',
                c.status === 'open' ? `<button class="btn btn-ghost btn-sm" data-act="close">Close</button>` : '',
                c.status === 'closed' ? `<button class="btn btn-ghost btn-sm" data-act="reopen">Reopen</button>` : '',
                c.status !== 'draft' ? `<button class="btn btn-ghost btn-sm" data-act="results">Results</button>` : '',
                actBtn('delete', '🗑', 'Delete', 'danger')
            ].join(' '),
            onAction: async (a, c) => {
                if (a === 'edit') return editCycle(c);
                if (a === 'results') { resCycle = null; setResCycle(c.id); tab = 'results'; return render(); }
                if (a === 'open') {
                    const vals = VALUES.map(v => ({ id: v.id, name: v.name, desc: v.desc || '' }));
                    if (Object.keys(c.participants || {}).length < 2) return toast('Choose at least 2 participants first.', 'warn');
                    if (!vals.length) return toast('Add core values first.', 'warn');
                    if (!await confirmBox(`Open "${c.name}"? ${Object.keys(c.participants).length} people will each review themselves and every other participant on ${vals.length} core values.`, { title: 'Open review cycle', ok: 'Open cycle', tone: 'primary' })) return;
                    await update(r(`${base}/cycles/${c.id}`), { status: 'open', values: vals, openedAt: Date.now(), openedBy: actor() });
                    audit(MOD, 'Update', `Opened review cycle ${c.name}`);
                    return toast('Cycle opened. Participants can start their reviews.');
                }
                if (a === 'close') {
                    if (!await confirmBox(`Close "${c.name}"? Nobody can submit or change reviews after this. You can reopen it later.`, { title: 'Close cycle', ok: 'Close cycle', tone: 'warn' })) return;
                    await update(r(`${base}/cycles/${c.id}`), { status: 'closed', closedAt: Date.now(), closedBy: actor() });
                    return audit(MOD, 'Update', `Closed review cycle ${c.name}`);
                }
                if (a === 'reopen') {
                    await update(r(`${base}/cycles/${c.id}`), { status: 'open' });
                    return audit(MOD, 'Update', `Reopened review cycle ${c.name}`);
                }
                if (a === 'delete') {
                    if (!await confirmBox(`Delete "${c.name}" with ALL its reviews and results? This cannot be undone.`)) return;
                    await update(r('/'), { [`${base}/cycles/${c.id}`]: null, [`${base}/reviews/${c.id}`]: null, [`${base}/overrides/${c.id}`]: null });
                    audit(MOD, 'Delete', `Deleted review cycle ${c.name}`);
                }
            }
        });
        table.setRows(cycleRows());
    }
    function editCycle(c) {
        const isNew = !c;
        const users = USERS.filter(u => !u.disabled || (c && c.participants && c.participants[u.id]));
        formModal({
            title: isNew ? 'New review cycle' : `Edit · ${c.name}`, size: 'md',
            fields: [
                { key: 'name', label: 'Name', required: true, span: 3, placeholder: '2026 annual review' },
                { key: 'period', label: 'Period reviewed', span: 2, placeholder: 'January – December 2026' },
                { key: 'deadline', label: 'Deadline', type: 'date' },
                { key: 'participants', label: 'Participants (choose from the portal users)', type: 'multiselect', span: 3, required: true,
                    options: users.map(u => ({ value: u.id, label: `${u.username}${u.role ? ' · ' + roleName(u.role) : ''}` })).sort((a, b) => byText(a.label, b.label)) },
                ...(c && c.status !== 'draft' ? [{ key: '_n', type: 'static', span: 3, label: 'Note', html: '<span class="small">This cycle is already open or closed. Removing someone keeps the reviews they already wrote, but they stop counting.</span>' }] : [])
            ],
            values: c ? { ...c, participants: Object.keys(c.participants || {}) } : { deadline: '' },
            onSave: async (d) => {
                if (d.participants.length < 2) return 'Choose at least 2 participants.';
                const parts = {}; d.participants.forEach(k => { const u = USERS.find(x => x.id === k); parts[k] = (u && u.username) || k; });
                const id = isNew ? push(r(base + '/cycles')).key : c.id;
                const rec = { name: d.name.trim(), period: d.period || '', deadline: d.deadline || '', participants: parts };
                if (isNew) Object.assign(rec, { status: 'draft', createdAt: Date.now(), createdBy: actor() });
                await update(r(`${base}/cycles/${id}`), rec);
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Created' : 'Updated'} review cycle ${rec.name} (${d.participants.length} participants)`);
                toast(isNew ? 'Cycle created. Open it when you are ready.' : 'Saved.');
            }
        });
    }

    // ================= Core values (Super Admin) =================
    function buildValues() {
        $('#pr-body').innerHTML = `<div class="notice notice-info">These values are used when you open a new cycle. Changing them never changes cycles that are already open or closed.</div><div class="card"><div id="vl-table"></div></div>`;
        table = new DataTable($('#vl-table'), {
            exportName: 'Core_values', initialSort: { key: 'order', dir: 'asc' }, searchPlaceholder: 'Search values…', pageSize: 0,
            columns: [
                { key: 'order', label: '#', type: 'number' },
                { key: 'name', label: 'Core value', render: v => `<b>${esc(v.name)}</b>` },
                { key: 'desc', label: 'Description', tdClass: 'wide', render: v => `<span class="small">${esc(v.desc || '')}</span>` }
            ],
            toolbarHtml: '<button class="btn btn-primary btn-sm" data-tool="add">+ New value</button><button class="btn btn-ghost btn-sm" data-tool="restore">Restore the 10 BioSenses values</button>',
            onToolbar: async (k) => {
                if (k === 'add') return editValue(null);
                const missing = DEFAULT_VALUES.filter(([n]) => !VALUES.some(v => v.name.toLowerCase() === n.toLowerCase()));
                if (!missing.length) return toast('All 10 BioSenses values are already in the list.');
                if (!await confirmBox(`Add back ${missing.length} missing value(s): ${missing.map(([n]) => n).join(', ')}?`, { ok: 'Add', tone: 'primary' })) return;
                const upd = {}; let o = Math.max(0, ...VALUES.map(v => v.order || 0));
                missing.forEach(([name, desc]) => { upd[`${base}/values/${push(r(base + '/values')).key}`] = { name, desc, order: ++o }; });
                await update(r('/'), upd); audit(MOD, 'Create', `Restored core values: ${missing.map(([n]) => n).join(', ')}`);
            },
            onRowClick: editValue,
            rowActions: () => actBtn('edit', '✏️', 'Edit') + actBtn('delete', '🗑', 'Delete', 'danger'),
            onAction: async (a, v) => {
                if (a === 'edit') return editValue(v);
                if (!await confirmBox(`Delete the core value "${v.name}"? Open and closed cycles keep their own copy.`)) return;
                await set(r(`${base}/values/${v.id}`), null); audit(MOD, 'Delete', `Deleted core value ${v.name}`);
            }
        });
        table.setRows(VALUES);
    }
    function editValue(v) {
        formModal({
            title: v ? `Edit · ${v.name}` : 'New core value', size: 'md',
            fields: [{ key: 'name', label: 'Name', required: true, span: 2 }, { key: 'order', label: 'Order', type: 'number', min: 1, step: '1' }, { key: 'desc', label: 'Description (shown to reviewers)', type: 'textarea', rows: 4, span: 3 }],
            values: v || { order: VALUES.length + 1 },
            onSave: async (d) => {
                if (VALUES.some(x => x.name.trim().toLowerCase() === d.name.trim().toLowerCase() && (!v || x.id !== v.id))) return 'This value already exists.';
                const id = v ? v.id : push(r(base + '/values')).key;
                await set(r(`${base}/values/${id}`), { name: d.name.trim(), desc: (d.desc || '').trim(), order: Number(d.order) || VALUES.length + 1 });
                audit(MOD, v ? 'Update' : 'Create', `${v ? 'Updated' : 'Added'} core value ${d.name.trim()}`);
                toast('Saved.');
            }
        });
    }

    render();
    return () => { unsubs.forEach(u => u()); unsubMine && unsubMine(); unsubRes.forEach(u => u()); };
}
