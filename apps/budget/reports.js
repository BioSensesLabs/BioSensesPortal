// Budget · Reports. Every report follows the period, year and cost centre chosen at the top,
// and can be exported to Excel or printed / saved as PDF.
import { esc, downloadBlob, safeFileName, daysBetween } from '../../core/util.js';
import { actuals, budgetLines, periodMonths, sliceSum, withChildren, MONTHS, sum, r3, zeros, entryTotals, movements, sourceBalances, depreciationSchedule, assetState, DEP_ACCOUNT } from './calc.js?v=2026.12.28-1';
import { meter } from './charts.js?v=2026.12.28-1';
import { periodBar, wirePeriod, periodText, periodDates, amt, amt0 } from './index.js?v=2026.12.28-1';

export const REPORTS = [
    ['bva', 'Budget vs actual'], ['pl', 'Income statement (P&L)'], ['cash', 'Cash flow by source'], ['pay', 'Payables (unpaid expenses)'],
    ['rec', 'Receivables aging'], ['dep', 'Depreciation schedule'], ['tax', 'Tax summary'], ['pos', 'Financial position (summary)']
];

export function render(ctx, body) {
    let rep = 'bva', monthly = false, compareLy = false, versionId = null;
    function draw() {
        const y = ctx.period.year, months = periodMonths(ctx.period, ctx.today);
        // one project: choose which of its versions to compare; all projects: each project's active budget added up
        const vs = ctx.projectId ? ctx.versionsOf(y, ctx.projectId).map(v => [v.id, v]) : [];
        if (ctx.projectId && !vs.some(([id]) => id === versionId)) versionId = ctx.activeVid(y, ctx.projectId) || (vs[0] || [])[0] || null;
        const extra = `${rep === 'bva' ? (ctx.projectId ? `<select data-ver>${vs.map(([id, v]) => `<option value="${esc(id)}" ${id === versionId ? 'selected' : ''}>Compare: ${esc(v.name)}${ctx.activeVid(y, ctx.projectId) === id ? ' ★' : ''}</option>`).join('') || '<option>No budget for this year</option>'}</select>` : '<span class="muted small">Budget: each project\'s active (★) version, added up</span>') : ''}
            ${rep === 'bva' || rep === 'pl' ? `<label class="check small"><input type="checkbox" data-monthly ${monthly ? 'checked' : ''}> Monthly columns</label>` : ''}
            ${rep === 'pl' ? `<label class="check small"><input type="checkbox" data-ly ${compareLy ? 'checked' : ''}> Compare with ${y - 1}</label>` : ''}`;
        const R = build(rep, y, months);
        body.innerHTML = `
            <div class="card bg-fbar"><span class="muted small b">Report</span><div class="bg-chips">${REPORTS.map(([k, l]) => `<button class="bg-chip ${k === rep ? 'on' : ''}" data-rep="${k}">${l}</button>`).join('')}</div>
                <span style="flex:1"></span><button class="btn btn-soft btn-sm" data-xls>Excel</button><button class="btn btn-soft btn-sm" data-pdf>PDF / print</button></div>
            ${periodBar(ctx, { cc: !['cash', 'pos'].includes(rep), extra, cat: rep === 'pos' ? null : undefined })}
            <div class="card" id="rep-card"><div class="card-head"><div><h3>${esc(R.title)}</h3><p class="muted small">${R.sub}</p></div></div><div class="dt-scroll">${R.html}</div>${R.foot || ''}</div>`;
        body.querySelectorAll('[data-rep]').forEach(b => b.addEventListener('click', () => { rep = b.dataset.rep; draw(); }));
        wirePeriod(ctx, body, draw);
        const v = body.querySelector('[data-ver]'); if (v) v.addEventListener('change', () => { versionId = v.value; draw(); });
        const mo = body.querySelector('[data-monthly]'); if (mo) mo.addEventListener('change', () => { monthly = mo.checked; draw(); });
        const ly = body.querySelector('[data-ly]'); if (ly) ly.addEventListener('change', () => { compareLy = ly.checked; draw(); });
        body.querySelector('[data-xls]').addEventListener('click', () => {
            const t = body.querySelector('#rep-card table'); if (!t) return;
            const wb = XLSX.utils.table_to_book(t, { sheet: R.title.slice(0, 31), raw: false });
            downloadBlob(new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })]), `${safeFileName(`${R.title}_${periodText(ctx)}`)}.xlsx`);
        });
        body.querySelector('[data-pdf]').addEventListener('click', () => printReport(R));
    }
    const ccId = () => ctx.ccId;
    const head = (cols) => `<thead><tr>${cols.map(c => `<th class="${c.num ? 'num' : ''}">${esc(c.l)}</th>`).join('')}</tr></thead>`;
    const varPct = (actual, budget, type) => {
        if (!budget) return { txt: actual ? 'no budget' : '', cls: 'muted' };
        const p = (actual - budget) / Math.abs(budget) * 100, good = type === 'revenue' ? p >= 0 : p <= 0;
        return { txt: `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`, cls: good ? 'ok' : 'req', p };
    };

    function build(rep, y, months) {
        const per = periodText(ctx), ccTxt = `${ctx.projectId ? ` · ${ctx.projName(ctx.projectId)}` : ' · all projects'}${ctx.ccId ? ` · ${ctx.ccName(ctx.ccId)}` : ''}${ctx.catActive() && rep !== 'pos' ? ` · category: ${ctx.catName()}` : ''}`;
        const D = rep === 'pos' ? ctx.DP(ctx.projectId, '') : ctx.DP();   // through the Project and Category filters (the financial position is always whole)
        const A = actuals(D, ctx.CFG, y, ccId());
        const tl = ctx.tools;
        const mlabels = MONTHS.slice(months[0], months[1] + 1);
        if (rep === 'bva' || rep === 'pl') {
            const B = rep !== 'bva' ? {} : ctx.projectId ? (versionId ? ctx.catLines(budgetLines((ctx.D.budgets[y] || {})[versionId], ccId())) : {}) : ctx.budgetFor(y, ccId(), '');
            const L = compareLy ? actuals(D, ctx.CFG, y - 1, ccId()) : null;
            // planned depreciation = depreciation calculated from assets (same as the plan grid)
            const section = (type, label) => {
                const map = type === 'revenue' ? A.rev : A.exp, lmap = L ? (type === 'revenue' ? L.rev : L.exp) : null;
                const accs = tl.ordered(type).filter(a => { const ids = tl.descendants(a.id); return [...ids].some(k => sum(map[k] || []) || sum(B[k] || []) || (lmap && sum(lmap[k] || []))); });
                const rowsHtml = accs.map(a => {
                    const act = withChildren(map, tl, a.id), bud = withChildren(B, tl, a.id), lya = lmap ? withChildren(lmap, tl, a.id) : null;
                    const at = sliceSum(act, months), bt = sliceSum(bud, months), lt = lya ? sliceSum(lya, months) : 0;
                    const v = varPct(at, bt, type), leaf = tl.isLeaf(a.id);
                    const cells = monthly ? mlabels.map((_, i) => `<td class="num">${amt0(act[months[0] + i])}${rep === 'bva' ? `<div class="muted small">${amt0(bud[months[0] + i])}</div>` : ''}</td>`).join('') : '';
                    const pct = bt ? at / bt * 100 : 0;
                    return `<tr class="${leaf ? '' : 'bg-grp'}"><td style="padding-left:${10 + a.depth * 16}px">${leaf ? '' : '<b>'}${esc(a.code ? a.code + ' · ' : '')}${esc(a.name)}${leaf ? '' : '</b>'}</td>${cells}<td class="num"><b>${amt(at)}</b></td>
                        ${rep === 'bva' ? `<td class="num">${amt(bt)}</td><td class="num ${v.cls}">${amt(at - bt)}</td><td class="num ${v.cls}"><b>${v.txt}</b></td><td style="width:140px">${bt ? meter(pct, v.cls === 'ok' ? '#16a36b' : '#e5484d') : ''}</td>` : ''}
                        ${rep === 'pl' && L ? `<td class="num muted">${amt(lt)}</td><td class="num ${varPct(at, lt, type).cls}">${varPct(at, lt, type).txt}</td>` : ''}</tr>`;
                }).join('');
                const tot = (m) => { const out = zeros(); Object.values(m).forEach(arr => arr.forEach((x, i) => { out[i] += x; })); return out; };
                const tA = tot(map), tB = (() => { const out = zeros(); Object.entries(B).forEach(([k, arr]) => { const a = tl.byId.get(k); if (a && a.type === type) arr.forEach((x, i) => { out[i] += x; }); }); return out; })(), tL = lmap ? tot(lmap) : zeros();
                return { html: `<tr class="bg-sec"><td colspan="20">${label}</td></tr>${rowsHtml || `<tr><td colspan="20" class="muted">Nothing recorded.</td></tr>`}`, tA, tB, tL };
            };
            // budgeted depreciation follows the assets
            if (rep === 'bva') B[DEP_ACCOUNT] = depPlanned(y);
            const rv = section('revenue', 'REVENUE'), ex = section('expense', 'EXPENSES');
            const totRow = (label, a, b, l, type, cls) => {
                const at = sliceSum(a, months), bt = sliceSum(b, months), lt = sliceSum(l, months), v = varPct(at, bt, type);
                return `<tr class="${cls}"><td><b>${label}</b></td>${monthly ? mlabels.map((_, i) => `<td class="num"><b>${amt0(a[months[0] + i])}</b>${rep === 'bva' ? `<div class="muted small">${amt0(b[months[0] + i])}</div>` : ''}</td>`).join('') : ''}<td class="num"><b>${amt(at)}</b></td>
                    ${rep === 'bva' ? `<td class="num"><b>${amt(bt)}</b></td><td class="num ${v.cls}"><b>${amt(at - bt)}</b></td><td class="num ${v.cls}"><b>${v.txt}</b></td><td></td>` : ''}${rep === 'pl' && L ? `<td class="num muted"><b>${amt(lt)}</b></td><td class="num ${varPct(at, lt, type).cls}">${varPct(at, lt, type).txt}</td>` : ''}</tr>`;
            };
            const net = (x, z) => x.map((v, i) => v - z[i]);
            const cols = [{ l: 'Account' }, ...(monthly ? mlabels.map(m => ({ l: m, num: true })) : []), { l: `Actual (${ctx.CFG.baseCurrency})`, num: true },
                ...(rep === 'bva' ? [{ l: 'Budget', num: true }, { l: 'Difference', num: true }, { l: 'Variance', num: true }, { l: 'Used' }] : []), ...(rep === 'pl' && L ? [{ l: `${y - 1}`, num: true }, { l: 'vs last year', num: true }] : [])];
            const html = `<table class="table bg-rep">${head(cols)}<tbody>${rv.html}${totRow('Total revenue', rv.tA, rv.tB, rv.tL, 'revenue', 'bg-tot')}${ex.html}${totRow('Total expenses', ex.tA, ex.tB, ex.tL, 'expense', 'bg-tot')}${totRow('Net profit', net(rv.tA, ex.tA), net(rv.tB, ex.tB), net(rv.tL, ex.tL), 'revenue', 'bg-net')}</tbody></table>`;
            const tr = sliceSum(rv.tA, months), te = sliceSum(ex.tA, months);
            return {
                title: rep === 'bva' ? 'Budget vs actual' : 'Income statement (P&L)',
                sub: `${esc(per)}${esc(ccTxt)} · ${rep === 'bva' ? `green = better than plan (more revenue or less expense), red = worse${monthly ? '; small figures under each month = budget' : ''}` : `revenue before tax; expenses ${ctx.CFG.expenseBasis === 'net' ? 'without' : 'including'} tax; depreciation from fixed assets`}`,
                html, foot: `<div class="bg-mini"><span>Net margin</span><b>${tr ? ((tr - te) / tr * 100).toFixed(1) + '%' : '—'}</b></div>`
            };
        }
        const [from, to] = periodDates(ctx, months);
        if (rep === 'cash') {
            const allMoves = movements(ctx.D), moves = allMoves.filter(m => (!ctx.projectId || (m.projectId || ctx.defaultProject()) === ctx.projectId) && ctx.catMatchMove(m));
            const srcs = ctx.D.sources.slice().sort((a, b) => a.name.localeCompare(b.name));
            const balA = sourceBalances(srcs, allMoves, from, to), balP = sourceBalances(srcs, moves, from, to);
            const bal = balA.map((x, i) => ({ ...x, in: balP[i].in, out: balP[i].out }));
            const inside = moves.filter(m => m.date >= from && m.date <= to);
            const byKind = (dir) => { const o = {}; inside.filter(m => m.dir === dir).forEach(m => { const k = m.kind === 'Expense' || m.kind === 'Income' ? ((tl.topOf(m.accountId) || {}).id === m.accountId ? (tl.byId.get(m.accountId) || {}).name : (tl.byId.get(m.accountId) || {}).name) || m.kind : m.kind; o[k] = (o[k] || 0) + m.base; }); return Object.entries(o).sort((a, b) => b[1] - a[1]); };
            const html = `<table class="table bg-rep">${head([{ l: 'Payment source' }, { l: 'Type' }, { l: 'Opening', num: true }, { l: 'Money in', num: true }, { l: 'Paid out', num: true }, { l: 'Closing', num: true }])}<tbody>
                ${bal.map(s => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.kind || '')}</td><td class="num">${amt(s.open)}</td><td class="num ok">${amt(s.in)}</td><td class="num">${amt(s.out)}</td><td class="num"><b class="${s.balance < 0 ? 'req' : ''}">${amt(s.balance)}</b></td></tr>`).join('')}
                <tr class="bg-tot"><td><b>Total</b></td><td></td><td class="num"><b>${amt(sum(bal.map(s => s.open)))}</b></td><td class="num"><b>${amt(sum(bal.map(s => s.in)))}</b></td><td class="num"><b>${amt(sum(bal.map(s => s.out)))}</b></td><td class="num"><b>${amt(sum(bal.map(s => s.balance)))}</b></td></tr>
                <tr class="bg-sec"><td colspan="6">MONEY IN BY CATEGORY</td></tr>${byKind('in').map(([k, v]) => `<tr><td colspan="5">${esc(k)}</td><td class="num">${amt(v)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">None</td></tr>'}
                <tr class="bg-sec"><td colspan="6">PAID OUT BY CATEGORY</td></tr>${byKind('out').map(([k, v]) => `<tr><td colspan="5">${esc(k)}</td><td class="num">${amt(v)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">None</td></tr>'}
            </tbody></table>`;
            return { title: 'Cash flow by source', sub: `${esc(per)}${ctx.projectId ? ` · money in and paid out: ${esc(ctx.projName(ctx.projectId))} only; opening and closing balances: all projects (the sources are shared)` : ''} · by payment date · transfers between sources are counted in and out`, html };
        }
        if (rep === 'pay' || rep === 'rec') {
            const isPay = rep === 'pay', coll = isPay ? D.expenses : D.income;
            const open = coll.filter(e => (!ctx.ccId || e.costCentreId === ctx.ccId)).map(e => ({ e, t: entryTotals(e, ctx.today) })).filter(x => x.t.balance > 0.0005);
            const B = [['Not due yet', -Infinity, 0], ['1–30 days', 1, 30], ['31–60', 31, 60], ['61–90', 61, 90], ['Over 90', 91, Infinity]];
            const bucket = (x) => { const d = daysBetween(x.e.dueDate || x.e.date, ctx.today); return B.findIndex(b => d >= b[1] && d <= b[2]); };
            const byParty = {};
            open.forEach(x => { const p = (isPay ? x.e.vendorName : x.e.customerName) || '(no name)'; const o = byParty[p] = byParty[p] || { n: 0, b: [0, 0, 0, 0, 0] }; o.b[Math.max(0, bucket(x))] += x.t.balanceBase; o.n++; });
            const rows = Object.entries(byParty).sort((a, b) => sum(b[1].b) - sum(a[1].b));
            const tot = [0, 1, 2, 3, 4].map(i => sum(rows.map(r => r[1].b[i])));
            const html = `<table class="table bg-rep">${head([{ l: isPay ? 'Vendor' : 'Customer / payer' }, { l: 'Entries', num: true }, ...B.map(b => ({ l: b[0], num: true })), { l: 'Total', num: true }])}<tbody>
                ${rows.map(([p, o]) => `<tr><td><b>${esc(p)}</b></td><td class="num">${o.n}</td>${o.b.map((v, i) => `<td class="num ${v && i >= 2 ? 'req' : ''}">${v ? amt(v) : ''}</td>`).join('')}<td class="num"><b>${amt(sum(o.b))}</b></td></tr>`).join('') || `<tr><td colspan="8" class="empty-row">Nothing ${isPay ? 'unpaid' : 'outstanding'} 🎉</td></tr>`}
                <tr class="bg-tot"><td><b>Total</b></td><td class="num"><b>${open.length}</b></td>${tot.map(v => `<td class="num"><b>${amt(v)}</b></td>`).join('')}<td class="num"><b>${amt(sum(tot))}</b></td></tr>
                <tr class="bg-sec"><td colspan="8">ENTRIES</td></tr>
                ${open.sort((a, b) => String(a.e.dueDate || a.e.date).localeCompare(String(b.e.dueDate || b.e.date))).map(x => `<tr><td>${esc(x.e.number || '')} · ${esc((isPay ? x.e.vendorName : x.e.customerName) || x.e.description || '')}</td><td class="num">${esc(x.e.date)}</td><td colspan="2" class="muted">${x.e.dueDate ? 'due ' + esc(x.e.dueDate) : 'no due date'}</td><td colspan="2">${esc((tl.byId.get(x.e.accountId) || {}).name || '')}</td><td>${esc(x.t.status)}</td><td class="num"><b>${amt(x.t.balanceBase)}</b></td></tr>`).join('')}
            </tbody></table>`;
            return { title: isPay ? 'Payables (unpaid expenses)' : 'Receivables aging', sub: `As of today, all years${esc(ccTxt)} · age counted from the due date (or the entry date when there is none)`, html };
        }
        if (rep === 'dep') {
            const list = D.assets.filter(a => !ctx.ccId || a.costCentreId === ctx.ccId).sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
            const rowsHtml = list.map(a => {
                const sch = depreciationSchedule(a), m = zeros(); sch.forEach(x => { if (x.ym.startsWith(String(y))) m[Number(x.ym.slice(5)) - 1] = x.dep; });
                const s = assetState(a, `${y}-${String(months[1] + 1).padStart(2, '0')}`);
                return { a, m, s, html: `<tr><td><b>${esc(a.code)}</b> ${esc(a.name)}</td><td class="num">${amt(a.cost)}</td>${mlabels.map((_, i) => `<td class="num">${m[months[0] + i] ? amt0(m[months[0] + i]) : ''}</td>`).join('')}<td class="num"><b>${amt(sliceSum(m, months))}</b></td><td class="num">${amt(s.acc)}</td><td class="num"><b>${amt(s.nbv)}</b></td></tr>` };
            });
            const tm = zeros(); rowsHtml.forEach(r => r.m.forEach((v, i) => { tm[i] += v; }));
            const html = `<table class="table bg-rep">${head([{ l: 'Asset' }, { l: 'Cost', num: true }, ...mlabels.map(l => ({ l, num: true })), { l: 'Period', num: true }, { l: 'Accumulated', num: true }, { l: 'Book value', num: true }])}<tbody>${rowsHtml.map(r => r.html).join('') || '<tr><td colspan="20" class="empty-row">No fixed assets.</td></tr>'}
                <tr class="bg-tot"><td><b>Total</b></td><td class="num"><b>${amt(sum(list.map(a => r3(a.cost))))}</b></td>${mlabels.map((_, i) => `<td class="num"><b>${amt0(tm[months[0] + i])}</b></td>`).join('')}<td class="num"><b>${amt(sliceSum(tm, months))}</b></td><td class="num"><b>${amt(sum(rowsHtml.map(r => r.s.acc)))}</b></td><td class="num"><b>${amt(sum(rowsHtml.map(r => r.s.nbv)))}</b></td></tr></tbody></table>`;
            return { title: 'Depreciation schedule', sub: `${esc(per)}${esc(ccTxt)} · accumulated and book value at the end of the period`, html };
        }
        if (rep === 'tax') {
            const inP = (e) => e.date >= from && e.date <= to && (!ctx.ccId || e.costCentreId === ctx.ccId);
            const outT = zeros(), inT = zeros(), salesNet = zeros(), buyNet = zeros();
            D.income.filter(inP).forEach(e => { const t = entryTotals(e), i = Number(e.date.slice(5, 7)) - 1; outT[i] += t.taxBase; salesNet[i] += t.netBase; });
            D.expenses.filter(inP).forEach(e => { const t = entryTotals(e), i = Number(e.date.slice(5, 7)) - 1; inT[i] += t.taxBase; buyNet[i] += t.netBase; });
            const html = `<table class="table bg-rep">${head([{ l: 'Month' }, { l: 'Sales (net)', num: true }, { l: 'Tax on sales (output)', num: true }, { l: 'Purchases (net)', num: true }, { l: 'Tax on purchases (input)', num: true }, { l: 'Output − input', num: true }])}<tbody>
                ${mlabels.map((l, k) => { const i = months[0] + k; return `<tr><td>${l} ${y}</td><td class="num">${amt(salesNet[i])}</td><td class="num">${amt(outT[i])}</td><td class="num">${amt(buyNet[i])}</td><td class="num">${amt(inT[i])}</td><td class="num"><b>${amt(outT[i] - inT[i])}</b></td></tr>`; }).join('')}
                <tr class="bg-tot"><td><b>Total</b></td><td class="num"><b>${amt(sliceSum(salesNet, months))}</b></td><td class="num"><b>${amt(sliceSum(outT, months))}</b></td><td class="num"><b>${amt(sliceSum(buyNet, months))}</b></td><td class="num"><b>${amt(sliceSum(inT, months))}</b></td><td class="num"><b>${amt(sliceSum(outT, months) - sliceSum(inT, months))}</b></td></tr></tbody></table>`;
            return { title: 'Tax summary', sub: `${esc(per)}${esc(ccTxt)} · by entry date. Check with your accountant before filing.`, html };
        }
        // financial position
        const moves = movements(ctx.D);
        const endDate = to, ym = endDate.slice(0, 7);
        const bal = sourceBalances(ctx.D.sources, moves, '', endDate);
        const upTo = (e) => e.date <= endDate;
        const paidBy = (e) => { const t = entryTotals(e); const paid = r3(sum((e.payments ? Object.values(e.payments) : []).filter(p => p && (p.date || e.date) <= endDate).map(p => p.amount))); return r3((t.total - paid) * t.fx); };
        const recv = sum(D.income.filter(upTo).map(paidBy).filter(v => v > 0)), payab = sum(D.expenses.filter(upTo).map(paidBy).filter(v => v > 0));
        const nbv = sum(D.assets.filter(a => a.inUseDate <= endDate && !(a.disposedDate && a.disposedDate <= endDate)).map(a => assetState(a, ym).nbv));
        const cash = sum(bal.map(s => s.balance));
        const html = `<table class="table bg-rep">${head([{ l: 'Item' }, { l: ctx.CFG.baseCurrency, num: true }])}<tbody>
            <tr class="bg-sec"><td colspan="2">WHAT THE COMPANY HAS</td></tr>
            ${bal.map(s => `<tr><td style="padding-left:26px">${esc(s.name)} <span class="muted small">${esc(s.kind || '')}</span></td><td class="num">${amt(s.balance)}</td></tr>`).join('')}
            <tr><td><b>Cash, banks and wallets</b></td><td class="num"><b>${amt(cash)}</b></td></tr>
            <tr><td><b>Receivables</b> <span class="muted small">income not received yet</span></td><td class="num"><b>${amt(recv)}</b></td></tr>
            <tr><td><b>Fixed assets</b> <span class="muted small">net book value</span></td><td class="num"><b>${amt(nbv)}</b></td></tr>
            <tr class="bg-tot"><td><b>Total</b></td><td class="num"><b>${amt(cash + recv + nbv)}</b></td></tr>
            <tr class="bg-sec"><td colspan="2">WHAT THE COMPANY OWES</td></tr>
            <tr><td><b>Payables</b> <span class="muted small">expenses not paid yet</span></td><td class="num"><b>${amt(payab)}</b></td></tr>
            <tr class="bg-net"><td><b>Net position</b></td><td class="num"><b>${amt(cash + recv + nbv - payab)}</b></td></tr></tbody></table>`;
        return { title: 'Financial position (summary)', sub: `On ${esc(endDate)}${ctx.projectId ? ` · ${esc(ctx.projName(ctx.projectId))}: receivables, payables and assets; cash: all projects (the sources are shared)` : ''} · a management summary from this module's records, not an audited balance sheet (loans, capital and other balances are not tracked here)`, html };
    }
    function depPlanned(y) {
        const A0 = ctx.DP().assets, D = ctx.ccId ? A0.filter(a => a.costCentreId === ctx.ccId) : A0;
        const out = zeros(); D.forEach(a => depreciationSchedule(a).forEach(x => { if (x.ym.startsWith(String(y))) out[Number(x.ym.slice(5)) - 1] += x.dep; })); return out;
    }
    function printReport(R) {
        const w = window.open('', '_blank'); if (!w) return;
        const t = body.querySelector('#rep-card .dt-scroll').innerHTML;
        w.document.write(`<!DOCTYPE html><html><head><title>${esc(R.title)} · ${esc(periodText(ctx))}</title><style>
            body{font-family:Inter,Arial,sans-serif;color:#0f2b33;margin:24px}h1{font-size:20px;margin:0}p{color:#5b6b73;font-size:12px;margin:4px 0 16px}
            table{border-collapse:collapse;width:100%;font-size:11px}th,td{border-bottom:1px solid #e3eaee;padding:5px 7px;text-align:left}th{background:#f2f7f8}
            .num{text-align:right;white-space:nowrap}.ok{color:#16a36b}.req{color:#e5484d}.muted{color:#7b8a93}.small{font-size:10px}
            .bg-sec td{background:#f6f9fa;font-weight:800;letter-spacing:.04em}.bg-tot td,.bg-net td{background:#e8f6f4}.bg-grp td{background:#fbfdfd}
            .bg-meter{display:none}@page{size:A4 landscape;margin:12mm}</style></head><body>
            <h1>BioSenses · ${esc(R.title)}</h1><p>${R.sub} · printed ${esc(ctx.today)}</p>${t}<script>setTimeout(()=>print(),300)<\/script></body></html>`);
        w.document.close();
    }
    draw();
    return { update: draw };
}
