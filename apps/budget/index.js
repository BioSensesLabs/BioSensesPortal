// Budget · الميزانية
// Budget plan, sales & income, expenses (paid / unpaid, paid from which bank account or wallet), payments per source,
// fixed assets with automatic depreciation, reports and fully editable settings.
// Data: apps/budget/{ settings, accounts, costCentres, parties, sources, taxRates, currencies, assetCats,
//                     projects, expenses, income, transfers, recurring, assets (each with projectId),
//                     ledgerAccounts (manual balance-sheet accounts), journals (manual journal entries),
//                     budgets/<year>/<versionId> (with projectId), budgetActive/<year>/<projectId>,
//                     counters/<kind>/<year> }
import { ddOptions } from '../../core/dropdowns.js';
import { r, update, onValue, push, runTransaction, appPath } from '../../core/firebase.js';
import { can, tabAllowed, isSuperAdmin } from '../../core/session.js';
import { esc, todayStr, objToList, fmtMoney, byText, normName } from '../../core/util.js';
import { toast, confirmBox, formModal, tabBar, pageHeader, badge } from '../../core/ui.js';
import { audit, stamp } from '../../core/store.js';
import { DEFAULT_SETTINGS, SOURCE_KINDS, accountTools, ymOf, MONTHS, DEP_ACCOUNT, entryTotals, budgetLines, MANUAL_TYPES } from './calc.js?v=2026.12.28-5';
import { startInvSync, invCfg, methodKey, knownMethods } from './invsync.js?v=2026.12.28-5';

export const MOD = 'Budget';
export const BUDGET_TABS = [['dashboard', 'Dashboard'], ['plan', 'Budget plan'], ['income', 'Sales & income'], ['expenses', 'Expenses'], ['payments', 'Payments'], ['assets', 'Fixed assets'], ['ledger', 'Ledger · Debit / Credit'], ['reports', 'Reports'], ['settings', 'Settings']];
const VIEWS = {
    dashboard: () => import('./dashboard.js?v=2026.12.28-5'), plan: () => import('./plan.js?v=2026.12.28-5'), income: () => import('./entries.js?v=2026.12.28-5'), expenses: () => import('./entries.js?v=2026.12.28-5'),
    payments: () => import('./payments.js?v=2026.12.28-5'), assets: () => import('./assets.js?v=2026.12.28-5'), reports: () => import('./reports.js?v=2026.12.28-5'),
    ledger: () => import('./ledger.js?v=2026.12.28-5')
};

// ---------- Starter settings (created once, then fully editable) ----------
// Balance-sheet accounts for manual journal entries (capital, loans, withdrawals…); more can be added in Settings.
const LEDGER_SEED = {
    la_loan: { code: '2200', name: 'Loans', nameAr: 'القروض', type: 'liability', active: true },
    la_cap: { code: '3100', name: "Partners' capital", nameAr: 'رأس مال الشركاء', type: 'equity', active: true },
    la_draw: { code: '3200', name: 'Owner withdrawals', nameAr: 'مسحوبات الشركاء', type: 'equity', active: true }
};
const A = (id, code, name, nameAr, type, parentId = '', extra = {}) => [id, { code, name, nameAr, type, parentId, active: true, ...extra }];
export const SEED = {
    accounts: Object.fromEntries([
        A('acc_rev', '4000', 'Revenue', 'الإيرادات', 'revenue'),
        A('acc_4100', '4100', 'Lab tests — walk-in', 'فحوصات مباشرة', 'revenue', 'acc_rev'),
        A('acc_4200', '4200', 'Insurance companies', 'شركات التأمين', 'revenue', 'acc_rev'),
        A('acc_4300', '4300', 'Referral in (B2B labs)', 'تحويلات واردة', 'revenue', 'acc_rev'),
        A('acc_4400', '4400', 'Research studies', 'دراسات بحثية', 'revenue', 'acc_rev'),
        A('acc_4900', '4900', 'Other income', 'إيرادات أخرى', 'revenue', 'acc_rev'),
        A('acc_gain', '4950', 'Gain on asset disposal', 'أرباح بيع أصول', 'revenue', 'acc_rev', { system: true }),
        A('acc_exp', '5000', 'Expenses', 'المصاريف', 'expense'),
        A('acc_5100', '5100', 'Salaries & benefits', 'الرواتب والمزايا', 'expense', 'acc_exp'),
        A('acc_5200', '5200', 'Reagents & kits', 'الكواشف والمستلزمات', 'expense', 'acc_exp'),
        A('acc_5300', '5300', 'Rent & utilities', 'الإيجار والخدمات', 'expense', 'acc_exp'),
        A('acc_5400', '5400', 'Marketing', 'التسويق', 'expense', 'acc_exp'),
        A('acc_5500', '5500', 'Maintenance', 'الصيانة', 'expense', 'acc_exp'),
        A('acc_5600', '5600', 'Government fees & licences', 'رسوم حكومية وتراخيص', 'expense', 'acc_exp'),
        A('acc_5700', '5700', 'Bank charges', 'عمولات بنكية', 'expense', 'acc_exp'),
        A('acc_5800', '5800', 'Other expenses', 'مصاريف أخرى', 'expense', 'acc_exp'),
        A(DEP_ACCOUNT, '5900', 'Depreciation', 'الاستهلاك', 'expense', 'acc_exp', { system: true }),
        A('acc_loss', '5950', 'Loss on asset disposal', 'خسائر بيع أصول', 'expense', 'acc_exp', { system: true })
    ]),
    projects: { prj_bs: { name: 'BioSenses', active: true, isDefault: true, order: 1 }, prj_ax: { name: 'AXIOM', active: true, order: 2 } },
    costCentres: { cc_lab: { name: 'Lab', active: true }, cc_ho: { name: 'Head office', active: true }, cc_hv: { name: 'Home visits', active: true } },
    taxRates: { tax16: { name: 'General sales tax 16%', rate: 16 }, tax0: { name: 'Exempt 0%', rate: 0 } },
    currencies: { JOD: { code: 'JOD', rate: 1, base: true }, USD: { code: 'USD', rate: 0.709 }, EUR: { code: 'EUR', rate: 0.77 } },
    ledgerAccounts: LEDGER_SEED,
    assetCats: { ac_lab: { name: 'Lab equipment', lifeMonths: 84, method: 'straight' }, ac_it: { name: 'IT equipment', lifeMonths: 36, method: 'straight' }, ac_furn: { name: 'Furniture & fit-out', lifeMonths: 120, method: 'straight' }, ac_veh: { name: 'Vehicles', lifeMonths: 60, method: 'declining', dbRate: 30 } },
    sources: { src_cash: { name: 'Cash box', kind: 'Cash box', currency: 'JOD', openingBalance: 0, openingDate: '', active: true } }
};

