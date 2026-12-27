// Budget · calculations only (no screens). Every figure on every Budget screen comes from here,
// so the dashboard, the lists and the reports always agree.
// Amounts are kept in the entry's currency with its exchange rate to the base currency (JOD);
// reports use base-currency amounts (amount × rate).

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
export const sum = (a) => a.reduce((s, x) => s + (Number(x) || 0), 0);
export const zeros = () => Array(12).fill(0);
export const ymOf = (date) => String(date || '').slice(0, 7);
export const yearOf = (date) => Number(String(date || '').slice(0, 4)) || 0;
export const monthIdx = (date) => Number(String(date || '').slice(5, 7)) - 1;
const ymAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
const ymDiff = (a, b) => { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 * 12 + m2) - (y1 * 12 + m1); };

export const DEFAULT_SETTINGS = {
    baseCurrency: 'JOD',
    expenseBasis: 'total',       // 'total' = expenses count including tax (tax not recovered); 'net' = without tax
    closedUntil: '',             // YYYY-MM: entries in this month or before cannot be changed
    paymentMethods: ['Cash', 'CliQ', 'Bank transfer', 'Cheque', 'Card', 'E-wallet'],
    expensePrefix: 'EXP', incomePrefix: 'INC', overBudgetAlert: 10
};
export const SOURCE_KINDS = ['Bank account', 'Personal wallet', 'Cash box', 'Card', 'E-wallet', 'Other'];

// ---------- Entries (expenses and income) ----------
export const payList = (e) => (Array.isArray(e && e.payments) ? e.payments : Object.values((e && e.payments) || {})).filter(Boolean);

/** Net, tax, total, paid and balance of one expense or income entry, in its own currency and in base currency. */
export function entryTotals(e, today = '') {
    const fx = Number(e.fxRate) > 0 ? Number(e.fxRate) : 1;
    const net = r3(e.net), taxRate = Number(e.taxRate) || 0;
    const tax = e.tax !== undefined && e.tax !== null && e.tax !== '' ? r3(e.tax) : r3(net * taxRate / 100);
    const total = r3(net + tax);
    const pays = payList(e);
    const paid = r3(sum(pays.map(p => p.amount)));
    const balance = r3(total - paid);
    const status = total > 0 && paid <= 0 ? 'Unpaid' : balance > 0.0005 ? 'Partially paid' : balance < -0.0005 ? 'Overpaid' : 'Paid';
    const lastPaid = pays.map(p => p.date).filter(Boolean).sort().pop() || '';
    return {
        fx, net, tax, total, paid, balance, status, lastPaid, isPaid: status === 'Paid' || status === 'Overpaid',
        netBase: r3(net * fx), taxBase: r3(tax * fx), totalBase: r3(total * fx), paidBase: r3(paid * fx), balanceBase: r3(balance * fx),
        overdue: !!(today && e.dueDate && e.dueDate < today && balance > 0.0005)
    };
}
/** How much one expense counts in the budget and the reports (per the "expenses count" setting). */
export const expenseBase = (e, cfg) => { const t = entryTotals(e); return (cfg && cfg.expenseBasis === 'net') ? t.netBase : t.totalBase; };
export const incomeBase = (e) => entryTotals(e).netBase;

// ---------- Fixed assets and depreciation ----------
/**
 * Monthly depreciation schedule of one asset, from the month it went into use.
 * Straight line: (cost − salvage) ÷ life in months, every month.
 * Declining balance: book value × yearly rate ÷ 12 each month, switching to straight line over the months left
 * when that is larger, so the book value reaches salvage at the end of the useful life.
 * A disposed asset stops depreciating from its disposal month.
 */
