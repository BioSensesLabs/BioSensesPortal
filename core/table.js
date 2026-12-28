// Reusable data table: search, per-column filters, sorting, paging, selection, Excel/CSV export.
import { esc, byText, debounce, downloadBlob, safeFileName, todayStr } from './util.js';

const typeCompare = (type) => (a, b) => {
    const ea = a === null || a === undefined || a === '', eb = b === null || b === undefined || b === '';
    if (ea && eb) return 0; if (ea) return 1; if (eb) return -1; // empties last
    if (type === 'number' || type === 'money') return Number(a) - Number(b);
    return byText(a, b);
};

export class DataTable {
    constructor(el, opts) {
        this.el = el;
        this.o = Object.assign({ pageSize: 50, emptyText: 'No records yet.', exportName: 'export', selectable: false, bulkActions: [] }, opts);
        this.rows = [];
        this.state = { q: '', filters: {}, sort: this.o.initialSort || null, page: 0, pageSize: this.o.pageSize, selected: new Set(), grouped: false, collapsed: new Set() };
        // Optional grouping (groupBy: { key(row), title(key, rows), sortText(key, rows), summary(rows), summaryCol, label, defaultOn })
        if (this.o.groupBy) {
            let saved = null; try { saved = localStorage.getItem('dt_group_' + this.o.exportName); } catch (e) { }
            this.state.grouped = saved === null ? this.o.groupBy.defaultOn !== false : saved === '1';
        }
        this.renderShell();
    }

    get cols() { return this.o.columns.filter(c => !c.exportOnly && !c.hidden); }
    val(c, row) { return c.value ? c.value(row) : row[c.key]; }