export function mount(el) {
    const tabs = BUDGET_TABS.filter(([k]) => tabAllowed('budget', k));
    if (!tabs.length) { el.innerHTML = '<div class="card">Your role cannot see any Budget tab.</div>'; return; }
    const base = appPath('budget');
    const today = todayStr();
    const ctx = {
        base, today, MOD,
        canAdd: can('budget', 'add'), canEdit: can('budget', 'edit'), canDel: can('budget', 'delete'), superAdmin: isSuperAdmin(),
        D: emptyData(), CFG: { ...DEFAULT_SETTINGS }, tools: accountTools([]),
        // period shared by Dashboard, Payments and Reports
        period: { kind: 'ytd', year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) - 1 }, ccId: '', projectId: '', catId: '', listYear: today.slice(0, 4),
        planYear: Number(today.slice(0, 4))
    };
    let tab = tabs[0][0], view = null, loaded = false, seeding = false, migrating = false, ledgerSeeding = false, renderToken = 0, invStop = null;
    const $ = (s) => el.querySelector(s);

    el.innerHTML = `${pageHeader({ title: 'Budget · الميزانية', subtitle: 'Budget plan, sales, expenses, payments by source, fixed assets and depreciation, with budget vs actual and financial reports', icon: '💰' })}
        <div id="bg-tabs"></div><div id="bg-body"><div class="empty"><p>Loading…</p></div></div>`;
    const paintTabs = () => { $('#bg-tabs').innerHTML = tabBar(tabs, tab); };
    paintTabs();
    $('#bg-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab !== tab) { tab = b.dataset.tab; paintTabs(); render(); } });
    ctx.go = (t) => { if (tabs.some(x => x[0] === t)) { tab = t; paintTabs(); render(); } };

    // ---------- helpers shared by every tab ----------
    Object.assign(ctx, {
        isClosed: (date) => !!(ctx.CFG.closedUntil && date && ymOf(date) <= ctx.CFG.closedUntil),
        closedMsg: () => `This month is closed (everything up to ${monthLabel(ctx.CFG.closedUntil)} is locked). Reopen it in Settings → General first.`,
        ccName: (id) => (ctx.D.costCentres.find(c => c.id === id) || {}).name || '',
        // ---- projects (BioSenses, AXIOM, …): a level above cost centres; records without one belong to the default project
        defaultProject: () => (ctx.D.projects.find(p => p.isDefault) || ctx.D.projects[0] || { id: 'prj_bs' }).id,
        projOf: (rec) => (rec && rec.projectId) || ctx.defaultProject(),
        projName: (id) => (ctx.D.projects.find(p => p.id === id) || {}).name || (id === 'prj_bs' ? 'BioSenses' : id ? '(deleted project)' : ''),
        projOptions: (keep) => ctx.D.projects.filter(p => p.active !== false || p.id === keep).map(p => ({ value: p.id, label: p.name })),
        inProject: (rec) => !ctx.projectId || ctx.projOf(rec) === ctx.projectId,
        /** Data seen through the Project filter (sources, accounts and settings are shared). */
        /** Data seen through the Project and Category filters. */
        DP: (prj = ctx.projectId, cat = ctx.catId) => ctx.catData(!prj ? ctx.D : { ...ctx.D, expenses: ctx.D.expenses.filter(e => ctx.projOf(e) === prj), income: ctx.D.income.filter(e => ctx.projOf(e) === prj), assets: ctx.D.assets.filter(e => ctx.projOf(e) === prj), transfers: ctx.D.transfers.filter(e => ctx.projOf(e) === prj), recurring: ctx.D.recurring.filter(e => ctx.projOf(e) === prj) }, cat),
        // ---- Category filter (a revenue / expense category with its sub-categories, or a fixed-asset category 'ac:<id>'), shared by every tab
        catKind: (id = ctx.catId) => !id ? '' : String(id).startsWith('ac:') ? (ctx.D.assetCats.some(c => 'ac:' + c.id === id) ? 'asset' : '') : ((ctx.tools.byId.get(id) || {}).type || ''),
        catName: (id = ctx.catId) => { const k = ctx.catKind(id); if (!k) return ''; if (k === 'asset') return (ctx.D.assetCats.find(c => 'ac:' + c.id === id) || {}).name || ''; return ctx.tools.label(id); },
        catIds: (id = ctx.catId) => ctx.tools.descendants(id),
        /** true when the chosen category applies to records of these kinds */
        catFits: (kinds, id = ctx.catId) => !id || !ctx.catKind(id) || kinds.includes(ctx.catKind(id)),
        catActive: (kinds, id = ctx.catId) => !!id && !!ctx.catKind(id) && (!kinds || kinds.includes(ctx.catKind(id))),
        catMatchAcc: (accId, id = ctx.catId) => !ctx.catActive(null, id) || (ctx.catKind(id) !== 'asset' && ctx.catIds(id).has(accId)),
        catMatchAsset: (a, id = ctx.catId) => !ctx.catActive(null, id) || (ctx.catKind(id) === 'asset' ? 'ac:' + (a.categoryId || '') === id : [DEP_ACCOUNT, 'acc_gain', 'acc_loss'].some(k => ctx.catIds(id).has(k))),
        catMatchMove: (m, id = ctx.catId) => !ctx.catActive(null, id) || (m.catKey ? m.catKey === id : (m.kind === 'Expense' || m.kind === 'Income') && ctx.catKind(id) !== 'asset' && ctx.catIds(id).has(m.accountId)),
        catData(D, cat = ctx.catId) {
            if (!ctx.catActive(null, cat)) return D;
            return { ...D, expenses: D.expenses.filter(e => ctx.catMatchAcc(e.accountId, cat)), income: D.income.filter(e => ctx.catMatchAcc(e.accountId, cat)),
                assets: D.assets.filter(a => ctx.catMatchAsset(a, cat)), transfers: [], recurring: D.recurring.filter(e => ctx.catMatchAcc(e.accountId, cat)) };
        },
        /** Budget lines {acc:[12]} through the Category filter. */
        catLines(lines, cat = ctx.catId) {
            if (!ctx.catActive(null, cat)) return lines;
            if (ctx.catKind(cat) === 'asset') return {};
            const ids = ctx.catIds(cat);
            return Object.fromEntries(Object.entries(lines || {}).filter(([k]) => ids.has(k)));
        },
        /** Category picker: kinds = which categories this tab can filter on. */
        catSelect(kinds = ['revenue', 'expense', 'asset'], attr = 'data-pcat') {
            const cur = ctx.catFits(kinds) ? ctx.catId : '';
            const opt = (v, l) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
            const acc = (type, label) => { const xs = ctx.tools.ordered(type).filter(a => a.active !== false || a.id === cur); return xs.length ? `<optgroup label="${esc(label)}">${xs.map(a => opt(a.id, `${'\u00a0\u00a0'.repeat(a.depth)}${a.code ? a.code + ' · ' : ''}${a.name}${ctx.tools.isLeaf(a.id) ? '' : ' (all)'}`)).join('')}</optgroup>` : ''; };
            const ac = ctx.D.assetCats.slice().sort((a, b) => byText(a.name, b.name));
            return `<select ${attr} class="bg-catsel${cur ? ' on' : ''}" title="Category: filters lists, totals and charts"><option value="">All categories</option>${kinds.includes('revenue') ? acc('revenue', 'Revenue · الإيرادات') : ''}${kinds.includes('expense') ? acc('expense', 'Expenses · المصاريف') : ''}${kinds.includes('asset') && ac.length ? `<optgroup label="Fixed assets · الأصول الثابتة">${ac.map(c => opt('ac:' + c.id, c.name)).join('')}</optgroup>` : ''}</select>`;
        },
        /** Budget versions of a year for one project. */
        versionsOf: (year, prj) => Object.entries(ctx.D.budgets[year] || {}).filter(([, v]) => v && v.name && ((v.projectId || ctx.defaultProject()) === prj)).map(([id, v]) => ({ id, ...v })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
        /** The version used for budget vs actual for a project and year. */
        activeVid: (year, prj) => { const a = ctx.D.budgetActive[year]; const id = typeof a === 'string' ? (prj === ctx.defaultProject() ? a : null) : (a || {})[prj]; return id && (ctx.D.budgets[year] || {})[id] ? id : null; },
        /** Budget lines {acc:[12]} for the Project filter: one project's active budget, or all projects' active budgets added up. */
        budgetFor(year, ccId = '', prj = ctx.projectId) {
            const prjs = prj ? [prj] : ctx.D.projects.map(p => p.id);
            const out = {};
            prjs.forEach(p => { const vid = ctx.activeVid(year, p); if (!vid) return; Object.entries(ctx.catLines(budgetLines(ctx.D.budgets[year][vid], ccId))).forEach(([acc, arr]) => { const o = out[acc] = out[acc] || Array(12).fill(0); arr.forEach((v, i) => { o[i] += v; }); }); });
            return out;
        },
        srcName: (id) => { const s = ctx.D.sources.find(x => x.id === id); return s ? s.name : (id ? '(deleted source)' : ''); },
        srcOptions: (keep) => ctx.D.sources.filter(s => s.active !== false || s.id === keep).sort((a, b) => byText(a.name, b.name)).map(s => ({ value: s.id, label: `${s.name}${s.kind ? ' · ' + s.kind : ''}` })),
        ccOptions: (keep) => ctx.D.costCentres.filter(c => c.active !== false || c.id === keep).sort((a, b) => byText(a.name, b.name)).map(c => ({ value: c.id, label: c.name })),
        accOptions: (type, keep) => ctx.tools.ordered(type).filter(a => (a.active !== false || a.id === keep) && ctx.tools.isLeaf(a.id) && !(a.system && a.id !== keep))
            .map(a => ({ value: a.id, label: `${'  '.repeat(a.depth)}${a.code ? a.code + ' · ' : ''}${a.name}` })),
        taxOptions: () => ctx.D.taxRates.sort((a, b) => (b.rate || 0) - (a.rate || 0)).map(t => ({ value: t.id, label: t.name })),
        curOptions: () => ctx.D.currencies.sort((a, b) => (b.base ? 1 : 0) - (a.base ? 1 : 0) || byText(a.code, b.code)).map(c => ({ value: c.code, label: c.code })),
        curRate: (code) => { const c = ctx.D.currencies.find(x => x.code === code); return c ? Number(c.rate) || 1 : 1; },
        partyOptions: (kind) => ctx.D.parties.filter(p => p.active !== false && (!kind || p.kind === kind || p.kind === 'both')).sort((a, b) => byText(a.name, b.name)),
        money: (n) => fmtMoney(n, false), moneyC: (n) => fmtMoney(n),
        moneyH: (n, dec = 3) => `${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })} <small class="cur">${esc(ctx.CFG.baseCurrency)}</small>`,
        async nextNumber(kind, date) {
            const y = String(date || today).slice(0, 4);
            const res = await runTransaction(r(`${base}/counters/${kind}/${y}`), (n) => (Number(n) || 0) + 1);
            const n = res.snapshot.val();
            const prefix = kind === 'expense' ? (ctx.CFG.expensePrefix || 'EXP') : kind === 'journal' ? (ctx.CFG.journalPrefix || 'JV') : (ctx.CFG.incomePrefix || 'INC');
            return `${prefix}-${y}-${String(n).padStart(4, '0')}`;
        },
        async save(path, value, action, detail, entity = '') {
            await update(r('/'), { [`${base}/${path}`]: value });
            if (action) audit(MOD, action, detail, entity);
        },
        async saveMany(updates, action, detail, entity = '') {
            const u = {}; Object.entries(updates).forEach(([k, v]) => { u[`${base}/${k}`] = v; });
            await update(r('/'), u);
            if (action) audit(MOD, action, detail, entity);
        },
        newKey: (sub) => push(r(`${base}/${sub}`)).key,
        stamp
    });

    function emptyData() { return { projects: [], accounts: [], costCentres: [], parties: [], sources: [], taxRates: [], currencies: [], assetCats: [], expenses: [], income: [], transfers: [], recurring: [], assets: [], ledgerAccounts: [], journals: [], budgets: {}, budgetActive: {} }; }

    const unsub = onValue(r(base), snap => {
        const v = snap.val() || {};
        const D = emptyData();
        ['projects', 'accounts', 'costCentres', 'parties', 'sources', 'taxRates', 'assetCats', 'expenses', 'income', 'transfers', 'recurring', 'assets', 'ledgerAccounts', 'journals'].forEach(k => { D[k] = objToList(v[k]); });
        D.currencies = objToList(v.currencies).map(c => ({ ...c, code: c.code || c.id }));
        D.budgets = v.budgets || {}; D.budgetActive = v.budgetActive || {};
        ctx.D = D; ctx.CFG = { ...DEFAULT_SETTINGS, ...(v.settings || {}) };
        if (!Array.isArray(ctx.CFG.paymentMethods)) ctx.CFG.paymentMethods = Object.values(ctx.CFG.paymentMethods || {});
        ctx.tools = accountTools(D.accounts);
        D.projects.sort((a, b) => (a.order || 99) - (b.order || 99) || byText(a.name, b.name));
        if (!D.accounts.length && !seeding && (ctx.canAdd || ctx.canEdit)) { seeding = true; seedDefaults(); return; }
        if (!D.projects.length) D.projects = Object.entries(SEED.projects).map(([id, p]) => ({ id, ...p })); // until the projects are saved
        if (!(v.settings || {}).projectsReady && !migrating && (ctx.canAdd || ctx.canEdit)) { migrating = true; migrateProjects(v); }
        if (D.accounts.length && !(v.settings || {}).ledgerReady && !ledgerSeeding && (ctx.canAdd || ctx.canEdit)) { ledgerSeeding = true; seedLedger(v); }
        const first = !loaded; loaded = true;
        if (!invStop) invStop = startInvSync(ctx, () => { if (view && view.invStatus) view.invStatus(); });
        else if (ctx.invSyncKick) ctx.invSyncKick();
        if (first || !view || !view.update) render(); else { try { view.update(); } catch (e) { console.error(e); render(); } }
    }, e => { $('#bg-body').innerHTML = `<div class="card"><b>The Budget data could not load.</b><p class="muted">${esc(e.message || e)}. If this keeps happening, paste the latest database.rules.json into Firebase.</p></div>`; });

    // One time: create BioSenses and AXIOM, and put every existing record and budget under BioSenses.
    async function migrateProjects(v) {
        const u = {}, def = 'prj_bs';
        if (!v.projects) Object.entries(SEED.projects).forEach(([id, p]) => { u[`${base}/projects/${id}`] = p; });
        let n = 0;
        ['expenses', 'income', 'assets', 'transfers', 'recurring'].forEach(k => Object.entries(v[k] || {}).forEach(([id, rec]) => { if (rec && typeof rec === 'object' && !rec.projectId) { u[`${base}/${k}/${id}/projectId`] = def; n++; } }));
        let nv = 0;
        Object.entries(v.budgets || {}).forEach(([y, vs]) => Object.entries(vs || {}).forEach(([id, ver]) => { if (ver && ver.name && !ver.projectId) { u[`${base}/budgets/${y}/${id}/projectId`] = def; nv++; } }));
        Object.entries(v.budgetActive || {}).forEach(([y, a]) => { if (typeof a === 'string') u[`${base}/budgetActive/${y}`] = { [def]: a }; });
        u[`${base}/settings/projectsReady`] = true;
        try { await update(r('/'), u); audit(MOD, 'Update', `Added projects BioSenses and AXIOM; set ${n} existing records and ${nv} budget versions to BioSenses`); }
        catch (e) { console.error(e); migrating = false; toast('Could not set up the projects: ' + (e.message || e), 'err', 6000); }
    }

    // One time: the starter balance-sheet accounts for manual journal entries (only those not there yet).
    async function seedLedger(v) {
        const u = {};
        if (!v.ledgerAccounts) Object.entries(LEDGER_SEED).forEach(([id, a]) => { u[`${base}/ledgerAccounts/${id}`] = a; });
        u[`${base}/settings/ledgerReady`] = true;
        try { await update(r('/'), u); if (!v.ledgerAccounts) audit(MOD, 'Create', "Added the ledger accounts Loans, Partners' capital and Owner withdrawals"); }
        catch (e) { console.error(e); ledgerSeeding = false; }
    }

    async function seedDefaults() {
        const u = { [`${base}/settings`]: { ...DEFAULT_SETTINGS, seededAt: Date.now(), projectsReady: true, ledgerReady: true } };
        Object.entries(SEED).forEach(([k, obj]) => Object.entries(obj).forEach(([id, val]) => { u[`${base}/${k}/${id}`] = val; }));
        try { await update(r('/'), u); audit(MOD, 'Create', 'Created the starter chart of accounts, cost centres, tax rates, currencies and asset categories'); }
        catch (e) { console.error(e); seeding = false; toast('Could not create the starter settings: ' + (e.message || e), 'err', 6000); }
    }

    async function render() {
        const token = ++renderToken;
        const body = $('#bg-body');
        if (view && view.destroy) view.destroy();
        view = null;
        if (tab === 'settings') { view = renderSettings(ctx, body); return; }
        try {
            const m = await VIEWS[tab]();
            if (token !== renderToken) return;
            view = m.render(ctx, body, tab) || null;
        } catch (e) {
            console.error(e);
            body.innerHTML = `<div class="card"><b>This tab could not load.</b><p class="muted">${esc(e.message || e)}</p></div>`;
        }
    }

    return () => { unsub && unsub(); invStop && invStop(); if (view && view.destroy) view.destroy(); };
}

export const monthLabel = (ym) => ym ? `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : '';
const IN_LABEL = { Paid: 'Received', Unpaid: 'Not received', 'Partially paid': 'Partly received', Overpaid: 'Over-received' };
export const statusText = (status, isExp = true) => isExp ? status : (IN_LABEL[status] || status);
export const statusBadge = (status, overdue, isExp = true) => badge(statusText(status, isExp), { Paid: 'green', Unpaid: 'red', 'Partially paid': 'amber', Overpaid: 'blue' }[status] || 'gray') + (overdue ? ' ' + badge('Overdue', 'solid-red') : '');
export const amt = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
export const amt0 = (n) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });

/** Period picker shared by Dashboard, Payments and Reports. kinds: month, quarter, ytd, year. */
export function periodBar(ctx, { cc = true, kinds = ['month', 'quarter', 'ytd', 'year'], extra = '', cat = ['revenue', 'expense', 'asset'] } = {}) {
    const p = ctx.period;
    const years = new Set([Number(ctx.today.slice(0, 4)), ...ctx.D.expenses.map(e => Number(String(e.date).slice(0, 4))), ...ctx.D.income.map(e => Number(String(e.date).slice(0, 4))), ...Object.keys(ctx.D.budgets).map(Number)]);
    const ys = [...years].filter(Boolean).sort((a, b) => b - a);
    const KL = { month: 'Month', quarter: 'Quarter', ytd: 'Year to date', year: 'Full year' };
    return `<div class="card bg-fbar">
        <span class="muted small b">Period</span>
        <div class="bg-chips">${kinds.map(k => `<button class="bg-chip ${p.kind === k ? 'on' : ''}" data-pk="${k}">${KL[k]}</button>`).join('')}</div>
        <select data-py>${ys.map(y => `<option ${y === p.year ? 'selected' : ''}>${y}</option>`).join('')}</select>
        ${p.kind === 'month' || p.kind === 'quarter' ? `<select data-pm>${(p.kind === 'month' ? MONTHS.map((m, i) => [i, m]) : [[0, 'Q1 (Jan–Mar)'], [3, 'Q2 (Apr–Jun)'], [6, 'Q3 (Jul–Sep)'], [9, 'Q4 (Oct–Dec)']]).map(([i, l]) => `<option value="${i}" ${(p.kind === 'month' ? p.month === i : Math.floor(p.month / 3) * 3 === i) ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
        <select data-pprj><option value="">All projects</option>${ctx.projOptions(ctx.projectId).map(o => `<option value="${esc(o.value)}" ${o.value === ctx.projectId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
        ${cat ? ctx.catSelect(cat) : ''}
        ${cc ? `<select data-pcc><option value="">All cost centres</option>${ctx.ccOptions(ctx.ccId).map(o => `<option value="${esc(o.value)}" ${o.value === ctx.ccId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>` : ''}
        ${extra}
    </div>`;
}
export function wirePeriod(ctx, root, onChange) {
    root.querySelectorAll('[data-pk]').forEach(b => b.addEventListener('click', () => { ctx.period.kind = b.dataset.pk; onChange(); }));
    const y = root.querySelector('[data-py]'); if (y) y.addEventListener('change', () => { ctx.period.year = Number(y.value); onChange(); });
    const m = root.querySelector('[data-pm]'); if (m) m.addEventListener('change', () => { ctx.period.month = Number(m.value); onChange(); });
    const c = root.querySelector('[data-pcc]'); if (c) c.addEventListener('change', () => { ctx.ccId = c.value; onChange(); });
    const pj = root.querySelector('[data-pprj]'); if (pj) pj.addEventListener('change', () => { ctx.projectId = pj.value; onChange(); });
    wireCat(ctx, root, onChange);
}
export function wireCat(ctx, root, onChange) {
    root.querySelectorAll('[data-pcat]').forEach(c => c.addEventListener('change', () => { ctx.catId = c.value; onChange(); }));
    root.querySelectorAll('[data-catclear]').forEach(b => b.addEventListener('click', () => { ctx.catId = ''; onChange(); }));
    root.querySelectorAll('[data-lyear]').forEach(s => s.addEventListener('change', () => { ctx.listYear = s.value; onChange(); }));
}
/** Category bar for the lists (Sales & income, Expenses, Fixed assets). */
export function catBar(ctx, kinds, what, years = null) {
    const other = ctx.catId && !ctx.catFits(kinds);
    const yr = years ? `<span class="muted small b">Year</span><select data-lyear class="${ctx.listYear ? 'bg-catsel on' : ''}">${[...new Set([String(Number(ctx.today.slice(0, 4))), ...years.map(String), ...(ctx.listYear ? [ctx.listYear] : [])])].filter(y => /^\d{4}$/.test(y)).sort().reverse()
        .map(y => `<option value="${y}" ${y === ctx.listYear ? 'selected' : ''}>${y}</option>`).join('')}<option value="" ${!ctx.listYear ? 'selected' : ''}>All years</option></select>` : '';
    return `<div class="card bg-fbar bg-catbar">${yr}<span class="muted small b">Category</span>${ctx.catSelect(kinds)}
        ${ctx.catActive(kinds) ? `<button class="btn btn-link btn-sm" data-catclear>✕ Clear</button><span class="muted small">Showing ${esc(what)} in <b>${esc(ctx.catName())}</b>${ctx.catKind() !== 'asset' && !ctx.tools.isLeaf(ctx.catId) ? ' and its sub-categories' : ''} — the list, totals and cards follow it.</span>` : ''}
        ${other ? `<span class="muted small">The category chosen on another tab (${esc(ctx.catName())}) does not apply here, so all ${esc(what)} are shown.</span>` : ''}</div>`;
}
export function periodText(ctx) {
    const p = ctx.period;
    if (p.kind === 'month') return `${MONTHS[p.month]} ${p.year}`;
    if (p.kind === 'quarter') return `Q${Math.floor(p.month / 3) + 1} ${p.year}`;
    if (p.kind === 'ytd') { const ty = Number(ctx.today.slice(0, 4)); return p.year === ty ? `Jan – ${MONTHS[Number(ctx.today.slice(5, 7)) - 1]} ${p.year} (year to date)` : `${p.year} (year to date)`; }
    return `Full year ${p.year}`;
}
/** First and last date of the selected period (for lists by date). */
export function periodDates(ctx, months) {
    const y = ctx.period.year, [a, b] = months;
    if (b < a) return ['9999-12-31', '9999-12-31'];
    const last = new Date(y, b + 1, 0).getDate();
    return [`${y}-${String(a + 1).padStart(2, '0')}-01`, `${y}-${String(b + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}`];
}

// =====================================================================================
// Settings: chart of accounts, cost centres, customers & vendors, payment sources,
// tax rates, currencies, asset categories, general rules.
// =====================================================================================
function renderSettings(ctx, body) {
    const ed = ctx.canEdit || ctx.canAdd;
    const draw = () => {
        const { D, CFG, tools } = ctx;
        const accRows = tools.ordered().map(a => `<tr class="${a.depth ? '' : 'bg-acc-top'}">
            <td class="muted">${esc(a.code || '')}</td>
            <td style="padding-left:${10 + a.depth * 18}px">${a.depth ? '↳ ' : ''}<b>${esc(a.name)}</b>${a.nameAr ? ` · <span dir="rtl">${esc(a.nameAr)}</span>` : ''}${a.system ? ' ' + badge('system', 'violet') : ''}${a.active === false ? ' ' + badge('inactive', 'gray') : ''}</td>
            <td>${a.type === 'revenue' ? badge('Revenue', 'green') : badge('Expense', 'amber')}</td>
            <td class="col-actions">${ed ? `<button class="icon-btn" data-acc-edit="${esc(a.id)}" title="Edit">✎</button>${!a.system ? `<button class="icon-btn" data-acc-sub="${esc(a.id)}" title="Add a sub-account">＋</button>` : ''}${ctx.canDel && !a.system ? `<button class="icon-btn danger" data-acc-del="${esc(a.id)}" title="Delete">🗑</button>` : ''}` : ''}</td></tr>`).join('');
        const simple = (title, sub, key, rows, cols, addLabel) => `<div class="card bg-set">
            <div class="card-head"><div><h3>${title}</h3><p class="muted small">${sub}</p></div>${ed ? `<button class="btn btn-soft btn-sm" data-add="${key}">+ ${addLabel}</button>` : ''}</div>
            <div class="dt-scroll"><table class="table"><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}<th class="col-actions"></th></tr></thead><tbody>${rows || `<tr><td colspan="${cols.length + 1}" class="empty-row">Nothing yet.</td></tr>`}</tbody></table></div></div>`;
        const act = (key, id, del = true) => `<td class="col-actions">${ed ? `<button class="icon-btn" data-edit="${key}" data-id="${esc(id)}" title="Edit">✎</button>` : ''}${ctx.canDel && del ? `<button class="icon-btn danger" data-del="${key}" data-id="${esc(id)}" title="Delete">🗑</button>` : ''}</td>`;
        const srcUse = (id) => movesCount(ctx, id);
        body.innerHTML = `
            ${!ed ? '<div class="notice notice-info">You can view the settings. Ask the Super Admin for edit access to change them.</div>' : ''}
            <div class="bg-set-grid">
            <div class="card bg-set bg-wide">
                <div class="card-head"><div><h3>Payment sources · مصادر الدفع</h3><p class="muted small">Bank accounts, personal wallets, cash boxes and cards. Every payment and receipt says which one it came from, and the Payments tab shows the balance of each.</p></div>${ed ? '<button class="btn btn-primary btn-sm" data-add="sources">+ Payment source</button>' : ''}</div>
                <div class="dt-scroll"><table class="table"><thead><tr><th>Name</th><th>Type</th><th>Holder / bank</th><th>Account no. / IBAN</th><th>Currency</th><th class="num">Opening balance</th><th>Status</th><th class="col-actions"></th></tr></thead><tbody>
                ${D.sources.sort((a, b) => byText(a.name, b.name)).map(s => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.kind || '')}</td><td>${esc([s.holder, s.bank].filter(Boolean).join(' · '))}</td><td class="muted">${esc(s.accountNo || '')}</td><td>${esc(s.currency || 'JOD')}</td><td class="num">${amt(s.openingBalance)}${s.openingDate ? `<div class="muted small">on ${esc(s.openingDate)}</div>` : ''}</td><td>${s.active === false ? badge('Inactive', 'gray') : badge('Active', 'green')}</td>${act('sources', s.id, !srcUse(s.id))}</tr>`).join('') || '<tr><td colspan="8" class="empty-row">No payment sources yet. Add your bank accounts and wallets.</td></tr>'}
                </tbody></table></div>
            </div>
            <div class="card bg-set bg-wide">
                <div class="card-head"><div><h3>Chart of accounts · دليل الحسابات</h3><p class="muted small">Your own revenue and expense categories with sub-categories, in English and Arabic. Entries go to the lowest level; reports add sub-accounts into their parent.</p></div>${ed ? '<button class="btn btn-primary btn-sm" data-acc-add>+ Account</button>' : ''}</div>
                <div class="dt-scroll"><table class="table"><thead><tr><th style="width:70px">Code</th><th>Account</th><th style="width:110px">Type</th><th class="col-actions"></th></tr></thead><tbody>${accRows}</tbody></table></div>
            </div>
            ${simple('Projects', 'The top level: every entry, asset, transfer and budget belongs to one project. Cost centres sit under projects.', 'projects',
                D.projects.map(p => `<tr><td><b>${esc(p.name)}</b>${p.isDefault ? ' ' + badge('default', 'blue') : ''}</td><td class="num">${projectUse(ctx, p.id)}</td><td>${p.active === false ? badge('Inactive', 'gray') : badge('Active', 'green')}</td>${act('projects', p.id, !projectUse(ctx, p.id) && !p.isDefault)}</tr>`).join(''), ['Project', 'Records', 'Status'], 'Project')}
            ${simple('Cost centres', 'Track budget and actuals separately inside a project (e.g. Lab, Head office, Home visits).', 'costCentres',
                D.costCentres.sort((a, b) => byText(a.name, b.name)).map(c => `<tr><td><b>${esc(c.name)}</b>${c.notes ? `<div class="muted small">${esc(c.notes)}</div>` : ''}</td><td>${c.active === false ? badge('Inactive', 'gray') : badge('Active', 'green')}</td>${act('costCentres', c.id)}</tr>`).join(''), ['Name', 'Status'], 'Cost centre')}
            ${simple('Customers & vendors', 'Insurance companies, B2B labs, sponsors and suppliers. Lab Inventory suppliers are also offered as vendors.', 'parties',
                D.parties.sort((a, b) => byText(a.name, b.name)).map(p => `<tr><td><b>${esc(p.name)}</b>${p.phone ? `<div class="muted small">${esc(p.phone)}</div>` : ''}</td><td>${esc({ customer: 'Customer / payer', vendor: 'Vendor', both: 'Both' }[p.kind] || '')}</td><td class="num">${p.termsDays ? esc(p.termsDays) + ' days' : ''}</td>${act('parties', p.id)}</tr>`).join(''), ['Name', 'Type', 'Payment terms'], 'Customer / vendor')}
            ${simple('Tax rates', 'Applied to new entries; each entry keeps the rate it was saved with.', 'taxRates',
                D.taxRates.map(t => `<tr><td><b>${esc(t.name)}</b></td><td class="num">${esc(t.rate)}%</td>${act('taxRates', t.id)}</tr>`).join(''), ['Name', 'Rate'], 'Tax rate')}
            ${simple('Currencies', `Amounts are converted to ${esc(CFG.baseCurrency)} with the rate saved on each entry.`, 'currencies',
                D.currencies.map(c => `<tr><td><b>${esc(c.code)}</b>${c.base ? ' ' + badge('base', 'blue') : ''}</td><td class="num">${c.base ? '1' : `1 ${esc(c.code)} = ${esc(c.rate)} ${esc(CFG.baseCurrency)}`}</td>${act('currencies', c.id, !c.base)}</tr>`).join(''), ['Currency', 'Rate'], 'Currency')}
            ${simple('Asset categories', 'Default useful life and method for new fixed assets.', 'assetCats',
                D.assetCats.sort((a, b) => byText(a.name, b.name)).map(c => `<tr><td><b>${esc(c.name)}</b></td><td>${esc(Math.round((c.lifeMonths || 0) / 12 * 10) / 10)} years</td><td>${c.method === 'declining' ? `Declining ${esc(c.dbRate || '')}%` : 'Straight line'}</td>${act('assetCats', c.id)}</tr>`).join(''), ['Category', 'Useful life', 'Method'], 'Asset category')}
            ${simple('Ledger accounts · حسابات الأستاذ', 'Balance-sheet accounts for manual journal entries: capital, loans, withdrawals, deposits… Banks, receivables, payables, fixed assets and depreciation accounts are made automatically.', 'ledgerAccounts',
                D.ledgerAccounts.slice().sort((a, b) => String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true })).map(a => `<tr><td class="muted">${esc(a.code || '')}</td><td><b>${esc(a.name)}</b>${a.nameAr ? ` · <span dir="rtl">${esc(a.nameAr)}</span>` : ''}${a.active === false ? ' ' + badge('Inactive', 'gray') : ''}</td><td>${badge({ asset: 'Asset', liability: 'Liability', equity: 'Equity' }[a.type] || a.type, { asset: 'blue', liability: 'amber', equity: 'violet' }[a.type] || 'gray')}</td>${act('ledgerAccounts', a.id)}</tr>`).join(''), ['Code', 'Account', 'Type'], 'Ledger account')}
            ${invCard(ctx, ed)}
            <div class="card bg-set">
                <div class="card-head"><div><h3>General</h3><p class="muted small">Rules for the whole module.</p></div>${ed ? '<button class="btn btn-soft btn-sm" data-general>Edit</button>' : ''}</div>
                <table class="table kv-table"><tbody>
                    <tr><td>Base currency</td><td><b>${esc(CFG.baseCurrency)}</b> (3 decimals)</td></tr>
                    <tr><td>Fiscal year</td><td>January – December</td></tr>
                    <tr><td>Expenses count in budget and reports</td><td>${CFG.expenseBasis === 'net' ? 'Net amount (tax is recovered)' : 'Total including tax'}</td></tr>
                    <tr><td>Payment methods</td><td>${esc(CFG.paymentMethods.join(', '))}</td></tr>
                    <tr><td>Closed periods</td><td>${CFG.closedUntil ? `Up to and including <b>${esc(monthLabel(CFG.closedUntil))}</b> 🔒` : 'None (every month is open)'}</td></tr>
                    <tr><td>Numbering</td><td>${esc(CFG.expensePrefix)}-YYYY-#### · ${esc(CFG.incomePrefix)}-YYYY-#### · ${esc(CFG.journalPrefix || 'JV')}-YYYY-#### (journal entries)</td></tr>
                    <tr><td>Over-budget alert</td><td>When a category is more than ${esc(CFG.overBudgetAlert)}% over its budget</td></tr>
                </tbody></table>
            </div>
            </div>`;
    };
    const onClick = async (e) => {
        const t = e.target.closest('button'); if (!t) return;
        if (t.matches('[data-acc-add]')) return editAccount(ctx, null, '');
        if (t.dataset.accSub) return editAccount(ctx, null, t.dataset.accSub);
        if (t.dataset.accEdit) return editAccount(ctx, ctx.tools.byId.get(t.dataset.accEdit));
        if (t.dataset.accDel) return deleteAccount(ctx, ctx.tools.byId.get(t.dataset.accDel));
        if (t.dataset.add) return editLookup(ctx, t.dataset.add, null);
        if (t.dataset.edit) return editLookup(ctx, t.dataset.edit, ctx.D[t.dataset.edit].find(x => x.id === t.dataset.id));
        if (t.dataset.del) return deleteLookup(ctx, t.dataset.del, ctx.D[t.dataset.del].find(x => x.id === t.dataset.id));
        if (t.matches('[data-general]')) return editGeneral(ctx);
        if (t.matches('[data-invlink]')) return editInvLink(ctx);
    };
    body.addEventListener('click', onClick);
    draw();
    return { update: draw, invStatus: draw, destroy: () => body.removeEventListener('click', onClick) };
}

const projectUse = (ctx, id) => ['expenses', 'income', 'assets', 'transfers', 'recurring'].reduce((n, k) => n + ctx.D[k].filter(x => ctx.projOf(x) === id).length, 0)
    + Object.values(ctx.D.budgets).reduce((n, vs) => n + Object.values(vs || {}).filter(v => v && v.name && (v.projectId || ctx.defaultProject()) === id).length, 0);
const movesCount = (ctx, srcId) => ctx.D.expenses.filter(e => (e.payments ? Object.values(e.payments) : []).some(p => p && p.sourceId === srcId)).length
    + ctx.D.income.filter(e => (e.payments ? Object.values(e.payments) : []).some(p => p && p.sourceId === srcId)).length
    + ctx.D.transfers.filter(t => t.fromId === srcId || t.toId === srcId).length + ctx.D.assets.filter(a => a.paidFromId === srcId || a.disposalSourceId === srcId).length;

function accountUse(ctx, id) {
    const ids = ctx.tools.descendants(id);
    const entries = ctx.D.expenses.filter(e => ids.has(e.accountId)).length + ctx.D.income.filter(e => ids.has(e.accountId)).length + ctx.D.recurring.filter(x => ids.has(x.accountId)).length;
    const budget = Object.values(ctx.D.budgets).some(vs => Object.values(vs || {}).some(v => v && v.lines && [...ids].some(i => v.lines[i])));
    return { entries, budget, children: ids.size - 1 };
}

function editAccount(ctx, acc, parentId = '') {
    const parent = parentId ? ctx.tools.byId.get(parentId) : null;
    const v = acc ? { ...acc } : { type: parent ? parent.type : 'expense', parentId, active: true };
    const parents = ctx.tools.ordered().filter(a => !a.system && (!acc || !ctx.tools.descendants(acc.id).has(a.id)));
    formModal({
        title: acc ? `Edit account · ${acc.name}` : 'New account', size: 'md', values: { ...v, active: v.active !== false },
        fields: [
            { key: 'code', label: 'Code', placeholder: 'e.g. 5210', span: 1 },
            { key: 'name', label: 'Name (English)', required: true, span: 2 },
            { key: 'nameAr', label: 'Name (Arabic)', dir: 'rtl', span: 3 },
            { key: 'type', label: 'Type', type: 'select', required: true, options: [{ value: 'revenue', label: 'Revenue' }, { value: 'expense', label: 'Expense' }], readonly: !!(acc && acc.system), span: 1 },
            { key: 'parentId', label: 'Under (parent account)', type: 'select', placeholder: '— Top level —', options: parents.map(a => ({ value: a.id, label: `${'  '.repeat(a.depth)}${a.code ? a.code + ' · ' : ''}${a.name}` })), readonly: !!(acc && acc.system), span: 2 },
            { key: 'active', label: 'Active (offered in new entries)', type: 'checkbox', span: 3 }
        ],
        onSave: async (d) => {
            if (d.parentId) { const p = ctx.tools.byId.get(d.parentId); if (p && p.type !== d.type) return `The parent "${p.name}" is a ${p.type} account. A sub-account must have the same type.`; }
            if (d.code && ctx.D.accounts.some(a => a.code === d.code && (!acc || a.id !== acc.id))) return `Code ${d.code} is already used.`;
            const id = acc ? acc.id : ctx.newKey('accounts');
            const rec = { ...(acc || {}), code: d.code, name: d.name, nameAr: d.nameAr, type: acc && acc.system ? acc.type : d.type, parentId: acc && acc.system ? acc.parentId : (d.parentId || ''), active: d.active };
            delete rec.id; delete rec.depth;
            await ctx.save(`accounts/${id}`, rec, acc ? 'Update' : 'Create', `${acc ? 'Updated' : 'Added'} account ${d.code ? d.code + ' ' : ''}${d.name}`, d.name);
            toast('Account saved.');
        }
    });
}
async function deleteAccount(ctx, acc) {
    if (!acc) return;
    const u = accountUse(ctx, acc.id);
    if (u.children) return toast(`"${acc.name}" has ${u.children} sub-account(s). Move or delete them first.`, 'warn', 5000);
    if (u.entries || u.budget) return toast(`"${acc.name}" is used by ${u.entries ? u.entries + ' entries' : ''}${u.entries && u.budget ? ' and ' : ''}${u.budget ? 'a budget plan' : ''}. Make it inactive instead.`, 'warn', 6000);
    if (!await confirmBox(`Delete the account "${acc.name}"?`)) return;
    await ctx.save(`accounts/${acc.id}`, null, 'Delete', `Deleted account ${acc.code || ''} ${acc.name}`, acc.name);
}

const LOOKUPS = {
    sources: { label: 'payment source', fields: (ctx, rec) => [
        { key: 'name', label: 'Name', required: true, placeholder: 'e.g. Arab Bank – current, Dr. Ahmad wallet', span: 2 },
        { key: 'kind', label: 'Type', type: 'select', required: true, options: () => ddOptions('bud_sourceKind', rec && rec.kind), span: 1 },
        { key: 'holder', label: 'Holder / owner', placeholder: 'Company or person', span: 1 },
        { key: 'bank', label: 'Bank / provider', span: 1 },
        { key: 'accountNo', label: 'Account no. / IBAN / wallet no.', span: 1 },
        { key: 'currency', label: 'Currency', type: 'select', options: ctx.curOptions(), default: 'JOD', span: 1 },
        { key: 'openingBalance', label: 'Opening balance', type: 'money', default: 0, span: 1 },
        { key: 'openingDate', label: 'Opening balance date', type: 'date', span: 1 },
        { key: 'notes', label: 'Notes', type: 'textarea', rows: 2, span: 3 },
        { key: 'active', label: 'Active (offered when paying)', type: 'checkbox', default: true, span: 3 }
    ] },
    projects: { label: 'project', fields: () => [{ key: 'name', label: 'Name', required: true, span: 2 }, { key: 'order', label: 'Order', type: 'number', min: 1, span: 1 }, { key: 'notes', label: 'Notes', span: 3 }, { key: 'isDefault', label: 'Default for new entries', type: 'checkbox', span: 3 }, { key: 'active', label: 'Active (offered in new entries)', type: 'checkbox', default: true, span: 3 }] },
    costCentres: { label: 'cost centre', fields: () => [{ key: 'name', label: 'Name', required: true, span: 3 }, { key: 'notes', label: 'Notes', span: 3 }, { key: 'active', label: 'Active', type: 'checkbox', default: true, span: 3 }] },
    parties: { label: 'customer / vendor', fields: () => [
        { key: 'name', label: 'Name', required: true, span: 2 },
        { key: 'kind', label: 'Type', type: 'select', required: true, options: [{ value: 'customer', label: 'Customer / payer' }, { value: 'vendor', label: 'Vendor' }, { value: 'both', label: 'Both' }], span: 1 },
        { key: 'phone', label: 'Phone', span: 1 }, { key: 'email', label: 'Email', span: 1 },
        { key: 'termsDays', label: 'Payment terms (days)', type: 'number', min: 0, span: 1, help: 'Due date = entry date + these days' },
        { key: 'notes', label: 'Notes', type: 'textarea', rows: 2, span: 3 }, { key: 'active', label: 'Active', type: 'checkbox', default: true, span: 3 }
    ] },
    taxRates: { label: 'tax rate', fields: () => [{ key: 'name', label: 'Name', required: true, span: 2 }, { key: 'rate', label: 'Rate %', type: 'number', min: 0, max: 100, required: true, span: 1 }] },
    currencies: { label: 'currency', fields: (ctx, rec) => [
        { key: 'code', label: 'Code', required: true, placeholder: 'e.g. USD', readonly: !!rec, span: 1 },
        { key: 'rate', label: `Rate (1 unit = ? ${ctx.CFG.baseCurrency})`, type: 'number', step: '0.0001', min: 0, required: true, span: 2, help: 'Used as the default for new entries; each entry can change it.' }
    ] },
    ledgerAccounts: { label: 'ledger account', fields: () => [
        { key: 'code', label: 'Code', required: true, placeholder: 'e.g. 3100', span: 1 },
        { key: 'name', label: 'Name (English)', required: true, span: 2 },
        { key: 'nameAr', label: 'Name (Arabic)', dir: 'rtl', span: 2 },
        { key: 'type', label: 'Type', type: 'select', required: true, options: MANUAL_TYPES, span: 1 },
        { key: 'active', label: 'Active (offered in new journal entries)', type: 'checkbox', default: true, span: 3 }
    ] },
    assetCats: { label: 'asset category', fields: () => [
        { key: 'name', label: 'Name', required: true, span: 3 },
        { key: 'lifeYears', label: 'Useful life (years)', type: 'number', step: '0.5', min: 0.5, required: true, span: 1 },
        { key: 'method', label: 'Method', type: 'select', required: true, options: [{ value: 'straight', label: 'Straight line' }, { value: 'declining', label: 'Declining balance' }], span: 1 },
        { key: 'dbRate', label: 'Declining rate % per year', type: 'number', min: 0, max: 100, span: 1 }
    ] }
};
function editLookup(ctx, key, rec) {
    const L = LOOKUPS[key]; if (!L) return;
    const values = rec ? { ...rec, lifeYears: rec.lifeMonths ? rec.lifeMonths / 12 : '', active: rec.active !== false } : { active: true };
    formModal({
        title: rec ? `Edit ${L.label}` : `New ${L.label}`, size: key === 'sources' || key === 'parties' ? 'md' : 'sm', values, fields: L.fields(ctx, rec),
        onSave: async (d) => {
            const list = ctx.D[key];
            const nameKey = key === 'currencies' ? 'code' : 'name';
            if (key === 'currencies') d.code = String(d.code || rec.code).toUpperCase().trim();
            if (list.some(x => normName(x[nameKey]) === normName(d[nameKey]) && (!rec || x.id !== rec.id))) return `"${d[nameKey]}" already exists.`;
            if (key === 'assetCats') { d.lifeMonths = Math.round(Number(d.lifeYears) * 12); delete d.lifeYears; if (d.method === 'declining' && !(d.dbRate > 0)) return 'Enter the declining rate.'; }
            if (key === 'currencies' && !(d.rate > 0)) return 'The rate must be more than 0.';
            if (key === 'ledgerAccounts') { d.code = String(d.code || '').trim(); if (list.some(x => String(x.code) === d.code && (!rec || x.id !== rec.id)) || ctx.D.accounts.some(a => String(a.code) === d.code) || /^(1[1-5]\d\d|1199|1200|1300|2100|2300|3000|3900)$/.test(d.code)) return `Code ${d.code} is already used. Codes 1100–1599, 2100, 2300, 3000 and 3900 are kept for the automatic accounts.`; }
            if (key === 'projects' && rec && rec.isDefault && !d.isDefault) return 'Choose another project as the default instead (open it and tick "Default").';
            if (key === 'projects' && d.isDefault && d.active === false) return 'The default project must be active.';
            const id = rec ? rec.id : (key === 'currencies' ? d.code : ctx.newKey(key));
            const out = { ...(rec || {}), ...d }; delete out.id;
            Object.keys(out).forEach(k => { if (out[k] === null || out[k] === undefined) out[k] = ''; });
            if (key === 'projects' && d.isDefault) {
                const u = { [`projects/${id}`]: out };
                ctx.D.projects.filter(p => p.id !== id && p.isDefault).forEach(p => { u[`projects/${p.id}/isDefault`] = false; });
                // records saved before projects existed belong to the old default: pin them first
                await ctx.saveMany(u, rec ? 'Update' : 'Create', `${rec ? 'Updated' : 'Added'} project ${d.name} (default)`, d.name);
            } else await ctx.save(`${key}/${id}`, out, rec ? 'Update' : 'Create', `${rec ? 'Updated' : 'Added'} ${L.label} ${d[nameKey]}`, d[nameKey]);
            toast(`${L.label[0].toUpperCase() + L.label.slice(1)} saved.`);
        }
    });
}
async function deleteLookup(ctx, key, rec) {
    if (!rec) return;
    const L = LOOKUPS[key];
    let used = 0;
    if (key === 'sources') used = movesCount(ctx, rec.id);
    if (key === 'costCentres') used = ctx.D.expenses.filter(e => e.costCentreId === rec.id).length + ctx.D.income.filter(e => e.costCentreId === rec.id).length + ctx.D.assets.filter(a => a.costCentreId === rec.id).length;
    if (key === 'parties') used = ctx.D.expenses.filter(e => e.vendorId === rec.id).length + ctx.D.income.filter(e => e.customerId === rec.id).length;
    if (key === 'assetCats') used = ctx.D.assets.filter(a => a.categoryId === rec.id).length;
    if (key === 'projects') { if (rec.isDefault) return toast('The default project cannot be deleted.', 'warn'); used = projectUse(ctx, rec.id); }
    if (key === 'taxRates') used = 0; // entries keep their own rate
    if (key === 'ledgerAccounts') used = ctx.D.journals.filter(j => Object.values(j.lines || {}).some(l => l && l.acc === 'M:' + rec.id)).length;
    if (used) return toast(`"${rec.name || rec.code}" is used by ${used} record(s). Make it inactive or change those first.`, 'warn', 6000);
    if (!await confirmBox(`Delete the ${L.label} "${rec.name || rec.code}"?`)) return;
    await ctx.save(`${key}/${rec.id}`, null, 'Delete', `Deleted ${L.label} ${rec.name || rec.code}`, rec.name || rec.code);
}
function editGeneral(ctx) {
    const C = ctx.CFG;
    const months = [];
    for (let y = Number(ctx.today.slice(0, 4)); y >= Number(ctx.today.slice(0, 4)) - 3; y--) for (let m = 12; m >= 1; m--) { const ym = `${y}-${String(m).padStart(2, '0')}`; if (ym <= ctx.today.slice(0, 7)) months.push({ value: ym, label: monthLabel(ym) }); }
    formModal({
        title: 'General settings', size: 'md',
        values: { ...C, paymentMethods: C.paymentMethods.join(', ') },
        fields: [
            { key: 'expenseBasis', label: 'Expenses count in budget and reports', type: 'select', required: true, span: 3, options: [{ value: 'total', label: 'Total including tax (tax is a cost, not recovered)' }, { value: 'net', label: 'Net amount without tax (tax is recovered)' }] },
            { key: 'paymentMethods', label: 'Payment methods (comma separated)', required: true, span: 3 },
            { key: 'closedUntil', label: 'Closed up to and including', type: 'select', placeholder: 'Nothing closed', options: months, span: 2, help: 'Entries dated in a closed month cannot be added, changed or deleted.' },
            { key: 'overBudgetAlert', label: 'Over-budget alert at %', type: 'number', min: 0, span: 1 },
            { key: 'expensePrefix', label: 'Expense number prefix', required: true, span: 1 },
            { key: 'incomePrefix', label: 'Income number prefix', required: true, span: 1 }
        ],
        onSave: async (d) => {
            if (!ctx.superAdmin && d.closedUntil !== (C.closedUntil || '')) return 'Only the Super Admin can close or reopen months.';
            const out = { ...C, ...d, paymentMethods: d.paymentMethods.split(',').map(s => s.trim()).filter(Boolean), overBudgetAlert: Number(d.overBudgetAlert) || 0 };
            await ctx.save('settings', out, 'Update', `Updated Budget settings${d.closedUntil !== (C.closedUntil || '') ? ` (closed up to ${d.closedUntil || 'nothing'})` : ''}`);
            toast('Settings saved.');
        }
    });
}

/** Used by the entries screen: what is left of the budget for an account in a month. */
export function budgetLeft(ctx, accountId, date, excludeId, projectId) {
    const y = Number(String(date).slice(0, 4)), m = Number(String(date).slice(5, 7)) - 1;
    const prj = projectId || ctx.defaultProject();
    const vid = ctx.activeVid(y, prj); const ver = vid && ctx.D.budgets[y] && ctx.D.budgets[y][vid];
    if (!ver || !ver.lines || !ver.lines[accountId]) return null;
    const planned = Object.values(ver.lines[accountId]).reduce((s, arr) => s + (Number((Array.isArray(arr) ? arr : Object.values(arr || {}))[m]) || 0), 0);
    const spent = ctx.D.expenses.filter(e => e.id !== excludeId && ctx.projOf(e) === prj && e.accountId === accountId && String(e.date).slice(0, 7) === String(date).slice(0, 7))
        .reduce((s, e) => s + (ctx.CFG.expenseBasis === 'net' ? entryTotals(e).netBase : entryTotals(e).totalBase), 0);
    return { planned, spent, left: planned - spent };
}

// ---------- Lab Inventory link ----------
export function invStatusText(ctx) {
    const st = ctx.invStatus || {}, c = invCfg(ctx);
    if (!c.on || st.state === 'off') return 'Off';
    if (st.state === 'no-access') return 'Cannot read Lab Inventory (this role needs Lab Inventory view access)';
    if (st.state === 'no-permission') return 'Runs when someone who can add Budget entries opens Budget';
    if (st.state === 'error') return `Last check failed: ${st.error}`;
    if (st.state === 'ok') return `On · checked ${new Date(st.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}${st.added || st.updated ? ` · ${st.added} added, ${st.updated} updated while open` : ' · everything is up to date'}`;
    return 'On · checking…';
}
function invCard(ctx, ed) {
    const c = invCfg(ctx);
    const methods = ctx.invMethods || knownMethods(ctx, []);
    return `<div class="card bg-set">
        <div class="card-head"><div><h3>Lab Inventory link</h3><p class="muted small">Supplier invoices in Lab Inventory become expenses here automatically and stay in step (amount, due date, payments). Lab Inventory is only read.</p></div>${ed ? '<button class="btn btn-soft btn-sm" data-invlink>Edit</button>' : ''}</div>
        <table class="table kv-table"><tbody>
            <tr><td>Status</td><td><b>${esc(invStatusText(ctx))}</b></td></tr>
            <tr><td>Category</td><td>${esc(ctx.tools.label(c.accountId))}</td></tr>
            <tr><td>Project</td><td>${esc(ctx.projName(c.projectId || ctx.defaultProject()))}</td></tr>
            <tr><td>Cost centre</td><td>${esc(ctx.ccName(c.costCentreId) || '— None —')}</td></tr>
            <tr><td>Invoices from</td><td>${c.startDate ? esc(c.startDate) : 'All invoices'} · expense date = invoice date</td></tr>
            ${methods.map(m => { const sid = c.methodMap[methodKey(m)]; const auto = !sid ? (ctx.D.sources.find(s => normName(s.name) === normName(m)) || ctx.D.sources.find(s => s.id === c.defaultSourceId)) : null; return `<tr><td>Paid by ${esc(m)} →</td><td>${sid ? esc(ctx.srcName(sid)) : auto ? `${esc(auto.name)} <span class="muted small">(automatic)</span>` : '<span class="req">not linked — payments will have no source</span>'}</td></tr>`; }).join('')}
        </tbody></table></div>`;
}
function editInvLink(ctx) {
    const c = invCfg(ctx);
    const methods = ctx.invMethods || knownMethods(ctx, []);
    const values = { on: c.on, accountId: c.accountId, projectId: c.projectId || ctx.defaultProject(), costCentreId: c.costCentreId, startDate: c.startDate, defaultSourceId: c.defaultSourceId };
    methods.forEach((m, i) => { values[`m_${i}`] = c.methodMap[methodKey(m)] || ''; });
    formModal({
        title: 'Lab Inventory link', size: 'md', values,
        fields: [
            { key: 'on', label: 'Add Lab Inventory invoices to Expenses automatically', type: 'checkbox', span: 3 },
            { key: 'accountId', label: 'Category for these expenses', type: 'select', required: true, options: ctx.accOptions('expense', c.accountId), span: 2 },
            { key: 'projectId', label: 'Project', type: 'select', required: true, options: ctx.projOptions(c.projectId), span: 1 },
            { key: 'costCentreId', label: 'Cost centre', type: 'select', placeholder: '— None —', options: ctx.ccOptions(c.costCentreId), span: 1 },
            { key: 'startDate', label: 'Only invoices dated from (optional)', type: 'date', span: 1, help: 'Empty = every invoice' },
            { key: 'defaultSourceId', label: 'Any other payment method → ', type: 'select', placeholder: '— no source —', options: ctx.srcOptions(c.defaultSourceId), span: 2 },
            { key: 'hdr', label: 'Payment method in Lab Inventory → payment source here', type: 'static', html: '<span class="muted small">Lab Inventory records only how an invoice was paid. Choose which bank account or wallet each method uses.</span>', span: 3 },
            ...methods.map((m, i) => ({ key: `m_${i}`, label: m, type: 'select', placeholder: '— automatic (same name, or the one above) —', options: ctx.srcOptions(c.methodMap[methodKey(m)]), span: 1 }))
        ],
        onSave: async (d) => {
            const methodMap = {};
            methods.forEach((m, i) => { if (d[`m_${i}`]) methodMap[methodKey(m)] = d[`m_${i}`]; });
            const out = { on: !!d.on, accountId: d.accountId, projectId: d.projectId || '', costCentreId: d.costCentreId || '', startDate: d.startDate || '', defaultSourceId: d.defaultSourceId || '', methodMap };
            await ctx.save('settings/invSync', out, 'Update', `Lab Inventory link ${out.on ? 'on' : 'off'} · category ${ctx.tools.label(out.accountId)}`);
            toast('Lab Inventory link saved. Expenses update in a moment.');
            setTimeout(() => ctx.invSyncNow && ctx.invSyncNow(), 300);
        }
    });
}
