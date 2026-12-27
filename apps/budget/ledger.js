// Budget · Ledger (Debit / Credit): journal, general ledger, trial balance and balance sheet.
// Everything is built automatically from the entries (accrual basis) — see ledgerTx in calc.js.
// The only thing stored here is manual journal entries (apps/budget/journals) for capital, loans,
// withdrawals, corrections and anything that is not an expense, income, transfer or asset.
import { esc } from '../../core/util.js';
import { toast, confirmBox, modal, badge, formHtml, readForm, validateRequired } from '../../core/ui.js';
import { ledgerAccounts, ledgerTx, trialBalance, LEDGER_TYPES, periodMonths, r3, sum } from './calc.js?v=2026.12.27-1';
import { periodBar, wirePeriod, periodText, periodDates, amt } from './index.js?v=2026.12.27-1';

const VIEWS = [['journal', 'Journal', 'دفتر اليومية'], ['gl', 'General ledger', 'دفتر الأستاذ'], ['tb', 'Trial balance', 'ميزان المراجعة'], ['bs', 'Balance sheet', 'الميزانية العمومية']];
const KIND_TONE = { Expense: 'amber', Income: 'green', Transfer: 'blue', Opening: 'gray', Asset: 'violet', Depreciation: 'violet', Manual: 'teal' };
const dc = (v) => Math.abs(v) < 0.0005 ? amt(0) : `${amt(Math.abs(v))} ${v > 0 ? 'Dr' : 'Cr'}`;
const num = (v) => Number(String(v ?? '').replace(/,/g, '').trim()) || 0;

