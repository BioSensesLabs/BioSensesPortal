// Budget · Fixed assets: register, automatic monthly depreciation (straight line or declining balance),
// schedules, and disposal / sale with gain or loss.
import { DataTable, actBtn } from '../../core/table.js';
import { esc, downloadBlob, safeFileName } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, statCards, badge } from '../../core/ui.js';
import { depreciationSchedule, assetState, depByMonth, r3, sum, ymOf } from './calc.js?v=2026.12.28-5';
import { meter } from './charts.js?v=2026.12.28-5';
import { amt, monthLabel, catBar, wireCat } from './index.js?v=2026.12.28-5';

const STATUS_TONE = { Active: 'green', 'Fully depreciated': 'amber', Disposed: 'gray', 'Not in use yet': 'blue' };

export function render(ctx, body) {
    const ym = ctx.today.slice(0, 7), year = Number(ctx.today.slice(0, 4));
    const S = (a) => assetState(a, ym);
    const catName = (id) => (ctx.D.assetCats.find(c => c.id === id) || {}).name || '';
    body.innerHTML = '<div id="as-cat"></div><div id="as-stats"></div><div class="card"><div id="as-table"></div></div>';
    // through the Category filter (a fixed-asset category)
    const list = () => ctx.catActive(['asset']) ? ctx.D.assets.filter(a => ctx.catMatchAsset(a)) : ctx.D.assets;
    const paintCat = () => { const el = body.querySelector('#as-cat'); el.innerHTML = catBar(ctx, ['asset'], 'assets'); wireCat(ctx, el, refresh); };
    const stats = () => {
        const A = list(), st = A.map(a => ({ a, s: S(a) })), live = st.filter(x => !x.s.disposed);
        body.querySelector('#as-stats').innerHTML = statCards([
            { label: 'Assets', value: String(A.length), tone: 'blue', sub: `${live.length} in use · ${A.length - live.length} disposed` },
            { label: 'Original cost', html: ctx.moneyH(sum(live.map(x => r3(x.a.cost)))), tone: 'gray' },
            { label: 'Accumulated depreciation', html: ctx.moneyH(sum(live.map(x => x.s.acc))), tone: 'violet' },
            { label: 'Net book value', html: ctx.moneyH(sum(live.map(x => x.s.nbv))), tone: 'green' },
            { label: `Depreciation ${year}`, html: ctx.moneyH(sum(depByMonth(A, year))), tone: 'violet', sub: 'calculated monthly, automatically' },
            { label: 'Ending this year', value: String(live.filter(x => x.s.endYm && x.s.endYm.startsWith(String(year))).length), tone: 'amber', sub: 'become fully depreciated' }
        ]);
    };
    const table = new DataTable(body.querySelector('#as-table'), {
        exportName: 'Budget_Fixed_assets', sheetName: 'Fixed assets', initialSort: { key: 'code', dir: 'asc' }, searchPlaceholder: 'Search code, asset, serial, supplier…',
        columns: [
            { key: 'code', label: 'Code', render: a => `<b>${esc(a.code || '')}</b>` },
            { key: 'name', label: 'Asset', render: a => `<b>${esc(a.name)}</b>${a.serial ? `<div class="muted small">S/N ${esc(a.serial)}</div>` : ''}`, searchValue: a => `${a.name} ${a.serial || ''} ${a.supplier || ''} ${a.location || ''}` },
            { key: 'cat', label: 'Category', value: a => catName(a.categoryId), filter: true },
            { key: 'project', label: 'Project', value: a => ctx.projName(ctx.projOf(a)), filter: true, filterLabel: 'All projects' },
            { key: 'cc', label: 'Cost centre', value: a => ctx.ccName(a.costCentreId), filter: true },
            { key: 'inUseDate', label: 'In use from' },
            { key: 'cost', label: 'Cost', type: 'money', value: a => r3(a.cost), sum: true, sumRender: amt, render: a => amt(a.cost) },
            { key: 'life', label: 'Life', value: a => Number(a.lifeMonths) || 0, type: 'number', render: a => `${esc(Math.round(a.lifeMonths / 12 * 10) / 10)} yrs` },
            { key: 'method', label: 'Method', value: a => a.method === 'declining' ? `Declining ${a.dbRate}%` : 'Straight line' },
            { key: 'acc', label: 'Accum. dep.', type: 'money', value: a => S(a).acc, sum: true, sumRender: amt, render: a => amt(S(a).acc) },
            { key: 'nbv', label: 'Book value', type: 'money', value: a => S(a).nbv, sum: true, sumRender: amt, render: a => `<b>${amt(S(a).nbv)}</b><div style="width:90px">${meter(S(a).pct, '#7c5cdb')}</div>` },
            { key: 'status', label: 'Status', value: a => S(a).status, filter: true, render: a => { const s = S(a); return badge(s.status, STATUS_TONE[s.status]) + (s.endYm && !s.disposed ? `<div class="muted small">${s.fully ? 'since' : 'ends'} ${esc(monthLabel(s.endYm))}</div>` : ''); } }
        ],
        rowActions: a => [actBtn('view', '📈', 'Depreciation schedule'), ctx.canEdit ? actBtn('edit', '✎', 'Edit') : '', ctx.canEdit && !a.disposedDate ? actBtn('dispose', '⇥', 'Dispose / sell') : '', ctx.canDel ? actBtn('del', '🗑', 'Delete', 'danger') : ''].join(''),
        onRowClick: a => schedule(a),
        onAction: (k, a) => { if (k === 'view') schedule(a); if (k === 'edit') edit(a); if (k === 'dispose') dispose(a); if (k === 'del') del(a); },
        toolbarHtml: ctx.canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ Add asset</button>' : '',
        onToolbar: k => { if (k === 'add') edit(null); }
    });
    function refresh() { paintCat(); stats(); table.setRows(list()); }
    refresh();

    function nextCode() {
        const n = Math.max(0, ...ctx.D.assets.map(a => Number(String(a.code || '').replace(/\D/g, '')) || 0)) + 1;
        return `FA-${String(n).padStart(3, '0')}`;
    }
    function edit(a) {
        const lockFin = !!(a && ctx.isClosed(a.inUseDate));
        const v = a ? { ...a, lifeYears: a.lifeMonths / 12, projectId: ctx.projOf(a) } : { code: nextCode(), purchaseDate: ctx.today, inUseDate: ctx.today, salvage: 0, method: 'straight', projectId: ctx.defaultProject() };
        const fin = (f) => ({ ...f, readonly: lockFin });
        formModal({
            title: a ? `Edit ${a.code} · ${a.name}` : 'Add fixed asset', size: 'lg', values: v,
            extraBody: `${lockFin ? `<div class="notice">Depreciation of this asset is already in a closed month, so its cost, dates, life and method are locked.</div>` : ''}<div class="bg-sum" id="as-preview"></div>`,
            fields: [
                { key: 'code', label: 'Code', required: true, span: 1 },
                { key: 'name', label: 'Asset', required: true, span: 2 },
                fin({ key: 'categoryId', label: 'Category', type: 'select', required: true, options: ctx.D.assetCats.map(c => ({ value: c.id, label: c.name })), span: 1 }),
                { key: 'projectId', label: 'Project', type: 'select', required: true, options: ctx.projOptions(v.projectId), span: 1 },
                { key: 'costCentreId', label: 'Cost centre', type: 'select', placeholder: '— None —', options: ctx.ccOptions(v.costCentreId), span: 1 },
                { key: 'location', label: 'Location', span: 1 },
                fin({ key: 'purchaseDate', label: 'Purchase date', type: 'date', span: 1 }),
                fin({ key: 'inUseDate', label: 'In use from (depreciation starts)', type: 'date', required: true, span: 1 }),
                { key: 'supplier', label: 'Supplier', span: 1 },
                fin({ key: 'cost', label: `Cost (${ctx.CFG.baseCurrency})`, type: 'money', required: true, min: 0, span: 1 }),
                fin({ key: 'salvage', label: 'Salvage (residual) value', type: 'money', min: 0, span: 1 }),
                fin({ key: 'lifeYears', label: 'Useful life (years)', type: 'number', step: '0.5', min: 0.5, required: true, span: 1 }),
                fin({ key: 'method', label: 'Method', type: 'select', required: true, options: [{ value: 'straight', label: 'Straight line' }, { value: 'declining', label: 'Declining balance' }], span: 1 }),
                fin({ key: 'dbRate', label: 'Declining rate % / year', type: 'number', min: 0, max: 100, span: 1 }),
                { key: 'paidFromId', label: 'Paid from (optional)', type: 'select', placeholder: '— not recorded here —', options: ctx.srcOptions(v.paidFromId), span: 1, help: 'Shows the purchase in Payments. Leave empty if the purchase is already an expense.' },
                { key: 'invoiceNo', label: 'Invoice no.', span: 1 }, { key: 'serial', label: 'Serial no.', span: 1 },
                { key: 'notes', label: 'Notes', type: 'textarea', rows: 2, span: 3 }
            ],
            onOpen: (m) => {
                const q = (s) => m.q(s);
                const prev = () => {
                    const t = { cost: Number(q('[name=cost]').value) || 0, salvage: Number(q('[name=salvage]').value) || 0, lifeMonths: Math.round((Number(q('[name=lifeYears]').value) || 0) * 12), method: q('[name=method]').value, dbRate: Number(q('[name=dbRate]').value) || 0, inUseDate: q('[name=inUseDate]').value };
                    const sch = depreciationSchedule(t);
                    q('[data-field=dbRate]').style.display = t.method === 'declining' ? '' : 'none';
                    q('#as-preview').innerHTML = sch.length ? `<span>${t.method === 'declining' ? `First month <b>${amt(sch[0].dep)}</b>` : `<b>${amt(sch[0].dep)}</b> per month`}</span><span>${esc(String(sch.length))} months · ends <b>${esc(monthLabel(sch[sch.length - 1].ym))}</b></span><span>Depreciation ${year} <b>${amt(sum(sch.filter(x => x.ym.startsWith(String(year))).map(x => x.dep)))}</b></span><span>Book value today <b>${amt((sch.filter(x => x.ym <= ym).pop() || { nbv: t.cost }).nbv)}</b></span>` : '<span class="muted">Enter the cost, life and in-use date to see the depreciation.</span>';
                };
                q('[name=categoryId]').addEventListener('change', () => { const c = ctx.D.assetCats.find(x => x.id === q('[name=categoryId]').value); if (c) { q('[name=lifeYears]').value = c.lifeMonths / 12; q('[name=method]').value = c.method || 'straight'; q('[name=dbRate]').value = c.dbRate || ''; } prev(); });
                m.el.addEventListener('input', prev); m.el.addEventListener('change', prev); prev();
            },
            onSave: async (d) => {
                if (ctx.D.assets.some(x => x.code === d.code && (!a || x.id !== a.id))) return `Code ${d.code} is already used.`;
                if (!(d.cost > 0)) return 'The cost must be more than 0.';
                if ((Number(d.salvage) || 0) > d.cost) return 'The salvage value cannot be more than the cost.';
                if (d.method === 'declining' && !(d.dbRate > 0)) return 'Enter the declining rate.';
                if (!lockFin && ctx.isClosed(d.inUseDate)) return ctx.closedMsg();
                const id = a ? a.id : ctx.newKey('assets');
                const rec = { ...(a || {}), ...d, lifeMonths: Math.round(d.lifeYears * 12), salvage: Number(d.salvage) || 0, ...ctx.stamp(!a) };
                delete rec.lifeYears; delete rec.id;
                if (a) { rec.createdAt = a.createdAt || rec.updatedAt; rec.createdBy = a.createdBy || rec.updatedBy; }
                Object.keys(rec).forEach(k => { if (rec[k] === null || rec[k] === undefined) rec[k] = ''; });
                await ctx.save(`assets/${id}`, rec, a ? 'Update' : 'Create', `${a ? 'Updated' : 'Added'} fixed asset ${d.code} ${d.name} · cost ${amt(d.cost)}`, d.code);
                toast('Asset saved.');
            }
        });
    }
    function schedule(a) {
        const s = S(a), sch = s.sch;
        const years = [...new Set(sch.map(x => x.ym.slice(0, 4)))];
        const yearly = years.map(y => { const xs = sch.filter(x => x.ym.startsWith(y)); return { y, dep: r3(sum(xs.map(x => x.dep))), acc: xs[xs.length - 1].acc, nbv: xs[xs.length - 1].nbv, n: xs.length }; });
        const m = modal({
            title: `${a.code} · ${a.name}`, size: 'lg',
            body: `<p class="muted">${a.method === 'declining' ? `Declining balance ${esc(a.dbRate)}% a year on the book value, down to the salvage value of ${amt(a.salvage)}` : `Straight line: (${amt(a.cost)} − ${amt(a.salvage)}) ÷ ${esc(a.lifeMonths)} months = <b>${amt(sch[0] ? sch[0].dep : 0)}</b> a month`}. Starts ${esc(monthLabel(ymOf(a.inUseDate)))}.</p>
                ${meter(s.pct, '#7c5cdb')}<p class="small muted">${s.pct}% depreciated · ${s.left} of ${esc(a.lifeMonths)} months left${s.endYm ? ` · ends ${esc(monthLabel(s.endYm))}` : ''}</p>
                ${a.disposedDate ? `<div class="notice notice-info">Disposed on ${esc(a.disposedDate)} for ${amt(a.disposalAmount)}${a.disposalSourceId ? ` (into ${esc(ctx.srcName(a.disposalSourceId))})` : ''}: ${s.gain >= 0 ? 'gain' : 'loss'} of <b>${amt(Math.abs(s.gain))}</b>.${a.disposalNote ? ' ' + esc(a.disposalNote) : ''}</div>` : ''}
                <div class="grid-2"><div><h4>Per year</h4><table class="table"><thead><tr><th>Year</th><th class="num">Months</th><th class="num">Depreciation</th><th class="num">Accumulated</th><th class="num">Book value</th></tr></thead><tbody>${yearly.map(x => `<tr ${x.y === String(year) ? 'class="row-selected"' : ''}><td>${x.y}</td><td class="num">${x.n}</td><td class="num">${amt(x.dep)}</td><td class="num">${amt(x.acc)}</td><td class="num"><b>${amt(x.nbv)}</b></td></tr>`).join('')}</tbody></table></div>
                <div><h4>Per month</h4><div class="dt-scroll" style="max-height:340px"><table class="table"><thead><tr><th>Month</th><th class="num">Depreciation</th><th class="num">Accumulated</th><th class="num">Book value</th></tr></thead><tbody>${sch.map(x => `<tr ${x.ym === ym ? 'class="row-selected"' : ''}><td>${esc(monthLabel(x.ym))}</td><td class="num">${amt(x.dep)}</td><td class="num">${amt(x.acc)}</td><td class="num"><b>${amt(x.nbv)}</b></td></tr>`).join('')}</tbody></table></div></div></div>`,
            footer: `<button class="btn btn-ghost" data-xls>⬇ Full schedule (Excel)</button>${ctx.canEdit && !a.disposedDate ? '<button class="btn btn-ghost" data-disp>Dispose / sell asset</button>' : ''}<button class="btn btn-primary" data-close>Close</button>`
        });
        m.q('[data-xls]').addEventListener('click', () => {
            const aoa = [['Asset', `${a.code} ${a.name}`], ['Cost', r3(a.cost)], ['Salvage', r3(a.salvage)], ['Life (months)', a.lifeMonths], ['Method', a.method === 'declining' ? `Declining ${a.dbRate}%` : 'Straight line'], [], ['Month', 'Depreciation', 'Accumulated', 'Book value'], ...sch.map(x => [x.ym, x.dep, x.acc, x.nbv])];
            const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Schedule');
            downloadBlob(new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })]), `${safeFileName(`Depreciation_${a.code}_${a.name}`)}.xlsx`);
        });
        const dp = m.q('[data-disp]'); if (dp) dp.addEventListener('click', () => { m.close(); dispose(a); });
    }
    function dispose(a) {
        formModal({
            title: `Dispose / sell · ${a.code} ${a.name}`, size: 'md', values: { disposedDate: ctx.today, disposalAmount: 0 },
            extraBody: '<div class="bg-sum" id="dp-sum"></div>',
            fields: [
                { key: 'disposedDate', label: 'Date', type: 'date', required: true, span: 1 },
                { key: 'disposalAmount', label: 'Amount received (0 = written off)', type: 'money', min: 0, span: 1 },
                { key: 'disposalSourceId', label: 'Received into', type: 'select', placeholder: '—', options: ctx.srcOptions(), span: 1 },
                { key: 'disposalNote', label: 'Note', span: 3 }
            ],
            saveLabel: 'Dispose',
            onOpen: (m) => {
                const upd = () => { const t = { ...a, disposedDate: m.q('[name=disposedDate]').value, disposalAmount: Number(m.q('[name=disposalAmount]').value) || 0 }; const s = assetState(t, ymOf(t.disposedDate)); m.q('#dp-sum').innerHTML = `<span>Book value then <b>${amt(s.nbv)}</b></span><span>${s.gain >= 0 ? 'Gain' : 'Loss'} <b class="${s.gain >= 0 ? 'ok' : 'req'}">${amt(Math.abs(s.gain))}</b></span><span class="muted">Depreciation stops from this month.</span>`; };
                m.el.addEventListener('input', upd); upd();
            },
            onSave: async (d) => {
                if (ctx.isClosed(d.disposedDate)) return ctx.closedMsg();
                if (d.disposedDate < a.inUseDate) return 'The date is before the asset went into use.';
                if (d.disposalAmount > 0 && !d.disposalSourceId) return 'Choose where the money was received.';
                await ctx.saveMany({ [`assets/${a.id}/disposedDate`]: d.disposedDate, [`assets/${a.id}/disposalAmount`]: Number(d.disposalAmount) || 0, [`assets/${a.id}/disposalSourceId`]: d.disposalSourceId || '', [`assets/${a.id}/disposalNote`]: d.disposalNote || '', [`assets/${a.id}/updatedAt`]: Date.now() },
                    'Update', `Disposed fixed asset ${a.code} ${a.name} on ${d.disposedDate} for ${amt(d.disposalAmount)}`, a.code);
                toast('Asset disposed.');
            }
        });
    }
    async function del(a) {
        if (ctx.isClosed(a.inUseDate)) return toast('Its depreciation is already in a closed month. Dispose of it instead.', 'warn', 5000);
        if (!await confirmBox(`Delete ${a.code} ${a.name}? Its depreciation disappears from every report.`)) return;
        await ctx.save(`assets/${a.id}`, null, 'Delete', `Deleted fixed asset ${a.code} ${a.name}`, a.code);
    }
    if (ctx.openRec && ctx.openRec.tab === 'assets') { const a = ctx.D.assets.find(x => x.id === ctx.openRec.id); ctx.openRec = null; if (a) setTimeout(() => schedule(a), 0); }
    return { update: refresh };
}
