// R&D Portal: the studies and research system (SOP hub) runs on its own website.
// The menu and the Home card open it straight in a new tab; this page is shown only if someone opens #/rnd directly.
import { esc } from '../../core/util.js';
import { pageHeader } from '../../core/ui.js';

export function mount(el, { app }) {
    const url = app.external;
    el.innerHTML = `${pageHeader({ title: 'R&D Portal', subtitle: 'BioSenses Studies and Research Portal', icon: '🔬' })}
        <div class="card"><div class="rnd-hero">
            <div class="rnd-logo"><img src="${esc(app.logo)}" alt="BioSenses"></div>
            <div style="flex:1;min-width:240px">
                <h2 style="font-size:18px;font-weight:800;margin-bottom:6px">BioSenses Studies and Research Portal</h2>
                <p class="muted" style="margin:0 0 14px">${esc(app.description)}</p>
                <a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener">Open R&amp;D Portal ↗</a>
                <p class="small muted" style="margin-top:10px">${esc(url)}</p>
            </div></div></div>`;
}
