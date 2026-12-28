// Lab Inventory: one supplier list, disposables price comparison, kits stock, orders (auto numbers), invoices with payments and files.
// Data: apps/inventory/{ suppliers, disposables, kits, disposableStock, orders, invoices, files, counters/orderNumber/<year> }
// Kits and Disposables (stock) work the same way: one shared builder below (STOCKS), only the names differ.
// An order can have several invoices (e.g. "1st of 4 payments"); each invoice can have several payments.
import { ddOptions, ddItems } from '../../core/dropdowns.js';
import { r, update, onValue, push, get, set, runTransaction, appPath, bulkUpdate, storage, storageRef, uploadBytes, getDownloadURL, deleteObject } from '../../core/firebase.js';
import { can, tabAllowed, actor } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, fmtMoney, fmtInt, round3, todayStr, objToList, normalizePhone, normName, byText, daysBetween, CURRENCY } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, tabBar, pageHeader, statCards, badge, wireMultis } from '../../core/ui.js';
import { openImport } from '../../core/importer.js';
import { audit, stamp } from '../../core/store.js';

const MOD = 'Lab Inventory';
// Starting values only: the lists now live in Administration → Dropdown lists (core/dropdowns.js)
const UOMS = ['Cartilage', 'Bottle %', 'WELL', 'STRIP', 'Slide', 'Bottle 8 ML', 'Bottle 15 ML', 'Bottle 25 ML', 'Bottle 30 ML', 'Bottle 40 ML', 'Bottle 60 ML', 'Bottle 80 ML', 'Bottle 100 ML', 'Box', 'Tube', 'Kit', 'Piece', 'Pack'];
const ORDER_STATUSES = ['Pending Submission', 'Submitted', 'Delayed', 'Completed', 'Cancelled'];
const METHODS = ['Bank Transfer', 'CliQ', 'Cheque', 'Cash', 'Credit Card', 'Other'];
// Month and Year filters next to a date filter (e.g. Month: Jan + Year: 2026)
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monthYearCols(dateKey, rowsFn) {
    const d = (x) => String(x[dateKey] || '');
    return [
        { key: dateKey + '_month', label: 'Month', hidden: true, filter: true, filterLabel: 'All months', value: x => /^\d{4}-\d{2}/.test(d(x)) ? MONTH_NAMES[Number(d(x).slice(5, 7)) - 1] : '', filterOptions: () => MONTH_NAMES },
        { key: dateKey + '_year', label: 'Year', hidden: true, filter: true, filterLabel: 'All years', value: x => /^\d{4}/.test(d(x)) ? d(x).slice(0, 4) : '',
          filterOptions: () => [...new Set(rowsFn().map(x => d(x).slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort().reverse() }
    ];
}
const TABS = [['comparison', 'Disposables comparison'], ['suppliers', 'Suppliers'], ['kits', 'Kits'], ['dispStock', 'Disposables'], ['orders', 'Orders'], ['invoices', 'Invoices']];
// Stock lists: tab key → database section, the field that links orders to them, and the words used on screen
const STOCKS = {
    kits: { node: 'kits', ids: 'kitIds', one: 'kit', One: 'Kit', many: 'kits', Many: 'Kits', export: 'Kits_inventory', template: 'Kits' },
    dispStock: { node: 'disposableStock', ids: 'stockDisposableIds', one: 'disposable', One: 'Disposable', many: 'disposables', Many: 'Disposables', export: 'Disposables_inventory', template: 'Disposables' }
};
const MAX_DB_FILE = 3 * 1024 * 1024, MAX_FILE = 15 * 1024 * 1024;

export function mount(el) {
    const tabs = TABS.filter(([k]) => tabAllowed('labInventory', k));
    if (!tabs.length) { el.innerHTML = '<div class="card">Your role cannot see any Lab Inventory tab.</div>'; return; }
    let tab = tabs.find(t => t[0] === 'orders') ? 'orders' : tabs[0][0];
    let D = { suppliers: [], disposables: [], kits: [], disposableStock: [], orders: [], invoices: [] };
    let table = null, builtFor = '';
    const canAdd = can('labInventory', 'add'), canEdit = can('labInventory', 'edit'), canDel = can('labInventory', 'delete');
    const base = appPath('inventory');
    const $ = (s) => el.querySelector(s);

    el.innerHTML = `${pageHeader({ title: 'Lab Inventory', subtitle: 'Suppliers, prices, stock, orders, invoices and payments', icon: '📦' })}
        <div id="iv-tabs"></div><div id="iv-stats"></div><div class="card"><div id="iv-body"></div></div>`;
    $('#iv-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; render(); } });

    const unsub = onValue(r(base), s => {
        const v = s.val() || {};
        D = { suppliers: objToList(v.suppliers), disposables: objToList(v.disposables), kits: objToList(v.kits), disposableStock: objToList(v.disposableStock), orders: objToList(v.orders), invoices: objToList(v.invoices) };
        render(true);
    }, e => toast('Cannot load inventory: ' + e.message, 'err'));

    // ---------- helpers ----------
    const sup = (id) => D.suppliers.find(s => s.id === id);
    const supName = (id, fallback = '') => (sup(id) || {}).name || fallback || '';
    const suppliersSorted = () => [...D.suppliers].sort((a, b) => byText(a.name, b.name));
    const supOptions = () => suppliersSorted().map(s => ({ value: s.id, label: s.pocName ? `${s.name} (${s.pocName})` : s.name }));
    const kitName = (id) => (D.kits.find(k => k.id === id) || {}).name || '';
    const dispName = (id) => (D.disposables.find(k => k.id === id) || {}).name || '';
    const stockDispName = (id) => (D.disposableStock.find(k => k.id === id) || {}).name || '';
    const orderItems = (o) => [...(o.kitIds || []).map(kitName), ...(o.stockDisposableIds || []).map(stockDispName), ...(o.disposableIds || []).map(dispName)].filter(Boolean);
    const orderItemsText = (o) => orderItems(o).join(', ') || o.itemsText || '';
    const payments = (inv) => (Array.isArray(inv.payments) ? inv.payments : Object.values(inv.payments || {})).filter(Boolean);
    function totals(inv) {
        const amount = round3(inv.amount), paid = round3(payments(inv).reduce((s, p) => s + (Number(p.amount) || 0), 0)), balance = round3(amount - paid);
        const status = paid <= 0 ? 'Unpaid' : balance > 0 ? 'Partially Paid' : balance === 0 ? 'Paid' : 'Overpaid';
        const last = payments(inv).map(p => p.date).filter(Boolean).sort().pop() || '';
        return { amount, paid, balance, status, last, overdue: !!inv.dueDate && inv.dueDate < todayStr() && balance > 0 };
    }
    const payBadge = (t) => badge(t.status, { Unpaid: 'red', 'Partially Paid': 'amber', Paid: 'green', Overpaid: 'blue' }[t.status]) + (t.overdue ? ' ' + badge('Overdue', 'solid-red') : '');
    const orderInvoices = (oid) => D.invoices.filter(i => i.orderId === oid);
    const orderLabel = (o) => `${o.orderNumber || '(no number)'} — ${o.orderDate || ''} — ${supName(o.supplierId, o.supplierText)} — ${orderItemsText(o).slice(0, 80)}`;
    const isLow = (k) => Number(k.currentQty || 0) < Number(k.minQty || 0);
    // ---- Inventory value: unit cost (per UOM) × current quantity
    const costOf = (k) => Number(k.unitCost) > 0 ? Number(k.unitCost) : 0;
    const valueOf = (k) => round3(Math.max(0, Number(k.currentQty) || 0) * costOf(k));
    const restockOf = (k) => isLow(k) ? round3((Number(k.minQty || 0) - Math.max(0, Number(k.currentQty) || 0)) * costOf(k)) : 0;

    function renderStats() {
        const inv = D.invoices.map(totals);
        const openOrders = D.orders.filter(o => !['Completed', 'Cancelled'].includes(o.status));
        $('#iv-stats').innerHTML = statCards([
            { label: 'Open orders', value: openOrders.length, sub: `${openOrders.filter(o => o.expectedArrival && o.expectedArrival < todayStr()).length} past expected arrival` },
            { label: 'Kits below minimum', value: D.kits.filter(isLow).length, tone: 'red' },
            { label: 'Disposables below minimum', value: D.disposableStock.filter(isLow).length, tone: 'red' },
            (() => { const all = [...D.kits, ...D.disposableStock], kv = D.kits.reduce((a, k) => a + valueOf(k), 0), dv = D.disposableStock.reduce((a, k) => a + valueOf(k), 0), nc = all.filter(k => !costOf(k)).length;
                return { label: 'Inventory value', value: fmtMoney(kv + dv), tone: 'blue', sub: `Kits ${fmtMoney(kv, false)} · Disposables ${fmtMoney(dv, false)}${nc ? ` · ${nc} item${nc === 1 ? '' : 's'} without unit cost` : ''}` }; })(),
            (() => { const low = [...D.kits, ...D.disposableStock].filter(isLow), nc = low.filter(k => !costOf(k)).length;
                return { label: 'Cost to restock', value: fmtMoney(low.reduce((a, k) => a + restockOf(k), 0)), tone: 'amber', sub: `${low.length} item${low.length === 1 ? '' : 's'} below minimum${nc ? ` · ${nc} without unit cost` : ''}` }; })(),
            { label: 'Total invoiced', value: fmtMoney(inv.reduce((s, t) => s + t.amount, 0)), tone: 'violet' },
            { label: 'Outstanding', value: fmtMoney(inv.reduce((s, t) => s + Math.max(t.balance, 0), 0)), tone: 'amber', sub: `${inv.filter(t => t.overdue).length} overdue invoice(s)` },
            { label: 'Suppliers', value: D.suppliers.length, tone: 'green' }
        ]);
    }

    function render(dataOnly) {
        $('#iv-tabs').innerHTML = tabBar(tabs.map(([k, l]) => [k, l, STOCKS[k] ? D[STOCKS[k].node].filter(isLow).length || undefined : undefined]), tab);
        renderStats();
        if (!dataOnly || builtFor !== tab || !table) { builtFor = tab; ({ comparison: buildComparison, suppliers: buildSuppliers, kits: () => buildStock(STOCKS.kits), dispStock: () => buildStock(STOCKS.dispStock), orders: buildOrders, invoices: buildInvoices })[tab](); }
        else if (tab === 'comparison') { const sig = suppliersSorted().map(s => s.id).join(); if (sig !== table._sig) buildComparison(); }
        table.setRows({ comparison: D.disposables, suppliers: D.suppliers, kits: D.kits, dispStock: D.disposableStock, orders: D.orders, invoices: D.invoices }[tab]);
    }

    // ================= Disposables comparison =================
    function buildComparison() {
        const sups = suppliersSorted().filter(s => D.disposables.some(d => d.prices && d.prices[s.id]));
        const cell = (d, s) => { const p = d.prices && d.prices[s.id]; return p ? { uom: p.uom || '', price: p.price ?? null } : null; };
        const best = (d) => { const ps = sups.map(s => ({ s, c: cell(d, s) })).filter(x => x.c && x.c.price > 0); return ps.sort((a, b) => a.c.price - b.c.price)[0]; };
        table = new DataTable($('#iv-body'), {
            exportName: 'Disposables_comparison', initialSort: { key: 'name', dir: 'asc' }, searchPlaceholder: 'Search items…',
            columns: [
                { key: 'name', label: 'Item', tdClass: 'wide', render: d => `<b>${esc(d.name)}</b>` },
                ...sups.map(s => ({ key: 's_' + s.id, label: s.name, type: 'money', value: d => (cell(d, s) || {}).price ?? null,
                    render: d => { const c = cell(d, s); if (!c) return '<span class="muted">–</span>'; const b = best(d); return `${c.price !== null ? `<b>${fmtMoney(c.price, false)}</b>` : '–'}<div class="muted small">${esc(c.uom)}</div>${b && b.s.id === s.id && sups.filter(x => (cell(d, x) || {}).price > 0).length > 1 ? badge('Best', 'green') : ''}`; },
                    exportValue: d => { const c = cell(d, s); return c ? `${c.price ?? ''}${c.uom ? ' / ' + c.uom : ''}` : ''; } })),
                { key: 'best', label: 'Best supplier', filter: true, value: d => (best(d) || { s: {} }).s.name || '' }
            ],
            selectable: canDel, bulkActions: canDel ? [{ key: 'delete', label: 'Delete selected', tone: 'danger' }] : [],
            onBulk: (k, rows) => delMany('disposables', rows, 'disposable'),
            toolbarHtml: canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ Add item</button><button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>' : '',
            onToolbar: t => t === 'add' ? editDisposable(null) : importDisposables(),
            onRowClick: canEdit ? editDisposable : null,
            rowActions: () => [canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: (a, d) => a === 'edit' ? editDisposable(d) : delMany('disposables', [d], 'disposable')
        });
        table._sig = suppliersSorted().map(s => s.id).join();
    }

    function editDisposable(d) {
        const sups = suppliersSorted();
        const fields = [{ key: 'name', label: 'Item description', required: true, span: 3 },
            { key: '_h', type: 'static', label: `Price per supplier (${CURRENCY}). Leave empty if the supplier does not offer it.`, span: 3, html: '' },
            ...sups.flatMap(s => [{ key: 'u_' + s.id, label: `${s.name} — UOM`, placeholder: 'e.g. Box of 100' }, { key: 'p_' + s.id, label: `${s.name} — price`, type: 'money', min: 0, span: 2 }])];
        const values = d ? { name: d.name, ...Object.fromEntries(sups.flatMap(s => { const p = (d.prices || {})[s.id] || {}; return [['u_' + s.id, p.uom || ''], ['p_' + s.id, p.price ?? '']]; })) } : {};
        formModal({
            title: d ? `Edit — ${d.name}` : 'Add disposable item', fields, values, size: 'lg',
            onSave: async (x) => {
                if (D.disposables.some(o => normName(o.name) === normName(x.name) && (!d || o.id !== d.id))) return 'An item with this name already exists.';
                const prices = {};
                sups.forEach(s => { const u = x['u_' + s.id], p = x['p_' + s.id]; if (u || (p !== null && p !== undefined)) prices[s.id] = { uom: u || '', ...(p !== null && p !== undefined ? { price: round3(p) } : {}) }; });
                const id = d ? d.id : push(r(base + '/disposables')).key;
                await update(r(`${base}/disposables/${id}`), { name: x.name.trim(), prices, ...stamp(!d) });
                audit(MOD, d ? 'Update' : 'Create', `${d ? 'Updated' : 'Added'} disposable ${x.name}`, x.name);
                toast('Saved.');
            }
        });
    }

    function importDisposables() {
        const sups = suppliersSorted();
        openImport({
            title: 'Import disposables and prices', uniqueKey: 'name', templateName: 'Disposables',
            note: 'One row per item. For each supplier there are two columns: "<supplier> UOM" and "<supplier> Price". Supplier names must match the Suppliers tab.',
            fields: [{ key: 'name', label: 'Item', required: true, aliases: ['item description', 'description', 'name'] },
                ...sups.flatMap(s => [{ key: 'u_' + s.id, label: `${s.name} UOM` }, { key: 'p_' + s.id, label: `${s.name} Price`, type: 'number' }])],
            modes: [{ value: 'upsert', label: 'Add new items and update prices of existing ones' }, { value: 'add', label: 'Add new items only' }],
            onCommit: async (rows, mode) => {
                const byName = new Map(D.disposables.map(d => [normName(d.name), d]));
                const upd = {}; let added = 0, updated = 0, skipped = 0;
                rows.forEach(row => {
                    const ex = byName.get(normName(row.name));
                    if (ex && mode === 'add') { skipped++; return; }
                    const id = ex ? ex.id : push(r(base + '/disposables')).key;
                    if (!ex) upd[`${base}/disposables/${id}`] = { name: row.name, prices: {}, ...stamp(true) };
                    sups.forEach(s => {
                        const u = row['u_' + s.id], p = row['p_' + s.id];
                        if (!u && (p === null || p === undefined)) return;
                        const val = { uom: u || ((ex && ex.prices && ex.prices[s.id]) || {}).uom || '', ...(p !== null && p !== undefined ? { price: round3(p) } : {}) };
                        if (ex) upd[`${base}/disposables/${id}/prices/${s.id}`] = val; else upd[`${base}/disposables/${id}`].prices[s.id] = val;
                    });
                    ex ? updated++ : added++;
                });
                await bulkUpdate(upd);
                audit(MOD, 'Import', `Imported disposables: ${added} added, ${updated} updated`);
                return { added, updated, skipped };
            }
        });
    }

    // ================= Suppliers =================
    function buildSuppliers() {
        const outstanding = (id) => D.invoices.filter(i => i.supplierId === id).reduce((s, i) => s + Math.max(totals(i).balance, 0), 0);
        table = new DataTable($('#iv-body'), {
            exportName: 'Suppliers', initialSort: { key: 'name', dir: 'asc' },
            columns: [
                { key: 'name', label: 'Supplier', render: s => `<b>${esc(s.name)}</b>${(s.aliases || []).length ? `<div class="muted small">Also: ${esc(s.aliases.join(', '))}</div>` : ''}` },
                { key: 'pocName', label: 'Contact person' },
                { key: 'mobile', label: 'Mobile', render: s => s.mobile ? `${esc(s.mobile)} ${normalizePhone(s.mobile).value ? `<a href="https://wa.me/${normalizePhone(s.mobile).value}" target="_blank" rel="noopener" title="WhatsApp">💬</a>` : ''}` : '' },
                { key: 'otherContacts', label: 'Other contacts', hidden: true },
                { key: 'kits', label: 'Kits', type: 'number', value: s => D.kits.filter(k => k.supplierId === s.id).length },
                { key: 'dispStock', label: 'Disposables', type: 'number', value: s => D.disposableStock.filter(k => k.supplierId === s.id).length },
                { key: 'orders', label: 'Orders', type: 'number', value: s => D.orders.filter(o => o.supplierId === s.id).length },
                { key: 'outstanding', label: 'Outstanding', type: 'money', value: s => outstanding(s.id), render: s => { const v = outstanding(s.id); return v > 0 ? `<b class="req">${fmtMoney(v)}</b>` : fmtMoney(0); } }
            ],
            toolbarHtml: canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ Add supplier</button><button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>' : '',
            onToolbar: t => t === 'add' ? editSupplier(null) : importSuppliers(),
            onRowClick: canEdit ? editSupplier : null,
            rowActions: () => [canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: (a, s) => a === 'edit' ? editSupplier(s) : deleteSupplier(s)
        });
    }
    const supplierFields = [
        { key: 'name', label: 'Supplier name', required: true },
        { key: 'pocName', label: 'Contact person (POC)' },
        { key: 'mobile', label: 'Contact mobile', type: 'phone' },
        { key: 'aliases', label: 'Other names for this supplier (comma separated)', span: 3, help: 'Used to match names in imports, e.g. a longer Arabic name.' },
        { key: 'otherContacts', label: 'Other contacts', span: 3, type: 'textarea', rows: 2 }
    ];
    function editSupplier(s) {
        formModal({
            title: s ? `Edit — ${s.name}` : 'Add supplier', fields: supplierFields, values: s ? { ...s, aliases: (s.aliases || []).join(', ') } : {},
            onSave: async (x) => {
                if (D.suppliers.some(o => normName(o.name) === normName(x.name) && (!s || o.id !== s.id))) return 'A supplier with this name already exists.';
                const id = s ? s.id : push(r(base + '/suppliers')).key;
                await update(r(`${base}/suppliers/${id}`), { name: x.name.trim(), pocName: x.pocName || '', mobile: normalizePhone(x.mobile).value || x.mobile || '', aliases: (x.aliases || '').split(',').map(a => a.trim()).filter(Boolean), otherContacts: x.otherContacts || '', ...stamp(!s) });
                audit(MOD, s ? 'Update' : 'Create', `${s ? 'Updated' : 'Added'} supplier ${x.name}`, x.name);
                toast('Supplier saved.');
            }
        });
    }
    async function deleteSupplier(s) {
        const used = D.kits.filter(k => k.supplierId === s.id).length + D.disposableStock.filter(k => k.supplierId === s.id).length + D.orders.filter(o => o.supplierId === s.id).length + D.invoices.filter(i => i.supplierId === s.id).length + D.disposables.filter(d => d.prices && d.prices[s.id]).length;
        if (used) return toast(`"${s.name}" is used by ${used} kits, disposables, orders, invoices or prices. Change those first.`, 'warn', 6000);
        if (!await confirmBox(`Delete supplier "${s.name}"?`)) return;
        await update(r('/'), { [`${base}/suppliers/${s.id}`]: null });
        audit(MOD, 'Delete', `Deleted supplier ${s.name}`, s.name); toast('Supplier deleted.');
    }
    function importSuppliers() {
        openImport({
            title: 'Import suppliers', uniqueKey: 'name', templateName: 'Suppliers',
            fields: [{ key: 'name', label: 'Supplier Name', required: true, aliases: ['supplier', 'name'] }, { key: 'pocName', label: 'Supplier POC Name', aliases: ['poc', 'contact', 'poc name'] }, { key: 'mobile', label: 'Supplier POC Mobile Number', type: 'phone', aliases: ['mobile', 'phone'] }],
            modes: [{ value: 'add', label: 'Add new suppliers only' }, { value: 'upsert', label: 'Add new and update existing' }],
            onCommit: async (rows, mode) => {
                const byName = new Map(D.suppliers.flatMap(s => [s.name, ...(s.aliases || [])].map(n => [normName(n), s])));
                const upd = {}; let added = 0, updated = 0, skipped = 0;
                rows.forEach(x => {
                    const ex = byName.get(normName(x.name));
                    if (ex && mode !== 'upsert') { skipped++; return; }
                    const id = ex ? ex.id : push(r(base + '/suppliers')).key;
                    upd[`${base}/suppliers/${id}/name`] = ex ? ex.name : x.name;
                    if (x.pocName) upd[`${base}/suppliers/${id}/pocName`] = x.pocName;
                    if (x.mobile) upd[`${base}/suppliers/${id}/mobile`] = x.mobile;
                    upd[`${base}/suppliers/${id}/updatedAt`] = Date.now();
                    ex ? updated++ : added++;
                });
                await bulkUpdate(upd); audit(MOD, 'Import', `Imported suppliers: ${added} added, ${updated} updated`);
                return { added, updated, skipped };
            }
        });
    }

    // ================= Kits and Disposables (stock) — same screens, different names =================
    function buildStock(S) {
        table = new DataTable($('#iv-body'), {
            exportName: S.export, initialSort: { key: 'name', dir: 'asc' }, searchPlaceholder: `Search ${S.many}…`,
            columns: [
                { key: 'name', label: `${S.One} name`, tdClass: 'mid', render: k => `<b>${esc(k.name)}</b>` },
                { key: 'currentQty', label: 'Current qty', type: 'number', render: k => isLow(k) ? `<span class="badge badge-solid-red">${fmtInt(k.currentQty)}</span>` : fmtInt(k.currentQty) },
                { key: 'minQty', label: 'Minimum', type: 'number' },
                { key: 'uom', label: 'UOM', filter: true },
                { key: 'unitCost', label: 'Unit cost', type: 'money', value: k => costOf(k) || null,
                    render: k => costOf(k) ? `${fmtMoney(costOf(k), false)}${k.lastReceivedAt ? `<div class="muted small" title="Average cost, updated by received invoices">avg · last in ${esc(k.lastReceivedAt)}</div>` : ''}` : '<span class="muted" title="No unit cost yet">—</span>' },
                { key: 'stockValue', label: 'Stock value', type: 'money', sum: true, sumRender: v => fmtMoney(v, false), value: k => valueOf(k), render: k => costOf(k) ? `<b>${fmtMoney(valueOf(k), false)}</b>` : '<span class="muted">—</span>' },
                { key: 'stock', label: 'Stock', filter: true, value: k => isLow(k) ? 'Below minimum' : 'OK', render: k => isLow(k) ? badge('Below minimum', 'red') : badge('OK', 'green') },
                { key: 'autoRequest', label: 'Auto request', filter: true, value: k => k.autoRequest ? 'Yes' : 'No' },
                { key: 'supplier', label: 'Supplier', filter: true, value: k => supName(k.supplierId) || '—' }
            ],
            selectable: canAdd || canDel,
            bulkActions: [...(canAdd ? [{ key: 'order', label: '📝 Create order for selected', tone: 'primary' }] : []), ...(canDel ? [{ key: 'delete', label: 'Delete selected', tone: 'danger' }] : [])],
            onBulk: (k, rows) => k === 'order' ? editOrder(null, { [S.ids]: rows.map(x => x.id), supplierId: rows[0].supplierId || '' }) : delMany(S.node, rows, S.one),
            toolbarHtml: (canAdd ? `<button class="btn btn-primary btn-sm" data-tool="add">+ Add ${S.one}</button><button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>` : '') + (canEdit ? '<button class="btn btn-ghost btn-sm" data-tool="suggest" title="Unit costs from the Disposables comparison prices">💡 Suggest unit costs</button>' : ''),
            onToolbar: t => t === 'add' ? editStock(S, null) : t === 'suggest' ? suggestCosts(S) : importStock(S),
            onRowClick: canEdit ? (k) => editStock(S, k) : null,
            rowActions: () => [canEdit ? actBtn('minus', '➖', 'Use one') + actBtn('plus', '➕', 'Add one') + actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: async (a, k) => {
                if (a === 'edit') return editStock(S, k);
                if (a === 'delete') return delMany(S.node, [k], S.one);
                const q = Math.max(0, (Number(k.currentQty) || 0) + (a === 'plus' ? 1 : -1));
                await update(r(`${base}/${S.node}/${k.id}`), { currentQty: q, ...stamp(false) });
                audit(MOD, 'Update', `Stock of ${k.name}: ${k.currentQty} → ${q}`, k.name);
            }
        });
    }
    function editStock(S, k) {
        formModal({
            title: k ? `Edit — ${k.name}` : `Add ${S.one}`,
            fields: [
                { key: 'name', label: `${S.One} name`, required: true, span: 3 },
                { key: 'currentQty', label: 'Current quantity', type: 'number', required: true, min: 0 },
                { key: 'minQty', label: 'Minimum quantity', type: 'number', required: true, min: 0 },
                { key: 'uom', label: 'UOM', type: 'select', options: () => ddOptions('inv_uom', k && k.uom) },
                { key: 'supplierId', label: 'Supplier', type: 'select', options: supOptions, span: 2 },
                { key: 'unitCost', label: `Unit cost (${CURRENCY} per UOM)`, type: 'money', min: 0, help: 'For the inventory value. Received invoices with item lines update it to the average cost.' },
                { key: 'autoRequest', label: 'Auto request', type: 'checkbox' }
            ],
            values: k || { currentQty: 0, minQty: 0 },
            onSave: async (x) => {
                if (D[S.node].some(o => normName(o.name) === normName(x.name) && (!k || o.id !== k.id))) return `A ${S.one} with this name already exists.`;
                const id = k ? k.id : push(r(`${base}/${S.node}`)).key;
                const uc = Number(x.unitCost) > 0 ? round3(x.unitCost) : null;
                await update(r(`${base}/${S.node}/${id}`), { name: x.name.trim(), currentQty: x.currentQty || 0, minQty: x.minQty || 0, uom: x.uom || '', supplierId: x.supplierId || null, autoRequest: !!x.autoRequest, unitCost: uc, ...stamp(!k) });
                const costTxt = k && costOf(k) !== (uc || 0) ? ` (unit cost ${costOf(k) ? fmtMoney(costOf(k), false) : '—'} → ${uc ? fmtMoney(uc, false) : '—'})` : !k && uc ? ` (unit cost ${fmtMoney(uc, false)})` : '';
                audit(MOD, k ? 'Update' : 'Create', `${k ? 'Updated' : 'Added'} ${S.one} ${x.name}${costTxt}`, x.name);
                toast(`${S.One} saved.`);
            }
        });
    }
    // Unit costs suggested from the Disposables comparison prices (same or similar name); each one is confirmed before saving.
    function suggestCosts(S) {
        const tok = (t) => normName(t).replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(w => w.length > 2);
        const priced = D.disposables.filter(d => d.prices && Object.values(d.prices).some(p => Number(p.price) > 0));
        const sugg = D[S.node].filter(k => !costOf(k)).map(k => {
            const kn = normName(k.name), kt = new Set(tok(k.name));
            let best = null;
            priced.forEach(d => {
                const dn = normName(d.name), dt = tok(d.name);
                const score = dn === kn ? 3 : (dn.includes(kn) || kn.includes(dn)) && Math.min(dn.length, kn.length) >= 4 ? 2 : dt.length && dt.filter(w => kt.has(w)).length / Math.max(dt.length, kt.size) >= 0.6 ? 1 : 0;
                if (!score) return;
                const own = k.supplierId && d.prices[k.supplierId] && Number(d.prices[k.supplierId].price) > 0 ? [k.supplierId, d.prices[k.supplierId]] : null;
                const [sid, pr] = own || Object.entries(d.prices).filter(([, p]) => Number(p.price) > 0).sort((a, b) => a[1].price - b[1].price)[0];
                if (!best || score > best.score) best = { d, score, sid, price: round3(pr.price), uom: pr.uom || '' };
            });
            return best ? { k, ...best } : null;
        }).filter(Boolean).sort((a, b) => b.score - a.score || byText(a.k.name, b.k.name));
        const noCost = D[S.node].filter(k => !costOf(k)).length;
        const m = modal({
            title: `Suggest unit costs · ${S.Many}`, size: 'lg',
            body: sugg.length ? `<p class="muted small">${sugg.length} of the ${noCost} ${S.many} without a unit cost have a similar item in Disposables comparison. Check each one — the comparison UOM may differ from the stock UOM — change the cost if needed, and tick the ones to save.</p>
                <div class="dt-scroll"><table class="table"><thead><tr><th><input type="checkbox" data-all checked></th><th>${S.One}</th><th>UOM</th><th>Comparison item</th><th>Supplier · price</th><th class="num" style="width:130px">Unit cost</th></tr></thead><tbody>
                ${sugg.map((x, i) => `<tr><td><input type="checkbox" data-sg="${i}" ${x.score >= 2 ? 'checked' : ''}></td><td><b>${esc(x.k.name)}</b>${x.score === 3 ? ' ' + badge('Same name', 'green') : x.score === 2 ? ' ' + badge('Similar', 'blue') : ' ' + badge('Check', 'amber')}</td>
                    <td>${esc(x.k.uom || '—')}</td><td>${esc(x.d.name)}</td><td>${esc(supName(x.sid))} · ${fmtMoney(x.price, false)}${x.uom ? ` / ${esc(x.uom)}` : ''}${x.uom && x.k.uom && normName(x.uom) !== normName(x.k.uom) ? ` <span class="badge badge-amber" title="Different UOM: adjust the cost to the stock UOM">UOM differs</span>` : ''}</td>
                    <td><input type="number" step="0.001" min="0" class="num" data-cost="${i}" value="${x.price}" style="width:120px"></td></tr>`).join('')}</tbody></table></div>`
                : `<div class="empty-row">No ${noCost ? `match in Disposables comparison for the ${noCost} ${S.many} without a unit cost` : `${S.many} without a unit cost`}. You can type unit costs in each ${S.one} or use ⬆ Import with a "Unit cost" column.</div>`,
            footer: `<button class="btn btn-ghost" data-close>Close</button>${sugg.length ? '<button class="btn btn-primary" data-apply>Save ticked unit costs</button>' : ''}`
        });
        const all = m.q('[data-all]'); if (all) all.addEventListener('change', () => m.el.querySelectorAll('[data-sg]').forEach(c => { c.checked = all.checked; }));
        const ap = m.q('[data-apply]');
        if (ap) ap.addEventListener('click', async () => {
            const upd = {}; let n = 0;
            m.el.querySelectorAll('[data-sg]').forEach(c => { if (!c.checked) return; const x = sugg[Number(c.dataset.sg)], v = round3(m.q(`[data-cost="${c.dataset.sg}"]`).value); if (!(v > 0)) return; upd[`${base}/${S.node}/${x.k.id}/unitCost`] = v; n++; });
            if (!n) return toast('Tick at least one row with a cost.', 'warn');
            ap.disabled = true; await bulkUpdate(upd);
            audit(MOD, 'Update', `Set the unit cost of ${n} ${S.many} from Disposables comparison prices`);
            toast(`${n} unit cost${n === 1 ? '' : 's'} saved.`); m.close();
        });
    }

    function findSupplierByText(txt) {
        const t = normName(String(txt || '').split(/\s+\(|\s+-\s+/)[0]);
        return t ? D.suppliers.find(s => [s.name, ...(s.aliases || [])].some(n => normName(n) === t)) : null;
    }
    function importStock(S) {
        openImport({
            title: `Import ${S.many}`, uniqueKey: 'name', templateName: S.template,
            fields: [{ key: 'name', label: `${S.One} Name`, required: true, aliases: S.node === 'kits' ? ['test name', 'kit', 'name'] : ['disposable', 'item', 'item name', 'name'] }, { key: 'currentQty', label: 'Current Quantity', type: 'number', aliases: ['current qty', 'qty'] },
                { key: 'minQty', label: 'Minimum Quantity', type: 'number', aliases: ['min qty', 'minimum'] }, { key: 'uom', label: 'UOM' }, { key: 'unitCost', label: 'Unit Cost', type: 'number', aliases: ['unit cost', 'cost', 'unit price', 'price'] }, { key: 'autoRequest', label: 'Auto Request', type: 'bool' }, { key: 'supplier', label: 'Supplier', aliases: ['supplier 1'] }],
            validate: (x) => ({ warning: x.supplier && !findSupplierByText(x.supplier) ? `Supplier "${x.supplier}" not found` : null }),
            modes: [{ value: 'upsert', label: `Add new ${S.many} and update existing ones` }, { value: 'add', label: `Add new ${S.many} only` }],
            onCommit: async (rows, mode) => {
                const byName = new Map(D[S.node].map(k => [normName(k.name), k]));
                const upd = {}; let added = 0, updated = 0, skipped = 0;
                rows.forEach(x => {
                    const ex = byName.get(normName(x.name));
                    if (ex && mode === 'add') { skipped++; return; }
                    const id = ex ? ex.id : push(r(`${base}/${S.node}`)).key;
                    const s = findSupplierByText(x.supplier);
                    const rec = { name: ex ? ex.name : x.name, currentQty: x.currentQty ?? (ex ? ex.currentQty : 0), minQty: x.minQty ?? (ex ? ex.minQty : 0), uom: x.uom || (ex ? ex.uom : ''), unitCost: Number(x.unitCost) > 0 ? round3(x.unitCost) : (ex && ex.unitCost ? ex.unitCost : null), autoRequest: !!x.autoRequest, supplierId: s ? s.id : (ex ? ex.supplierId || null : null), ...stamp(!ex) };
                    Object.entries(rec).forEach(([f, v]) => { upd[`${base}/${S.node}/${id}/${f}`] = v; });
                    ex ? updated++ : added++;
                });
                await bulkUpdate(upd); audit(MOD, 'Import', `Imported ${S.many}: ${added} added, ${updated} updated`);
                return { added, updated, skipped };
            }
        });
    }

    // ================= Orders =================
    async function nextOrderNumber() {
        const y = String(new Date().getFullYear());
        const res = await runTransaction(r(`${base}/counters/orderNumber/${y}`), cur => (Number(cur) || 0) + 1);
        if (!res.committed) throw new Error('Could not get an order number. Try again.');
        return `ORD-${y}-${String(res.snapshot.val()).padStart(4, '0')}`;
    }
    function orderInvoiceSummary(o) {
        const invs = orderInvoices(o.id);
        if (!invs.length) return null;
        const t = invs.map(totals);
        return { count: invs.length, amount: t.reduce((s, x) => s + x.amount, 0), paid: t.reduce((s, x) => s + x.paid, 0), balance: t.reduce((s, x) => s + x.balance, 0), overdue: t.some(x => x.overdue) };
    }
    function buildOrders() {
        table = new DataTable($('#iv-body'), {
            exportName: 'Orders', initialSort: { key: 'orderNumber', dir: 'desc' }, searchPlaceholder: 'Search order no., items, supplier…',
            columns: [
                { key: 'orderNumber', label: 'Order no.', render: o => `<b style="white-space:nowrap">${esc(o.orderNumber || '—')}</b>` },
                { key: 'items', label: 'Items', tdClass: 'wide', value: o => orderItemsText(o), render: o => { const t = orderItemsText(o); return `<span title="${esc(t)}">${esc(t.length > 90 ? t.slice(0, 90) + '…' : t)}</span>`; } },
                { key: 'orderDate', label: 'Order date', filter: 'range' },
                ...monthYearCols('orderDate', () => D.orders),
                { key: 'supplier', label: 'Supplier', filter: true, value: o => supName(o.supplierId, o.supplierText) },
                { key: 'orderBy', label: 'Order by', filter: true },
                { key: 'expectedArrival', label: 'Expected arrival', render: o => `${esc(o.expectedArrival || '')}${o.expectedArrival && o.expectedArrival < todayStr() && !['Completed', 'Cancelled'].includes(o.status) ? ' ' + badge('Late', 'red') : ''}` },
                { key: 'status', label: 'Status', filter: true, render: o => badge(o.status || 'Pending Submission', { Completed: 'green', Cancelled: 'gray', Delayed: 'red', Submitted: 'blue' }[o.status] || 'amber') },
                { key: 'invoiced', label: 'Invoices & payments', type: 'money', value: o => (orderInvoiceSummary(o) || {}).amount || 0,
                    render: o => { const s = orderInvoiceSummary(o); if (!s) return o.status === 'Cancelled' ? '<span class="muted">—</span>' : `<span class="muted">Not invoiced</span>${canAdd ? `<br><button class="btn btn-link btn-sm" data-act="invoice">➕ Add invoice</button>` : ''}`;
                        return `${s.count} invoice${s.count > 1 ? 's' : ''} · ${fmtMoney(s.amount)}<div class="small">Paid ${fmtMoney(s.paid, false)} · <b class="${s.balance > 0 ? 'req' : ''}">Balance ${fmtMoney(s.balance, false)}</b> ${s.overdue ? badge('Overdue', 'solid-red') : ''}</div>`; },
                    exportValue: o => { const s = orderInvoiceSummary(o); return s ? `${s.count} invoice(s), ${s.amount} invoiced, ${s.paid} paid, ${s.balance} balance` : 'Not invoiced'; } },
                { key: 'comments', label: 'Comments', hidden: true }
            ],
            toolbarHtml: canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ New order</button>' : '',
            onToolbar: () => editOrder(null),
            onRowClick: viewOrder,
            rowActions: o => [actBtn('view', '👁', 'View'), canAdd && o.status !== 'Cancelled' ? actBtn('invoice', '🧾', 'Add invoice') : '', canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: (a, o) => ({ view: viewOrder, invoice: () => editInvoice(null, { orderId: o.id }), edit: editOrder, delete: deleteOrder }[a])(o)
        });
    }
    function editOrder(o, preset = {}) {
        const isNew = !o;
        const people = [...new Set([actor(), ...D.orders.map(x => x.orderBy).filter(Boolean)])].sort(byText);
        formModal({
            title: isNew ? 'New order' : `Edit order ${o.orderNumber || ''}`, size: 'lg',
            fields: [
                { key: '_no', type: 'static', label: 'Order number', html: isNew ? '<span class="muted">Given automatically when you save</span>' : `<b>${esc(o.orderNumber)}</b>` },
                { key: 'orderDate', label: 'Order date', type: 'date', required: true, default: todayStr() },
                { key: 'expectedArrival', label: 'Expected arrival', type: 'date' },
                { key: 'kitIds', label: 'Kits', type: 'multiselect', span: 3, options: () => [...D.kits].sort((a, b) => byText(a.name, b.name)).map(k => ({ value: k.id, label: `${k.name}${isLow(k) ? ' ⚠ low' : ''}` })) },
                { key: 'stockDisposableIds', label: 'Disposables', type: 'multiselect', span: 3, options: () => [...D.disposableStock].sort((a, b) => byText(a.name, b.name)).map(k => ({ value: k.id, label: `${k.name}${isLow(k) ? ' ⚠ low' : ''}` })) },
                { key: 'disposableIds', label: 'Disposables (price comparison)', type: 'multiselect', span: 3, options: () => [...D.disposables].sort((a, b) => byText(a.name, b.name)).map(d => ({ value: d.id, label: d.name })) },
                { key: 'supplierId', label: 'Supplier', type: 'select', options: supOptions, required: true },
                { key: 'orderBy', label: 'Order by', type: 'datalist', options: people, default: actor() },
                { key: 'status', label: 'Status', type: 'select', options: () => ddOptions('inv_orderStatus', o && o.status), required: true, default: 'Pending Submission' },
                { key: 'comments', label: 'Comments', type: 'textarea', rows: 2, span: 3 }
            ],
            values: o || { orderDate: todayStr(), status: 'Pending Submission', orderBy: actor(), ...preset },
            saveLabel: isNew ? 'Create order' : 'Save',
            onSave: async (x) => {
                if (!x.kitIds.length && !x.stockDisposableIds.length && !x.disposableIds.length && !(o && o.itemsText)) return 'Choose at least one kit or disposable item.';
                const rec = { orderDate: x.orderDate, expectedArrival: x.expectedArrival || '', kitIds: x.kitIds, stockDisposableIds: x.stockDisposableIds, disposableIds: x.disposableIds, supplierId: x.supplierId, orderBy: x.orderBy || '', status: x.status, comments: x.comments || '' };
                if (isNew) {
                    const orderNumber = await nextOrderNumber();
                    const id = push(r(base + '/orders')).key;
                    await set(r(`${base}/orders/${id}`), { ...rec, orderNumber, ...stamp(true) });
                    audit(MOD, 'Create', `Created order ${orderNumber}`, orderNumber);
                    toast(`Order ${orderNumber} created.`, 'ok', 5000);
                } else {
                    await update(r(`${base}/orders/${o.id}`), { ...rec, ...stamp(false) });
                    audit(MOD, 'Update', `Updated order ${o.orderNumber}${o.status !== x.status ? ` (status ${o.status} → ${x.status})` : ''}`, o.orderNumber);
                    toast('Order saved.');
                }
            }
        });
    }
    async function deleteOrder(o) {
        const n = orderInvoices(o.id).length;
        if (n) return toast(`Order ${o.orderNumber} has ${n} invoice(s). Delete or move the invoices first, or set the order to Cancelled.`, 'warn', 6000);
        if (!await confirmBox(`Delete order ${o.orderNumber}? Its number will not be reused.`)) return;
        await update(r('/'), { [`${base}/orders/${o.id}`]: null });
        audit(MOD, 'Delete', `Deleted order ${o.orderNumber}`, o.orderNumber); toast('Order deleted.');
    }
    function viewOrder(o) {
        const invs = orderInvoices(o.id);
        const m = modal({
            title: `Order ${o.orderNumber || ''}`, size: 'lg',
            body: `<div class="kv">
                <div><div class="k">Supplier</div>${esc(supName(o.supplierId, o.supplierText))}</div><div><div class="k">Status</div>${badge(o.status, 'blue')}</div>
                <div><div class="k">Order date</div>${esc(o.orderDate)}</div><div><div class="k">Expected arrival</div>${esc(o.expectedArrival || '—')}</div>
                <div><div class="k">Order by</div>${esc(o.orderBy || '—')}</div><div><div class="k">Created</div>${esc(o.createdBy || (o.migrated ? 'Old app' : ''))}</div>
                <div style="grid-column:1/-1"><div class="k">Items</div>${orderItems(o).map(n => badge(n, 'gray')).join(' ') || esc(o.itemsText || '')}</div>
                ${o.comments ? `<div style="grid-column:1/-1"><div class="k">Comments</div>${esc(o.comments)}</div>` : ''}</div>
                <h4>Invoices</h4>${invs.length ? `<table class="table"><thead><tr><th>Invoice</th><th>Date</th><th class="num">Amount</th><th class="num">Paid</th><th class="num">Balance</th><th>Status</th></tr></thead><tbody>
                ${invs.map(i => { const t = totals(i); return `<tr class="clickable" data-inv="${esc(i.id)}"><td><b>${esc(i.invoiceNumber)}</b></td><td>${esc(i.invoiceDate)}</td><td class="num">${fmtMoney(t.amount, false)}</td><td class="num">${fmtMoney(t.paid, false)}</td><td class="num">${fmtMoney(t.balance, false)}</td><td>${payBadge(t)}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">No invoices yet.</p>'}`,
            footer: `${canAdd && o.status !== 'Cancelled' ? '<button class="btn btn-primary" data-x="inv">🧾 Add invoice</button>' : ''}${canEdit ? '<button class="btn btn-ghost" data-x="edit">✏️ Edit order</button>' : ''}<button class="btn btn-ghost" data-close>Close</button>`
        });
        m.el.addEventListener('click', e => {
            const tr = e.target.closest('[data-inv]'); if (tr) { m.close(); viewInvoice(D.invoices.find(i => i.id === tr.dataset.inv)); return; }
            const x = e.target.dataset.x; if (!x) return; m.close();
            if (x === 'inv') editInvoice(null, { orderId: o.id }); if (x === 'edit') editOrder(o);
        });
    }

    // ================= Invoices =================
    function buildInvoices() {
        table = new DataTable($('#iv-body'), {
            exportName: 'Invoices', sheetName: 'Invoices', initialSort: { key: 'invoiceDate', dir: 'desc' }, searchPlaceholder: 'Search invoice no., order, supplier…',
            columns: [
                { key: 'invoiceNumber', label: 'Invoice no.', render: i => `<b>${esc(i.invoiceNumber)}</b>` },
                { key: 'invoiceDate', label: 'Invoice date', filter: 'range', render: i => `${esc(i.invoiceDate)}${i.dueDate ? `<div class="muted small">Due ${esc(i.dueDate)}</div>` : ''}` },
                ...monthYearCols('invoiceDate', () => D.invoices),
                { key: 'dueDate', label: 'Due date', hidden: true },
                { key: 'order', label: 'Order', value: i => { const o = D.orders.find(x => x.id === i.orderId); return o ? o.orderNumber : (i.orderNumber || ''); } },
                { key: 'supplier', label: 'Supplier', filter: true, value: i => supName(i.supplierId, i.supplierText) },
                { key: 'description', label: 'Description', tdClass: 'mid', render: i => esc((i.description || '').slice(0, 70)) },
                { key: 'amount', label: 'Amount', type: 'money', sum: true, sumRender: v => fmtMoney(v, false), value: i => totals(i).amount, render: i => fmtMoney(totals(i).amount, false) },
                { key: 'paid', label: 'Paid', type: 'money', sum: true, sumRender: v => fmtMoney(v, false), value: i => totals(i).paid, render: i => fmtMoney(totals(i).paid, false) },
                { key: 'balance', label: 'Balance', type: 'money', sum: true, sumRender: v => fmtMoney(v, false), value: i => totals(i).balance, render: i => { const b = totals(i).balance; return `<b class="${b > 0 ? 'req' : ''}">${fmtMoney(b, false)}</b>`; } },
                { key: 'status', label: 'Payment status', filter: true, value: i => totals(i).status, filterValue: i => totals(i).overdue ? [totals(i).status, 'Overdue'] : [totals(i).status], filterOptions: () => ['Unpaid', 'Partially Paid', 'Paid', 'Overpaid', 'Overdue'], render: i => payBadge(totals(i)) },
                { key: 'last', label: 'Last payment', value: i => totals(i).last },
                { key: 'receiptStatus', label: 'Receipt', filter: true, render: i => badge(i.receiptStatus || 'Pending', i.receiptStatus === 'Received' ? 'green' : 'gray') },
                { key: 'files', label: 'Files', sortable: false, noExport: true, render: i => [i.invoiceFile ? `<button class="btn btn-link btn-sm" data-act="f_invoiceFile">📄 Invoice</button>` : '', i.receiptFile ? `<button class="btn btn-link btn-sm" data-act="f_receiptFile">🧾 Receipt</button>` : ''].join('<br>') || '<span class="muted">—</span>' }
            ],
            toolbarHtml: `${canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ Add invoice</button>' : ''}<button class="btn btn-ghost btn-sm" data-tool="xls">⬇ Invoices + payments (Excel)</button>`,
            onToolbar: t => t === 'add' ? editInvoice(null) : exportInvoices(),
            onRowClick: viewInvoice,
            rowActions: () => [actBtn('view', '👁', 'View'), canEdit ? actBtn('pay', '💵', 'Record payment') + actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: (a, i) => a.startsWith('f_') ? openFile(i[a.slice(2)]) : ({ view: viewInvoice, pay: () => editInvoice(i, { addPayment: true }), edit: editInvoice, delete: deleteInvoice }[a])(i)
        });
    }

    // ================= Receiving stock from invoices =================
    // Invoice item lines: [{ item: 'kits:<id>' | 'disposableStock:<id>', qty, price }] (price per the item's UOM).
    // When the invoice is Received, the quantities are added to stock and the unit cost becomes the weighted average:
    //   new cost = (qty on hand × old cost + qty received × price) ÷ (qty on hand + qty received)
    // invoice.stockApplied = { at, by, lines: [{ node, id, name, qty, price, prevQty, prevCost }] } so it can be undone exactly.
    const invLines = (i) => (Array.isArray(i && i.lines) ? i.lines : Object.values((i && i.lines) || {})).filter(l => l && l.item);
    const itemOf = (key) => { const [node, id] = String(key || '').split(':'); const k = (D[node] || []).find(x => x.id === id); return k ? { node, id, k } : null; };
    const itemOptions = (cur) => [['kits', 'Kits'], ['disposableStock', 'Disposables']].map(([node, label]) => {
        const xs = [...D[node]].sort((a, b) => byText(a.name, b.name));
        return xs.length ? `<optgroup label="${label}">${xs.map(k => `<option value="${node}:${esc(k.id)}" ${`${node}:${k.id}` === cur ? 'selected' : ''}>${esc(k.name)}${k.uom ? ` (${esc(k.uom)})` : ''}</option>`).join('')}</optgroup>` : '';
    }).join('');
    function stockApplyUpdates(lines, date) {
        const upd = {}, state = new Map(), applied = [];
        lines.forEach(l => {
            const it = itemOf(l.item); if (!it) return;
            const key = `${it.node}/${it.id}`;
            const st = state.get(key) || { qty: Math.max(0, Number(it.k.currentQty) || 0), cost: costOf(it.k) };
            const q = Number(l.qty) || 0, price = Number(l.price) > 0 ? round3(l.price) : 0;
            if (!(q > 0)) return;
            const nq = round3(st.qty + q);
            const nc = price ? (st.qty > 0 && st.cost > 0 ? round3((st.qty * st.cost + q * price) / nq) : price) : st.cost;
            applied.push({ node: it.node, id: it.id, name: it.k.name, qty: q, price, prevQty: st.qty, prevCost: st.cost || 0 });
            state.set(key, { qty: nq, cost: nc });
            upd[`${base}/${key}/currentQty`] = nq;
            if (nc) upd[`${base}/${key}/unitCost`] = nc;
            if (price) { upd[`${base}/${key}/lastPrice`] = price; upd[`${base}/${key}/lastReceivedAt`] = date; }
        });
        return { upd, applied };
    }
    function stockUndoUpdates(appliedLines) {
        const upd = {}, state = new Map();
        [...appliedLines].reverse().forEach(a => {
            const k = (D[a.node] || []).find(x => x.id === a.id); if (!k) return;
            const key = `${a.node}/${a.id}`;
            const st = state.get(key) || { qty: Math.max(0, Number(k.currentQty) || 0), cost: costOf(k) };
            const nq = round3(Math.max(0, st.qty - a.qty));
            let nc = st.cost;
            if (a.price) { nc = nq > 0 && st.cost > 0 ? round3((st.qty * st.cost - a.qty * a.price) / nq) : a.prevCost; if (!(nc > 0)) nc = a.prevCost; }
            state.set(key, { qty: nq, cost: nc });
            upd[`${base}/${key}/currentQty`] = nq;
            upd[`${base}/${key}/unitCost`] = nc > 0 ? nc : null;
        });
        return upd;
    }

    function editInvoice(inv, opt = {}) {
        const isNew = !inv;
        const orders = [...D.orders].filter(o => o.status !== 'Cancelled' || (inv && inv.orderId === o.id)).sort((a, b) => byText(b.orderNumber, a.orderNumber));
        const v = inv ? { ...inv } : { orderId: opt.orderId || '', invoiceDate: todayStr(), receiptStatus: 'Pending' };
        if (!inv && opt.orderId) { const o = D.orders.find(x => x.id === opt.orderId); if (o) { v.supplierId = o.supplierId; v.description = orderItemsText(o); } }
        const pays = inv ? payments(inv).map(p => ({ ...p })) : [];
        const applied = inv && inv.stockApplied && inv.stockApplied.lines ? inv.stockApplied : null;
        let undoStock = false;
        const orderLines = (o) => o ? [...(o.kitIds || []).map(id => 'kits:' + id), ...(o.stockDisposableIds || []).map(id => 'disposableStock:' + id)].filter(itemOf).map(item => ({ item, qty: '', price: costOf(itemOf(item).k) || '' })) : [];
        const lines0 = inv ? invLines(inv) : orderLines(D.orders.find(x => x.id === opt.orderId));
        if (opt.addPayment) { const t = totals(inv); pays.push({ date: todayStr(), amount: t.balance > 0 ? t.balance : '', method: ddItems('inv_payMethod').includes('Bank Transfer') ? 'Bank Transfer' : (ddItems('inv_payMethod')[0] || ''), reference: '' }); }
        const fileBlock = (kind, label) => `<div class="field span-1"><label>${label}</label><input type="file" data-file="${kind}" accept=".pdf,image/*,.doc,.docx,.xls,.xlsx">
            ${inv && inv[kind] ? `<div class="help">Current: <a href="#" data-open="${kind}">${esc(inv[kind].name)}</a> · <label class="check small"><input type="checkbox" data-remove="${kind}"> Remove</label></div>` : '<div class="help">PDF, image, Word or Excel, up to 15 MB.</div>'}</div>`;
        const m = formModal({
            title: isNew ? 'Add invoice' : `Invoice ${inv.invoiceNumber}`, size: 'lg', saveLabel: isNew ? 'Save invoice' : 'Save changes',
            fields: [
                { key: 'orderId', label: 'Order', type: 'select', required: true, span: 3, options: () => orders.map(o => { const s = orderInvoiceSummary(o); return { value: o.id, label: `${orderLabel(o)}${s ? ` · already ${s.count} invoice(s)` : ''}` }; }) },
                { key: 'supplierId', label: 'Supplier', type: 'select', required: true, options: supOptions },
                { key: 'invoiceNumber', label: 'Invoice number', required: true },
                { key: 'invoiceDate', label: 'Invoice date', type: 'date', required: true },
                { key: 'amount', label: `Amount (${CURRENCY})`, type: 'money', required: true, min: 0 },
                { key: 'dueDate', label: 'Due date', type: 'date', help: 'Used for overdue alerts.' },
                { key: 'receiptStatus', label: 'Receipt status', type: 'select', options: () => ddOptions('inv_receipt', inv && inv.receiptStatus) },
                { key: 'description', label: 'Description', type: 'textarea', rows: 2, span: 3 }
            ],
            values: v,
            extraBody: `<div class="form-grid" style="margin-top:12px">${fileBlock('invoiceFile', 'Invoice file')}${fileBlock('receiptFile', 'Receipt file')}</div>
                <h4>Items received <span class="muted small" style="font-weight:500">— optional: when Receipt status is <b>Received</b>, these quantities are added to stock and update the unit cost. Lines left without a quantity are ignored.</span></h4>
                <div id="ln-applied"></div>
                <div class="form-grid ln-head muted small" style="grid-template-columns:1fr 110px 130px 110px 36px;margin-bottom:4px"><span>Kit or disposable (UOM)</span><span>Quantity</span><span>Unit price (${CURRENCY})</span><span>Total</span><span></span></div>
                <div id="ln-rows"></div>
                <button type="button" class="btn btn-soft btn-sm" id="ln-add">+ Add item</button>
                <div class="calc-total" id="ln-sum"></div>
                <h4>Payments</h4><div id="pay-rows"></div>
                <button type="button" class="btn btn-soft btn-sm" id="pay-add">+ Add payment</button>
                <div class="calc-total" id="pay-sum"></div>`,
            onOpen: (mm) => {
                const rows = mm.q('#pay-rows');
                const addRow = (p = {}) => {
                    const d = document.createElement('div');
                    d.className = 'form-grid pay-row'; d.style.cssText = 'grid-template-columns:150px 150px 150px 1fr 36px;margin-bottom:6px;align-items:end';
                    d.innerHTML = `<input type="date" class="p-date" value="${esc(p.date || todayStr())}"><input type="number" step="0.001" min="0" class="p-amt" placeholder="Amount" value="${esc(p.amount ?? '')}">
                        <select class="p-method">${ddOptions('inv_payMethod', p.method).map(x => `<option ${x === p.method ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select><input class="p-ref" placeholder="Reference / cheque no." value="${esc(p.reference || '')}">
                        <button type="button" class="icon-btn danger" title="Remove">✕</button>`;
                    d.querySelector('button').addEventListener('click', () => { d.remove(); sum(); });
                    d.addEventListener('input', sum);
                    rows.appendChild(d); sum();
                };
                const sum = () => {
                    const amt = Number(mm.q('[name=amount]').value) || 0;
                    const paid = [...rows.querySelectorAll('.p-amt')].reduce((s, i) => s + (Number(i.value) || 0), 0);
                    const t = totals({ amount: amt, payments: [{ amount: paid }], dueDate: mm.q('[name=dueDate]').value });
                    mm.q('#pay-sum').innerHTML = `<span>Paid ${fmtMoney(t.paid)} of ${fmtMoney(t.amount)} · ${payBadge(t)}</span><b>${fmtMoney(t.balance)}</b>`;
                };
                pays.forEach(addRow);
                // ---- item lines
                const lrows = mm.q('#ln-rows');
                const lsum = () => {
                    const tot = round3([...lrows.querySelectorAll('.ln-row')].reduce((a, d) => a + (Number(d.querySelector('.l-qty').value) || 0) * (Number(d.querySelector('.l-price').value) || 0), 0));
                    lrows.querySelectorAll('.ln-row').forEach(d => { d.querySelector('.l-tot').textContent = fmtMoney((Number(d.querySelector('.l-qty').value) || 0) * (Number(d.querySelector('.l-price').value) || 0), false); });
                    const amt = Number(mm.q('[name=amount]').value) || 0, n = lrows.querySelectorAll('.ln-row').length;
                    mm.q('#ln-sum').innerHTML = n ? `<span>Items total ${fmtMoney(tot)}${amt ? ` · invoice amount ${fmtMoney(amt)}${Math.abs(amt - tot) > 0.0005 ? ` · <span class="muted">difference ${fmtMoney(amt - tot, false)} (tax, delivery…)</span>` : ' ✓'}` : ''}</span>` : '<span class="muted small">No items — the stock is not changed by this invoice.</span>';
                };
                const lock = () => !!applied && !undoStock;
                const addLine = (l = {}) => {
                    const d = document.createElement('div');
                    d.className = 'form-grid ln-row'; d.style.cssText = 'grid-template-columns:1fr 110px 130px 110px 36px;margin-bottom:6px;align-items:center';
                    d.innerHTML = `<select class="l-item"><option value="">— Kit or disposable —</option>${itemOptions(l.item)}</select>
                        <input type="number" step="0.001" min="0" class="l-qty" placeholder="Qty" value="${esc(l.qty ?? '')}">
                        <input type="number" step="0.001" min="0" class="l-price" placeholder="Unit price" value="${esc(l.price ?? '')}">
                        <span class="l-tot num muted"></span><button type="button" class="icon-btn danger" title="Remove">✕</button>`;
                    d.querySelector('button').addEventListener('click', () => { d.remove(); lsum(); });
                    d.querySelector('.l-item').addEventListener('change', e => { const it = itemOf(e.target.value), pr = d.querySelector('.l-price'); if (it && !pr.value && costOf(it.k)) pr.value = costOf(it.k); lsum(); });
                    d.addEventListener('input', lsum);
                    if (lock()) d.querySelectorAll('select, input, button').forEach(x => { x.disabled = true; });
                    lrows.appendChild(d); lsum();
                };
                const paintApplied = () => {
                    const box = mm.q('#ln-applied');
                    box.innerHTML = applied ? (undoStock ? `<div class="notice notice-warn small">The stock update will be undone when you save, and the items below added again if Receipt status is Received. <button type="button" class="btn btn-link btn-sm" id="ln-keep">Keep it</button></div>`
                        : `<div class="notice notice-info small">✓ Added to stock on ${esc(String(applied.at || '').slice(0, 10))}${applied.by ? ' by ' + esc(applied.by) : ''}: ${applied.lines.map(a => `${esc(a.name)} +${fmtInt(a.qty)}`).join(', ')}. ${canEdit ? '<button type="button" class="btn btn-link btn-sm" id="ln-undo">Undo the stock update to change the items</button>' : ''}</div>`) : '';
                    const u = box.querySelector('#ln-undo'); if (u) u.addEventListener('click', () => { undoStock = true; paintApplied(); lrows.querySelectorAll('select, input, button').forEach(x => { x.disabled = false; }); mm.q('#ln-add').disabled = false; });
                    const k = box.querySelector('#ln-keep'); if (k) k.addEventListener('click', () => { undoStock = false; paintApplied(); lrows.innerHTML = ''; lines0.forEach(addLine); mm.q('#ln-add').disabled = true; });
                };
                lines0.forEach(addLine); paintApplied(); lsum();
                mm.q('#ln-add').disabled = lock();
                mm.q('#ln-add').addEventListener('click', () => addLine());
                mm.q('[name=amount]').addEventListener('input', lsum);
                mm.q('#pay-add').addEventListener('click', () => addRow({ amount: Math.max(0, (Number(mm.q('[name=amount]').value) || 0) - [...rows.querySelectorAll('.p-amt')].reduce((s, i) => s + (Number(i.value) || 0), 0)) || '' }));
                mm.q('[name=amount]').addEventListener('input', sum); mm.q('[name=dueDate]').addEventListener('input', sum);
                mm.q('[name=orderId]').addEventListener('change', e => {
                    const o = D.orders.find(x => x.id === e.target.value); if (!o) return;
                    if (o.supplierId) mm.q('[name=supplierId]').value = o.supplierId;
                    const ds = mm.q('[name=description]'); if (!ds.value.trim()) ds.value = orderItemsText(o);
                    if (!lock() && !lrows.querySelector('.ln-row')) orderLines(o).forEach(addLine);
                });
                mm.el.querySelectorAll('[data-open]').forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); openFile(inv[a.dataset.open]); }));
                if (opt.addPayment) setTimeout(() => { const last = rows.querySelector('.pay-row:last-child .p-amt'); last && last.focus(); }, 80);
            },
            onSave: async (x, mm) => {
                if (!(x.amount > 0)) return 'The amount must be more than 0.';
                if (x.dueDate && x.dueDate < x.invoiceDate) return 'The due date cannot be before the invoice date.';
                if (D.invoices.some(i => i.id !== (inv && inv.id) && i.supplierId === x.supplierId && normName(i.invoiceNumber) === normName(x.invoiceNumber))) return `Invoice ${x.invoiceNumber} already exists for this supplier.`;
                const pay = [...mm.el.querySelectorAll('.pay-row')].map(d => ({ date: d.querySelector('.p-date').value, amount: round3(d.querySelector('.p-amt').value), method: d.querySelector('.p-method').value, reference: d.querySelector('.p-ref').value.trim() })).filter(p => p.amount > 0);
                if (pay.some(p => !p.date)) return 'Every payment needs a date.';
                const t = totals({ amount: x.amount, payments: pay });
                if (t.status === 'Overpaid' && !await confirmBox(`Payments (${fmtMoney(t.paid)}) are more than the invoice amount (${fmtMoney(t.amount)}). Save anyway?`, { ok: 'Save anyway', tone: 'warn' })) return 'Not saved.';
                for (const k of ['invoiceFile', 'receiptFile']) { const f = mm.q(`[data-file=${k}]`).files[0]; if (f && f.size > MAX_FILE) return `"${f.name}" is larger than 15 MB.`; }
                // only lines with a quantity count; prefilled lines left without a quantity are ignored
                const lines = [...mm.el.querySelectorAll('.ln-row')].map(d => ({ item: d.querySelector('.l-item').value, qty: round3(d.querySelector('.l-qty').value), price: round3(d.querySelector('.l-price').value) })).filter(l => l.qty > 0);
                const lineErr = lines.find(l => !l.item) ? 'Choose the kit or disposable on every item line that has a quantity.' : '';
                if (lineErr) return lineErr;
                const received = (x.receiptStatus || 'Pending') === 'Received';
                const doUndo = applied && (undoStock || !received);
                if (applied && !undoStock && !received && !await confirmBox(`Receipt status is no longer "Received": take the received quantities (${applied.lines.map(a => `${a.name} ${fmtInt(a.qty)}`).join(', ')}) back out of stock?`, { ok: 'Take them out', tone: 'warn' })) return 'Not saved.';
                const doApply = received && lines.length && (!applied || doUndo);
                const id = inv ? inv.id : push(r(base + '/invoices')).key;
                const o = D.orders.find(z => z.id === x.orderId);
                const rec = { orderId: x.orderId, orderNumber: o ? o.orderNumber : '', supplierId: x.supplierId, invoiceNumber: x.invoiceNumber.trim(), invoiceDate: x.invoiceDate, dueDate: x.dueDate || '', amount: round3(x.amount), receiptStatus: x.receiptStatus || 'Pending', description: x.description || '', payments: pay,
                    lines: applied && !doUndo ? invLines(inv) : lines.length ? lines : null };
                const toDelete = [];
                for (const k of ['invoiceFile', 'receiptFile']) {
                    const f = mm.q(`[data-file=${k}]`).files[0], old = inv && inv[k];
                    const rm = mm.q(`[data-remove=${k}]`);
                    if (f) { rec[k] = await uploadFile(id, k, f); if (old) toDelete.push(old); }
                    else if (rm && rm.checked) { rec[k] = null; if (old) toDelete.push(old); }
                }
                // stock: undo the earlier receipt if needed, then add the received items (one database write)
                let stockUpd = {}, appliedNow = null, stockMsg = '';
                if (doUndo) { stockUpd = stockUndoUpdates(applied.lines); rec.stockApplied = null; stockMsg = `took back out of stock ${applied.lines.map(a => `${a.name} ${fmtInt(a.qty)}`).join(', ')}`; }
                if (doApply) {
                    if (doUndo) applied.lines.forEach(a => { const k = (D[a.node] || []).find(z => z.id === a.id); if (k) { const key = `${a.node}/${a.id}`; k.currentQty = stockUpd[`${base}/${key}/currentQty`]; k.unitCost = stockUpd[`${base}/${key}/unitCost`]; } });
                    const res = stockApplyUpdates(lines, x.invoiceDate);
                    Object.assign(stockUpd, res.upd); appliedNow = res.applied;
                    rec.stockApplied = { at: new Date().toISOString(), by: actor(), lines: appliedNow };
                    stockMsg = [stockMsg, `added to stock ${appliedNow.map(a => `${a.name} +${fmtInt(a.qty)}${a.price ? ` @ ${fmtMoney(a.price, false)}` : ''}`).join(', ')}`].filter(Boolean).join('; ');
                }
                await update(r('/'), { ...stockUpd, ...Object.fromEntries(Object.entries({ ...rec, ...stamp(isNew) }).map(([f, v]) => [`${base}/invoices/${id}/${f}`, v])) });
                if (stockMsg) audit(MOD, 'Update', `Invoice ${rec.invoiceNumber}: ${stockMsg}`, rec.invoiceNumber);
                for (const f of toDelete) await deleteFile(f);
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} invoice ${rec.invoiceNumber} (${fmtMoney(rec.amount)}, paid ${fmtMoney(t.paid)})`, rec.invoiceNumber);
                toast(isNew ? 'Invoice saved.' : 'Invoice updated.');
            }
        });
        return m;
    }

    async function deleteInvoice(i) {
        if (!await confirmBox(`Delete invoice ${i.invoiceNumber}? Its payments and files are deleted too.`)) return;
        let upd = {};
        if (i.stockApplied && i.stockApplied.lines && await confirmBox(`This invoice added ${i.stockApplied.lines.map(a => `${a.name} +${fmtInt(a.qty)}`).join(', ')} to stock. Take those quantities back out of stock too?`, { ok: 'Yes, take them out', cancel: 'No, keep the stock' })) {
            upd = stockUndoUpdates(i.stockApplied.lines);
            audit(MOD, 'Update', `Invoice ${i.invoiceNumber} deleted: took back ${i.stockApplied.lines.map(a => `${a.name} ${fmtInt(a.qty)}`).join(', ')}`, i.invoiceNumber);
        }
        await update(r('/'), { ...upd, [`${base}/invoices/${i.id}`]: null });
        await deleteFile(i.invoiceFile); await deleteFile(i.receiptFile);
        audit(MOD, 'Delete', `Deleted invoice ${i.invoiceNumber}`, i.invoiceNumber); toast('Invoice deleted.');
    }

    function viewInvoice(i) {
        const t = totals(i), o = D.orders.find(x => x.id === i.orderId);
        const m = modal({
            title: `Invoice ${i.invoiceNumber}`, size: 'lg',
            body: `${statCards([{ label: 'Amount', value: fmtMoney(t.amount) }, { label: 'Paid', value: fmtMoney(t.paid), tone: 'green' }, { label: 'Balance', value: fmtMoney(t.balance), tone: t.balance > 0 ? 'red' : 'green' }])}
                <div class="kv"><div><div class="k">Supplier</div>${esc(supName(i.supplierId, i.supplierText))}</div><div><div class="k">Payment status</div>${payBadge(t)}</div>
                <div><div class="k">Invoice date</div>${esc(i.invoiceDate)}</div><div><div class="k">Due date</div>${esc(i.dueDate || '—')}</div>
                <div><div class="k">Order</div>${o ? `${esc(o.orderNumber)} — ${esc(orderItemsText(o).slice(0, 80))}` : esc(i.orderNumber || '—')}</div><div><div class="k">Receipt</div>${badge(i.receiptStatus || 'Pending', i.receiptStatus === 'Received' ? 'green' : 'gray')}</div>
                <div style="grid-column:1/-1"><div class="k">Description</div>${esc(i.description || '—')}</div>
                <div><div class="k">Invoice file</div>${i.invoiceFile ? `<a href="#" data-open="invoiceFile">📄 ${esc(i.invoiceFile.name)}</a>` : '—'}</div><div><div class="k">Receipt file</div>${i.receiptFile ? `<a href="#" data-open="receiptFile">🧾 ${esc(i.receiptFile.name)}</a>` : '—'}</div></div>
                ${invLines(i).length ? `<h4>Items received ${i.stockApplied ? badge('Added to stock', 'green') : badge(i.receiptStatus === 'Received' ? 'Not added' : 'Added when Received', 'gray')}</h4><table class="table"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Total</th></tr></thead><tbody>${invLines(i).map(l => { const it = itemOf(l.item); return `<tr><td>${it ? esc(it.k.name) : '<span class="muted">(deleted item)</span>'}${it && it.k.uom ? ` <span class="muted small">${esc(it.k.uom)}</span>` : ''}</td><td class="num">${fmtInt(l.qty)}</td><td class="num">${l.price ? fmtMoney(l.price, false) : '—'}</td><td class="num">${fmtMoney((Number(l.qty) || 0) * (Number(l.price) || 0), false)}</td></tr>`; }).join('')}</tbody></table>` : ''}
                <h4>Payments</h4>${payments(i).length ? `<table class="table"><thead><tr><th>Date</th><th class="num">Amount</th><th>Method</th><th>Reference</th></tr></thead><tbody>${payments(i).sort((a, b) => byText(a.date, b.date)).map(p => `<tr><td>${esc(p.date)}</td><td class="num">${fmtMoney(p.amount, false)}</td><td>${esc(p.method)}</td><td>${esc(p.reference)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No payments yet.</p>'}`,
            footer: `${canEdit ? '<button class="btn btn-success" data-x="pay">💵 Record payment</button><button class="btn btn-ghost" data-x="edit">✏️ Edit</button>' : ''}<button class="btn btn-ghost" data-close>Close</button>`
        });
        m.el.addEventListener('click', e => {
            const a = e.target.closest('[data-open]'); if (a) { e.preventDefault(); openFile(i[a.dataset.open]); return; }
            const x = e.target.dataset.x; if (!x) return; m.close();
            editInvoice(i, x === 'pay' ? { addPayment: true } : {});
        });
    }

    function exportInvoices() {
        const rows = (table && table.filtered ? table.filtered() : D.invoices);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.map(i => { const t = totals(i); const o = D.orders.find(x => x.id === i.orderId); return { 'Invoice number': i.invoiceNumber, 'Invoice date': i.invoiceDate, 'Due date': i.dueDate, 'Order number': o ? o.orderNumber : i.orderNumber, Supplier: supName(i.supplierId, i.supplierText), Description: i.description, [`Amount (${CURRENCY})`]: t.amount, [`Paid (${CURRENCY})`]: t.paid, [`Balance (${CURRENCY})`]: t.balance, 'Payment status': t.status + (t.overdue ? ' (Overdue)' : ''), 'Last payment': t.last, 'Receipt status': i.receiptStatus, 'Invoice file': i.invoiceFile ? i.invoiceFile.name : '', 'Receipt file': i.receiptFile ? i.receiptFile.name : '' }; })), 'Invoices');
        const pr = rows.flatMap(i => payments(i).map(p => ({ 'Invoice number': i.invoiceNumber, Supplier: supName(i.supplierId, i.supplierText), Date: p.date, [`Amount (${CURRENCY})`]: p.amount, Method: p.method, Reference: p.reference })));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pr.length ? pr : [{ Note: 'No payments' }]), 'Payments');
        XLSX.writeFile(wb, `Invoices_${todayStr()}.xlsx`);
    }

    // ---------- Files: Firebase Storage when available, otherwise the database (up to 3 MB) ----------
    const readDataUrl = (f) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(f); });
    async function uploadFile(invId, kind, f) {
        const meta = { name: f.name, type: f.type || '', size: f.size, uploadedAt: new Date().toISOString() };
        try {
            const path = `inventory/${invId}/${kind}_${Date.now()}_${f.name.replace(/[^\w.\-]+/g, '_')}`;
            const sr = storageRef(storage(), path);
            await uploadBytes(sr, f, { contentType: f.type || 'application/octet-stream' });
            return { ...meta, store: 'storage', path, url: await getDownloadURL(sr) };
        } catch (e) {
            if (f.size > MAX_DB_FILE) throw new Error(`"${f.name}" could not go to Firebase Storage (${e.code || e.message}) and is over 3 MB for the database. Turn on Storage or use a smaller file.`);
            const path = `${base}/files/${invId}_${kind}_${Date.now()}`;
            await set(r(path), { name: f.name, type: f.type || '', data: await readDataUrl(f) });
            return { ...meta, store: 'database', path };
        }
    }
    async function deleteFile(meta) {
        if (!meta || !meta.path) return;
        try { if (meta.store === 'storage') await deleteObject(storageRef(storage(), meta.path)); else await set(r(meta.path), null); } catch (e) { console.warn(e); }
    }
    async function openFile(meta) {
        if (!meta) return;
        if (meta.store === 'storage' && meta.url) { window.open(meta.url, '_blank'); return; }
        const w = window.open('', '_blank');
        if (w) w.document.write('<p style="font-family:sans-serif">Loading file…</p>');
        try {
            const s = (await get(r(meta.path))).val();
            if (!s) throw new Error('File not found.');
            const blob = await (await fetch(s.data)).blob();
            const url = URL.createObjectURL(blob);
            if (w) w.location.href = url; else { const a = document.createElement('a'); a.href = url; a.download = meta.name; a.click(); }
        } catch (e) { if (w) w.close(); toast('Could not open the file: ' + e.message, 'err'); }
    }

    // ---------- shared ----------
    async function delMany(section, rows, label) {
        const S = Object.values(STOCKS).find(x => x.node === section);
        if (S) {
            const used = rows.filter(k => D.orders.some(o => (o[S.ids] || []).includes(k.id)));
            if (used.length && !await confirmBox(`${used.length} of these ${S.many} appear in orders. The orders will keep working but will no longer list those ${S.many}. Continue?`, { ok: 'Continue', tone: 'warn' })) return;
        }
        if (!await confirmBox(rows.length === 1 ? `Delete ${label} "${rows[0].name}"?` : `Delete ${rows.length} ${label}s?`)) return;
        const upd = {}; rows.forEach(x => { upd[`${base}/${section}/${x.id}`] = null; });
        await update(r('/'), upd);
        audit(MOD, 'Delete', `Deleted ${rows.length} ${label}(s): ${rows.slice(0, 5).map(x => x.name).join(', ')}`);
        toast('Deleted.');
    }

    render();
    return () => unsub();
}
