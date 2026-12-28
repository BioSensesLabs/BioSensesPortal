// Budget · Budget plan: accounts × 12 months, in versions (e.g. Original, Revised Q3), per cost centre.
import { esc, downloadBlob, safeFileName } from '../../core/util.js';
import { toast, confirmBox, formModal, badge } from '../../core/ui.js';
import { openImport } from '../../core/importer.js';
import { MONTHS, zeros, sum, r3, actuals, budgetLines, depByMonth, DEP_ACCOUNT } from './calc.js?v=2026.12.28-5';
import { amt0 } from './index.js?v=2026.12.28-5';

const ALL = '*', GENERAL = '_';

export function render(ctx, body) {
    let year = ctx.planYear, cc = GENERAL, vid = null, dirty = {}; // dirty: { acc: [12] }
    let prj = ctx.projectId || ctx.defaultProject();   // every budget belongs to one project
    const active = () => ctx.activeVid(year, prj);
    const versions = () => ctx.versionsOf(year, prj);
    const pickVersion = () => { const vs = versions(); if (!vs.some(v => v.id === vid)) vid = active() && vs.some(v => v.id === active()) ? active() : (vs[0] || {}).id || null; };
    const ver = () => vid ? (ctx.D.budgets[year] || {})[vid] : null;
    const locked = () => !ver() || ver().status === 'approved' || cc === ALL || !ctx.canEdit;
    const val = (acc, i) => dirty[acc] ? dirty[acc][i] : ((budgetLines(ver(), cc === ALL ? '' : cc)[acc] || zeros())[i] || 0);
    const pAssets = () => ctx.DP(prj).assets;
    const depRow = () => cc === ALL ? depByMonth(pAssets(), year) : cc === GENERAL ? depByMonth(pAssets().filter(a => !a.costCentreId), year) : depByMonth(pAssets(), year, cc);

    function rows(type) {
        const has = budgetLines(ver(), '');
        const all = ctx.tools.ordered(type).filter(a => !a.system && (a.active !== false || has[a.id]));
        if (!ctx.catActive(['revenue', 'expense'])) return all;
        if (ctx.catKind() !== type) return [];
        // the chosen category, its sub-categories and the levels above it
        const ids = ctx.catIds(), up = new Set(); let p = ctx.tools.byId.get(ctx.catId), n = 0;
        while (p && p.parentId && n++ < 20) { up.add(p.parentId); p = ctx.tools.byId.get(p.parentId); }
        return all.filter(a => ids.has(a.id) || up.has(a.id));
    }
    function draw() {
        pickVersion();
        const vs = versions(), v = ver(), lk = locked();
        const ly = lastYearSafe();
        const years = [...new Set([year - 1, year, year + 1, Number(ctx.today.slice(0, 4)) + 1, ...Object.keys(ctx.D.budgets).map(Number)])].sort();
        const line = (a) => {
            const leaf = ctx.tools.isLeaf(a.id);
            const vals = leaf ? MONTHS.map((_, i) => val(a.id, i)) : childSum(a.id);
            const tot = sum(vals), lyv = sum(leafSumLy(ly, a));
            return `<tr class="${leaf ? '' : 'bg-grp'}" data-acc="${esc(a.id)}">
                <td class="muted">${esc(a.code || '')}</td>
                <td class="bg-accname" style="padding-left:${8 + a.depth * 16}px">${esc(a.name)}${leaf && !lk ? ` <button class="icon-btn bg-fill" data-fill="${esc(a.id)}" title="Fill this row">⋯</button>` : ''}</td>
                ${vals.map((x, i) => leaf && !lk ? `<td class="bg-cell"><input data-c="${esc(a.id)}|${i}" value="${x ? r3(x) : ''}" inputmode="decimal"></td>` : `<td class="num" data-g="${esc(a.id)}|${i}">${x ? amt0(x) : '<span class="muted">–</span>'}</td>`).join('')}
                <td class="num"><b data-tot="${esc(a.id)}">${amt0(tot)}</b></td>
                <td class="num muted">${lyv ? amt0(lyv) : '–'}</td>
                <td class="num" data-vs="${esc(a.id)}">${lyv ? pct(tot, lyv) : ''}</td></tr>`;
        };
        const totalsRow = (label, arr, cls, lyv, key) => `<tr class="${cls}"><td></td><td><b>${label}</b></td>${arr.map((x, i) => `<td class="num"><b data-t="${key}|${i}">${amt0(x)}</b></td>`).join('')}<td class="num"><b data-t="${key}|y">${amt0(sum(arr))}</b></td><td class="num muted">${lyv !== undefined ? amt0(lyv) : ''}</td><td class="num" data-t="${key}|vs">${lyv ? pct(sum(arr), lyv) : ''}</td></tr>`;
        const revRows = rows('revenue'), expRows = rows('expense');
        const totRev = MONTHS.map((_, i) => sum(revRows.filter(a => ctx.tools.isLeaf(a.id)).map(a => val(a.id, i))));
        const dep = depRow();
        const totExp = MONTHS.map((_, i) => sum(expRows.filter(a => ctx.tools.isLeaf(a.id)).map(a => val(a.id, i))) + dep[i]);
        const lyRev = sum(Object.values(ly.rev).map(sum)), lyExp = sum(Object.values(ly.exp).map(sum));
        body.innerHTML = `
            <div class="card bg-fbar">
                <span class="muted small b">Project</span><select data-prj>${ctx.projOptions(prj).map(o => `<option value="${esc(o.value)}" ${o.value === prj ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
                <span class="muted small b">Year</span><select data-year>${years.map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
                <span class="muted small b">Version</span>
                <div class="bg-chips">${vs.map(x => `<button class="bg-chip ${x.id === vid ? 'on' : ''}" data-ver="${esc(x.id)}">${esc(x.name)}${x.status === 'approved' ? ' ✓' : ''}${active() === x.id ? ' ★' : ''}</button>`).join('')}${ctx.canAdd ? '<button class="bg-chip" data-newver>+ New version</button>' : ''}</div>
                <span class="muted small b">Category</span>${ctx.catSelect(['revenue', 'expense'])}
                <select data-cc><option value="${GENERAL}" ${cc === GENERAL ? 'selected' : ''}>Company-wide (no cost centre)</option>${ctx.ccOptions().map(o => `<option value="${esc(o.value)}" ${cc === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}<option value="${ALL}" ${cc === ALL ? 'selected' : ''}>All cost centres added up (view)</option></select>
                <span style="flex:1"></span>
                ${v && ctx.canEdit ? `<button class="btn btn-soft btn-sm" data-vmenu>Version…</button>` : ''}
                ${v && !lk ? '<button class="btn btn-soft btn-sm" data-copyly>Copy last year ±%</button><button class="btn btn-soft btn-sm" data-imp>Import Excel</button>' : ''}
                ${v ? '<button class="btn btn-soft btn-sm" data-exp>Excel</button>' : ''}
                ${v && !lk ? `<button class="btn btn-primary btn-sm" data-save ${Object.keys(dirty).length ? '' : 'disabled'}>Save plan${Object.keys(dirty).length ? ` (${Object.keys(dirty).length})` : ''}</button>` : ''}
            </div>
            ${!v ? `<div class="card empty"><div class="empty-icon">🗂️</div><p>No ${esc(ctx.projName(prj))} budget for ${year} yet.</p>${ctx.canAdd ? `<button class="btn btn-primary" data-newver>Create the ${esc(ctx.projName(prj))} ${year} budget</button>` : ''}</div>` : `
            ${v.status === 'approved' ? `<div class="notice notice-info">This version is <b>approved</b> and locked${active() === vid ? ' — it is the budget used in Budget vs actual (★)' : ''}. To change it, use Version… → Back to draft, or create a revised version.</div>` : ''}
            ${active() !== vid ? `<div class="notice">${esc(ctx.projName(prj))} budget vs actual uses ${active() ? `"${esc(ctx.D.budgets[year][active()].name)}"` : 'no version yet'}. ${ctx.canEdit ? 'Use Version… → "Use for budget vs actual" to switch.' : ''}</div>` : ''}
            <div class="card"><div class="card-head"><div><h3>${esc(ctx.projName(prj))} · budget plan ${year} · ${esc(v.name)} · ${esc(ctx.CFG.baseCurrency)}</h3><p class="muted small">${lk ? 'View only.' : 'Type in any cell (Tab moves to the next month). Totals update as you type; nothing is stored until you press Save plan.'} Depreciation comes from Fixed assets automatically. Last year = actual ${year - 1}.</p></div></div>
            <div class="dt-scroll"><table class="table bg-grid"><thead><tr><th style="width:56px">Code</th><th>Account</th>${MONTHS.map(m => `<th class="num">${m}</th>`).join('')}<th class="num">Year</th><th class="num">Last year</th><th class="num">vs LY</th></tr></thead><tbody>
                <tr class="bg-sec"><td colspan="17">REVENUE</td></tr>
                ${revRows.map(line).join('')}
                ${totalsRow('Total revenue', totRev, 'bg-tot', lyRev, 'rev')}
                <tr class="bg-sec"><td colspan="17">EXPENSES</td></tr>
                ${expRows.map(line).join('')}
                <tr><td class="muted">${esc((ctx.tools.byId.get(DEP_ACCOUNT) || {}).code || '')}</td><td class="bg-accname">Depreciation ${badge('auto', 'violet')}</td>${dep.map(x => `<td class="num">${x ? amt0(x) : '<span class="muted">–</span>'}</td>`).join('')}<td class="num"><b>${amt0(sum(dep))}</b></td><td class="num muted">${amt0(sum(ly.exp[DEP_ACCOUNT] || []))}</td><td></td></tr>
                ${totalsRow('Total expenses', totExp, 'bg-tot', lyExp, 'exp')}
                ${totalsRow('Planned net profit', totRev.map((x, i) => x - totExp[i]), 'bg-net', lyRev - lyExp, 'net')}
            </tbody></table></div></div>`}`;
        wire();
    }
    function lastYearSafe() {
        // "Company-wide" compares with entries that have no cost centre; always within this project
        const P = ctx.DP(prj);
        if (cc === GENERAL) { const D = { ...P, income: P.income.filter(e => !e.costCentreId), expenses: P.expenses.filter(e => !e.costCentreId), assets: P.assets.filter(a => !a.costCentreId) }; return actuals(D, ctx.CFG, year - 1, ''); }
        return actuals(P, ctx.CFG, year - 1, cc === ALL ? '' : cc);
    }
    const leafSumLy = (ly, a) => { const out = zeros(); ctx.tools.descendants(a.id).forEach(k => [ly.rev[k], ly.exp[k]].forEach(arr => (arr || []).forEach((v, i) => { out[i] += v; }))); return out; };
    const childSum = (id) => { const ids = [...ctx.tools.descendants(id)].filter(k => ctx.tools.isLeaf(k) && k !== DEP_ACCOUNT); return MONTHS.map((_, i) => sum(ids.map(k => val(k, i)))); };
    const pct = (a, b) => { if (!b) return ''; const p = (a - b) / Math.abs(b) * 100; return `<span class="${p >= 0 ? 'ok' : 'req'}">${p >= 0 ? '+' : ''}${p.toFixed(1)}%</span>`; };

    function wire() {
        const q = (s) => body.querySelector(s);
        const pj = q('[data-prj]'); if (pj) pj.addEventListener('change', async () => { if (await leave()) { prj = pj.value; vid = null; dirty = {}; } draw(); });
        const y = q('[data-year]'); if (y) y.addEventListener('change', async () => { if (await leave()) { year = ctx.planYear = Number(y.value); vid = null; dirty = {}; } draw(); });
        body.querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', async () => { if (await leave()) { vid = b.dataset.ver; dirty = {}; } draw(); }));
        const c = q('[data-cc]'); if (c) c.addEventListener('change', async () => { if (await leave()) { cc = c.value; dirty = {}; } draw(); });
        const ct = q('[data-pcat]'); if (ct) ct.addEventListener('change', () => { ctx.catId = ct.value; draw(); }); // only changes which rows are shown; typed changes are kept
        body.querySelectorAll('[data-newver]').forEach(b => b.addEventListener('click', newVersion));
        const s = q('[data-save]'); if (s) s.addEventListener('click', savePlan);
        const vm = q('[data-vmenu]'); if (vm) vm.addEventListener('click', versionMenu);
        const cl = q('[data-copyly]'); if (cl) cl.addEventListener('click', copyLastYear);
        const ex = q('[data-exp]'); if (ex) ex.addEventListener('click', exportXlsx);
        const im = q('[data-imp]'); if (im) im.addEventListener('click', importXlsx);
        body.querySelectorAll('[data-fill]').forEach(b => b.addEventListener('click', () => fillRow(b.dataset.fill)));
        const grid = q('.bg-grid');
        if (grid) {
            grid.addEventListener('input', ev => {
                const inp = ev.target.closest('[data-c]'); if (!inp) return;
                const [acc, i] = inp.dataset.c.split('|');
                if (!dirty[acc]) dirty[acc] = MONTHS.map((_, k) => val(acc, k));
                dirty[acc][Number(i)] = Number(String(inp.value).replace(/,/g, '')) || 0;
                paintTotals();
            });
            grid.addEventListener('paste', ev => { // paste a row of 12 numbers from Excel
                const inp = ev.target.closest('[data-c]'); if (!inp) return;
                const txt = (ev.clipboardData || window.clipboardData).getData('text');
                const nums = txt.trim().split(/[\t\n\r]+/).map(x => Number(String(x).replace(/,/g, '')));
                if (nums.length < 2 || nums.some(n => !Number.isFinite(n))) return;
                ev.preventDefault();
                const [acc, i0] = inp.dataset.c.split('|');
                if (!dirty[acc]) dirty[acc] = MONTHS.map((_, k) => val(acc, k));
                nums.forEach((n, j) => { if (Number(i0) + j < 12) dirty[acc][Number(i0) + j] = n; });
                draw();
            });
        }
    }
    function paintTotals() {
        // update totals only, so the cell being typed in is left alone
        const ly = lastYearSafe();
        const set = (sel, html) => { const el = body.querySelector(sel); if (el) el.innerHTML = html; };
        const revRows = rows('revenue'), expRows = rows('expense'), dep = depRow();
        [...revRows, ...expRows].forEach(a => {
            const leaf = ctx.tools.isLeaf(a.id), vals = leaf ? MONTHS.map((_, i) => val(a.id, i)) : childSum(a.id);
            if (!leaf) vals.forEach((x, i) => set(`[data-g="${CSS.escape(a.id + '|' + i)}"]`, x ? amt0(x) : '<span class="muted">–</span>'));
            set(`[data-tot="${CSS.escape(a.id)}"]`, amt0(sum(vals)));
            const lyv = sum(leafSumLy(ly, a)); set(`[data-vs="${CSS.escape(a.id)}"]`, lyv ? pct(sum(vals), lyv) : '');
        });
        const totRev = MONTHS.map((_, i) => sum(revRows.filter(a => ctx.tools.isLeaf(a.id)).map(a => val(a.id, i))));
        const totExp = MONTHS.map((_, i) => sum(expRows.filter(a => ctx.tools.isLeaf(a.id)).map(a => val(a.id, i))) + dep[i]);
        const lyRev = sum(Object.values(ly.rev).map(sum)), lyExp = sum(Object.values(ly.exp).map(sum));
        [['rev', totRev, lyRev], ['exp', totExp, lyExp], ['net', totRev.map((x, i) => x - totExp[i]), lyRev - lyExp]].forEach(([k, arr, lyv]) => {
            arr.forEach((x, i) => set(`[data-t="${k}|${i}"]`, amt0(x)));
            set(`[data-t="${k}|y"]`, amt0(sum(arr))); set(`[data-t="${k}|vs"]`, lyv ? pct(sum(arr), lyv) : '');
        });
        const sb = body.querySelector('[data-save]'); if (sb) { const n = Object.keys(dirty).length; sb.disabled = !n; sb.textContent = `Save plan${n ? ` (${n})` : ''}`; }
    }
    async function leave() {
        if (!Object.keys(dirty).length) return true;
        return confirmBox('You have changes that are not saved. Discard them?', { ok: 'Discard', tone: 'danger' });
    }
    async function savePlan() {
        const upd = {};
        Object.entries(dirty).forEach(([acc, arr]) => { upd[`budgets/${year}/${vid}/lines/${acc}/${cc}`] = arr.some(x => x) ? arr.map(r3) : null; });
        upd[`budgets/${year}/${vid}/updatedAt`] = Date.now();
        await ctx.saveMany(upd, 'Update', `Saved budget plan ${year} · ${ver().name} · ${cc === GENERAL ? 'Company-wide' : ctx.ccName(cc)} (${Object.keys(dirty).length} lines)`, `${year} ${ver().name}`);
        dirty = {}; toast('Budget plan saved.'); draw();
    }
    function fillRow(acc) {
        const a = ctx.tools.byId.get(acc);
        formModal({
            title: `Fill · ${a.name}`, size: 'sm', values: { how: 'annual', growth: 0 },
            fields: [
                { key: 'how', label: 'How', type: 'select', required: true, span: 3, options: [{ value: 'annual', label: 'Spread an annual total evenly over 12 months' }, { value: 'monthly', label: 'Same amount every month' }, { value: 'grow', label: 'Start amount, growing every month by %' }, { value: 'clear', label: 'Clear the row' }] },
                { key: 'amount', label: 'Amount', type: 'money', min: 0, span: 2 },
                { key: 'growth', label: 'Growth % / month', type: 'number', span: 1 }
            ],
            saveLabel: 'Fill',
            onSave: (d) => {
                const n = Number(d.amount) || 0, g = Number(d.growth) || 0;
                let arr = zeros();
                if (d.how === 'annual') { const each = Math.floor(n / 12); arr = MONTHS.map((_, i) => i < 11 ? each : r3(n - each * 11)); }
                if (d.how === 'monthly') arr = MONTHS.map(() => n);
                if (d.how === 'grow') arr = MONTHS.map((_, i) => r3(n * Math.pow(1 + g / 100, i)));
                if (d.how !== 'clear' && !n) return 'Enter an amount.';
                dirty[acc] = arr; draw();
            }
        });
    }
    function copyLastYear() {
        formModal({
            title: `Copy ${year - 1} into this plan`, size: 'sm', values: { from: 'actual', pct: 5 },
            fields: [
                { key: 'from', label: 'Copy from', type: 'select', required: true, span: 3, options: [{ value: 'actual', label: `Actual ${year - 1} (what really happened)` }, ...ctx.versionsOf(year - 1, prj).map(v => ({ value: v.id, label: `Budget ${year - 1} · ${v.name}` }))] },
                { key: 'pct', label: 'Change %', type: 'number', span: 1, help: 'e.g. 5 = +5%, -10 = −10%' },
                { key: 'what', label: 'Rows', type: 'select', span: 2, options: [{ value: 'all', label: 'Revenue and expenses' }, { value: 'revenue', label: 'Revenue only' }, { value: 'expense', label: 'Expenses only' }], default: 'all' }
            ],
            saveLabel: 'Copy',
            onSave: (d) => {
                const f = 1 + (Number(d.pct) || 0) / 100;
                let src;
                if (d.from === 'actual') { const ly = lastYearSafe(); src = { ...ly.rev, ...ly.exp }; }
                else src = budgetLines(ctx.D.budgets[year - 1][d.from], cc);
                let n = 0;
                Object.entries(src).forEach(([acc, arr]) => {
                    const a = ctx.tools.byId.get(acc); if (!a || a.id === DEP_ACCOUNT || a.system || !ctx.tools.isLeaf(acc)) return;
                    if (d.what !== 'all' && a.type !== d.what) return;
                    dirty[acc] = arr.map(x => Math.round(x * f)); n++;
                });
                if (!n) return `Nothing to copy from ${year - 1} for this cost centre.`;
                toast(`${n} rows filled. Check them, then press Save plan.`, 'info', 5000); draw();
            }
        });
    }
    function newVersion() {
        const vs = versions();
        formModal({
            title: `New ${ctx.projName(prj)} budget version · ${year}`, size: 'sm', values: { name: vs.length ? `Revised ${vs.length}` : 'Original', start: vs.length ? (vid || '') : 'blank' },
            fields: [
                { key: 'name', label: 'Name', required: true, span: 3 },
                { key: 'start', label: 'Start from', type: 'select', required: true, span: 3, options: [{ value: 'blank', label: 'Empty plan' }, ...vs.map(x => ({ value: x.id, label: `Copy of "${x.name}"` }))] },
                { key: 'note', label: 'Note', span: 3 }
            ],
            onSave: async (d) => {
                if (vs.some(x => x.name.toLowerCase() === d.name.toLowerCase())) return 'A version with this name already exists.';
                const id = ctx.newKey(`budgets/${year}`);
                const lines = d.start !== 'blank' ? JSON.parse(JSON.stringify(((ctx.D.budgets[year] || {})[d.start] || {}).lines || {})) : {};
                const upd = { [`budgets/${year}/${id}`]: { name: d.name, note: d.note || '', status: 'draft', projectId: prj, lines, ...ctx.stamp(true) } };
                if (!active()) upd[`budgetActive/${year}/${prj}`] = id;
                await ctx.saveMany(upd, 'Create', `Created ${ctx.projName(prj)} budget ${year} version "${d.name}"`, `${year} ${d.name}`);
                vid = id; dirty = {}; setTimeout(draw, 30);
            }
        });
    }
    function versionMenu() {
        const v = ver();
        formModal({
            title: `Version · ${v.name}`, size: 'sm', values: { name: v.name, note: v.note || '', status: v.status || 'draft', active: active() === vid },
            fields: [
                { key: 'name', label: 'Name', required: true, span: 3 },
                { key: 'status', label: 'Status', type: 'select', required: true, span: 3, options: [{ value: 'draft', label: 'Draft (can be edited)' }, { value: 'approved', label: 'Approved (locked)' }] },
                { key: 'active', label: 'Use for budget vs actual, the dashboard and the expense form', type: 'checkbox', span: 3 },
                { key: 'note', label: 'Note', span: 3 },
                ...(ctx.canDel ? [{ key: 'del', label: 'Delete this version', type: 'checkbox', span: 3, help: 'Removes the version and all its numbers.' }] : [])
            ],
            onSave: async (d) => {
                if (d.status === 'approved' && v.status !== 'approved' && !ctx.superAdmin) return 'Only the Super Admin can approve a budget.';
                if (d.del) {
                    if (!await confirmBox(`Delete the budget version "${v.name}" (${year})?`)) return 'Not deleted.';
                    const upd = { [`budgets/${year}/${vid}`]: null };
                    if (active() === vid) upd[`budgetActive/${year}/${prj}`] = versions().find(x => x.id !== vid) ? versions().find(x => x.id !== vid).id : null;
                    await ctx.saveMany(upd, 'Delete', `Deleted budget ${year} version "${v.name}"`, `${year} ${v.name}`);
                    vid = null; dirty = {}; setTimeout(draw, 30); return;
                }
                const upd = { [`budgets/${year}/${vid}/name`]: d.name, [`budgets/${year}/${vid}/note`]: d.note || '', [`budgets/${year}/${vid}/status`]: d.status, [`budgets/${year}/${vid}/updatedAt`]: Date.now() };
                if (d.status === 'approved' && v.status !== 'approved') { upd[`budgets/${year}/${vid}/approvedAt`] = Date.now(); }
                if (d.active) upd[`budgetActive/${year}/${prj}`] = vid;
                await ctx.saveMany(upd, 'Update', `Budget ${year} "${d.name}": ${d.status}${d.active ? ', used for budget vs actual' : ''}`, `${year} ${d.name}`);
                setTimeout(draw, 30);
            }
        });
    }
    function exportXlsx() {
        const v = ver();
        const aoa = [['Code', 'Account', 'Type', ...MONTHS, 'Year']];
        [...rows('revenue'), ...rows('expense')].filter(a => ctx.tools.isLeaf(a.id)).forEach(a => { const vals = MONTHS.map((_, i) => r3(val(a.id, i))); aoa.push([a.code || '', a.name, a.type, ...vals, r3(sum(vals))]); });
        const dep = depRow(); aoa.push([(ctx.tools.byId.get(DEP_ACCOUNT) || {}).code || '', 'Depreciation (from fixed assets)', 'expense', ...dep, r3(sum(dep))]);
        const ws = XLSX.utils.aoa_to_sheet(aoa); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, `Budget ${year}`);
        const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        downloadBlob(new Blob([out], { type: 'application/octet-stream' }), `${safeFileName(`Budget_${ctx.projName(prj)}_${year}_${v.name}_${cc === GENERAL ? 'Company' : cc === ALL ? 'All' : ctx.ccName(cc)}`)}.xlsx`);
    }
    function importXlsx() {
        const byCode = new Map(ctx.D.accounts.filter(a => a.code).map(a => [String(a.code), a]));
        const byName = new Map(ctx.D.accounts.map(a => [a.name.toLowerCase().trim(), a]));
        openImport({
            title: `Import budget ${year} · ${ver().name}`, templateName: `Budget_${year}_template`,
            note: 'One row per account (code or name) with one column per month. The numbers fill the plan; check them, then press Save plan.',
            fields: [{ key: 'code', label: 'Code' }, { key: 'account', label: 'Account' }, ...MONTHS.map(m => ({ key: m, label: m, type: 'number', aliases: [m.toLowerCase()] }))],
            validate: (row) => { const a = byCode.get(String(row.code || '').trim()) || byName.get(String(row.account || '').toLowerCase().trim()); if (!a) return { error: `No account "${row.code || row.account}"` }; if (!ctx.tools.isLeaf(a.id) || a.system) return { error: `"${a.name}" cannot hold budget numbers (it has sub-accounts or is automatic)` }; return {}; },
            onCommit: async (rws) => { rws.forEach(row => { const a = byCode.get(String(row.code || '').trim()) || byName.get(String(row.account || '').toLowerCase().trim()); dirty[a.id] = MONTHS.map(m => Number(row[m]) || 0); }); setTimeout(draw, 30); return { added: rws.length, updated: 0, skipped: 0 }; }
        });
    }

    draw();
    return { update: () => { if (!Object.keys(dirty).length && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('.bg-grid'))) draw(); } };
}
