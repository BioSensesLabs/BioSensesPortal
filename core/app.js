// Portal shell: first-time setup, sign-in, top bar and routing between apps.
import { auth, EmailAuthProvider, reauthenticateWithCredential, updatePassword, r, onValue } from './firebase.js';
import {
    session, onSessionChange, login, logout, resetPassword, isInitialized, runFirstTimeSetup,
    can, roleName, MIN_PASSWORD, isInternalEmail, isSuperAdmin
} from './session.js';
import { esc } from './util.js';
import { icon } from './icons.js';
import { startDropdowns } from './dropdowns.js';
import { toast, formModal } from './ui.js';
import { hrUpdates } from '../apps/hr/notify.js?v=2026.12.26-1';

// Every app the portal can open. "module" is the permission key used by roles.
export const APPS = [
    { route: 'referral', module: 'referral', title: 'Referral Manager', icon: icon('referral'), image: 'assets/card-referral.svg',
      description: 'Referral In and Referral Out test price lists per lab, with a price calculator and Excel/Word/PDF exports.', load: () => import('../apps/referral/index.js') },
    { route: 'loyalty', module: 'loyalty', title: 'Loyalty (Athar)', icon: icon('loyalty'), image: 'assets/card-loyalty.svg',
      description: 'B2C and B2B loyalty profiles, points earned and redeemed with automatic expiry, birthdays and anniversaries.', load: () => import('../apps/loyalty/index.js?v=2026.12.28-5') },
    { route: 'inventory', module: 'labInventory', title: 'Lab Inventory', icon: icon('inventory'), image: 'assets/card-inventory.svg',
      description: 'Suppliers, disposables price comparison, kits and disposables stock with low-stock alerts, orders, invoices and payments.', load: () => import('../apps/inventory/index.js?v=2026.12.28-5') },
    { route: 'communication', module: 'communication', title: 'Communication', icon: icon('communication'), image: 'assets/card-communication.svg',
      description: 'WhatsApp templates in English and Arabic, audiences from Loyalty, a send queue that survives refreshes, and a full message log.', load: () => import('../apps/communication/index.js') },
    { route: 'hr', module: 'hr', title: 'Leaves & Overtime', icon: icon('hr'), image: 'assets/card-hr.svg',
      description: 'Leave and overtime requests with automatic days, balances, hours and rates, approved by the Super Admin.', load: () => import('../apps/hr/index.js?v=2026.12.28-2') },
    { route: 'review', module: 'review', title: 'Performance Review', icon: icon('review'), image: 'assets/card-review.svg',
      description: '360 reviews on the BioSenses core values: self and peer ratings with justifications, results for the Super Admin.', load: () => import('../apps/review/index.js') },
    { route: 'budget', module: 'budget', title: 'Budget', icon: icon('budget'), image: 'assets/card-budget.svg',
      description: 'الميزانية · budget plan, sales and expenses, what was paid from each bank account or wallet, fixed assets with depreciation, and reports.', load: () => import('../apps/budget/index.js?v=2026.12.28-5') },
    { route: 'resources', module: 'resources', title: 'Resource Center', icon: icon('resources'), image: 'assets/card-resources.svg',
      description: 'Useful links, documents and references for the team, with details, comments and attachments.', load: () => import('../apps/resources/index.js?v=2026.12.27-2') },
    { route: 'rnd', module: 'rnd', title: 'R&D Portal', icon: icon('rnd'), logo: 'assets/logo-symbol.png', image: 'assets/card-rnd.svg', external: 'https://hub.biosenseslabs.com/',
      description: 'Studies and research operations: patients, recruitment, scheduling, SOP execution, templates, financials and reports. Opens in a new tab with its own sign-in.', load: () => import('../apps/rnd/index.js') },
    { route: 'acculab', module: 'acculab', title: 'Acculab', icon: icon('acculab'), image: 'assets/card-acculab.svg', external: 'https://acculab.me/landing-page',
      description: 'The Acculab laboratory system. Opens in a new tab with its own sign-in.', load: () => import('../apps/rnd/index.js') },
    { route: 'admin', module: 'admin', title: 'Administration', icon: icon('admin'), image: 'assets/card-admin.svg',
      description: 'User accounts, roles and permissions, audit trail and data migration from the old apps.', load: () => import('../apps/admin/index.js?v=2026.12.28-5') }
];

const root = document.getElementById('root');
let current = { route: null, cleanup: null };

