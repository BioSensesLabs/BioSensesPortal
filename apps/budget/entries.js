// Budget · Expenses and Sales & income.
// Every entry has a payment status (Unpaid / Partially paid / Paid). Each payment (or receipt) records the date,
// the amount, the method and the payment source it was paid from (bank account, personal wallet, cash box…).
import { r, get, runTransaction } from '../../core/firebase.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, byText, normName, addMonths, parseDate } from '../../core/util.js';
import { toast, confirmBox, modal, formHtml, readForm, validateRequired, statCards, badge, formModal } from '../../core/ui.js';
import { openImport } from '../../core/importer.js';
import { entryTotals, payList, r3, ymOf, recurringDue, sum } from './calc.js?v=2026.12.28-1';
import { statusBadge, statusText, amt, budgetLeft, monthLabel, invStatusText, catBar, wireCat } from './index.js?v=2026.12.28-1';
import { invCfg } from './invsync.js?v=2026.12.28-1';

export function render(ctx, body, tab) {
    const isExp = tab === 'expenses';
    const K = isExp
        ? { coll: 'expenses', kind: 'expense', one: 'expense', One: 'Expense', party: 'Vendor', partyKey: 'vendorName', partyId: 'vendorId', partyKind: 'vendor', accType: 'expense', pay: 'Payment', paid: 'Paid', paidFrom: 'Paid from', unpaid: 'Unpaid' }
        : { coll: 'income', kind: 'income', one: 'income entry', One: 'Income', party: 'Customer / payer', partyKey: 'customerName', partyId: 'customerId', partyKind: 'customer', accType: 'revenue', pay: 'Receipt', paid: 'Received', paidFrom: 'Received into', unpaid: 'Not received' };
    let invSuppliers = [];
    if (isExp) get(r('apps/inventory/suppliers')).then(s => { invSuppliers = Object.values(s.val() || {}).map(x => x && x.name).filter(Boolean); }).catch(() => {});

    body.innerHTML = `<div id="en-cat"></div><div id="en-stats"></div>${isExp ? '<div class="muted small bg-invline" id="en-inv"></div>' : ''}<div class="card"><div id="en-table"></div></div>`;
    const invLine = () => { const el = body.querySelector('#en-inv'); if (el) el.innerHTML = invCfg(ctx).on ? `🔗 Lab Inventory link: ${esc(invStatusText(ctx))}` : ''; };
    const all = () => ctx.D[K.coll];
    // through the Category filter (a ${K.accType} category with its sub-categories)
    // through the Year picker (this year by default; "All years" shows everything) and the Category filter
    const list = () => all().filter(e => (!ctx.listYear || String(e.date || '').startsWith(ctx.listYear)) && (!ctx.catActive([K.accType]) || ctx.catMatchAcc(e.accountId)));
    const paintCat = () => { const el = body.querySelector('#en-cat'); el.innerHTML = catBar(ctx, [K.accType], isExp ? 'expenses' : 'income entries', all().map(e => String(e.date || '').slice(0, 4))); wireCat(ctx, el, refresh); };
    const T = (e) => entryTotals(e, ctx.today);
    const srcText = (e) => [...new Set(payList(e).map(p => ctx.srcName(p.sourceId)).filter(Boolean))].join(', ');

    function stats() {
        // totals for the chosen year (this year when "All years"); unpaid always covers every year
        const y = ctx.listYear || ctx.today.slice(0, 4);
        const byCat = all().filter(e => !ctx.catActive([K.accType]) || ctx.catMatchAcc(e.accountId));
        const rows = byCat.filter(e => String(e.date).startsWith(y)).map(T);
        const open = byCat.map(T).filter(t => t.balance > 0.0005);
        body.querySelector('#en-stats').innerHTML = statCards([
            { label: `${isExp ? 'Expenses' : 'Income'} ${y}`, html: ctx.moneyH(sum(rows.map(t => isExp ? t.totalBase : t.netBase))), tone: isExp ? 'amber' : 'green', sub: `${rows.length} entries${isExp ? '' : ' · before tax'}` },
            { label: isExp ? `Paid ${y}` : `Received ${y}`, html: ctx.moneyH(sum(rows.map(t => t.paidBase))), tone: 'blue' },
            { label: isExp ? 'Unpaid (all years)' : 'Not received (all years)', html: ctx.moneyH(sum(open.map(t => t.balanceBase))), tone: open.length ? 'red' : 'gray', sub: `${open.length} entries` },
            { label: 'Overdue', value: String(open.filter(t => t.overdue).length), tone: open.some(t => t.overdue) ? 'red' : 'gray', sub: 'past their due date' },
            ...(isExp ? [{ label: 'Recurring', value: String(ctx.D.recurring.filter(x => !x.paused).length), tone: 'violet', sub: 'active monthly templates' }] : [])
        ]);
    }

    const canChange = (e) => !ctx.isClosed(e.date);
    const table = new DataTable(body.querySelector('#en-table'), {
        exportName: isExp ? 'Budget_Expenses' : 'Budget_Income', sheetName: isExp ? 'Expenses' : 'Income',
        initialSort: { key: 'date', dir: 'desc' }, selectable: ctx.canEdit || ctx.canDel,
        searchPlaceholder: `Search number, ${K.party.toLowerCase()}, description, reference…`,
        bulkActions: [...(ctx.canEdit ? [{ key: 'pay', label: isExp ? '✓ Mark as paid' : '✓ Mark as received', tone: 'success' }] : []), ...(ctx.canDel ? [{ key: 'del', label: '🗑 Delete selected', tone: 'danger' }] : [])],
        columns: [
            { key: 'number', label: 'No.', render: e => `<b>${esc(e.number || '—')}</b>${e.invRef ? (e.invMissing ? ` ${badge('Deleted in Inventory', 'red')}` : `<div class="small muted">from Lab Inventory</div>`) : ''}${e.recurringId ? `<div class="small muted">recurring</div>` : ''}` },
            { key: 'date', label: 'Date', filter: 'range' },
            { key: 'account', label: 'Category', value: e => ctx.tools.label(e.accountId), filter: true, filterValue: e => (ctx.tools.topOf(e.accountId) || {}).name || '', filterLabel: 'All categories', render: e => `${esc((ctx.tools.byId.get(e.accountId) || {}).name || '(deleted)')}<div class="muted small">${esc(((ctx.tools.topOf(e.accountId) || {}).id !== e.accountId ? (ctx.tools.topOf(e.accountId) || {}).name : '') || '')}</div>` },
            { key: 'project', label: 'Project', value: e => ctx.projName(ctx.projOf(e)), filter: true, filterLabel: 'All projects' },
            { key: 'cc', label: 'Cost centre', value: e => ctx.ccName(e.costCentreId), filter: true },
            { key: 'party', label: isExp ? 'Vendor / description' : 'Customer / description', value: e => e[K.partyKey] || '', searchValue: e => `${e[K.partyKey] || ''} ${e.description || ''} ${e.reference || ''}`, render: e => `${esc(e[K.partyKey] || '—')}${e.description ? `<div class="muted small">${esc(e.description)}</div>` : ''}${e.reference ? `<div class="muted small">Ref ${esc(e.reference)}</div>` : ''}` },
            { key: 'net', label: 'Net', type: 'money', value: e => T(e).netBase, sum: true, sumRender: amt, render: e => amt(T(e).netBase) },
            { key: 'tax', label: 'Tax', type: 'money', value: e => T(e).taxBase, sum: true, sumRender: amt, render: e => `<span class="muted">${amt(T(e).taxBase)}</span>` },
            { key: 'total', label: `Total (${ctx.CFG.baseCurrency})`, type: 'money', value: e => T(e).totalBase, sum: true, sumRender: amt, render: e => `<b>${amt(T(e).totalBase)}</b>${e.currency && e.currency !== ctx.CFG.baseCurrency ? `<div class="muted small">${amt(T(e).total)} ${esc(e.currency)}</div>` : ''}` },
            { key: 'balance', label: 'Balance', type: 'money', value: e => T(e).balanceBase, sum: true, sumRender: amt, render: e => { const t = T(e); return t.balance > 0.0005 ? `<b class="req">${amt(t.balanceBase)}</b>` : '<span class="muted">0.000</span>'; } },
            { key: 'status', label: 'Status', filter: true, filterLabel: 'All statuses', value: e => statusText(T(e).status, isExp), render: e => { const t = T(e); return statusBadge(t.status, t.overdue, isExp) + (e.dueDate && t.balance > 0 ? `<div class="muted small">Due ${esc(e.dueDate)}</div>` : ''); } },
            { key: 'source', label: K.paidFrom, value: srcText, filter: true, filterValue: e => payList(e).map(p => ctx.srcName(p.sourceId)).filter(Boolean), filterOptions: () => ctx.D.sources.map(s => s.name).sort(byText), filterLabel: `All sources`, render: e => { const s = srcText(e); return s ? esc(s) + (T(e).lastPaid ? `<div class="muted small">${esc(T(e).lastPaid)}</div>` : '') : '<span class="muted">—</span>'; } },
            { key: 'notes', label: 'Notes', hidden: true, exportOnly: false, exportValue: e => e.notes || '' }
        ],
        rowActions: (e) => [
            ctx.canEdit && T(e).balance > 0.0005 && canChange(e) && !e.invRef ? actBtn('pay', isExp ? '💳' : '💵', isExp ? 'Record a payment' : 'Record a receipt') : '',
            actBtn('edit', ctx.canEdit && canChange(e) ? '✎' : '👁', ctx.canEdit && canChange(e) ? 'Edit' : 'View'),
            ctx.canAdd ? actBtn('dup', '⧉', 'Duplicate') : '',
            ctx.canDel && canChange(e) && (!e.invRef || e.invMissing || !invCfg(ctx).on) ? actBtn('del', '🗑', 'Delete', 'danger') : ''
        ].join(''),
        rowClass: e => T(e).overdue ? 'row-bad' : '',
        onRowClick: (e) => openEntry(e),
        onAction: (a, e) => { if (a === 'edit') openEntry(e); if (a === 'dup') openEntry(null, { ...e, date: ctx.today, payments: [], number: '', invRef: '', recurringId: '', recurringYm: '' }); if (a === 'del') del(e); if (a === 'pay') quickPay([e]); },
        onBulk: (k, rows) => { if (k === 'pay') quickPay(rows.filter(e => T(e).balance > 0.0005 && canChange(e) && !e.invRef)); if (k === 'del') bulkDelete(rows, 'the selected entries'); },
        toolbarHtml: [
            ctx.canAdd ? `<button class="btn btn-primary btn-sm" data-tool="add">+ Add ${isExp ? 'expense' : 'income'}</button>` : '',
            isExp && ctx.canAdd ? (invCfg(ctx).on ? '<button class="btn btn-ghost btn-sm" data-tool="invsync">↻ Sync Lab Inventory</button>' : '<button class="btn btn-ghost btn-sm" data-tool="inv">⇩ From Lab Inventory</button>') : '',
            isExp ? '<button class="btn btn-ghost btn-sm" data-tool="rec">↻ Recurring</button>' : '',
            ctx.canAdd ? '<button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import Excel</button>' : '',
            ctx.canDel ? '<button class="btn btn-ghost btn-sm" data-tool="clean">🗑 Clean up…</button>' : ''
        ].join(''),
        onToolbar: (k) => { if (k === 'add') openEntry(null); if (k === 'import') importExcel(); if (k === 'inv') fromInventory(); if (k === 'rec') recurringList(); if (k === 'clean') cleanUp(); if (k === 'invsync') { if (ctx.invSyncNow) { ctx.invSyncNow(); toast('Checking Lab Inventory…', 'info'); } } }
    });
    function refresh() { paintCat(); stats(); invLine(); table.setRows(list()); }
    refresh();
    if (isExp && ctx.canAdd) generateRecurring(true);

    // ---------- Add / edit form ----------
    const BASE_FIELDS = (keep) => [
        { key: 'date', label: 'Date', type: 'date', required: true, span: 1 },
        { key: 'accountId', label: 'Category (account)', type: 'select', required: true, options: ctx.accOptions(K.accType, keep.accountId), span: 1 },
        { key: 'projectId', label: 'Project', type: 'select', required: true, options: ctx.projOptions(keep.projectId), span: 1 },
        { key: 'costCentreId', label: 'Cost centre', type: 'select', placeholder: '— None —', options: ctx.ccOptions(keep.costCentreId), span: 1 },
        { key: K.partyKey, label: K.party, type: 'datalist', options: () => [...new Set([...ctx.partyOptions(K.partyKind).map(p => p.name), ...(isExp ? invSuppliers : [])])].sort(byText).map(n => ({ value: n, label: n })), span: 2, placeholder: 'Type or choose…' },
        { key: 'reference', label: isExp ? 'Invoice / reference no.' : 'Invoice / receipt no.', span: 1 },
        { key: 'description', label: 'Description', span: 3 },
        { key: 'net', label: 'Net amount', type: 'money', required: true, min: 0, span: 1 },
        { key: 'currency', label: 'Currency', type: 'select', required: true, options: ctx.curOptions(), span: 1 },
        { key: 'fxRate', label: `Rate to ${ctx.CFG.baseCurrency}`, type: 'number', step: '0.0001', min: 0, span: 1 },
        { key: 'taxRateId', label: 'Tax rate', type: 'select', placeholder: 'No tax', options: ctx.taxOptions(), span: 1 },
        { key: 'tax', label: 'Tax amount', type: 'money', min: 0, span: 1, help: 'Calculated; you can change it' },
        { key: 'dueDate', label: 'Due date', type: 'date', span: 1 },
        { key: 'notes', label: 'Notes', type: 'textarea', rows: 2, span: 3 }
    ];
    function openEntry(e, copyFrom) {
        const src = e || copyFrom || {};
        const readOnly = !!e && (!ctx.canEdit || ctx.isClosed(e.date));
        if (!e && !ctx.canAdd) return;
        const v = { date: ctx.today, currency: ctx.CFG.baseCurrency, fxRate: 1, taxRateId: '', ...src, projectId: src.projectId || ctx.defaultProject() };
        if (v.tax === undefined) v.tax = '';
        const fromInv = !!(e && e.invRef && !e.invMissing && invCfg(ctx).on);
        const INV_LOCKED = ['date', 'net', 'currency', 'fxRate', 'taxRateId', 'tax', 'dueDate', 'reference', K.partyKey];
        const fields = BASE_FIELDS(v).map(f => ({ ...f, readonly: readOnly || f.readonly || (fromInv && INV_LOCKED.includes(f.key)) }));
        let pays = payList(src).map(p => ({ ...p }));
        let mode = !pays.length ? 'unpaid' : (e && T(e).isPaid && pays.length === 1) ? 'paid' : 'partial';
        const methods = ctx.CFG.paymentMethods;
        const srcOpts = (keep) => ctx.srcOptions(keep);
        const payRO = readOnly || fromInv;
        const m = modal({
            title: e ? `${K.One} ${e.number || ''}${readOnly ? ' (view only)' : ''}` : (copyFrom ? `Duplicate ${K.one}` : `Add ${K.one}`), size: 'lg',
            body: `<form novalidate>${readOnly && e && ctx.isClosed(e.date) ? `<div class="notice">${esc(ctx.closedMsg())}</div>` : ''}${fromInv && !readOnly ? `<div class="notice notice-info">🔗 This expense comes from Lab Inventory invoice <b>${esc(e.reference || '')}</b>${e.invOrder ? ` (order ${esc(e.invOrder)})` : ''}. Its amount, dates and payments follow Lab Inventory — change them there. You can change the category, cost centre, description and notes here.</div>` : ''}${formHtml(fields, v)}
                <div class="bg-pay">
                    <div class="bg-pay-head"><b>${isExp ? 'Payment' : 'Receipt'}</b>
                        <div class="bg-seg" data-mode>${[['unpaid', K.unpaid], ['paid', isExp ? 'Paid in full' : 'Received in full'], ['partial', isExp ? 'Partly paid / several payments' : 'Partly received / several receipts']].map(([k, l]) => `<button type="button" data-m="${k}" class="${mode === k ? 'on' : ''}" ${payRO ? 'disabled' : ''}>${l}</button>`).join('')}</div>
                    </div>
                    <div id="pay-rows"></div>
                    ${payRO ? '' : '<button type="button" class="btn btn-link btn-sm" id="pay-add" hidden>+ Add another payment</button>'}
                </div>
                ${isExp && !e && !readOnly ? `<label class="check bg-repeat"><input type="checkbox" id="rep"> Repeat every month (rent, salaries, subscriptions…) — creates the next months automatically as ${K.unpaid}</label>` : ''}
                <div class="bg-sum" id="en-sum"></div>
                <div class="form-error" hidden></div></form>`,
            footer: readOnly ? '<button class="btn btn-ghost" data-close>Close</button>' : `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>Save ${isExp ? 'expense' : 'income'}</button>`
        });
        const q = (s) => m.q(s);
        const form = q('form');
        const totalNow = () => {
            const net = Number(q('[name=net]').value) || 0;
            const taxEl = q('[name=tax]');
            const tax = taxEl.value === '' ? 0 : Number(taxEl.value) || 0;
            return r3(net + tax);
        };
        const rateOf = () => { const t = ctx.D.taxRates.find(x => x.id === q('[name=taxRateId]').value); return t ? Number(t.rate) || 0 : 0; };
        let taxTouched = v.tax !== '' && v.tax !== undefined && e;
        const recalcTax = () => { if (!taxTouched) { const net = Number(q('[name=net]').value) || 0; q('[name=tax]').value = rateOf() ? r3(net * rateOf() / 100).toFixed(3) : ''; } };
        q('[name=tax]').addEventListener('input', () => { taxTouched = true; summary(); });
        q('[name=net]').addEventListener('input', () => { recalcTax(); syncFull(); summary(); });
        q('[name=taxRateId]').addEventListener('change', () => { taxTouched = false; recalcTax(); syncFull(); summary(); });
        q('[name=currency]').addEventListener('change', () => { q('[name=fxRate]').value = ctx.curRate(q('[name=currency]').value); summary(); });
        q('[name=fxRate]').addEventListener('input', summary);
        q('[name=accountId]').addEventListener('change', summary); q('[name=projectId]').addEventListener('change', summary); q('[name=date]').addEventListener('input', summary);
        const partyIn = q(`[name=${K.partyKey}]`);
        partyIn.addEventListener('change', () => {
            const p = ctx.D.parties.find(x => normName(x.name) === normName(partyIn.value));
            if (p && Number(p.termsDays) > 0 && !q('[name=dueDate]').value) { const d = new Date(q('[name=date]').value + 'T00:00:00'); d.setDate(d.getDate() + Number(p.termsDays)); q('[name=dueDate]').value = d.toISOString().slice(0, 10); }
        });
        if (!e && !copyFrom) recalcTax();

        const rowsEl = q('#pay-rows');
        const rowHtml = (p, i, full) => `<div class="bg-pay-row" data-i="${i}">
            <label><span>${K.paidFrom} *</span><select class="p-src" ${payRO ? 'disabled' : ''}><option value="">Choose…</option>${srcOpts(p.sourceId).map(o => `<option value="${esc(o.value)}" ${o.value === p.sourceId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
            <label><span>Date *</span><input type="date" class="p-date" value="${esc(p.date || q('[name=date]').value || ctx.today)}" ${payRO ? 'disabled' : ''}></label>
            <label ${full ? 'hidden' : ''}><span>Amount *</span><input type="number" step="0.001" min="0" class="p-amt" value="${esc(p.amount ?? '')}" ${payRO ? 'disabled' : ''}></label>
            <label><span>Method</span><select class="p-method" ${payRO ? 'disabled' : ''}>${[...new Set([...(p.method ? [p.method] : []), ...methods])].map(x => `<option ${x === p.method ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
            <label><span>Reference</span><input class="p-ref" value="${esc(p.reference || '')}" placeholder="Cheque / transfer no." ${payRO ? 'disabled' : ''}></label>
            ${!full && !payRO ? '<button type="button" class="icon-btn danger p-del" title="Remove">✕</button>' : ''}
        </div>`;
        const readRows = () => [...rowsEl.querySelectorAll('.bg-pay-row')].map(d => ({ sourceId: d.querySelector('.p-src').value, date: d.querySelector('.p-date').value, amount: Number(d.querySelector('.p-amt').value) || 0, method: d.querySelector('.p-method').value, reference: d.querySelector('.p-ref').value.trim() }));
        const drawRows = () => {
            const addBtn = q('#pay-add');
            if (mode === 'unpaid') { rowsEl.innerHTML = `<p class="muted small">Not ${isExp ? 'paid' : 'received'} yet — it will show as <b>${K.unpaid}</b>${isExp ? ' in the payables list' : ' in receivables'} until you record a ${K.pay.toLowerCase()}.</p>`; if (addBtn) addBtn.hidden = true; return; }
            if (mode === 'paid') { const p = pays[0] || {}; rowsEl.innerHTML = rowHtml({ ...p, amount: totalNow() }, 0, true); if (addBtn) addBtn.hidden = true; return; }
            if (!pays.length) pays = [{ amount: '' }];
            rowsEl.innerHTML = pays.map((p, i) => rowHtml(p, i, false)).join(''); if (addBtn) addBtn.hidden = false;
        };
        const syncFull = () => { if (mode === 'paid') { const a = rowsEl.querySelector('.p-amt'); if (a) a.value = totalNow(); } };
        q('[data-mode]').addEventListener('click', ev => {
            const b = ev.target.closest('[data-m]'); if (!b || payRO) return;
            if (rowsEl.querySelector('.bg-pay-row')) pays = readRows();
            mode = b.dataset.m;
            if (mode === 'paid') pays = [{ ...(pays[0] || {}), amount: totalNow() }];
            q('[data-mode]').querySelectorAll('[data-m]').forEach(x => x.classList.toggle('on', x === b));
            drawRows(); summary();
        });
        rowsEl.addEventListener('input', summary); rowsEl.addEventListener('change', summary);
        rowsEl.addEventListener('click', ev => { if (ev.target.closest('.p-del')) { pays = readRows(); pays.splice(Number(ev.target.closest('.bg-pay-row').dataset.i), 1); drawRows(); summary(); } });
        const addBtn = q('#pay-add');
        if (addBtn) addBtn.addEventListener('click', () => { pays = readRows(); const left = r3(totalNow() - sum(pays.map(p => p.amount))); pays.push({ amount: left > 0 ? left : '', sourceId: (pays[pays.length - 1] || {}).sourceId || '' }); drawRows(); summary(); });
        function summary() {
            const fx = Number(q('[name=fxRate]').value) || 1;
            const net = Number(q('[name=net]').value) || 0, tax = Number(q('[name=tax]').value) || 0, total = r3(net + tax);
            const paid = mode === 'unpaid' ? 0 : mode === 'paid' ? total : r3(sum(readRows().map(p => p.amount)));
            const bal = r3(total - paid);
            const cur = q('[name=currency]').value || ctx.CFG.baseCurrency;
            let left = '';
            if (isExp && q('[name=accountId]').value && q('[name=date]').value) {
                const b = budgetLeft(ctx, q('[name=accountId]').value, q('[name=date]').value, e && e.id, q('[name=projectId]').value);
                if (b) { const after = r3(b.left - (ctx.CFG.expenseBasis === 'net' ? net : total) * fx); left = `<span class="muted">${esc(ctx.projName(q('[name=projectId]').value))} budget left for ${esc((ctx.tools.byId.get(q('[name=accountId]').value) || {}).name || '')} in ${esc(monthLabel(q('[name=date]').value.slice(0, 7)))} after this: <b class="${after < 0 ? 'req' : 'ok'}">${amt(after)}</b></span>`; }
                else left = '<span class="muted small">No budget planned for this category and month.</span>';
            }
            q('#en-sum').innerHTML = `<span>Net <b>${amt(net)}</b></span><span>Tax <b>${amt(tax)}</b></span><span>Total <b>${amt(total)} ${esc(cur)}</b>${cur !== ctx.CFG.baseCurrency ? ` <span class="muted">= ${amt(total * fx)} ${esc(ctx.CFG.baseCurrency)}</span>` : ''}</span><span>${K.paid} <b>${amt(paid)}</b></span><span>Balance <b class="${bal > 0.0005 ? 'req' : ''}">${amt(bal)}</b></span>${left}`;
        }
        drawRows(); summary();
        const err = q('.form-error'); const showErr = (s) => { err.textContent = s; err.hidden = !s; };
        const saveBtn = q('[data-save]');
        if (saveBtn) saveBtn.addEventListener('click', async () => {
            const d = readForm(form, fields);
            const msg = validateRequired(fields, d); if (msg) return showErr(msg);
            if (ctx.isClosed(d.date)) return showErr(ctx.closedMsg());
            if (!(d.net > 0)) return showErr('The net amount must be more than 0.');
            if (d.dueDate && d.dueDate < d.date) return showErr('The due date cannot be before the date.');
            const total = r3((Number(d.net) || 0) + (Number(d.tax) || 0));
            let list2 = [];
            if (fromInv) list2 = payList(e);
            else if (mode === 'paid') { const p = readRows()[0]; list2 = [{ ...p, amount: total }]; }
            if (mode === 'partial') list2 = readRows().filter(p => p.amount || p.sourceId);
            for (const p of (fromInv ? [] : list2)) {
                if (!p.sourceId) return showErr(`Choose "${K.paidFrom}" for every ${K.pay.toLowerCase()}.`);
                if (!(p.amount > 0)) return showErr(`Every ${K.pay.toLowerCase()} needs an amount.`);
                if (!p.date) return showErr(`Every ${K.pay.toLowerCase()} needs a date.`);
                if (ctx.isClosed(p.date)) return showErr(`A ${K.pay.toLowerCase()} is dated in a closed month.`);
            }
            if (!fromInv && mode === 'partial' && !list2.length) return showErr(`Add at least one ${K.pay.toLowerCase()}, or choose "${K.unpaid}".`);
            if (r3(sum(list2.map(p => p.amount))) - total > 0.0005 && !await confirmBox(`The ${K.pay.toLowerCase()}s add up to more than the total. Save anyway?`, { ok: 'Save', tone: 'primary' })) return;
            const taxRate = (ctx.D.taxRates.find(t => t.id === d.taxRateId) || {}).rate || 0;
            const party = ctx.D.parties.find(p => normName(p.name) === normName(d[K.partyKey]));
            saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
            try {
                const id = e ? e.id : ctx.newKey(K.coll);
                const number = e && e.number ? e.number : await ctx.nextNumber(K.kind, d.date);
                const rec = {
                    ...(e || {}), ...d, number, fxRate: Number(d.fxRate) > 0 ? Number(d.fxRate) : 1, tax: d.tax === null ? r3(d.net * taxRate / 100) : d.tax, taxRate: Number(taxRate) || 0,
                    [K.partyId]: party ? party.id : '', payments: list2, ...ctx.stamp(!e)
                };
                if (e) { rec.createdAt = e.createdAt || rec.updatedAt; rec.createdBy = e.createdBy || rec.updatedBy; }
                delete rec.id;
                Object.keys(rec).forEach(k => { if (rec[k] === null || rec[k] === undefined) rec[k] = ''; });
                const upd = { [`${K.coll}/${id}`]: rec };
                if (isExp && !e && q('#rep') && q('#rep').checked) {
                    const rid = ctx.newKey('recurring');
                    upd[`recurring/${rid}`] = { name: d.description || d[K.partyKey] || (ctx.tools.byId.get(d.accountId) || {}).name || 'Recurring expense', projectId: d.projectId, accountId: d.accountId, costCentreId: d.costCentreId || '', vendorName: d.vendorName || '', description: d.description || '', net: d.net, taxRateId: d.taxRateId || '', currency: d.currency, everyMonths: 1, day: Number(d.date.slice(8, 10)), startDate: addMonths(d.date, 1), endDate: '', defaultSourceId: (list2[0] || {}).sourceId || '', paused: false, ...ctx.stamp(true) };
                }
                const st = entryTotals(rec).status;
                await ctx.saveMany(upd, e ? 'Update' : 'Create', `${e ? 'Updated' : 'Added'} ${K.one} ${number} · ${d[K.partyKey] || d.description || ''} · ${amt(total)} ${d.currency} · ${st}${list2.length ? ' from ' + [...new Set(list2.map(p => ctx.srcName(p.sourceId)))].join(', ') : ''}`, number);
                toast(`${K.One} ${number} saved.`);
                m.close();
            } catch (ex) { console.error(ex); showErr('Could not save: ' + (ex.message || ex)); }
            finally { if (saveBtn.isConnected) { saveBtn.disabled = false; saveBtn.textContent = `Save ${isExp ? 'expense' : 'income'}`; } }
        });
    }

    async function del(e) {
        if (ctx.isClosed(e.date)) return toast(ctx.closedMsg(), 'warn', 5000);
        if (!await confirmBox(`Delete ${K.one} ${e.number} (${amt(T(e).totalBase)} ${ctx.CFG.baseCurrency})?${payList(e).length ? `\nIts ${payList(e).length} ${K.pay.toLowerCase()}(s) will be removed from the payment sources too.` : ''}`)) return;
        const upd = { [`${K.coll}/${e.id}`]: null };
        await ctx.saveMany(upd, 'Delete', `Deleted ${K.one} ${e.number} · ${e[K.partyKey] || ''} · ${amt(T(e).totalBase)}`, e.number);
        toast('Deleted.');
    }

    // ---------- Clean up: undo an import, delete selected, delete filtered / all ----------
    const lockedByInv = (e) => !!(e.invRef && !e.invMissing && invCfg(ctx).on);
    function batchOf(e) {
        if (e.importBatch) return e.importBatch;
        // imports made before batches were recorded: same person, same minute, marked "Imported from Excel"
        if (e.notes === 'Imported from Excel' && e.createdAt) return `old_${e.createdBy || ''}_${Math.floor(Number(e.createdAt) / 60000)}`;
        return null;
    }
    function imports() {
        const g = new Map();
        all().forEach(e => { const b = batchOf(e); if (!b) return; const o = g.get(b) || { id: b, rows: [], at: Number(e.importedAt || e.createdAt) || 0, by: e.createdBy || '' }; o.rows.push(e); g.set(b, o); });
        return [...g.values()].sort((a, b) => b.at - a.at);
    }
    async function bulkDelete(rows, what) {
        const closed = rows.filter(e => ctx.isClosed(e.date)), linked = rows.filter(e => !ctx.isClosed(e.date) && lockedByInv(e));
        const go = rows.filter(e => !ctx.isClosed(e.date) && !lockedByInv(e));
        const skipTxt = [closed.length && `${closed.length} in closed months`, linked.length && `${linked.length} linked to Lab Inventory (delete those invoices in Lab Inventory instead)`].filter(Boolean).join(' and ');
        if (!go.length) return toast(`Nothing can be deleted${skipTxt ? ': ' + skipTxt : ''}.`, 'warn', 6000);
        const total = r3(sum(go.map(e => T(e).totalBase)));
        const big = go.length > 20;
        const m = modal({
            title: `Delete ${go.length} ${isExp ? 'expense' : 'income'} entr${go.length === 1 ? 'y' : 'ies'}?`, size: 'sm',
            body: `<p>This permanently deletes ${esc(what)}: <b>${go.length}</b> entr${go.length === 1 ? 'y' : 'ies'}, total <b>${amt(total)} ${esc(ctx.CFG.baseCurrency)}</b>, with their payments. It cannot be undone.</p>
                ${skipTxt ? `<div class="notice">Kept: ${esc(skipTxt)}.</div>` : ''}
                <p class="muted small">Tip: an Excel export of the list first gives you a copy.</p>
                ${big ? `<div class="field"><label>Type <b>DELETE</b> to confirm</label><input id="del-ok" autocomplete="off"></div>` : ''}<div class="form-error" hidden></div>`,
            footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-danger" data-go>Delete ${go.length}</button>`
        });
        m.q('[data-go]').addEventListener('click', async () => {
            if (big && m.q('#del-ok').value.trim().toUpperCase() !== 'DELETE') { const er = m.q('.form-error'); er.textContent = 'Type DELETE to confirm.'; er.hidden = false; return; }
            const btn = m.q('[data-go]'); btn.disabled = true; btn.textContent = 'Deleting…';
            try {
                for (let i = 0; i < go.length; i += 300) {
                    const part = go.slice(i, i + 300), u = {};
                    part.forEach(e => { u[`${K.coll}/${e.id}`] = null; });
                    await ctx.saveMany(u, i === 0 ? 'Delete' : null, i === 0 ? `Deleted ${go.length} ${isExp ? 'expenses' : 'income entries'} (${what}) · total ${amt(total)} · ${go.slice(0, 40).map(e => e.number).join(', ')}${go.length > 40 ? '…' : ''}` : '', `${go.length} entries`);
                }
                table.state.selected.clear();
                toast(`${go.length} deleted.${skipTxt ? ' Kept ' + skipTxt + '.' : ''}`, 'ok', 5000);
                m.close();
            } catch (ex) { console.error(ex); const er = m.q('.form-error'); er.textContent = 'Could not delete: ' + (ex.message || ex); er.hidden = false; btn.disabled = false; btn.textContent = `Delete ${go.length}`; }
        });
    }
    function cleanUp() {
        const imps = imports();
        const shown = table._filtered || list();
        const filtered = shown.length !== all().length;
        const m = modal({
            title: `Clean up ${isExp ? 'expenses' : 'income'}`, size: 'lg',
            body: `<h4>Undo an Excel import</h4>
                ${imps.length ? `<div class="dt-scroll"><table class="table"><thead><tr><th>Imported</th><th>By</th><th class="num">Entries</th><th>Dates in the file</th><th class="num">Total (${esc(ctx.CFG.baseCurrency)})</th><th></th></tr></thead><tbody>
                ${imps.map(b => { const ds = b.rows.map(e => e.date).sort(); return `<tr><td><b>${esc(new Date(b.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</b></td><td>${esc(b.by)}</td><td class="num">${b.rows.length}</td><td>${esc(ds[0])} – ${esc(ds[ds.length - 1])}</td><td class="num">${amt(sum(b.rows.map(e => T(e).totalBase)))}</td><td><button class="btn btn-danger btn-sm" data-undo="${esc(b.id)}">Undo this import</button></td></tr>`; }).join('')}
                </tbody></table></div>` : '<p class="muted">No Excel imports found.</p>'}
                <h4>Delete in bulk</h4>
                <p class="muted small">To delete only some entries, close this window, tick them in the list and press "Delete selected". Use the search and filters (date, category, status…) to narrow the list first.</p>
                <div class="row gap wrap">
                    ${filtered ? `<button class="btn btn-ghost" data-shown>Delete the ${shown.length} entries shown with the current filters</button>` : ''}
                    ${ctx.superAdmin ? `<button class="btn btn-danger" data-all>Delete ALL ${all().length} ${isExp ? 'expenses' : 'income entries'}</button>` : '<span class="muted small">Only the Super Admin can delete everything at once.</span>'}
                </div>`,
            footer: '<button class="btn btn-ghost" data-close>Close</button>'
        });
        m.el.addEventListener('click', ev => {
            const t = ev.target.closest('button'); if (!t) return;
            if (t.dataset.undo) { const b = imps.find(x => x.id === t.dataset.undo); m.close(); bulkDelete(b.rows, `the Excel import of ${new Date(b.at).toLocaleString('en-GB')}`); }
            if (t.matches('[data-shown]')) { m.close(); bulkDelete(shown, 'the entries shown with the current filters'); }
            if (t.matches('[data-all]')) { m.close(); bulkDelete(all(), `all ${isExp ? 'expenses' : 'income entries'}`); }
        });
    }

    // ---------- Record a payment / receipt (one or many entries) ----------
    function quickPay(rows) {
        if (!rows.length) return toast(`Nothing to ${isExp ? 'pay' : 'receive'} in the selection (already ${isExp ? 'paid' : 'received'} or in a closed month).`, 'warn');
        const one = rows.length === 1 ? rows[0] : null;
        const bal = r3(sum(rows.map(e => T(e).balance)));
        formModal({
            title: one ? `${isExp ? 'Pay' : 'Receive'} ${one.number} · ${one[K.partyKey] || ''}` : `${isExp ? 'Mark as paid' : 'Mark as received'} · ${rows.length} entries`, size: 'md',
            values: { date: ctx.today, amount: one ? T(one).balance : '', method: ctx.CFG.paymentMethods[0] || '' },
            fields: [
                { key: 'sourceId', label: K.paidFrom, type: 'select', required: true, options: ctx.srcOptions(), span: 2 },
                { key: 'date', label: 'Date', type: 'date', required: true, span: 1 },
                ...(one ? [{ key: 'amount', label: `Amount (${one.currency || ctx.CFG.baseCurrency})`, type: 'money', required: true, min: 0, span: 1, help: `Balance ${amt(T(one).balance)}` }] : [{ key: 'info', label: 'Amount', type: 'static', html: `Each entry is paid its full balance · total <b>${amt(bal)}</b>`, span: 1 }]),
                { key: 'method', label: 'Method', type: 'select', options: ctx.CFG.paymentMethods, span: 1 },
                { key: 'reference', label: 'Reference', span: 1 }
            ],
            saveLabel: isExp ? 'Record payment' : 'Record receipt',
            onSave: async (d) => {
                if (ctx.isClosed(d.date)) return ctx.closedMsg();
                if (one && !(d.amount > 0)) return 'Enter an amount.';
                const upd = {};
                rows.forEach(e => { const p = payList(e); p.push({ sourceId: d.sourceId, date: d.date, amount: one ? d.amount : T(e).balance, method: d.method || '', reference: d.reference || '' }); upd[`${K.coll}/${e.id}/payments`] = p; upd[`${K.coll}/${e.id}/updatedAt`] = Date.now(); });
                await ctx.saveMany(upd, 'Update', `${isExp ? 'Paid' : 'Received'} ${rows.map(e => e.number).join(', ')} from ${ctx.srcName(d.sourceId)} · ${amt(one ? d.amount : bal)}`, one ? one.number : `${rows.length} entries`);
                table.state.selected.clear();
                toast(`${K.pay} recorded from ${ctx.srcName(d.sourceId)}.`);
            }
        });
    }

    // ---------- Excel import ----------
    function importExcel() {
        const accBy = new Map(); ctx.D.accounts.forEach(a => { accBy.set(normName(a.name), a); if (a.code) accBy.set(String(a.code), a); if (a.nameAr) accBy.set(normName(a.nameAr), a); });
        const srcBy = new Map(ctx.D.sources.map(s => [normName(s.name), s]));
        const ccBy = new Map(ctx.D.costCentres.map(c => [normName(c.name), c]));
        openImport({
            title: `Import ${isExp ? 'expenses' : 'income'}`, templateName: isExp ? 'Budget_expenses' : 'Budget_income',
            note: `Project = BioSenses, AXIOM… (empty = ${ctx.projName(ctx.defaultProject())}). Category = account code or name from Settings. "${K.paidFrom}" = a payment source name; leave it empty for ${K.unpaid}. Amounts in ${ctx.CFG.baseCurrency} unless a currency is given.`,
            fields: [
                { key: 'date', label: 'Date', type: 'date', required: true },
                { key: 'account', label: 'Category', required: true, aliases: ['account', 'category', 'code'] },
                { key: 'net', label: 'Net amount', type: 'number', required: true, aliases: ['amount', 'net'] },
                { key: 'tax', label: 'Tax amount', type: 'number', aliases: ['tax', 'vat'] },
                { key: 'party', label: K.party, aliases: isExp ? ['vendor', 'supplier', 'paid to'] : ['customer', 'payer', 'client'] },
                { key: 'description', label: 'Description', aliases: ['details', 'item'] },
                { key: 'reference', label: 'Reference', aliases: ['invoice', 'invoice no', 'ref'] },
                { key: 'project', label: 'Project', aliases: ['project name', 'company'] },
                { key: 'costCentre', label: 'Cost centre', aliases: ['cost center', 'department'] },
                { key: 'currency', label: 'Currency' },
                { key: 'paidFrom', label: K.paidFrom, aliases: ['source', 'paid from', 'bank', 'wallet', 'received into'] },
                { key: 'paidDate', label: `${K.paid} date`, type: 'date', aliases: ['payment date', 'paid on'] },
                { key: 'method', label: 'Method', aliases: ['payment method'] },
                { key: 'dueDate', label: 'Due date', type: 'date' }
            ],
            validate: (row) => {
                const a = accBy.get(normName(row.account)) || accBy.get(String(row.account).trim());
                if (!a || a.type !== K.accType) return { error: `No ${K.accType} account "${row.account}"` };
                if (!ctx.tools.isLeaf(a.id)) return { error: `"${a.name}" has sub-accounts; use one of them` };
                if (!(row.net > 0)) return { error: 'Net amount must be more than 0' };
                if (ctx.isClosed(row.date)) return { error: 'Date is in a closed month' };
                if (row.paidFrom && !srcBy.get(normName(row.paidFrom))) return { error: `No payment source "${row.paidFrom}"` };
                if (row.project && !ctx.D.projects.some(p => normName(p.name) === normName(row.project))) return { error: `No project "${row.project}"` };
                if (row.costCentre && !ccBy.get(normName(row.costCentre))) return { warning: `Unknown cost centre "${row.costCentre}" (left empty)` };
                if (row.currency && !ctx.D.currencies.some(c => c.code === String(row.currency).toUpperCase().trim())) return { error: `Unknown currency ${row.currency}` };
                return {};
            },
            onCommit: async (rows) => {
                const byYear = {};
                rows.forEach(rw => { const y = rw.date.slice(0, 4); byYear[y] = (byYear[y] || 0) + 1; });
                const startAt = {};
                for (const [y, n] of Object.entries(byYear)) { const res = await runTransaction(r(`${ctx.base}/counters/${K.kind}/${y}`), (c) => (Number(c) || 0) + n); startAt[y] = res.snapshot.val() - n; }
                const upd = {}; const pre = isExp ? ctx.CFG.expensePrefix : ctx.CFG.incomePrefix;
                const importBatch = `imp_${Date.now()}`, importedAt = Date.now();
                rows.forEach(rw => {
                    const y = rw.date.slice(0, 4); const no = `${pre}-${y}-${String(++startAt[y]).padStart(4, '0')}`;
                    const a = accBy.get(normName(rw.account)) || accBy.get(String(rw.account).trim());
                    const cur = rw.currency ? String(rw.currency).toUpperCase().trim() : ctx.CFG.baseCurrency;
                    const net = r3(rw.net), tax = r3(rw.tax || 0);
                    const s = rw.paidFrom ? srcBy.get(normName(rw.paidFrom)) : null;
                    const party = ctx.D.parties.find(p => normName(p.name) === normName(rw.party));
                    upd[`${K.coll}/${ctx.newKey(K.coll)}`] = { number: no, date: rw.date, projectId: (ctx.D.projects.find(p => normName(p.name) === normName(rw.project)) || {}).id || ctx.defaultProject(), accountId: a.id, costCentreId: (ccBy.get(normName(rw.costCentre)) || {}).id || '', [K.partyKey]: rw.party || '', [K.partyId]: party ? party.id : '', description: rw.description || '', reference: rw.reference || '',
                        net, tax, taxRate: net ? Math.round(tax / net * 10000) / 100 : 0, taxRateId: '', currency: cur, fxRate: ctx.curRate(cur), dueDate: rw.dueDate || '', notes: 'Imported from Excel', importBatch, importedAt,
                        payments: s ? [{ sourceId: s.id, date: rw.paidDate || rw.date, amount: r3(net + tax), method: rw.method || '', reference: '' }] : [], ...ctx.stamp(true) };
                });
                await ctx.saveMany(upd, 'Import', `Imported ${rows.length} ${isExp ? 'expenses' : 'income entries'} from Excel (batch ${importBatch})`);
                return { added: rows.length, updated: 0, skipped: 0 };
            }
        });
    }

    // ---------- From Lab Inventory invoices ----------
    async function fromInventory() {
        let inv, sups;
        try { [inv, sups] = await Promise.all([get(r('apps/inventory/invoices')), get(r('apps/inventory/suppliers'))]); }
        catch (ex) { return toast('Your role cannot read Lab Inventory invoices. Ask the Super Admin for Lab Inventory view access.', 'warn', 6000); }
        const invoices = Object.entries(inv.val() || {}).map(([id, x]) => ({ id, ...x })).filter(x => x && Number(x.amount) > 0);
        const supName = (id, txt) => ((sups.val() || {})[id] || {}).name || txt || '';
        const imported = new Map(ctx.D.expenses.filter(x => x.invRef).map(x => [x.invRef, x]));
        const invPays = (x) => (Array.isArray(x.payments) ? x.payments : Object.values(x.payments || {})).filter(Boolean);
        const fresh = invoices.filter(x => !imported.has(x.id) && !ctx.isClosed(x.invoiceDate)).sort((a, b) => String(b.invoiceDate).localeCompare(String(a.invoiceDate)));
        const changed = invoices.filter(x => { const ex = imported.get(x.id); return ex && !ctx.isClosed(ex.date) && (r3(sum(invPays(x).map(p => p.amount))) !== r3(sum(payList(ex).map(p => p.amount))) || r3(x.amount) !== r3(ex.net)); });
        const defAcc = ctx.D.accounts.find(a => a.id === 'acc_5200') ? 'acc_5200' : '';
        const m = modal({
            title: 'Expenses from Lab Inventory invoices', size: 'xl',
            body: `<p class="muted">Supplier invoices recorded in Lab Inventory can be added here as expenses, with the payments already made. Each invoice is added once; later payments can be brought over with "Update".</p>
                <div class="form-grid">
                    <div class="field span-1"><label>Category</label><select id="iv-acc">${ctx.accOptions('expense').map(o => `<option value="${esc(o.value)}" ${o.value === defAcc ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
                    <div class="field span-1"><label>Cost centre</label><select id="iv-cc"><option value="">— None —</option>${ctx.ccOptions().map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select></div>
                    <div class="field span-1"><label>Payments were made from *</label><select id="iv-src"><option value="">Choose…</option>${ctx.srcOptions().map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select></div>
                </div>
                <h4>New invoices (${fresh.length})</h4>
                <div class="dt-scroll" style="max-height:320px"><table class="table"><thead><tr><th class="col-check"><input type="checkbox" id="iv-all" checked></th><th>Invoice</th><th>Date</th><th>Supplier</th><th class="num">Amount</th><th class="num">Paid in Inventory</th></tr></thead><tbody>
                ${fresh.map(x => `<tr><td class="col-check"><input type="checkbox" data-iv="${esc(x.id)}" checked></td><td><b>${esc(x.invoiceNumber || '—')}</b></td><td>${esc(x.invoiceDate || '')}</td><td>${esc(supName(x.supplierId, x.supplierText))}</td><td class="num">${amt(x.amount)}</td><td class="num">${amt(sum(invPays(x).map(p => p.amount)))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty-row">Every Inventory invoice is already here.</td></tr>'}
                </tbody></table></div>
                ${changed.length ? `<h4>Changed in Inventory since they were added (${changed.length})</h4><label class="check"><input type="checkbox" id="iv-upd" checked> Update amount and payments of: ${changed.map(x => esc(x.invoiceNumber || x.id)).join(', ')}</label>` : ''}
                <div class="form-error" hidden></div>`,
            footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-go>Add selected</button>`
        });
        m.q('#iv-all').addEventListener('change', ev => m.qa('[data-iv]').forEach(c => { c.checked = ev.target.checked; }));
        m.q('[data-go]').addEventListener('click', async () => {
            const err = m.q('.form-error');
            const pick = m.qa('[data-iv]:checked').map(c => fresh.find(x => x.id === c.dataset.iv));
            const doUpd = m.q('#iv-upd') && m.q('#iv-upd').checked ? changed : [];
            const src = m.q('#iv-src').value, acc = m.q('#iv-acc').value;
            if (!pick.length && !doUpd.length) { err.textContent = 'Nothing selected.'; err.hidden = false; return; }
            if (!acc) { err.textContent = 'Choose the category.'; err.hidden = false; return; }
            if (!src && [...pick, ...doUpd].some(x => invPays(x).length)) { err.textContent = 'Choose where the payments were made from.'; err.hidden = false; return; }
            const upd = {};
            const byYear = {}; pick.forEach(x => { const y = String(x.invoiceDate || ctx.today).slice(0, 4); byYear[y] = (byYear[y] || 0) + 1; });
            const startAt = {};
            for (const [y, n] of Object.entries(byYear)) { const res = await runTransaction(r(`${ctx.base}/counters/expense/${y}`), (c) => (Number(c) || 0) + n); startAt[y] = res.snapshot.val() - n; }
            const mapPays = (x, old) => invPays(x).map((p, i) => ({ sourceId: (old && old[i] && old[i].sourceId) || src, date: p.date || x.invoiceDate, amount: r3(p.amount), method: p.method || '', reference: p.reference || '' }));
            pick.forEach(x => {
                const date = x.invoiceDate || ctx.today, y = date.slice(0, 4);
                upd[`expenses/${ctx.newKey('expenses')}`] = { number: `${ctx.CFG.expensePrefix}-${y}-${String(++startAt[y]).padStart(4, '0')}`, date, projectId: ctx.defaultProject(), accountId: acc, costCentreId: m.q('#iv-cc').value || '', vendorName: supName(x.supplierId, x.supplierText), vendorId: '',
                    description: x.notes || 'Lab Inventory invoice', reference: x.invoiceNumber || '', net: r3(x.amount), tax: 0, taxRate: 0, taxRateId: '', currency: ctx.CFG.baseCurrency, fxRate: 1, dueDate: x.dueDate || '', invRef: x.id, notes: 'From Lab Inventory', payments: mapPays(x), ...ctx.stamp(true) };
            });
            doUpd.forEach(x => { const ex = imported.get(x.id); upd[`expenses/${ex.id}/net`] = r3(x.amount); upd[`expenses/${ex.id}/payments`] = mapPays(x, payList(ex)); upd[`expenses/${ex.id}/updatedAt`] = Date.now(); });
            await ctx.saveMany(upd, 'Import', `Added ${pick.length} expenses from Lab Inventory invoices${doUpd.length ? `, updated ${doUpd.length}` : ''}`);
            toast(`${pick.length} added${doUpd.length ? `, ${doUpd.length} updated` : ''}.`);
            m.close();
        });
    }

    // ---------- Recurring expenses ----------
    async function generateRecurring(silent) {
        const keys = new Set(ctx.D.expenses.filter(x => x.recurringId).map(x => `${x.recurringId}_${x.recurringYm}`));
        const due = ctx.D.recurring.flatMap(rc => recurringDue(rc, ctx.today, keys).filter(d => !ctx.isClosed(d.date)).map(d => ({ rc, ...d })));
        if (!due.length) { if (!silent) toast('Nothing is due.'); return; }
        const upd = {};
        for (const { rc, ym, date } of due) {
            const no = await ctx.nextNumber('expense', date);
            const tr = (ctx.D.taxRates.find(t => t.id === rc.taxRateId) || {}).rate || 0;
            // fixed key per template and month, so two people opening the app at once cannot create it twice
            upd[`expenses/rec_${rc.id}_${ym.replace('-', '')}`] = { number: no, date, projectId: ctx.projOf(rc), accountId: rc.accountId, costCentreId: rc.costCentreId || '', vendorName: rc.vendorName || '', vendorId: '', description: rc.description || rc.name, reference: '', net: r3(rc.net), taxRate: tr, tax: r3(rc.net * tr / 100), taxRateId: rc.taxRateId || '', currency: rc.currency || ctx.CFG.baseCurrency, fxRate: ctx.curRate(rc.currency || ctx.CFG.baseCurrency), dueDate: date, recurringId: rc.id, recurringYm: ym, notes: `Recurring: ${rc.name}`, payments: [], ...ctx.stamp(true) };
        }
        await ctx.saveMany(upd, 'Create', `Created ${due.length} recurring expense(s) for ${[...new Set(due.map(d => monthLabel(d.ym)))].join(', ')}`);
        toast(`${due.length} recurring expense(s) added as ${K.unpaid}.`, 'info', 5000);
    }
    function recurringList() {
        const draw = () => `<p class="muted">Each template creates an ${K.unpaid} expense on its day every month (or every few months). Open the expense to record the payment.</p>
            <div class="dt-scroll"><table class="table"><thead><tr><th>Name</th><th>Project</th><th>Category</th><th class="num">Net</th><th>Every</th><th>From – to</th><th>Default source</th><th>Status</th><th class="col-actions"></th></tr></thead><tbody>
            ${ctx.D.recurring.sort((a, b) => byText(a.name, b.name)).map(x => `<tr><td><b>${esc(x.name)}</b><div class="muted small">${esc(x.vendorName || '')}</div></td><td>${esc(ctx.projName(ctx.projOf(x)))}</td><td>${esc((ctx.tools.byId.get(x.accountId) || {}).name || '')}</td><td class="num">${amt(x.net)} ${esc(x.currency || '')}</td><td>${Number(x.everyMonths) > 1 ? `${esc(x.everyMonths)} months` : 'Month'} · day ${esc(x.day)}</td><td>${esc(x.startDate || '')} – ${esc(x.endDate || 'no end')}</td><td>${esc(ctx.srcName(x.defaultSourceId))}</td><td>${x.paused ? badge('Paused', 'gray') : badge('Active', 'green')}</td>
                <td class="col-actions">${ctx.canEdit ? `<button class="icon-btn" data-rc-edit="${esc(x.id)}" title="Edit">✎</button>` : ''}${ctx.canDel ? `<button class="icon-btn danger" data-rc-del="${esc(x.id)}" title="Delete">🗑</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="empty-row">No recurring expenses yet. Tick "Repeat every month" when adding an expense, or add one here.</td></tr>'}
            </tbody></table></div>`;
        const m = modal({ title: 'Recurring expenses', size: 'xl', body: `<div id="rc-body">${draw()}</div>`, footer: `${ctx.canAdd ? '<button class="btn btn-ghost" data-rc-run>Create what is due now</button><button class="btn btn-primary" data-rc-add>+ Recurring expense</button>' : ''}<button class="btn btn-ghost" data-close>Close</button>` });
        const redraw = () => { m.q('#rc-body').innerHTML = draw(); };
        m.el.addEventListener('click', async ev => {
            const t = ev.target.closest('button'); if (!t) return;
            if (t.matches('[data-rc-add]')) editRecurring(null, redraw);
            if (t.dataset.rcEdit) editRecurring(ctx.D.recurring.find(x => x.id === t.dataset.rcEdit), redraw);
            if (t.dataset.rcDel) { const x = ctx.D.recurring.find(y => y.id === t.dataset.rcDel); if (x && await confirmBox(`Delete the recurring expense "${x.name}"? Expenses already created stay.`)) { await ctx.save(`recurring/${x.id}`, null, 'Delete', `Deleted recurring expense ${x.name}`, x.name); setTimeout(redraw, 50); } }
            if (t.matches('[data-rc-run]')) { await generateRecurring(false); setTimeout(redraw, 50); }
        });
    }
    function editRecurring(x, after) {
        formModal({
            title: x ? `Edit ${x.name}` : 'New recurring expense', size: 'md',
            values: x ? { ...x, projectId: ctx.projOf(x) } : { everyMonths: 1, day: 1, startDate: ctx.today, currency: ctx.CFG.baseCurrency, paused: false, projectId: ctx.defaultProject() },
            fields: [
                { key: 'name', label: 'Name', required: true, span: 2, placeholder: 'e.g. Lab rent' },
                { key: 'accountId', label: 'Category', type: 'select', required: true, options: ctx.accOptions('expense', x && x.accountId), span: 1 },
                { key: 'projectId', label: 'Project', type: 'select', required: true, options: ctx.projOptions(x && x.projectId), span: 1 },
                { key: 'vendorName', label: 'Vendor', span: 1 }, { key: 'costCentreId', label: 'Cost centre', type: 'select', placeholder: '— None —', options: ctx.ccOptions(), span: 1 },
                { key: 'net', label: 'Net amount', type: 'money', required: true, min: 0, span: 1 },
                { key: 'currency', label: 'Currency', type: 'select', options: ctx.curOptions(), span: 1 }, { key: 'taxRateId', label: 'Tax rate', type: 'select', placeholder: 'No tax', options: ctx.taxOptions(), span: 1 },
                { key: 'everyMonths', label: 'Every (months)', type: 'number', min: 1, max: 12, required: true, span: 1 },
                { key: 'day', label: 'Day of month', type: 'number', min: 1, max: 28, required: true, span: 1 },
                { key: 'defaultSourceId', label: 'Usually paid from', type: 'select', placeholder: '—', options: ctx.srcOptions(), span: 1 },
                { key: 'startDate', label: 'First month', type: 'date', required: true, span: 1 }, { key: 'endDate', label: 'Last month (optional)', type: 'date', span: 1 },
                { key: 'description', label: 'Description', span: 3 }, { key: 'paused', label: 'Paused', type: 'checkbox', span: 3 }
            ],
            onSave: async (d) => {
                if (!(d.net > 0)) return 'The amount must be more than 0.';
                const id = x ? x.id : ctx.newKey('recurring');
                const rec = { ...(x || {}), ...d, ...ctx.stamp(!x) }; delete rec.id;
                Object.keys(rec).forEach(k => { if (rec[k] === null || rec[k] === undefined) rec[k] = ''; });
                await ctx.save(`recurring/${id}`, rec, x ? 'Update' : 'Create', `${x ? 'Updated' : 'Added'} recurring expense ${d.name}`, d.name);
                setTimeout(after, 50);
            }
        });
    }

    // opened from the Ledger: show that entry
    if (ctx.openRec && ctx.openRec.tab === tab) { const e = all().find(x => x.id === ctx.openRec.id); ctx.openRec = null; if (e) setTimeout(() => openEntry(e), 0); }
    return { update: refresh, invStatus: invLine };
}

// Used by tests and Excel templates.
export const _internals = { parseDate, ymOf };