export function render(ctx, body) {
    let view = 'journal', accKey = '', limit = 300, search = '';

    function data() {
        const A = ledgerAccounts(ctx.D, ctx.tools), byKey = new Map(A.map(a => [a.key, a]));
        const tx = ledgerTx(ctx.D, ctx.CFG).filter(t => (!ctx.projectId || (!t.noProject && ctx.projOf(t) === ctx.projectId)) && (!ctx.ccId || t.ccId === ctx.ccId));
        const label = (key) => { const a = byKey.get(key); if (a) return `${a.code ? a.code + ' · ' : ''}${a.name}`; if (key === '_none') return 'No category'; if (/^S:/.test(key)) return '(deleted payment source)'; if (/^F:/.test(key)) return 'Fixed assets – (deleted category)'; return '(deleted account)'; };
        return { A, byKey, tx, label };
    }
    // Category filter: transactions that touch the chosen category (its sub-categories included) or a fixed-asset category
    const catTx = (t) => {
        if (!ctx.catActive()) return true;
        if (ctx.catKind() === 'asset') { const id = ctx.catId.slice(3); return t.assetCat === id || t.lines.some(l => l.acc === 'F:' + id); }
        const ids = ctx.catIds(); return t.lines.some(l => ids.has(l.acc));
    };
    const open = (t) => {
        if (t.manual) { const j = ctx.D.journals.find(x => x.id === t.recId); if (j) editJournal(j); return; }
        if (t.tab === 'settings') { ctx.go('settings'); return; }
        if (['expenses', 'income', 'assets'].includes(t.tab)) ctx.openRec = { tab: t.tab, id: t.recId };
        ctx.go(t.tab);
    };

    function draw() {
        const months = periodMonths(ctx.period, ctx.today), [from, to] = periodDates(ctx, months);
        const { A, byKey, tx, label } = data();
        let inner = '', excel = null;
        const scope = `${esc(periodText(ctx))}${ctx.projectId ? ` · ${esc(ctx.projName(ctx.projectId))}` : ''}${ctx.ccId ? ` · ${esc(ctx.ccName(ctx.ccId))}` : ''} · ${esc(ctx.CFG.baseCurrency)}`;
        const noPrjNote = ctx.projectId || ctx.ccId ? '<div class="notice notice-info small">With a project or cost centre chosen, opening balances and records that belong to no project or cost centre are left out, so bank balances here can differ from the Payments tab.</div>' : '';

        if (view === 'journal') {
            const q = search.trim().toLowerCase();
            const list = tx.filter(t => t.date >= from && t.date <= to && catTx(t) && (!q || `${t.ref} ${t.desc} ${t.kind} ${t.lines.map(l => label(l.acc) + ' ' + l.memo).join(' ')}`.toLowerCase().includes(q)));
            const shown = list.slice(0, limit);
            const tDr = sum(list.flatMap(t => t.lines.map(l => l.dr))), tCr = sum(list.flatMap(t => t.lines.map(l => l.cr)));
            const rows = shown.map((t, i) => `<tr class="lg-tx" data-open="${i}"><td>${esc(t.date)}</td><td><b>${esc(t.ref)}</b></td><td colspan="3">${badge(t.kind === 'Manual' ? 'Journal entry' : t.kind, KIND_TONE[t.kind] || 'gray')} ${esc(t.desc)}</td>
                    <td class="col-actions">${t.manual && ctx.canDel && !ctx.isClosed(t.date) ? `<button class="icon-btn danger" data-deljv="${esc(t.recId)}" title="Delete journal entry">🗑</button>` : ''}</td></tr>` +
                t.lines.map(l => `<tr class="lg-line"><td></td><td></td><td class="${l.cr ? 'lg-cr-acc' : ''}">${esc(label(l.acc))}${l.memo ? ` <span class="muted small">· ${esc(l.memo)}</span>` : ''}</td><td class="num lg-dr">${l.dr ? amt(l.dr) : ''}</td><td class="num lg-cr">${l.cr ? amt(l.cr) : ''}</td><td></td></tr>`).join('')).join('');
            inner = `<div class="card"><div class="card-head"><div><h3>Journal · دفتر اليومية</h3><p class="muted small">${scope}${ctx.catActive() ? ` · touching ${esc(ctx.catName())}` : ''} · ${list.length} transaction${list.length === 1 ? '' : 's'} · click one to open what it comes from</p></div>
                    <div class="lg-tools"><input type="search" class="input" data-search placeholder="Search number, name, account…" value="${esc(search)}">${ctx.canAdd ? '<button class="btn btn-primary btn-sm" data-newjv>+ Journal entry</button>' : ''}<button class="btn btn-soft btn-sm" data-xls>Excel</button></div></div>
                <div class="dt-scroll"><table class="table lg-table"><thead><tr><th style="width:96px">Date</th><th style="width:120px">No.</th><th>Account / description</th><th class="num">Debit · مدين</th><th class="num">Credit · دائن</th><th class="col-actions"></th></tr></thead>
                <tbody>${rows || '<tr><td colspan="6" class="empty-row">No transactions in this period.</td></tr>'}</tbody>
                ${list.length ? `<tfoot><tr class="lg-tot"><td colspan="3">Total${list.length > shown.length ? ` (all ${list.length} transactions)` : ''} ${Math.abs(tDr - tCr) < 0.001 ? '<span class="ok">✓ debits = credits</span>' : ''}</td><td class="num lg-dr">${amt(tDr)}</td><td class="num lg-cr">${amt(tCr)}</td><td></td></tr></tfoot>` : ''}</table></div>
                ${list.length > shown.length ? `<div class="lg-more"><button class="btn btn-soft btn-sm" data-more>Show ${Math.min(300, list.length - shown.length)} more</button> <span class="muted small">${shown.length} of ${list.length} shown</span></div>` : ''}</div>`;
            excel = () => xlsx(`Journal ${periodText(ctx)}`, [['Date', 'No.', 'Type', 'Description', 'Account code', 'Account', 'Debit', 'Credit', 'Memo', 'Project'],
                ...list.flatMap(t => t.lines.map(l => { const a = byKey.get(l.acc); return [t.date, t.ref, t.kind, t.desc, a ? a.code : '', label(l.acc), l.dr || '', l.cr || '', l.memo, t.noProject ? '' : ctx.projName(ctx.projOf(t))]; }))]);
            ctx._lgShown = shown;
        }

        if (view === 'gl') {
            const used = new Set(tx.flatMap(t => t.lines.map(l => l.acc)));
            const pick = A.filter(a => used.has(a.key) || (!a.hideZero && !a.chart) || (a.chart && !a.leaf && [...ctx.catIds(a.key)].some(k => used.has(k))));
            if (!accKey || !pick.some(a => a.key === accKey)) accKey = (pick.find(a => a.source) || pick[0] || {}).key || '';
            const acc = byKey.get(accKey) || { key: accKey, type: 'asset', name: label(accKey) };
            const keys = acc.chart && !acc.leaf ? ctx.catIds(accKey) : new Set([accKey]);
            const pl = acc.type === 'revenue' || acc.type === 'expense';
            const startOpen = pl ? `${from.slice(0, 4)}-01-01` : '';
            let open0 = 0; const rows = [];
            tx.forEach(t => t.lines.forEach(l => {
                if (!keys.has(l.acc)) return;
                if (t.date < from) { if (!pl || t.date >= startOpen) open0 += l.dr - l.cr; return; }
                if (t.date <= to) rows.push({ t, l });
            }));
            let run = r3(open0);
            const tr = rows.map(({ t, l }, i) => { run = r3(run + l.dr - l.cr); return `<tr data-glopen="${i}"><td>${esc(t.date)}</td><td><b>${esc(t.ref)}</b></td><td>${esc(t.desc)}${keys.size > 1 ? ` <span class="muted small">· ${esc(label(l.acc))}</span>` : ''}${l.memo ? ` <span class="muted small">· ${esc(l.memo)}</span>` : ''}</td><td class="num lg-dr">${l.dr ? amt(l.dr) : ''}</td><td class="num lg-cr">${l.cr ? amt(l.cr) : ''}</td><td class="num"><b>${dc(run)}</b></td></tr>`; }).join('');
            const pDr = sum(rows.map(x => x.l.dr)), pCr = sum(rows.map(x => x.l.cr));
            const grp = LEDGER_TYPES.map(([t, en, ar]) => { const xs = pick.filter(a => a.type === t); return xs.length ? `<optgroup label="${en} · ${ar}">${xs.map(a => `<option value="${esc(a.key)}" ${a.key === accKey ? 'selected' : ''}>${'\u00a0\u00a0'.repeat(a.depth || 0)}${esc(a.code ? a.code + ' · ' : '')}${esc(a.name)}${a.chart && !a.leaf ? ' (all)' : ''}</option>`).join('')}</optgroup>` : ''; }).join('');
            inner = `<div class="card"><div class="card-head"><div><h3>General ledger · دفتر الأستاذ — ${esc(label(accKey))}</h3><p class="muted small">${scope} · every debit and credit on this account, with the running balance${pl ? ` (revenue and expenses start again on 1 January)` : ''}</p></div>
                    <div class="lg-tools"><select data-acc class="lg-accsel">${grp}</select><button class="btn btn-soft btn-sm" data-xls>Excel</button></div></div>
                <div class="dt-scroll"><table class="table lg-table" id="lg-xtable"><thead><tr><th style="width:96px">Date</th><th style="width:120px">No.</th><th>Description</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
                <tbody><tr class="lg-open"><td>${esc(from)}</td><td></td><td>Opening balance</td><td></td><td></td><td class="num"><b>${dc(r3(open0))}</b></td></tr>${tr || '<tr><td colspan="6" class="empty-row">No movements on this account in this period.</td></tr>'}</tbody>
                <tfoot><tr class="lg-tot"><td colspan="3">Totals · closing balance on ${esc(to)}</td><td class="num lg-dr">${amt(pDr)}</td><td class="num lg-cr">${amt(pCr)}</td><td class="num">${dc(r3(open0 + pDr - pCr))}</td></tr></tfoot></table></div></div>`;
            ctx._lgGl = rows;
            excel = () => xlsxTable(`Ledger ${label(accKey)}`.slice(0, 31));
        }

        if (view === 'tb' || view === 'bs') {
            const tb = trialBalance(tx, A, to), net = tb.net;
            const yr = to.slice(0, 4);
            const known = new Set(A.map(a => a.key));
            const extra = [...net.keys()].filter(k => !known.has(k) && Math.abs(net.get(k)) > 0.0005);
            if (view === 'tb') {
                let tDr = 0, tCr = 0;
                const line = (key, code, name) => { const v = net.get(key) || 0; if (Math.abs(v) < 0.0005) return ''; if (v > 0) tDr += v; else tCr -= v; return `<tr data-gl="${esc(key)}" class="lg-click"><td class="muted">${esc(code)}</td><td>${esc(name)}</td><td class="num lg-dr">${v > 0 ? amt(v) : ''}</td><td class="num lg-cr">${v < 0 ? amt(-v) : ''}</td></tr>`; };
                const body2 = LEDGER_TYPES.map(([t, en, ar]) => {
                    const rs = A.filter(a => a.type === t).map(a => line(a.key, a.code, a.name)).join('') + (t === 'expense' ? extra.filter(k => tb.isPL(k)).map(k => line(k, '', label(k))).join('') : t === 'asset' ? extra.filter(k => !tb.isPL(k)).map(k => line(k, '', label(k))).join('') : '');
                    return rs ? `<tr class="lg-grp"><td colspan="4">${en} · ${ar}</td></tr>${rs}` : '';
                }).join('');
                const ok = Math.abs(tDr - tCr) < 0.001;
                inner = `<div class="card lg-full"><div class="card-head"><div><h3>Trial balance · ميزان المراجعة</h3><p class="muted small">On ${esc(to)}${ctx.projectId ? ` · ${esc(ctx.projName(ctx.projectId))}` : ''}${ctx.ccId ? ` · ${esc(ctx.ccName(ctx.ccId))}` : ''} · revenue and expenses from 1 January ${esc(yr)}, earlier years in Retained earnings · click an account to open its ledger</p></div><button class="btn btn-soft btn-sm" data-xls>Excel</button></div>
                    <div class="dt-scroll"><table class="table lg-table" id="lg-xtable"><thead><tr><th style="width:80px">Code</th><th>Account</th><th class="num">Debit · مدين</th><th class="num">Credit · دائن</th></tr></thead>
                    <tbody>${body2 || '<tr><td colspan="4" class="empty-row">Nothing recorded yet.</td></tr>'}</tbody>
                    <tfoot><tr class="lg-tot"><td colspan="2">Total ${ok ? '<span class="ok">✓ balanced</span>' : `<span class="req">✕ out by ${amt(tDr - tCr)}</span>`}</td><td class="num lg-dr">${amt(tDr)}</td><td class="num lg-cr">${amt(tCr)}</td></tr></tfoot></table></div></div>`;
                excel = () => xlsxTable(`Trial balance ${to}`);
            } else {
                const val = (k) => net.get(k) || 0;
                const row = (key, name, v, ind = true) => Math.abs(v) < 0.0005 ? '' : `<tr data-gl="${esc(key)}" class="lg-click"><td class="${ind ? 'lg-ind' : ''}">${esc(name)}</td><td class="num">${amt(v)}</td></tr>`;
                const sec = (title, items) => { const tot = sum(items.map(x => x[2])); return { html: items.map(x => row(x[0], x[1], x[2])).join(''), tot, title }; };
                const of = (pred) => A.filter(pred).map(a => [a.key, `${a.code ? a.code + ' · ' : ''}${a.name}`, val(a.key)]);
                const cashS = sec('Cash, banks & wallets', of(a => a.group === 'Cash, banks & wallets'));
                const recS = sec('Receivables', of(a => a.group === 'Receivables'));
                const faS = sec('Fixed assets', of(a => a.group === 'Fixed assets'));
                const othS = sec('Other assets', [...of(a => a.group === 'Other assets'), ...extra.filter(k => !tb.isPL(k)).map(k => [k, label(k), val(k)])]);
                const liS = sec('Liabilities', of(a => a.type === 'liability').map(x => [x[0], x[1], -x[2]]));
                const profit = -sum([...net.entries()].filter(([k]) => tb.isPL(k)).map(([, v]) => v));
                const eqS = sec('Equity', of(a => a.type === 'equity').map(x => [x[0], x[1], -x[2]]));
                const totA = cashS.tot + recS.tot + faS.tot + othS.tot, totLE = liS.tot + eqS.tot + profit;
                const block = (s) => s.html ? `<tr class="lg-sub"><td>${esc(s.title)}</td><td class="num">${amt(s.tot)}</td></tr>${s.html}` : '';
                const ok = Math.abs(totA - totLE) < 0.001;
                inner = `<div class="card lg-bs lg-full"><div class="card-head"><div><h3>Balance sheet · الميزانية العمومية</h3><p class="muted small">On ${esc(to)}${ctx.projectId ? ` · ${esc(ctx.projName(ctx.projectId))}` : ''}${ctx.ccId ? ` · ${esc(ctx.ccName(ctx.ccId))}` : ''} · what the company owns and owes · ${esc(ctx.CFG.baseCurrency)}</p></div><button class="btn btn-soft btn-sm" data-xls>Excel</button></div>
                    <div class="dt-scroll"><table class="table lg-table" id="lg-xtable"><tbody>
                    <tr class="lg-grp"><td>Assets · الأصول</td><td></td></tr>${block(cashS)}${block(recS)}${block(faS)}${block(othS)}
                    <tr class="lg-tot"><td>Total assets</td><td class="num">${amt(totA)}</td></tr>
                    <tr class="lg-grp"><td>Liabilities · الخصوم</td><td></td></tr>${liS.html || '<tr><td class="lg-ind muted">None</td><td></td></tr>'}
                    <tr class="lg-sub"><td>Total liabilities</td><td class="num">${amt(liS.tot)}</td></tr>
                    <tr class="lg-grp"><td>Equity · حقوق الملكية</td><td></td></tr>${eqS.html}
                    <tr><td class="lg-ind">Profit for ${esc(yr)} to date (revenue − expenses)</td><td class="num">${amt(profit)}</td></tr>
                    <tr class="lg-sub"><td>Total equity</td><td class="num">${amt(eqS.tot + profit)}</td></tr>
                    <tr class="lg-tot"><td>Total liabilities & equity ${ok ? '<span class="ok">✓ balanced</span>' : `<span class="req">✕ out by ${amt(totA - totLE)}</span>`}</td><td class="num">${amt(totLE)}</td></tr>
                    </tbody></table></div></div>`;
                excel = () => xlsxTable(`Balance sheet ${to}`);
            }
        }

        body.innerHTML = `${periodBar(ctx, { cat: view === 'journal' ? undefined : null })}
            <div class="lg-views">${VIEWS.map(([k, en, ar]) => `<button class="bg-chip ${k === view ? 'on' : ''}" data-view="${k}">${en} <span class="muted">· ${ar}</span></button>`).join('')}</div>
            ${view === 'journal' ? '<div class="notice notice-info small lg-note"><b>Built automatically</b> from expenses, income, payments, transfers, fixed assets and monthly depreciation (accrual: unpaid expenses are payables, income not received is receivable). Nothing is typed twice. Add a <b>journal entry</b> only for things that are none of these — partner capital, loans, withdrawals, corrections.</div>' : ''}
            ${noPrjNote}${inner}`;
        wirePeriod(ctx, body, () => { limit = 300; draw(); });
        body.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => { view = b.dataset.view; limit = 300; draw(); }));
        const q = (s) => body.querySelector(s);
        const sr = q('[data-search]'); if (sr) { sr.addEventListener('input', () => { search = sr.value; clearTimeout(sr._t); sr._t = setTimeout(() => { const pos = sr.selectionStart; draw(); const n = body.querySelector('[data-search]'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }, 250); }); }
        const mo = q('[data-more]'); if (mo) mo.addEventListener('click', () => { limit += 300; draw(); });
        const nj = q('[data-newjv]'); if (nj) nj.addEventListener('click', () => editJournal(null));
        const ac = q('[data-acc]'); if (ac) ac.addEventListener('change', () => { accKey = ac.value; draw(); });
        const xl = q('[data-xls]'); if (xl && excel) xl.addEventListener('click', excel);
        body.querySelectorAll('[data-deljv]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); delJournal(b.dataset.deljv); }));
        body.querySelectorAll('[data-open]').forEach(tr => tr.addEventListener('click', () => { const t = (ctx._lgShown || [])[Number(tr.dataset.open)]; if (t) open(t); }));
        body.querySelectorAll('[data-glopen]').forEach(tr => tr.addEventListener('click', () => { const x = (ctx._lgGl || [])[Number(tr.dataset.glopen)]; if (x) open(x.t); }));
        body.querySelectorAll('[data-gl]').forEach(tr => tr.addEventListener('click', () => { accKey = tr.dataset.gl; view = 'gl'; draw(); }));
    }

    function xlsx(name, aoa) {
        const ws = XLSX.utils.aoa_to_sheet(aoa), wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
        XLSX.writeFile(wb, `Budget_${name.replace(/[^\w\u0600-\u06FF -]+/g, '_')}.xlsx`);
    }
    function xlsxTable(name) {
        const t = body.querySelector('#lg-xtable'); if (!t) return;
        const wb = XLSX.utils.table_to_book(t, { sheet: name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), raw: false });
        XLSX.writeFile(wb, `Budget_${name.replace(/[^\w\u0600-\u06FF -]+/g, '_')}.xlsx`);
    }

    // ---------- Manual journal entries ----------
    function editJournal(j) {
        const isNew = !j;
        const lock = !!(j && ctx.isClosed(j.date));
        const ro = lock || (isNew ? !ctx.canAdd : !ctx.canEdit);
        const lines0 = j ? (Array.isArray(j.lines) ? j.lines : Object.values(j.lines || {})).filter(Boolean) : [{}, {}];
        const keep = new Set(lines0.map(l => l.acc));
        const A = ledgerAccounts(ctx.D, ctx.tools).filter(a => keep.has(a.key) || (a.key !== 'L:re' && a.key !== 'L:nosrc' && !(a.chart && !a.leaf) && a.active !== false));
        const accOpts = (cur) => `<option value="">— Account —</option>` + LEDGER_TYPES.map(([t, en, ar]) => { const xs = A.filter(a => a.type === t); return xs.length ? `<optgroup label="${en} · ${ar}">${xs.map(a => `<option value="${esc(a.key)}" ${a.key === cur ? 'selected' : ''}>${esc(a.code ? a.code + ' · ' : '')}${esc(a.name)}</option>`).join('')}</optgroup>` : ''; }).join('');
        const fields = [
            { key: 'date', label: 'Date', type: 'date', required: true, span: 1 },
            { key: 'projectId', label: 'Project', type: 'select', placeholder: '— No project (whole company) —', options: ctx.projOptions(j && j.projectId), span: 1 },
            { key: 'costCentreId', label: 'Cost centre', type: 'select', placeholder: '— None —', options: ctx.ccOptions(j && j.costCentreId), span: 1 },
            { key: 'description', label: 'Description', required: true, placeholder: "e.g. Partner capital paid into Arab Bank, loan instalment, correction of …", span: 3 }
        ];
        const lineRow = (l = {}) => `<tr><td><select data-l="acc" ${ro ? 'disabled' : ''}>${accOpts(l.acc)}</select></td>
            <td><input data-l="dr" class="num" inputmode="decimal" value="${l.dr ? r3(l.dr) : ''}" ${ro ? 'disabled' : ''}></td><td><input data-l="cr" class="num" inputmode="decimal" value="${l.cr ? r3(l.cr) : ''}" ${ro ? 'disabled' : ''}></td>
            <td><input data-l="memo" value="${esc(l.memo || '')}" ${ro ? 'disabled' : ''}></td><td>${ro ? '' : '<button type="button" class="icon-btn danger" data-rm title="Remove line">✕</button>'}</td></tr>`;
        const m = modal({
            title: isNew ? 'New journal entry · قيد يومية' : `Journal entry ${j.number || ''}`, size: 'lg',
            body: `<form novalidate class="lg-jv">${lock ? `<div class="notice">${esc(ctx.closedMsg())}</div>` : ''}${formHtml(fields, j ? { ...j } : { date: ctx.today, projectId: ctx.projectId || '' })}
                <table class="table lg-jvt"><thead><tr><th>Account</th><th class="num" style="width:130px">Debit · مدين</th><th class="num" style="width:130px">Credit · دائن</th><th>Memo</th><th style="width:36px"></th></tr></thead>
                <tbody>${lines0.map(lineRow).join('')}</tbody>
                <tfoot><tr><td>${ro ? '' : '<button type="button" class="btn btn-link btn-sm" data-addline>+ Add line</button>'}</td><td class="num"><b data-tdr></b></td><td class="num"><b data-tcr></b></td><td colspan="2" data-diff class="small"></td></tr></tfoot></table>
                <p class="muted small">Amounts in ${esc(ctx.CFG.baseCurrency)}. Each line is either a debit or a credit; total debits must equal total credits.</p>
                <div class="form-error" hidden></div></form>`,
            footer: `${!isNew && ctx.canDel && !lock ? '<button class="btn btn-ghost danger" data-del style="margin-right:auto">Delete</button>' : ''}<button class="btn btn-ghost" data-close>${ro ? 'Close' : 'Cancel'}</button>${ro ? '' : '<button class="btn btn-primary" data-save>Save entry</button>'}`
        });
        const form = m.q('form'), tb = m.q('.lg-jvt tbody'), err = m.q('.form-error');
        if (ro) form.querySelectorAll('input, select, textarea').forEach(x => { x.disabled = true; });
        const readLines = () => [...tb.querySelectorAll('tr')].map(tr => ({ acc: tr.querySelector('[data-l=acc]').value, dr: r3(num(tr.querySelector('[data-l=dr]').value)), cr: r3(num(tr.querySelector('[data-l=cr]').value)), memo: tr.querySelector('[data-l=memo]').value.trim() }));
        const totals = () => {
            const ls = readLines(), d = r3(sum(ls.map(l => l.dr))), c = r3(sum(ls.map(l => l.cr)));
            m.q('[data-tdr]').textContent = amt(d); m.q('[data-tcr]').textContent = amt(c);
            m.q('[data-diff]').innerHTML = Math.abs(d - c) < 0.0005 ? (d ? '<span class="ok">✓ balanced</span>' : '') : `<span class="req">Difference ${amt(d - c)}</span>`;
        };
        tb.addEventListener('input', totals);
        tb.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b && tb.rows.length > 2) { b.closest('tr').remove(); totals(); } });
        const add = m.q('[data-addline]'); if (add) add.addEventListener('click', () => { tb.insertAdjacentHTML('beforeend', lineRow()); totals(); });
        totals();
        const del = m.q('[data-del]'); if (del) del.addEventListener('click', async () => { m.close(); await delJournal(j.id); });
        const save = m.q('[data-save]');
        if (save) save.addEventListener('click', async () => {
            const d = readForm(form, fields), e1 = validateRequired(fields, d);
            const showErr = (t) => { err.textContent = t; err.hidden = !t; };
            if (e1) return showErr(e1);
            if (ctx.isClosed(d.date)) return showErr(ctx.closedMsg());
            const ls = readLines().filter(l => l.acc || l.dr || l.cr || l.memo);
            if (ls.some(l => !l.acc)) return showErr('Choose the account on every line (or remove the empty line).');
            if (ls.some(l => l.dr < 0 || l.cr < 0)) return showErr('Amounts cannot be negative — use the other column instead.');
            if (ls.some(l => (l.dr > 0) === (l.cr > 0))) return showErr('Each line needs either a debit or a credit (not both, not neither).');
            if (ls.length < 2) return showErr('A journal entry needs at least two lines.');
            const tD = r3(sum(ls.map(l => l.dr))), tC = r3(sum(ls.map(l => l.cr)));
            if (Math.abs(tD - tC) > 0.0005) return showErr(`Debits (${amt(tD)}) and credits (${amt(tC)}) must be equal.`);
            save.disabled = true; save.textContent = 'Saving…';
            try {
                const id = j ? j.id : ctx.newKey('journals');
                const number = j && j.number ? j.number : await ctx.nextNumber('journal', d.date);
                const out = { ...(j || {}), number, date: d.date, description: d.description, projectId: d.projectId || '', costCentreId: d.costCentreId || '',
                    lines: Object.fromEntries(ls.map((l, i) => [`l${i}`, { acc: l.acc, dr: l.dr || 0, cr: l.cr || 0, memo: l.memo }])), total: tD, ...ctx.stamp(!j) };
                delete out.id;
                await ctx.save(`journals/${id}`, out, j ? 'Update' : 'Create', `${j ? 'Updated' : 'Added'} journal entry ${number}: ${d.description} (${amt(tD)} ${ctx.CFG.baseCurrency})`, number);
                toast(`Journal entry ${number} saved.`); m.close();
            } catch (ex) { console.error(ex); showErr('Could not save: ' + (ex.message || ex)); save.disabled = false; save.textContent = 'Save entry'; }
        });
    }
    async function delJournal(id) {
        const j = ctx.D.journals.find(x => x.id === id); if (!j) return;
        if (ctx.isClosed(j.date)) return toast(ctx.closedMsg(), 'warn', 6000);
        if (!await confirmBox(`Delete journal entry ${j.number || ''} "${j.description || ''}" (${amt(j.total)} ${ctx.CFG.baseCurrency})?`)) return;
        await ctx.save(`journals/${id}`, null, 'Delete', `Deleted journal entry ${j.number || ''}: ${j.description || ''}`, j.number || 'Journal entry');
        toast('Journal entry deleted.');
    }

    draw();
    return { update: draw };
}
