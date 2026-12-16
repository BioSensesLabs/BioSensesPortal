// Thin data layer for app collections, with "who/when" stamps and an audit trail (apps/audit).
import { r, push, set, update, remove, get, onValue, appPath } from './firebase.js';
import { actor, session } from './session.js';
import { objToList } from './util.js';

export function audit(module, action, detail, entity = '') {
    const u = session.user || {};
    return push(r(appPath('audit')), {
        at: Date.now(), user: actor(), role: u.role || '', module, action, entity: String(entity || ''), detail: String(detail || '')
    }).catch(e => console.warn('audit failed', e));
}

export const stamp = (isNew) => {
    const s = { updatedAt: Date.now(), updatedBy: actor() };
    if (isNew) { s.createdAt = s.updatedAt; s.createdBy = s.updatedBy; }
    return s;
};

export function collection(appKey, sub, moduleName) {
    const path = appPath(appKey, sub);
    return {
        path,
        subscribe(cb, onError) {
            return onValue(r(path), s => cb(objToList(s.val())), e => { console.error(path, e); onError && onError(e); });
        },
        async all() { return objToList((await get(r(path))).val()); },
        newKey() { return push(r(path)).key; },
        async add(data, label) {
            const ref = push(r(path));
            await set(ref, { ...clean(data), ...stamp(true) });
            if (label !== false) audit(moduleName, 'Create', `Added ${label || 'record'}`, label);
            return ref.key;
        },
        async put(id, data, label) {
            await set(r(`${path}/${id}`), { ...clean(data), ...stamp(true) });
            if (label !== false) audit(moduleName, 'Create', `Added ${label || 'record'}`, label);
            return id;
        },
        async patch(id, data, label) {
            await update(r(`${path}/${id}`), { ...clean(data, true), ...stamp(false) });
            if (label !== false) audit(moduleName, 'Update', `Updated ${label || 'record'}`, label);
        },
        async del(id, label) {
            await remove(r(`${path}/${id}`));
            if (label !== false) audit(moduleName, 'Delete', `Deleted ${label || 'record'}`, label);
        }
    };
}

// Firebase rejects undefined; with keepNulls, null deletes the field on update.
export function clean(obj, keepNulls = false) {
    const out = {};
    Object.entries(obj || {}).forEach(([k, v]) => {
        if (k === 'id' || v === undefined) return;
        if (v === null && !keepNulls) return;
        out[k] = v;
    });
    return out;
}
