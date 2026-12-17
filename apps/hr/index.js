// Leaves & Overtime.
// Everyone sees and manages only their own requests (while they are Pending); the Super Admin sees everything,
// approves or rejects, and keeps the settings (entitlements, holidays, weekend, overtime rates, hourly rates).
// Data: apps/hr/{ config, employees/<userKey>, leaves/<userKey>/<id>, overtime/<userKey>/<id>, files/<userKey>/<id> }
import { r, update, onValue, push, set, get, appPath } from '../../core/firebase.js';
import { can, tabAllowed, session, actor, isSuperAdmin, roleName } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, todayStr, objToList, fmtDateTime, fmtMoney, num, byText, downloadBlob, parseDate } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, tabBar, pageHeader, statCards, badge } from '../../core/ui.js';
import { openImport } from '../../core/importer.js';
import { audit } from '../../core/store.js';

const MOD = 'Leaves & Overtime';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const HR_DEFAULTS = {
    leaveTypes: ['Annual', 'Sick', 'Emergency', 'Unpaid', 'Maternity', 'Paternity', 'Other'],
    weekend: [5, 6],            // Friday and Saturday
    annualDays: 14, annualSeniorDays: 21, seniorYears: 5, sickDays: 14,
    rateWorking: 1.25, rateRest: 1.5, holidays: {}
};
const STATUS = { pending: ['Pending', 'amber'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'], cancelled: ['Cancelled', 'gray'] };
const statusBadge = (s) => badge((STATUS[s] || [s || '—'])[0], (STATUS[s] || [, 'gray'])[1]);
const statusText = (s) => (STATUS[s] || [s || ''])[0];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtH = (n) => r2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const MAX_FILE = 2 * 1024 * 1024;

// ---------- Calculations (also used by tests) ----------
const utc = (s) => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
export function holidaySet(cfg) { return new Set(Object.values(cfg.holidays || {}).map(h => h.date)); }
export function dayKind(date, cfg, hol = holidaySet(cfg)) {
    if (hol.has(date)) return 'Public holiday';
    return (cfg.weekend || []).includes(new Date(utc(date)).getUTCDay()) ? 'Weekend' : 'Working day';
}
/** Working days between two dates (weekend and public holidays skipped); half days count 0.5. */
export function leaveDays(from, to, startHalf, endHalf, cfg) {
    if (!from || !to || to < from) return 0;
    const hol = holidaySet(cfg);
    let n = 0;
    for (let t = utc(from); t <= utc(to); t += 86400000) {
        const d = isoOf(t);
        if (dayKind(d, cfg, hol) !== 'Working day') continue;
        let v = 1;
        if (from === to) v = (startHalf || endHalf) ? 0.5 : 1;
        else { if (d === from && startHalf) v -= 0.5; if (d === to && endHalf) v -= 0.5; }
        n += v;
    }
    return n;
}
const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** Overtime hours (past midnight allowed), day type, rate and paid-equivalent hours. */
export function overtimeCalc(date, start, end, breakMin, cfg, rateOverride) {
    const a = toMin(start), b = toMin(end);
    if (!date || a === null || b === null) return { hours: 0, dayType: '', rate: 0, equiv: 0 };
    let mins = b - a; if (mins <= 0) mins += 1440;
    mins -= Math.max(0, Number(breakMin) || 0);
    const hours = r2(Math.max(0, mins) / 60);
    const dayType = dayKind(date, cfg);
    const rate = Number(rateOverride) || (dayType === 'Working day' ? Number(cfg.rateWorking) : Number(cfg.rateRest)) || 1;
    return { hours, dayType, rate, equiv: r2(hours * rate) };
}
function yearsBetween(fromIso, toIso) {
    const [y1, m1, d1] = fromIso.split('-').map(Number), [y2, m2, d2] = toIso.split('-').map(Number);
    let y = y2 - y1; if (m2 < m1 || (m2 === m1 && d2 < d1)) y--; return y;
}
export function entitlement(emp, cfg, year) {
    const e = emp || {};
    if (e.annualDays !== undefined && e.annualDays !== null && e.annualDays !== '') return Number(e.annualDays);
    if (e.startDate && yearsBetween(e.startDate, `${year}-01-01`) >= Number(cfg.seniorYears || 5)) return Number(cfg.annualSeniorDays);
    return Number(cfg.annualDays);
}
export const sickEntitlement = (emp, cfg) => (emp && emp.sickDays !== undefined && emp.sickDays !== null && emp.sickDays !== '') ? Number(emp.sickDays) : Number(cfg.sickDays);
/** Balance for one person and one year from their leave records. */
export function balance(leaves, emp, cfg, year) {
    const y = String(year);
    const inYear = leaves.filter(l => String(l.from || '').startsWith(y));
    const sum = (type, st) => r2(inYear.filter(l => l.type === type && l.status === st).reduce((s, l) => s + (Number(l.days) || 0), 0));
    const ent = entitlement(emp, cfg, year), sick = sickEntitlement(emp, cfg);
    const used = sum('Annual', 'approved'), pend = sum('Annual', 'pending');
    return { ent, used, pend, remaining: r2(ent - used), sick, sickUsed: sum('Sick', 'approved'), sickPend: sum('Sick', 'pending'),
        otherApproved: r2(inYear.filter(l => l.status === 'approved' && l.type !== 'Annual' && l.type !== 'Sick').reduce((s, l) => s + (Number(l.days) || 0), 0)) };
}
const excelTime = (v) => {
    if (typeof v === 'number' && v >= 0 && v < 1) { const m = Math.round(v * 1440); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
    const m = /(\d{1,2})[:.](\d{2})/.exec(String(v || '')); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
};

export function mount(el) {
    const SUPER = isSuperAdmin();
    const me = session.user.key, myName = session.user.username || me;
    const tabs = [['leaves', 'Leaves'], ['overtime', 'Overtime'], ...(SUPER ? [['settings', 'Balances & settings']] : [])].filter(([k]) => k === 'settings' || tabAllowed('hr', k));
    if (!tabs.length) { el.innerHTML = '<div class="card">Your role cannot see any Leaves & Overtime tab.</div>'; return; }
    let tab = tabs[0][0], table = null;
    const canAdd = can('hr', 'add'), canEdit = can('hr', 'edit'), canDel = can('hr', 'delete');
    const base = appPath('hr');
    const $ = (s) => el.querySelector(s);
    let CFG = { ...HR_DEFAULTS }, EMP = {}, USERS = [], LEAVES = [], OT = [];
    let year = new Date().getFullYear();

    el.innerHTML = `${pageHeader({ title: 'Leaves & Overtime', subtitle: SUPER ? 'Everyone\'s requests, approvals, balances and settings' : 'Your leave and overtime requests', icon: '🗓️' })}
        <div id="hr-stats"></div><div id="hr-tabs"></div><div id="hr-body"></div>`;
    $('#hr-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; render(); } });

    const flat = (v, ukFixed) => {
        if (!v) return [];
        if (ukFixed) return objToList(v).map(x => ({ ...x, uk: ukFixed }));
        return Object.entries(v).flatMap(([uk, recs]) => objToList(recs).map(x => ({ ...x, uk })));
    };
    const nameOf = (uk) => { const u = USERS.find(x => x.id === uk); return (u && u.username) || (uk === me ? myName : uk); };
    const empOf = (uk) => EMP[uk] || {};
    const refresh = () => { renderStats(); renderTabsBar(); if (table) table.setRows(tab === 'leaves' ? LEAVES : tab === 'overtime' ? OT : employeeRows()); };

    const unsubs = [
        onValue(r(base + '/config'), s => { CFG = { ...HR_DEFAULTS, ...(s.val() || {}) }; if (!Array.isArray(CFG.weekend)) CFG.weekend = Object.values(CFG.weekend || {}).map(Number); if (!Array.isArray(CFG.leaveTypes)) CFG.leaveTypes = Object.values(CFG.leaveTypes || {}); refresh(); if (tab === 'settings') render(); }),
        onValue(r(SUPER ? base + '/employees' : `${base}/employees/${me}`), s => { EMP = SUPER ? (s.val() || {}) : { [me]: s.val() || {} }; refresh(); }, () => {}),
        onValue(r(SUPER ? base + '/leaves' : `${base}/leaves/${me}`), s => { LEAVES = flat(s.val(), SUPER ? null : me); refresh(); }),
        onValue(r(SUPER ? base + '/overtime' : `${base}/overtime/${me}`), s => { OT = flat(s.val(), SUPER ? null : me); refresh(); })
    ];
    if (SUPER) unsubs.push(onValue(r('users'), s => { USERS = objToList(s.val()); refresh(); }, () => {}));

    function renderTabsBar() {
        const pl = LEAVES.filter(l => l.status === 'pending').length, po = OT.filter(o => o.status === 'pending').length;
        $('#hr-tabs').innerHTML = tabBar(tabs.map(([k, l]) => [k, l, k === 'leaves' && pl ? pl : k === 'overtime' && po ? po : undefined]), tab);
    }
    function renderStats() {
        const y = String(year), month = todayStr().slice(0, 7), today = todayStr();
        if (tab === 'settings') { $('#hr-stats').innerHTML = ''; return; }
        if (tab === 'leaves') {
            if (SUPER) {
                const onLeave = new Set(LEAVES.filter(l => l.status === 'approved' && l.from <= today && l.to >= today).map(l => l.uk));
                $('#hr-stats').innerHTML = statCards([
                    { label: 'Waiting for your approval', value: LEAVES.filter(l => l.status === 'pending').length, tone: 'amber' },
                    { label: `Approved leave days ${y}`, value: fmtH(LEAVES.filter(l => l.status === 'approved' && String(l.from).startsWith(y)).reduce((s, l) => s + (Number(l.days) || 0), 0)), tone: 'green' },
                    { label: 'On leave today', value: onLeave.size, sub: [...onLeave].map(nameOf).join(', ') || 'Nobody', tone: 'blue' },
                    { label: 'Requests this month', value: LEAVES.filter(l => String(l.from).startsWith(month)).length, tone: 'violet' }
                ]);
            } else {
                const b = balance(LEAVES, empOf(me), CFG, year);
                $('#hr-stats').innerHTML = statCards([
                    { label: `Annual leave left ${y}`, html: `${fmtH(b.remaining)} <small class="muted">/ ${fmtH(b.ent)}</small>`, sub: b.pend ? `${fmtH(b.pend)} days waiting for approval` : 'Approved days are deducted', tone: b.remaining < 0 ? 'red' : 'green' },
                    { label: `Sick leave used ${y}`, html: `${fmtH(b.sickUsed)} <small class="muted">/ ${fmtH(b.sick)}</small>`, tone: 'blue' },
                    { label: 'Waiting for approval', value: LEAVES.filter(l => l.status === 'pending').length, tone: 'amber' },
                    { label: `Other approved leave ${y}`, value: fmtH(b.otherApproved), sub: 'Emergency, unpaid and other types', tone: 'violet' }
                ]);
            }
        }
        if (tab === 'overtime') {
            const appr = OT.filter(o => o.status === 'approved');
            const mo = appr.filter(o => String(o.date).startsWith(month)), yr = appr.filter(o => String(o.date).startsWith(y));
            const amt = mo.reduce((s, o) => s + (Number(o.amount) || 0), 0);
            $('#hr-stats').innerHTML = statCards([
                { label: 'Approved hours this month', value: fmtH(mo.reduce((s, o) => s + (Number(o.hours) || 0), 0)), tone: 'blue' },
                { label: 'Paid-equivalent hours this month', value: fmtH(mo.reduce((s, o) => s + (Number(o.equiv) || 0), 0)), sub: amt ? `Amount ${fmtMoney(amt)}` : 'Hours × rate', tone: 'green' },
                { label: SUPER ? 'Waiting for your approval' : 'Waiting for approval', value: OT.filter(o => o.status === 'pending').length, tone: 'amber' },
                { label: `Approved hours ${y}`, value: fmtH(yr.reduce((s, o) => s + (Number(o.hours) || 0), 0)), tone: 'violet' }
            ]);
        }
    }

    function render() {
        table = null;
        renderTabsBar(); renderStats();
        if (tab === 'leaves') buildLeaves();
        if (tab === 'overtime') buildOvertime();
        if (tab === 'settings') buildSettings();
    }

    // ---------- Shared: approvals, ownership ----------
    const mine = (x) => x.uk === me;
    const ownerCanChange = (x) => mine(x) && x.status === 'pending';
    async function decide(kind, rows, status) {
        const label = kind === 'leaves' ? 'leave' : 'overtime';
        const title = `${status === 'approved' ? 'Approve' : 'Reject'} ${rows.length > 1 ? rows.length + ' requests' : label + ' request of ' + nameOf(rows[0].uk)}`;
        const note = await noteDialog(title, status === 'approved' ? 'Approve' : 'Reject', status === 'rejected');
        if (note === null) return;
        const upd = {}, now = Date.now();
        rows.filter(x => x.status === 'pending').forEach(x => {
            const p = `${base}/${kind}/${x.uk}/${x.id}`;
            upd[p + '/status'] = status; upd[p + '/decisionBy'] = actor(); upd[p + '/decisionAt'] = now; upd[p + '/decisionNote'] = note || null; upd[p + '/updatedAt'] = now;
        });
        if (!Object.keys(upd).length) return toast('Only pending requests can be decided.', 'warn');
        await update(r('/'), upd);
        audit(MOD, status === 'approved' ? 'Approve' : 'Reject', `${status === 'approved' ? 'Approved' : 'Rejected'} ${rows.length} ${label} request(s): ${rows.map(x => nameOf(x.uk) + ' ' + (x.from || x.date)).join(', ')}${note ? ' · ' + note : ''}`);
        toast(status === 'approved' ? 'Approved.' : 'Rejected.');
    }
    // Asks for the decision comment; resolves to the text, or null if closed.
    function noteDialog(title, okLabel, required) {
        return new Promise(resolve => {
            let done = false;
            const m = modal({
                title, size: 'sm',
                body: `<div class="field"><label>${required ? 'Reason (the person sees it) <span class="req">*</span>' : 'Comment (optional, the person sees it)'}</label><textarea rows="3" data-note></textarea></div><div class="form-error" hidden></div>`,
                footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn ${okLabel === 'Reject' ? 'btn-danger' : 'btn-success'}" data-ok>${esc(okLabel)}</button>`,
                onClose: () => { if (!done) resolve(null); }
            });
            m.q('[data-ok]').addEventListener('click', () => {
                const v = m.q('[data-note]').value.trim();
                if (required && !v) { const er = m.q('.form-error'); er.textContent = 'Write the reason.'; er.hidden = false; return; }
                done = true; m.close(); resolve(v);
            });
        });
    }
    async function cancelReq(kind, x) {
        if (!await confirmBox('Cancel this request? It stays in your list as Cancelled.', { title: 'Cancel request', ok: 'Cancel request', tone: 'warn', cancel: 'Keep it' })) return;
        await update(r(`${base}/${kind}/${x.uk}/${x.id}`), { status: 'cancelled', updatedAt: Date.now() });
        audit(MOD, 'Cancel', `Cancelled ${kind === 'leaves' ? 'leave' : 'overtime'} request ${x.from || x.date}`);
    }
    async function deleteReq(kind, x) {
        if (!await confirmBox(`Delete this ${kind === 'leaves' ? 'leave' : 'overtime'} request of ${nameOf(x.uk)} (${x.from || x.date})? This cannot be undone.`)) return;
        const upd = { [`${base}/${kind}/${x.uk}/${x.id}`]: null };
        if (x.file) upd[`${base}/files/${x.uk}/${x.id}`] = null;
        await update(r('/'), upd);
        audit(MOD, 'Delete', `Deleted ${kind === 'leaves' ? 'leave' : 'overtime'} request of ${nameOf(x.uk)} ${x.from || x.date}`);
    }
    const employeeOptions = () => USERS.filter(u => !u.disabled).map(u => ({ value: u.id, label: `${u.username}${u.role ? ' · ' + roleName(u.role) : ''}` })).sort((a, b) => byText(a.label, b.label));
    const decisionCell = (x) => x.decisionBy ? `<span class="small">${esc(x.decisionBy)}</span>${x.decisionNote ? `<div class="muted small" title="${esc(x.decisionNote)}">${esc(x.decisionNote.slice(0, 60))}</div>` : ''}` : '<span class="muted small">—</span>';
    const yearOptions = (rows, key) => [...new Set(rows.map(x => String(x[key] || '').slice(0, 4)).filter(Boolean).concat(String(year)))].sort().reverse();

    // ================= Leaves =================
    function buildLeaves() {
        $('#hr-body').innerHTML = `<div class="card"><div id="lv-table"></div></div>`;
        table = new DataTable($('#lv-table'), {
            exportName: SUPER ? 'Leaves_all' : 'My_leaves', sheetName: 'Leaves', initialSort: { key: 'from', dir: 'desc' }, searchPlaceholder: 'Search reason, type, name…',
            selectable: SUPER, bulkActions: SUPER ? [{ key: 'approve', label: 'Approve selected', tone: 'success' }, { key: 'reject', label: 'Reject selected', tone: 'danger' }] : [],
            onBulk: (k, rows) => decide('leaves', rows, k === 'approve' ? 'approved' : 'rejected'),
            columns: [
                { key: 'employee', label: 'Employee', hidden: !SUPER, filter: SUPER, filterLabel: 'All employees', value: x => nameOf(x.uk), render: x => `<b>${esc(nameOf(x.uk))}</b>` },
                { key: 'type', label: 'Type', filter: true, filterLabel: 'All types', render: x => `${esc(x.type)}${x.startHalf || x.endHalf ? ' <span class="muted small">½</span>' : ''}` },
                { key: 'from', label: 'From', filter: 'range', render: x => `${esc(x.from)}${x.startHalf ? '<div class="muted small">from midday</div>' : ''}` },
                { key: 'to', label: 'To', render: x => `${esc(x.to)}${x.endHalf ? '<div class="muted small">until midday</div>' : ''}` },
                { key: 'days', label: 'Days', type: 'number', sum: true, render: x => `<b>${fmtH(x.days)}</b>` },
                { key: 'status', label: 'Status', filter: true, filterLabel: 'All statuses', value: x => statusText(x.status), render: x => statusBadge(x.status) },
                { key: 'reason', label: 'Reason', tdClass: 'wide', render: x => `<span class="small">${esc((x.reason || '').slice(0, 120))}</span>${x.file ? ` <button class="btn btn-link btn-sm" data-act="file">📎 ${esc(x.file.name || 'file')}</button>` : ''}` },
                { key: 'decision', label: 'Decision', value: x => [x.decisionBy, x.decisionNote].filter(Boolean).join(' · '), render: decisionCell },
                { key: 'year', label: 'Year', hidden: true, filter: true, filterLabel: 'All years', value: x => String(x.from || '').slice(0, 4), filterOptions: () => yearOptions(LEAVES, 'from') },
                { key: 'createdAt', label: 'Requested', type: 'number', hidden: true, value: x => x.createdAt || 0, exportValue: x => fmtDateTime(x.createdAt) }
            ],
            toolbarHtml: [canAdd || SUPER ? '<button class="btn btn-primary btn-sm" data-tool="add">+ New leave</button>' : '', SUPER ? '<button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>' : ''].join(''),
            onToolbar: (k) => k === 'add' ? editLeave(null) : importLeaves(),
            onRowClick: (x) => (SUPER || (ownerCanChange(x) && canEdit)) ? editLeave(x) : viewLeave(x),
            rowActions: (x) => [
                SUPER && x.status === 'pending' ? actBtn('approve', '✔', 'Approve', 'success') + actBtn('reject', '✖', 'Reject', 'danger') : '',
                (SUPER || (ownerCanChange(x) && canEdit)) ? actBtn('edit', '✏️', 'Edit') : actBtn('view', '👁', 'View'),
                !SUPER && ownerCanChange(x) && canEdit ? actBtn('cancel', '⦸', 'Cancel request', 'warn') : '',
                (SUPER || (ownerCanChange(x) && canDel)) ? actBtn('delete', '🗑', 'Delete', 'danger') : ''
            ].join(''),
            onAction: (a, x) => {
                if (a === 'approve') return decide('leaves', [x], 'approved');
                if (a === 'reject') return decide('leaves', [x], 'rejected');
                if (a === 'edit') return editLeave(x);
                if (a === 'view') return viewLeave(x);
                if (a === 'cancel') return cancelReq('leaves', x);
                if (a === 'delete') return deleteReq('leaves', x);
                if (a === 'file') return openFile(x);
            }
        });
        table.setRows(LEAVES);
    }
    async function openFile(x) {
        const s = await get(r(`${base}/files/${x.uk}/${x.id}`));
        const f = s.val();
        if (!f || !f.data) return toast('The attached file was not found.', 'warn');
        const bin = atob(f.data.split(',')[1] || ''); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        downloadBlob(new Blob([arr], { type: f.type || 'application/octet-stream' }), f.name || 'attachment');
    }
    function viewLeave(x) {
        modal({
            title: `${x.type} leave · ${nameOf(x.uk)}`, size: 'md',
            body: `<div class="kv">
                <div><div class="k">Dates</div><div>${esc(x.from)}${x.startHalf ? ' (from midday)' : ''} → ${esc(x.to)}${x.endHalf ? ' (until midday)' : ''}</div></div>
                <div><div class="k">Working days</div><div><b>${fmtH(x.days)}</b></div></div>
                <div><div class="k">Status</div><div>${statusBadge(x.status)}</div></div>
                <div><div class="k">Decided by</div><div>${esc(x.decisionBy || '—')}${x.decisionAt ? ' · ' + esc(fmtDateTime(x.decisionAt)) : ''}</div></div></div>
                ${x.decisionNote ? `<div class="notice" style="margin-top:12px"><b>Comment:</b> ${esc(x.decisionNote)}</div>` : ''}
                <p style="white-space:pre-wrap;margin-top:12px">${esc(x.reason || '')}</p>`
        });
    }
    function editLeave(x) {
        const isNew = !x;
        const fields = [
            ...(SUPER ? [{ key: 'uk', label: 'Employee', type: 'select', options: employeeOptions(), required: true, span: 2, default: me }] : []),
            ...(SUPER ? [{ key: 'status', label: 'Status', type: 'select', options: Object.entries(STATUS).map(([v, [l]]) => ({ value: v, label: l })), required: true, default: 'approved', help: 'Leaves you enter are approved straight away unless you choose otherwise.' }] : []),
            { key: 'type', label: 'Leave type', type: 'select', options: CFG.leaveTypes, required: true, default: CFG.leaveTypes[0] },
            { key: 'from', label: 'First day', type: 'date', required: true, default: todayStr() },
            { key: 'to', label: 'Last day', type: 'date', required: true, default: todayStr() },
            { key: 'startHalf', label: 'First day starts at midday (half day)', type: 'checkbox' },
            { key: 'endHalf', label: 'Last day ends at midday (half day)', type: 'checkbox' },
            { key: '_calc', label: 'Calculated', type: 'static', span: 3, html: '' },
            { key: 'reason', label: 'Reason / details', type: 'textarea', rows: 4, span: 3 },
            { key: '_file', label: 'Attachment (optional, e.g. medical report; up to 2 MB)', type: 'static', span: 3, html: `<input type="file" id="lv-file">${x && x.file ? `<div class="muted small">Current: ${esc(x.file.name)} <label class="check"><input type="checkbox" id="lv-file-remove"> remove</label></div>` : ''}` }
        ];
        const m = formModal({
            title: isNew ? 'New leave request' : `Edit leave · ${nameOf(x.uk)}`, size: 'lg', fields,
            values: x ? { ...x } : { uk: me, status: 'approved' },
            saveLabel: isNew && !SUPER ? 'Send request' : 'Save',
            onOpen: (mm) => {
                const recalc = () => {
                    const f = (k) => mm.el.querySelector(`[name="${k}"]`);
                    const uk = SUPER ? f('uk').value : me;
                    const d = { type: f('type').value, from: f('from').value, to: f('to').value, startHalf: f('startHalf').checked, endHalf: f('endHalf').checked };
                    const days = leaveDays(d.from, d.to, d.startHalf, d.endHalf, CFG);
                    const others = LEAVES.filter(l => l.uk === uk && (!x || l.id !== x.id));
                    const b = balance(others, empOf(uk), CFG, (d.from || todayStr()).slice(0, 4));
                    const overlap = others.filter(l => ['pending', 'approved'].includes(l.status) && l.from <= d.to && l.to >= d.from);
                    const warn = [];
                    if (d.to && d.from && d.to < d.from) warn.push('The last day is before the first day.');
                    if (overlap.length) warn.push(`Overlaps with ${overlap.map(l => `${l.type} ${l.from}→${l.to} (${statusText(l.status)})`).join(', ')}.`);
                    if (d.type === 'Annual' && days > b.remaining - b.pend) warn.push(`More than the annual balance left (${fmtH(b.remaining - b.pend)} days after pending requests).`);
                    if (d.type === 'Sick' && days + b.sickUsed + b.sickPend > b.sick) warn.push(`More than the ${fmtH(b.sick)} sick days for the year.`);
                    mm.el.querySelector('#f__calc').innerHTML = `<b style="font-size:18px">${fmtH(days)}</b> working day${days === 1 ? '' : 's'} <span class="muted small">(weekend and public holidays not counted)</span>
                        ${d.type === 'Annual' ? `<div class="small">Annual balance ${(d.from || todayStr()).slice(0, 4)}: ${fmtH(b.ent)} − ${fmtH(b.used)} used − ${fmtH(b.pend)} pending = <b>${fmtH(b.remaining - b.pend)}</b> left before this request</div>` : ''}
                        ${d.type === 'Sick' ? `<div class="small">Sick leave: ${fmtH(b.sickUsed)} used, ${fmtH(b.sickPend)} pending of ${fmtH(b.sick)}</div>` : ''}
                        ${warn.map(w => `<div class="small" style="color:#a66300">⚠ ${esc(w)}</div>`).join('')}`;
                };
                mm.el.querySelector('form').addEventListener('input', recalc);
                mm.el.querySelector('form').addEventListener('change', recalc);
                recalc();
            },
            onSave: async (d, mm) => {
                const uk = SUPER ? d.uk : me;
                if (d.to < d.from) return 'The last day is before the first day.';
                const days = leaveDays(d.from, d.to, d.startHalf, d.endHalf, CFG);
                if (days <= 0) return 'These dates have no working days (only weekend or public holidays).';
                if (!SUPER && !String(d.reason || '').trim() && d.type !== 'Annual') return 'Write a short reason.';
                const fileEl = mm.el.querySelector('#lv-file'), file = fileEl && fileEl.files[0];
                if (file && file.size > MAX_FILE) return 'The attachment is larger than 2 MB.';
                const removeFile = mm.el.querySelector('#lv-file-remove') && mm.el.querySelector('#lv-file-remove').checked;
                const now = Date.now();
                const id = isNew ? push(r(`${base}/leaves/${uk}`)).key : x.id;
                const movedFrom = !isNew && x.uk !== uk ? x.uk : null;
                const rec = {
                    userKey: uk, userName: nameOf(uk), type: d.type, from: d.from, to: d.to, startHalf: !!d.startHalf, endHalf: !!d.endHalf, days,
                    reason: String(d.reason || '').trim(), status: SUPER ? d.status : 'pending',
                    createdAt: isNew ? now : (x.createdAt || now), createdBy: isNew ? actor() : (x.createdBy || actor()), updatedAt: now,
                    file: x && x.file && !removeFile ? x.file : null
                };
                if (SUPER && rec.status !== 'pending' && (isNew || (x && x.status !== rec.status))) { rec.decisionBy = actor(); rec.decisionAt = now; rec.decisionNote = (x && x.decisionNote) || null; }
                else if (x) { rec.decisionBy = x.decisionBy || null; rec.decisionAt = x.decisionAt || null; rec.decisionNote = x.decisionNote || null; }
                const upd = {};
                if (file) {
                    const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
                    upd[`${base}/files/${uk}/${id}`] = { name: file.name, type: file.type, size: file.size, data };
                    rec.file = { name: file.name, size: file.size };
                } else if (removeFile) upd[`${base}/files/${uk}/${id}`] = null;
                upd[`${base}/leaves/${uk}/${id}`] = rec;
                if (movedFrom) { upd[`${base}/leaves/${movedFrom}/${id}`] = null; if (x.file && !file && !removeFile) { const old = (await get(r(`${base}/files/${movedFrom}/${id}`))).val(); upd[`${base}/files/${uk}/${id}`] = old; upd[`${base}/files/${movedFrom}/${id}`] = null; } }
                // Files are written first so the request never points to a missing file.
                const fileUpd = Object.fromEntries(Object.entries(upd).filter(([k]) => k.includes('/files/')));
                if (Object.keys(fileUpd).length) await update(r('/'), fileUpd);
                await update(r('/'), Object.fromEntries(Object.entries(upd).filter(([k]) => !k.includes('/files/'))));
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} ${d.type} leave of ${nameOf(uk)} ${d.from}→${d.to} (${fmtH(days)} days, ${statusText(rec.status)})`);
                toast(isNew && !SUPER ? 'Request sent for approval.' : 'Saved.');
            }
        });
        return m;
    }
    function importLeaves() {
        const byName = new Map(USERS.map(u => [String(u.username || '').trim().toLowerCase(), u.id]));
        openImport({
            title: 'Import leaves', templateName: 'Leaves_import',
            note: 'Use the portal username. Days are calculated from the dates. Status: Approved, Pending, Rejected or Cancelled (default Approved).',
            fields: [
                { key: 'username', label: 'Username', required: true, aliases: ['employee', 'name', 'user'] },
                { key: 'type', label: 'Leave type', required: true, aliases: ['type'] },
                { key: 'from', label: 'First day', type: 'date', required: true, aliases: ['from', 'start', 'start date'] },
                { key: 'to', label: 'Last day', type: 'date', required: true, aliases: ['to', 'end', 'end date'] },
                { key: 'startHalf', label: 'First day half', type: 'bool', aliases: ['start half'] },
                { key: 'endHalf', label: 'Last day half', type: 'bool', aliases: ['end half'] },
                { key: 'reason', label: 'Reason', aliases: ['details', 'notes'] },
                { key: 'status', label: 'Status' }
            ],
            validate: (row) => {
                if (!byName.has(String(row.username).trim().toLowerCase())) return { error: `No user called ${row.username}` };
                if (row.to < row.from) return { error: 'Last day is before first day' };
                if (!leaveDays(row.from, row.to, row.startHalf, row.endHalf, CFG)) return { error: 'No working days in these dates' };
                if (!CFG.leaveTypes.some(t => t.toLowerCase() === String(row.type).trim().toLowerCase())) return { warning: `New leave type "${row.type}"` };
                return {};
            },
            onCommit: async (rows) => {
                const upd = {}; let added = 0; const now = Date.now();
                rows.forEach(row => {
                    const uk = byName.get(String(row.username).trim().toLowerCase());
                    const st = String(row.status || 'approved').trim().toLowerCase();
                    const status = STATUS[st] ? st : 'approved';
                    const type = CFG.leaveTypes.find(t => t.toLowerCase() === String(row.type).trim().toLowerCase()) || String(row.type).trim();
                    const id = push(r(`${base}/leaves/${uk}`)).key;
                    upd[`${base}/leaves/${uk}/${id}`] = { userKey: uk, userName: nameOf(uk), type, from: row.from, to: row.to, startHalf: !!row.startHalf, endHalf: !!row.endHalf,
                        days: leaveDays(row.from, row.to, row.startHalf, row.endHalf, CFG), reason: row.reason || '', status, createdAt: now, createdBy: actor(), updatedAt: now,
                        ...(status !== 'pending' ? { decisionBy: actor(), decisionAt: now, decisionNote: 'Imported' } : {}) };
                    added++;
                });
                await update(r('/'), upd);
                audit(MOD, 'Import', `Imported ${added} leave records`);
                return { added, updated: 0, skipped: 0 };
            }
        });
    }

    // ================= Overtime =================
    function buildOvertime() {
        const showMoney = SUPER || OT.some(o => o.amount) || Number(empOf(me).hourlyRate) > 0;
        $('#hr-body').innerHTML = `<div class="card"><div id="ot-table"></div></div>`;
        table = new DataTable($('#ot-table'), {
            exportName: SUPER ? 'Overtime_all' : 'My_overtime', sheetName: 'Overtime', initialSort: { key: 'date', dir: 'desc' }, searchPlaceholder: 'Search task, name…',
            selectable: SUPER, bulkActions: SUPER ? [{ key: 'approve', label: 'Approve selected', tone: 'success' }, { key: 'reject', label: 'Reject selected', tone: 'danger' }] : [],
            onBulk: (k, rows) => decide('overtime', rows, k === 'approve' ? 'approved' : 'rejected'),
            columns: [
                { key: 'employee', label: 'Employee', hidden: !SUPER, filter: SUPER, filterLabel: 'All employees', value: x => nameOf(x.uk), render: x => `<b>${esc(nameOf(x.uk))}</b>` },
                { key: 'date', label: 'Date', filter: 'range', render: x => `${esc(x.date)}<div class="muted small">${esc(DAY_NAMES[new Date(utc(x.date)).getUTCDay()] || '')}</div>` },
                { key: 'time', label: 'Time', value: x => `${x.start}–${x.end}`, render: x => `${esc(x.start)}–${esc(x.end)}${x.breakMin ? `<div class="muted small">break ${esc(x.breakMin)} min</div>` : ''}` },
                { key: 'hours', label: 'Hours', type: 'number', sum: true, render: x => `<b>${fmtH(x.hours)}</b>` },
                { key: 'dayType', label: 'Day type', filter: true, filterLabel: 'All day types' },
                { key: 'rate', label: 'Rate', type: 'number', render: x => `×${fmtH(x.rate)}` },
                { key: 'equiv', label: 'Paid-equivalent hours', type: 'number', sum: true, render: x => fmtH(x.equiv) },
                { key: 'amount', label: 'Amount (JOD)', type: 'number', sum: true, hidden: !showMoney, render: x => x.amount ? esc(fmtMoney(x.amount, false)) : '<span class="muted small">no hourly rate</span>' },
                { key: 'status', label: 'Status', filter: true, filterLabel: 'All statuses', value: x => statusText(x.status), render: x => statusBadge(x.status) },
                { key: 'task', label: 'Task / reason', tdClass: 'wide', render: x => `<span class="small">${esc((x.task || '').slice(0, 120))}</span>` },
                { key: 'decision', label: 'Decision', value: x => [x.decisionBy, x.decisionNote].filter(Boolean).join(' · '), render: decisionCell },
                { key: 'month', label: 'Month', hidden: true, filter: true, filterLabel: 'All months', value: x => String(x.date || '').slice(0, 7) }
            ],
            toolbarHtml: [canAdd || SUPER ? '<button class="btn btn-primary btn-sm" data-tool="add">+ New overtime</button>' : '', SUPER ? '<button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>' : ''].join(''),
            onToolbar: (k) => k === 'add' ? editOvertime(null) : importOvertime(),
            onRowClick: (x) => (SUPER || (ownerCanChange(x) && canEdit)) ? editOvertime(x) : null,
            rowActions: (x) => [
                SUPER && x.status === 'pending' ? actBtn('approve', '✔', 'Approve', 'success') + actBtn('reject', '✖', 'Reject', 'danger') : '',
                (SUPER || (ownerCanChange(x) && canEdit)) ? actBtn('edit', '✏️', 'Edit') : '',
                !SUPER && ownerCanChange(x) && canEdit ? actBtn('cancel', '⦸', 'Cancel request', 'warn') : '',
                (SUPER || (ownerCanChange(x) && canDel)) ? actBtn('delete', '🗑', 'Delete', 'danger') : ''
            ].join(''),
            onAction: (a, x) => {
                if (a === 'approve') return decide('overtime', [x], 'approved');
                if (a === 'reject') return decide('overtime', [x], 'rejected');
                if (a === 'edit') return editOvertime(x);
                if (a === 'cancel') return cancelReq('overtime', x);
                if (a === 'delete') return deleteReq('overtime', x);
            }
        });
        table.setRows(OT);
    }
    function editOvertime(x) {
        const isNew = !x;
        const fields = [
            ...(SUPER ? [{ key: 'uk', label: 'Employee', type: 'select', options: employeeOptions(), required: true, span: 2, default: me }] : []),
            ...(SUPER ? [{ key: 'status', label: 'Status', type: 'select', options: Object.entries(STATUS).map(([v, [l]]) => ({ value: v, label: l })), required: true, default: 'approved' }] : []),
            { key: 'date', label: 'Date', type: 'date', required: true, default: todayStr() },
            { key: 'start', label: 'Start time', type: 'time', required: true },
            { key: 'end', label: 'End time', type: 'time', required: true, help: 'Earlier than the start = past midnight.' },
            { key: 'breakMin', label: 'Break (minutes)', type: 'number', min: 0, step: '5', default: 0 },
            ...(SUPER ? [{ key: 'rateOverride', label: 'Rate (leave empty = automatic)', type: 'number', min: 1, step: '0.05', help: `Automatic: ×${CFG.rateWorking} working day, ×${CFG.rateRest} weekend or holiday.` }] : []),
            { key: '_calc', label: 'Calculated', type: 'static', span: SUPER ? 1 : 2, html: '' },
            { key: 'task', label: 'Task / reason', type: 'textarea', rows: 3, span: 3, required: !SUPER }
        ];
        formModal({
            title: isNew ? 'New overtime' : `Edit overtime · ${nameOf(x.uk)}`, size: 'lg', fields,
            values: x ? { ...x, rateOverride: x.rateOverride || '' } : { uk: me, status: 'approved', breakMin: 0 },
            saveLabel: isNew && !SUPER ? 'Send request' : 'Save',
            onOpen: (mm) => {
                const recalc = () => {
                    const f = (k) => mm.el.querySelector(`[name="${k}"]`);
                    const uk = SUPER ? f('uk').value : me;
                    const c = overtimeCalc(f('date').value, f('start').value, f('end').value, f('breakMin').value, CFG, SUPER ? f('rateOverride').value : (x && x.rateOverride));
                    const hr = Number(empOf(uk).hourlyRate) || 0;
                    mm.el.querySelector('#f__calc').innerHTML = c.hours ? `<b style="font-size:18px">${fmtH(c.hours)} h</b> · ${esc(c.dayType)} · ×${fmtH(c.rate)}
                        <div class="small">Paid-equivalent: <b>${fmtH(c.equiv)} h</b>${hr ? ` · Amount: <b>${esc(fmtMoney(c.equiv * hr))}</b> <span class="muted">(${fmtMoney(hr)}/h)</span>` : ''}</div>
                        ${c.hours > 12 ? '<div class="small" style="color:#a66300">⚠ More than 12 hours, check the times.</div>' : ''}` : '<span class="muted small">Enter the date and times.</span>';
                };
                mm.el.querySelector('form').addEventListener('input', recalc);
                mm.el.querySelector('form').addEventListener('change', recalc);
                recalc();
            },
            onSave: async (d) => {
                const uk = SUPER ? d.uk : me;
                const c = overtimeCalc(d.date, d.start, d.end, d.breakMin, CFG, SUPER ? d.rateOverride : (x && x.rateOverride));
                if (!c.hours) return 'The hours are zero. Check the start, end and break.';
                const hr = Number(empOf(uk).hourlyRate) || 0;
                const now = Date.now();
                const id = isNew ? push(r(`${base}/overtime/${uk}`)).key : x.id;
                const rec = {
                    userKey: uk, userName: nameOf(uk), date: d.date, start: d.start, end: d.end, breakMin: Number(d.breakMin) || 0,
                    hours: c.hours, dayType: c.dayType, rate: c.rate, rateOverride: SUPER ? (Number(d.rateOverride) || null) : ((x && x.rateOverride) || null), equiv: c.equiv,
                    hourlyRate: hr || null, amount: hr ? Math.round(c.equiv * hr * 1000) / 1000 : null,
                    task: String(d.task || '').trim(), status: SUPER ? d.status : 'pending',
                    createdAt: isNew ? now : (x.createdAt || now), createdBy: isNew ? actor() : (x.createdBy || actor()), updatedAt: now
                };
                if (SUPER && rec.status !== 'pending' && (isNew || (x && x.status !== rec.status))) { rec.decisionBy = actor(); rec.decisionAt = now; rec.decisionNote = (x && x.decisionNote) || null; }
                else if (x) { rec.decisionBy = x.decisionBy || null; rec.decisionAt = x.decisionAt || null; rec.decisionNote = x.decisionNote || null; }
                const upd = { [`${base}/overtime/${uk}/${id}`]: rec };
                if (!isNew && x.uk !== uk) upd[`${base}/overtime/${x.uk}/${id}`] = null;
                await update(r('/'), upd);
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} overtime of ${nameOf(uk)} ${d.date} ${d.start}–${d.end} (${fmtH(c.hours)} h ×${fmtH(c.rate)}, ${statusText(rec.status)})`);
                toast(isNew && !SUPER ? 'Request sent for approval.' : 'Saved.');
            }
        });
    }
    function importOvertime() {
        const byName = new Map(USERS.map(u => [String(u.username || '').trim().toLowerCase(), u.id]));
        openImport({
            title: 'Import overtime', templateName: 'Overtime_import',
            note: 'Use the portal username. Times like 17:00. Hours, day type, rate and amount are calculated. Status default Approved.',
            fields: [
                { key: 'username', label: 'Username', required: true, aliases: ['employee', 'name', 'user'] },
                { key: 'date', label: 'Date', type: 'date', required: true },
                { key: 'start', label: 'Start time', required: true, aliases: ['from', 'start'] },
                { key: 'end', label: 'End time', required: true, aliases: ['to', 'end'] },
                { key: 'breakMin', label: 'Break (minutes)', type: 'number', aliases: ['break'] },
                { key: 'task', label: 'Task / reason', aliases: ['task', 'reason', 'notes'] },
                { key: 'status', label: 'Status' }
            ],
            validate: (row) => {
                if (!byName.has(String(row.username).trim().toLowerCase())) return { error: `No user called ${row.username}` };
                if (!overtimeCalc(row.date, excelTime(row.start), excelTime(row.end), row.breakMin, CFG).hours) return { error: 'Hours are zero, check the times' };
                return {};
            },
            onCommit: async (rows) => {
                const upd = {}; let added = 0; const now = Date.now();
                rows.forEach(row => {
                    const uk = byName.get(String(row.username).trim().toLowerCase());
                    const start = excelTime(row.start), end = excelTime(row.end);
                    const c = overtimeCalc(row.date, start, end, row.breakMin, CFG);
                    const hr = Number(empOf(uk).hourlyRate) || 0;
                    const st = String(row.status || 'approved').trim().toLowerCase(), status = STATUS[st] ? st : 'approved';
                    const id = push(r(`${base}/overtime/${uk}`)).key;
                    upd[`${base}/overtime/${uk}/${id}`] = { userKey: uk, userName: nameOf(uk), date: row.date, start, end, breakMin: Number(row.breakMin) || 0, hours: c.hours, dayType: c.dayType, rate: c.rate, equiv: c.equiv,
                        hourlyRate: hr || null, amount: hr ? Math.round(c.equiv * hr * 1000) / 1000 : null, task: row.task || '', status, createdAt: now, createdBy: actor(), updatedAt: now,
                        ...(status !== 'pending' ? { decisionBy: actor(), decisionAt: now, decisionNote: 'Imported' } : {}) };
                    added++;
                });
                await update(r('/'), upd);
                audit(MOD, 'Import', `Imported ${added} overtime records`);
                return { added, updated: 0, skipped: 0 };
            }
        });
    }

    // ================= Balances & settings (Super Admin) =================
    function employeeRows() {
        const y = String(year);
        return USERS.filter(u => !u.disabled || EMP[u.id]).map(u => {
            const e = empOf(u.id), lv = LEAVES.filter(l => l.uk === u.id), b = balance(lv, e, CFG, year);
            const ot = OT.filter(o => o.uk === u.id && o.status === 'approved' && String(o.date).startsWith(y));
            return { id: u.id, username: u.username, role: roleName(u.role), startDate: e.startDate || '', years: e.startDate ? Math.max(0, yearsBetween(e.startDate, todayStr())) : '',
                ent: b.ent, entAuto: !(e.annualDays !== undefined && e.annualDays !== null && e.annualDays !== ''), used: b.used, pend: b.pend, remaining: b.remaining, sick: b.sick, sickUsed: b.sickUsed,
                otHours: r2(ot.reduce((s, o) => s + (Number(o.hours) || 0), 0)), otEquiv: r2(ot.reduce((s, o) => s + (Number(o.equiv) || 0), 0)), otAmount: r2(ot.reduce((s, o) => s + (Number(o.amount) || 0), 0)), hourlyRate: Number(e.hourlyRate) || 0 };
        });
    }
    function buildSettings() {
        const hol = objToList(CFG.holidays).sort((a, b) => byText(a.date, b.date));
        $('#hr-body').innerHTML = `
            <div class="card"><div class="card-head"><div><h2>Balances ${year}</h2><p>Entitlement is ${CFG.annualDays} days, or ${CFG.annualSeniorDays} after ${CFG.seniorYears} years of service (from the start date). Click a person to set their start date, an own entitlement or an hourly rate.</p></div>
                <div class="row gap"><label class="small muted">Year</label><select id="hr-year">${[0, 1, 2, 3].map(i => new Date().getFullYear() + 1 - i).map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select></div></div>
                <div id="emp-table"></div></div>
            <div class="split">
                <div class="card"><div class="card-head"><div><h2>Rules</h2><p>Used for every new calculation. Saved requests keep their numbers.</p></div><button class="btn btn-primary btn-sm" id="hr-rules">Edit rules</button></div>
                    <div class="kv">
                        <div><div class="k">Annual leave</div><div>${CFG.annualDays} days · ${CFG.annualSeniorDays} after ${CFG.seniorYears} years</div></div>
                        <div><div class="k">Sick leave</div><div>${CFG.sickDays} days a year</div></div>
                        <div><div class="k">Weekend</div><div>${(CFG.weekend || []).map(d => DAY_NAMES[d]).join(' and ') || 'None'}</div></div>
                        <div><div class="k">Overtime rates</div><div>×${CFG.rateWorking} working days · ×${CFG.rateRest} weekend and holidays</div></div>
                        <div style="grid-column:1/-1"><div class="k">Leave types</div><div>${CFG.leaveTypes.map(t => badge(t, 'blue')).join(' ')}</div></div></div></div>
                <div class="card"><div class="card-head"><div><h2>Public holidays</h2><p>Not counted as leave days; overtime on them uses the weekend/holiday rate.</p></div><button class="btn btn-primary btn-sm" id="hol-add">+ Add holiday</button></div>
                    <div class="dt-scroll" style="max-height:340px"><table class="table"><thead><tr><th>Date</th><th>Day</th><th>Holiday</th><th></th></tr></thead><tbody>
                    ${hol.map(h => `<tr><td>${esc(h.date)}</td><td>${esc(DAY_NAMES[new Date(utc(h.date)).getUTCDay()])}</td><td>${esc(h.name)}</td><td class="col-actions">${actBtn('del-hol', '🗑', 'Delete', 'danger').replace('data-act', `data-hol="${esc(h.id)}" data-act`)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty-row">No public holidays yet.</td></tr>'}
                    </tbody></table></div></div></div>`;
        $('#hr-year').addEventListener('change', e => { year = Number(e.target.value); table.setRows(employeeRows()); renderStats(); $('#hr-body .card-head h2').textContent = `Balances ${year}`; });
        $('#hr-rules').addEventListener('click', editRules);
        $('#hol-add').addEventListener('click', addHoliday);
        $('#hr-body').addEventListener('click', async e => {
            const b = e.target.closest('[data-hol]'); if (!b) return;
            const h = CFG.holidays[b.dataset.hol];
            if (!await confirmBox(`Delete the holiday "${h.name}" (${h.date})? Saved requests keep their numbers.`)) return;
            await set(r(`${base}/config/holidays/${b.dataset.hol}`), null);
            audit(MOD, 'Delete', `Deleted public holiday ${h.name} ${h.date}`);
        });
        table = new DataTable($('#emp-table'), {
            exportName: `Leave_balances_${year}`, sheetName: 'Balances', initialSort: { key: 'username', dir: 'asc' }, searchPlaceholder: 'Search name…',
            columns: [
                { key: 'username', label: 'Employee', render: x => `<b>${esc(x.username)}</b><div class="muted small">${esc(x.role)}</div>` },
                { key: 'role', label: 'Role', hidden: true, filter: true, filterLabel: 'All roles' },
                { key: 'startDate', label: 'Start date', render: x => x.startDate ? `${esc(x.startDate)}<div class="muted small">${x.years} yr</div>` : '<span class="muted small">not set</span>' },
                { key: 'ent', label: 'Annual entitlement', type: 'number', render: x => `${fmtH(x.ent)}${x.entAuto ? '' : ' <span class="muted small">(own)</span>'}` },
                { key: 'used', label: 'Annual used', type: 'number', sum: true, render: x => fmtH(x.used) },
                { key: 'pend', label: 'Annual pending', type: 'number', sum: true, render: x => x.pend ? badge(fmtH(x.pend), 'amber') : '0' },
                { key: 'remaining', label: 'Annual left', type: 'number', render: x => `<b style="color:${x.remaining < 0 ? '#c2272d' : 'inherit'}">${fmtH(x.remaining)}</b>` },
                { key: 'sickUsed', label: 'Sick used', type: 'number', sum: true, render: x => `${fmtH(x.sickUsed)} <span class="muted small">/ ${fmtH(x.sick)}</span>` },
                { key: 'otHours', label: 'Overtime hours', type: 'number', sum: true, render: x => fmtH(x.otHours) },
                { key: 'otEquiv', label: 'Paid-equivalent', type: 'number', sum: true, render: x => fmtH(x.otEquiv) },
                { key: 'hourlyRate', label: 'Hourly rate', type: 'number', render: x => x.hourlyRate ? esc(fmtMoney(x.hourlyRate)) : '<span class="muted small">—</span>' },
                { key: 'otAmount', label: 'Overtime amount', type: 'number', sum: true, render: x => x.otAmount ? esc(fmtMoney(x.otAmount, false)) : '—' }
            ],
            onRowClick: editEmployee,
            rowActions: () => actBtn('edit', '✏️', 'Edit'),
            onAction: (a, x) => editEmployee(x)
        });
        table.setRows(employeeRows());
    }
    function editEmployee(x) {
        const e = empOf(x.id);
        formModal({
            title: `Leave & overtime settings · ${x.username}`, size: 'md',
            fields: [
                { key: 'startDate', label: 'Start date (joined BioSenses)', type: 'date', span: 3, help: `Used for the ${CFG.annualSeniorDays}-day entitlement after ${CFG.seniorYears} years.` },
                { key: 'annualDays', label: 'Own annual entitlement (days)', type: 'number', min: 0, step: '0.5', help: 'Leave empty to calculate automatically.' },
                { key: 'sickDays', label: 'Own sick leave (days)', type: 'number', min: 0, step: '0.5', help: `Empty = ${CFG.sickDays}.` },
                { key: 'hourlyRate', label: 'Hourly rate (JOD)', type: 'money', min: 0, help: 'For the overtime amount. Empty = hours only.' }
            ],
            values: { startDate: e.startDate || '', annualDays: e.annualDays ?? '', sickDays: e.sickDays ?? '', hourlyRate: e.hourlyRate ?? '' },
            onSave: async (d) => {
                const clean = (v) => v === '' || v === null || v === undefined ? null : Number(v);
                await set(r(`${base}/employees/${x.id}`), { startDate: d.startDate || null, annualDays: clean(d.annualDays), sickDays: clean(d.sickDays), hourlyRate: clean(d.hourlyRate), updatedAt: Date.now(), updatedBy: actor() });
                audit(MOD, 'Update', `Updated leave/overtime settings of ${x.username}`);
                toast('Saved.');
            }
        });
    }
    function editRules() {
        formModal({
            title: 'Leave & overtime rules', size: 'lg',
            fields: [
                { key: 'annualDays', label: 'Annual leave (days)', type: 'number', min: 0, step: '0.5', required: true },
                { key: 'annualSeniorDays', label: 'Annual leave after long service', type: 'number', min: 0, step: '0.5', required: true },
                { key: 'seniorYears', label: 'Years of service for that', type: 'number', min: 0, step: '1', required: true },
                { key: 'sickDays', label: 'Sick leave (days a year)', type: 'number', min: 0, step: '0.5', required: true },
                { key: 'rateWorking', label: 'Overtime rate, working day', type: 'number', min: 1, step: '0.05', required: true },
                { key: 'rateRest', label: 'Overtime rate, weekend and holiday', type: 'number', min: 1, step: '0.05', required: true },
                { key: 'weekend', label: 'Weekend days', type: 'multiselect', options: DAY_NAMES.map((n, i) => ({ value: String(i), label: n })), span: 3 },
                { key: 'leaveTypes', label: 'Leave types (one per line; "Annual" and "Sick" use the balances)', type: 'textarea', rows: 7, span: 3 }
            ],
            values: { ...CFG, weekend: (CFG.weekend || []).map(String), leaveTypes: CFG.leaveTypes.join('\n') },
            onSave: async (d) => {
                const types = [...new Set(String(d.leaveTypes).split('\n').map(s => s.trim()).filter(Boolean))];
                if (!types.length) return 'Add at least one leave type.';
                await update(r(`${base}/config`), { annualDays: Number(d.annualDays), annualSeniorDays: Number(d.annualSeniorDays), seniorYears: Number(d.seniorYears), sickDays: Number(d.sickDays),
                    rateWorking: Number(d.rateWorking), rateRest: Number(d.rateRest), weekend: (d.weekend || []).map(Number), leaveTypes: types });
                audit(MOD, 'Update', 'Updated leave & overtime rules');
                toast('Rules saved.');
            }
        });
    }
    function addHoliday() {
        formModal({
            title: 'Add public holiday', size: 'sm',
            fields: [{ key: 'date', label: 'First day', type: 'date', required: true, span: 3 }, { key: 'days', label: 'Number of days', type: 'number', min: 1, step: '1', default: 1, span: 3 }, { key: 'name', label: 'Name', required: true, span: 3, placeholder: 'Eid al-Fitr' }],
            onSave: async (d) => {
                const upd = {}; const n = Math.max(1, Math.round(Number(d.days) || 1));
                for (let i = 0; i < n; i++) { const date = isoOf(utc(d.date) + i * 86400000); upd[`${base}/config/holidays/${push(r(base + '/config/holidays')).key}`] = { date, name: d.name.trim() + (n > 1 ? ` (day ${i + 1})` : '') }; }
                await update(r('/'), upd);
                audit(MOD, 'Create', `Added public holiday ${d.name} ${d.date}${n > 1 ? ` (${n} days)` : ''}`);
                toast('Holiday added.');
            }
        });
    }

    render();
    return () => unsubs.forEach(u => u());
}
