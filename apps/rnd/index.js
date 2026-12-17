// Apps that live on their own website (R&D Portal, Acculab).
// The menu and the Home card open them straight in a new tab; this page is shown only if someone opens the address directly.
import { esc } from '../../core/util.js';
import { pageHeader } from '../../core/ui.js';

const SUBTITLE = { rnd: 'BioSenses Studies and Research Portal', acculab: 'Acculab laboratory system' };

export function mount(el, { app }) {
    const url = app.external;
    const sub = SUBTITLE[app.route] || app.title;
    el.innerHTML = `${pageHeader({ title: app.title, subtitle: sub, icon: app.icon })}
        <div class="card"><div class="rnd-hero">
            <div class="rnd-logo">${app.logo ? `<img src="${esc(app.logo)}" alt="">` : `<span class="page-icon" style="width:70px;height:70px">${app.icon}</span>`}</div>
            <div style="flex:1;min-width:240px">
                <h2 style="font-size:18px;font-weight:800;margin-bottom:6px">${esc(sub)}</h2>
                <p class="muted" style="margin:0 0 14px">${esc(app.description)}</p>
                <a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener">Open ${esc(app.title)} ↗</a>
                <p class="small muted" style="margin-top:10px">${esc(url)}</p>
            </div></div></div>`;
}