    renderShell() {
        const filterCols = this.o.columns.filter(c => c.filter);
        this.el.innerHTML = `
            <div class="dt">
                <div class="dt-toolbar">
                    <div class="dt-left">
                        <input type="search" class="dt-search" placeholder="${esc(this.o.searchPlaceholder || 'Search…')}">
                        ${filterCols.map(c => c.filter === 'range'
                            ? `<span class="dt-range" data-range="${c.key}"><span class="muted small">${esc(c.label)}</span><input type="date" data-from><span class="muted">–</span><input type="date" data-to></span>`
                            : `<select class="dt-filter" data-filter="${c.key}"><option value="">${esc(c.filterLabel || 'All ' + c.label)}</option></select>`).join('')}
                        ${this.o.extraFilterHtml || ''}
                        <button class="btn btn-link dt-clear" hidden>Clear filters</button>
                    </div>
                    <div class="dt-right">
                        ${this.o.groupBy ? `<button class="btn btn-ghost btn-sm dt-groupbtn" data-group-toggle></button><button class="btn btn-link btn-sm" data-group-all hidden></button>` : ''}
                        ${this.o.toolbarHtml || ''}
                        ${this.o.noExport ? '' : `<div class="menu">
                            <button class="btn btn-ghost btn-sm" data-menu>⬇ Export</button>
                            <div class="menu-list" hidden>
                                <button data-export="xlsx">Excel (.xlsx)</button>
                                <button data-export="csv">CSV</button>
                            </div>
                        </div>`}
                    </div>
                </div>
                <div class="dt-bulk" hidden><span class="dt-bulk-count"></span>${this.o.bulkActions.map(b => `<button class="btn btn-sm btn-${b.tone || 'ghost'}" data-bulk="${b.key}">${esc(b.label)}</button>`).join('')}<button class="btn btn-link btn-sm" data-bulk-clear>Clear selection</button></div>
                <div class="dt-scroll"><table class="table"><thead></thead><tbody></tbody>${this.o.columns.some(c => c.sum) ? '<tfoot></tfoot>' : ''}</table></div>
                <div class="dt-foot">
                    <span class="dt-count muted small"></span>
                    <div class="dt-pager">
                        <select class="dt-size">${[25, 50, 100, 250, 0].map(n => `<option value="${n}" ${n === this.state.pageSize ? 'selected' : ''}>${n ? n + ' / page' : 'All'}</option>`).join('')}</select>
                        <button class="btn btn-ghost btn-sm" data-page="-1">‹ Prev</button>
                        <span class="dt-page muted small"></span>
                        <button class="btn btn-ghost btn-sm" data-page="1">Next ›</button>
                    </div>
                </div>
            </div>`;
        const q = (s) => this.el.querySelector(s);
        q('.dt-search').addEventListener('input', debounce(e => { this.state.q = e.target.value.trim().toLowerCase(); this.state.page = 0; this.renderBody(); }, 150));
        this.el.querySelectorAll('.dt-filter').forEach(s => s.addEventListener('change', () => { this.state.filters[s.dataset.filter] = s.value; this.state.page = 0; this.renderBody(); }));
        this.el.querySelectorAll('.dt-range').forEach(rg => rg.addEventListener('change', () => {
            this.state.filters[rg.dataset.range] = { from: rg.querySelector('[data-from]').value, to: rg.querySelector('[data-to]').value };
            this.state.page = 0; this.renderBody();
        }));
        q('.dt-clear').addEventListener('click', () => this.clearFilters());
        q('.dt-size').addEventListener('change', e => { this.state.pageSize = Number(e.target.value); this.state.page = 0; this.renderBody(); });
        this.el.querySelectorAll('[data-page]').forEach(b => b.addEventListener('click', () => { this.state.page += Number(b.dataset.page); this.renderBody(); }));
        const menuBtn = q('[data-menu]');
        if (menuBtn) {
            const list = q('.menu-list');
            menuBtn.addEventListener('click', e => { e.stopPropagation(); list.hidden = !list.hidden; });
            document.addEventListener('click', () => { list.hidden = true; });
            this.el.querySelectorAll('[data-export]').forEach(b => b.addEventListener('click', () => this.export(b.dataset.export)));
        }
        this.el.querySelectorAll('[data-bulk]').forEach(b => b.addEventListener('click', () => {
            const rows = this.rows.filter(r => this.state.selected.has(r.id));
            this.o.onBulk && this.o.onBulk(b.dataset.bulk, rows, this);
        }));
        const bc = q('[data-bulk-clear]'); if (bc) bc.addEventListener('click', () => { this.state.selected.clear(); this.renderBody(); });
        q('thead').addEventListener('click', e => {
            const th = e.target.closest('th[data-sort]');
            if (th) {
                const k = th.dataset.sort;
                const s = this.state.sort;
                this.state.sort = !s || s.key !== k ? { key: k, dir: 'asc' } : (s.dir === 'asc' ? { key: k, dir: 'desc' } : null);
                this.renderBody();
            }
            if (e.target.matches('[data-select-all]')) {
                const vis = this.pageRows();
                if (e.target.checked) vis.forEach(r => this.state.selected.add(r.id)); else vis.forEach(r => this.state.selected.delete(r.id));
                this.renderBody();
            }
        });
        const gt = q('[data-group-toggle]');
        if (gt) gt.addEventListener('click', () => { this.state.grouped = !this.state.grouped; this.state.page = 0; try { localStorage.setItem('dt_group_' + this.o.exportName, this.state.grouped ? '1' : '0'); } catch (e) { } this.renderBody(); });
        const ga = q('[data-group-all]');
        if (ga) ga.addEventListener('click', () => {
            const keys = this._groupKeys || [];
            if (keys.every(k => this.state.collapsed.has(k))) this.state.collapsed.clear(); else keys.forEach(k => this.state.collapsed.add(k));
            this.renderBody();
        });
        q('tbody').addEventListener('click', e => {
            const gr = e.target.closest('tr[data-group]');
            if (gr) {
                const k = gr.dataset.group, rows = (this._groups && this._groups.get(k)) || [];
                if (e.target.matches('[data-select-group]')) { rows.forEach(r => e.target.checked ? this.state.selected.add(r.id) : this.state.selected.delete(r.id)); this.renderBody(); return; }
                if (this.state.collapsed.has(k)) this.state.collapsed.delete(k); else this.state.collapsed.add(k);
                this.renderBody(); return;
            }
            const tr = e.target.closest('tr[data-id]');
            if (!tr) return;
            const row = this.rowById.get(tr.dataset.id);
            if (e.target.matches('[data-select]')) {
                if (e.target.checked) this.state.selected.add(row.id); else this.state.selected.delete(row.id);
                this.updateBulk();
                return;
            }
            const act = e.target.closest('[data-act]');
            if (act) { e.stopPropagation(); this.o.onAction && this.o.onAction(act.dataset.act, row, act); return; }
            if (e.target.closest('a, button, input, select, label')) return;
            this.o.onRowClick && this.o.onRowClick(row);
        });
        if (this.o.onToolbar) this.el.querySelector('.dt-right').addEventListener('click', e => {
            const b = e.target.closest('[data-tool]'); if (b) this.o.onToolbar(b.dataset.tool, b);
        });
    }