export function depreciationSchedule(a) {
    const cost = r3(a.cost), salvage = Math.min(r3(a.salvage), cost), life = Math.max(1, Math.round(Number(a.lifeMonths) || 0));
    const start = ymOf(a.inUseDate);
    if (!start || !(cost > 0)) return [];
    const stopYm = a.disposedDate ? ymOf(a.disposedDate) : null;
    const out = []; let nbv = cost, acc = 0;
    const sl = (cost - salvage) / life, rate = (Number(a.dbRate) || 0) / 100;
    for (let i = 0; i < life; i++) {
        const ym = ymAdd(start, i);
        if (stopYm && ym >= stopYm) break;
        // declining balance switches to straight line over the months left once that is larger
        let dep = a.method === 'declining' ? Math.max(nbv * rate / 12, (nbv - salvage) / (life - i)) : sl;
        if (i === life - 1) dep = nbv - salvage;
        dep = Math.max(0, Math.min(dep, nbv - salvage));
        dep = r3(dep); nbv = r3(nbv - dep); acc = r3(acc + dep);
        out.push({ ym, dep, acc, nbv });
    }
    return out;
}
/** Status of an asset on a given month (YYYY-MM). */
export function assetState(a, ym) {
    const sch = depreciationSchedule(a);
    const upto = sch.filter(x => x.ym <= ym);
    const acc = upto.length ? upto[upto.length - 1].acc : 0;
    const cost = r3(a.cost), nbv = r3(cost - acc);
    const endYm = sch.length ? sch[sch.length - 1].ym : '';
    const disposed = !!a.disposedDate && ymOf(a.disposedDate) <= ym;
    const fully = !disposed && sch.length > 0 && endYm <= ym && Math.abs(nbv - Math.min(r3(a.salvage), cost)) < 0.001 && ymDiff(ymOf(a.inUseDate), ym) >= 0;
    const monthsTotal = Math.max(1, Math.round(Number(a.lifeMonths) || 1));
    const used = Math.min(monthsTotal, upto.length);
    return {
        sch, acc, nbv, endYm, disposed, fully, used, left: Math.max(0, monthsTotal - used),
        pct: cost - (Number(a.salvage) || 0) > 0 ? Math.min(100, Math.round(acc / (cost - Math.min(Number(a.salvage) || 0, cost)) * 100)) : 100,
        gain: disposed ? r3((Number(a.disposalAmount) || 0) - nbv) : 0,
        status: disposed ? 'Disposed' : fully ? 'Fully depreciated' : ymOf(a.inUseDate) > ym ? 'Not in use yet' : 'Active'
    };
}
/** Depreciation per month of one year, for all assets (optionally one cost centre). */
export function depByMonth(assets, year, ccId = '') {
    const out = zeros();
    assets.filter(a => !ccId || a.costCentreId === ccId).forEach(a => depreciationSchedule(a).forEach(x => { if (Number(x.ym.slice(0, 4)) === year) out[Number(x.ym.slice(5)) - 1] += x.dep; }));
    return out.map(r3);
}

// ---------- Chart of accounts ----------
export const DEP_ACCOUNT = 'acc_dep';
export function accountTools(accounts) {
    const byId = new Map(accounts.map(a => [a.id, a]));
    const topOf = (id) => { let a = byId.get(id), n = 0; while (a && a.parentId && byId.get(a.parentId) && n++ < 20) a = byId.get(a.parentId); return a || null; };
    const depth = (id) => { let a = byId.get(id), n = 0; while (a && a.parentId && byId.get(a.parentId) && n < 20) { a = byId.get(a.parentId); n++; } return n; };
    const label = (id) => { const a = byId.get(id); return a ? `${a.code ? a.code + ' · ' : ''}${a.name}` : '(deleted account)'; };
    const children = (id) => accounts.filter(a => (a.parentId || '') === (id || ''));
    const ordered = (type) => {
        const out = [];
        const walk = (pid, d) => accounts.filter(a => (a.parentId || '') === pid && (!type || a.type === type))
            .sort((x, y) => String(x.code || '').localeCompare(String(y.code || ''), undefined, { numeric: true }) || String(x.name).localeCompare(String(y.name)))
            .forEach(a => { out.push({ ...a, depth: d }); walk(a.id, d + 1); });
        walk('', 0);
        // accounts whose parent was deleted
        accounts.filter(a => (!type || a.type === type) && !out.some(o => o.id === a.id)).forEach(a => out.push({ ...a, depth: 0 }));
        return out;
    };
    const isLeaf = (id) => !accounts.some(a => a.parentId === id);
    const descendants = (id) => { const out = new Set([id]); let grew = true; while (grew) { grew = false; accounts.forEach(a => { if (a.parentId && out.has(a.parentId) && !out.has(a.id)) { out.add(a.id); grew = true; } }); } return out; };
    return { byId, topOf, depth, label, children, ordered, isLeaf, descendants };
}

