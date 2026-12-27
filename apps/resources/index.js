// Resource Center: useful links, documents and references for the team, with attachments.
// Data: apps/resources/items/<id> = { name, description, url, details, comments, attachments: { <attId>: fileMeta }, created*/updated* }
//       apps/resources/files/<id>  = { name, type, data }   (only when Firebase Storage is not available, up to 3 MB a file)
// Files go to Firebase Storage under resources/<itemId>/… (storage.rules), like Lab Inventory invoices.
import { r, update, onValue, push, get, set, appPath, storage, storageRef, uploadBytes, getDownloadURL, deleteObject } from '../../core/firebase.js';
import { can } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, objToList, normName } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, pageHeader, statCards } from '../../core/ui.js';
import { audit, stamp } from '../../core/store.js';

const MOD = 'Resource Center';
const MAX_FILE = 15 * 1024 * 1024, MAX_DB_FILE = 3 * 1024 * 1024;
const attList = (x) => Object.entries((x && x.attachments) || {}).map(([id, a]) => ({ id, ...a })).filter(a => a && a.name).sort((a, b) => String(a.uploadedAt || '').localeCompare(String(b.uploadedAt || '')));
const fmtSize = (n) => { n = Number(n) || 0; return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`; };
const fmtDate = (ms) => ms ? new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
const fileIcon = (a) => /pdf/i.test(a.type || a.name) ? '📕' : /sheet|excel|csv|xls/i.test(a.type || a.name) ? '📗' : /word|docx?$/i.test(a.type || a.name) ? '📘' : /image/i.test(a.type || '') ? '🖼️' : /presentation|pptx?$/i.test(a.type || a.name) ? '📙' : '📄';
/** "example.com/page" → "https://example.com/page"; anything that is not http(s) is refused. */
export function normUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
    try { const x = new URL(u); return /^https?:$/.test(x.protocol) && x.hostname.includes('.') ? x.href : null; } catch (e) { return null; }
}
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } };

export function mount(el) {
    const base = appPath('resources');
    const canAdd = can('resources', 'add'), canEdit = can('resources', 'edit'), canDel = can('resources', 'delete');
    let items = [], table = null;

    el.innerHTML = `${pageHeader({ title: 'Resource Center', subtitle: 'Useful links, documents and references for the team — with attachments', icon: '📚' })}
        <div id="rc-stats"></div>
        <div class="card"><div class="card-head"><div><h2>Resources</h2><p>Click a row to see the full details, open the link or download the attachments.</p></div></div><div id="rc-table"></div></div>`;
    const $ = (s) => el.querySelector(s);

    table = new DataTable($('#rc-table'), {
        exportName: 'Resource_Center', sheetName: 'Resources', initialSort: { key: 'name', dir: 'asc' }, pageSize: 50,
        searchPlaceholder: 'Search name, description, details, comments…', selectable: canDel,
        bulkActions: canDel ? [{ key: 'delete', label: 'Delete selected', tone: 'danger' }] : [],
        columns: [
            { key: 'name', label: 'Name', tdClass: 'wide', render: x => `<b>${esc(x.name)}</b>`, searchValue: x => `${x.name} ${x.details || ''} ${x.comments || ''} ${attList(x).map(a => a.name).join(' ')}` },
            { key: 'description', label: 'Description', render: x => x.description ? `<span class="rc-clip">${esc(x.description)}</span>` : '<span class="muted">—</span>' },
            { key: 'url', label: 'Link', value: x => x.url || '', render: x => x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer" class="rc-link" data-stop title="${esc(x.url)}">🔗 ${esc(host(x.url))}</a>` : '<span class="muted">—</span>' },
            { key: 'details', label: 'Additional details', hidden: true, exportValue: x => x.details || '' },
            { key: 'comments', label: 'Comments', render: x => x.comments ? `<span class="rc-clip muted">${esc(x.comments)}</span>` : '<span class="muted">—</span>' },
            { key: 'files', label: 'Attachments', type: 'number', value: x => attList(x).length, render: x => { const n = attList(x).length; return n ? `<span class="rc-files">📎 ${n}</span>` : '<span class="muted">—</span>'; }, exportValue: x => attList(x).map(a => a.name).join(', ') },
            { key: 'updated', label: 'Updated', value: x => x.updatedAt || x.createdAt || 0, render: x => `${esc(fmtDate(x.updatedAt || x.createdAt))}${x.updatedBy || x.createdBy ? `<div class="muted small">${esc(x.updatedBy || x.createdBy)}</div>` : ''}`, exportValue: x => fmtDate(x.updatedAt || x.createdAt) }
        ],
        toolbarHtml: canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ Add resource</button>' : '',
        onToolbar: (t) => { if (t === 'add') edit(null); },
        onRowClick: (x) => view(x),
        rowActions: (x) => [x.url ? actBtn('open', '🔗', 'Open link') : '', canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
        onAction: (a, x) => a === 'open' ? window.open(x.url, '_blank', 'noopener') : a === 'edit' ? edit(x) : del([x]),
        onBulk: (k, rows) => k === 'delete' && del(rows)
    });
    // a link in the table opens the page without opening the row
    $('#rc-table').addEventListener('click', e => { if (e.target.closest('[data-stop]')) e.stopPropagation(); }, true);

    const unsub = onValue(r(`${base}/items`), s => {
        items = objToList(s.val());
        const month = new Date().toISOString().slice(0, 7);
        $('#rc-stats').innerHTML = statCards([
            { label: 'Resources', value: String(items.length), tone: 'blue' },
            { label: 'With a link', value: String(items.filter(x => x.url).length), tone: 'green' },
            { label: 'Attachments', value: String(items.reduce((n, x) => n + attList(x).length, 0)), tone: 'violet', sub: `${items.filter(x => attList(x).length).length} resources with files` },
            { label: 'Added this month', value: String(items.filter(x => x.createdAt && new Date(x.createdAt).toISOString().slice(0, 7) === month).length), tone: 'amber' }
        ]);
        table.setRows(items);
    }, e => { $('#rc-table').innerHTML = `<div class="notice">The resources could not load: ${esc(e.message || e)}. If this keeps happening, paste the latest database.rules.json into Firebase.</div>`; });

    // ---------- View ----------
    function view(x) {
        const files = attList(x);
        const m = modal({
            title: x.name, size: 'lg',
            body: `<div class="rc-view">
                ${x.description ? `<p class="rc-desc">${esc(x.description)}</p>` : ''}
                <div class="rc-kv"><div class="k">Link</div><div>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(x.url)}</a>` : '<span class="muted">—</span>'}</div></div>
                <div class="rc-kv"><div class="k">Additional details</div><div class="rc-pre">${x.details ? esc(x.details) : '<span class="muted">—</span>'}</div></div>
                <div class="rc-kv"><div class="k">Comments</div><div class="rc-pre">${x.comments ? esc(x.comments) : '<span class="muted">—</span>'}</div></div>
                <div class="rc-kv"><div class="k">Attachments</div><div>${files.length ? `<ul class="rc-att">${files.map(a => `<li><a href="#" data-file="${esc(a.id)}">${fileIcon(a)} ${esc(a.name)}</a> <span class="muted small">${fmtSize(a.size)}${a.uploadedBy ? ' · ' + esc(a.uploadedBy) : ''}</span></li>`).join('')}</ul>` : '<span class="muted">None</span>'}</div></div>
                <p class="muted small">Added ${esc(fmtDate(x.createdAt))}${x.createdBy ? ' by ' + esc(x.createdBy) : ''}${x.updatedAt && x.updatedAt !== x.createdAt ? ` · last changed ${esc(fmtDate(x.updatedAt))}${x.updatedBy ? ' by ' + esc(x.updatedBy) : ''}` : ''}</p></div>`,
            footer: `${canDel ? '<button class="btn btn-ghost danger" data-x="del" style="margin-right:auto">Delete</button>' : ''}${x.url ? '<button class="btn btn-soft" data-x="open">🔗 Open link</button>' : ''}${canEdit ? '<button class="btn btn-ghost" data-x="edit">✏️ Edit</button>' : ''}<button class="btn btn-primary" data-close>Close</button>`
        });
        m.el.addEventListener('click', e => {
            const f = e.target.closest('[data-file]'); if (f) { e.preventDefault(); openFile(files.find(a => a.id === f.dataset.file)); return; }
            const k = e.target.closest('[data-x]'); if (!k) return;
            if (k.dataset.x === 'open') { window.open(x.url, '_blank', 'noopener'); return; }
            m.close();
            if (k.dataset.x === 'edit') edit(x); else del([x]);
        });
    }

    // ---------- Add / edit ----------
    function edit(x) {
        const isNew = !x;
        const id = x ? x.id : push(r(`${base}/items`)).key;
        const keep = attList(x).map(a => ({ ...a }));   // existing files; ticking "remove" deletes them on save
        const removed = new Set();
        let picked = [];                                  // new files, uploaded on save
        const fields = [
            { key: 'name', label: 'Name', required: true, span: 3, placeholder: 'e.g. CAP checklists, Supplier portal, ISO 15189 standard' },
            { key: 'description', label: 'Description', type: 'textarea', rows: 2, span: 3, placeholder: 'What it is and when to use it' },
            { key: 'url', label: 'URL link', span: 3, placeholder: 'https://…', help: 'Opens in a new tab. "https://" is added if you leave it out.' },
            { key: 'details', label: 'Additional details', type: 'textarea', rows: 5, span: 3, placeholder: 'Anything else: how to sign in, who owns it, version, notes… (several lines)' },
            { key: 'comments', label: 'Comments', type: 'textarea', rows: 3, span: 3 }
        ];
        const attBox = () => `<div class="rc-attbox"><label>Attachments</label>
            <ul class="rc-att">${keep.map(a => `<li class="${removed.has(a.id) ? 'rc-gone' : ''}"><span class="rc-fn">${fileIcon(a)} ${esc(a.name)} <span class="muted small">${fmtSize(a.size)}</span></span>${removed.has(a.id) ? ' <span class="muted small">will be removed</span>' : ''} <button type="button" class="btn btn-link btn-sm" data-rmold="${esc(a.id)}">${removed.has(a.id) ? 'Keep' : 'Remove'}</button></li>`).join('')}
                ${picked.map((f, i) => `<li class="rc-new">${fileIcon({ name: f.name, type: f.type })} ${esc(f.name)} <span class="muted small">${fmtSize(f.size)} · new</span> <button type="button" class="btn btn-link btn-sm" data-rmnew="${i}">Remove</button></li>`).join('')}</ul>
            <label class="btn btn-soft btn-sm rc-pick">📎 Add files<input type="file" multiple hidden data-files></label>
            <span class="muted small">Any file type, up to 15 MB each.</span></div>`;
        formModal({
            title: isNew ? 'Add resource' : `Edit · ${x.name}`, size: 'lg', fields, values: x ? { ...x } : {},
            saveLabel: isNew ? 'Add resource' : 'Save changes',
            extraBody: '<div data-attwrap></div>',
            onOpen: (m) => {
                const wrap = m.q('[data-attwrap]');
                const paint = () => { wrap.innerHTML = attBox(); };
                paint();
                wrap.addEventListener('change', e => {
                    const inp = e.target.closest('[data-files]'); if (!inp) return;
                    const big = [...inp.files].filter(f => f.size > MAX_FILE);
                    if (big.length) toast(`Too big (over 15 MB): ${big.map(f => f.name).join(', ')}`, 'warn', 6000);
                    picked = picked.concat([...inp.files].filter(f => f.size <= MAX_FILE));
                    paint();
                });
                wrap.addEventListener('click', e => {
                    const o = e.target.closest('[data-rmold]'); if (o) { const k = o.dataset.rmold; removed.has(k) ? removed.delete(k) : removed.add(k); paint(); return; }
                    const n = e.target.closest('[data-rmnew]'); if (n) { picked.splice(Number(n.dataset.rmnew), 1); paint(); }
                });
            },
            onSave: async (d, m) => {
                const url = normUrl(d.url);
                if (url === null) return 'The URL link is not a valid web address (it must start with http:// or https://).';
                if (items.some(i => normName(i.name) === normName(d.name) && i.id !== id)) return `A resource called "${d.name}" already exists.`;
                const btn = m.q('[data-save]');
                const atts = {};
                keep.filter(a => !removed.has(a.id)).forEach(a => { const { id: k, ...rest } = a; atts[k] = rest; });
                for (let i = 0; i < picked.length; i++) {
                    btn.textContent = `Uploading ${i + 1} of ${picked.length}…`;
                    const meta = await uploadFile(id, picked[i]);
                    atts[push(r(`${base}/items/${id}/attachments`)).key] = meta;
                }
                const rec = { ...(x || {}), name: d.name, description: d.description || '', url, details: d.details || '', comments: d.comments || '', attachments: Object.keys(atts).length ? atts : null, ...stamp(isNew) };
                delete rec.id;
                await update(r('/'), { [`${base}/items/${id}`]: rec });
                for (const k of removed) await deleteFile(keep.find(a => a.id === k));
                const changes = [picked.length ? `${picked.length} file(s) added` : '', removed.size ? `${removed.size} file(s) removed` : ''].filter(Boolean).join(', ');
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} resource "${d.name}"${changes ? ' — ' + changes : ''}`, d.name);
                toast(isNew ? 'Resource added.' : 'Resource saved.');
            }
        });
    }

    async function del(rows) {
        if (!rows.length) return;
        const nFiles = rows.reduce((n, x) => n + attList(x).length, 0);
        if (!await confirmBox(`${rows.length === 1 ? `Delete the resource "${rows[0].name}"` : `Delete ${rows.length} resources`}${nFiles ? ` and ${nFiles} attachment${nFiles === 1 ? '' : 's'}` : ''}? This cannot be undone.`)) return;
        const u = {}; rows.forEach(x => { u[`${base}/items/${x.id}`] = null; });
        await update(r('/'), u);
        for (const x of rows) for (const a of attList(x)) await deleteFile(a);
        audit(MOD, 'Delete', `Deleted ${rows.length} resource(s): ${rows.slice(0, 5).map(x => x.name).join(', ')}${rows.length > 5 ? '…' : ''}`);
        toast('Deleted.');
    }

    // ---------- Files: Firebase Storage when available, otherwise the database (up to 3 MB) ----------
    const readDataUrl = (f) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(f); });
    async function uploadFile(itemId, f) {
        const meta = { name: f.name, type: f.type || '', size: f.size, uploadedAt: new Date().toISOString(), uploadedBy: stamp(true).createdBy || '' };
        try {
            const path = `resources/${itemId}/${Date.now()}_${f.name.replace(/[^\w.\-]+/g, '_')}`;
            const sr = storageRef(storage(), path);
            await uploadBytes(sr, f, { contentType: f.type || 'application/octet-stream' });
            return { ...meta, store: 'storage', path, url: await getDownloadURL(sr) };
        } catch (e) {
            if (f.size > MAX_DB_FILE) throw new Error(`"${f.name}" could not go to Firebase Storage (${e.code || e.message}) and is over 3 MB for the database. Publish the latest storage.rules or use a smaller file.`);
            const path = `${base}/files/${itemId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            await set(r(path), { name: f.name, type: f.type || '', data: await readDataUrl(f) });
            return { ...meta, store: 'database', path };
        }
    }
    async function deleteFile(meta) {
        if (!meta || !meta.path) return;
        try { if (meta.store === 'storage') await deleteObject(storageRef(storage(), meta.path)); else await set(r(meta.path), null); } catch (e) { console.warn(e); }
    }
    async function openFile(meta) {
        if (!meta) return;
        if (meta.store === 'storage' && meta.url) { window.open(meta.url, '_blank', 'noopener'); return; }
        const w = window.open('', '_blank');
        if (w) w.document.write('<p style="font-family:sans-serif">Loading file…</p>');
        try {
            const s = (await get(r(meta.path))).val();
            if (!s) throw new Error('File not found.');
            const blob = await (await fetch(s.data)).blob();
            const url = URL.createObjectURL(blob);
            if (w) w.location.href = url; else { const a = document.createElement('a'); a.href = url; a.download = meta.name; a.click(); }
        } catch (e) { if (w) w.close(); toast('Could not open the file: ' + e.message, 'err'); }
    }

    return () => unsub();
}
