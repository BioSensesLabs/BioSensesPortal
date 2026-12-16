// Home: a friendly welcome and the applications this person can open.
import { session, roleName } from '../../core/session.js';
import { esc } from '../../core/util.js';

export function mount(el, { apps }) {
    const hour = new Date().getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const date = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    el.innerHTML = `
        <div class="hero">
            <span class="hero-date">${esc(date)}</span>
            <h1>${hello}, ${esc(session.user.username)} 👋</h1>
            <p>Signed in as ${esc(roleName(session.user.role))}. What would you like to work on today?</p>
        </div>
        <div class="section-title"><h2>Your applications</h2><span class="muted small">${apps.length} available</span></div>
        ${apps.length ? `<div class="apps-grid">${apps.map(a => `
            <a class="app-card" href="${a.external ? esc(a.external) : `#/${a.route}`}"${a.external ? ' target="_blank" rel="noopener"' : ''}>
                <div class="img" style="${a.image ? `background-image:url('${a.image}')` : 'background:linear-gradient(135deg,#12b3a1,#05668d)'}"><span class="app-ico">${a.logo ? `<img src="${esc(a.logo)}" alt="">` : a.icon}</span></div>
                <div class="body"><h3>${esc(a.title)}</h3><p>${esc(a.description)}</p></div>
                <div class="go">${a.external ? 'Open in a new tab <span>↗</span>' : 'Open <span>→</span>'}</div>
            </a>`).join('')}</div>`
        : `<div class="card"><b>You do not have access to any application yet.</b><p class="muted">Ask the Administrator to give your role access.</p></div>`}`;
}
