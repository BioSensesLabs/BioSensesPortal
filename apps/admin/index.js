// Administration: user accounts, roles & permissions, audit trail, backup & restore, data migration.
import { r, update, remove, onValue, set, creatorAuth, createUserWithEmailAndPassword, signOut, appPath } from '../../core/firebase.js';
import {
    session, can, isSuperAdmin, MODULES, PERM_ACTIONS, SUPER_ADMIN_ROLE, SUPER_ADMIN_NAME, roleName,
    userKey, internalEmail, isInternalEmail, normEmail, MIN_PASSWORD, resetPassword
} from '../../core/session.js';
import { DataTable, actBtn } from '../../core/table.js';
import { esc, fmtDateTime, objToList } from '../../core/util.js';
import { toast, confirmBox, formModal, modal, badge, tabBar, pageHeader } from '../../core/ui.js';
import { audit } from '../../core/store.js';

const MOD = 'Administration';

export function mount(el) {
    const tabs = [['users', 'User accounts'], ['roles', 'Roles & permissions'], ['audit', 'Audit trail']];
    if (isSuperAdmin()) tabs.push(['dropdowns', 'Dropdown lists'], ['backup', 'Backup & restore'], ['migration', 'Data migration']);
    let active = 'users';
    let cleanup = null;
    el.innerHTML = `${pageHeader({ title: 'Administration', subtitle: 'Users, roles, audit trail, dropdown lists, backups and data migration', icon: '🛡️' })}<div id="adm-tabs"></div><div id="adm-body"></div>`;
    const show = async (t) => {
        active = t;
        el.querySelector('#adm-tabs').innerHTML = tabBar(tabs, active);
        cleanup && cleanup(); cleanup = null;
        const body = el.querySelector('#adm-body');
        if (t === 'users') cleanup = usersTab(body);
        if (t === 'roles') cleanup = rolesTab(body);
        if (t === 'audit') cleanup = auditTab(body);
        if (t === 'dropdowns') { const m = await import('./dropdowns.js?v=2026.12.28-5'); cleanup = m.mount(body); }
        if (t === 'backup') { const m = await import('./backup.js'); cleanup = m.mount(body); }
        if (t === 'migration') { const m = await import('./migration.js'); cleanup = m.mount(body); }
    };
    el.querySelector('#adm-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
    show(active);
    return () => cleanup && cleanup();
}

// ---------------- Users ----------------
function roleOptions() {
    const list = session.roles.map(x => ({ value: x.id, label: x.name })).sort((a, b) => a.label.localeCompare(b.label));
    if (isSuperAdmin()) list.unshift({ value: SUPER_ADMIN_ROLE, label: SUPER_ADMIN_NAME });
    return list;
}

async function createSignIn(email, password, internalBase) {
    const a = creatorAuth();
    let tryEmail = email;
    for (let i = 1; i <= 9; i++) {
        try {
            const cred = await createUserWithEmailAndPassword(a, tryEmail, password);
            await signOut(a).catch(() => {});
            return { uid: cred.user.uid, email: tryEmail };
        } catch (e) {
            // An internal address may already exist from a deleted account: use the next free one.
            if (e.code === 'auth/email-already-in-use' && internalBase) { tryEmail = internalBase.replace('@', `.${i + 1}@`); continue; }
            throw e;
        }
    }
    throw new Error('Could not create a sign-in for this username.');
}

function usersTab(body) {
    body.innerHTML = `<div class="card"><div id="users-table"></div></div>
        <div class="notice notice-info">People sign in with their <b>username</b> or their <b>email</b>. Without an email, "Forgot password?" cannot work. Use <b>Set new password</b> here instead.</div>`;
    let users = [];
    const superCount = () => users.filter(u => u.role === SUPER_ADMIN_ROLE && !u.disabled).length;
    const table = new DataTable(body.querySelector('#users-table'), {
        exportName: 'Users', emptyText: 'No users yet.',
        toolbarHtml: can('admin', 'add') ? `<button class="btn btn-primary btn-sm" data-tool="add">+ Add user</button>` : '',
        onToolbar: (t) => t === 'add' && addUser(),
        columns: [
            { key: 'username', label: 'Username', render: u => `<b>${esc(u.username)}</b>${u.key === session.user.key ? ' <span class="badge badge-blue">You</span>' : ''}` },
            { key: 'contact', label: 'Email', value: u => isInternalEmail(u.email) ? '' : u.email, render: u => isInternalEmail(u.email) ? '<span class="muted">— (username only)</span>' : esc(u.email) },
            { key: 'role', label: 'Role', value: u => roleName(u.role), filter: true, render: u => badge(roleName(u.role), u.role === SUPER_ADMIN_ROLE ? 'violet' : 'blue') },
            { key: 'status', label: 'Status', value: u => u.disabled ? 'Disabled' : 'Active', filter: true, render: u => u.disabled ? badge('Disabled', 'red') : badge('Active', 'green') },
            { key: 'createdAt', label: 'Created', type: 'date', value: u => u.createdAt ? fmtDateTime(u.createdAt) : '' }
        ],
        rowActions: (u) => {
            const isSuper = u.role === SUPER_ADMIN_ROLE;
            const locked = isSuper && !isSuperAdmin();
            if (locked) return '<span class="muted small">Protected</span>';
            return [
                can('admin', 'edit') ? actBtn('edit', '✏️', 'Change role') : '',
                can('admin', 'edit') ? actBtn('password', '🔑', isInternalEmail(u.email) ? 'Set new password' : 'Send password reset email') : '',
                can('admin', 'edit') && u.key !== session.user.key ? actBtn('toggle', u.disabled ? '✅' : '⛔', u.disabled ? 'Enable' : 'Disable') : '',
                can('admin', 'delete') && u.key !== session.user.key ? actBtn('delete', '🗑', 'Delete', 'danger') : ''
            ].join('');
        },
        onAction: (act, u) => ({ edit: editUser, password: passwordFor, toggle: toggleUser, delete: deleteUser }[act])(u)
    });
    const unsub = onValue(r('users'), s => {
        const v = s.val() || {};
        users = Object.keys(v).map(k => ({ id: k, key: k, ...v[k] }));
        table.setRows(users);
    }, e => { body.querySelector('#users-table').innerHTML = `<div class="notice">You cannot read the user list (${esc(e.message)}).</div>`; });

    function addUser() {
        formModal({
            title: 'Add user', saveLabel: 'Create user',
            fields: [
                { key: 'username', label: 'Username', required: true, help: 'Used to sign in. Cannot be changed later.' },
                { key: 'email', label: 'Email (optional)', type: 'email', help: 'Lets them sign in with email and reset their own password.' },
                { key: 'role', label: 'Role', type: 'select', required: true, options: roleOptions },
                { key: 'password', label: 'Temporary password', type: 'text', required: true, help: `At least ${MIN_PASSWORD} characters. Give it to the person; they can change it from their account menu.` }
            ],
            onSave: async (d) => {
                const key = userKey(d.username);
                if (!/^[\w؀-ۿ-]+$/.test(key)) return 'Use letters, numbers, - or _ in the username.';
                if (users.some(u => u.key === key)) return 'This username already exists.';
                const email = d.email ? normEmail(d.email) : '';
                if (email && users.some(u => normEmail(u.email) === email)) return 'Another user already has this email.';
                if (d.password.length < MIN_PASSWORD) return `Use a password of at least ${MIN_PASSWORD} characters.`;
                if (d.role === SUPER_ADMIN_ROLE && !isSuperAdmin()) return 'Only the Super Admin can create Super Admin accounts.';
                let s;
                try { s = await createSignIn(email || internalEmail(d.username), d.password, email ? null : internalEmail(d.username)); }
                catch (e) { return e.code === 'auth/email-already-in-use' ? 'This email already has a sign-in in Firebase Authentication.' : e.code === 'auth/invalid-email' ? 'That email address is not valid.' : (e.message || String(e)); }
                await update(r('/'), {
                    [`users/${key}`]: { username: d.username.trim(), email: s.email, role: d.role, uid: s.uid, createdAt: Date.now(), createdBy: session.user.username },
                    [`loginIndex/${key}`]: s.email,
                    [`uidIndex/${s.uid}`]: key
                });
                audit(MOD, 'Create', `Created user ${d.username} with role ${roleName(d.role)}`, d.username);
                toast(`User ${d.username} created.`);
            }
        });
    }

    function editUser(u) {
        formModal({
            title: `Change role — ${u.username}`, size: 'sm',
            fields: [{ key: 'role', label: 'Role', type: 'select', required: true, options: roleOptions, span: 3 }],
            values: { role: u.role },
            onSave: async (d) => {
                if (u.role === SUPER_ADMIN_ROLE && d.role !== SUPER_ADMIN_ROLE && superCount() <= 1) return 'There must always be at least one active Super Admin.';
                if (d.role === SUPER_ADMIN_ROLE && !isSuperAdmin()) return 'Only the Super Admin can give the Super Admin role.';
                await set(r(`users/${u.key}/role`), d.role);
                audit(MOD, 'Update', `Changed role of ${u.username} from ${roleName(u.role)} to ${roleName(d.role)}`, u.username);
                toast('Role updated.');
            }
        });
    }

    async function passwordFor(u) {
        if (!isInternalEmail(u.email)) {
            if (!await confirmBox(`Send a password reset email to ${u.email}?`, { ok: 'Send email', tone: 'primary', title: 'Reset password' })) return;
            try { await resetPassword(u.email); toast('Reset email sent.'); audit(MOD, 'Update', `Sent password reset email to ${u.username}`, u.username); }
            catch (e) { toast(e.message, 'err'); }
            return;
        }
        // Username-only accounts: create a fresh sign-in with the new password and retire the old one.
        formModal({
            title: `Set new password — ${u.username}`, size: 'sm', saveLabel: 'Set password',
            fields: [{ key: 'password', label: 'New password', type: 'text', required: true, span: 3, help: `At least ${MIN_PASSWORD} characters.` }],
            onSave: async (d) => {
                if (d.password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
                const base = internalEmail(u.username);
                const s = await createSignIn(base.replace('@', `.${Date.now().toString(36)}@`), d.password, null);
                const upd = { [`users/${u.key}/uid`]: s.uid, [`users/${u.key}/email`]: s.email, [`loginIndex/${u.key}`]: s.email, [`uidIndex/${s.uid}`]: u.key };
                if (u.uid) upd[`uidIndex/${u.uid}`] = null;
                await update(r('/'), upd);
                audit(MOD, 'Update', `Set a new password for ${u.username}`, u.username);
                toast(`New password set for ${u.username}.`);
            }
        });
    }

    async function toggleUser(u) {
        if (!u.disabled && u.role === SUPER_ADMIN_ROLE && superCount() <= 1) return toast('There must always be at least one active Super Admin.', 'warn');
        await set(r(`users/${u.key}/disabled`), u.disabled ? null : true);
        audit(MOD, 'Update', `${u.disabled ? 'Enabled' : 'Disabled'} user ${u.username}`, u.username);
        toast(u.disabled ? 'User enabled.' : 'User disabled. They are signed out straight away.');
    }

    async function deleteUser(u) {
        if (u.role === SUPER_ADMIN_ROLE && superCount() <= 1) return toast('There must always be at least one active Super Admin.', 'warn');
        if (!await confirmBox(`Delete user "${u.username}"? They will no longer be able to sign in. Their past records keep their name.`)) return;
        const upd = { [`users/${u.key}`]: null, [`loginIndex/${u.key}`]: null };
        if (u.uid) upd[`uidIndex/${u.uid}`] = null;
        await update(r('/'), upd);
        audit(MOD, 'Delete', `Deleted user ${u.username}`, u.username);
        toast('User deleted.');
    }

    return () => unsub();
}

// ---------------- Roles ----------------
function rolesTab(body) {
    const editable = isSuperAdmin();
    const render = () => {
        const roles = [...session.roles].sort((a, b) => a.name.localeCompare(b.name));
        body.innerHTML = `
            ${editable ? '' : '<div class="notice">Only the Super Admin can change roles. You can see what each role allows.</div>'}
            <div class="card">
                <div class="card-head"><div><h2>Roles</h2><p>Each role decides which apps a person sees and whether they can add, edit or delete. You can also hide individual tabs.</p></div>
                ${editable ? '<button class="btn btn-primary btn-sm" data-new>+ New role</button>' : ''}</div>
                <ul class="list-plain">
                    <li><div><b>${SUPER_ADMIN_NAME}</b> ${badge('Built in', 'violet')}<div class="muted small">Always has every permission and is the only role that manages roles.</div></div></li>
                    ${roles.map(x => `<li><div><b>${esc(x.name)}</b><div class="muted small">${esc(x.description || '')}</div>
                        <div class="pill-list" style="margin-top:4px">${MODULES.filter(m => x.perms && x.perms[m.key] && x.perms[m.key].view).map(m => badge(m.name + ': ' + PERM_ACTIONS.filter(a => x.perms[m.key][a]).join('/'), 'gray')).join('') || '<span class="muted small">No access</span>'}</div></div>
                        <div class="row gap">${editable ? `<button class="btn btn-ghost btn-sm" data-edit="${esc(x.id)}">Edit</button><button class="btn btn-ghost btn-sm" data-copy="${esc(x.id)}">Copy</button><button class="icon-btn danger" data-del="${esc(x.id)}" title="Delete">🗑</button>` : ''}</div></li>`).join('')}
                </ul>
            </div>`;
    };
    render();
    const unsub = onValue(r('roles'), () => setTimeout(render, 0));
    body.addEventListener('click', async e => {
        const t = e.target.closest('[data-new],[data-edit],[data-copy],[data-del]');
        if (!t || !editable) return;
        if (t.dataset.new !== undefined) editRole(null);
        if (t.dataset.edit) editRole(session.roles.find(x => x.id === t.dataset.edit));
        if (t.dataset.copy) { const src = session.roles.find(x => x.id === t.dataset.copy); editRole({ ...JSON.parse(JSON.stringify(src)), id: null, name: src.name + ' (copy)' }); }
        if (t.dataset.del) {
            const x = session.roles.find(y => y.id === t.dataset.del);
            const users = (await import('../../core/firebase.js')).get;
            const all = (await users(r('users'))).val() || {};
            const n = Object.values(all).filter(u => u.role === x.id).length;
            if (n) return toast(`${n} user(s) still have the role "${x.name}". Give them another role first.`, 'warn', 5000);
            if (!await confirmBox(`Delete the role "${x.name}"?`)) return;
            await remove(r('roles/' + x.id));
            audit(MOD, 'Delete', `Deleted role ${x.name}`, x.name);
        }
    });
    return () => unsub();
}

function editRole(role) {
    const isNew = !role || !role.id;
    const perms = JSON.parse(JSON.stringify((role && role.perms) || {}));
    const m = modal({
        title: isNew ? 'New role' : `Edit role — ${role.name}`, size: 'lg',
        body: `
            <div class="form-grid">
                <div class="field span-1"><label>Role name <span class="req">*</span></label><input id="rl-name" value="${esc(role ? role.name : '')}"></div>
                <div class="field span-2"><label>Description</label><input id="rl-desc" value="${esc(role ? role.description || '' : '')}"></div>
            </div>
            <h4>Permissions</h4>
            <table class="table perm-table"><thead><tr><th>Module</th>${PERM_ACTIONS.map(a => `<th>${a[0].toUpperCase() + a.slice(1)}</th>`).join('')}<th>Hidden tabs</th></tr></thead><tbody>
            ${MODULES.map(mod => {
                const p = perms[mod.key] || {};
                return `<tr><td><b>${esc(mod.name)}</b></td>${PERM_ACTIONS.map(a => `<td><input type="checkbox" data-perm="${mod.key}:${a}" ${p[a] ? 'checked' : ''}></td>`).join('')}
                <td style="text-align:left">${mod.tabs.map(([k, l]) => `<label class="check small" style="margin-right:8px;font-weight:500"><input type="checkbox" data-hide="${mod.key}:${k}" ${(p.hidden || []).includes(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</td></tr>`;
            }).join('')}
            </tbody></table>
            <p class="muted small">Add, Edit or Delete need View. "Hidden tabs" hides parts of an app from this role. For example, hide "Invoices" from Lab Inventory.</p>
            <div class="form-error" hidden></div>`,
        footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>Save role</button>`
    });
    m.el.addEventListener('change', e => {
        const c = e.target.dataset.perm;
        if (!c) return;
        const [mk, a] = c.split(':');
        if (a !== 'view' && e.target.checked) m.q(`[data-perm="${mk}:view"]`).checked = true;
        if (a === 'view' && !e.target.checked) PERM_ACTIONS.forEach(x => { m.q(`[data-perm="${mk}:${x}"]`).checked = false; });
    });
    m.q('[data-save]').addEventListener('click', async () => {
        const name = m.q('#rl-name').value.trim();
        const err = m.q('.form-error');
        if (!name) { err.textContent = 'Enter a role name.'; err.hidden = false; return; }
        if (name.toLowerCase() === SUPER_ADMIN_NAME.toLowerCase()) { err.textContent = '"Super Admin" is built in.'; err.hidden = false; return; }
        if (session.roles.some(x => x.name.toLowerCase() === name.toLowerCase() && (isNew || x.id !== role.id))) { err.textContent = 'Another role already has this name.'; err.hidden = false; return; }
        const out = {};
        MODULES.forEach(mod => {
            out[mod.key] = Object.fromEntries(PERM_ACTIONS.map(a => [a, m.q(`[data-perm="${mod.key}:${a}"]`).checked]));
            const hidden = mod.tabs.map(([k]) => k).filter(k => m.q(`[data-hide="${mod.key}:${k}"]`).checked);
            if (hidden.length) out[mod.key].hidden = hidden;
        });
        const id = isNew ? 'role_' + Date.now().toString(36) : role.id;
        await set(r('roles/' + id), { id, name, description: m.q('#rl-desc').value.trim(), perms: out });
        audit(MOD, isNew ? 'Create' : 'Update', `${isNew ? 'Created' : 'Updated'} role ${name}`, name);
        toast('Role saved.');
        m.close();
    });
}

// ---------------- Audit ----------------
function auditTab(body) {
    body.innerHTML = `<div class="card"><div class="card-head"><div><h2>Audit trail</h2><p>Every add, change and delete in the portal, with who did it and when.</p></div></div><div id="audit-table"></div></div>`;
    const table = new DataTable(body.querySelector('#audit-table'), {
        exportName: 'Audit_trail', pageSize: 100, initialSort: { key: 'at', dir: 'desc' },
        columns: [
            { key: 'at', label: 'When', type: 'number', render: x => esc(fmtDateTime(x.at)), exportValue: x => fmtDateTime(x.at) },
            { key: 'day', label: 'Date', value: x => fmtDateTime(x.at).slice(0, 10), filter: 'range', hidden: true },
            { key: 'user', label: 'User', filter: true },
            { key: 'module', label: 'Module', filter: true },
            { key: 'action', label: 'Action', filter: true, render: x => badge(x.action, x.action === 'Delete' ? 'red' : x.action === 'Create' ? 'green' : 'blue') },
            { key: 'entity', label: 'Record' },
            { key: 'detail', label: 'Details' }
        ]
    });
    const unsub = onValue(r(appPath('audit')), s => table.setRows(objToList(s.val())),
        e => { body.querySelector('#audit-table').innerHTML = `<div class="notice">${esc(e.message)}</div>`; });
    return () => unsub();
}
