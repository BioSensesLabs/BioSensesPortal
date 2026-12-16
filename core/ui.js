import { icon as svgIcon, EMOJI_ICON } from './icons.js';
// Shared UI pieces: toasts, confirm boxes, modals, schema-driven forms, badges, tabs.
import { esc } from './util.js';

// ---------- Toast ----------
export function toast(msg, tone = 'ok', ms = 3200) {
    let host = document.getElementById('toast-host');
    if (!host) { host = document.createElement('div'); host.id = 'toast-host'; document.body.appendChild(host); }
    const t = document.createElement('div');
    t.className = `toast toast-${tone}`;
    t.textContent = msg;
    host.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

// ---------- Modal ----------
export function modal({ title, body = '', footer = '', size = 'md', onClose } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
        <div class="modal modal-${size}" role="dialog" aria-modal="true">
            <div class="modal-head"><h3>${esc(title || '')}</h3><button class="icon-btn" data-close title="Close">✕</button></div>
            <div class="modal-body">${body}</div>
            ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
        </div>`;
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    wrap.addEventListener('mousedown', e => { if (e.target === wrap) close(); });
    wrap.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    const first = wrap.querySelector('input:not([type=hidden]):not([disabled]), select, textarea');
    if (first) setTimeout(() => first.focus(), 30);
    return { el: wrap, close, q: (s) => wrap.querySelector(s), qa: (s) => [...wrap.querySelectorAll(s)] };
}

export function confirmBox(message, { title = 'Please confirm', ok = 'Delete', tone = 'danger', cancel = 'Cancel' } = {}) {
    return new Promise(resolve => {
        let done = false;
        const m = modal({
            title, size: 'sm',
            body: `<p class="confirm-text">${esc(message).replace(/\n/g, '<br>')}</p>`,
            footer: `<button class="btn btn-ghost" data-close>${esc(cancel)}</button><button class="btn btn-${tone}" data-ok>${esc(ok)}</button>`,
            onClose: () => { if (!done) resolve(false); }
        });
        m.q('[data-ok]').addEventListener('click', () => { done = true; m.close(); resolve(true); });
        setTimeout(() => m.q('[data-ok]').focus(), 40);
    });
}

// ---------- Schema-driven forms ----------
// field: { key, label, type, options, required, placeholder, span, help, step, min, max, readonly, rows, dir }
function optionList(f) {
    const o = typeof f.options === 'function' ? f.options() : (f.options || []);
    return o.map(x => typeof x === 'object' ? x : { value: x, label: x });
}

export function fieldHtml(f, value) {
    const id = `f_${f.key}`;
    const v = value ?? f.default ?? '';
    const req = f.required ? 'required' : '';
    const ro = f.readonly ? 'readonly' : '';
    const label = `<label for="${id}">${esc(f.label)}${f.required ? ' <span class="req">*</span>' : ''}</label>`;
    const help = f.help ? `<div class="help">${esc(f.help)}</div>` : '';
    let input;
    switch (f.type) {
        case 'textarea':
            input = `<textarea id="${id}" name="${f.key}" rows="${f.rows || 3}" ${req} ${ro} ${f.dir ? `dir="${f.dir}"` : ''} placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`; break;
        case 'select': {
            const opts = optionList(f);
            input = `<select id="${id}" name="${f.key}" ${req} ${f.readonly ? 'disabled' : ''}>
                ${f.required && opts.some(o => String(o.value) === String(v)) ? '' : `<option value="">${esc(f.placeholder || 'Select…')}</option>`}
                ${opts.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(v) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
            </select>`; break;
        }
        case 'multiselect': {
            const opts = optionList(f);
            const sel = new Set(Array.isArray(v) ? v.map(String) : []);
            input = `<div class="multi" id="${id}" data-multi="${f.key}">
                <input type="search" class="multi-search" placeholder="Search…">
                <div class="multi-list">${opts.map(o => `<label class="multi-opt"><input type="checkbox" value="${esc(o.value)}" ${sel.has(String(o.value)) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('') || '<div class="muted small">Nothing to choose yet.</div>'}</div>
                <div class="multi-count muted small"></div>
            </div>`; break;
        }
        case 'datalist': {
            const opts = optionList(f);
            input = `<input id="${id}" name="${f.key}" list="${id}_dl" value="${esc(v)}" ${req} ${ro} placeholder="${esc(f.placeholder || 'Type to search…')}" autocomplete="off">
                <datalist id="${id}_dl">${opts.map(o => `<option value="${esc(o.label)}"></option>`).join('')}</datalist>`; break;
        }
        case 'checkbox':
            return `<div class="field span-${f.span || 1} field-check"><label class="check"><input type="checkbox" id="${id}" name="${f.key}" ${v ? 'checked' : ''} ${f.readonly ? 'disabled' : ''}> ${esc(f.label)}</label>${help}</div>`;
        case 'static':
            input = `<div class="static" id="${id}">${f.html ?? esc(v)}</div>`; break;
        default: {
            const type = f.type === 'money' ? 'number' : (f.type || 'text');
            const step = f.step ?? (f.type === 'money' ? '0.001' : (f.type === 'number' ? 'any' : ''));
            input = `<input id="${id}" name="${f.key}" type="${type === 'phone' ? 'tel' : type}" value="${esc(v)}" ${req} ${ro}
                ${step ? `step="${step}"` : ''} ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''}
                ${f.dir ? `dir="${f.dir}"` : ''} placeholder="${esc(f.placeholder || '')}" autocomplete="off">`;
        }
    }
    return `<div class="field span-${f.span || 1}" data-field="${f.key}">${label}${input}${help}</div>`;
}

export function formHtml(fields, values = {}) {
    return `<div class="form-grid">${fields.filter(f => !f.hidden).map(f => fieldHtml(f, values[f.key])).join('')}</div>`;
}

export function wireMultis(root) {
    root.querySelectorAll('[data-multi]').forEach(box => {
        const update = () => {
            const n = box.querySelectorAll('.multi-list input:checked').length;
            box.querySelector('.multi-count').textContent = n ? `${n} selected` : '';
        };
        box.querySelector('.multi-search').addEventListener('input', e => {
            const q = e.target.value.toLowerCase();
            box.querySelectorAll('.multi-opt').forEach(l => { l.style.display = l.textContent.toLowerCase().includes(q) ? '' : 'none'; });
        });
        box.addEventListener('change', update);
        update();
    });
}

export function readForm(root, fields) {
    const out = {};
    for (const f of fields) {
        if (f.type === 'static' || f.hidden) continue;
        if (f.type === 'multiselect') {
            out[f.key] = [...root.querySelectorAll(`[data-multi="${f.key}"] .multi-list input:checked`)].map(i => i.value);
            continue;
        }
        const el = root.querySelector(`[name="${f.key}"]`);
        if (!el) continue;
        if (f.type === 'checkbox') out[f.key] = el.checked;
        else if (f.type === 'number' || f.type === 'money') out[f.key] = el.value === '' ? null : Number(el.value);
        else out[f.key] = el.value.trim();
    }
    return out;
}

export function validateRequired(fields, data) {
    for (const f of fields) {
        if (!f.required || f.hidden || f.type === 'static') continue;
        const v = data[f.key];
        if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return `"${f.label}" is required.`;
    }
    return null;
}

/**
 * Open a form in a modal. onSave(data) may return a string (error) or throw; resolves when saved.
 */
export function formModal({ title, fields, values = {}, saveLabel = 'Save', size = 'md', onSave, extraBody = '', onOpen }) {
    const m = modal({
        title, size,
        body: `<form novalidate>${formHtml(fields, values)}${extraBody}<div class="form-error" hidden></div></form>`,
        footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>${esc(saveLabel)}</button>`
    });
    wireMultis(m.el);
    const form = m.q('form');
    const errBox = m.q('.form-error');
    const showErr = (msg) => { errBox.textContent = msg; errBox.hidden = !msg; };
    const save = async () => {
        const data = readForm(form, fields);
        const err = validateRequired(fields, data);
        if (err) return showErr(err);
        const btn = m.q('[data-save]');
        btn.disabled = true; btn.textContent = 'Saving…';
        try {
            const res = await onSave(data, m);
            if (typeof res === 'string') { showErr(res); return; }
            m.close();
        } catch (e) {
            console.error(e);
            showErr('Could not save: ' + (e.message || e));
        } finally {
            btn.disabled = false; btn.textContent = saveLabel;
        }
    };
    m.q('[data-save]').addEventListener('click', save);
    form.addEventListener('submit', e => { e.preventDefault(); save(); });
    onOpen && onOpen(m);
    return m;
}

// ---------- Small pieces ----------
export const badge = (text, tone = 'gray') => `<span class="badge badge-${tone}">${esc(text)}</span>`;

export function statCards(items) {
    return `<div class="stats">${items.map(s => `
        <div class="stat stat-${s.tone || 'blue'}">
            <div class="stat-label">${esc(s.label)}</div>
            <div class="stat-value">${s.html ?? esc(s.value)}</div>
            ${s.sub ? `<div class="stat-sub">${esc(s.sub)}</div>` : ''}
        </div>`).join('')}</div>`;
}

/** Tab bar. tabs: [[key,label,count?]]; returns html; wire with onTab(root, cb). */
export function tabBar(tabs, active) {
    return `<div class="tabs">${tabs.map(([k, l, c]) => `<button class="tab ${k === active ? 'active' : ''}" data-tab="${k}">${esc(l)}${c !== undefined ? ` <span class="tab-count">${esc(c)}</span>` : ''}</button>`).join('')}</div>`;
}

export function pageHeader({ title, subtitle = '', actions = '', icon = '' }) {
    if (EMOJI_ICON[icon]) icon = svgIcon(EMOJI_ICON[icon], 24);
    return `<div class="page-head">
        <div class="page-title">${icon ? `<span class="page-icon">${icon}</span>` : ''}<div><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div></div>
        <div class="page-actions">${actions}</div>
    </div>`;
}

export const emptyState = (text, actionHtml = '') => `<div class="empty"><div class="empty-icon">📭</div><p>${esc(text)}</p>${actionHtml}</div>`;