// ---------- Sign-in / setup screens ----------
const loginAside = () => `<div class="login-aside">
    <div class="la-brand"><img src="assets/logo.jpg" alt=""><span>BioSenses</span></div>
    <div class="la-text"><h2>Everything in one place.</h2><p>Referrals, loyalty, inventory and communication. One login, one place, always in sync.</p>
        <ul><li>🧪 Referral price lists &amp; calculator</li><li>⭐ Athar loyalty program</li><li>📦 Stock, orders &amp; invoices</li><li>💬 WhatsApp messages</li></ul></div>
    <div class="la-foot">Science you can trust. Care you can feel.</div>
</div>`;
async function renderLogin() {
    current.cleanup && current.cleanup(); current = { route: null, cleanup: null };
    const initialized = await isInitialized();
    if (!initialized) return renderSetup();
    root.innerHTML = `
        <div class="login-wrap">${loginAside()}<div class="login-main"><form class="login-card" id="login-form">
            <img class="logo" src="assets/logo.jpg" alt="BioSenses">
            <h1>Welcome back</h1><p class="sub">Sign in to the BioSenses Portal</p>
            ${session.error ? `<div class="notice">${esc(session.error)}</div>` : ''}
            <div class="field"><label>Username or email</label><input id="login-id" autocomplete="username" required></div>
            <div class="field"><label>Password</label><input id="login-pw" type="password" autocomplete="current-password" required></div>
            <div class="form-error" hidden></div>
            <button class="btn btn-primary" type="submit">Sign in</button>
            <div style="text-align:center;margin-top:14px"><button type="button" class="btn btn-link" id="forgot">Forgot password?</button></div>
        </form></div></div>`;
    const err = root.querySelector('.form-error');
    root.querySelector('#login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type=submit]');
        btn.disabled = true; btn.textContent = 'Signing in…'; err.hidden = true;
        const msg = await login(root.querySelector('#login-id').value, root.querySelector('#login-pw').value);
        if (msg) { err.textContent = msg; err.hidden = false; btn.disabled = false; btn.textContent = 'Sign in'; }
    });
    root.querySelector('#forgot').addEventListener('click', async () => {
        const id = root.querySelector('#login-id').value.trim();
        if (!id) { err.textContent = 'Type your username or email first.'; err.hidden = false; return; }
        try { await resetPassword(id); toast('If the account exists, a reset link was sent to its email.', 'info', 5000); }
        catch (e) { err.textContent = e.message; err.hidden = false; }
    });
}

function renderSetup() {
    root.innerHTML = `
        <div class="login-wrap">${loginAside()}<div class="login-main"><form class="login-card" id="setup-form">
            <img class="logo" src="assets/logo.jpg" alt="BioSenses">
            <h1>First-time setup</h1><p class="sub">Create the administrator account. This screen appears only once.</p>
            <div class="notice notice-info">This account becomes <b>Super Admin</b>: it can do everything, including managing users and roles.</div>
            <div class="field"><label>Username</label><input id="su-user" value="Admin" required></div>
            <div class="field"><label>Email <span class="muted">(optional, needed for "Forgot password?")</span></label><input id="su-email" type="email" placeholder="you@example.com"></div>
            <div class="field"><label>Password</label><input id="su-pw" type="password" autocomplete="new-password" required></div>
            <div class="field"><label>Repeat password</label><input id="su-pw2" type="password" autocomplete="new-password" required></div>
            <div class="form-error" hidden></div>
            <button class="btn btn-primary" type="submit">Create administrator account</button>
        </form></div></div>`;
    const err = root.querySelector('.form-error');
    root.querySelector('#setup-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const u = root.querySelector('#su-user').value.trim();
        const em = root.querySelector('#su-email').value.trim();
        const p1 = root.querySelector('#su-pw').value, p2 = root.querySelector('#su-pw2').value;
        err.hidden = true;
        if (!u) { err.textContent = 'Enter a username.'; err.hidden = false; return; }
        if (p1 !== p2) { err.textContent = 'The two passwords are different.'; err.hidden = false; return; }
        if (p1.length < MIN_PASSWORD) { err.textContent = `Use at least ${MIN_PASSWORD} characters.`; err.hidden = false; return; }
        const btn = e.target.querySelector('button[type=submit]');
        btn.disabled = true; btn.textContent = 'Creating…';
        try {
            await runFirstTimeSetup(u, p1, em);
            toast(`Welcome, ${u}! Your administrator account is ready.`, 'ok', 5000);
        } catch (ex) {
            console.error(ex);
            const c = ex.code || '';
            err.textContent = c === 'auth/operation-not-allowed' ? 'Email/Password sign-in is not turned on in Firebase (Authentication → Sign-in method).'
                : c === 'auth/email-already-in-use' ? 'This sign-in already exists in Firebase Authentication. Remove it there or use another username/email.'
                : c === 'PERMISSION_DENIED' || /permission/i.test(ex.message) ? 'The database refused the write. Paste the rules from database.rules.json into Firebase (Realtime Database → Rules).'
                : (ex.message || 'Setup failed.');
            err.hidden = false; btn.disabled = false; btn.textContent = 'Create administrator account';
        }
    });
}

