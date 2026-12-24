// Budget · Dashboard: key figures, revenue vs expenses vs budget, where the money goes,
// payments by source and automatic checks.
import { esc } from '../../core/util.js';
import { statCards } from '../../core/ui.js';
import { actuals, periodMonths, sliceSum, rollup, MONTHS, sum, r3, zeros, entryTotals, movements, sourceBalances, assetState, depByMonth, DEP_ACCOUNT } from './calc.js?v=2026.12.24-2';
import { barChart, donut, PALETTE } from './charts.js?v=2026.12.24-2';
import { periodBar, wirePeriod, periodText, periodDates, amt, amt0, monthLabel } from './index.js?v=2026.12.24-2';

export function render(ctx, body) {
    function draw() {
        const y = ctx.period.year, months = periodMonths(ctx.period, ctx.today), tl = ctx.tools, cc = ctx.ccId;
        const D = ctx.DP();   // through the Project filter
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
        const allMoves = movements(ctx.D), moves = allMoves.filter(m => !ctx.projectId || (m.projectId || ctx.defaultProject()) === ctx.projectId);
        const bal = sourceBalances(ctx.D.sources.slice().sort((a, b) => a.name.localeCompare(b.name)), moves, from, to);
        const cash = sum(sourceBalances(ctx.D.sources, allMoves, '', ctx.today).map(s => s.balance)); // sources are shared by all projects

        // where the money goes / comes from (top level of the chart of accounts, or level 2 when there is one top)
        const level = (map, type) => {
            const tops = tl.ordered(type).filter(a => a.depth === 0);
            const byTop = rollup(map, tl, true);
            const use = tops.length === 1 ? rollup(map, { ...tl, topOf: (id) => { let a = tl.byId.get(id), n = 0; while (a && a.parentId && tl.byId.get(a.parentId) && tl.byId.get(a.parentId).parentId && n++ < 20) a = tl.byId.get(a.parentId); return a; } }, true) : byTop;
            const items = Object.entries(use).map(([k, arr]) => ({ label: (tl.byId.get(k) || {}).name || 'No category', value: sliceSum(arr, months) })).filter(x => x.value > 0).sort((a, b) => b.value - a.value);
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
            <div class="bg-row2">
                <div class="card"><div class="card-head"><div><h3>Revenue vs expenses vs budget · ${y}</h3><p class="muted small">Monthly, ${esc(ctx.CFG.baseCurrency)}${ver ? ` · budget "${esc(ver.name)}"` : ''}</p></div></div>
                    ${barChart({ labels: MONTHS, bars: [{ name: 'Revenue', color: '#0a9488', values: rev }, { name: 'Expenses', color: '#f0a046', values: exp }], line: ver ? { name: 'Budgeted revenue', color: '#05668d', values: bRev } : null })}</div>
                <div class="card"><div class="card-head"><div><h3>Expenses by category</h3><p class="muted small">${esc(periodText(ctx))}</p></div></div>${donut(level(A.exp, 'expense'), { sub: ctx.CFG.baseCurrency })}</div>
            </div>
            <div class="bg-row3">
                <div class="card"><div class="card-head"><div><h3>Budget vs actual — biggest differences</h3><p class="muted small">${esc(periodText(ctx))} · worse than plan first</p></div><button class="btn btn-link btn-sm" data-go="reports">Full report →</button></div>
                    ${vars.length ? `<table class="table"><thead><tr><th>Category</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th></tr></thead><tbody>${vars.slice(0, 6).map(v => `<tr><td>${esc(v.a.name)}</td><td class="num">${amt0(v.bud)}</td><td class="num">${amt0(v.act)}</td><td class="num ${v.bad ? 'req' : 'ok'}"><b>${v.p === null ? 'no budget' : `${v.p >= 0 ? '+' : ''}${v.p.toFixed(1)}%`}</b></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing recorded yet.</p>'}</div>
                <div class="card"><div class="card-head"><div><h3>Paid from</h3><p class="muted small">${esc(periodText(ctx))} · payments out per source</p></div><button class="btn btn-link btn-sm" data-go="payments">Payments →</button></div>${donut(bal.map((s, i) => ({ label: s.name, value: s.out, color: PALETTE[i % PALETTE.length] })), { sub: ctx.CFG.baseCurrency })}</div>
                <div class="card"><div class="card-head"><div><h3>Needs attention</h3><p class="muted small">Automatic checks</p></div></div>
                    ${att.length ? `<ul class="bg-att">${att.map(([i, t, go]) => `<li data-go="${go}"><span>${i}</span>${t}</li>`).join('')}</ul>` : '<p class="muted">All good — nothing needs attention. ✅</p>'}</div>
            </div>
            <div class="card"><div class="card-head"><div><h3>Revenue by source</h3><p class="muted small">${esc(periodText(ctx))}</p></div></div>${donut(level(A.rev, 'revenue'), { sub: ctx.CFG.baseCurrency })}</div>`;
        wirePeriod(ctx, body, draw);
        body.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => ctx.go(b.dataset.go)));
    }
    draw();
    return { update: draw };
}
