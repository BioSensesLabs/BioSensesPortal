// Communication: WhatsApp templates (EN/AR), audiences (numbers, Excel, or Loyalty profiles), a saved send queue, message log.
// Data: apps/communication/{ templates/<id>, log/<id>, queues/<userKey> }
// Sending uses WhatsApp click-to-chat links: no API key, nothing secret in the page.
import { r, update, onValue, push, set, get, appPath } from '../../core/firebase.js';
import { can, tabAllowed, session, actor } from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, todayStr, addMonths, daysBetween, objToList, normalizePhone, fmtDateTime, fmtInt, byText } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, tabBar, pageHeader, statCards, badge } from '../../core/ui.js';
import { audit, stamp } from '../../core/store.js';

const MOD = 'Communication';
const TABS = [['send', 'Send'], ['templates', 'Templates'], ['log', 'Message log']];
const PLACEHOLDERS = [
    ['{name}', 'Name (English)'], ['{name_ar}', 'Name (Arabic)'], ['{profile_no}', 'Loyalty profile number'], ['{balance}', 'Points balance'],
    ['{expiring_points}', 'Points expiring soon'], ['{expiry_date}', 'Nearest expiry date'], ['{joining_date}', 'Loyalty joining date'], ['{today}', "Today's date"]
];
const waUrl = (num, text) => `https://api.whatsapp.com/send?phone=${num}&text=${encodeURIComponent(text)}`;
const dmy = (d) => d ? d.split('-').reverse().join('/') : '';