// ---------- Signed-in layout ----------
function visibleApps() { return APPS.filter(a => can(a.module, 'view')); }

function renderShell() {
    const u = session.user;
    const navItem = (route, icon, title) => {
        const ext = (APPS.find(a => a.route === route) || {}).external;
        // Apps that live on their own website open in a new browser tab.
        return ext
            ? `<a href="${esc(ext)}" target="_blank" rel="noopener" data-route="${route}" title="Opens in a new tab"><span class="nav-ico">${icon}</span><span>${esc(title)}</span><span class="nav-ext">↗</span></a>`
            : `<a href="#/${route}" data-route="${route}"><span class="nav-ico">${icon}</span><span>${esc(title)}</span></a>`;
    };
    root.innerHTML = `
        <div class="shell">
            <aside class="sidebar" id="sidebar">
                <a class="brand" href="#/home"><img src="assets/logo.jpg" alt=""><div><b>BioSenses</b><span>Portal</span></div></a>
                <nav class="nav" id="nav">
                    <div class="nav-label">Menu</div>
                    ${navItem('home', icon('home'), 'Home')}
                    ${visibleApps().filter(a => a.route !== 'admin').map(a => navItem(a.route, a.icon, a.title)).join('')}
                    ${visibleApps().some(a => a.route === 'admin') ? `<div class="nav-label">Settings</div>${navItem('admin', icon('admin'), 'Administration')}` : ''}
                </nav>
                <div class="side-user">
                    <div class="avatar">${esc((u.username || '?')[0].toUpperCase())}</div>
                    <div class="who"><b>${esc(u.username)}</b><span>${esc(roleName(u.role))}</span></div>
                    <div class="menu"><button class="icon-btn" id="user-menu-btn" title="Account">⋯</button>
                        <div class="menu-list menu-up" id="user-menu" hidden>
                            <button data-um="password">🔑 Change my password</button>
                            <button data-um="logout">↩ Sign out</button>
                        </div>
                    </div>
                </div>
            </aside>
            <div class="side-backdrop" id="side-backdrop"></div>
            <div class="main-col">
                <header class="mobilebar"><button class="icon-btn" id="menu-toggle" title="Menu">☰</button><a class="brand" href="#/home"><img src="assets/logo.jpg" alt=""><b>BioSenses Portal</b></a></header>
                <main class="page" id="page"></main>
                <footer class="foot">© ${new Date().getFullYear()} BioSenses Medical Labs · Science you can trust. Care you can feel.</footer>
            </div>
        </div>`;
    const menu = root.querySelector('#user-menu');
    root.querySelector('#user-menu-btn').addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; });
    document.addEventListener('click', () => { menu.hidden = true; });
    menu.addEventListener('click', e => {
        const a = e.target.dataset.um;
        if (a === 'logout') logout();
        if (a === 'password') changeOwnPassword();
    });
    const side = root.querySelector('#sidebar'), bd = root.querySelector('#side-backdrop');
    const close = () => { side.classList.remove('open'); bd.classList.remove('open'); };
    root.querySelector('#menu-toggle').addEventListener('click', () => { side.classList.add('open'); bd.classList.add('open'); });
    bd.addEventListener('click', close);
    root.querySelector('#nav').addEventListener('click', e => { if (e.target.closest('a')) close(); });
    startDropdowns();   // Administration → Dropdown lists
    watchApprovals();
}

// Super Admin: number of leave and overtime requests waiting for approval, shown on the menu item.
// Everyone else: number of updates on their own requests (approved, rejected, paid…) since they last opened Leaves & Overtime,
// with a message once after signing in.
let approvalWatch = null, updatesToldFor = '';
function watchApprovals() {
    approvalWatch && approvalWatch.forEach(u => u()); approvalWatch = null;
    if (!root.querySelector('#nav a[data-route="hr"]')) return;
    if (!isSuperAdmin()) return watchMyUpdates();
    const counts = { leaves: 0, overtime: 0 };
    const paint = () => {
        const a = root.querySelector('#nav a[data-route="hr"]'); if (!a) return;
        let b = a.querySelector('.nav-badge'); const n = counts.leaves + counts.overtime;
        if (!n) { if (b) b.remove(); return; }
        if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; a.appendChild(b); }
        b.textContent = n; b.title = `${n} request${n === 1 ? '' : 's'} waiting for approval`;
    };
    const count = (v) => Object.values(v || {}).reduce((s, recs) => s + Object.values(recs || {}).filter(x => x && x.status === 'pending').length, 0);
    approvalWatch = ['leaves', 'overtime'].map(k => onValue(r(`apps/hr/${k}`), s => { counts[k] = count(s.val()); paint(); }, () => {}));
}