    clearFilters() {
        this.state.q = ''; this.state.filters = {}; this.state.page = 0;
        this.el.querySelector('.dt-search').value = '';
        this.el.querySelectorAll('.dt-filter').forEach(s => { s.value = ''; });
        this.el.querySelectorAll('.dt-range input').forEach(i => { i.value = ''; });
        this.renderBody();
    }

    setColumns(columns) { this.o.columns = columns; this.renderShell(); this.setRows(this.rows); }

    setRows(rows) {
        this.rows = rows || [];
        this.rowById = new Map(this.rows.map(r => [String(r.id), r]));
        // keep selection to rows that still exist
        [...this.state.selected].forEach(id => { if (!this.rowById.has(String(id))) this.state.selected.delete(id); });
        // refresh filter options, keeping the current choice
        this.el.querySelectorAll('.dt-filter').forEach(sel => {
            const c = this.o.columns.find(x => x.key === sel.dataset.filter);
            const vals = c.filterOptions ? c.filterOptions() : [...new Set(this.rows.map(r => { const v = c.filterValue ? c.filterValue(r) : this.val(c, r); return v === null || v === undefined ? '' : String(v); }).flat().filter(Boolean))].sort(byText);
            const cur = sel.value;
            sel.innerHTML = `<option value="">${esc(c.filterLabel || 'All ' + c.label)}</option>` + vals.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
            if (vals.includes(cur)) sel.value = cur; else if (cur) { this.state.filters[c.key] = ''; }
        });
        this.renderBody();
    }

    filtered() {
        const { q, filters, sort } = this.state;
        let rows = this.rows;
        const activeFilters = Object.entries(filters).filter(([, v]) => v && (typeof v === 'string' || v.from || v.to));
        if (activeFilters.length) rows = rows.filter(r => activeFilters.every(([k, v]) => {
            const c = this.o.columns.find(x => x.key === k);
            if (!c) return true;
            const raw = c.filterValue ? c.filterValue(r) : this.val(c, r);
            if (typeof v === 'object') {
                const d = String(raw || '');
                if (!d) return false;
                return (!v.from || d >= v.from) && (!v.to || d <= v.to);
            }
            return Array.isArray(raw) ? raw.map(String).includes(v) : String(raw ?? '') === v;
        }));
        if (this.o.extraFilter) rows = rows.filter(this.o.extraFilter);
        if (q) {
            const searchCols = this.o.columns.filter(c => c.search !== false);
            rows = rows.filter(r => searchCols.some(c => String(c.searchValue ? c.searchValue(r) : this.val(c, r) ?? '').toLowerCase().includes(q)));
        }
        if (sort) {
            const c = this.o.columns.find(x => x.key === sort.key);
            if (c) {
                const cmp = typeCompare(c.type);
                rows = [...rows].sort((a, b) => cmp(this.val(c, a), this.val(c, b)) * (sort.dir === 'asc' ? 1 : -1));
            }
        } else if (this.o.defaultOrder) rows = [...rows].sort(this.o.defaultOrder);
        const anyFilter = !!(q || activeFilters.length);
        const clr = this.el.querySelector('.dt-clear'); if (clr) clr.hidden = !anyFilter;
        return rows;
    }

    get isGrouped() { return !!(this.o.groupBy && this.state.grouped); }

