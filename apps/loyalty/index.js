// Loyalty (Athar): B2C patients and B2B partners, points earned/redeemed, birthdays & anniversaries, expiring points.
// Data: apps/loyalty/<b2c|b2b>/{ profiles/<id>, earned/<id>, redeemed/<id> }
// Transactions are linked by profileId (the profile number is copied for display and kept in sync).
import { ddOptions } from '../../core/dropdowns.js';
import { r, update, onValue, push, appPath, bulkUpdate } from '../../core/firebase.js';
import { can, tabAllowed, actor } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, fmtInt, todayStr, addMonths, daysBetween, ageOn, objToList, normalizePhone, byText, normName } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, tabBar, pageHeader, statCards, badge } from '../../core/ui.js';
import { openImport } from '../../core/importer.js';
import { audit, stamp, clean } from '../../core/store.js';

const MOD = 'Loyalty';
const CFG = {
    b2c: {
        label: 'B2C', who: 'Patient', whoPlural: 'Patients',
        reasons: ['Spending', 'Referrals', 'Healthy Lifestyle', 'Occasions', 'Health Achievement', 'Customer Experience', 'Corporate', 'Community', 'Experience'],
        options: [
            { value: '250 <> 5 JOD', points: 250 }, { value: '500 <> 10 JOD', points: 500 }, { value: '750 <> 15 JOD', points: 750 },
            { value: '1000 <> 20 JOD', points: 1000 }, { value: '1500 <> Free Basic Checkup', points: 1500 }, { value: '2000 <> 35 JOD', points: 2000 },
            { value: '2500 <> Free comprehensive Checkup', points: 2500 }, { value: '5000 <> Premium Subscription', points: 5000 }
        ]
    },
    b2b: {
        label: 'B2B', who: 'Business', whoPlural: 'Businesses',
        reasons: ['Spending', 'Occasions'],
        options: [{ value: 'Standard Redemption <> 15 JOD / 1000', points: null }, { value: 'Tiered Redemption <> 17 JOD / 1000', points: null }]
    }
};
const COUNTRIES = ['Jordan', 'Palestine', 'Iraq', 'Syria', 'Lebanon', 'Egypt', 'Saudi Arabia', 'Kuwait', 'United Arab Emirates', 'Qatar', 'Bahrain', 'Oman', 'Yemen', 'Libya', 'Sudan', 'Tunisia', 'Algeria', 'Morocco', 'Turkey', 'Iran', 'United States', 'United Kingdom', 'Canada', 'Germany', 'France', 'Italy', 'Spain', 'Sweden', 'Netherlands', 'Russia', 'Ukraine', 'India', 'Pakistan', 'Bangladesh', 'Philippines', 'Indonesia', 'Sri Lanka', 'China', 'Australia', 'Other'];

// Default expiry: 12 months, or 18 months for B2C Premium members (as stated in the Premium template).
const expiryFor = (env, profile, date) => addMonths(date || todayStr(), env === 'b2c' && profile && profile.subscriptionType === 'Premium' ? 18 : 12);
const waLink = (mobile) => { const p = normalizePhone(mobile); return p.value ? `https://wa.me/${p.value}` : ''; };

