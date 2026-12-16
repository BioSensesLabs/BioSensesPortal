// Data migration: copy the 4 old Firebase databases into the portal (apps/...).
// Safe to run again: records keep their old IDs, so a second run updates them instead of duplicating,
// and anything created in the portal in the meantime is left alone.
import { r, get, set, update, onValue, runTransaction, bulkUpdate, appPath } from '../../core/firebase.js';
import { session } from '../../core/session.js';
import { esc, fmtDateTime, fmtInt } from '../../core/util.js';
import { toast, confirmBox, badge } from '../../core/ui.js';
import { audit } from '../../core/store.js';
import { transformReferral, transformLoyalty, transformInventory, transformCommunication, proposeSupplierMap } from './transforms.js';

const SOURCES = [
    { key: 'referral', title: 'Referral Manager', url: 'https://lab-referral-pricing-default-rtdb.firebaseio.com', project: 'lab-referral-pricing', levels: 2, run: (src) => transformReferral(src) },
    { key: 'loyalty', title: 'Loyalty', url: 'https://biosenses-loyalty-default-rtdb.firebaseio.com', project: 'biosenses-loyalty', levels: 2, run: (src, o) => transformLoyalty(src, { includeLegacyOnly: o.includeLegacy !== false }) },
    { key: 'inventory', title: 'Lab Inventory', url: 'https://lab-disposables-default-rtdb.firebaseio.com', project: 'lab-disposables', levels: 1, run: (src, o) => transformInventory(src, o.supplierMap) },
    { key: 'communication', title: 'Communication', url: 'https://biosenses-communication-default-rtdb.firebaseio.com', project: 'biosenses-communication', levels: 1, run: (src) => transformCommunication(src) }
];
const LABELS = {
    outTests: 'Referral Out tests', outLabs: 'Referral Out labs', outPrices: 'Referral Out prices', inTests: 'Referral In tests', inLabs: 'Referral In labs', inPrices: 'Referral In prices', inCategories: 'Referral In categories',
    b2cProfiles: 'B2C profiles', b2cEarned: 'B2C points earned', b2cRedeemed: 'B2C redemptions', b2bProfiles: 'B2B profiles', b2bEarned: 'B2B points earned', b2bRedeemed: 'B2B redemptions', archivedProfiles: 'Archived (older list) profiles',
    suppliers: 'Suppliers', disposables: 'Disposables', kits: 'Kits', orders: 'Orders', invoices: 'Invoices', files: 'Invoice/receipt files', templates: 'Templates', log: 'Message log entries'
};