    pageRows() {
        const rows = this._filtered || this.filtered();
        if (this.isGrouped) return rows.filter(r => !this.state.collapsed.has(String(this.o.groupBy.key(r))));
        const { page, pageSize } = this.state;
        return pageSize ? rows.slice(page * pageSize, page * pageSize + pageSize) : rows;
    }

    renderBody() {
        const rows = this._filtered = this.filtered();
        const { pageSize } = this.state;
        const pages = pageSize ? Math.max(1, Math.ceil(rows.length / pageSize)) : 1;
        this.state.page = Math.min(Math.max(0, this.state.page), pages - 1);
        const view = this.pageRows();
        const cols = this.cols;
        const sel = this.o.selectable;
        const sort = this.state.sort;
        const allSel = view.length && view.every(r => this.state.selected.has(r.id));
        this.el.querySelector('thead').innerHTML = `<tr>
            ${sel ? `<th class="col-check"><input type="checkbox" data-select-all ${allSel ? 'checked' : ''}></th>` : ''}
            ${cols.map(c => `<th ${c.sortable === false ? '' : `data-sort="${c.key}"`} class="${c.type === 'number' || c.type === 'money' ? 'num' : ''} ${c.thClass || ''}" ${c.width ? `style="width:${c.width}"` : ''}>
                ${esc(c.label)}${c.sortable === false ? '' : `<span class="sort">${sort && sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>`}</th>`).join('')}
            ${this.o.rowActions ? '<th class="col-actions">Actions</th>' : ''}
        </tr>`;
        const colspan = cols.length + (sel ? 1 : 0) + (this.o.rowActions ? 1 : 0);
        const rowHtml = (r) => `
            <tr data-id="${esc(r.id)}" class="${this.o.onRowClick ? 'clickable' : ''} ${this.o.rowClass ? this.o.rowClass(r) : ''}${this.isGrouped ? ' dt-in-grp' : ''}">
                ${sel ? `<td class="col-check"><input type="checkbox" data-select ${this.state.selected.has(r.id) ? 'checked' : ''}></td>` : ''}
                ${cols.map(c => `<td class="${c.type === 'number' || c.type === 'money' ? 'num' : ''} ${c.tdClass || ''}">${c.render ? c.render(r) : esc(this.val(c, r) ?? '')}</td>`).join('')}
                ${this.o.rowActions ? `<td class="col-actions">${this.o.rowActions(r)}</td>` : ''}
            </tr>`;
        const sumOf = (c, rs) => { const s = rs.reduce((a, r) => a + (Number(this.val(c, r)) || 0), 0); return c.sumRender ? c.sumRender(s) : esc(s.toLocaleString('en-US', { maximumFractionDigits: 3 })); };
        let html;
        if (!rows.length) html = `<tr><td colspan="${colspan}" class="empty-row">${esc(this.rows.length ? 'No records match your search or filters.' : this.o.emptyText)}</td></tr>`;
        else if (this.isGrouped) {
            // one header per group (with its totals), then its records in the current sort order
            const gb = this.o.groupBy, groups = new Map();
            rows.forEach(r => { const k = String(gb.key(r)); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
            const st = (k) => String(gb.sortText ? gb.sortText(k, groups.get(k)) : k);
            const keys = [...groups.keys()].sort((a, b) => st(a).localeCompare(st(b)));
            this._groups = groups; this._groupKeys = keys;
            html = keys.map(k => {
                const rs = groups.get(k), closed = this.state.collapsed.has(k), allIn = rs.every(r => this.state.selected.has(r.id));
                const head = `<tr class="dt-grp${closed ? ' dt-grp-closed' : ''}" data-group="${esc(k)}" title="${closed ? 'Show' : 'Hide'} the records">
                    ${sel ? `<td class="col-check"><input type="checkbox" data-select-group ${allIn ? 'checked' : ''} title="Select all of this group"></td>` : ''}
                    ${cols.map((c, i) => i === 0 ? `<td class="dt-grp-title"><span class="dt-caret">${closed ? '▸' : '▾'}</span>${gb.title(k, rs)} <span class="dt-grp-n">${rs.length}</span></td>`
                        : c.sum ? `<td class="num"><b>${sumOf(c, rs)}</b></td>`
                        : c.key === gb.summaryCol && gb.summary ? `<td class="dt-grp-sum">${gb.summary(rs)}</td>` : '<td></td>').join('')}
                    ${this.o.rowActions ? '<td></td>' : ''}</tr>`;
                return head + (closed ? '' : rs.map(rowHtml).join(''));
            }).join('');
        } else html = view.map(rowHtml).join('');
        this.el.querySelector('tbody').innerHTML = html;
        const gbtn = this.el.querySelector('[data-group-toggle]');
        if (gbtn) {
            gbtn.textContent = this.isGrouped ? `☰ Show as one list` : `▤ ${this.o.groupBy.label || 'Group'}`;
            gbtn.classList.toggle('on', this.isGrouped);
            const ga = this.el.querySelector('[data-group-all]');
            ga.hidden = !this.isGrouped || !rows.length;
            ga.textContent = (this._groupKeys || []).length && (this._groupKeys || []).every(k => this.state.collapsed.has(k)) ? 'Expand all' : 'Collapse all';
        }
        this.el.querySelector('.dt-pager').style.visibility = this.isGrouped ? 'hidden' : '';
        const tf = this.el.querySelector('tfoot');
        if (tf) tf.innerHTML = `<tr>${sel ? '<td></td>' : ''}${cols.map((c, i) => {
            if (!c.sum) return `<td>${i === 0 ? `<b>${this.isGrouped ? 'Grand total' : 'Total (filtered)'}</b>` : ''}</td>`;
            return `<td class="num"><b>${sumOf(c, rows)}</b></td>`;
        }).join('')}${this.o.rowActions ? '<td></td>' : ''}</tr>`;
        this.el.querySelector('.dt-count').textContent = (rows.length === this.rows.length ? `${rows.length.toLocaleString()} records` : `${rows.length.toLocaleString()} of ${this.rows.length.toLocaleString()} records`) + (this.isGrouped ? ` in ${(this._groupKeys || []).length} groups` : '');
        this.el.querySelector('.dt-page').textContent = pageSize ? `Page ${this.state.page + 1} of ${pages}` : '';
        this.el.querySelector('[data-page="-1"]').disabled = this.state.page <= 0;
        this.el.querySelector('[data-page="1"]').disabled = this.state.page >= pages - 1;
        this.updateBulk();
        this.o.afterRender && this.o.afterRender(this);
    }

    updateBulk() {
        const b = this.el.querySelector('.dt-bulk');
        const n = this.state.selected.size;
        b.hidden = !this.o.selectable || !n;
        b.querySelector('.dt-bulk-count').textContent = `${n} selected`;
    }

    exportRows() {
        const cols = this.o.columns.filter(c => c.noExport !== true && !c.hidden);
        const rows = this._filtered || this.filtered();
        return [cols.map(c => c.exportLabel || c.label), ...rows.map(r => cols.map(c => {
            const v = c.exportValue ? c.exportValue(r) : this.val(c, r);
            return Array.isArray(v) ? v.join(', ') : (v ?? '');
        }))];
    }

    export(kind) {
        const aoa = this.exportRows();
        const name = `${safeFileName(this.o.exportName)}_${todayStr()}`;
        if (kind === 'csv') {
            const csv = aoa.map(r => r.map(v => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
            downloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), name + '.csv');
        } else {
            const ws = XLSX.utils.aoa_to_sheet(aoa);
            ws['!cols'] = aoa[0].map((h, i) => ({ wch: Math.min(50, Math.max(10, ...aoa.slice(0, 200).map(r => String(r[i] ?? '').length))) }));
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, String(this.o.sheetName || 'Data').slice(0, 31));
            XLSX.writeFile(wb, name + '.xlsx');
        }
    }
}

export const actBtn = (act, label, title, tone = '') => `<button class="icon-btn ${tone}" data-act="${act}" title="${esc(title || label)}">${label}</button>`;