export function mount(el) {
    const envs = Object.keys(CFG).filter(e => tabAllowed('loyalty', e)).map(e => [e, CFG[e].label]);
    if (!envs.length) { el.innerHTML = '<div class="card">Your role cannot see B2C or B2B.</div>'; return; }
    let env = envs[0][0], view = 'profiles';
    let D = { profiles: [], earned: [], redeemed: [] };
    let unsub = null, table = null;
    const canAdd = can('loyalty', 'add'), canEdit = can('loyalty', 'edit'), canDel = can('loyalty', 'delete');
    const $ = (s) => el.querySelector(s);
    const base = () => appPath('loyalty', env);
    // point reasons come from Administration → Dropdown lists
    const C = () => ({ ...CFG[env], reasons: ddOptions(env === 'b2c' ? 'loy_b2c_reasons' : 'loy_b2b_reasons') });

    el.innerHTML = `${pageHeader({ title: 'Loyalty (Athar)', subtitle: 'Profiles, points, birthdays and anniversaries', icon: '⭐' })}
        <div id="ly-env"></div><div id="ly-stats"></div><div id="ly-views"></div><div class="card"><div id="ly-body"></div></div>`;

    // ---------- derived data ----------
    const profById = () => new Map(D.profiles.map(p => [p.id, p]));
    function balances() {
        const m = new Map();
        const get = (id) => m.get(id) || (m.set(id, { earned: 0, redeemed: 0, expiring30: 0 }), m.get(id));
        const today = todayStr(), in30 = addMonths(today, 1);
        D.earned.forEach(t => { if (!t.profileId) return; const b = get(t.profileId); b.earned += Number(t.points) || 0; if (t.expiryDate >= today && t.expiryDate <= in30) b.expiring30 += Number(t.points) || 0; });
        D.redeemed.forEach(t => { if (t.profileId) get(t.profileId).redeemed += Number(t.points) || 0; });
        return m;
    }
    const bal = (m, id) => { const b = m.get(id) || { earned: 0, redeemed: 0, expiring30: 0 }; return { ...b, balance: b.earned - b.redeemed }; };
    const profileLabel = (p) => `${p.profileNumber} — ${p.nameEn || ''}${p.mobile ? ' — ' + p.mobile : ''}`;
    const findProfileByLabel = (txt) => {
        const no = String(txt || '').split(' — ')[0].trim();
        return D.profiles.find(p => String(p.profileNumber) === no) || D.profiles.find(p => normName(p.nameEn) === normName(txt));
    };

    function renderEnv() { $('#ly-env').innerHTML = tabBar(envs, env); }
    $('#ly-env').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab !== env) { env = b.dataset.tab; load(); } });
    $('#ly-views').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { view = b.dataset.tab; renderViews(); renderBody(); } });

    function renderViews() {
        const review = D.earned.filter(t => t.needsReview).length + D.redeemed.filter(t => t.needsReview).length;
        const views = [['profiles', `${C().whoPlural}`, D.profiles.filter(p => !p.archived).length], ['earned', 'Points earned', D.earned.length], ['redeemed', 'Points redeemed', D.redeemed.length],
            ['dates', env === 'b2c' ? 'Upcoming birthdays' : 'Upcoming anniversaries'], ['expiring', 'Expiring points']];
        if (review) views.push(['review', 'Needs review', review]);
        $('#ly-views').innerHTML = tabBar(views, view);
    }

    function renderStats() {
        const m = balances();
        const active = D.profiles.filter(p => !p.archived);
        const totalBal = active.reduce((s, p) => s + bal(m, p.id).balance, 0);
        const today = todayStr(), in30 = addMonths(today, 1);
        const exp30 = D.earned.filter(t => t.expiryDate >= today && t.expiryDate <= in30).reduce((s, t) => s + (Number(t.points) || 0), 0);
        const week = upcomingDates().filter(x => x.days <= 7).length;
        $('#ly-stats').innerHTML = statCards([
            { label: `Active ${C().whoPlural.toLowerCase()}`, value: fmtInt(active.length) },
            { label: 'Points balance (all)', value: fmtInt(totalBal), tone: 'green' },
            { label: 'Points expiring in 30 days', value: fmtInt(exp30), tone: 'amber' },
            { label: env === 'b2c' ? 'Birthdays in 7 days' : 'Anniversaries in 7 days', value: week, tone: 'violet' },
            { label: 'Premium', value: active.filter(p => p.subscriptionType === 'Premium').length, tone: 'gray' }
        ]);
    }

    function load() {
        unsub && unsub();
        view = 'profiles';
        renderEnv();
        unsub = onValue(r(base()), s => {
            const v = s.val() || {};
            D = { profiles: objToList(v.profiles), earned: objToList(v.earned), redeemed: objToList(v.redeemed) };
            renderStats(); renderViews(); renderBody(true);
        }, e => toast('Cannot load loyalty data: ' + e.message, 'err'));
    }

    let builtFor = '';
    function renderBody(dataOnly) {
        const key = env + view;
        if (!dataOnly || builtFor !== key) { builtFor = key; build(); }
        fill();
    }

    function build() {
        const body = $('#ly-body');
        if (view === 'profiles') {
            const cols = [
                { key: 'profileNumber', label: 'Profile #', type: 'number', value: p => Number(p.profileNumber) || p.profileNumber, render: p => `<b>${esc(p.profileNumber)}</b>` },
                { key: 'nameEn', label: env === 'b2c' ? 'Name (EN)' : 'Business name (EN)', tdClass: 'mid' },
                { key: 'nameAr', label: env === 'b2c' ? 'Name (AR)' : 'Business name (AR)', tdClass: 'rtl mid' },
                { key: 'mobile', label: 'Mobile', render: p => p.mobile ? `${esc(p.mobile)} ${normalizePhone(p.mobile).valid ? '' : badge('check', 'amber')}` : '' },
                ...(env === 'b2c' ? [
                    { key: 'age', label: 'Age', type: 'number', value: p => ageOn(p.dob) },
                    { key: 'gender', label: 'Gender', filter: true },
                    { key: 'classification', label: 'Class', filter: true },
                    { key: 'nationality', label: 'Nationality', filter: true, hidden: true },
                    { key: 'dob', label: 'Date of birth', hidden: true }
                ] : [{ key: 'loyaltyJoiningDate', label: 'Joining date' }]),
                { key: 'subscriptionType', label: 'Subscription', filter: true, render: p => p.subscriptionType === 'Premium' ? badge('Premium', 'violet') : badge('Basic', 'gray') },
                { key: 'premiumExpiryDate', label: 'Premium expiry', hidden: true },
                { key: 'email', label: 'Email', hidden: true },
                { key: 'earned', label: 'Earned', type: 'number', value: p => bal(table._m, p.id).earned, render: p => fmtInt(bal(table._m, p.id).earned) },
                { key: 'redeemed', label: 'Redeemed', type: 'number', value: p => bal(table._m, p.id).redeemed, render: p => fmtInt(bal(table._m, p.id).redeemed) },
                { key: 'balance', label: 'Balance', type: 'number', sum: true, sumRender: fmtInt, value: p => bal(table._m, p.id).balance, render: p => { const b = bal(table._m, p.id).balance; return `<b class="${b < 0 ? 'req' : ''}">${fmtInt(b)}</b>`; } },
                { key: 'status', label: 'Status', filter: true, value: p => p.archived ? 'Archived' : 'Active', hidden: true }
            ];
            table = new DataTable(body, {
                columns: cols, exportName: `Loyalty_${C().label}_profiles`, searchPlaceholder: 'Search number, name, mobile…', initialSort: { key: 'profileNumber', dir: 'asc' },
                extraFilterHtml: `<label class="check small"><input type="checkbox" id="show-arch"> Show archived</label>`,
                extraFilter: (p) => !p.archived || (el.querySelector('#show-arch') || {}).checked,
                rowClass: (p) => p.archived ? 'row-muted' : '',
                toolbarHtml: `${canAdd ? `<button class="btn btn-primary btn-sm" data-tool="add">+ Add ${C().who.toLowerCase()}</button><button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>` : ''}
                    <button class="btn btn-ghost btn-sm" data-tool="all">⬇ All data (Excel)</button>`,
                onToolbar: t => ({ add: () => editProfile(null), import: importProfiles, all: exportAll }[t])(),
                onRowClick: (p) => viewProfile(p),
                rowActions: (p) => [actBtn('view', '👁', 'View'), canAdd ? actBtn('earn', '➕', 'Add points') : '', canAdd ? actBtn('redeem', '🎁', 'Redeem') : '', canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
                onAction: (a, p) => ({ view: viewProfile, earn: () => editEarned(null, p), redeem: () => editRedeemed(null, p), edit: editProfile, delete: deleteProfile }[a])(p)
            });
            body.querySelector('#show-arch').addEventListener('change', () => table.renderBody());
        }
        if (view === 'earned' || view === 'review') {
            const pm = () => table._pm;
            const cols = [
                { key: 'profileNumber', label: 'Profile #', render: t => `<b>${esc(t.profileNumber)}</b>` },
                { key: 'name', label: 'Name', value: t => (pm().get(t.profileId) || {}).nameEn || '' },
                ...(view === 'review' ? [{ key: 'kind', label: 'Type', value: t => t._kind === 'redeemed' ? 'Redeemed' : 'Earned', filter: true }] : []),
                { key: 'reason', label: 'Reason', filter: true, value: t => t.reason || t.option || '' },
                { key: 'date', label: 'Date', filter: 'range' },
                { key: 'description', label: 'Description' },
                { key: 'points', label: 'Points', type: 'number', sum: true, sumRender: fmtInt, render: t => fmtInt(t.points) },
                { key: 'expiryDate', label: 'Expiry', render: t => { if (!t.expiryDate) return ''; const d = daysBetween(todayStr(), t.expiryDate); return `${esc(t.expiryDate)} ${d < 0 ? badge('Expired', 'gray') : d <= 30 ? badge(`${d} days`, 'amber') : ''}`; } },
                { key: 'msgSent', label: 'Msg sent', filter: true, value: t => t.msgSent ? 'Yes' : 'No' },
                { key: 'needsReview', label: 'Review note', hidden: view !== 'review', render: t => t.needsReview ? badge(t.needsReview, 'amber') : '' },
                { key: 'by', label: 'Added by', value: t => t.createdBy || (t.migrated ? 'Old app' : ''), hidden: true }
            ];
            table = new DataTable(body, {
                columns: cols, exportName: `Loyalty_${C().label}_${view === 'review' ? 'needs_review' : 'points_earned'}`, initialSort: { key: 'date', dir: 'desc' },
                selectable: canEdit && view === 'earned', bulkActions: canEdit && view === 'earned' ? [{ key: 'msg', label: 'Mark message sent' }] : [],
                onBulk: async (k, rows) => { const u = {}; rows.forEach(t => { u[`${base()}/earned/${t.id}/msgSent`] = true; }); await update(r('/'), u); toast(`${rows.length} marked as sent.`); },
                toolbarHtml: view === 'earned' && canAdd ? `<button class="btn btn-primary btn-sm" data-tool="add">+ Add points</button><button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>` : '',
                onToolbar: t => t === 'add' ? editEarned(null) : importEarned(),
                rowActions: (t) => [canEdit ? actBtn('edit', '✏️', 'Edit') : '', canEdit && t.needsReview ? actBtn('ok', '✔', 'Mark as reviewed') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
                onAction: async (a, t) => {
                    const kind = t._kind || 'earned';
                    if (a === 'edit') return kind === 'redeemed' ? editRedeemed(t) : editEarned(t);
                    if (a === 'ok') { await update(r(`${base()}/${kind}/${t.id}`), { needsReview: null }); audit(MOD, 'Update', `Marked ${kind} entry as reviewed`, t.profileNumber); return; }
                    if (a === 'delete') deleteTxn(kind, t);
                }
            });
        }
        if (view === 'redeemed') {
            table = new DataTable(body, {
                columns: [
                    { key: 'profileNumber', label: 'Profile #', render: t => `<b>${esc(t.profileNumber)}</b>` },
                    { key: 'name', label: 'Name', value: t => (table._pm.get(t.profileId) || {}).nameEn || '' },
                    { key: 'option', label: 'Option', filter: true },
                    { key: 'description', label: 'Description' },
                    { key: 'date', label: 'Date', filter: 'range' },
                    { key: 'points', label: 'Points', type: 'number', sum: true, sumRender: fmtInt, render: t => fmtInt(t.points) },
                    { key: 'redeemedBy', label: 'Redeemed by', filter: true }
                ],
                exportName: `Loyalty_${C().label}_redeemed`, initialSort: { key: 'date', dir: 'desc' },
                toolbarHtml: canAdd ? `<button class="btn btn-primary btn-sm" data-tool="add">+ Redeem points</button><button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>` : '',
                onToolbar: t => t === 'add' ? editRedeemed(null) : importRedeemed(),
                rowActions: () => [canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
                onAction: (a, t) => a === 'edit' ? editRedeemed(t) : deleteTxn('redeemed', t)
            });
        }
        if (view === 'dates') {
            table = new DataTable(body, {
                columns: [
                    { key: 'profileNumber', label: 'Profile #', render: x => `<b>${esc(x.profileNumber)}</b>` },
                    { key: 'name', label: 'Name' },
                    { key: 'mobile', label: 'Mobile', render: x => x.mobile ? `${esc(x.mobile)} ${waLink(x.mobile) ? `<a href="${waLink(x.mobile)}" target="_blank" rel="noopener" title="Open WhatsApp">💬</a>` : ''}` : '' },
                    { key: 'type', label: 'Occasion', filter: true },
                    { key: 'original', label: env === 'b2c' ? 'Date of birth' : 'Original date' },
                    { key: 'next', label: 'Next date' },
                    { key: 'days', label: 'Days left', type: 'number', render: x => x.days === 0 ? badge('Today 🎉', 'green') : x.days <= 7 ? badge(`${x.days} days`, 'amber') : `${x.days} days` },
                    ...(env === 'b2c' ? [{ key: 'turning', label: 'Turning', type: 'number' }] : []),
                    { key: 'balance', label: 'Points balance', type: 'number', render: x => fmtInt(x.balance) }
                ],
                exportName: `Loyalty_${C().label}_${env === 'b2c' ? 'birthdays' : 'anniversaries'}`, initialSort: { key: 'days', dir: 'asc' },
                extraFilterHtml: `<select id="days-win"><option value="7">Next 7 days</option><option value="30" selected>Next 30 days</option><option value="90">Next 90 days</option><option value="366">All</option></select>`,
                extraFilter: (x) => x.days <= Number((el.querySelector('#days-win') || {}).value || 30),
                rowActions: canAdd ? () => actBtn('earn', '➕', 'Add points') : null,
                onAction: (a, x) => editEarned(null, D.profiles.find(p => p.id === x.profileId), env === 'b2c' ? { reason: 'Occasions', description: 'Birthday points' } : { reason: 'Occasions' })
            });
            body.querySelector('#days-win').addEventListener('change', () => table.renderBody());
        }
        if (view === 'expiring') {
            table = new DataTable(body, {
                columns: [
                    { key: 'profileNumber', label: 'Profile #', render: t => `<b>${esc(t.profileNumber)}</b>` },
                    { key: 'name', label: 'Name', value: t => (table._pm.get(t.profileId) || {}).nameEn || '' },
                    { key: 'mobile', label: 'Mobile', value: t => (table._pm.get(t.profileId) || {}).mobile || '' },
                    { key: 'date', label: 'Earned on' },
                    { key: 'points', label: 'Points', type: 'number', sum: true, sumRender: fmtInt },
                    { key: 'expiryDate', label: 'Expiry date' },
                    { key: 'days', label: 'Days left', type: 'number', value: t => daysBetween(todayStr(), t.expiryDate), render: t => { const d = daysBetween(todayStr(), t.expiryDate); return d < 0 ? badge('Expired', 'gray') : badge(`${d} days`, d <= 7 ? 'red' : 'amber'); } },
                    { key: 'balance', label: 'Profile balance', type: 'number', value: t => bal(table._m, t.profileId).balance }
                ],
                exportName: `Loyalty_${C().label}_expiring_points`, initialSort: { key: 'expiryDate', dir: 'asc' },
                extraFilterHtml: `<select id="exp-win"><option value="30" selected>Expiring in 30 days</option><option value="60">In 60 days</option><option value="90">In 90 days</option><option value="-30">Expired in the last 30 days</option></select>`,
                extraFilter: (t) => { const w = Number((el.querySelector('#exp-win') || {}).value || 30); const d = daysBetween(todayStr(), t.expiryDate); return w > 0 ? d >= 0 && d <= w : d < 0 && d >= w; }
            });
            body.querySelector('#exp-win').addEventListener('change', () => table.renderBody());
        }
    }

    function upcomingDates() {
        const today = todayStr(), y = Number(today.slice(0, 4)), m = balances();
        const nextOf = (d) => { if (!d) return null; let n = `${y}${d.slice(4)}`; if (d.slice(5) === '02-29') n = `${y}-03-01`; if (n < today) n = `${y + 1}${d.slice(4)}`; return n; };
        const out = [];
        D.profiles.filter(p => !p.archived).forEach(p => {
            const add = (type, orig) => { const nx = nextOf(orig); if (!nx) return; out.push({ id: p.id + type, profileId: p.id, profileNumber: p.profileNumber, name: p.nameEn, mobile: p.mobile, type, original: orig, next: nx, days: daysBetween(today, nx), turning: Number(nx.slice(0, 4)) - Number(orig.slice(0, 4)), balance: bal(m, p.id).balance }); };
            if (env === 'b2c') add('Birthday', p.dob);
            else { add('Loyalty joining anniversary', p.loyaltyJoiningDate); if (p.subscriptionType === 'Premium') add('Premium expiry anniversary', p.premiumExpiryDate); }
        });
        return out;
    }

    function fill() {
        if (!table) return;
        table._m = balances(); table._pm = profById();
        if (view === 'profiles') table.setRows(D.profiles);
        if (view === 'earned') table.setRows(D.earned);
        if (view === 'redeemed') table.setRows(D.redeemed);
        if (view === 'review') table.setRows([...D.earned.filter(t => t.needsReview).map(t => ({ ...t, _kind: 'earned' })), ...D.redeemed.filter(t => t.needsReview).map(t => ({ ...t, _kind: 'redeemed', reason: t.option }))]);
        if (view === 'dates') table.setRows(upcomingDates());
        if (view === 'expiring') table.setRows(D.earned.filter(t => t.expiryDate));
    }

    // ---------- Profiles ----------
    function profileFields(p) {
        const b2c = env === 'b2c';
        return [
            { key: 'profileNumber', label: 'Profile number', required: true },
            { key: 'nameEn', label: b2c ? 'Name (EN)' : 'Business name (EN)', required: true },
            { key: 'nameAr', label: b2c ? 'Name (AR)' : 'Business name (AR)', dir: 'rtl' },
            { key: 'mobile', label: 'Mobile number', type: 'phone', required: true, placeholder: '07XXXXXXXX or +962…', help: 'Saved in international form (9627…) so WhatsApp links work.' },
            { key: 'email', label: 'Email', type: 'email' },
            ...(b2c ? [
                { key: 'dob', label: 'Date of birth', type: 'date', required: true },
                { key: 'gender', label: 'Gender', type: 'select', options: () => ddOptions('loy_gender', p && p.gender) },
                { key: 'nationality', label: 'Nationality', type: 'select', options: () => ddOptions('loy_nationality', p && p.nationality), default: 'Jordan' },
                { key: 'classification', label: 'Classification', type: 'select', options: () => ddOptions('loy_class', p && p.classification), default: 'Adult' }
            ] : []),
            { key: 'subscriptionType', label: 'Subscription', type: 'select', options: ['Basic', 'Premium'], default: 'Basic', required: true },
            { key: 'premiumExpiryDate', label: 'Premium expiry date', type: 'date', help: 'Required for Premium.' },
            { key: 'loyaltyJoiningDate', label: 'Loyalty joining date', type: 'date', default: todayStr() },
            ...(b2c ? [{ key: 'firstTestDate', label: 'First test date', type: 'date' }, { key: 'referredBy', label: 'Referral (No / Name / Mobile)', span: 2 }] : []),
            { key: 'archived', label: 'Archived (hidden from lists and audiences)', type: 'checkbox', span: 3 }
        ];
    }
    const nextProfileNumber = () => String(Math.max(0, ...D.profiles.map(p => Number(p.profileNumber) || 0)) + 1);

    function validateProfile(d, id) {
        const no = String(d.profileNumber || '').trim();
        if (D.profiles.some(p => String(p.profileNumber).trim() === no && p.id !== id)) return `Profile number ${no} already exists.`;
        const ph = normalizePhone(d.mobile);
        if (d.mobile && !ph.value) return 'Enter a valid mobile number.';
        if (d.subscriptionType === 'Premium' && !d.premiumExpiryDate) return 'Premium members need a premium expiry date.';
        return null;
    }

    function editProfile(p) {
        const isNew = !p;
        formModal({
            title: isNew ? `Add ${C().who.toLowerCase()}` : `Edit — ${p.profileNumber} ${p.nameEn || ''}`, size: 'lg', fields: profileFields(p),
            values: p || { profileNumber: nextProfileNumber() }, saveLabel: isNew ? 'Add' : 'Save changes',
            onSave: async (d) => {
                const err = validateProfile(d, p && p.id); if (err) return err;
                d.profileNumber = String(d.profileNumber).trim();
                d.mobile = normalizePhone(d.mobile).value || d.mobile;
                if (d.subscriptionType !== 'Premium') d.premiumExpiryDate = '';
                const id = p ? p.id : push(r(base() + '/profiles')).key;
                const upd = {};
                Object.entries(clean(d, true)).forEach(([k, v]) => { upd[`${base()}/profiles/${id}/${k}`] = v === false && k === 'archived' ? null : v; });
                Object.entries(stamp(isNew)).forEach(([k, v]) => { upd[`${base()}/profiles/${id}/${k}`] = v; });
                // keep the copied profile number on transactions in sync
                if (p && String(p.profileNumber) !== d.profileNumber) {
                    D.earned.filter(t => t.profileId === id).forEach(t => { upd[`${base()}/earned/${t.id}/profileNumber`] = d.profileNumber; });
                    D.redeemed.filter(t => t.profileId === id).forEach(t => { upd[`${base()}/redeemed/${t.id}/profileNumber`] = d.profileNumber; });
                }
                await update(r('/'), upd);
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} ${C().label} profile ${d.profileNumber} ${d.nameEn}`, d.profileNumber);
                toast(isNew ? 'Profile added.' : 'Profile saved.');
            }
        });
    }

    async function deleteProfile(p) {
        const n = D.earned.filter(t => t.profileId === p.id).length + D.redeemed.filter(t => t.profileId === p.id).length;
        if (n) {
            if (!await confirmBox(`Profile ${p.profileNumber} has ${n} point transactions, so it cannot be deleted without losing history.\n\nArchive it instead? Archived profiles are hidden from lists and audiences but keep their history.`, { ok: 'Archive', tone: 'warn', title: 'Archive instead?' })) return;
            await update(r(`${base()}/profiles/${p.id}`), { archived: true, ...stamp(false) });
            audit(MOD, 'Update', `Archived profile ${p.profileNumber}`, p.profileNumber);
            return toast('Profile archived.');
        }
        if (!await confirmBox(`Delete profile ${p.profileNumber} (${p.nameEn})?`)) return;
        await update(r('/'), { [`${base()}/profiles/${p.id}`]: null });
        audit(MOD, 'Delete', `Deleted profile ${p.profileNumber} ${p.nameEn}`, p.profileNumber);
        toast('Profile deleted.');
    }

    function viewProfile(p) {
        const m = balances(), b = bal(m, p.id);
        const earned = D.earned.filter(t => t.profileId === p.id).sort((a, c) => byText(c.date, a.date));
        const red = D.redeemed.filter(t => t.profileId === p.id).sort((a, c) => byText(c.date, a.date));
        const wa = waLink(p.mobile);
        const field = (k, v) => `<div><div class="k">${esc(k)}</div><div>${v || '<span class="muted">—</span>'}</div></div>`;
        const mm = modal({
            title: `${p.profileNumber} — ${p.nameEn || ''}`, size: 'lg',
            body: `${statCards([{ label: 'Balance', value: fmtInt(b.balance), tone: b.balance < 0 ? 'red' : 'green' }, { label: 'Earned', value: fmtInt(b.earned) }, { label: 'Redeemed', value: fmtInt(b.redeemed), tone: 'violet' }, { label: 'Expiring in 30 days', value: fmtInt(b.expiring30), tone: 'amber' }])}
                <div class="kv">
                    ${field('Name (AR)', esc(p.nameAr))}${field('Mobile', `${esc(p.mobile)} ${wa ? `<a href="${wa}" target="_blank" rel="noopener">Open WhatsApp</a>` : ''}`)}
                    ${env === 'b2c' ? field('Date of birth', `${esc(p.dob)} ${p.dob ? `(${ageOn(p.dob)} years)` : ''}`) + field('Gender / class', esc([p.gender, p.classification].filter(Boolean).join(' · '))) + field('Nationality', esc(p.nationality)) : ''}
                    ${field('Subscription', `${esc(p.subscriptionType)}${p.premiumExpiryDate ? ' until ' + esc(p.premiumExpiryDate) : ''}`)}${field('Joined', esc(p.loyaltyJoiningDate))}
                    ${field('Email', esc(p.email))}${env === 'b2c' ? field('Referral', esc(p.referredBy)) : ''}
                </div>
                <h4>Points earned</h4>${earned.length ? `<table class="table"><thead><tr><th>Date</th><th>Reason</th><th>Description</th><th class="num">Points</th><th>Expiry</th></tr></thead><tbody>${earned.map(t => `<tr><td>${esc(t.date)}</td><td>${esc(t.reason)}</td><td>${esc(t.description)}</td><td class="num">${fmtInt(t.points)}</td><td>${esc(t.expiryDate)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None.</p>'}
                <h4>Points redeemed</h4>${red.length ? `<table class="table"><thead><tr><th>Date</th><th>Option</th><th>Description</th><th class="num">Points</th><th>By</th></tr></thead><tbody>${red.map(t => `<tr><td>${esc(t.date)}</td><td>${esc(t.option)}</td><td>${esc(t.description)}</td><td class="num">${fmtInt(t.points)}</td><td>${esc(t.redeemedBy)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None.</p>'}`,
            footer: `${canAdd ? '<button class="btn btn-success" data-x="earn">➕ Add points</button><button class="btn btn-soft" data-x="redeem">🎁 Redeem</button>' : ''}${canEdit ? '<button class="btn btn-ghost" data-x="edit">✏️ Edit</button>' : ''}<button class="btn btn-ghost" data-close>Close</button>`
        });
        mm.el.addEventListener('click', e => {
            const x = e.target.dataset.x; if (!x) return;
            mm.close();
            if (x === 'earn') editEarned(null, p); if (x === 'redeem') editRedeemed(null, p); if (x === 'edit') editProfile(p);
        });
    }

    // ---------- Transactions ----------
    const profileField = () => ({ key: 'profile', label: C().who, type: 'datalist', required: true, span: 3, options: () => D.profiles.filter(p => !p.archived).map(p => ({ value: p.id, label: profileLabel(p) })) });

    function balanceAfter(profileId, { earnedDelta = 0, redeemedDelta = 0 } = {}) {
        const b = bal(balances(), profileId);
        return b.balance + earnedDelta - redeemedDelta;
    }

    function editEarned(t, profile, preset = {}) {
        const isNew = !t;
        const p0 = profile || (t && D.profiles.find(p => p.id === t.profileId));
        const fields = [
            profileField(),
            { key: 'reason', label: 'Reason', type: 'select', options: () => ddOptions(env === 'b2c' ? 'loy_b2c_reasons' : 'loy_b2b_reasons', t && t.reason), required: true },
            { key: 'date', label: 'Date', type: 'date', required: true, default: todayStr() },
            { key: 'points', label: 'Points earned', type: 'number', required: true, min: 1, step: '1' },
            { key: 'expiryDate', label: 'Expiry date', type: 'date', required: true, help: env === 'b2c' ? '12 months, or 18 for Premium. You can change it.' : '12 months by default. You can change it.' },
            { key: 'description', label: 'Description', span: 2 },
            { key: 'msgSent', label: 'Message sent', type: 'checkbox' }
        ];
        const values = t ? { ...t, profile: p0 ? profileLabel(p0) : t.profileNumber } : { profile: p0 ? profileLabel(p0) : '', reason: C().reasons[0], date: todayStr(), expiryDate: expiryFor(env, p0, todayStr()), ...preset };
        formModal({
            title: isNew ? 'Add points' : 'Edit earned points', fields, values, saveLabel: isNew ? 'Add points' : 'Save',
            onOpen: (m) => {
                const dateEl = m.q('[name=date]'), expEl = m.q('[name=expiryDate]'), profEl = m.q('[name=profile]');
                let touched = !!t;
                expEl.addEventListener('input', () => { touched = true; });
                const recalc = () => { if (!touched) expEl.value = expiryFor(env, findProfileByLabel(profEl.value), dateEl.value); };
                dateEl.addEventListener('change', recalc); profEl.addEventListener('change', recalc);
            },
            onSave: async (d) => {
                const p = findProfileByLabel(d.profile);
                if (!p) return 'Choose a profile from the list.';
                if (!(d.points > 0)) return 'Points must be more than 0.';
                if (d.expiryDate <= d.date) return 'The expiry date must be after the earning date.';
                if (t) {
                    // lowering points must not make the old or new profile negative
                    const delta = d.points - (Number(t.points) || 0);
                    if (t.profileId === p.id && delta < 0 && balanceAfter(p.id, { earnedDelta: delta }) < 0) return `This would make the balance negative (${fmtInt(balanceAfter(p.id, { earnedDelta: delta }))}).`;
                    if (t.profileId !== p.id && t.profileId && balanceAfter(t.profileId, { earnedDelta: -(Number(t.points) || 0) }) < 0) return 'Moving these points would make the original profile negative.';
                }
                const rec = { profileId: p.id, profileNumber: String(p.profileNumber), reason: d.reason, date: d.date, points: d.points, expiryDate: d.expiryDate, description: d.description || '', msgSent: !!d.msgSent, ...(t && t.needsReview ? { needsReview: null } : {}) };
                const id = t ? t.id : push(r(base() + '/earned')).key;
                await update(r(`${base()}/earned/${id}`), { ...rec, ...stamp(isNew) });
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} ${d.points} points for ${p.profileNumber} (${d.reason})`, p.profileNumber);
                toast(isNew ? `${fmtInt(d.points)} points added to ${p.nameEn || p.profileNumber}.` : 'Saved.');
            }
        });
    }

    function editRedeemed(t, profile) {
        const isNew = !t;
        const p0 = profile || (t && D.profiles.find(p => p.id === t.profileId));
        const opts = C().options;
        const fields = [
            profileField(),
            { key: 'option', label: 'Redemption option', type: 'select', options: opts.map(o => o.value), required: true },
            { key: 'date', label: 'Date', type: 'date', required: true, default: todayStr() },
            { key: 'points', label: env === 'b2c' ? 'Points (set by the option)' : 'Points (multiples of 1,000)', type: 'number', required: true, step: env === 'b2b' ? '1000' : '1', min: env === 'b2b' ? 1000 : 1 },
            { key: 'redeemedBy', label: 'Redeemed by', required: true, default: actor() },
            { key: 'description', label: 'Description', span: 3 },
            { key: '_bal', label: 'Available balance', type: 'static', span: 3, html: '<span id="bal-now" class="muted">Choose a profile</span>' }
        ];
        const values = t ? { ...t, profile: p0 ? profileLabel(p0) : t.profileNumber } : { profile: p0 ? profileLabel(p0) : '', option: opts[0].value, points: opts[0].points || 1000, date: todayStr(), redeemedBy: actor() };
        formModal({
            title: isNew ? 'Redeem points' : 'Edit redemption', fields, values, saveLabel: isNew ? 'Redeem' : 'Save',
            onOpen: (m) => {
                const opt = m.q('[name=option]'), pts = m.q('[name=points]'), prof = m.q('[name=profile]'), out = m.q('#bal-now');
                const sync = () => { const o = opts.find(x => x.value === opt.value); if (o && o.points) { pts.value = o.points; pts.readOnly = true; } else pts.readOnly = false; };
                const showBal = () => { const p = findProfileByLabel(prof.value); out.innerHTML = p ? `<b>${fmtInt(balanceAfter(p.id) + (t && t.profileId === p.id ? Number(t.points) || 0 : 0))}</b> points` : 'Choose a profile'; };
                opt.addEventListener('change', sync); prof.addEventListener('change', showBal); prof.addEventListener('input', showBal);
                sync(); showBal();
            },
            onSave: async (d) => {
                const p = findProfileByLabel(d.profile);
                if (!p) return 'Choose a profile from the list.';
                if (env === 'b2b' && (d.points < 1000 || d.points % 1000)) return 'B2B redemptions must be at least 1,000 points and a multiple of 1,000.';
                const available = balanceAfter(p.id) + (t && t.profileId === p.id ? Number(t.points) || 0 : 0);
                if (d.points > available) return `Not enough points: ${fmtInt(available)} available, ${fmtInt(d.points)} needed.`;
                const rec = { profileId: p.id, profileNumber: String(p.profileNumber), option: d.option, date: d.date, points: d.points, redeemedBy: d.redeemedBy, description: d.description || '', ...(t && t.needsReview ? { needsReview: null } : {}) };
                const id = t ? t.id : push(r(base() + '/redeemed')).key;
                await update(r(`${base()}/redeemed/${id}`), { ...rec, ...stamp(isNew) });
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Redeemed' : 'Updated redemption of'} ${d.points} points for ${p.profileNumber} (${d.option})`, p.profileNumber);
                toast(isNew ? 'Redemption saved.' : 'Saved.');
            }
        });
    }

    async function deleteTxn(kind, t) {
        if (kind === 'earned' && t.profileId && balanceAfter(t.profileId, { earnedDelta: -(Number(t.points) || 0) }) < 0)
            return toast('Deleting these points would make the balance negative, because some were already redeemed.', 'warn', 5000);
        if (!await confirmBox(`Delete this ${kind === 'earned' ? 'earned points' : 'redemption'} entry (${fmtInt(t.points)} points, ${t.date}) for profile ${t.profileNumber}?`)) return;
        await update(r('/'), { [`${base()}/${kind}/${t.id}`]: null });
        audit(MOD, 'Delete', `Deleted ${kind} entry: ${t.points} points for ${t.profileNumber} on ${t.date}`, t.profileNumber);
        toast('Deleted.');
    }

    // ---------- Imports & export ----------
    function importProfiles() {
        const b2c = env === 'b2c';
        const fields = [
            { key: 'profileNumber', label: 'Profile #', required: true, aliases: ['profile number', 'profilenumber', 'profile no'] },
            { key: 'nameEn', label: b2c ? 'Name (EN)' : 'Business Entity Name EN', required: true, aliases: ['name en', 'name', 'nameen', 'business name'] },
            { key: 'nameAr', label: b2c ? 'Name (AR)' : 'Business Entity Name AR', aliases: ['name ar', 'namear'] },
            { key: 'mobile', label: 'Mobile Number', type: 'phone', required: true, aliases: ['mobile', 'mobilenumber', 'phone'] },
            { key: 'email', label: 'E-mail Address', aliases: ['email', 'e-mail'] },
            ...(b2c ? [
                { key: 'dob', label: 'Date of Birth', type: 'date', aliases: ['dob', 'date of birth', 'birth date'] },
                { key: 'gender', label: 'Gender' },
                { key: 'nationality', label: 'Nationality' },
                { key: 'classification', label: 'Classification', aliases: ['clasification', 'class'] },
                { key: 'firstTestDate', label: 'First Test Date', type: 'date', aliases: ['first order date', 'firsttestdate'] },
                { key: 'referredBy', label: 'Referral', aliases: ['referred by', 'referredby'] }
            ] : []),
            { key: 'subscriptionType', label: 'Subscription Type', aliases: ['subscription', 'subscriptiontype'] },
            { key: 'premiumExpiryDate', label: 'Premium Expiry Date', type: 'date', aliases: ['premium subscription expiry date', 'premiumexpirydate'] },
            { key: 'loyaltyJoiningDate', label: 'Loyalty Joining Date', type: 'date', aliases: ['joining date', 'loyaltyjoiningdate'] }
        ];
        openImport({
            title: `Import ${C().label} profiles`, fields, uniqueKey: 'profileNumber', templateName: `Loyalty_${C().label}_profiles`,
            modes: [{ value: 'add', label: 'Add new profiles only (skip existing numbers)' }, { value: 'upsert', label: 'Add new and update existing (matched by profile number)' }],
            onCommit: async (rows, mode) => {
                const byNo = new Map(D.profiles.map(p => [String(p.profileNumber).trim(), p]));
                const upd = {}; let added = 0, updated = 0, skipped = 0;
                rows.forEach(row => {
                    const no = String(row.profileNumber).replace(/\.0$/, '').trim();
                    const ex = byNo.get(no);
                    if (ex && mode !== 'upsert') { skipped++; return; }
                    const rec = { ...row, profileNumber: no, subscriptionType: /prem/i.test(row.subscriptionType) ? 'Premium' : 'Basic', ...(b2c ? { nationality: row.nationality || 'Jordan', classification: row.classification || 'Adult', gender: row.gender || '' } : {}) };
                    const id = ex ? ex.id : push(r(base() + '/profiles')).key;
                    Object.entries(rec).forEach(([k, v]) => { if (v !== '' && v !== null || !ex) upd[`${base()}/profiles/${id}/${k}`] = v === '' ? null : v; });
                    Object.entries(stamp(!ex)).forEach(([k, v]) => { upd[`${base()}/profiles/${id}/${k}`] = v; });
                    byNo.set(no, { id }); ex ? updated++ : added++;
                });
                await bulkUpdate(upd);
                audit(MOD, 'Import', `Imported ${C().label} profiles: ${added} added, ${updated} updated, ${skipped} skipped`);
                return { added, updated, skipped };
            }
        });
    }

    function importTxns(kind) {
        const earned = kind === 'earned';
        const fields = [
            { key: 'profileNumber', label: 'Profile #', required: true, aliases: ['profile number', 'profilenumber'] },
            earned ? { key: 'reason', label: 'Reason' } : { key: 'option', label: 'Redemption Option', aliases: ['option'] },
            { key: 'date', label: 'Date', type: 'date', required: true },
            { key: 'points', label: earned ? 'Amount Earned' : 'Amount', type: 'number', required: true, aliases: ['points', 'amount earned', 'amountearned', 'amount'] },
            { key: 'description', label: 'Description', aliases: ['transaction description'] },
            ...(earned ? [{ key: 'expiryDate', label: 'Expiry Date', type: 'date', aliases: ['expiry'] }, { key: 'msgSent', label: 'Msg Sent', type: 'bool', aliases: ['message sent'] }] : [{ key: 'redeemedBy', label: 'Redeemed By', aliases: ['redeemedby'] }])
        ];
        const byNo = () => new Map(D.profiles.map(p => [String(p.profileNumber).trim(), p]));
        openImport({
            title: `Import ${C().label} ${earned ? 'earned points' : 'redemptions'}`, fields, templateName: `Loyalty_${C().label}_${kind}`,
            note: earned ? 'Rows without an expiry date get the default (12 months, or 18 for Premium).' : 'Redemptions are checked against each profile\'s balance, in date order.',
            validate: (row) => { const p = byNo().get(String(row.profileNumber).replace(/\.0$/, '').trim()); return p ? (row.points > 0 ? {} : { error: 'Points must be more than 0' }) : { error: `Profile ${row.profileNumber} not found` }; },
            onCommit: async (rows) => {
                const map = byNo(); const upd = {}; let added = 0, skipped = 0;
                const m = balances();
                const running = new Map();
                [...rows].sort((a, b) => byText(a.date, b.date)).forEach(row => {
                    const p = map.get(String(row.profileNumber).replace(/\.0$/, '').trim());
                    const id = push(r(`${base()}/${kind}`)).key;
                    if (earned) {
                        upd[`${base()}/earned/${id}`] = { profileId: p.id, profileNumber: String(p.profileNumber), reason: row.reason || C().reasons[0], date: row.date, points: row.points, description: row.description || '', expiryDate: row.expiryDate || expiryFor(env, p, row.date), msgSent: !!row.msgSent, ...stamp(true) };
                    } else {
                        const avail = running.has(p.id) ? running.get(p.id) : bal(m, p.id).balance;
                        if (row.points > avail) { skipped++; return; }
                        running.set(p.id, avail - row.points);
                        upd[`${base()}/redeemed/${id}`] = { profileId: p.id, profileNumber: String(p.profileNumber), option: row.option || '', date: row.date, points: row.points, description: row.description || '', redeemedBy: row.redeemedBy || actor(), ...stamp(true) };
                    }
                    added++;
                });
                await bulkUpdate(upd);
                audit(MOD, 'Import', `Imported ${C().label} ${kind}: ${added} added${skipped ? `, ${skipped} skipped (not enough points)` : ''}`);
                return { added, skipped };
            }
        });
    }
    const importEarned = () => importTxns('earned');
    const importRedeemed = () => importTxns('redeemed');

    function exportAll() {
        const m = balances(), pm = profById();
        const wb = XLSX.utils.book_new();
        const add = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: 'No data' }]), name);
        add('Profiles', D.profiles.map(p => ({ 'Profile #': p.profileNumber, 'Name (EN)': p.nameEn, 'Name (AR)': p.nameAr, Mobile: p.mobile, Email: p.email, 'Date of birth': p.dob || '', Gender: p.gender || '', Nationality: p.nationality || '', Classification: p.classification || '', Subscription: p.subscriptionType, 'Premium expiry': p.premiumExpiryDate || '', 'Joining date': p.loyaltyJoiningDate || '', Earned: bal(m, p.id).earned, Redeemed: bal(m, p.id).redeemed, Balance: bal(m, p.id).balance, Status: p.archived ? 'Archived' : 'Active' })));
        add('Points earned', D.earned.map(t => ({ 'Profile #': t.profileNumber, Name: (pm.get(t.profileId) || {}).nameEn || '', Reason: t.reason, Date: t.date, Description: t.description, Points: t.points, Expiry: t.expiryDate, 'Msg sent': t.msgSent ? 'Yes' : 'No' })));
        add('Points redeemed', D.redeemed.map(t => ({ 'Profile #': t.profileNumber, Name: (pm.get(t.profileId) || {}).nameEn || '', Option: t.option, Date: t.date, Description: t.description, Points: t.points, 'Redeemed by': t.redeemedBy })));
        add(env === 'b2c' ? 'Upcoming birthdays' : 'Upcoming anniversaries', upcomingDates().sort((a, b) => a.days - b.days).map(x => ({ 'Profile #': x.profileNumber, Name: x.name, Mobile: x.mobile, Occasion: x.type, Original: x.original, Next: x.next, 'Days left': x.days })));
        XLSX.writeFile(wb, `Loyalty_${C().label}_all_data_${todayStr()}.xlsx`);
    }

    load();
    return () => unsub && unsub();
}