// ---------- Actuals and budget per account and month ----------
/** Actual revenue and expenses for one year, per account, per month (base currency). Depreciation goes to the system account. */
export function actuals(D, cfg, year, ccId = '') {
    const rev = {}, exp = {};
    const add = (map, acc, m, v) => { (map[acc] = map[acc] || zeros())[m] += v; };
    D.income.forEach(e => { if (yearOf(e.date) === year && (!ccId || e.costCentreId === ccId)) add(rev, e.accountId || '_none', monthIdx(e.date), incomeBase(e)); });
    D.expenses.forEach(e => { if (yearOf(e.date) === year && (!ccId || e.costCentreId === ccId)) add(exp, e.accountId || '_none', monthIdx(e.date), expenseBase(e, cfg)); });
    const dep = depByMonth(D.assets, year, ccId);
    if (sum(dep)) exp[DEP_ACCOUNT] = (exp[DEP_ACCOUNT] || zeros()).map((v, i) => v + dep[i]);
    D.assets.forEach(a => { // gain or loss when an asset is sold or written off
        if (!a.disposedDate || yearOf(a.disposedDate) !== year || (ccId && a.costCentreId !== ccId)) return;
        const g = assetState(a, ymOf(a.disposedDate)).gain;
        if (g > 0) add(rev, 'acc_gain', monthIdx(a.disposedDate), g); else if (g < 0) add(exp, 'acc_loss', monthIdx(a.disposedDate), -g);
    });
    const round = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.map(r3)]));
    return { rev: round(rev), exp: round(exp) };
}
/** Budget lines of a version: { accountId: [12] }. ccId '' = everything (all cost centres added up). */
export function budgetLines(version, ccId = '', accounts = []) {
    const out = {};
    const lines = (version && version.lines) || {};
    Object.entries(lines).forEach(([acc, perCc]) => Object.entries(perCc || {}).forEach(([cc, arr]) => {
        if (ccId && cc !== ccId) return;
        const a = out[acc] = out[acc] || zeros();
        (Array.isArray(arr) ? arr : Object.values(arr || {})).forEach((v, i) => { if (i < 12) a[i] += Number(v) || 0; });
    }));
    return out;
}
/** Months [from, to] (0-based, inclusive) for a period of a year. */
export function periodMonths(p, today) {
    const ty = yearOf(today), tm = monthIdx(today);
    if (p.kind === 'month') return [p.month, p.month];
    if (p.kind === 'quarter') { const q = Math.floor(p.month / 3); return [q * 3, q * 3 + 2]; }
    if (p.kind === 'ytd') return [0, p.year < ty ? 11 : p.year > ty ? -1 : tm];
    return [0, 11];
}
export const sliceSum = (arr, [a, b]) => b < a ? 0 : r3(sum((arr || []).slice(a, b + 1)));
export function rollup(map, tools, onlyTop = true) {
    // map {acc:[12]} -> {topAcc:[12]}
    const out = {};
    Object.entries(map).forEach(([acc, arr]) => {
        const t = onlyTop ? tools.topOf(acc) : tools.byId.get(acc);
        const k = t ? t.id : acc;
        const o = out[k] = out[k] || zeros();
        arr.forEach((v, i) => { o[i] += v; });
    });
    return out;
}
/** Value of an account including its sub-accounts. */
export function withChildren(map, tools, id) {
    const ids = tools.descendants(id), out = zeros();
    ids.forEach(k => (map[k] || []).forEach((v, i) => { out[i] += v; }));
    return out.map(r3);
}

// ---------- Money movements per payment source ----------
/**
 * Every payment out (expenses, assets bought), money in (income received) and transfer, as one list:
 * { date, sourceId, dir: 'out'|'in', amount (entry currency), base (JOD), kind, ref, label, entryId }
 */
