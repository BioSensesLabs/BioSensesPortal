// Sign-in, first-time setup and permissions.
// Database layout (system part):
//   setup        = { initialized: true, at, by }               — written once by the first-time setup
//   users/<key>  = { username, email, contactEmail?, role: <role id>, uid, disabled? }   — key = lower-case username
//   uidIndex/<uid> = <key>                                      — links a sign-in to its account (used by the security rules)
//   loginIndex/<key> = sign-in email                            — lets people sign in with their username
//   roles/<id>   = { id, name, description, perms: { <module>: { view, add, edit, delete, hidden: [tab keys] } } }
// "Super Admin" (role id "super_admin") is built in and can do everything (same model as the SOP system).
import {
    auth, r, get, set, update, onValue, signInWithEmailAndPassword, signOut, onAuthStateChanged,
    sendPasswordResetEmail, createUserWithEmailAndPassword
} from './firebase.js';

export const SUPER_ADMIN_ROLE = 'super_admin';
export const SUPER_ADMIN_NAME = 'Super Admin';
export const PERM_ACTIONS = ['view', 'add', 'edit', 'delete'];
export const MIN_PASSWORD = 8;

export const MODULES = [
    { key: 'referral', name: 'Referral Manager', route: 'referral', tabs: [['out', 'Referral Out'], ['in', 'Referral In']] },
    { key: 'loyalty', name: 'Loyalty (Athar)', route: 'loyalty', tabs: [['b2c', 'B2C'], ['b2b', 'B2B']] },
    { key: 'labInventory', name: 'Lab Inventory', route: 'inventory', tabs: [['comparison', 'Disposables Comparison'], ['suppliers', 'Suppliers'], ['kits', 'Kits'], ['dispStock', 'Disposables'], ['orders', 'Orders'], ['invoices', 'Invoices']] },
    { key: 'communication', name: 'Communication', route: 'communication', tabs: [['templates', 'Templates'], ['send', 'Send'], ['log', 'Message Log']] },
    { key: 'hr', name: 'Leaves & Overtime', route: 'hr', tabs: [['leaves', 'Leaves'], ['overtime', 'Overtime']] },
    { key: 'review', name: 'Performance Review', route: 'review', tabs: [] },
    { key: 'budget', name: 'Budget', route: 'budget', tabs: [['dashboard', 'Dashboard'], ['plan', 'Budget plan'], ['income', 'Sales & income'], ['expenses', 'Expenses'], ['payments', 'Payments'], ['assets', 'Fixed assets'], ['ledger', 'Ledger · Debit / Credit'], ['reports', 'Reports'], ['settings', 'Settings']] },
    { key: 'resources', name: 'Resource Center', route: 'resources', tabs: [] },
    { key: 'rnd', name: 'R&D Portal', route: 'rnd', tabs: [] },
    { key: 'acculab', name: 'Acculab', route: 'acculab', tabs: [] },
    { key: 'admin', name: 'Administration', route: 'admin', tabs: [['users', 'User accounts'], ['roles', 'Roles & permissions'], ['audit', 'Audit trail'], ['migration', 'Data migration']] }
];

export const session = { user: null, roles: [], rolesLoaded: false, error: null, ready: false };
const listeners = new Set();
export const onSessionChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach(fn => { try { fn(session); } catch (e) { console.error(e); } });

