// Budget · Dashboard: key figures, revenue vs expenses vs budget, where the money goes,
// payments by source and automatic checks.
import { esc } from '../../core/util.js';
import { statCards } from '../../core/ui.js';
import { actuals, periodMonths, sliceSum, rollup, MONTHS, sum, r3, zeros, entryTotals, movements, sourceBalances, assetState, depByMonth, DEP_ACCOUNT } from './calc.js?v=2026.12.27-1';
import { barChart, donut, PALETTE } from './charts.js?v=2026.12.27-1';
import { periodBar, wirePeriod, periodText, periodDates, amt, amt0, monthLabel } from './index.js?v=2026.12.27-1';

export function render(ctx, body) {
    let catView = 'expense';
    function draw() {
        const y = ctx.period.year, months = periodMonths(ctx.period, ctx.today), tl = ctx.tools, cc = ctx.ccId;
        const D = ctx.DP();   // through the Project and Category filters
        const A = actuals(D, ctx.CFG, y, cc), L = actuals(D, ctx.CFG, y - 1, cc);
        const prjs = ctx.projectId ? [ctx.projectId] : ctx.D.projects.map(p => p.id);
        const vers = prjs.map(p => { const id = ctx.activeVid(y, p); return id ? { p, ...ctx.D.budgets[y][id] } : null; }).filter(Boolean);
        const ver = vers.length ? { name: vers.map(v => ctx.projectId ? v.name : `${ctx.projName(v.p)}: ${v.name}`).join(' + ') } : null;
        const B = ctx.budgetFor(y, cc);
        B[DEP_ACCOUNT] = depByMonth(cc ? D.assets.filter(a => a.costCentreId === cc) : D.assets, y);
        const tot = (m, type) => { const out = zeros(); Object.entries(m).forEach(([k, arr]) => { const a = tl.byId.get(k); if (!type || (a ? a.type === type : true)) arr.forEach((x, i) => { out[i] += x; }); }); return out; };
        const rev = tot(A.rev), exp = tot(A.exp), bRev = tot(Object.fromEntries(Object.entries(B).filter(([k]) => (tl.byId.get(k) || {}).type === 'revenue'))), bExp = tot(Object.fromEntries(Object.entries(B).filter(([k]) => (tl.byId.get(k) || {}).type === 'expense')));
        const R = sliceSum(rev, months), E = sliceSum(exp, months), N = r3(R - E), BR = sliceSum(bRev, months), BE = sliceSum(bExp, months);
        const lyR = sliceSum(tot(L.rev), months), lyE = sliceSum(tot(L.exp), months);
        const dep = sliceSum(A.exp[DEP_ACCOUNT] || zeros(), months);
        const recs = D.income.filter(e => !cc || e.costCentreId === cc).map(e => entryTotals(e, ctx.today)).filter(t => t.balance > 0.0005);
        const pays = D.expenses.filter(e => !cc || e.costCentreId === cc).map(e => entryTotals(e, ctx.today)).filter(t => t.balance > 0.0005);
        const chg = (a, b) => b ? `${a >= b ? '▲' : '▼'} ${Math.abs((a - b) / b * 100).toFixed(1)}% vs ${y - 1}` : `no ${y - 1} data`;
        const [from, to] = periodDates(ctx, months);
        const allMoves = movements(ctx.D), moves = allMoves.filter(m => (!ctx.projectId || (m.projectId || ctx.defaultProject()) === ctx.projectId) && ctx.catMatchMove(m));
        const bal = sourceBalances(ctx.D.sources.slice().sort((a, b) => a.name.localeCompare(b.name)), moves, from, to);
        const cash = sum(sourceBalances(ctx.D.sources, allMoves, '', ctx.today).map(s => s.balance)); // sources are shared by all projects

        // where the money goes / comes from (top level of the chart of accounts, or level 2 when there is one top)
        const level = (map, type) => {
            const tops = tl.ordered(type).filter(a => a.depth === 0);
            const byTop = rollup(map, tl, true);
            const use = tops.length === 1 ? rollup(map, { ...tl, topOf: (id) => { let a = tl.byId.get(id), n = 0; while (a && a.parentId && tl.byId.get(a.parentId) && tl.byId.get(a.parentId).parentId && n++ < 20) a = tl.byId.get(a.parentId); return a; } }, true) : byTop;
            const items = Object.entries(use).map(([k, arr]) => ({ label: (tl.byId.get(k) || {}).name || 'No category', value: sliceSum(arr, months), key: tl.byId.has(k) ? k : '' })).filter(x => x.value > 0).sort((a, b) => b.value - a.value);
            return items.length > 7 ? [...items.slice(0, 6), { label: 'Other', value: sum(items.slice(6).map(x => x.value)), color: '#cbd5e1' }] : items;
        };
        // biggest variances by leaf account
        const vars = [];
        tl.ordered().filter(a => tl.isLeaf(a.id)).forEach(a => {
            const act = sliceSum((a.type === 'revenue' ? A.rev : A.exp)[a.id] || [], months), bud = sliceSum(B[a.id] || [], months);
            if (!bud && !act) return;
            const p = bud ? (act - bud) / Math.abs(bud) * 100 : null;
            vars.push({ a, act, bud, p, bad: bud ? (a.type === 'revenue' ? act < bud : act > bud) : a.type === 'expense' && act > 0 });
        });
        vars.sort((x, z) => (z.bad - x.bad) || Math.abs(z.act - z.bud) - Math.abs(x.act - x.bud));
        // needs attention
        const att = [];
        const alertPct = Number(ctx.CFG.overBudgetAlert) || 0;
        vars.filter(v => v.a.type === 'expense' && v.bud && v.p > alertPct).slice(0, 4).forEach(v => att.push(['⚠️', `${esc(v.a.name)} is ${v.p.toFixed(1)}% over budget (${amt0(v.act)} of ${amt0(v.bud)})`, 'expenses']));
        const odP = pays.filter(t => t.overdue); if (odP.length) att.push(['⏰', `${odP.length} unpaid expense${odP.length > 1 ? 's are' : ' is'} overdue (${amt(sum(odP.map(t => t.balanceBase)))} ${esc(ctx.CFG.baseCurrency)})`, 'expenses']);
        const odR = recs.filter(t => t.overdue); if (odR.length) att.push(['📥', `${odR.length} receivable${odR.length > 1 ? 's are' : ' is'} overdue (${amt(sum(odR.map(t => t.balanceBase)))} ${esc(ctx.CFG.baseCurrency)})`, 'income']);
        const noSrc = moves.filter(m => !m.sourceId); if (noSrc.length) att.push(['💳', `${noSrc.length} payment${noSrc.length > 1 ? 's have' : ' has'} no payment source`, 'payments']);
        bal.filter(s => s.balance < 0).forEach(s => att.push(['🔻', `${esc(s.name)} balance is negative (${amt(s.balance)})`, 'payments']));
        prjs.filter(p => !ctx.activeVid(y, p)).forEach(p => att.push(['🗂️', `No ${esc(ctx.projName(p))} budget is set for ${y} yet — create one in Budget plan`, 'plan']));
        const lastMonth = ctx.today.slice(0, 7) > `${y}-01` ? (() => { const d = new Date(Number(ctx.today.slice(0, 4)), Number(ctx.today.slice(5, 7)) - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })() : '';
        if (lastMonth && (!ctx.CFG.closedUntil || ctx.CFG.closedUntil < lastMonth)) att.push(['🔓', `${monthLabel(lastMonth)} is not closed yet (Settings → General)`, 'settings']);
        const ending = D.assets.filter(a => { const s = assetState(a, `${y}-12`); return !s.disposed && s.endYm && s.endYm.startsWith(String(y)); }); if (ending.length) att.push(['🧾', `${ending.length} asset${ending.length > 1 ? 's become' : ' becomes'} fully depreciated in ${y}`, 'assets']);

        // ---- Fixed assets summary, at the end of the period (through the Project, Category and cost-centre filters)
        const endYm = `${y}-${String(months[1] + 1).padStart(2, '0')}`;
        const AA = cc ? D.assets.filter(a => a.costCentreId === cc) : D.assets;
        const AS = AA.filter(a => (a.inUseDate || a.purchaseDate || '') <= to).map(a => ({ a, s: assetState(a, endYm) }));
        const liveA = AS.filter(x => !x.s.disposed);
        const depP = sliceSum(depByMonth(AA, y), months);
        const bought = AA.filter(a => { const d = a.purchaseDate || a.inUseDate || ''; return d >= from && d <= to; });
        const sold = AA.filter(a => a.disposedDate && a.disposedDate >= from && a.disposedDate <= to);
        const costA = sum(liveA.map(x => r3(x.a.cost))), accA = sum(liveA.map(x => x.s.acc)), nbvA = sum(liveA.map(x => x.s.nbv));
        const assetsCard = `<div class="card bg-assum"><div class="card-head"><div><h3>Fixed assets summary</h3><p class="muted small">At the end of ${esc(periodText(ctx))}${ctx.catKind() === 'asset' ? ` · ${esc(ctx.catName())}` : ''}</p></div><button class="btn btn-link btn-sm" data-go="assets">Fixed assets →</button></div>
            ${statCards([
                { label: 'Assets in use', value: String(liveA.length), tone: 'blue', sub: `${AA.filter(a => a.disposedDate && a.disposedDate <= to).length} disposed · ${bought.length} bought in the period` },
                { label: 'Original cost', html: ctx.moneyH(costA, 0), tone: 'gray', sub: bought.length ? `${amt0(sum(bought.map(a => r3(a.cost))))} bought in the period` : 'assets in use' },
                { label: 'Accumulated depreciation', html: ctx.moneyH(accA, 0), tone: 'violet', sub: costA ? `${Math.round(accA / costA * 100)}% of cost` : '' },
                { label: 'Net book value', html: ctx.moneyH(nbvA, 0), tone: 'green', sub: sold.length ? `${sold.length} sold / written off in the period` : '' },
                { label: 'Depreciation in the period', html: ctx.moneyH(depP, 0), tone: 'violet', sub: `${amt0(sum(depByMonth(AA, y)))} for all of ${y}` },
                { label: `Fully depreciated in ${y + 1}`, value: String(liveA.filter(x => x.s.endYm && x.s.endYm.startsWith(String(y + 1))).length), tone: 'amber', sub: 'assets reaching the end of their life' }
            ])}</div>`;

        // ---- By category: expenses, income, payments, fixed assets
        const payMap = {}, payAssets = {};
        moves.filter(m => m.dir === 'out' && m.date >= from && m.date <= to).forEach(m => {
            if (m.kind === 'Expense') { const k = m.accountId || '_none'; (payMap[k] = payMap[k] || zeros())[Number(m.date.slice(5, 7)) - 1] += m.base; }
            else if (m.kind === 'Asset bought') payAssets[m.catKey] = (payAssets[m.catKey] || 0) + m.base;
        });
        const catLabel = (key) => (ctx.D.assetCats.find(c => 'ac:' + c.id === key) || {}).name || 'No category';
        const payItems = [...level(payMap, 'expense'), ...Object.entries(payAssets).map(([k, v]) => ({ label: `Asset · ${catLabel(k)}`, value: r3(v), key: k }))].sort((a, b) => b.value - a.value);
        const byCat = {}; liveA.forEach(x => { const k = 'ac:' + (x.a.categoryId || ''); byCat[k] = (byCat[k] || 0) + x.s.nbv; });
        const assetItems = Object.entries(byCat).map(([k, v]) => ({ label: catLabel(k), value: r3(v), key: k })).sort((a, b) => b.value - a.value);
        const cut7 = (xs) => xs.length > 7 ? [...xs.slice(0, 6), { label: 'Other', value: sum(xs.slice(6).map(x => x.value)), color: '#cbd5e1' }] : xs;
        const dcard = (title, sub, items, tab) => `<div class="card" data-cattab="${tab}"><div class="card-head"><div><h3>${title}</h3><p class="muted small">${sub}</p></div></div>${donut(cut7(items), { sub: ctx.CFG.baseCurrency })}</div>`;
        // category summary table
        const inPer = (e) => e.date >= from && e.date <= to && (!cc || e.costCentreId === cc);
        let tbl;
        if (catView === 'asset') {
            const cats = [...new Set(AS.map(x => 'ac:' + (x.a.categoryId || '')))].sort((a, b) => catLabel(a).localeCompare(catLabel(b)));
            const rowsA = cats.map(k => { const xs = AS.filter(x => 'ac:' + (x.a.categoryId || '') === k), lv = xs.filter(x => !x.s.disposed);
                return { k, n: lv.length, cost: sum(lv.map(x => r3(x.a.cost))), acc: sum(lv.map(x => x.s.acc)), nbv: sum(lv.map(x => x.s.nbv)), dep: sliceSum(depByMonth(xs.map(x => x.a), y), months) }; });
            const T = (f) => sum(rowsA.map(f));
            tbl = `<table class="table bg-cattbl"><thead><tr><th>Asset category</th><th class="num">In use</th><th class="num">Cost</th><th class="num">Accum. depreciation</th><th class="num">Book value</th><th class="num">Depreciation in period</th><th class="num">% of book value</th></tr></thead><tbody>
                ${rowsA.map(r => `<tr data-catgo="${esc(r.k)}" data-tab="assets"><td><b>${esc(catLabel(r.k))}</b></td><td class="num">${r.n}</td><td class="num">${amt(r.cost)}</td><td class="num">${amt(r.acc)}</td><td class="num"><b>${amt(r.nbv)}</b></td><td class="num">${amt(r.dep)}</td><td class="num">${T(x => x.nbv) ? Math.round(r.nbv / T(x => x.nbv) * 100) : 0}%</td></tr>`).join('') || '<tr><td colspan="7" class="empty-row">No fixed assets.</td></tr>'}
                ${rowsA.length ? `<tr class="bg-tot"><td><b>Total</b></td><td class="num"><b>${T(x => x.n)}</b></td><td class="num"><b>${amt(T(x => x.cost))}</b></td><td class="num"><b>${amt(T(x => x.acc))}</b></td><td class="num"><b>${amt(T(x => x.nbv))}</b></td><td class="num"><b>${amt(T(x => x.dep))}</b></td><td></td></tr>` : ''}</tbody></table>`;
        } else {
            const isE = catView === 'expense', map = isE ? A.exp : A.rev, pp = {};
            (isE ? D.expenses : D.income).filter(inPer).forEach(e => { const t = entryTotals(e, ctx.today), o = pp[e.accountId] = pp[e.accountId] || { paid: 0, open: 0 }; o.paid += t.paidBase; o.open += Math.max(0, t.balanceBase); });
            const rowsC = tl.ordered(isE ? 'expense' : 'revenue').filter(a => tl.isLeaf(a.id)).map(a => ({ a, act: sliceSum(map[a.id] || [], months), bud: sliceSum(B[a.id] || [], months), paid: r3((pp[a.id] || {}).paid || 0), open: r3((pp[a.id] || {}).open || 0) }))
                .filter(x => x.act || x.bud || x.paid || x.open);
            const T = (f) => sum(rowsC.map(f)), tot = T(x => x.act);
            const bad = (x) => isE ? x.act > x.bud : x.act < x.bud;
            tbl = `<table class="table bg-cattbl"><thead><tr><th>${isE ? 'Expense' : 'Income'} category</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th><th class="num">${isE ? 'Paid' : 'Received'}</th><th class="num">${isE ? 'Unpaid' : 'Not received'}</th><th class="num">% of ${isE ? 'expenses' : 'income'}</th></tr></thead><tbody>
                ${rowsC.map(x => `<tr data-catgo="${esc(x.a.id)}" data-tab="${x.a.system ? (x.a.id === DEP_ACCOUNT ? 'assets' : '') : isE ? 'expenses' : 'income'}"><td><b>${esc(x.a.code ? x.a.code + ' · ' : '')}${esc(x.a.name)}</b></td><td class="num">${x.bud ? amt(x.bud) : '<span class="muted">—</span>'}</td><td class="num">${amt(x.act)}</td>
                    <td class="num ${x.bud ? (bad(x) ? 'req' : 'ok') : 'muted'}">${x.bud ? `${x.act - x.bud >= 0 ? '+' : ''}${amt(x.act - x.bud)}` : 'no budget'}</td>
                    <td class="num">${x.a.system ? '<span class="muted">—</span>' : amt(x.paid)}</td><td class="num">${x.open ? `<b class="req">${amt(x.open)}</b>` : x.a.system ? '<span class="muted">—</span>' : amt(0)}</td><td class="num">${tot ? Math.round(x.act / tot * 100) : 0}%</td></tr>`).join('') || `<tr><td colspan="7" class="empty-row">Nothing recorded for this period.</td></tr>`}
                ${rowsC.length ? `<tr class="bg-tot"><td><b>Total</b></td><td class="num"><b>${amt(T(x => x.bud))}</b></td><td class="num"><b>${amt(tot)}</b></td><td class="num"><b>${amt(tot - T(x => x.bud))}</b></td><td class="num"><b>${amt(T(x => x.paid))}</b></td><td class="num"><b>${amt(T(x => x.open))}</b></td><td></td></tr>` : ''}</tbody></table>`;
        }
        const catSection = `<div class="bg-bycat"><div class="bg-bycat-h"><h3>By category</h3><span class="muted small">${esc(periodText(ctx))}${ctx.catActive() ? ` · ${esc(ctx.catName())}` : ''} · click a category to open its tab filtered on it</span></div>
            <div class="bg-row2 bg-row2-eq">${dcard('Expenses by category', 'Entered expenses, including depreciation', level(A.exp, 'expense'), 'expenses')}${dcard('Income by category', 'Sales & income entered', level(A.rev, 'revenue'), 'income')}</div>
            <div class="bg-row2 bg-row2-eq">${dcard('Payments by category', 'Money actually paid out, by what it paid for', payItems, 'payments')}${dcard('Fixed assets by category', `Book value at the end of the period`, assetItems, 'assets')}</div>
            <div class="card"><div class="card-head"><div><h3>Category summary</h3><p class="muted small">Budget, actual, paid and unpaid per category · ${esc(periodText(ctx))}</p></div>
                <div class="bg-seg">${[['expense', 'Expenses'], ['revenue', 'Income'], ['asset', 'Fixed assets']].map(([k, l]) => `<button data-cv="${k}" class="${catView === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
                <div class="dt-scroll">${tbl}</div></div></div>`;

        body.innerHTML = `
            ${periodBar(ctx)}
            ${statCards([
                { label: `Revenue · ${periodText(ctx)}`, html: ctx.moneyH(R, 0), tone: 'green', sub: chg(R, lyR) },
                { label: 'Expenses', html: ctx.moneyH(E, 0), tone: 'amber', sub: chg(E, lyE) },
                { label: 'Net profit', html: ctx.moneyH(N, 0), tone: N >= 0 ? 'blue' : 'red', sub: R ? `Margin ${(N / R * 100).toFixed(1)}%` : '' },
                { label: 'Budget used (expenses)', value: BE ? `${Math.round(E / BE * 100)}%` : '—', tone: BE && E > BE ? 'red' : 'gray', sub: BE ? `${amt0(E)} of ${amt0(BE)} planned` : 'no budget for this period' },
                { label: 'Cash, banks & wallets', html: ctx.moneyH(cash, 0), tone: cash < 0 ? 'red' : 'violet', sub: `${ctx.D.sources.length} payment sources · today${ctx.projectId ? ' · all projects' : ''}` },
                { label: 'Unpaid expenses', html: ctx.moneyH(sum(pays.map(t => t.balanceBase)), 0), tone: pays.length ? 'red' : 'gray', sub: `${pays.length} entries · ${pays.filter(t => t.overdue).length} overdue` },
                { label: 'Receivables', html: ctx.moneyH(sum(recs.map(t => t.balanceBase)), 0), tone: recs.length ? 'amber' : 'gray', sub: `${recs.length} not received · ${recs.filter(t => t.overdue).length} overdue` },
                { label: 'Depreciation', html: ctx.moneyH(dep, 0), tone: 'violet', sub: `${D.assets.filter(a => !a.disposedDate).length} assets` }
            ])}
            ${assetsCard}
            <div class="bg-row2">
                <div class="card"><div class="card-head"><div><h3>Revenue vs expenses vs budget · ${y}</h3><p class="muted small">Monthly, ${esc(ctx.CFG.baseCurrency)}${ver ? ` · budget "${esc(ver.name)}"` : ''}</p></div></div>
                    ${barChart({ labels: MONTHS, bars: [{ name: 'Revenue', color: '#0a9488', values: rev }, { name: 'Expenses', color: '#f0a046', values: exp }], line: ver ? { name: 'Budgeted revenue', color: '#05668d', values: bRev } : null })}</div>
                <div class="card" data-cattab="expenses"><div class="card-head"><div><h3>Expenses by category</h3><p class="muted small">${esc(periodText(ctx))}</p></div></div>${donut(level(A.exp, 'expense'), { sub: ctx.CFG.baseCurrency })}</div>
            </div>
            <div class="bg-row3">
                <div class="card"><div class="card-head"><div><h3>Budget vs actual — biggest differences</h3><p class="muted small">${esc(periodText(ctx))} · worse than plan first</p></div><button class="btn btn-link btn-sm" data-go="reports">Full report →</button></div>
                    ${vars.length ? `<table class="table"><thead><tr><th>Category</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th></tr></thead><tbody>${vars.slice(0, 6).map(v => `<tr><td>${esc(v.a.name)}</td><td class="num">${amt0(v.bud)}</td><td class="num">${amt0(v.act)}</td><td class="num ${v.bad ? 'req' : 'ok'}"><b>${v.p === null ? 'no budget' : `${v.p >= 0 ? '+' : ''}${v.p.toFixed(1)}%`}</b></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing recorded yet.</p>'}</div>
                <div class="card"><div class="card-head"><div><h3>Paid from</h3><p class="muted small">${esc(periodText(ctx))} · payments out per source</p></div><button class="btn btn-link btn-sm" data-go="payments">Payments →</button></div>${donut(bal.map((s, i) => ({ label: s.name, value: s.out, color: PALETTE[i % PALETTE.length] })), { sub: ctx.CFG.baseCurrency })}</div>
                <div class="card"><div class="card-head"><div><h3>Needs attention</h3><p class="muted small">Automatic checks</p></div></div>
                    ${att.length ? `<ul class="bg-att">${att.map(([i, t, go]) => `<li data-go="${go}"><span>${i}</span>${t}</li>`).join('')}</ul>` : '<p class="muted">All good — nothing needs attention. ✅</p>'}</div>
            </div>
            <div class="card" data-cattab="income"><div class="card-head"><div><h3>Revenue by source</h3><p class="muted small">${esc(periodText(ctx))}</p></div></div>${donut(level(A.rev, 'revenue'), { sub: ctx.CFG.baseCurrency })}</div>
            ${catSection}`;
        wirePeriod(ctx, body, draw);
        body.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => ctx.go(b.dataset.go)));
        // click a category (chart slice, legend or summary row): open its tab filtered on it
        body.querySelectorAll('[data-cattab] .bg-dk').forEach(el => el.addEventListener('click', () => { ctx.catId = el.dataset.k; ctx.go(el.closest('[data-cattab]').dataset.cattab); }));
        body.querySelectorAll('[data-catgo]').forEach(tr => tr.addEventListener('click', () => { if (!tr.dataset.tab) return; ctx.catId = tr.dataset.catgo; ctx.go(tr.dataset.tab); }));
        body.querySelectorAll('[data-cv]').forEach(b => b.addEventListener('click', () => { catView = b.dataset.cv; draw(); }));
    }
    draw();
    return { update: draw };
}
