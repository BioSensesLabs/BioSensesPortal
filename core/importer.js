// Bulk import from Excel/CSV with column matching, a preview and per-row checks.
import { esc, num, parseDate, normalizePhone, normName, downloadBlob, safeFileName } from './util.js';
import { modal, toast } from './ui.js';

const key = (s) => normName(s).replace(/[^a-z0-9؀-ۿ]/g, '');

function convert(f, raw) {
    if (raw === undefined || raw === null) return f.type === 'bool' ? false : (f.type === 'number' ? null : '');
    switch (f.type) {
        case 'number': return num(raw);
        case 'date': return parseDate(raw);
        case 'bool': return /^(yes|y|true|1|نعم)$/i.test(String(raw).trim());
        case 'phone': return String(raw).trim();
        default: return String(raw).trim();
    }
}

/**
 * openImport({ title, fields, validate(row) -> {error?, warning?}, onCommit(rows, mode) -> {added, updated, skipped},
 *              modes: [{value,label}], note, templateName })
 */
export function openImport(o) {
    const fields = o.fields;
    const modes = o.modes || [];
    const m = modal({
        title: o.title || 'Bulk import', size: 'xl',
        body: `
            <div class="import-step1">
                <p class="muted">${esc(o.note || 'Choose an Excel (.xlsx) or CSV file. The first row must contain column names.')}</p>
                <div class="row gap wrap">
                    <input type="file" accept=".xlsx,.xls,.csv" data-file>
                    <button class="btn btn-ghost btn-sm" data-template>⬇ Download template</button>
                    ${modes.length ? `<select data-mode>${modes.map(x => `<option value="${esc(x.value)}">${esc(x.label)}</option>`).join('')}</select>` : ''}
                </div>
            </div>
            <div class="import-step2" hidden>
                <h4>1. Match columns</h4>
                <div class="map-grid"></div>
                <h4>2. Check the rows</h4>
                <div class="import-summary"></div>
                <div class="dt-scroll import-preview"></div>
            </div>`,
        footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-go disabled>Import</button>`
    });

    let headers = [], data = [], mapping = {}, checked = [];

    m.q('[data-template]').addEventListener('click', () => {
        const ws = XLSX.utils.aoa_to_sheet([fields.map(f => f.label), ...(o.sampleRows || [])]);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Template');
        XLSX.writeFile(wb, `${safeFileName(o.templateName || o.title || 'template')}_template.xlsx`);
    });

    m.q('[data-file]').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const buf = await file.arrayBuffer();
            const wb = XLSX.read(buf, { type: 'array', cellDates: false });
            const ws = wb.Sheets[wb.SheetNames[0]];
            const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
            headers = (aoa[0] || []).map(h => String(h).trim());
            data = aoa.slice(1).filter(r => r.some(v => String(v).trim() !== ''));
            if (!headers.length || !data.length) { toast('The file has no rows to import.', 'warn'); return; }
            mapping = {};
            fields.forEach(f => {
                const cands = [f.label, f.key, ...(f.aliases || [])].map(key);
                const i = headers.findIndex(h => cands.includes(key(h)));
                mapping[f.key] = i;
            });
            renderMapping();
            check();
            m.q('.import-step2').hidden = false;
        } catch (err) {
            console.error(err);
            toast('Could not read this file: ' + err.message, 'err');
        }
    });

    function renderMapping() {
        m.q('.map-grid').innerHTML = fields.map(f => `
            <label class="map-item"><span>${esc(f.label)}${f.required ? ' <span class="req">*</span>' : ''}</span>
                <select data-map="${f.key}"><option value="-1">— not in file —</option>${headers.map((h, i) => `<option value="${i}" ${mapping[f.key] === i ? 'selected' : ''}>${esc(h || '(column ' + (i + 1) + ')')}</option>`).join('')}</select>
            </label>`).join('');
        m.qa('[data-map]').forEach(s => s.addEventListener('change', () => { mapping[s.dataset.map] = Number(s.value); check(); }));
    }

    function check() {
        const seen = new Map();
        checked = data.map((r, idx) => {
            const row = {};
            fields.forEach(f => { const i = mapping[f.key]; row[f.key] = convert(f, i >= 0 ? r[i] : undefined); });
            let error = null, warning = null;
            const missing = fields.filter(f => f.required && (row[f.key] === '' || row[f.key] === null)).map(f => f.label);
            if (missing.length) error = 'Missing: ' + missing.join(', ');
            fields.filter(f => f.type === 'phone' && row[f.key]).forEach(f => {
                const p = normalizePhone(row[f.key]);
                if (!p.valid) warning = `Check ${f.label}`;
                row[f.key] = p.value || row[f.key];
            });
            if (!error && o.uniqueKey) {
                const k = String(row[o.uniqueKey] ?? '').trim().toLowerCase();
                if (k && seen.has(k)) error = `Duplicate of row ${seen.get(k) + 2} in this file`;
                else seen.set(k, idx);
            }
            if (!error && o.validate) {
                const v = o.validate(row) || {};
                error = v.error || null; warning = v.warning || warning;
            }
            return { row, error, warning, line: idx + 2 };
        });
        const ok = checked.filter(c => !c.error).length;
        const bad = checked.length - ok;
        const warn = checked.filter(c => !c.error && c.warning).length;
        m.q('.import-summary').innerHTML = `<span class="badge badge-green">${ok} ready</span> ${warn ? `<span class="badge badge-amber">${warn} with warnings</span>` : ''} ${bad ? `<span class="badge badge-red">${bad} will be skipped</span>` : ''}`;
        const shown = checked.slice(0, 200);
        m.q('.import-preview').innerHTML = `<table class="table"><thead><tr><th>Row</th><th>Status</th>${fields.map(f => `<th>${esc(f.label)}</th>`).join('')}</tr></thead><tbody>
            ${shown.map(c => `<tr class="${c.error ? 'row-bad' : c.warning ? 'row-warn' : ''}"><td>${c.line}</td><td>${c.error ? `<span class="badge badge-red">${esc(c.error)}</span>` : c.warning ? `<span class="badge badge-amber">${esc(c.warning)}</span>` : '<span class="badge badge-green">OK</span>'}</td>
            ${fields.map(f => `<td>${esc(typeof c.row[f.key] === 'boolean' ? (c.row[f.key] ? 'Yes' : 'No') : c.row[f.key] ?? '')}</td>`).join('')}</tr>`).join('')}
            </tbody></table>${checked.length > 200 ? `<p class="muted small">Showing the first 200 of ${checked.length} rows.</p>` : ''}`;
        const go = m.q('[data-go]');
        go.disabled = !ok;
        go.textContent = `Import ${ok} row${ok === 1 ? '' : 's'}`;
    }

    m.q('[data-go]').addEventListener('click', async () => {
        const go = m.q('[data-go]');
        go.disabled = true; go.textContent = 'Importing…';
        try {
            const mode = m.q('[data-mode]') ? m.q('[data-mode]').value : undefined;
            const res = await o.onCommit(checked.filter(c => !c.error).map(c => c.row), mode) || {};
            m.close();
            const parts = [];
            if (res.added !== undefined) parts.push(`${res.added} added`);
            if (res.updated) parts.push(`${res.updated} updated`);
            if (res.skipped) parts.push(`${res.skipped} skipped`);
            toast(`Import finished: ${parts.join(', ') || 'done'}.`, 'ok', 5000);
        } catch (err) {
            console.error(err);
            toast('Import failed: ' + (err.message || err), 'err', 6000);
            go.disabled = false; go.textContent = 'Try again';
        }
    });
}
