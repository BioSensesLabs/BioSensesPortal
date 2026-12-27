// Database backup & restore (Super Admin only).
// "Back up now" reads the whole central database into one .json file and saves it to this computer
// and, if set up, to a Google Drive folder. "Restore" reads such a file back, after a preview,
// a typed confirmation and an automatic safety backup of the current data.
// Note: files kept in Firebase Storage (if Storage is used) are not part of the database, so they are not in the backup.
import { r, get, set, update, push, onValue } from '../../core/firebase.js';
import { session, actor } from '../../core/session.js';
import { esc, fmtDateTime, fmtInt, downloadBlob } from '../../core/util.js';
import { toast, confirmBox, badge, modal } from '../../core/ui.js';
import { audit } from '../../core/store.js';

const FORMAT = 'biosenses-portal-backup';
const MOD = 'Administration';
const CFG_PATH = 'backups/config';
const HIST_PATH = 'backups/history';
const RULES_MSG = 'The database refused to save this. Publish the latest database.rules.json in Firebase → Realtime Database → Rules, then try again.';

// What a backup contains, and how each part can be restored.
const PARTS = [
    { key: 'referral', path: 'apps/referral', label: 'Referral Manager', group: 'apps' },
    { key: 'loyalty', path: 'apps/loyalty', label: 'Loyalty', group: 'apps' },
    { key: 'inventory', path: 'apps/inventory', label: 'Lab Inventory', group: 'apps' },
    { key: 'communication', path: 'apps/communication', label: 'Communication', group: 'apps' },
    { key: 'hr', path: 'apps/hr', label: 'Leaves & Overtime', group: 'apps' },
    { key: 'review', path: 'apps/review', label: 'Performance Review', group: 'apps' },
    { key: 'budget', path: 'apps/budget', label: 'Budget', group: 'apps' },
    { key: 'resources', path: 'apps/resources', label: 'Resource Center', group: 'apps' },
    { key: 'audit', path: 'apps/audit', label: 'Audit trail', group: 'audit' },
    { key: 'migrations', path: 'apps/_migrations', label: 'Migration records', group: 'apps' },
    { key: 'roles', path: 'roles', label: 'Roles & permissions', group: 'accounts' },
    { key: 'users', path: 'users', label: 'User accounts', group: 'accounts' },
    { key: 'uidIndex', path: 'uidIndex', label: 'Sign-in links', group: 'accounts', hidden: true },
    { key: 'loginIndex', path: 'loginIndex', label: 'Username index', group: 'accounts', hidden: true },
    { key: 'setup', path: 'setup', label: 'Setup', group: 'system', hidden: true }
];

// Number of records in a part: a "record" is an entry that holds at least one plain value (text, number…).
function countRecords(val) {
    if (!val || typeof val !== 'object') return 0;
    const vals = Object.values(val);
    if (vals.some(x => x === null || typeof x !== 'object')) return 1;
    return vals.reduce((n, x) => n + countRecords(x), 0);
}
const fmtSize = (b) => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const stampName = (d = new Date()) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
};

