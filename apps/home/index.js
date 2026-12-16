// Home: the applications this person can open.
import { session, roleName } from '../../core/session.js';
import { esc } from '../../core/util.js';

export function mount(el, { apps }) {
    const hour = new Date().getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    el.innerHTML = `
        <div class="page-head"><div class="page-title"><div>
            <h1>${hello}, ${esc(session.user.username)}</h1>
            <p>Signed in as ${esc(roleName(session.user.role))}. Choose an application below.</p>
        </div></div></div>
        ${apps.length ? `<div class="apps-grid">${apps.map(a => `
            <a class="app-card" href="#/${a.route}">
                <div class="img" style="${a.image ? `background-image:url('${a.image}')` : 'display:grid;place-items:center;font-size:54px;background:linear-gradient(135deg,#eff6ff,#ede9fe)'}">${a.image ? '' : a.icon}</div>
                <div class="body"><h3>${a.icon} ${esc(a.title)}</h3><p>${esc(a.description)}</p></div>
                <div class="go">Open →</div>
            </a>`).join('')}</div>`
        : `<div class="card"><b>You do not have access to any application yet.</b><p class="muted">Ask the Administrator to give your role access.</p></div>`}`;
}