export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const userKey = (username) => String(username || '').trim().toLowerCase().replace(/[.#$/[\]\s]+/g, '_');
// People without an email address get an internal sign-in address; they always sign in with their username.
export const internalEmail = (username) => `${userKey(username).replace(/[^a-z0-9_-]/g, '') || 'user'}@biosensesportal.firebaseapp.com`;
export const isInternalEmail = (e) => /@biosensesportal\.firebaseapp\.com$/i.test(e || '');

// ---------- Default roles (created by the first-time setup) ----------
export function defaultRoles() {
    const all = (fn) => Object.fromEntries(MODULES.map(m => [m.key, fn(m)]));
    const full = { view: true, add: true, edit: true, delete: true };
    const viewOnly = { view: true, add: false, edit: false, delete: false };
    const none = { view: false, add: false, edit: false, delete: false };
    return [
        { id: 'admin', name: 'Admin', description: 'Full access to every module, including Administration (users and audit). Only the Super Admin edits roles.', perms: all(() => full) },
        { id: 'editor', name: 'Editor', description: 'Adds, edits and deletes records in every app. No Administration.', perms: all(m => m.key === 'admin' ? none : full) },
        { id: 'viewer', name: 'Viewer', description: 'Read-only access to every app. No Administration.', perms: all(m => m.key === 'admin' ? none : viewOnly) }
    ];
}

// ---------- First-time setup ----------
export async function isInitialized() {
    try { return !!(await get(r('setup/initialized'))).val(); } catch (e) { return true; } // if unsure, never offer setup
}

export async function runFirstTimeSetup(username, password, email) {
    if (await isInitialized()) throw new Error('Setup has already been done. Sign in instead.');
    if (String(password).length < MIN_PASSWORD) throw new Error(`Use a password of at least ${MIN_PASSWORD} characters.`);
    const key = userKey(username);
    const signInEmail = email ? normEmail(email) : internalEmail(username);
    setupInProgress = true;
    try {
    const cred = await createUserWithEmailAndPassword(auth, signInEmail, password);
    const uid = cred.user.uid;
    const updates = {
        [`users/${key}`]: { username: username.trim(), email: signInEmail, role: SUPER_ADMIN_ROLE, uid, createdAt: Date.now() },
        [`loginIndex/${key}`]: signInEmail,
        [`uidIndex/${uid}`]: key,
        'setup': { initialized: true, at: Date.now(), by: username.trim() }
    };
    defaultRoles().forEach(rl => { updates[`roles/${rl.id}`] = rl; });
    await update(r('/'), updates);
    setupInProgress = false;
    await handleUser(cred.user);
    return uid;
    } finally { setupInProgress = false; }
}

// ---------- Sign-in ----------
async function emailForLogin(id) {
    const v = String(id || '').trim();
    if (v.includes('@')) return normEmail(v);
    const mapped = await get(r('loginIndex/' + userKey(v))).then(s => s.val()).catch(() => null);
    return mapped || internalEmail(v);
}

export async function login(id, password) {
    session.error = null;
    try {
        await signInWithEmailAndPassword(auth, await emailForLogin(id), password);
        return null;
    } catch (err) {
        const c = err && err.code;
        if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-login-credentials', 'auth/invalid-email'].includes(c))
            return 'Incorrect username/email or password.';
        if (c === 'auth/too-many-requests') return 'Too many attempts. Wait a few minutes and try again.';
        if (c === 'auth/network-request-failed') return 'Cannot reach the sign-in service. Check the connection.';
        return 'Sign-in failed: ' + (err.message || c);
    }
}

export const logout = () => signOut(auth);

export async function resetPassword(id) {
    const email = await emailForLogin(id);
    if (isInternalEmail(email)) throw new Error('This account has no email address. Ask the Administrator to set a new password.');
    await sendPasswordResetEmail(auth, email);
}

async function findAccount(user) {
    const key = await get(r('uidIndex/' + user.uid)).then(x => x.val()).catch(() => null);
    if (!key) return null;
    const acc = await get(r('users/' + key)).then(x => x.val()).catch(() => null);
    return acc && acc.uid === user.uid ? { key, ...acc } : null;
}

let rolesUnsub = null, userUnsub = null;
function watchRoles() {
    if (rolesUnsub) return;
    rolesUnsub = onValue(r('roles'), snap => {
        const v = snap.val() || {};
        session.roles = Object.keys(v).map(k => ({ id: k, ...v[k] })).filter(x => x && x.name);
        session.rolesLoaded = true;
        emit();
    }, () => { session.rolesLoaded = true; emit(); });
}

let setupInProgress = false;
onAuthStateChanged(auth, (u) => { if (!setupInProgress) handleUser(u); });

async function handleUser(u) {
    if (userUnsub) { userUnsub(); userUnsub = null; }
    if (!u) { session.user = null; session.ready = true; emit(); return; }
    const acc = await findAccount(u);
    if (!acc || acc.disabled) {
        session.user = null;
        session.error = acc ? 'This account is disabled. Contact the Administrator.' : 'This sign-in has no portal account. Ask the Administrator to add you.';
        await signOut(auth).catch(() => {});
        session.ready = true; emit();
        return;
    }
    session.error = null;
    session.user = { uid: u.uid, email: u.email, key: acc.key, username: acc.username, role: acc.role };
    userUnsub = onValue(r('users/' + acc.key), s => {
        const v = s.val();
        if (!v || v.disabled) { signOut(auth); return; }
        session.user = { ...session.user, username: v.username, role: v.role };
        emit();
    });
    watchRoles();
    session.ready = true;
    emit();
}

// ---------- Permissions ----------
export const isSuperAdmin = () => !!session.user && session.user.role === SUPER_ADMIN_ROLE;

export function roleDef(id) {
    return session.roles.find(x => x.id === id) || null;
}
export const roleName = (id) => id === SUPER_ADMIN_ROLE ? SUPER_ADMIN_NAME : ((roleDef(id) || {}).name || id || '—');

export function can(mod, action = 'view') {
    if (!session.user) return false;
    if (isSuperAdmin()) return true;
    const d = roleDef(session.user.role);
    const p = d && d.perms && d.perms[mod];
    if (!p || !p.view) return false;
    return !!p[action];
}

export function tabAllowed(mod, tab) {
    if (isSuperAdmin()) return true;
    const d = roleDef(session.user && session.user.role);
    const hidden = (d && d.perms && d.perms[mod] && d.perms[mod].hidden) || [];
    return !hidden.includes(tab);
}

export const actor = () => session.user ? (session.user.username || session.user.email) : 'unknown';