// ---------------- Google Drive (optional) ----------------
// Uses Google's sign-in popup; the app can only see the files it creates itself (drive.file).
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
let gisLoaded = null;
let driveToken = null; // { token, exp }
function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.oauth2) return Promise.resolve();
    if (gisLoaded) return gisLoaded;
    gisLoaded = new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
        s.onload = () => res(); s.onerror = () => { gisLoaded = null; rej(new Error('Could not load Google sign-in. Check the internet connection.')); };
        document.head.appendChild(s);
    });
    return gisLoaded;
}
async function getDriveToken(clientId) {
    if (driveToken && driveToken.exp > Date.now() + 60000) return driveToken.token;
    await loadGis();
    return new Promise((res, rej) => {
        const client = window.google.accounts.oauth2.initTokenClient({
            client_id: clientId, scope: DRIVE_SCOPE,
            callback: (resp) => {
                if (resp && resp.access_token) { driveToken = { token: resp.access_token, exp: Date.now() + (Number(resp.expires_in) || 3000) * 1000 }; res(resp.access_token); }
                else rej(new Error((resp && (resp.error_description || resp.error)) || 'Google sign-in was cancelled.'));
            },
            error_callback: (e) => rej(new Error(e && e.type === 'popup_closed' ? 'Google sign-in window was closed.' : 'Google sign-in failed (' + ((e && e.type) || 'unknown') + ').'))
        });
        client.requestAccessToken({ prompt: driveToken ? '' : 'consent' });
    });
}
async function driveFetch(token, url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
    if (!res.ok) {
        let msg = res.status + ' ' + res.statusText;
        try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) { /* keep status */ }
        throw new Error('Google Drive: ' + msg);
    }
    return res;
}
async function ensureFolder(token, cfg) {
    if (cfg.driveFolderId) {
        try {
            const f = await (await driveFetch(token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cfg.driveFolderId)}?fields=id,trashed`)).json();
            if (f && f.id && !f.trashed) return f.id;
        } catch (e) { /* folder gone: make a new one */ }
    }
    const name = (cfg.driveFolderName || 'BioSenses Portal Backups').trim();
    const created = await (await driveFetch(token, 'https://www.googleapis.com/drive/v3/files?fields=id', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' })
    })).json();
    try { await update(r(CFG_PATH), { driveFolderId: created.id, driveFolderName: name }); } catch (e) { /* folder still used for this backup */ }
    return created.id;
}
async function uploadToDrive(token, folderId, fileName, blob) {
    const init = await driveFetch(token, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json', 'X-Upload-Content-Length': String(blob.size) },
        body: JSON.stringify({ name: fileName, parents: [folderId], mimeType: 'application/json' })
    });
    const loc = init.headers.get('Location');
    if (!loc) throw new Error('Google Drive did not accept the upload.');
    const res = await fetch(loc, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: blob });
    if (!res.ok) throw new Error('Google Drive upload failed (' + res.status + ').');
    return res.json();
}

// ---------------- Building and reading backups ----------------
async function buildBackup(onStep, kind = 'manual') {
    const data = {}, counts = {}, notRead = [];
    for (const p of PARTS) {
        onStep && onStep(`Reading ${p.label}…`);
        try {
            const snap = await get(r(p.path));
            const v = snap.exists() ? snap.val() : null;
            data[p.path] = v;
            counts[p.key] = countRecords(v);
        } catch (e) {
            // Not allowed by the database rules (for example, the latest rules are not published yet).
            notRead.push(p.key);
        }
    }
    if (!Object.keys(data).length) throw new Error('Nothing could be read. Check that the latest database rules are published.');
    const created = new Date();
    const payload = {
        format: FORMAT, version: 1, project: 'biosensesportal',
        createdAt: created.getTime(), createdAtText: created.toString(), createdBy: actor(),
        counts, notRead, data
    };
    const text = JSON.stringify(payload);
    return { payload, notRead, blob: new Blob([text], { type: 'application/json' }), fileName: `BioSenses_Portal_backup_${stampName(created)}${kind === 'safety' ? '_before_restore' : ''}.json`, counts };
}

function parseBackup(text) {
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error('This file is not a valid backup (it is not readable JSON).'); }
    if (!j || j.format !== FORMAT || !j.data || typeof j.data !== 'object') throw new Error('This file is not a BioSenses Portal backup.');
    return j;
}

// ---------------- Page ----------------
export function mount(body) {
    let cfg = {}, history = {}, busy = false, status = '';
    body.innerHTML = `<div id="bk-root"></div>`;
    const u1 = onValue(r(CFG_PATH), s => { cfg = s.val() || {}; draw(); }, () => {});
    const u2 = onValue(r(HIST_PATH), s => { history = s.val() || {}; draw(); }, () => {});

    function draw() {
        const list = Object.entries(history).map(([id, h]) => ({ id, ...h })).sort((a, b) => (b.at || 0) - (a.at || 0));
        const driveOn = !!cfg.googleClientId;
        body.querySelector('#bk-root').innerHTML = `
        <div class="notice notice-info"><b>Backups</b> save a complete copy of the portal database (all apps, roles, users and the audit trail) in one <code>.json</code> file.
            Keep them somewhere safe: they contain customer names and phone numbers. Passwords are not in the database, so they are never in a backup.</div>
        <div class="card">
            <div class="card-head"><div><h2>Back up now</h2><p>Takes a few seconds. ${driveOn ? 'Saves to this computer and to Google Drive.' : 'Saves to this computer.'}</p></div></div>
            <div class="row gap wrap">
                <label class="check"><input type="checkbox" id="bk-to-pc" checked> Download to this computer</label>
                <label class="check" ${driveOn ? '' : 'title="Set up Google Drive below first"'}><input type="checkbox" id="bk-to-drive" ${driveOn ? 'checked' : 'disabled'}> Save to Google Drive${driveOn && cfg.driveFolderName ? ` (folder “${esc(cfg.driveFolderName)}”)` : ''}</label>
                <button class="btn btn-primary right" id="bk-go" ${busy ? 'disabled' : ''}>💾 Back up now</button>
            </div>
            ${status ? `<p class="small muted" style="margin-top:10px" id="bk-status">${esc(status)}</p>` : ''}
        </div>
        <div class="card">
            <div class="card-head"><div><h2>Backup history</h2><p>Backups taken from this screen.</p></div></div>
            ${list.length ? `<div class="dt-scroll"><table class="table"><thead><tr><th>Date</th><th>By</th><th>Size</th><th>Saved to</th><th>Records</th><th></th></tr></thead><tbody>
                ${list.slice(0, 50).map(h => `<tr>
                    <td>${esc(fmtDateTime(h.at))}</td><td>${esc(h.by || '')}</td><td>${esc(fmtSize(h.size || 0))}</td>
                    <td>${h.pc ? badge('This computer', 'gray') : ''} ${h.driveLink ? `<a href="${esc(h.driveLink)}" target="_blank" rel="noopener">${badge('Google Drive', 'green')}</a>` : ''} ${h.driveError ? badge('Drive failed', 'red') : ''}</td>
                    <td class="small muted">${esc(Object.entries(h.counts || {}).filter(([k, v]) => v && !(PARTS.find(p => p.key === k) || {}).hidden).map(([k, v]) => `${(PARTS.find(p => p.key === k) || { label: k }).label} ${fmtInt(v)}`).join(' · '))}</td>
                    <td>${h.kind === 'safety' ? badge('Before restore', 'amber') : ''}</td></tr>`).join('')}
            </tbody></table></div>` : '<p class="muted small">No backups yet.</p>'}
        </div>
        <div class="card">
            <div class="card-head"><div><h2>Restore from a backup file</h2><p>Puts the data from a backup file back into the portal. You will see what is in the file and choose what to restore before anything changes.</p></div></div>
            <label class="btn btn-ghost" style="cursor:pointer">📂 Choose backup file (.json)<input type="file" id="bk-file" accept=".json,application/json" hidden></label>
        </div>
        <div class="card">
            <div class="card-head"><div><h2>Google Drive (optional)</h2><p>${driveOn ? badge('Set up', 'green') + ' Backups can also be saved to Google Drive.' : 'Not set up. Backups are saved to this computer only.'}</p></div>
                <button class="btn btn-ghost btn-sm" id="bk-drive-setup">${driveOn ? 'Change' : 'Set up'}</button></div>
            <p class="small muted">You need a free Google sign-in ID (an “OAuth client ID”) for this website from Google Cloud Console. See the README for the 5-minute steps.
                The portal can only see the backup files it creates in your Drive, nothing else.</p>
        </div>`;
    }

    body.addEventListener('click', async (e) => {
        if (e.target.closest('#bk-go')) return backupNow();
        if (e.target.closest('#bk-drive-setup')) return driveSetup();
    });
    body.addEventListener('change', async (e) => {
        if (e.target.id === 'bk-file' && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; restoreFromFile(f); }
    });

    const setStatus = (s) => { status = s; const el = body.querySelector('#bk-status'); if (el) el.textContent = s; else draw(); };

    async function takeBackup({ toPc, toDrive, kind = 'manual' }) {
        const b = await buildBackup(setStatus, kind);
        const rec = { at: b.payload.createdAt, by: actor(), size: b.blob.size, counts: b.counts, fileName: b.fileName, kind, pc: !!toPc };
        if (toPc) downloadBlob(b.blob, b.fileName);
        if (toDrive) {
            try {
                setStatus('Saving to Google Drive…');
                const token = await getDriveToken(cfg.googleClientId);
                const folderId = await ensureFolder(token, cfg);
                const f = await uploadToDrive(token, folderId, b.fileName, b.blob);
                rec.driveFileId = f.id; rec.driveLink = f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`;
            } catch (err) {
                rec.driveError = String(err.message || err).slice(0, 300);
            }
        }
        try { await push(r(HIST_PATH), rec); } catch (e) { rec.historyError = true; }
        audit(MOD, kind === 'safety' ? 'Safety backup before restore' : 'Backup', `${b.fileName} · ${fmtSize(b.blob.size)}${rec.driveLink ? ' · Google Drive' : ''}`);
        rec.notRead = b.notRead;
        return rec;
    }

    async function backupNow() {
        if (busy) return;
        const toPc = body.querySelector('#bk-to-pc').checked;
        const toDrive = body.querySelector('#bk-to-drive').checked && !!cfg.googleClientId;
        if (!toPc && !toDrive) return toast('Choose where to save the backup.', 'warn');
        busy = true; status = 'Starting…'; draw();
        try {
            const rec = await takeBackup({ toPc, toDrive });
            status = `Backup finished: ${rec.fileName} (${fmtSize(rec.size)}).` + (rec.driveError ? ` Google Drive failed: ${rec.driveError}` : rec.driveLink ? ' Saved to Google Drive too.' : '')
                + (rec.historyError ? ' (It could not be added to the history below: publish the latest database rules.)' : '')
                + (rec.notRead && rec.notRead.length ? ` Not included (not allowed by the database rules — publish the latest rules): ${rec.notRead.map(k => PARTS.find(p => p.key === k).label).join(', ')}.` : '');
            toast(rec.driveError ? 'Backup saved, but Google Drive failed.' : 'Backup finished.', rec.driveError ? 'warn' : 'ok');
        } catch (err) {
            status = 'Backup failed: ' + (err.message || err);
            toast('Backup failed.', 'error');
        } finally { busy = false; draw(); }
    }

    function driveSetup() {
        const m = modal({
            title: 'Google Drive for backups', size: 'md',
            body: `<div>
                <div class="field"><label>Google OAuth client ID</label><input id="gd-id" type="text" placeholder="1234567890-abc….apps.googleusercontent.com" value="${esc(cfg.googleClientId || '')}"></div>
                <div class="field"><label>Folder name in Google Drive</label><input id="gd-folder" type="text" value="${esc(cfg.driveFolderName || 'BioSenses Portal Backups')}"></div>
                <p class="small muted">The folder is created in the Google Drive of whoever signs in with Google the first time a backup is saved there.</p>
                <p class="form-error" id="gd-err" hidden></p></div>`,
            footer: `${cfg.googleClientId ? '<button class="btn btn-ghost" data-x="off">Turn off</button>' : ''}<button class="btn btn-ghost" data-x="cancel">Cancel</button><button class="btn btn-primary" data-x="save">Save</button>`
        });
        m.el.addEventListener('click', async (e) => {
            const x = e.target.closest('[data-x]'); if (!x) return;
            if (x.dataset.x === 'cancel') return m.close();
            if (x.dataset.x === 'off') {
                try { await set(r(CFG_PATH), null); } catch (e2) { const er = m.el.querySelector('#gd-err'); er.textContent = RULES_MSG; er.hidden = false; return; }
                audit(MOD, 'Google Drive backups turned off', ''); driveToken = null; m.close(); return toast('Google Drive turned off.');
            }
            const id = m.el.querySelector('#gd-id').value.trim(), folder = m.el.querySelector('#gd-folder').value.trim() || 'BioSenses Portal Backups';
            const err = m.el.querySelector('#gd-err');
            if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) { err.textContent = 'This does not look like a Google OAuth client ID (it ends with .apps.googleusercontent.com).'; err.hidden = false; return; }
            const patch = { googleClientId: id, driveFolderName: folder };
            if (folder !== cfg.driveFolderName) patch.driveFolderId = null;
            try { await update(r(CFG_PATH), patch); } catch (e2) { err.textContent = RULES_MSG; err.hidden = false; return; }
            driveToken = null;
            audit(MOD, 'Google Drive backups set up', folder);
            m.close(); toast('Google Drive is set up.');
        });
    }

    async function restoreFromFile(file) {
        let bk;
        try { bk = parseBackup(await file.text()); } catch (err) { return toast(err.message, 'error', 6000); }
        const present = PARTS.filter(p => !p.hidden && Object.prototype.hasOwnProperty.call(bk.data, p.path));
        const m = modal({
            title: 'Restore from backup', size: 'lg',
            body: `<div class="kv" style="margin-bottom:14px">
                    <div><div class="k">Backup taken</div><div>${esc(fmtDateTime(bk.createdAt))}</div></div>
                    <div><div class="k">Taken by</div><div>${esc(bk.createdBy || '—')}</div></div></div>
                <p class="small">Choose what to restore. <b>App data replaces what is in the portal now</b> for each app you tick (records added since the backup are removed).</p>
                <div class="dt-scroll"><table class="table"><thead><tr><th></th><th>Part</th><th>In backup</th><th>What restore does</th></tr></thead><tbody>
                ${present.map(p => `<tr><td><input type="checkbox" style="width:auto" data-part="${p.key}" ${p.group === 'apps' && p.key !== 'migrations' ? 'checked' : ''}></td>
                    <td><b>${esc(p.label)}</b></td><td>${fmtInt((bk.counts || {})[p.key] ?? countRecords(bk.data[p.path]))}</td>
                    <td class="small muted">${p.group === 'apps' ? 'Replaced with the backup' : p.group === 'audit' ? 'Missing entries added back (the trail is never overwritten)' : p.key === 'users' ? 'Accounts in the backup are put back (with their sign-in links); accounts created since are kept' : 'Replaced with the backup'}</td></tr>`).join('')}
                </tbody></table></div>
                <div class="notice" style="margin-top:14px">Before restoring, a <b>safety backup</b> of the current data is downloaded to this computer automatically, so you can undo.</div>
                <div class="field"><label>Type <b>RESTORE</b> to confirm</label><input id="rs-confirm" type="text" autocomplete="off"></div>
                <p class="small muted" id="rs-status"></p>`,
            footer: `<button class="btn btn-ghost" data-x="cancel">Cancel</button><button class="btn btn-danger" data-x="go">Restore</button>`
        });
        m.el.addEventListener('click', async (e) => {
            const x = e.target.closest('[data-x]'); if (!x) return;
            if (x.dataset.x === 'cancel') return m.close();
            const chosen = [...m.el.querySelectorAll('[data-part]:checked')].map(c => c.dataset.part);
            const st = m.el.querySelector('#rs-status');
            if (!chosen.length) { st.textContent = 'Tick at least one part to restore.'; return; }
            if (m.el.querySelector('#rs-confirm').value.trim() !== 'RESTORE') { st.textContent = 'Type RESTORE in the box to confirm.'; return; }
            x.disabled = true;
            try {
                st.textContent = 'Taking a safety backup of the current data…';
                await takeBackup({ toPc: true, toDrive: false, kind: 'safety' });
                for (const key of chosen) {
                    const p = PARTS.find(q => q.key === key);
                    st.textContent = `Restoring ${p.label}…`;
                    await restorePart(p, bk);
                }
                audit(MOD, 'Restore from backup', `Backup of ${fmtDateTime(bk.createdAt)} · ${chosen.map(k => PARTS.find(p => p.key === k).label).join(', ')}`);
                m.close();
                status = `Restore finished from the backup of ${fmtDateTime(bk.createdAt)}. A safety backup of the data before the restore was downloaded.`; draw();
                toast('Restore finished.', 'ok', 5000);
            } catch (err) {
                st.textContent = 'Restore stopped: ' + (err.message || err) + ' The safety backup that was just downloaded holds the data as it was before.';
                x.disabled = false;
            }
        });
    }

    async function restorePart(p, bk) {
        const val = bk.data[p.path];
        if (p.group === 'apps') return set(r(p.path), val ?? null);
        if (p.key === 'roles') return val ? set(r('roles'), val) : null;
        if (p.key === 'audit') {
            // The audit trail is append-only: only entries that are missing now are added back.
            if (!val) return;
            const now = (await get(r('apps/audit'))).val() || {};
            const missing = {};
            Object.entries(val).forEach(([id, v]) => { if (!(id in now)) missing['apps/audit/' + id] = v; });
            const keys = Object.keys(missing);
            for (let i = 0; i < keys.length; i += 300) {
                const part = {}; keys.slice(i, i + 300).forEach(k => { part[k] = missing[k]; });
                await update(r('/'), part);
            }
            return;
        }
        if (p.key === 'users') {
            // Put back each account in the backup with its sign-in links; never touch the signed-in Super Admin.
            const me = session.user && session.user.key;
            const upd = {};
            Object.entries(val || {}).forEach(([k, u]) => { if (k !== me) upd['users/' + k] = u; });
            Object.entries(bk.data.uidIndex || {}).forEach(([uid, k]) => { if (k !== me) upd['uidIndex/' + uid] = k; });
            Object.entries(bk.data.loginIndex || {}).forEach(([k, v]) => { if (k !== me) upd['loginIndex/' + k] = v; });
            if (Object.keys(upd).length) await update(r('/'), upd);
        }
    }

    draw();
    return () => { u1(); u2(); };
}