export function mount(el) {
    const tabs = TABS.filter(([k]) => tabAllowed('communication', k));
    if (!tabs.length) { el.innerHTML = '<div class="card">Your role cannot see any Communication tab.</div>'; return; }
    let tab = tabs[0][0];
    let T = [], LOG = [], Q = null, table = null;
    const canAdd = can('communication', 'add'), canEdit = can('communication', 'edit'), canDel = can('communication', 'delete');
    const base = appPath('communication');
    const qPath = () => `${base}/queues/${session.user.key}`;
    const $ = (s) => el.querySelector(s);
    const audience = { manual: '', excel: [], loyalty: [] };

    el.innerHTML = `${pageHeader({ title: 'Communication', subtitle: 'WhatsApp messages from templates, with a full log', icon: '💬' })}<div id="cm-tabs"></div><div id="cm-body"></div>`;
    $('#cm-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; render(); } });

    const unsubs = [
        onValue(r(base + '/templates'), s => { T = objToList(s.val()); if (tab === 'templates' && table) table.setRows(T); if (tab === 'send') refreshTemplateSelect(); }),
        onValue(r(base + '/log'), s => { LOG = objToList(s.val()); if (tab === 'log' && table) table.setRows(LOG); }),
        onValue(r(qPath()), s => { Q = s.val(); if (tab === 'send') renderQueue(); })
    ];

    function render() {
        $('#cm-tabs').innerHTML = tabBar(tabs, tab);
        table = null;
        if (tab === 'templates') buildTemplates();
        if (tab === 'log') buildLog();
        if (tab === 'send') buildSend();
    }

    // ================= Templates =================
    function buildTemplates() {
        $('#cm-body').innerHTML = `<div class="card"><div id="tp-table"></div></div>`;
        table = new DataTable($('#tp-table'), {
            exportName: 'Message_templates', initialSort: { key: 'title', dir: 'asc' },
            columns: [
                { key: 'category', label: 'Category', filter: true, render: t => badge(t.category, t.category === 'B2B' ? 'green' : 'blue') },
                { key: 'title', label: 'Title', render: t => `<b>${esc(t.title)}</b>` },
                { key: 'contentEn', label: 'English', tdClass: 'wide', render: t => `<span class="muted small">${esc((t.contentEn || '').slice(0, 110))}${(t.contentEn || '').length > 110 ? '…' : ''}</span>` },
                { key: 'contentAr', label: 'Arabic', tdClass: 'wide', render: t => `<span class="muted small" dir="rtl">${esc((t.contentAr || '').slice(0, 110))}${(t.contentAr || '').length > 110 ? '…' : ''}</span>` },
                { key: 'used', label: 'Times sent', type: 'number', value: t => LOG.filter(l => l.templateId === t.id || (!l.templateId && l.title === t.title)).length }
            ],
            toolbarHtml: canAdd ? '<button class="btn btn-primary btn-sm" data-tool="add">+ New template</button>' : '',
            onToolbar: () => editTemplate(null),
            onRowClick: canEdit ? editTemplate : null,
            rowActions: () => [canAdd ? actBtn('copy', '⧉', 'Duplicate') : '', canEdit ? actBtn('edit', '✏️', 'Edit') : '', canDel ? actBtn('delete', '🗑', 'Delete', 'danger') : ''].join(''),
            onAction: async (a, t) => {
                if (a === 'edit') return editTemplate(t);
                if (a === 'copy') return editTemplate({ ...t, id: null, title: t.title + ' (copy)' });
                if (!await confirmBox(`Delete the template "${t.title}" (${t.category})? The message log keeps its history.`)) return;
                await update(r('/'), { [`${base}/templates/${t.id}`]: null });
                audit(MOD, 'Delete', `Deleted template ${t.title}`, t.title);
            }
        });
        table.setRows(T);
    }
    function editTemplate(t) {
        const isNew = !t || !t.id;
        formModal({
            title: isNew ? 'New template' : `Edit — ${t.title}`, size: 'lg',
            fields: [
                { key: 'category', label: 'Category', type: 'select', options: ['B2C', 'B2B'], required: true, default: 'B2C' },
                { key: 'title', label: 'Title', required: true, span: 2 },
                { key: '_ph', type: 'static', span: 3, label: 'Personal fields (filled in for each person when the audience comes from Loyalty)', html: PLACEHOLDERS.map(([k, l]) => `<span class="badge badge-gray" title="${esc(l)}">${esc(k)}</span>`).join(' ') },
                { key: 'contentEn', label: 'English text', type: 'textarea', rows: 9, span: 3 },
                { key: 'contentAr', label: 'Arabic text', type: 'textarea', rows: 9, span: 3, dir: 'rtl' }
            ],
            values: t || { category: 'B2C' },
            onSave: async (d) => {
                if (!d.contentEn.trim() && !d.contentAr.trim()) return 'Write the message in English, Arabic or both.';
                if (T.some(x => x.title.trim().toLowerCase() === d.title.trim().toLowerCase() && x.category === d.category && (isNew || x.id !== t.id))) return 'A template with this title already exists in this category.';
                const id = isNew ? push(r(base + '/templates')).key : t.id;
                await update(r(`${base}/templates/${id}`), { category: d.category, title: d.title.trim(), contentEn: d.contentEn.trim(), contentAr: d.contentAr.trim(), ...stamp(isNew) });
                audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Added' : 'Updated'} template ${d.title}`, d.title);
                toast('Template saved.');
            }
        });
    }

    // ================= Log =================
    function buildLog() {
        $('#cm-body').innerHTML = `<div class="card"><div id="lg-table"></div></div>`;
        table = new DataTable($('#lg-table'), {
            exportName: 'Message_log', initialSort: { key: 'sentAt', dir: 'desc' }, pageSize: 100, searchPlaceholder: 'Search number, name, template…',
            columns: [
                { key: 'sentAt', label: 'Sent', type: 'number', render: l => esc(fmtDateTime(l.sentAt)), exportValue: l => fmtDateTime(l.sentAt) },
                { key: 'day', label: 'Date', hidden: true, value: l => fmtDateTime(l.sentAt).slice(0, 10), filter: 'range' },
                { key: 'mobile', label: 'Mobile', render: l => `${esc(l.mobile)}${l.mobileOriginal ? `<div class="muted small" title="Number as it was in the old app">was ${esc(l.mobileOriginal)}</div>` : ''}` },
                { key: 'name', label: 'Name' },
                { key: 'title', label: 'Template', filter: true },
                { key: 'by', label: 'Sent by', filter: true },
                { key: 'message', label: 'Message', render: l => l.message ? `<button class="btn btn-link btn-sm" data-act="msg">View</button>` : '<span class="muted small">not saved (old app)</span>', exportValue: l => l.message || '' }
            ],
            onAction: (a, l) => modal({ title: `${l.title} → ${l.mobile}`, body: `<div class="preview-msg">${esc(l.message)}</div>` })
        });
        table.setRows(LOG);
    }

    // ================= Send =================
    function buildSend() {
        const loyaltyOk = can('loyalty', 'view');
        $('#cm-body').innerHTML = `
            <div id="cm-queue"></div>
            ${canAdd ? `<div class="split">
                <div class="card">
                    <div class="card-head"><div><h2>1. Who receives it</h2><p>Combine any of the sources below. Numbers are converted to WhatsApp format (9627…) and duplicates removed.</p></div></div>
                    ${loyaltyOk ? `<h4>From Loyalty</h4>
                    <div class="form-grid">
                        <div class="field"><label>Program</label><select id="ly-env"><option value="b2c">B2C patients</option><option value="b2b">B2B businesses</option></select></div>
                        <div class="field span-2"><label>Which profiles</label><select id="ly-filter">
                            <option value="">— none —</option><option value="all">All active profiles</option><option value="bday7">Birthday / anniversary in the next 7 days</option>
                            <option value="bday0">Birthday / anniversary today</option><option value="exp30">Points expiring in the next 30 days</option><option value="premium">Premium members</option>
                            <option value="basic">Basic members</option><option value="new30">Joined in the last 30 days</option><option value="balance">Balance of 1,000 points or more</option></select></div>
                    </div>` : ''}
                    <h4>Numbers</h4>
                    <div class="field"><textarea id="manual" rows="3" placeholder="07XXXXXXXX or +9627… — one per line or separated by commas">${esc(audience.manual)}</textarea></div>
                    <div class="row gap" style="margin-top:8px"><label class="btn btn-ghost btn-sm" style="cursor:pointer">📄 Upload Excel<input type="file" id="xls" accept=".xlsx,.xls,.csv" hidden></label><span class="muted small">Numbers in a column called "Mobile" (or the first column); an optional "Name" column is used for {name}.</span></div>
                    <h4>Audience <span id="aud-count"></span></h4>
                    <div class="dt-scroll" style="max-height:240px" id="aud-list"></div>
                </div>
                <div class="card">
                    <div class="card-head"><div><h2>2. What to send</h2><p>Pick a template and adjust the text if needed. Personal fields are filled in for each person.</p></div></div>
                    <div class="form-grid">
                        <div class="field"><label>Category</label><select id="tp-cat"><option>B2C</option><option>B2B</option></select></div>
                        <div class="field span-2"><label>Template</label><select id="tp-sel"></select></div>
                        <div class="field span-3"><label>Language</label><select id="tp-lang"><option value="both">English + Arabic</option><option value="en">English only</option><option value="ar">Arabic only</option></select></div>
                        <div class="field span-3"><label>English</label><textarea id="tx-en" rows="6"></textarea></div>
                        <div class="field span-3"><label>Arabic</label><textarea id="tx-ar" rows="6" dir="rtl"></textarea></div>
                    </div>
                    <h4>Preview (first person)</h4><div class="preview-msg" id="preview"></div>
                    <div class="row gap" style="margin-top:12px"><span class="muted small grow" id="ph-warn"></span><button class="btn btn-primary" id="make-queue">Create send queue →</button></div>
                </div>
            </div>` : ''}`;
        renderQueue();
        if (!canAdd) return;
        const envSel = $('#ly-env'), fSel = $('#ly-filter');
        if (envSel) {
            envSel.addEventListener('change', () => { $('#tp-cat').value = envSel.value.toUpperCase(); refreshTemplateSelect(); loadLoyalty(); });
            fSel.addEventListener('change', loadLoyalty);
        }
        $('#manual').addEventListener('input', e => { audience.manual = e.target.value; drawAudience(); });
        $('#xls').addEventListener('change', async e => {
            const f = e.target.files[0]; if (!f) return;
            const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
            const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
            const head = (aoa[0] || []).map(h => String(h).toLowerCase());
            let mi = head.findIndex(h => /mobile|phone|number|رقم/.test(h)), ni = head.findIndex(h => /name|اسم/.test(h));
            const rows = mi >= 0 ? aoa.slice(1) : aoa; if (mi < 0) mi = 0;
            audience.excel = rows.filter(r => String(r[mi]).trim()).map(r => ({ raw: String(r[mi]).trim(), name: ni >= 0 ? String(r[ni] || '').trim() : '' }));
            toast(`${audience.excel.length} numbers read from ${f.name}.`, 'info');
            drawAudience();
        });
        $('#tp-cat').addEventListener('change', refreshTemplateSelect);
        $('#tp-sel').addEventListener('change', () => { const t = T.find(x => x.id === $('#tp-sel').value); $('#tx-en').value = t ? t.contentEn || '' : ''; $('#tx-ar').value = t ? t.contentAr || '' : ''; drawPreview(); });
        ['#tx-en', '#tx-ar', '#tp-lang'].forEach(s => $(s).addEventListener('input', drawPreview));
        $('#make-queue').addEventListener('click', makeQueue);
        refreshTemplateSelect(); drawAudience();
    }

    function refreshTemplateSelect() {
        const sel = $('#tp-sel'); if (!sel) return;
        const cat = $('#tp-cat').value, cur = sel.value;
        const list = T.filter(t => t.category === cat).sort((a, b) => byText(a.title, b.title));
        sel.innerHTML = `<option value="">— Write a message without a template —</option>` + list.map(t => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('');
        if (list.some(t => t.id === cur)) sel.value = cur;
    }

    async function loadLoyalty() {
        const env = $('#ly-env').value, f = $('#ly-filter').value;
        if (!f) { audience.loyalty = []; drawAudience(); return; }
        const v = (await get(r(appPath('loyalty', env)))).val() || {};
        const profiles = objToList(v.profiles).filter(p => !p.archived), earned = objToList(v.earned), redeemed = objToList(v.redeemed);
        const today = todayStr(), in30 = addMonths(today, 1);
        const info = new Map(profiles.map(p => [p.id, { balance: 0, expiring: 0, expiry: '' }]));
        earned.forEach(t => { const i = info.get(t.profileId); if (!i) return; i.balance += Number(t.points) || 0; if (t.expiryDate >= today && t.expiryDate <= in30) { i.expiring += Number(t.points) || 0; if (!i.expiry || t.expiryDate < i.expiry) i.expiry = t.expiryDate; } });
        redeemed.forEach(t => { const i = info.get(t.profileId); if (i) i.balance -= Number(t.points) || 0; });
        const y = Number(today.slice(0, 4));
        const daysTo = (d) => { if (!d) return 999; let n = `${y}${d.slice(4)}`; if (n < today) n = `${y + 1}${d.slice(4)}`; return daysBetween(today, n); };
        const occ = (p) => env === 'b2c' ? daysTo(p.dob) : Math.min(daysTo(p.loyaltyJoiningDate), p.subscriptionType === 'Premium' ? daysTo(p.premiumExpiryDate) : 999);
        const pick = {
            all: () => true, bday7: p => occ(p) <= 7, bday0: p => occ(p) === 0, exp30: p => info.get(p.id).expiring > 0,
            premium: p => p.subscriptionType === 'Premium', basic: p => p.subscriptionType !== 'Premium',
            new30: p => p.loyaltyJoiningDate && daysBetween(p.loyaltyJoiningDate, today) <= 30, balance: p => info.get(p.id).balance >= 1000
        }[f];
        audience.loyalty = profiles.filter(pick).map(p => { const i = info.get(p.id); return { raw: p.mobile, name: p.nameEn || '', fields: { '{name}': p.nameEn || '', '{name_ar}': p.nameAr || '', '{profile_no}': p.profileNumber || '', '{balance}': fmtInt(i.balance), '{expiring_points}': fmtInt(i.expiring), '{expiry_date}': dmy(i.expiry), '{joining_date}': dmy(p.loyaltyJoiningDate) }, profileId: p.id, env }; });
        drawAudience();
    }

    function recipients() {
        const manual = audience.manual.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean).map(raw => ({ raw, name: '' }));
        const seen = new Map();
        [...audience.loyalty, ...audience.excel.map(x => ({ ...x, fields: { '{name}': x.name } })), ...manual].forEach(x => {
            const p = normalizePhone(x.raw);
            const k = p.value || x.raw;
            if (!seen.has(k)) seen.set(k, { ...x, mobile: p.value, valid: p.valid });
        });
        return [...seen.values()];
    }

    function drawAudience() {
        const list = recipients();
        const bad = list.filter(x => !x.valid).length;
        $('#aud-count').innerHTML = `${badge(`${list.length} people`, 'blue')} ${bad ? badge(`${bad} invalid`, 'red') : ''}`;
        $('#aud-list').innerHTML = list.length ? `<table class="table"><tbody>${list.slice(0, 300).map(x => `<tr class="${x.valid ? '' : 'row-bad'}"><td>${esc(x.mobile || x.raw)}</td><td>${esc(x.name || '')}</td><td>${x.valid ? '' : badge('Check number', 'red')}</td></tr>`).join('')}</tbody></table>${list.length > 300 ? `<p class="muted small">…and ${list.length - 300} more</p>` : ''}` : '<p class="muted small" style="padding:10px">No one yet.</p>';
        drawPreview();
    }

    function composeFor(x) {
        const lang = $('#tp-lang').value;
        const en = $('#tx-en').value.trim(), ar = $('#tx-ar').value.trim();
        let text = lang === 'en' ? en : lang === 'ar' ? ar : [en, ar].filter(Boolean).join('\n\n');
        const fields = { '{today}': dmy(todayStr()), ...(x && x.fields || {}) };
        Object.entries(fields).forEach(([k, v]) => { text = text.split(k).join(v ?? ''); });
        return text;
    }
    function drawPreview() {
        const pv = $('#preview'); if (!pv) return;
        const first = recipients()[0];
        const text = composeFor(first);
        pv.textContent = text || 'Nothing to send yet.';
        const left = (text.match(/\{[a-z_]+\}/g) || []);
        const brackets = (text.match(/\[(?:DD\/MM\/YYYY|XXX)[^\]]*\]/g) || []);
        $('#ph-warn').innerHTML = left.length ? `⚠ ${esc([...new Set(left)].join(', '))} cannot be filled for some people (they did not come from Loyalty).` : brackets.length ? `⚠ The text still has ${esc([...new Set(brackets)].slice(0, 3).join(', '))}. Replace them, or use personal fields like {balance}.` : '';
    }

    async function makeQueue() {
        const list = recipients().filter(x => x.valid);
        if (!list.length) return toast('Add at least one valid number.', 'warn');
        const tpl = T.find(x => x.id === $('#tp-sel').value);
        if (!composeFor(list[0]).trim()) return toast('Write a message first.', 'warn');
        if (Q && Q.items && Object.values(Q.items).some(i => !i.sent) && !await confirmBox('You already have a queue with unsent messages. Replace it?', { ok: 'Replace', tone: 'warn' })) return;
        const items = {};
        list.forEach((x, i) => { items['i' + String(i).padStart(5, '0')] = { mobile: x.mobile, name: x.name || '', message: composeFor(x), sent: false, ...(x.profileId ? { profileId: x.profileId, env: x.env } : {}) }; });
        await set(r(qPath()), { createdAt: Date.now(), title: tpl ? tpl.title : 'Custom message', templateId: tpl ? tpl.id : null, category: $('#tp-cat').value, items });
        audit(MOD, 'Create', `Created a send queue of ${list.length} messages (${tpl ? tpl.title : 'custom'})`, tpl ? tpl.title : 'Custom');
        toast(`Queue ready: ${list.length} messages.`);
        $('#cm-queue').scrollIntoView({ behavior: 'smooth' });
    }

    function renderQueue() {
        const box = $('#cm-queue'); if (!box) return;
        if (!Q || !Q.items) { box.innerHTML = ''; return; }
        const items = Object.entries(Q.items).sort(([a], [b]) => a.localeCompare(b));
        const sent = items.filter(([, i]) => i.sent).length;
        const next = items.find(([, i]) => !i.sent);
        box.innerHTML = `<div class="card" style="border-color:#a7f3d0">
            <div class="card-head"><div><h2>📤 Send queue — ${esc(Q.title)}</h2><p>Saved, so you can close the page and carry on later. Each click opens WhatsApp with the message ready; press Send there.</p></div>
                <div class="row gap">${next ? `<button class="btn btn-success" data-q="next">Send next → ${esc(next[1].name || next[1].mobile)}</button>` : badge('All sent ✔', 'green')}<button class="btn btn-ghost btn-sm" data-q="clear">Clear queue</button></div></div>
            <div class="progress"><div style="width:${Math.round(sent / items.length * 100)}%"></div></div>
            <p class="small muted">${sent} of ${items.length} sent · created ${esc(fmtDateTime(Q.createdAt))}</p>
            <div class="dt-scroll" style="max-height:320px"><table class="table"><thead><tr><th>#</th><th>Mobile</th><th>Name</th><th>Status</th><th></th></tr></thead><tbody>
                ${items.map(([k, i], n) => `<tr><td>${n + 1}</td><td>${esc(i.mobile)}</td><td>${esc(i.name)}</td><td>${i.sent ? badge('Sent ' + fmtDateTime(i.sentAt).slice(11), 'green') : badge('Pending', 'amber')}</td>
                <td class="col-actions"><button class="btn btn-sm ${i.sent ? 'btn-ghost' : 'btn-success'}" data-send="${k}">${i.sent ? 'Resend' : 'Send'}</button> <button class="icon-btn" data-peek="${k}" title="See message">👁</button></td></tr>`).join('')}
            </tbody></table></div></div>`;
        box.onclick = async (e) => {
            const q = e.target.closest('[data-q]');
            if (q && q.dataset.q === 'clear') { if (await confirmBox('Clear the send queue? The message log keeps what was already sent.', { ok: 'Clear', tone: 'warn' })) await set(r(qPath()), null); return; }
            if (q && q.dataset.q === 'next' && next) return sendItem(next[0], next[1]);
            const s = e.target.closest('[data-send]'); if (s) return sendItem(s.dataset.send, Q.items[s.dataset.send]);
            const p = e.target.closest('[data-peek]'); if (p) modal({ title: Q.items[p.dataset.peek].mobile, body: `<div class="preview-msg">${esc(Q.items[p.dataset.peek].message)}</div>` });
        };
    }

    async function sendItem(key, item) {
        window.open(waUrl(item.mobile, item.message), '_blank', 'noopener');
        const now = Date.now();
        const logId = push(r(base + '/log')).key;
        const upd = {
            [`${qPath()}/items/${key}/sent`]: true, [`${qPath()}/items/${key}/sentAt`]: now,
            [`${base}/log/${logId}`]: { mobile: item.mobile, name: item.name || '', title: Q.title, templateId: Q.templateId || null, message: item.message, sentAt: now, by: actor(), ...(item.profileId ? { profileId: item.profileId, env: item.env } : {}) }
        };
        await update(r('/'), upd);
    }

    render();
    return () => unsubs.forEach(u => u());
}
