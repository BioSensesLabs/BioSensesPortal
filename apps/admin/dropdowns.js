// Administration → Dropdown lists: the Super Admin edits the choices offered in dropdowns across the Portal.
// Values: apps/dropdowns/<key> = { items: [...], updatedAt, updatedBy }. See core/dropdowns.js for the lists and their starting values.
import { r, update, appPath } from '../../core/firebase.js';
import { DROPDOWNS, OTHER_LISTS, FIXED_LISTS, ddItems, ddEdited, ddMeta, ddDef, onDropdownsChange } from '../../core/dropdowns.js';
import { esc } from '../../core/util.js';
import { toast, confirmBox, modal } from '../../core/ui.js';
import { audit } from '../../core/store.js';
import { actor } from '../../core/session.js';

const MOD = 'Administration';
const fmtWhen = (ms) => ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

export function mount(body) {
    const draw = () => {
        const groups = [...new Set(DROPDOWNS.map(d => d.module))];
        body.innerHTML = `<div class="card"><div class="card-head"><div><h2>Dropdown lists</h2><p>The choices offered in dropdowns across the Portal. Changes apply straight away for everyone.
                Records keep the value they were saved with: a value you remove stays on the records that already use it.</p></div></div>
            <div class="dd-list">${groups.map(g => `<div class="dd-group"><h3>${esc(g)}</h3>${DROPDOWNS.filter(d => d.module === g).map(d => {
                const items = ddItems(d.key), meta = ddMeta(d.key);
                return `<div class="dd-row" data-dd="${esc(d.key)}"><div class="dd-main"><b>${esc(d.name)}</b> <span class="muted small">· ${esc(d.where)}</span>
                        <div class="dd-chips">${items.slice(0, 12).map(x => `<span class="dd-chip${(d.locked || []).includes(x) ? ' dd-locked' : ''}">${esc(x)}</span>`).join('')}${items.length > 12 ? `<span class="muted small">+${items.length - 12} more</span>` : ''}</div>
                        <div class="muted small">${items.length} value${items.length === 1 ? '' : 's'} · ${ddEdited(d.key) ? `edited${meta.updatedBy ? ' by ' + esc(meta.updatedBy) : ''}${meta.updatedAt ? ' · ' + esc(fmtWhen(meta.updatedAt)) : ''}` : 'starting values'}</div></div>
                    <button class="btn btn-soft btn-sm" data-edit="${esc(d.key)}">✏️ Edit</button></div>`;
            }).join('')}</div>`).join('')}</div></div>
            <div class="card"><div class="card-head"><div><h2>Lists kept in their own module</h2><p>These are edited where they are used.</p></div></div>
                <table class="table"><tbody>${OTHER_LISTS.map(o => `<tr><td><b>${esc(o.module)}</b></td><td>${esc(o.name)}</td><td><a href="#/${esc(o.route)}">${esc(o.where)} →</a></td></tr>`).join('')}</tbody></table></div>
            <div class="card"><div class="card-head"><div><h2>Fixed choices</h2><p>These drive calculations or rules in the Portal, so they cannot be edited here.</p></div></div>
                <ul class="dd-fixed">${FIXED_LISTS.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
    };
    body.addEventListener('click', e => { const b = e.target.closest('[data-edit]'); if (b) editList(b.dataset.edit); });
    draw();
    const off = onDropdownsChange(draw);
    return () => off();
}

function editList(key) {
    const def = ddDef(key); if (!def) return;
    const locked = new Set(def.locked || []);
    let items = ddItems(key).map(v => ({ v, orig: v }));
    const rowsHtml = () => items.map((x, i) => `<div class="dd-item" data-i="${i}">
            <span class="dd-handle">${i + 1}</span>
            <input class="dd-in" value="${esc(x.v)}" ${locked.has(x.orig) ? 'disabled title="Used by the app: it can be moved but not renamed or removed"' : ''}>
            ${locked.has(x.orig) ? '<span class="dd-lock" title="Used by the app: it can be moved but not renamed or removed">🔒</span>' : ''}
            <button type="button" class="icon-btn" data-up="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>▲</button>
            <button type="button" class="icon-btn" data-down="${i}" title="Move down" ${i === items.length - 1 ? 'disabled' : ''}>▼</button>
            <button type="button" class="icon-btn danger" data-rm="${i}" title="Remove" ${locked.has(x.orig) ? 'disabled' : ''}>✕</button></div>`).join('');
    const m = modal({
        title: `${def.name} · ${def.module}`, size: 'md',
        body: `<p class="muted small">Used in ${esc(def.where)}. Values appear in the dropdown in this order. Edit a value by typing over it.${locked.size ? ' 🔒 values are used by the app.' : ''}</p>
            <div class="dd-items"></div>
            <div class="dd-add"><input class="dd-new" placeholder="New value…"><button type="button" class="btn btn-soft btn-sm" data-add>+ Add</button>
                <button type="button" class="btn btn-link btn-sm" data-sort>Sort A–Z</button></div>
            <details class="dd-paste"><summary class="small">Paste many values at once</summary><textarea rows="5" class="dd-bulk" placeholder="One value per line"></textarea><button type="button" class="btn btn-soft btn-sm" data-paste>Add these</button></details>
            <div class="form-error" hidden></div>`,
        footer: `<button class="btn btn-ghost" data-reset style="margin-right:auto" title="Back to the values the Portal started with">Reset to starting values</button><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>Save list</button>`
    });
    const box = m.q('.dd-items'), err = m.q('.form-error');
    const sync = () => box.querySelectorAll('.dd-item').forEach(row => { const x = items[Number(row.dataset.i)]; const inp = row.querySelector('.dd-in'); if (x && !inp.disabled) x.v = inp.value; });
    const paint = () => { box.innerHTML = rowsHtml(); };
    const addVals = (vals) => { sync(); vals.map(v => String(v).trim()).filter(Boolean).forEach(v => { if (!items.some(x => x.v.trim().toLowerCase() === v.toLowerCase())) items.push({ v, orig: '' }); }); paint(); };
    paint();
    box.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        sync();
        if (b.dataset.up) { const i = Number(b.dataset.up); [items[i - 1], items[i]] = [items[i], items[i - 1]]; }
        if (b.dataset.down) { const i = Number(b.dataset.down); [items[i + 1], items[i]] = [items[i], items[i + 1]]; }
        if (b.dataset.rm) items.splice(Number(b.dataset.rm), 1);
        paint();
    });
    const nw = m.q('.dd-new');
    m.q('[data-add]').addEventListener('click', () => { addVals([nw.value]); nw.value = ''; nw.focus(); });
    nw.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addVals([nw.value]); nw.value = ''; } });
    m.q('[data-paste]').addEventListener('click', () => { const t = m.q('.dd-bulk'); addVals(t.value.split(/\r?\n/)); t.value = ''; });
    m.q('[data-sort]').addEventListener('click', () => { sync(); items.sort((a, b) => a.v.localeCompare(b.v)); paint(); });
    m.q('[data-reset]').addEventListener('click', async () => {
        if (!await confirmBox(`Put "${def.name}" back to the ${def.items.length} values the Portal started with? Records keep their values.`, { ok: 'Reset' })) return;
        try {
            await update(r('/'), { [appPath('dropdowns', key)]: null });
            audit(MOD, 'Update', `Dropdown list "${def.name}" (${def.module}) reset to its starting values`, def.name);
            toast('List reset.'); m.close();
        } catch (ex) { err.textContent = 'Could not save: ' + (ex.message || ex); err.hidden = false; }
    });
    m.q('[data-save]').addEventListener('click', async () => {
        sync();
        const vals = items.map(x => x.v.trim());
        const showErr = (t) => { err.textContent = t; err.hidden = !t; };
        if (vals.some(v => !v)) return showErr('A value is empty: type it or remove the line.');
        const low = vals.map(v => v.toLowerCase()), dup = vals.find((v, i) => low.indexOf(v.toLowerCase()) !== i);
        if (dup) return showErr(`"${dup}" is in the list twice.`);
        if (!vals.length) return showErr('Keep at least one value.');
        const before = ddItems(key);
        const added = vals.filter(v => !before.includes(v)), removed = before.filter(v => !vals.includes(v));
        const btn = m.q('[data-save]'); btn.disabled = true; btn.textContent = 'Saving…';
        try {
            await update(r('/'), { [appPath('dropdowns', key)]: { items: vals, updatedAt: Date.now(), updatedBy: actor() } });
            const what = [added.length ? `added ${added.slice(0, 6).join(', ')}${added.length > 6 ? '…' : ''}` : '', removed.length ? `removed ${removed.slice(0, 6).join(', ')}${removed.length > 6 ? '…' : ''}` : '', !added.length && !removed.length ? 'order changed' : ''].filter(Boolean).join('; ');
            audit(MOD, 'Update', `Dropdown list "${def.name}" (${def.module}): ${what}`, def.name);
            toast('List saved.'); m.close();
        } catch (ex) { showErr('Could not save: ' + (ex.message || ex) + '. If this keeps happening, paste the latest database.rules.json into Firebase.'); btn.disabled = false; btn.textContent = 'Save list'; }
    });
}