function watchMyUpdates() {
    const me = session.user && session.user.key, name = session.user && session.user.username;
    if (!me) return;
    const data = { leaves: null, overtime: null, seen: null };
    const paint = () => {
        if (data.leaves === null || data.overtime === null || data.seen === null) return;
        const ups = hrUpdates(data.leaves, data.overtime, data.seen, name), n = ups.length;
        const a = root.querySelector('#nav a[data-route="hr"]'); if (!a) return;
        let b = a.querySelector('.nav-badge');
        if (!n) { if (b) b.remove(); return; }
        if (!b) { b = document.createElement('span'); b.className = 'nav-badge nav-badge-info'; a.appendChild(b); }
        b.textContent = n; b.title = `${n} update${n === 1 ? '' : 's'} on your leave and overtime requests`;
        // once per sign-in, and not while the person is already looking at Leaves & Overtime
        if (updatesToldFor !== me && !location.hash.startsWith('#/hr')) {
            updatesToldFor = me;
            toast(n === 1 ? `${ups[0].title}: ${ups[0].text}. Open Leaves & Overtime for details.` : `You have ${n} updates on your leave and overtime requests (latest: ${ups[0].title.toLowerCase()}). Open Leaves & Overtime to see them.`, 'info', 9000);
        }
    };
    const on = (path, key, empty) => onValue(r(path), s => { data[key] = s.val() || empty; paint(); }, () => { data[key] = empty; paint(); });
    approvalWatch = [on(`apps/hr/leaves/${me}`, 'leaves', {}), on(`apps/hr/overtime/${me}`, 'overtime', {}), on(`apps/hr/seen/${me}`, 'seen', 0)];
}

function changeOwnPassword() {
    formModal({
        title: 'Change my password', size: 'sm', saveLabel: 'Change password',
        fields: [
            { key: 'current', label: 'Current password', type: 'password', required: true, span: 3 },
            { key: 'next', label: 'New password', type: 'password', required: true, span: 3, help: `At least ${MIN_PASSWORD} characters.` },
            { key: 'again', label: 'Repeat new password', type: 'password', required: true, span: 3 }
        ],
        onSave: async (d) => {
            if (d.next !== d.again) return 'The new passwords are different.';
            if (d.next.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
            try {
                const user = auth.currentUser;
                await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, d.current));
                await updatePassword(user, d.next);
                toast('Your password was changed.');
            } catch (e) {
                return e.code === 'auth/invalid-credential' || e.code === 'auth/wrong-password' ? 'The current password is not correct.' : (e.message || 'Could not change the password.');
            }
        }
    });
}

async function route() {
    if (!session.user) return;
    const name = (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'home';
    if (!root.querySelector('#page')) renderShell();
    if (current.route === name) return;
    current.cleanup && current.cleanup();
    current = { route: name, cleanup: null };
    root.querySelectorAll('#nav a').forEach(a => a.classList.toggle('active', a.dataset.route === name));
    const page = root.querySelector('#page');
    window.scrollTo(0, 0);
    if (name === 'home') { const m = await import('../apps/home/index.js'); current.cleanup = m.mount(page, { apps: visibleApps() }); return; }
    const appDef = APPS.find(a => a.route === name);
    if (!appDef || !can(appDef.module, 'view')) { toast('You do not have access to that page.', 'warn'); location.hash = '#/home'; return; }
    page.innerHTML = '<div class="empty"><p>Loading…</p></div>';
    try {
        const m = await appDef.load();
        if (current.route !== name) return;
        current.cleanup = m.mount(page, { app: appDef }) || null;
    } catch (e) {
        console.error(e);
        page.innerHTML = `<div class="card"><b>This page could not load.</b><p class="muted">${esc(e.message)}</p></div>`;
    }
}

let lastSig = '';
onSessionChange(() => {
    if (!session.ready) return;
    if (!session.user) { lastSig = ''; renderLogin(); return; }
    if (!session.rolesLoaded) return;
    // Rebuild the layout only when who is signed in or their permissions change.
    const d = session.roles.find(x => x.id === session.user.role);
    const sig = JSON.stringify([session.user.key, session.user.role, session.user.username, d && d.perms]);
    if (sig !== lastSig) {
        lastSig = sig;
        current.cleanup && current.cleanup();
        current = { route: null, cleanup: null };
        renderShell();
        route();
    }
});
window.addEventListener('hashchange', route);
