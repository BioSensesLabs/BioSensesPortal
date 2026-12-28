// Budget · Payments: what was paid from (and received into) each bank account, personal wallet or cash box.
import { DataTable } from '../../core/table.js';
import { esc, byText } from '../../core/util.js';
import { toast, confirmBox, formModal, badge } from '../../core/ui.js';
import { movements, sourceBalances, periodMonths, r3, sum, MONTHS, zeros, entryTotals } from './calc.js?v=2026.12.28-5';
import { barChart, donut, PALETTE } from './charts.js?v=2026.12.28-5';
import { periodBar, wirePeriod, periodText, periodDates, amt, amt0 } from './index.js?v=2026.12.28-5';

export function render(ctx, body) {
    let table = null, view = 'out';
    const colorOf = (id) => { const i = ctx.D.sources.slice().sort((a, b) => byText(a.name, b.name)).findIndex(s => s.id === id); return i < 0 ? '#94a3b8' : PALETTE[i % PALETTE.length]; };

    function draw() {
        const months = periodMonths(ctx.period, ctx.today);
        const [from, to] = periodDates(ctx, months);
        const allMoves = movements(ctx.D).map(m => ({ ...m, projectId: m.projectId || ctx.defaultProject() }));
        const moves = allMoves.filter(m => (!ctx.projectId || m.projectId === ctx.projectId) && ctx.catMatchMove(m));
        const inPeriod = moves.filter(m => m.date >= from && m.date <= to);
        const sources = ctx.D.sources.slice().sort((a, b) => byText(a.name, b.name));
        const balAll = sourceBalances(sources, allMoves, from, to), balP = sourceBalances(sources, moves, from, to);
        const bal = balAll.map((s, i) => ({ ...s, in: balP[i].in, out: balP[i].out, count: balP[i].count }));
        const noSrc = inPeriod.filter(m => !m.sourceId || !ctx.D.sources.some(s => s.id === m.sourceId));
        const unpaid = ctx.DP().expenses.map(e => ({ e, t: entryTotals(e, ctx.today) })).filter(x => x.t.balance > 0.0005);
        const y = ctx.period.year;
        const monthly = (dir) => sources.map(s => ({ name: s.name, color: colorOf(s.id), values: MONTHS.map((_, i) => r3(sum(moves.filter(m => m.sourceId === s.id && m.dir === dir && m.date.startsWith(`${y}-${String(i + 1).padStart(2, '0')}`)).map(m => m.base)))) })).filter(b => b.values.some(v => v));
        const bars = monthly(view);
        body.innerHTML = `
            ${periodBar(ctx, { cc: false, extra: ctx.canAdd ? '<span style="flex:1"></span><button class="btn btn-primary btn-sm" data-transfer>⇄ Transfer between sources</button>' : '' })}
            <div class="bg-src-grid">${bal.map(s => `<div class="card bg-src" style="--c:${colorOf(s.id)}">
                <div class="bg-src-top"><span class="bg-dot"></span><div><b>${esc(s.name)}</b><div class="muted small">${esc([s.kind, s.holder, s.bank].filter(Boolean).join(' · '))}</div></div>${s.active === false ? badge('Inactive', 'gray') : ''}</div>
                <div class="bg-src-bal ${s.balance < 0 ? 'neg' : ''}">${amt(s.balance)} <small>${esc(ctx.CFG.baseCurrency)}${ctx.projectId ? ' · all projects' : ''}</small></div>
                <div class="bg-src-rows"><span>Opening <b>${amt(s.open)}</b></span><span class="in">In <b>${s.in ? '+' : ''}${amt(s.in)}</b></span><span class="out">Paid <b>${s.out ? '−' : ''}${amt(s.out)}</b></span></div>
                <div class="muted small">${ctx.projectId ? `In / paid: ${esc(ctx.projName(ctx.projectId))} only · ` : ''}${ctx.catActive() ? `In / paid: ${esc(ctx.catName())} only · ` : ''}${s.count} movement${s.count === 1 ? '' : 's'} · ${esc(periodText(ctx))}</div>
            </div>`).join('') || '<div class="card">No payment sources yet. Add your bank accounts and wallets in Settings → Payment sources.</div>'}</div>
            ${noSrc.length ? `<div class="notice">${noSrc.length} payment(s) in this period have no payment source (${amt(sum(noSrc.map(m => m.base)))} ${esc(ctx.CFG.baseCurrency)}). Open them to choose where they were paid from.</div>` : ''}
            <div class="bg-row2">
                <div class="card"><div class="card-head"><div><h3>${view === 'out' ? 'Payments' : 'Money received'} by source · ${y}</h3><p class="muted small">Monthly, ${esc(ctx.CFG.baseCurrency)} · expenses, assets bought and transfers out${view === 'in' ? ' → shown: income received, assets sold and transfers in' : ''}</p></div>
                    <div class="bg-seg"><button data-view="out" class="${view === 'out' ? 'on' : ''}">Paid out</button><button data-view="in" class="${view === 'in' ? 'on' : ''}">Received</button></div></div>
                    ${bars.length ? barChart({ labels: MONTHS, bars, stacked: true, height: 250 }) : '<p class="muted">Nothing yet for this year.</p>'}</div>
                <div class="card"><div class="card-head"><div><h3>Paid from · ${esc(periodText(ctx))}</h3><p class="muted small">Share of payments out per source</p></div></div>
                    ${donut(bal.map(s => ({ label: s.name, value: s.out, color: colorOf(s.id) })), { sub: ctx.CFG.baseCurrency })}
                    <div class="bg-mini"><span>Still to pay (all unpaid expenses)</span><b class="req">${amt(sum(unpaid.map(x => x.t.balanceBase)))}</b></div>
                    <div class="bg-mini"><span>…of which overdue</span><b class="req">${amt(sum(unpaid.filter(x => x.t.overdue).map(x => x.t.balanceBase)))}</b></div>
                </div>
            </div>
            <div class="card"><div class="card-head"><div><h3>All movements · ${esc(periodText(ctx))}</h3><p class="muted small">Every payment, receipt and transfer, with the source it went through</p></div></div><div id="pm-table"></div></div>`;
        wirePeriod(ctx, body, draw);
        body.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => { view = b.dataset.view; draw(); }));
        const tb = body.querySelector('[data-transfer]'); if (tb) tb.addEventListener('click', () => transfer());
        table = new DataTable(body.querySelector('#pm-table'), {
            exportName: 'Budget_Payments', sheetName: 'Payments', initialSort: { key: 'date', dir: 'desc' }, searchPlaceholder: 'Search reference, name, number…',
            columns: [
                { key: 'date', label: 'Date', filter: 'range' },
                { key: 'project', label: 'Project', value: m => ctx.projName(m.projectId || ctx.defaultProject()), filter: true },
                { key: 'source', label: 'Source', value: m => ctx.srcName(m.sourceId) || '(none)', filter: true, render: m => `<span class="bg-dot" style="--c:${colorOf(m.sourceId)}"></span> ${esc(ctx.srcName(m.sourceId) || '(none)')}` },
                { key: 'dir', label: 'Direction', value: m => m.dir === 'in' ? 'In' : 'Out', filter: true, render: m => m.dir === 'in' ? badge('In', 'green') : badge('Out', 'amber') },
                { key: 'kind', label: 'Type', filter: true },
                { key: 'ref', label: 'No.', render: m => `<b>${esc(m.ref || '')}</b>` },
                { key: 'label', label: 'Vendor / customer / note', render: m => `${esc(m.label || '')}${m.note ? `<div class="muted small">${esc(m.note)}</div>` : ''}` },
                { key: 'account', label: 'Category', value: m => m.accountId ? (ctx.tools.byId.get(m.accountId) || {}).name || '' : '', filter: true },
                { key: 'method', label: 'Method', filter: true },
                { key: 'reference', label: 'Reference' },
                { key: 'in', label: 'In', type: 'money', value: m => m.dir === 'in' ? m.base : 0, sum: true, sumRender: amt, render: m => m.dir === 'in' ? `<b class="ok">+${amt(m.base)}</b>` : '' },
                { key: 'out', label: 'Out', type: 'money', value: m => m.dir === 'out' ? m.base : 0, sum: true, sumRender: amt, render: m => m.dir === 'out' ? `<b>−${amt(m.base)}</b>` : '' }
            ],
            rowActions: m => m.kind === 'Transfer' && ctx.canDel && !ctx.isClosed(m.date) ? `<button class="icon-btn danger" data-act="deltr" title="Delete transfer">🗑</button>` : '',
            onAction: (a, m) => { if (a === 'deltr') delTransfer(m.entryId); },
            onRowClick: m => { if (m.kind === 'Expense') ctx.go('expenses'); if (m.kind === 'Income') ctx.go('income'); if (m.kind.startsWith('Asset')) ctx.go('assets'); }
        });
        table.setRows(inPeriod.map((m, i) => ({ ...m, id: `${m.kind}_${m.entryId}_${m.idx ?? m.dir}_${i}` })));
    }
    function transfer() {
        formModal({
            title: 'Transfer between payment sources', size: 'md', values: { date: ctx.today, projectId: ctx.projectId || ctx.defaultProject() },
            fields: [
                { key: 'fromId', label: 'From', type: 'select', required: true, options: ctx.srcOptions(), span: 1 },
                { key: 'toId', label: 'To', type: 'select', required: true, options: ctx.srcOptions(), span: 1 },
                { key: 'date', label: 'Date', type: 'date', required: true, span: 1 },
                { key: 'projectId', label: 'Project', type: 'select', required: true, options: ctx.projOptions(), span: 1 },
                { key: 'amount', label: `Amount (${ctx.CFG.baseCurrency})`, type: 'money', required: true, min: 0, span: 1 },
                { key: 'note', label: 'Note', span: 2, placeholder: 'e.g. Top-up of the petty cash, owner paid from personal wallet' }
            ],
            saveLabel: 'Save transfer',
            onSave: async (d) => {
                if (d.fromId === d.toId) return 'Choose two different sources.';
                if (!(d.amount > 0)) return 'The amount must be more than 0.';
                if (ctx.isClosed(d.date)) return ctx.closedMsg();
                const id = ctx.newKey('transfers');
                await ctx.save(`transfers/${id}`, { ...d, fromName: ctx.srcName(d.fromId), toName: ctx.srcName(d.toId), note: d.note || '', ...ctx.stamp(true) }, 'Create', `Transfer ${amt(d.amount)} from ${ctx.srcName(d.fromId)} to ${ctx.srcName(d.toId)}`, 'Transfer');
                toast('Transfer saved.');
            }
        });
    }
    async function delTransfer(id) {
        const t = ctx.D.transfers.find(x => x.id === id); if (!t) return;
        if (!await confirmBox(`Delete the transfer of ${amt(t.amount)} from ${t.fromName} to ${t.toName} on ${t.date}?`)) return;
        await ctx.save(`transfers/${id}`, null, 'Delete', `Deleted transfer ${amt(t.amount)} ${t.fromName} → ${t.toName}`, 'Transfer');
    }
    draw();
    void zeros; void amt0;
    return { update: draw };
}
