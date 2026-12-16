// Referral Manager: Referral Out / Referral In price lists per lab, calculator, Excel/Word/PDF exports.
// Data: apps/referral/<out|in>/{ labs/<id>:{name,order}, tests/<id>:{name,sample,tat,categoryId?,prices:{<labId>:number}}, categories/<id>:{name,order} }
// A missing price (or 0 in the old data) means "not offered by this lab".
import { r, update, onValue, push, appPath } from '../../core/firebase.js';
import { can, tabAllowed } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, fmtMoney, num, byText, objToList, normName, downloadBlob, safeFileName, todayStr, CURRENCY } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, tabBar, pageHeader, statCards, badge } from '../../core/ui.js';
import { openImport } from '../../core/importer.js';
import { audit, stamp } from '../../core/store.js';

const MOD = 'Referral Manager';
const SIDES = [['out', 'Referral Out'], ['in', 'Referral In']];
const fmtP = (v) => (v === null || v === undefined || v === '' || Number(v) === 0) ? '–' : fmtMoney(v, false);
const priceOf = (t, labId) => { const v = t.prices && t.prices[labId]; return v === undefined || v === null || Number(v) === 0 ? null : Number(v); };

export function mount(el) {
    const sides = SIDES.filter(([k]) => tabAllowed('referral', k));
    if (!sides.length) { el.innerHTML = '<div class="card">Your role cannot see any Referral tab.</div>'; return; }
    let side = sides[0][0];
    let data = { labs: [], tests: [], categories: [] };
    let unsub = null, table = null;
    const calc = { out: { lab: '', items: [] }, in: { lab: '', items: [] } };
    const canAdd = can('referral', 'add'), canEdit = can('referral', 'edit'), canDel = can('referral', 'delete');

    el.innerHTML = `${pageHeader({ title: 'Referral Manager', subtitle: `Test prices per lab (${CURRENCY})`, icon: '🧪' })}
        <div id="rf-tabs"></div><div id="rf-stats"></div>
        <div class="card" id="rf-calc"></div>
        <div class="card"><div class="card-head"><div><h2 id="rf-title"></h2><p>Click a row to edit it. Empty cells mean the lab does not offer the test.</p></div></div><div id="rf-table"></div></div>`;
    const $ = (s) => el.querySelector(s);
    const base = () => appPath('referral', side);
    const labs = () => [...data.labs].sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || byText(a.name, b.name));
    const cats = () => [...data.categories].sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || byText(a.name, b.name));
    const catName = (id) => (data.categories.find(c => c.id === id) || {}).name || 'Uncategorised';

    function renderTabs() {
        $('#rf-tabs').innerHTML = tabBar(sides, side);
    }
    $('#rf-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab !== side) { side = b.dataset.tab; load(); } });

    function load() {
        unsub && unsub();
        renderTabs();
        $('#rf-title').textContent = side === 'out' ? 'Referral Out price list' : 'Referral In price list';
        buildTable();
        unsub = onValue(r(base()), s => {
            const v = s.val() || {};
            data = { labs: objToList(v.labs), tests: objToList(v.tests), categories: objToList(v.categories) };
            refresh();
        }, e => toast('Cannot load prices: ' + e.message, 'err'));
    }

    function buildTable() {
        const cols = () => {
            const c = [{ key: 'name', label: 'Test name', tdClass: 'wide', render: t => `<b>${esc(t.name)}</b>` }];
            if (side === 'in') c.push({ key: 'category', label: 'Category', value: t => catName(t.categoryId), filter: true });
            c.push({ key: 'sample', label: 'Sample', filter: true }, { key: 'tat', label: 'TAT', filter: true });
            labs().forEach(l => c.push({ key: 'lab_' + l.id, label: l.name, type: 'money', value: t => priceOf(t, l.id), render: t => fmtP(priceOf(t, l.id)), exportValue: t => priceOf(t, l.id) ?? '' }));
            c.push({ key: 'offered', label: 'Labs offering', type: 'number', value: t => labs().filter(l => priceOf(t, l.id) !== null).length, hidden: true });
            return c;
        };
        table = new DataTable($('#rf-table'), {
            columns: cols(), pageSize: 100, exportName: side === 'out' ? 'Referral_Out_prices' : 'Referral_In_prices', sheetName: 'Prices',
            initialSort: side === 'in' ? { key: 'category', dir: 'asc' } : { key: 'name', dir: 'asc' },
            searchPlaceholder: 'Search tests…', selectable: canDel,
            bulkActions: canDel ? [{ key: 'delete', label: 'Delete selected', tone: 'danger' }] : [],
            toolbarHtml: `
                ${canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ Add test</button>' : ''}
                ${canEdit ? '<button class="btn btn-ghost btn-sm" data-tool="labs">🏢 Labs</button>' : ''}
                ${canEdit && side === 'in' ? '<button class="btn btn-ghost btn-sm" data-tool="cats">📁 Categories</button>' : ''}
                ${canAdd ? '<button class="btn btn-ghost btn-sm" data-tool="import">⬆ Import</button>' : ''}
                <button class="btn btn-ghost btn-sm" data-tool="report">🖨 Word / PDF</button>`,
            onToolbar: (t) => ({ add: () => editTest(null), labs: manageLabs, cats: manageCats, import: importPrices, report: reportDialog }[t])(),
            onRowClick: canEdit ? (t) => editTest(t) : null,
            rowActions: (t) => [canEdit ? actBtn('edit', '✏️', 'Edit') : '', actBtn('calc', '🧮', 'Add to calculator'), canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: (a, t) => a === 'edit' ? editTest(t) : a === 'calc' ? addToCalc(t.id) : deleteTests([t]),
            onBulk: (k, rows) => k === 'delete' && deleteTests(rows)
        });
        table._cols = cols;
    }

    let lastLabSig = '';
    function refresh() {
        const sig = labs().map(l => l.id + l.name).join('|') + side;
        if (sig !== lastLabSig) { lastLabSig = sig; table.setColumns(table._cols()); }
        table.setRows(data.tests);
        $('#rf-stats').innerHTML = statCards([
            { label: 'Tests', value: data.tests.length.toLocaleString() },
            { label: 'Labs', value: data.labs.length, tone: 'green' },
            ...(side === 'in' ? [{ label: 'Categories', value: data.categories.length, tone: 'violet' }] : []),
            { label: 'Tests with no price', value: data.tests.filter(t => !labs().some(l => priceOf(t, l.id) !== null)).length, tone: 'amber' }
        ]);
        renderCalc();
    }

    // ---------- Calculator ----------
    function renderCalc() {
        const c = calc[side];
        const ls = labs();
        if (c.lab && !ls.some(l => l.id === c.lab)) c.lab = '';
        c.items = c.items.filter(id => data.tests.some(t => t.id === id));
        const tests = c.items.map(id => data.tests.find(t => t.id === id));
        const missing = c.lab ? tests.filter(t => priceOf(t, c.lab) === null) : [];
        const total = c.lab ? tests.reduce((s, t) => s + (priceOf(t, c.lab) || 0), 0) : 0;
        const perLab = ls.map(l => ({ l, total: tests.reduce((s, t) => s + (priceOf(t, l.id) || 0), 0), miss: tests.filter(t => priceOf(t, l.id) === null).length }));
        const best = perLab.filter(x => !x.miss && tests.length).sort((a, b) => a.total - b.total)[0];
        $('#rf-calc').innerHTML = `
            <div class="card-head"><div><h2>🧮 Price calculator</h2><p>Pick a lab, then search and add tests. The comparison shows the same tests at every lab.</p></div>
                ${c.items.length ? '<div class="row gap"><button class="btn btn-ghost btn-sm" data-calc="export">⬇ Excel</button><button class="btn btn-link btn-sm" data-calc="clear">Clear</button></div>' : ''}</div>
            <div class="form-grid">
                <div class="field"><label>Lab</label><select id="calc-lab"><option value="">— Choose lab —</option>${ls.map(l => `<option value="${esc(l.id)}" ${l.id === c.lab ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
                <div class="field span-2" style="position:relative"><label>Search and add tests</label><input id="calc-search" type="search" placeholder="Type a test name…" autocomplete="off"><div class="search-pop" hidden></div></div>
            </div>
            ${tests.length ? `
            <div class="split" style="margin-top:12px">
                <div><table class="table"><thead><tr><th>Test</th><th class="num">Price</th><th></th></tr></thead><tbody>
                    ${tests.map(t => { const p = c.lab ? priceOf(t, c.lab) : null; return `<tr><td>${esc(t.name)}</td><td class="num">${!c.lab ? '<span class="muted">choose lab</span>' : p === null ? '<span class="badge badge-amber">Not offered</span>' : fmtMoney(p, false)}</td><td class="col-actions"><button class="icon-btn danger" data-rm="${esc(t.id)}" title="Remove">✕</button></td></tr>`; }).join('')}
                </tbody></table>
                <div class="calc-total"><span>${tests.length} test${tests.length === 1 ? '' : 's'}${missing.length ? ` · <span class="badge badge-amber">${missing.length} not offered</span>` : ''}</span><b>${c.lab ? fmtMoney(total) : '—'}</b></div></div>
                <div><table class="table"><thead><tr><th>Lab</th><th class="num">Total</th><th>Coverage</th></tr></thead><tbody>
                    ${perLab.sort((a, b) => (a.miss - b.miss) || (a.total - b.total)).map(x => `<tr class="${x.l.id === c.lab ? 'row-selected' : ''}"><td>${esc(x.l.name)} ${best && best.l.id === x.l.id ? badge('Cheapest', 'green') : ''}</td><td class="num">${fmtMoney(x.total, false)}</td><td>${x.miss ? badge(`${x.miss} missing`, 'amber') : badge('All', 'green')}</td></tr>`).join('')}
                </tbody></table></div>
            </div>` : '<p class="muted" style="margin:12px 0 0">No tests added yet.</p>'}`;
        const box = $('#rf-calc');
        box.querySelector('#calc-lab').addEventListener('change', e => { c.lab = e.target.value; renderCalc(); });
        const inp = box.querySelector('#calc-search'), pop = box.querySelector('.search-pop');
        inp.addEventListener('input', () => {
            const q = normName(inp.value);
            if (!q) { pop.hidden = true; return; }
            const hits = data.tests.filter(t => normName(t.name).includes(q)).slice(0, 20);
            pop.innerHTML = hits.length ? hits.map(t => `<button data-add="${esc(t.id)}" ${c.items.includes(t.id) ? 'disabled' : ''}><span>${esc(t.name)}</span><span class="muted">${c.items.includes(t.id) ? 'Added' : c.lab ? fmtP(priceOf(t, c.lab)) : '+ Add'}</span></button>`).join('') : '<div class="muted small" style="padding:10px">No matching tests</div>';
            pop.hidden = false;
        });
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { const b = pop.querySelector('[data-add]:not([disabled])'); if (b) { e.preventDefault(); addToCalc(b.dataset.add); } } });
        document.addEventListener('click', ev => { if (!box.contains(ev.target)) pop.hidden = true; }, { once: true });
        box.onclick = (e) => {
            const a = e.target.closest('[data-add]'); if (a) { addToCalc(a.dataset.add); return; }
            const rm = e.target.closest('[data-rm]'); if (rm) { c.items = c.items.filter(x => x !== rm.dataset.rm); renderCalc(); return; }
            const b = e.target.closest('[data-calc]');
            if (b && b.dataset.calc === 'clear') { c.items = []; renderCalc(); }
            if (b && b.dataset.calc === 'export') {
                const aoa = [['Test', ...ls.map(l => l.name)], ...tests.map(t => [t.name, ...ls.map(l => priceOf(t, l.id) ?? '')]), ['TOTAL', ...ls.map(l => tests.reduce((s, t) => s + (priceOf(t, l.id) || 0), 0))]];
                const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Quote');
                XLSX.writeFile(wb, `Referral_${side}_quote_${todayStr()}.xlsx`);
            }
        };
    }
    function addToCalc(id) {
        const c = calc[side];
        if (!c.items.includes(id)) c.items.push(id);
        renderCalc();
        $('#rf-calc').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        setTimeout(() => { const i = $('#calc-search'); if (i) { i.value = ''; i.focus(); } }, 50);
    }

    // ---------- Tests ----------
    function editTest(t) {
        const isNew = !t;
        const ls = labs();
        const fields = [
            { key: 'name', label: 'Test name', required: true, span: side === 'in' ? 1 : 2 },
            ...(side === 'in' ? [{ key: 'categoryId', label: 'Category', type: 'select', options: () => cats().map(c => ({ value: c.id, label: c.name })) }] : []),
            { key: 'sample', label: 'Sample type', placeholder: 'e.g. Serum' },
            { key: 'tat', label: 'TAT (turnaround time)', placeholder: 'e.g. Daily', span: side === 'in' ? 1 : 2 },
            { key: '_h', type: 'static', label: `Prices (${CURRENCY}) — leave empty if the lab does not offer it`, span: 3, html: '' },
            ...ls.map(l => ({ key: 'p_' + l.id, label: l.name, type: 'money', min: 0 }))
        ];
        const values = t ? { ...t, ...Object.fromEntries(ls.map(l => ['p_' + l.id, priceOf(t, l.id) ?? ''])) } : {};
        formModal({
            title: isNew ? 'Add test' : `Edit — ${t.name}`, fields, values, size: 'lg', saveLabel: isNew ? 'Add test' : 'Save changes',
            onSave: async (d) => {
                const name = d.name.trim();
                const dup = data.tests.find(x => normName(x.name) === normName(name) && (!t || x.id !== t.id));
                if (dup) return `"${dup.name}" already exists.`;
                const prices = {};
                ls.forEach(l => { const v = d['p_' + l.id]; if (v !== null && v !== undefined && Number(v) > 0) prices[l.id] = Number(v); });
                const rec = { name, sample: d.sample || '', tat: d.tat || '', prices, ...(side === 'in' ? { categoryId: d.categoryId || null } : {}) };
                const id = t ? t.id : push(r(base() + '/tests')).key;
                await update(r(`${base()}/tests/${id}`), { ...rec, ...stamp(isNew) });
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} ${side === 'out' ? 'Referral Out' : 'Referral In'} test ${name}`, name);
                toast(isNew ? 'Test added.' : 'Test saved.');
            }
        });
    }

    async function deleteTests(rows) {
        if (!await confirmBox(rows.length === 1 ? `Delete the test "${rows[0].name}"?` : `Delete ${rows.length} tests?`)) return;
        const upd = {};
        rows.forEach(t => { upd[`${base()}/tests/${t.id}`] = null; });
        await update(r('/'), upd);
        audit(MOD, 'Delete', `Deleted ${rows.length} ${side} test(s): ${rows.slice(0, 5).map(t => t.name).join(', ')}${rows.length > 5 ? '…' : ''}`);
        toast(`${rows.length} test(s) deleted.`);
    }

    // ---------- Labs ----------
    function manageLabs() {
        const m = modal({ title: `Labs — ${side === 'out' ? 'Referral Out' : 'Referral In'}`, size: 'md', body: '<div id="labs-body"></div>', footer: '<button class="btn btn-primary" data-close>Done</button>' });
        const draw = () => {
            const ls = labs();
            m.q('#labs-body').innerHTML = `
                <div class="form-grid">
                    <div class="field"><label>New lab name</label><input id="nl-name"></div>
                    <div class="field"><label>Copy prices from (optional)</label><select id="nl-clone"><option value="">— Start empty —</option>${ls.map(l => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</select></div>
                    <div class="field field-check"><button class="btn btn-primary" id="nl-add">+ Add lab</button></div>
                </div>
                <ul class="list-plain" style="margin-top:14px">${ls.map((l, i) => `<li><span><b>${esc(l.name)}</b> <span class="muted small">${data.tests.filter(t => priceOf(t, l.id) !== null).length} priced tests</span></span>
                    <span class="row gap"><button class="icon-btn" data-up="${i}" title="Move up" ${i ? '' : 'disabled'}>▲</button><button class="icon-btn" data-ren="${esc(l.id)}" title="Rename">✏️</button>${canDel ? `<button class="icon-btn danger" data-del="${esc(l.id)}" title="Delete">🗑</button>` : ''}</span></li>`).join('') || '<li class="muted">No labs yet.</li>'}</ul>`;
        };
        draw();
        m.el.addEventListener('click', async e => {
            if (e.target.id === 'nl-add') {
                const name = m.q('#nl-name').value.trim();
                if (!name) return toast('Enter a lab name.', 'warn');
                if (data.labs.some(l => normName(l.name) === normName(name))) return toast('This lab already exists.', 'warn');
                const id = push(r(base() + '/labs')).key;
                const upd = { [`${base()}/labs/${id}`]: { name, order: data.labs.length } };
                const from = m.q('#nl-clone').value;
                if (from) data.tests.forEach(t => { const p = priceOf(t, from); if (p !== null) upd[`${base()}/tests/${t.id}/prices/${id}`] = p; });
                await update(r('/'), upd);
                data.labs.push({ id, name, order: data.labs.length });
                audit(MOD, 'Create', `Added lab ${name} to ${side}${from ? ' (prices copied)' : ''}`, name);
                toast(`Lab ${name} added.`); draw();
            }
            const ren = e.target.closest('[data-ren]');
            if (ren) {
                const l = data.labs.find(x => x.id === ren.dataset.ren);
                formModal({ title: 'Rename lab', size: 'sm', fields: [{ key: 'name', label: 'Lab name', required: true, span: 3 }], values: { name: l.name }, onSave: async d => {
                    await update(r(`${base()}/labs/${l.id}`), { name: d.name.trim() }); audit(MOD, 'Update', `Renamed lab ${l.name} to ${d.name}`, d.name); l.name = d.name.trim(); draw();
                } });
            }
            const up = e.target.closest('[data-up]');
            if (up) {
                const ls = labs(); const i = Number(up.dataset.up);
                [ls[i - 1], ls[i]] = [ls[i], ls[i - 1]];
                const upd = {}; ls.forEach((l, k) => { l.order = k; upd[`${base()}/labs/${l.id}/order`] = k; });
                await update(r('/'), upd); draw();
            }
            const del = e.target.closest('[data-del]');
            if (del) {
                const l = data.labs.find(x => x.id === del.dataset.del);
                if (!await confirmBox(`Delete the lab "${l.name}" and all its prices? This cannot be undone.`)) return;
                const upd = { [`${base()}/labs/${l.id}`]: null };
                data.tests.forEach(t => { if (t.prices && t.prices[l.id] !== undefined) upd[`${base()}/tests/${t.id}/prices/${l.id}`] = null; });
                await update(r('/'), upd);
                data.labs = data.labs.filter(x => x.id !== l.id);
                audit(MOD, 'Delete', `Deleted lab ${l.name} from ${side}`, l.name); draw();
            }
        });
    }

    // ---------- Categories (Referral In) ----------
    function manageCats() {
        const m = modal({ title: 'Categories — Referral In', size: 'sm', body: '<div id="cat-body"></div>', footer: '<button class="btn btn-primary" data-close>Done</button>' });
        const draw = () => {
            m.q('#cat-body').innerHTML = `<div class="row gap"><input id="nc-name" placeholder="New category"><button class="btn btn-primary" id="nc-add">Add</button></div>
                <ul class="list-plain" style="margin-top:12px">${cats().map(c => `<li><span>${esc(c.name)} <span class="muted small">${data.tests.filter(t => t.categoryId === c.id).length} tests</span></span><span><button class="icon-btn" data-ren="${esc(c.id)}">✏️</button>${canDel ? `<button class="icon-btn danger" data-del="${esc(c.id)}">🗑</button>` : ''}</span></li>`).join('')}</ul>
                <p class="muted small">Deleting a category keeps its tests; they become "Uncategorised".</p>`;
        };
        draw();
        m.el.addEventListener('click', async e => {
            if (e.target.id === 'nc-add') {
                const name = m.q('#nc-name').value.trim();
                if (!name || data.categories.some(c => normName(c.name) === normName(name))) return toast('Enter a new, unique category name.', 'warn');
                const id = push(r(base() + '/categories')).key;
                await update(r(`${base()}/categories/${id}`), { name, order: data.categories.length });
                data.categories.push({ id, name, order: data.categories.length }); audit(MOD, 'Create', `Added category ${name}`, name); draw();
            }
            const ren = e.target.closest('[data-ren]');
            if (ren) { const c = data.categories.find(x => x.id === ren.dataset.ren); const n = prompt('Category name', c.name); if (n && n.trim()) { await update(r(`${base()}/categories/${c.id}`), { name: n.trim() }); c.name = n.trim(); draw(); } }
            const del = e.target.closest('[data-del]');
            if (del) {
                const c = data.categories.find(x => x.id === del.dataset.del);
                if (!await confirmBox(`Delete the category "${c.name}"? Its tests become "Uncategorised".`)) return;
                const upd = { [`${base()}/categories/${c.id}`]: null };
                data.tests.filter(t => t.categoryId === c.id).forEach(t => { upd[`${base()}/tests/${t.id}/categoryId`] = null; });
                await update(r('/'), upd); data.categories = data.categories.filter(x => x.id !== c.id); audit(MOD, 'Delete', `Deleted category ${c.name}`, c.name); draw();
            }
        });
    }

    // ---------- Import ----------
    function importPrices() {
        const ls = labs();
        const fields = [
            { key: 'name', label: 'Test Name', required: true, aliases: ['test', 'test name', 'name', 'testname'] },
            ...(side === 'in' ? [{ key: 'category', label: 'Category', aliases: ['category name'] }] : []),
            { key: 'sample', label: 'Sample', aliases: ['sample type', 'specimen'] },
            { key: 'tat', label: 'TAT', aliases: ['turnaround', 'turnaround time'] },
            ...ls.map(l => ({ key: 'p_' + l.id, label: l.name, type: 'number' }))
        ];
        openImport({
            title: `Import ${side === 'out' ? 'Referral Out' : 'Referral In'} prices`, fields, uniqueKey: 'name', templateName: `Referral_${side}`,
            note: 'One row per test. Price columns must use the lab names exactly as they appear in this app. Add any new lab first with the "Labs" button. Empty price cells are ignored when updating.',
            modes: [{ value: 'upsert', label: 'Add new tests and update existing ones' }, { value: 'add', label: 'Add new tests only (skip existing)' }],
            validate: (row) => ({ warning: ls.some(l => row['p_' + l.id] !== null) ? null : 'No prices in this row' }),
            onCommit: async (rows, mode) => {
                const byName = new Map(data.tests.map(t => [normName(t.name), t]));
                const catByName = new Map(data.categories.map(c => [normName(c.name), c.id]));
                const upd = {}; let added = 0, updated = 0, skipped = 0;
                rows.forEach(row => {
                    let catId;
                    if (side === 'in' && row.category) {
                        catId = catByName.get(normName(row.category));
                        if (!catId) { catId = push(r(base() + '/categories')).key; catByName.set(normName(row.category), catId); upd[`${base()}/categories/${catId}`] = { name: row.category, order: catByName.size }; }
                    }
                    const ex = byName.get(normName(row.name));
                    if (ex && mode === 'add') { skipped++; return; }
                    const id = ex ? ex.id : push(r(base() + '/tests')).key;
                    const p = `${base()}/tests/${id}`;
                    if (!ex) upd[p] = { name: row.name, sample: row.sample || '', tat: row.tat || '', prices: {}, ...(catId ? { categoryId: catId } : {}), ...stamp(true) };
                    else {
                        if (row.sample) upd[p + '/sample'] = row.sample;
                        if (row.tat) upd[p + '/tat'] = row.tat;
                        if (catId) upd[p + '/categoryId'] = catId;
                        upd[p + '/updatedAt'] = Date.now();
                    }
                    ls.forEach(l => { const v = row['p_' + l.id]; if (v !== null && v !== undefined) { if (ex) upd[`${p}/prices/${l.id}`] = v > 0 ? v : null; else if (v > 0) upd[p].prices[l.id] = v; } });
                    ex ? updated++ : added++;
                });
                const { bulkUpdate } = await import('../../core/firebase.js');
                await bulkUpdate(upd);
                audit(MOD, 'Import', `Imported ${side} prices: ${added} added, ${updated} updated, ${skipped} skipped`);
                return { added, updated, skipped };
            }
        });
    }

    // ---------- Word / PDF report ----------
    function reportDialog() {
        const ls = labs();
        formModal({
            title: 'Word / PDF report', size: 'sm', saveLabel: 'Create report',
            fields: [
                { key: 'scope', label: 'Labs', type: 'select', required: true, span: 3, options: [{ value: 'all', label: 'All labs (full matrix)' }, ...ls.map(l => ({ value: l.id, label: l.name }))], default: 'all' },
                { key: 'format', label: 'Format', type: 'select', required: true, span: 3, options: [{ value: 'pdf', label: 'PDF (print)' }, { value: 'word', label: 'Word (.doc)' }], default: 'pdf' },
                { key: 'filtered', label: 'Only the rows currently shown in the table (search and filters)', type: 'checkbox', span: 3, default: true }
            ],
            onSave: async (d) => {
                const rows = d.filtered ? table.filtered() : data.tests;
                const cols = d.scope === 'all' ? ls : ls.filter(l => l.id === d.scope);
                const title = `BioSenses ${side === 'out' ? 'Referral Out' : 'Referral In'} Price List${d.scope === 'all' ? '' : ' — ' + cols[0].name}`;
                const groups = side === 'in'
                    ? [...cats(), { id: undefined, name: 'Uncategorised' }].map(c => ({ name: c.name, rows: rows.filter(t => (t.categoryId || undefined) === c.id && (c.id !== undefined || !data.categories.some(x => x.id === t.categoryId))) })).filter(g => g.rows.length)
                    : [{ name: '', rows }];
                let n = 0;
                const html = `<div style="font-family:Arial,sans-serif;color:#1e293b">
                    <h2 style="margin:0 0 4px">${esc(title)}</h2><p style="font-size:11px;color:#64748b;margin:0 0 14px">Prices in ${CURRENCY} · Generated ${esc(todayStr())}</p>
                    <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:11px">
                    <thead><tr style="background:#f1f5f9"><th>#</th><th style="text-align:left">Test</th><th>Sample</th><th>TAT</th>${cols.map(l => `<th style="text-align:right">${esc(l.name)}</th>`).join('')}</tr></thead><tbody>
                    ${groups.map(g => `${g.name ? `<tr style="background:#e2e8f0"><td colspan="${4 + cols.length}"><b>${esc(g.name)}</b> (${g.rows.length})</td></tr>` : ''}
                        ${[...g.rows].sort((a, b) => byText(a.name, b.name)).map(t => `<tr><td style="text-align:center;color:#64748b">${++n}</td><td><b>${esc(t.name)}</b></td><td>${esc(t.sample || '')}</td><td>${esc(t.tat || '')}</td>${cols.map(l => `<td style="text-align:right">${fmtP(priceOf(t, l.id))}</td>`).join('')}</tr>`).join('')}`).join('')}
                    </tbody></table></div>`;
                const file = `${safeFileName(title)}_${todayStr()}`;
                if (d.format === 'word') {
                    downloadBlob(new Blob(['﻿<html><head><meta charset="utf-8"></head><body>' + html + '</body></html>'], { type: 'application/msword' }), file + '.doc');
                } else {
                    const w = window.open('', '_blank');
                    if (!w) return 'Your browser blocked the print window. Allow pop-ups for this site.';
                    w.document.write(`<!DOCTYPE html><html><head><title>${esc(title)}</title><style>@page{size:${cols.length > 4 ? 'landscape' : 'portrait'};margin:12mm} body{margin:0}</style></head><body>${html}<script>window.onload=()=>{window.print();}<\/script></body></html>`);
                    w.document.close();
                }
                audit(MOD, 'Export', `Created ${d.format.toUpperCase()} report: ${title}`);
            }
        });
    }

    load();
    return () => unsub && unsub();
}
