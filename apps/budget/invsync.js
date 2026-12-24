// Budget · automatic link with Lab Inventory invoices.
// While the Budget module is open (by someone who may add entries and read Lab Inventory), every supplier invoice
// in Lab Inventory becomes one expense here and stays in step with it: amount, dates, reference and payments.
// The payment method recorded in Lab Inventory is turned into a payment source with the mapping in Settings.
// Lab Inventory itself is only read, never changed. Closed months are never touched.
// Expense key: inv_<invoiceId> (one expense per invoice, even if two people have Budget open).
import { r, onValue, runTransaction } from '../../core/firebase.js';
import { normName } from '../../core/util.js';
import { r3, payList } from './calc.js?v=2026.12.24-2';

export const INV_DEFAULTS = { on: true, accountId: 'acc_5200', projectId: '', costCentreId: '', startDate: '', methodMap: {}, defaultSourceId: '' };
export const invCfg = (ctx) => ({ ...INV_DEFAULTS, ...(ctx.CFG.invSync || {}), methodMap: { ...((ctx.CFG.invSync || {}).methodMap || {}) } });
export const methodKey = (m) => normName(m || 'No method').replace(/[.#$/[\]]/g, '_') || 'no method';

/** Source for one Inventory payment: the mapping, else a source with the same name as the method, else the default. */
export function sourceFor(ctx, method, cfg = invCfg(ctx)) {
    const k = methodKey(method);
    if (cfg.methodMap[k] && ctx.D.sources.some(s => s.id === cfg.methodMap[k])) return cfg.methodMap[k];
    const same = ctx.D.sources.find(s => normName(s.name) === normName(method));
    if (same) return same.id;
    return cfg.defaultSourceId && ctx.D.sources.some(s => s.id === cfg.defaultSourceId) ? cfg.defaultSourceId : '';
}
const invPays = (x) => (Array.isArray(x.payments) ? x.payments : Object.values(x.payments || {})).filter(Boolean);

/** The fields Lab Inventory controls on the matching expense. */
export function fromInvoice(ctx, x, supName, cfg) {
    const date = x.invoiceDate || '';
    return {
        date, net: r3(x.amount), tax: 0, taxRate: 0, taxRateId: '', currency: ctx.CFG.baseCurrency, fxRate: 1,
        dueDate: x.dueDate || '', reference: x.invoiceNumber || '', vendorName: supName || '',
        payments: invPays(x).map(p => ({ sourceId: sourceFor(ctx, p.method, cfg), date: p.date || date, amount: r3(p.amount), method: p.method || '', reference: p.reference || '' })),
        invRef: x.id, invOrder: x.orderNumber || '', invMissing: false
    };
}
const SYNC_KEYS = ['date', 'net', 'tax', 'dueDate', 'reference', 'vendorName', 'payments', 'invMissing', 'invOrder'];
const sig = (o) => JSON.stringify(SYNC_KEYS.map(k => k === 'payments' ? payList(o).map(p => [p.sourceId || '', p.date || '', r3(p.amount), p.method || '', p.reference || '']) : (o[k] ?? (k === 'invMissing' ? false : ''))));

/** What needs to be written to bring Budget in step with Lab Inventory (pure, also used by tests). */
export function plan(ctx, invoices, suppliers, cfg = invCfg(ctx)) {
    const byRef = new Map(ctx.D.expenses.filter(e => e.invRef).map(e => [e.invRef, e]));
    const add = [], upd = [], missing = [];
    const supName = (x) => ((suppliers || {})[x.supplierId] || {}).name || x.supplierText || '';
    invoices.forEach(x => {
        if (!(Number(x.amount) > 0) || !x.invoiceDate) return;
        const ex = byRef.get(x.id);
        const want = fromInvoice(ctx, x, String(supName(x)).trim(), cfg);
        if (!ex) {
            if (cfg.startDate && x.invoiceDate < cfg.startDate) return;
            if (ctx.isClosed(x.invoiceDate)) return;
            add.push({ x, want });
        } else if (!ctx.isClosed(ex.date) && !ctx.isClosed(want.date) && sig(ex) !== sig(want)) upd.push({ e: ex, want });
    });
    const live = new Set(invoices.map(x => x.id));
    ctx.D.expenses.filter(e => e.invRef && !live.has(e.invRef) && !e.invMissing && !ctx.isClosed(e.date)).forEach(e => missing.push(e));
    return { add, upd, missing };
}

/** Start watching Lab Inventory. Returns a stop function. */
export function startInvSync(ctx, onStatus) {
    let invoices = null, suppliers = {}, busy = false, again = false, stopped = false, timer = null;
    ctx.invStatus = { state: 'starting', at: 0, added: 0, updated: 0, error: '' };
    const status = (s) => { Object.assign(ctx.invStatus, s); onStatus && onStatus(ctx.invStatus); };
    if (!(ctx.canAdd || ctx.canEdit)) { status({ state: 'no-permission' }); return () => {}; }
    const fail = (e) => { status({ state: 'no-access', error: String(e && e.message || e) }); };
    const u1 = onValue(r('apps/inventory/invoices'), s => { invoices = Object.entries(s.val() || {}).filter(([, v]) => v && typeof v === 'object').map(([id, v]) => ({ id, ...v })); ctx.invMethods = knownMethods(ctx, invoices); schedule(); }, fail);
    const u2 = onValue(r('apps/inventory/suppliers'), s => { suppliers = s.val() || {}; schedule(); }, () => {});
    function schedule() { clearTimeout(timer); timer = setTimeout(run, 800); }
    async function run() {
        if (stopped || invoices === null || !ctx.D.accounts.length) return;
        const cfg = invCfg(ctx);
        if (!cfg.on) { status({ state: 'off' }); return; }
        if (busy) { again = true; return; }
        busy = true;
        try {
            const { add, upd, missing } = plan(ctx, invoices, suppliers, cfg);
            if (add.length || upd.length || missing.length) {
                const u = {};
                const byYear = {}; add.forEach(a => { const y = a.want.date.slice(0, 4); byYear[y] = (byYear[y] || 0) + 1; });
                const startAt = {};
                for (const [y, n] of Object.entries(byYear)) { const res = await runTransaction(r(`${ctx.base}/counters/expense/${y}`), (c) => (Number(c) || 0) + n); startAt[y] = res.snapshot.val() - n; }
                const now = Date.now();
                const acc = ctx.D.accounts.some(a => a.id === cfg.accountId) ? cfg.accountId : (ctx.D.accounts.find(a => a.type === 'expense' && ctx.tools.isLeaf(a.id) && !a.system) || {}).id;
                add.forEach(({ x, want }) => {
                    const y = want.date.slice(0, 4);
                    u[`expenses/inv_${x.id}`] = { ...want, projectId: cfg.projectId || ctx.defaultProject(), number: `${ctx.CFG.expensePrefix}-${y}-${String(++startAt[y]).padStart(4, '0')}`, accountId: acc, costCentreId: cfg.costCentreId || '', vendorId: '',
                        description: String(x.description || x.notes || 'Lab Inventory invoice').slice(0, 300), notes: 'Added automatically from Lab Inventory', createdAt: now, createdBy: 'Lab Inventory link', updatedAt: now, updatedBy: 'Lab Inventory link' };
                });
                upd.forEach(({ e, want }) => { SYNC_KEYS.forEach(k => { u[`expenses/${e.id}/${k}`] = want[k]; }); u[`expenses/${e.id}/updatedAt`] = now; u[`expenses/${e.id}/updatedBy`] = 'Lab Inventory link'; });
                missing.forEach(e => { u[`expenses/${e.id}/invMissing`] = true; u[`expenses/${e.id}/updatedAt`] = now; });
                const parts = [add.length && `added ${add.length}`, upd.length && `updated ${upd.length}`, missing.length && `${missing.length} no longer in Inventory`].filter(Boolean).join(', ');
                await ctx.saveMany(u, 'Sync', `Lab Inventory link: ${parts}`);
                status({ state: 'ok', at: now, added: ctx.invStatus.added + add.length, updated: ctx.invStatus.updated + upd.length, error: '' });
            } else status({ state: 'ok', at: Date.now(), error: '' });
        } catch (e) { console.error('Lab Inventory link', e); status({ state: 'error', error: String(e.message || e) }); }
        finally { busy = false; if (again) { again = false; schedule(); } }
    }
    ctx.invSyncNow = () => run();
    ctx.invSyncKick = schedule;
    return () => { stopped = true; clearTimeout(timer); u1 && u1(); u2 && u2(); };
}

/** Payment methods seen in Lab Inventory invoices plus the Budget payment methods. */
export const knownMethods = (ctx, invoices) => [...new Set([...(invoices || []).flatMap(x => invPays(x).map(p => p.method || 'No method')), ...ctx.CFG.paymentMethods])];
