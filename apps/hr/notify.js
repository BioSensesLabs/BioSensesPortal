// Leaves & Overtime · updates on a person's own requests since they last looked.
// Used by the menu number / sign-in message (core/app.js) and by the "Updates" panel in Leaves & Overtime.
// "Last looked" is apps/hr/seen/<userKey> (a time in ms), written when the person opens Leaves & Overtime.

const fmtD = (iso) => { const d = new Date(String(iso) + 'T00:00:00'); return isNaN(d) ? String(iso || '') : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
const span = (l) => l.duration === 'partial' ? `${fmtD(l.from)}, ${l.hourFrom}–${l.hourTo}` : l.from === l.to ? fmtD(l.from) : `${fmtD(l.from)} – ${fmtD(l.to)}`;
const num = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
const money = (n) => `${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} JOD`;
const list = (v) => Object.entries(v || {}).filter(([, x]) => x && typeof x === 'object').map(([id, x]) => ({ id, ...x }));

/**
 * Decisions and payment changes on one person's requests after `seen`, newest first.
 * Changes the person made themselves (e.g. cancelling their own request) are not included.
 * Returns [{ kind: 'leaves'|'overtime', id, at, tone, title, text }]
 */
export function hrUpdates(leavesOfMe, overtimeOfMe, seen, myName) {
    const since = Number(seen) || 0, me = String(myName || '').toLowerCase(), out = [];
    const byOther = (who) => who && String(who).toLowerCase() !== me;
    list(leavesOfMe).forEach(l => {
        if (!(Number(l.decisionAt) > since) || !byOther(l.decisionBy)) return;
        if (l.status === 'approved') out.push({ kind: 'leaves', id: l.id, at: l.decisionAt, tone: 'green', title: `${l.type} leave approved`,
            text: `${span(l)} · ${num(l.days)} day${Number(l.days) === 1 ? '' : 's'}${l.balanceAfter !== undefined && l.balanceAfter !== null ? ` · ${num(l.balanceAfter)} ${String(l.type).toLowerCase()} days left in ${l.balanceYear}` : ''}${l.decisionNote ? ` · “${l.decisionNote}”` : ''}` });
        else if (l.status === 'rejected') out.push({ kind: 'leaves', id: l.id, at: l.decisionAt, tone: 'red', title: `${l.type} leave rejected`, text: `${span(l)}${l.decisionNote ? ` · Reason: “${l.decisionNote}”` : ''}` });
        else if (l.status === 'cancelled') out.push({ kind: 'leaves', id: l.id, at: l.decisionAt, tone: 'gray', title: `${l.type} leave cancelled`, text: `${span(l)}${l.decisionNote ? ` · “${l.decisionNote}”` : ''}` });
    });
    list(overtimeOfMe).forEach(o => {
        const when = `${fmtD(o.date)}, ${o.start}–${o.end}`;
        if (Number(o.decisionAt) > since && byOther(o.decisionBy)) {
            if (o.status === 'approved') out.push({ kind: 'overtime', id: o.id, at: o.decisionAt, tone: 'green', title: 'Overtime approved',
                text: `${when} · ${num(o.hours)} h${o.amount ? ` · ${money(o.amount)} to be paid` : ''}${o.decisionNote ? ` · “${o.decisionNote}”` : ''}` });
            else if (o.status === 'rejected') out.push({ kind: 'overtime', id: o.id, at: o.decisionAt, tone: 'red', title: 'Overtime rejected', text: `${when}${o.decisionNote ? ` · Reason: “${o.decisionNote}”` : ''}` });
            else if (o.status === 'cancelled') out.push({ kind: 'overtime', id: o.id, at: o.decisionAt, tone: 'gray', title: 'Overtime cancelled', text: when });
        }
        if (o.status === 'approved' && Number(o.payUpdatedAt) > since && byOther(o.payBy) && (o.payStatus === 'paid' || o.payStatus === 'cancelled')) {
            out.push(o.payStatus === 'paid'
                ? { kind: 'overtime', id: o.id, at: o.payUpdatedAt, tone: 'green', title: 'Overtime paid', text: `${when}${o.amount ? ` · ${money(o.amount)}` : ''}${o.paidAt ? ` · paid on ${fmtD(o.paidAt)}` : ''}${o.payRef ? ` · ${o.payRef}` : ''}` }
                : { kind: 'overtime', id: o.id, at: o.payUpdatedAt, tone: 'gray', title: 'Overtime payment cancelled', text: `${when}${o.payNote ? ` · “${o.payNote}”` : ''}` });
        }
    });
    return out.sort((a, b) => b.at - a.at);
}