export function movements(D) {
    const out = [];
    D.expenses.forEach(e => { const fx = Number(e.fxRate) > 0 ? Number(e.fxRate) : 1; payList(e).forEach((p, i) => out.push({ date: p.date || e.date, sourceId: p.sourceId || '', dir: 'out', amount: r3(p.amount), base: r3((Number(p.amount) || 0) * fx), method: p.method || '', kind: 'Expense', ref: e.number || '', label: e.vendorName || e.description || '', accountId: e.accountId, entryId: e.id, idx: i, reference: p.reference || '', projectId: e.projectId || '' })); });
    D.income.forEach(e => { const fx = Number(e.fxRate) > 0 ? Number(e.fxRate) : 1; payList(e).forEach((p, i) => out.push({ date: p.date || e.date, sourceId: p.sourceId || '', dir: 'in', amount: r3(p.amount), base: r3((Number(p.amount) || 0) * fx), method: p.method || '', kind: 'Income', ref: e.number || '', label: e.customerName || e.description || '', accountId: e.accountId, entryId: e.id, idx: i, reference: p.reference || '', projectId: e.projectId || '' })); });
    D.assets.forEach(a => {
        if (a.paidFromId && a.cost) out.push({ date: a.purchaseDate || a.inUseDate, sourceId: a.paidFromId, dir: 'out', amount: r3(a.cost), base: r3(a.cost), method: '', kind: 'Asset bought', ref: a.code || '', label: a.name, entryId: a.id, projectId: a.projectId || '', catKey: 'ac:' + (a.categoryId || '') });
        if (a.disposedDate && Number(a.disposalAmount) > 0 && a.disposalSourceId) out.push({ date: a.disposedDate, sourceId: a.disposalSourceId, dir: 'in', amount: r3(a.disposalAmount), base: r3(a.disposalAmount), method: '', kind: 'Asset sold', ref: a.code || '', label: a.name, entryId: a.id, projectId: a.projectId || '', catKey: 'ac:' + (a.categoryId || '') });
    });
    D.transfers.forEach(t => {
        out.push({ date: t.date, sourceId: t.fromId, dir: 'out', amount: r3(t.amount), base: r3(t.amount), method: 'Transfer', kind: 'Transfer', ref: '', label: `To ${t.toName || ''}`.trim(), entryId: t.id, note: t.note || '', projectId: t.projectId || '' });
        out.push({ date: t.date, sourceId: t.toId, dir: 'in', amount: r3(t.amount), base: r3(t.amount), method: 'Transfer', kind: 'Transfer', ref: '', label: `From ${t.fromName || ''}`.trim(), entryId: t.id, note: t.note || '', projectId: t.projectId || '' });
    });
    return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
/** Opening balance, money in, money out and balance of each source, for movements between from and to (inclusive). */
export function sourceBalances(sources, moves, from = '', to = '') {
    return sources.map(s => {
        const mine = moves.filter(m => m.sourceId === s.id);
        const before = mine.filter(m => from && m.date < from);
        const inside = mine.filter(m => (!from || m.date >= from) && (!to || m.date <= to));
        const after = mine.filter(m => to && m.date > to);
        const open = r3((Number(s.openingBalance) || 0) + sum(before.map(m => m.dir === 'in' ? m.base : -m.base)));
        const inn = r3(sum(inside.filter(m => m.dir === 'in').map(m => m.base))), out = r3(sum(inside.filter(m => m.dir === 'out').map(m => m.base)));
        void after;
        return { ...s, open, in: inn, out, balance: r3(open + inn - out), count: inside.length };
    });
}

// ---------- Recurring expenses ----------
/** Months (YYYY-MM) a recurring expense is due up to today that do not have an entry yet. */
export function recurringDue(rec, today, existingKeys) {
    if (!rec || rec.paused || !rec.startDate) return [];
    const every = Math.max(1, Number(rec.everyMonths) || 1);
    const out = []; let ym = ymOf(rec.startDate); const end = rec.endDate ? ymOf(rec.endDate) : null, now = ymOf(today);
    const day = Math.min(28, Math.max(1, Number(rec.day) || Number(String(rec.startDate).slice(8, 10)) || 1));
    let n = 0;
    while (ym <= now && (!end || ym <= end) && n++ < 240) {
        const date = `${ym}-${String(day).padStart(2, '0')}`;
        if (date <= today && !existingKeys.has(`${rec.id}_${ym}`)) out.push({ ym, date });
        ym = ymAdd(ym, every);
    }
    return out;
}

// ---------- Double-entry ledger (debit / credit) ----------
// Built automatically from what is entered (accrual basis): nothing is stored except manual journal entries.
//   Expense entered: Dr category (and Dr tax paid, when expenses count net), Cr Accounts payable
//   Expense paid:    Dr Accounts payable, Cr the bank / wallet / cash box it was paid from
//   Income entered:  Dr Accounts receivable, Cr category (and Cr tax collected)
//   Income received: Dr the bank / wallet, Cr Accounts receivable
//   Transfer: Dr to, Cr from · Opening balance of a source: Dr source, Cr Opening balances (equity)
//   Asset bought: Dr Fixed assets – category, Cr source paid from (none: Opening balances, i.e. brought in)
//   Depreciation (every month, automatic): Dr Depreciation, Cr Accumulated depreciation
//   Asset sold / written off: Dr money received, Dr Accumulated depreciation, Cr Fixed assets, gain or loss for the rest
export const LEDGER_TYPES = [['asset', 'Assets', 'الأصول'], ['liability', 'Liabilities', 'الخصوم'], ['equity', 'Equity', 'حقوق الملكية'], ['revenue', 'Revenue', 'الإيرادات'], ['expense', 'Expenses', 'المصاريف']];
export const MANUAL_TYPES = [{ value: 'asset', label: 'Asset' }, { value: 'liability', label: 'Liability' }, { value: 'equity', label: 'Equity' }];
const lastDayOf = (ym) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`; };
const byCode = (a, b) => String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true }) || String(a.name).localeCompare(String(b.name));

/** Every account of the ledger: payment sources, receivables, payables, tax, fixed-asset categories, equity, manual accounts and the chart of accounts. */
export function ledgerAccounts(D, tools) {
    const list = [];
    const add = (key, code, name, nameAr, type, extra = {}) => list.push({ key, code: String(code), name, nameAr: nameAr || '', type, ...extra });
    D.sources.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).forEach((s, i) =>
        add('S:' + s.id, i < 8 ? 1110 + i * 10 : 1190 + (i - 8), s.name, '', 'asset', { group: 'Cash, banks & wallets', source: true }));
    add('L:nosrc', '1199', 'Paid / received with no payment source', 'بلا مصدر دفع', 'asset', { group: 'Cash, banks & wallets', auto: true, hideZero: true });
    add('L:ar', '1200', 'Accounts receivable (customers)', 'ذمم مدينة', 'asset', { group: 'Receivables' });
    add('L:taxin', '1300', 'Tax paid on purchases', 'ضريبة المشتريات', 'asset', { group: 'Receivables', hideZero: true });
    D.assetCats.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).forEach((c, i) =>
        add('F:' + c.id, i < 7 ? 1510 + i * 10 : 1580 + (i - 7), `Fixed assets – ${c.name}`, '', 'asset', { group: 'Fixed assets', assetCat: c.id }));
    add('F:', '1589', 'Fixed assets – no category', '', 'asset', { group: 'Fixed assets', hideZero: true });
    add('L:ad', '1590', 'Accumulated depreciation', 'مجمع الاستهلاك', 'asset', { group: 'Fixed assets', contra: true });
    add('L:ap', '2100', 'Accounts payable (vendors)', 'ذمم دائنة', 'liability', { group: 'Payables' });
    add('L:taxout', '2300', 'Tax collected on sales', 'ضريبة المبيعات', 'liability', { group: 'Payables', hideZero: true });
    add('L:eq', '3000', 'Opening balances (equity)', 'أرصدة افتتاحية', 'equity', { group: 'Equity' });
    add('L:re', '3900', 'Retained earnings (previous years)', 'أرباح مدورة', 'equity', { group: 'Equity', auto: true });
    (D.ledgerAccounts || []).forEach(m => add('M:' + m.id, m.code || '', m.name, m.nameAr, m.type || 'equity', { group: m.type === 'asset' ? 'Other assets' : m.type === 'liability' ? 'Other liabilities' : 'Equity', manual: true, active: m.active !== false }));
    tools.ordered().forEach(a => add(a.id, a.code || '', a.name, a.nameAr, a.type === 'revenue' ? 'revenue' : 'expense', { chart: true, depth: a.depth, leaf: tools.isLeaf(a.id), active: a.active !== false, system: !!a.system }));
    const order = Object.fromEntries(LEDGER_TYPES.map(([t], i) => [t, i]));
    const chart = list.filter(a => a.chart), rest = list.filter(a => !a.chart).sort((a, b) => order[a.type] - order[b.type] || byCode(a, b));
    return [...rest, ...chart];
}

/** All ledger transactions, each with balanced debit and credit lines in base currency. */
export function ledgerTx(D, cfg) {
    const out = [];
    const src = (id) => id ? 'S:' + id : 'L:nosrc';
    const T = (o, lines) => {
        // the line with amt === null takes the difference, so every transaction balances to the fils
        const known = lines.filter(l => l.amt !== null);
        const plug = lines.find(l => l.amt === null);
        if (plug) plug.amt = -r3(sum(known.map(l => l.amt)));
        const ls = lines.map(l => ({ ...l, amt: r3(l.amt) })).filter(l => Math.abs(l.amt) > 0.0005)
            .map(l => ({ acc: l.acc, dr: l.amt > 0 ? l.amt : 0, cr: l.amt < 0 ? -l.amt : 0, memo: l.memo || '' }));
        if (ls.length) out.push({ ...o, lines: ls });
    };
    const netBasis = cfg && cfg.expenseBasis === 'net';
    D.expenses.forEach(e => {
        const t = entryTotals(e), fx = Number(e.fxRate) > 0 ? Number(e.fxRate) : 1, acc = e.accountId || '_none';
        const who = e.vendorName || e.description || 'Expense';
        const b = { kind: 'Expense', tab: 'expenses', recId: e.id, ref: e.number || '', projectId: e.projectId || '', ccId: e.costCentreId || '' };
        T({ ...b, id: 'e:' + e.id, date: e.date, desc: `${who} — expense entered` },
            netBasis ? [{ acc, amt: t.netBase }, { acc: 'L:taxin', amt: t.taxBase }, { acc: 'L:ap', amt: null }] : [{ acc, amt: t.totalBase }, { acc: 'L:ap', amt: null }]);
        payList(e).forEach((p, i) => { const v = r3((Number(p.amount) || 0) * fx); T({ ...b, id: `e:${e.id}:p${i}`, date: p.date || e.date, desc: `${who} — paid${p.method ? ' · ' + p.method : ''}${p.reference ? ' · ' + p.reference : ''}` }, [{ acc: 'L:ap', amt: v }, { acc: src(p.sourceId), amt: null }]); });
    });
    D.income.forEach(e => {
        const t = entryTotals(e), fx = Number(e.fxRate) > 0 ? Number(e.fxRate) : 1, acc = e.accountId || '_none';
        const who = e.customerName || e.description || 'Income';
        const b = { kind: 'Income', tab: 'income', recId: e.id, ref: e.number || '', projectId: e.projectId || '', ccId: e.costCentreId || '' };
        T({ ...b, id: 'i:' + e.id, date: e.date, desc: `${who} — income entered` }, [{ acc, amt: -t.netBase }, { acc: 'L:taxout', amt: -t.taxBase }, { acc: 'L:ar', amt: null }]);
        payList(e).forEach((p, i) => { const v = r3((Number(p.amount) || 0) * fx); T({ ...b, id: `i:${e.id}:p${i}`, date: p.date || e.date, desc: `${who} — received${p.method ? ' · ' + p.method : ''}${p.reference ? ' · ' + p.reference : ''}` }, [{ acc: src(p.sourceId), amt: v }, { acc: 'L:ar', amt: null }]); });
    });
    D.transfers.forEach(t => T({ kind: 'Transfer', tab: 'payments', recId: t.id, id: 't:' + t.id, date: t.date, ref: 'Transfer', desc: `Transfer ${t.fromName || ''} → ${t.toName || ''}${t.note ? ' · ' + t.note : ''}`, projectId: t.projectId || '', ccId: '' },
        [{ acc: 'S:' + t.toId, amt: Number(t.amount) || 0 }, { acc: 'S:' + t.fromId, amt: null }]));
    D.sources.forEach(s => { const ob = Number(s.openingBalance) || 0; if (ob) T({ kind: 'Opening', tab: 'settings', recId: s.id, id: 'o:' + s.id, date: s.openingDate || '2000-01-01', ref: 'Opening', desc: `Opening balance · ${s.name}`, noProject: true, ccId: '' }, [{ acc: 'S:' + s.id, amt: ob }, { acc: 'L:eq', amt: null }]); });
    D.assets.forEach(a => {
        const fa = 'F:' + (a.categoryId || ''), cost = r3(a.cost);
        const b = { tab: 'assets', recId: a.id, ref: a.code || '', projectId: a.projectId || '', ccId: a.costCentreId || '', assetCat: a.categoryId || '' };
        if (cost > 0) T({ ...b, kind: 'Asset', id: 'a:' + a.id, date: a.purchaseDate || a.inUseDate, desc: `${a.name} — asset bought${a.paidFromId ? '' : ' (no payment source: brought in)'}` }, [{ acc: fa, amt: cost }, { acc: a.paidFromId ? 'S:' + a.paidFromId : 'L:eq', amt: null }]);
        depreciationSchedule(a).forEach(x => T({ ...b, kind: 'Depreciation', id: `d:${a.id}:${x.ym}`, date: lastDayOf(x.ym), ref: `DEP-${x.ym}`, desc: `Depreciation ${MONTHS[Number(x.ym.slice(5)) - 1]} ${x.ym.slice(0, 4)} · ${a.code || ''} ${a.name}`.replace(/\s+/g, ' ') }, [{ acc: DEP_ACCOUNT, amt: x.dep }, { acc: 'L:ad', amt: null }]));
        if (a.disposedDate && cost > 0) {
            const st = assetState(a, ymOf(a.disposedDate)), got = r3(a.disposalAmount), gain = r3(got - st.nbv);
            T({ ...b, kind: 'Asset', id: 'x:' + a.id, date: a.disposedDate, desc: `${a.name} — ${got > 0 ? 'sold' : 'written off'}` }, [
                { acc: a.disposalSourceId ? 'S:' + a.disposalSourceId : 'L:nosrc', amt: got }, { acc: 'L:ad', amt: st.acc }, { acc: fa, amt: -cost },
                { acc: gain >= 0 ? 'acc_gain' : 'acc_loss', amt: null }]);
        }
    });
    (D.journals || []).forEach(j => {
        const ls = (Array.isArray(j.lines) ? j.lines : Object.values(j.lines || {})).filter(Boolean);
        T({ kind: 'Manual', tab: 'ledger', recId: j.id, id: 'j:' + j.id, date: j.date, ref: j.number || 'JV', desc: j.description || 'Journal entry', projectId: j.projectId || '', noProject: !j.projectId, ccId: j.costCentreId || '', manual: true },
            ls.map(l => ({ acc: l.acc, amt: (Number(l.dr) || 0) - (Number(l.cr) || 0), memo: l.memo || '' })));
    });
    return out.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
}

/** Net balance (debit − credit) per account over transactions. */
export function ledgerNet(txs, keep = () => true) {
    const m = new Map();
    txs.forEach(t => t.lines.forEach(l => { if (keep(t, l)) m.set(l.acc, r3((m.get(l.acc) || 0) + l.dr - l.cr)); }));
    return m;
}
/**
 * Trial balance on a date: balance-sheet accounts from the beginning, revenue and expenses from 1 January of that year;
 * earlier years' profit goes to Retained earnings. Debits always equal credits.
 */
export function trialBalance(txs, accounts, toDate) {
    const fy = `${String(toDate).slice(0, 4)}-01-01`;
    const typeOf = new Map(accounts.map(a => [a.key, a.type]));
    const isPL = (acc) => { const t = typeOf.get(acc); return t === 'revenue' || t === 'expense' || t === undefined && !/^[SLFM]:/.test(acc); };
    const net = new Map(); let re = 0;
    txs.forEach(t => {
        if (t.date > toDate) return;
        t.lines.forEach(l => {
            const v = l.dr - l.cr;
            if (isPL(l.acc) && t.date < fy) { re += v; return; }
            net.set(l.acc, (net.get(l.acc) || 0) + v);
        });
    });
    if (Math.abs(re) > 0.0005) net.set('L:re', (net.get('L:re') || 0) + re);
    net.forEach((v, k) => net.set(k, r3(v)));
    return { net, fy, isPL };
}