export function mount(body) {
    const state = Object.fromEntries(SOURCES.map(s => [s.key, { src: null, res: null, opts: {}, busy: false }]));
    let history = {};
    body.innerHTML = `
        <div class="notice notice-info"><b>How this works:</b> for each old app, load its data (straight from the old database, or from an exported .json file), check the summary and notes, then copy it in.
        You can run it again later to pick up anything entered in the old apps meanwhile. Records keep their identity, so nothing is duplicated, and data added in the portal is not touched.
        The old databases are only <b>read</b>, never changed.</div>
        <div id="mig-cards"></div>`;
    const unsub = onValue(r(appPath('_migrations')), s => { history = s.val() || {}; draw(); });

    function draw() {
        body.querySelector('#mig-cards').innerHTML = SOURCES.map(s => {
            const st = state[s.key], h = history[s.key];
            return `<div class="card" data-src="${s.key}">
                <div class="card-head"><div><h2>${esc(s.title)}</h2><p>Old project: <code>${esc(s.project)}</code></p></div>
                    <div>${h ? badge(`Copied ${fmtDateTime(h.at)} by ${h.by}`, 'green') : badge('Not copied yet', 'gray')}</div></div>
                <div class="row gap wrap">
                    <button class="btn btn-ghost btn-sm" data-act="live" ${st.busy ? 'disabled' : ''}>☁ Load from old database</button>
                    <label class="btn btn-ghost btn-sm" style="cursor:pointer">📄 Load export file (.json)<input type="file" accept=".json,application/json" data-act="file" hidden></label>
                    ${st.res ? `<button class="btn btn-primary btn-sm" data-act="go" ${st.busy ? 'disabled' : ''}>⬇ Copy into portal</button>` : ''}
                    <span class="muted small" data-status>${esc(st.status || '')}</span>
                </div>
                ${st.busy && st.progress ? `<div class="progress" style="margin-top:10px"><div style="width:${st.progress}%"></div></div>` : ''}
                ${st.res ? summary(s, st) : ''}
                ${h && h.verify ? `<p class="small muted" style="margin-top:8px">Last check after copying: ${Object.entries(h.verify).map(([k, v]) => `${esc(LABELS[k] || k)} ${v.ok ? '✅' : '⚠️'} ${fmtInt(v.found)}/${fmtInt(v.expected)}`).join(' · ')}</p>` : ''}
            </div>`;
        }).join('');
    }

    function summary(s, st) {
        const { counts, issues } = st.res;
        const warns = issues.filter(i => i.level === 'warn');
        const infos = issues.filter(i => i.level !== 'warn');
        let extra = '';
        if (s.key === 'loyalty') extra = `<label class="check small" style="margin-top:8px"><input type="checkbox" data-opt="includeLegacy" ${st.opts.includeLegacy !== false ? 'checked' : ''}> Bring in profiles found only in the older patient list (as archived)</label>`;
        if (s.key === 'inventory' && st.opts.supplierMap) {
            const sm = st.opts.supplierMap;
            extra = `<h4>Supplier matching</h4><p class="muted small">Supplier names used in the price comparison, matched to the supplier list. Change a match if it is wrong.</p>
                <table class="table"><thead><tr><th>Name in comparison / prices</th><th>Becomes</th></tr></thead><tbody>
                ${Object.entries(sm.textMap).map(([txt, target]) => `<tr><td>${esc(txt)}</td><td><select data-map="${esc(txt)}">
                    ${sm.groups.map(g => `<option value="${esc(g.id)}" ${g.id === target ? 'selected' : ''}>${esc(g.name)}${g.aliases.length > 1 ? ' (' + esc(g.aliases.join(' / ')) + ')' : ''}</option>`).join('')}
                    <option value="new:${esc(txt)}" ${target === 'new:' + txt ? 'selected' : ''}>➕ New supplier "${esc(txt)}"</option></select></td></tr>`).join('')}
                </tbody></table>`;
        }
        return `
            <div class="split" style="margin-top:12px">
                <div><h4>What will be copied</h4><table class="table"><tbody>${Object.entries(counts).map(([k, v]) => `<tr><td>${esc(LABELS[k] || k)}</td><td class="num"><b>${fmtInt(v)}</b></td></tr>`).join('')}</tbody></table></div>
                <div><h4>Notes (${issues.length})</h4>
                    ${warns.length ? `<details open><summary><b>${warns.length} to check</b></summary><ul class="small">${warns.slice(0, 60).map(i => `<li>${esc(i.msg)}</li>`).join('')}${warns.length > 60 ? `<li>…and ${warns.length - 60} more</li>` : ''}</ul></details>` : '<p class="muted small">Nothing that needs checking.</p>'}
                    ${infos.length ? `<details><summary>${infos.length} for information</summary><ul class="small">${infos.map(i => `<li>${esc(i.msg)}</li>`).join('')}</ul></details>` : ''}
                    ${s.key === 'loyalty' ? '<p class="small muted">Entries flagged here are copied as they are and listed under Loyalty → "Needs review".</p>' : ''}
                </div>
            </div>${extra}`;
    }

    function analyse(s) {
        const st = state[s.key];
        try {
            if (s.key === 'inventory' && !st.opts.supplierMap) st.opts.supplierMap = proposeSupplierMap(st.src);
            st.res = s.run(st.src, st.opts);
            st.status = 'Ready to copy. Check the notes below first.';
        } catch (e) {
            console.error(e);
            st.res = null; st.status = 'This data could not be read: ' + e.message;
        }
        draw();
    }

    body.addEventListener('change', async e => {
        const card = e.target.closest('[data-src]'); if (!card) return;
        const s = SOURCES.find(x => x.key === card.dataset.src), st = state[s.key];
        if (e.target.dataset.act === 'file') {
            const f = e.target.files[0]; if (!f) return;
            st.status = 'Reading file…'; draw();
            try { st.src = JSON.parse(await f.text()); st.opts = {}; st.origin = `file ${f.name}`; analyse(s); }
            catch (err) { st.status = 'This is not a valid JSON export: ' + err.message; draw(); }
        }
        if (e.target.dataset.opt === 'includeLegacy') { st.opts.includeLegacy = e.target.checked; analyse(s); }
        if (e.target.dataset.map) { st.opts.supplierMap.textMap[e.target.dataset.map] = e.target.value; analyse(s); }
    });

    body.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        const card = b.closest('[data-src]');
        const s = SOURCES.find(x => x.key === card.dataset.src), st = state[s.key];
        if (b.dataset.act === 'live') {
            st.busy = true; st.status = 'Downloading from the old database…'; draw();
            try {
                const res = await fetch(`${s.url}/.json`);
                if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'the old database does not allow reading. Use "Load export file" instead.' : `HTTP ${res.status}`);
                st.src = await res.json(); st.opts = {}; st.origin = 'live database';
                st.busy = false; analyse(s);
            } catch (err) { st.busy = false; st.status = 'Could not download: ' + err.message; draw(); }
        }
        if (b.dataset.act === 'go') copyIn(s);
    });

    async function copyIn(s) {
        const st = state[s.key];
        const { data, counts } = st.res;
        if (!await confirmBox(`Copy ${s.title} into the portal?\n\nExisting migrated records are updated; records created in the portal are kept.`, { ok: 'Copy now', tone: 'primary', title: 'Copy data' })) return;
        st.busy = true; st.progress = 1; st.status = 'Copying…'; draw();
        try {
            const root = appPath(s.key);
            const upd = {};
            const files = [];
            const walk = (obj, path, depth) => {
                Object.entries(obj || {}).forEach(([k, v]) => {
                    if (s.key === 'inventory' && depth === 0 && (k === 'counters' || k === 'files')) return;
                    if (depth + 1 === s.levels) Object.entries(v || {}).forEach(([id, rec]) => { upd[`${path}/${k}/${id}`] = rec; });
                    else walk(v, `${path}/${k}`, depth + 1);
                });
            };
            walk(data, root, 0);
            if (s.key === 'inventory') Object.entries(data.files || {}).forEach(([id, f]) => files.push([`${root}/files/${id}`, f]));
            const total = Object.keys(upd).length + files.length;
            await bulkUpdate(upd, 300, (done) => { st.progress = Math.round(done / total * 100); st.status = `Copying… ${fmtInt(done)} of ${fmtInt(total)}`; draw(); });
            for (let i = 0; i < files.length; i++) {
                await set(r(files[i][0]), files[i][1]);
                st.progress = Math.round((Object.keys(upd).length + i + 1) / total * 100); st.status = `Copying files… ${i + 1} of ${files.length}`; draw();
            }
            if (s.key === 'inventory') {
                for (const [y, c] of Object.entries(data.counters.orderNumber || {}))
                    await runTransaction(r(`${root}/counters/orderNumber/${y}`), cur => Math.max(Number(cur) || 0, Number(c) || 0));
            }
            st.status = 'Checking…'; draw();
            const verify = await verifyCopy(s, data, counts);
            const ok = Object.values(verify).every(v => v.ok);
            await set(r(appPath(`_migrations/${s.key}`)), { at: Date.now(), by: session.user.username, origin: st.origin || '', counts, verify, ok });
            audit('Administration', 'Import', `Migrated ${s.title} from ${s.project} (${Object.entries(counts).map(([k, v]) => `${LABELS[k] || k}: ${v}`).join(', ')})`, s.title);
            st.busy = false; st.status = ok ? 'Done. All records were found in the portal.' : 'Copied, but some counts do not match. See the check below.';
            toast(ok ? `${s.title} copied successfully.` : `${s.title} copied with differences. Please check.`, ok ? 'ok' : 'warn', 6000);
        } catch (err) {
            console.error(err);
            st.busy = false; st.status = 'Copy failed: ' + err.message;
            toast('Copy failed: ' + err.message, 'err', 8000);
        }
        draw();
    }

    async function verifyCopy(s, data, counts) {
        const snap = (await get(r(appPath(s.key)))).val() || {};
        const count = (o) => Object.keys(o || {}).length;
        const out = {};
        const check = (key, expected, found) => { out[key] = { expected, found, ok: found >= expected }; };
        if (s.key === 'referral') {
            ['out', 'in'].forEach(side => {
                const ids = Object.keys(data[side].tests);
                check(side + 'Tests', ids.length, ids.filter(id => snap[side] && snap[side].tests && snap[side].tests[id]).length);
                const labIds = Object.keys(data[side].labs);
                check(side + 'Labs', labIds.length, labIds.filter(id => snap[side] && snap[side].labs && snap[side].labs[id]).length);
            });
        }
        if (s.key === 'loyalty') ['b2c', 'b2b'].forEach(env => ['profiles', 'earned', 'redeemed'].forEach(sec => {
            const ids = Object.keys(data[env][sec]);
            check(env + sec[0].toUpperCase() + sec.slice(1), ids.length, ids.filter(id => snap[env] && snap[env][sec] && snap[env][sec][id]).length);
        }));
        if (s.key === 'inventory' || s.key === 'communication') Object.keys(data).filter(k => k !== 'counters').forEach(sec => {
            const ids = Object.keys(data[sec]);
            check(sec, ids.length, ids.filter(id => snap[sec] && snap[sec][id]).length);
        });
        return out;
    }

    draw();
    return () => unsub();
}
