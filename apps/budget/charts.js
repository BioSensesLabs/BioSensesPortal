// Budget · small SVG charts (no library), coloured with the Portal theme.
import { esc } from '../../core/util.js';

export const PALETTE = ['#0a9488', '#05668d', '#7c5cdb', '#e08a00', '#16a36b', '#e5484d', '#0ea5c6', '#b45309', '#64748b', '#c026d3'];
const k = (v) => { const a = Math.abs(v); return a >= 1e6 ? (v / 1e6).toFixed(1) + 'm' : a >= 1e3 ? (v / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v)); };
const money = (v) => (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });

function niceMax(v) {
    if (v <= 0) return 10;
    const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/**
 * Grouped (or stacked) monthly bars with an optional dashed line.
 * bars: [{ name, color, values[] }], line: { name, color, values[] } | null
 */
export function barChart({ labels, bars, line = null, stacked = false, height = 260 }) {
    const W = 760, H = height, L = 46, R = 10, T = 14, B = 30;
    const n = labels.length;
    const tops = labels.map((_, i) => stacked ? bars.reduce((s, b) => s + Math.max(0, b.values[i] || 0), 0) : Math.max(0, ...bars.map(b => b.values[i] || 0)));
    const max = niceMax(Math.max(1, ...tops, ...(line ? line.values : [0])));
    const cw = (W - L - R) / n, y = (v) => T + (H - T - B) * (1 - v / max);
    const grid = [0, .25, .5, .75, 1].map(f => `<line x1="${L}" x2="${W - R}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="#e5edf0"/><text x="${L - 6}" y="${y(max * f) + 4}" text-anchor="end" font-size="11" fill="#7b8a93">${k(max * f)}</text>`).join('');
    let bodies = '';
    labels.forEach((lab, i) => {
        const x0 = L + i * cw;
        if (stacked) {
            let acc = 0; const bw = Math.min(34, cw * .6);
            bars.forEach(b => { const v = Math.max(0, b.values[i] || 0); if (!v) return; bodies += `<rect x="${x0 + (cw - bw) / 2}" y="${y(acc + v)}" width="${bw}" height="${y(acc) - y(acc + v)}" fill="${b.color}"><title>${esc(b.name)} · ${esc(lab)}: ${money(v)}</title></rect>`; acc += v; });
        } else {
            const gw = Math.min(cw * .74, bars.length * 18), bw = gw / bars.length;
            bars.forEach((b, j) => { const v = Math.max(0, b.values[i] || 0); bodies += `<rect x="${x0 + (cw - gw) / 2 + j * bw + 1}" y="${y(v)}" width="${Math.max(2, bw - 2)}" height="${y(0) - y(v)}" rx="3" fill="${b.color}"><title>${esc(b.name)} · ${esc(lab)}: ${money(v)}</title></rect>`; });
        }
        bodies += `<text x="${x0 + cw / 2}" y="${H - 10}" text-anchor="middle" font-size="11" fill="#7b8a93">${esc(lab)}</text>`;
    });
    const ln = line && line.values.some(v => v) ? `<polyline fill="none" stroke="${line.color}" stroke-width="2" stroke-dasharray="5 4" points="${line.values.map((v, i) => `${L + i * cw + cw / 2},${y(v || 0)}`).join(' ')}"/>${line.values.map((v, i) => `<circle cx="${L + i * cw + cw / 2}" cy="${y(v || 0)}" r="3" fill="${line.color}"><title>${esc(line.name)} · ${esc(labels[i])}: ${money(v)}</title></circle>`).join('')}` : '';
    const legend = [...bars.map(b => `<span><i style="background:${b.color}"></i>${esc(b.name)}</span>`), ...(line ? [`<span><i class="dash" style="border-color:${line.color}"></i>${esc(line.name)}</span>`] : [])].join('');
    return `<svg class="bg-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${H}px">${grid}${bodies}${ln}</svg><div class="bg-legend">${legend}</div>`;
}

/** Donut with a centre total and a legend. items: [{ label, value, color? }] */
export function donut(items, { centre = '', sub = '' } = {}) {
    const list = items.filter(x => x.value > 0);
    const total = list.reduce((s, x) => s + x.value, 0);
    if (!total) return '<p class="muted small">Nothing recorded for this period yet.</p>';
    const R = 52, C = 2 * Math.PI * R; let off = 0;
    const segs = list.map((x, i) => { const len = x.value / total * C; const s = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${x.color || PALETTE[i % PALETTE.length]}" stroke-width="22" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"${x.key ? ` data-k="${esc(x.key)}" class="bg-dk"` : ''}><title>${esc(x.label)}: ${money(x.value)} (${Math.round(x.value / total * 100)}%)</title></circle>`; off += len; return s; }).join('');
    return `<div class="bg-donut"><svg viewBox="0 0 140 140" width="140" height="140">${segs}<text x="70" y="68" text-anchor="middle" font-size="17" font-weight="800" fill="#0f2b33">${esc(centre || k(total))}</text><text x="70" y="86" text-anchor="middle" font-size="11" fill="#7b8a93">${esc(sub)}</text></svg>
        <div class="bg-dleg">${list.map((x, i) => `<div${x.key ? ` data-k="${esc(x.key)}" class="bg-dk" title="Open filtered on ${esc(x.label)}"` : ''}><span><i style="background:${x.color || PALETTE[i % PALETTE.length]}"></i>${esc(x.label)}</span><b>${money(x.value)}</b><em>${Math.round(x.value / total * 100)}%</em></div>`).join('')}</div></div>`;
}

/** Horizontal progress bar (used / planned). */
export const meter = (pct, tone) => `<div class="bg-meter"><i style="width:${Math.max(0, Math.min(100, pct))}%;background:${tone}"></i></div>`;
