// Pure functions that turn each old app's database (JSON) into the portal's structure.
// No browser or Firebase imports here, so they can be tested on their own.
// IDs are deterministic (built from the old keys/names): running a migration again updates the
// same records instead of creating duplicates, and records added later in the portal are kept.
import { normalizePhone, normName, parseDate, addMonths, round3 } from '../../core/util.js';

export const keySafe = (s) => String(s ?? '').trim().replace(/[.#$/[\]]/g, '_').replace(/\s+/g, ' ').slice(0, 300) || '_';
const list = (o) => Array.isArray(o) ? o.filter(Boolean) : Object.values(o || {}).filter(Boolean);
const n = (v) => { const x = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(x) ? x : 0; };

function phone(raw, issues, label) {
    const p = normalizePhone(raw);
    if (raw && !p.valid) issues.push({ level: 'warn', msg: `${label}: mobile "${raw}" does not look valid (kept as ${p.value || raw})` });
    return p.value || String(raw || '');
}

// ===================== Referral =====================
export function transformReferral(src) {
    const out = { out: { labs: {}, tests: {} }, in: { labs: {}, tests: {}, categories: {} } };
    const issues = [];
    const counts = {};
    [['out', src.lab_data], ['in', src.lab_data_referral_in]].forEach(([side, d]) => {
        if (!d) { issues.push({ level: 'warn', msg: `No ${side === 'out' ? 'Referral Out' : 'Referral In'} data found.` }); return; }
        const ents = list(d.entities);
        const labId = {};
        ents.forEach((name, i) => { const id = 'lab_' + keySafe(name); labId[name] = id; out[side].labs[id] = { name: String(name).trim(), order: i }; });
        const catId = {};
        if (side === 'in') {
            const names = [...list(d.categoryList), ...Object.values(d.categories || {})];
            names.forEach(c => {
                if (!c || catId[c]) return;
                const id = 'cat_' + keySafe(c);
                catId[c] = id;
                out.in.categories[id] = { name: String(c).trim(), order: Object.keys(out.in.categories).length };
            });
        }
        let zero = 0, priced = 0;
        Object.entries(d.database || {}).forEach(([key, prices]) => {
            const meta = (d.meta || {})[key] || {};
            const p = {};
            Object.entries(prices || {}).forEach(([lab, v]) => {
                if (!labId[lab]) { const id = 'lab_' + keySafe(lab); labId[lab] = id; out[side].labs[id] = { name: lab, order: 99 }; issues.push({ level: 'info', msg: `Lab "${lab}" had prices but was not in the lab list; added.` }); }
                const x = n(v);
                if (x > 0) { p[labId[lab]] = round3(x); priced++; } else zero++;
            });
            const t = { name: String(key).trim(), sample: meta.sample || '', tat: meta.tat || '', prices: p, migrated: true };
            if (side === 'in') t.categoryId = catId[(d.categories || {})[key]] || null;
            out[side].tests['t_' + keySafe(key)] = t;
        });
        const noMeta = Object.keys(d.database || {}).filter(k => !(d.meta || {})[k]).length;
        if (noMeta) issues.push({ level: 'info', msg: `${side === 'out' ? 'Referral Out' : 'Referral In'}: ${noMeta} tests had no sample/TAT. They are left blank instead of showing "Serum / Daily".` });
        if (zero) issues.push({ level: 'info', msg: `${side === 'out' ? 'Referral Out' : 'Referral In'}: ${zero} prices of 0 were treated as "not offered".` });
        counts[`${side}Tests`] = Object.keys(out[side].tests).length;
        counts[`${side}Labs`] = Object.keys(out[side].labs).length;
        counts[`${side}Prices`] = priced;
    });
    counts.inCategories = Object.keys(out.in.categories).length;
    const legacy = ['referral_in', 'referral_out', 'referral_pricing'].filter(k => src[k]);
    if (legacy.length) issues.push({ level: 'info', msg: `Old unused sections (${legacy.join(', ')}) were skipped. They are earlier copies of the same price lists.` });
    return { data: out, counts, issues };
}

// ===================== Loyalty =====================
export function transformLoyalty(src, { includeLegacyOnly = true } = {}) {
    const out = { b2c: { profiles: {}, earned: {}, redeemed: {} }, b2b: { profiles: {}, earned: {}, redeemed: {} } };
    const issues = [];
    const counts = {};
    ['b2c', 'b2b'].forEach(env => {
        const d = src[env] || {};
        const byNo = {};
        Object.entries(d.patients || {}).forEach(([k, p]) => {
            const no = String(p.profileNumber ?? '').trim();
            const rec = {
                profileNumber: no, nameEn: p.nameEn || '', nameAr: p.nameAr || '',
                mobile: phone(p.mobileNumber, issues, `${env.toUpperCase()} profile ${no}`),
                email: p.email || '', subscriptionType: p.subscriptionType || 'Basic',
                premiumExpiryDate: p.premiumExpiryDate || '', loyaltyJoiningDate: p.loyaltyJoiningDate || '', migrated: true
            };
            if (env === 'b2c') Object.assign(rec, {
                dob: p.dob || '', gender: p.gender || '', nationality: p.nationality || 'Jordan', classification: p.classification || 'Adult',
                firstTestDate: p.firstTestDate || '', referredBy: p.referredBy || ''
            });
            if (byNo[no]) issues.push({ level: 'warn', msg: `${env.toUpperCase()}: profile number ${no} is used twice.` });
            byNo[no] = k;
            out[env].profiles[k] = rec;
        });
        Object.entries(d.transactionsEarned || {}).forEach(([k, t]) => {
            const no = String(t.profileNumber ?? '').trim();
            const rec = {
                profileId: byNo[no] || null, profileNumber: no, reason: t.reason || '', date: t.date || '', description: t.description || '',
                points: n(t.amountEarned), expiryDate: t.expiryDate || '', msgSent: String(t.msgSent).toLowerCase() === 'yes', migrated: true
            };
            const review = [];
            if (!byNo[no]) review.push(`profile ${no} does not exist`);
            if (rec.date && rec.expiryDate && rec.expiryDate <= rec.date) review.push('expiry date is on or before the earning date');
            if (rec.date && rec.expiryDate && rec.expiryDate > addMonths(rec.date, 18)) review.push('expiry date is more than 18 months after the earning date');
            if (review.length) { rec.needsReview = review.join('; '); issues.push({ level: 'warn', msg: `${env.toUpperCase()} earned points on ${rec.date} for profile ${no}: ${rec.needsReview}` }); }
            out[env].earned[k] = rec;
        });
        Object.entries(d.transactionsRedeemed || {}).forEach(([k, t]) => {
            const no = String(t.profileNumber ?? '').trim();
            out[env].redeemed[k] = {
                profileId: byNo[no] || null, profileNumber: no, option: t.redemptionOption || '', description: t.transactionDescription || '',
                date: t.date || '', points: n(t.amount), redeemedBy: t.redeemedBy || '', migrated: true, ...(byNo[no] ? {} : { needsReview: `profile ${no} does not exist` })
            };
        });
        counts[`${env}Profiles`] = Object.keys(out[env].profiles).length;
        counts[`${env}Earned`] = Object.keys(out[env].earned).length;
        counts[`${env}Redeemed`] = Object.keys(out[env].redeemed).length;
    });
    // Older copy at the root: bring in only profiles that are not in B2C, marked as archived.
    if (src.patients) {
        const have = new Set(Object.values(out.b2c.profiles).map(p => p.profileNumber));
        const only = Object.entries(src.patients).filter(([, p]) => !have.has(String(p.profileNumber ?? '').trim()));
        if (includeLegacyOnly) only.forEach(([k, p]) => {
            out.b2c.profiles['legacy_' + k] = {
                profileNumber: String(p.profileNumber ?? '').trim(), nameEn: p.nameEn || '', nameAr: p.nameAr || '',
                mobile: phone(p.mobileNumber, issues, `archived profile ${p.profileNumber}`), dob: p.dob || '', gender: p.gender || '',
                nationality: p.nationality || 'Jordan', classification: p.classification || 'Adult', subscriptionType: p.subscriptionType || 'Basic',
                firstTestDate: p.firstTestDate || '', archived: true, migrated: true
            };
        });
        issues.push({ level: 'info', msg: `Older copy of the patient list: ${only.length} profiles are not in the current B2C list${includeLegacyOnly ? ' and were added as archived' : ' and were skipped'} (${only.map(([, p]) => p.profileNumber).join(', ')}). Its 2 "test" transactions were skipped.` });
        counts.archivedProfiles = includeLegacyOnly ? only.length : 0;
    }
    const shared = {};
    Object.values(out.b2c.profiles).forEach(p => { if (p.mobile) shared[p.mobile] = (shared[p.mobile] || 0) + 1; });
    const sharedCount = Object.values(shared).filter(x => x > 1).length;
    if (sharedCount) issues.push({ level: 'info', msg: `${sharedCount} mobile numbers are shared by more than one B2C profile (for example family members). Kept as they are.` });
    return { data: out, counts, issues };
}

// ===================== Inventory =====================
// Supplier matching: same name after normalising Arabic letters, or one name starting with the other.
export function proposeSupplierMap(src) {
    const dir = Object.entries(src.directorySuppliers || {}).map(([k, s]) => ({ key: k, name: String(s.name || '').trim(), poc: String(s.pocName || '').trim(), mobile: s.mobile || '' }));
    const groups = []; // { id, name, members: [dirKeys], aliases: Set }
    dir.forEach(s => {
        const nn = normName(s.name);
        const g = groups.find(x => normName(x.name) === nn);
        if (g) { g.members.push(s.key); g.aliases.add(s.name); }
        else groups.push({ id: 'sup_' + s.key, name: s.name, members: [s.key], aliases: new Set([s.name]) });
    });
    const names = new Set([...list(src.suppliers), ...Object.values(src.disposables || {}).flatMap(d => Object.keys(d.prices || {}))]);
    const textMap = {}; // any supplier text -> group id or 'new:<name>'
    const match = (txt) => {
        const t = normName(txt);
        if (!t) return null;
        let g = groups.find(x => [...x.aliases].some(a => normName(a) === t));
        if (!g) g = groups.find(x => [...x.aliases].some(a => { const na = normName(a); return t.startsWith(na + ' ') || na.startsWith(t + ' '); }));
        return g ? g.id : null;
    };
    names.forEach(nm => { textMap[nm] = match(nm) || 'new:' + nm; });
    return { groups: groups.map(g => ({ ...g, aliases: [...g.aliases] })), textMap, dir };
}

export function transformInventory(src, supplierMap) {
    const sm = supplierMap || proposeSupplierMap(src);
    const out = { suppliers: {}, disposables: {}, kits: {}, orders: {}, invoices: {}, files: {}, counters: {} };
    const issues = [];
    const dirByKey = Object.fromEntries(sm.dir.map(s => [s.key, s]));
    const supIdForDir = {};
    sm.groups.forEach(g => {
        const first = dirByKey[g.members[0]];
        const contacts = g.members.map(k => dirByKey[k]).filter(Boolean);
        out.suppliers[g.id] = {
            name: g.name, pocName: first.poc, mobile: normalizePhone(first.mobile).value || first.mobile || '',
            aliases: g.aliases.filter(a => a !== g.name), migrated: true,
            ...(contacts.length > 1 ? { otherContacts: contacts.slice(1).map(c => `${c.poc} ${c.mobile}`.trim()).join('; ') } : {})
        };
        g.members.forEach(k => { supIdForDir[k] = g.id; });
        if (g.members.length > 1) issues.push({ level: 'info', msg: `Suppliers merged: ${g.aliases.join(' = ')}` });
    });
    const supIdForText = {};
    Object.entries(sm.textMap).forEach(([txt, target]) => {
        if (target && target.startsWith('new:')) {
            const nm = target.slice(4);
            const id = 'sup_new_' + keySafe(nm);
            if (!out.suppliers[id]) { out.suppliers[id] = { name: nm, pocName: '', mobile: '', aliases: [], migrated: true }; issues.push({ level: 'info', msg: `Supplier "${nm}" was only in the comparison list; added to the supplier list.` }); }
            supIdForText[txt] = id;
        } else if (target) {
            supIdForText[txt] = target;
            const g = out.suppliers[target];
            if (g && txt !== g.name && !g.aliases.includes(txt)) g.aliases.push(txt);
        }
    });
    // "Name (POC)" or "Name - POC" as used by orders and kits
    const supFromLabel = (label) => {
        if (!label) return null;
        const l = String(label).trim();
        for (const s of sm.dir) {
            if (l === `${s.name} (${s.poc})` || l === `${s.name} - ${s.poc}` || l.replace(/\s+/g, ' ') === `${s.name} - ${s.poc}`.replace(/\s+/g, ' ')) return supIdForDir[s.key];
        }
        const head = l.split(/\s+\(|\s+-\s+/)[0];
        return supIdForText[head] || (sm.groups.find(g => g.aliases.some(a => normName(a) === normName(head))) || {}).id || null;
    };

    Object.entries(src.disposables || {}).forEach(([k, d]) => {
        const prices = {};
        Object.entries(d.prices || {}).forEach(([sup, v]) => {
            const id = supIdForText[sup];
            if (!id) return;
            const price = v && v.price !== '' && v.price !== undefined ? n(v.price) : null;
            prices[id] = { uom: (v && v.uom) || '', ...(price ? { price } : {}) };
        });
        out.disposables[k] = { name: String(d.item || '').trim(), prices, migrated: true };
    });
    const dupD = {}; Object.values(out.disposables).forEach(d => { const x = normName(d.name); dupD[x] = (dupD[x] || 0) + 1; });
    Object.entries(dupD).filter(([, c]) => c > 1).forEach(([nm]) => issues.push({ level: 'warn', msg: `Disposable "${nm}" appears more than once. Both kept; you can delete the extra one.` }));

    Object.entries(src.kitsInventory || {}).forEach(([k, kit]) => {
        const supplierId = supFromLabel(kit.supplier);
        if (kit.supplier && !supplierId) issues.push({ level: 'warn', msg: `Kit "${kit.kitName}": supplier "${kit.supplier}" not found.` });
        out.kits[k] = {
            name: String(kit.kitName || '').trim(), currentQty: n(kit.currentQty), minQty: n(kit.minQty), uom: kit.uom || '',
            autoRequest: !!kit.autoRequest, supplierId: supplierId || null, migrated: true
        };
    });

    // Split "A, B, C" back into names, preferring names that themselves contain ", ".
    const splitNames = (text, known) => {
        const res = []; let rest = String(text || '').trim();
        const byLen = [...known].sort((a, b) => b.length - a.length);
        while (rest) {
            const hit = byLen.find(nm => rest === nm || rest.startsWith(nm + ', '));
            if (hit) { res.push(hit); rest = rest.slice(hit.length).replace(/^,\s*/, ''); }
            else { const i = rest.indexOf(', '); res.push(i < 0 ? rest : rest.slice(0, i)); rest = i < 0 ? '' : rest.slice(i + 2); }
        }
        return res;
    };
    const kitByName = new Map(Object.entries(out.kits).map(([id, k]) => [k.name, id]));
    const dispByName = new Map(Object.entries(out.disposables).map(([id, d]) => [d.name, id]));
    const years = {};
    Object.entries(src.inventoryOrders || {}).forEach(([k, o]) => {
        const kitNames = splitNames(o.kitName, kitByName.keys());
        const dispNames = splitNames(o.disposableName, dispByName.keys());
        const missing = [...kitNames.filter(x => !kitByName.has(x)), ...dispNames.filter(x => !dispByName.has(x))];
        if (missing.length) issues.push({ level: 'warn', msg: `Order ${o.orderNumber || k}: items not found (${missing.join(', ')}); kept as text.` });
        const supplierId = supFromLabel(o.supplier);
        const m = String(o.orderNumber || '').match(/^ORD-(\d{4})-(\d+)$/);
        if (m) years[m[1]] = Math.max(years[m[1]] || 0, Number(m[2]));
        out.orders[k] = {
            orderNumber: o.orderNumber || '', kitIds: kitNames.map(x => kitByName.get(x)).filter(Boolean), disposableIds: dispNames.map(x => dispByName.get(x)).filter(Boolean),
            itemsText: [o.kitName, o.disposableName].filter(Boolean).join(' | '), orderDate: o.orderDate || '', supplierId: supplierId || null, supplierText: o.supplier || '',
            orderBy: o.orderBy || '', expectedArrival: o.expectedArrival || '', status: o.status || 'Pending Submission', comments: o.comments || '',
            ...(o.createdAt ? { createdAt: Date.parse(o.createdAt) || null } : {}), migrated: true
        };
    });
    Object.entries(src.counters && src.counters.orderNumber || {}).forEach(([y, c]) => { years[y] = Math.max(years[y] || 0, Number(c) || 0); });
    out.counters.orderNumber = years;

    const fileCount = { n: 0, bytes: 0 };
    Object.entries(src.invoices || {}).forEach(([k, inv]) => {
        const supplierId = supIdForText[inv.supplier] || supFromLabel(inv.supplier);
        const payments = list(inv.payments).map(p => ({ date: p.date || '', amount: round3(n(p.amount)), method: p.method || '', reference: p.reference || '' }));
        const fileMeta = (meta, kind) => {
            if (!meta) return null;
            if (meta.store === 'database') {
                const parts = String(meta.path || '').split('/');
                const blob = src.invoiceFiles && src.invoiceFiles[parts[1]] && src.invoiceFiles[parts[1]][parts[2]];
                if (!blob) { issues.push({ level: 'warn', msg: `Invoice ${inv.invoiceNumber}: the ${kind} file "${meta.name}" was not found in the old database.` }); return null; }
                out.files[`${k}_${kind}`] = { name: blob.name || meta.name, type: blob.type || meta.type || '', data: blob.data };
                fileCount.n++; fileCount.bytes += String(blob.data || '').length;
                return { name: meta.name, type: meta.type || '', size: meta.size || 0, store: 'database', path: `apps/inventory/files/${k}_${kind}`, uploadedAt: meta.uploadedAt || '' };
            }
            return meta; // Firebase Storage link: kept as it is
        };
        out.invoices[k] = {
            orderId: inv.orderId || null, orderNumber: inv.orderNumber || '', invoiceNumber: inv.invoiceNumber || '', invoiceDate: inv.invoiceDate || '',
            dueDate: inv.dueDate || '', supplierId: supplierId || null, supplierText: inv.supplier || '', description: inv.description || '',
            amount: round3(n(inv.amount)), payments, receiptStatus: inv.receiptStatus || 'Pending',
            invoiceFile: fileMeta(inv.invoiceFile, 'invoice'), receiptFile: fileMeta(inv.receiptFile, 'receipt'),
            createdAt: Date.parse(inv.createdAt) || null, migrated: true
        };
    });
    if (fileCount.n) issues.push({ level: 'info', msg: `${fileCount.n} invoice/receipt files (${(fileCount.bytes / 1e6).toFixed(1)} MB) are copied into the portal database.` });
    const counts = Object.fromEntries(['suppliers', 'disposables', 'kits', 'orders', 'invoices', 'files'].map(x => [x, Object.keys(out[x]).length]));
    return { data: out, counts, issues };
}

// ===================== Communication =====================
// Old log dates look like "8/12/2026, 2:04:23 PM" (month/day/year, US style from the browser).
export function parseUsDateTime(s) {
    const m = String(s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
    if (!m) { const t = Date.parse(s); return Number.isFinite(t) ? t : null; }
    let h = Number(m[4]);
    if (m[7]) { const pm = m[7].toUpperCase() === 'PM'; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
    return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), h, Number(m[5]), Number(m[6] || 0)).getTime();
}

export function transformCommunication(src) {
    const out = { templates: {}, log: {} };
    const issues = [];
    Object.entries(src.templates || {}).forEach(([k, t]) => {
        out.templates[k] = { category: t.category || 'B2C', title: t.title || '', contentEn: (t.contentEn || '').trim(), contentAr: (t.contentAr || '').trim(), createdAt: t.createdAt || null, migrated: true };
    });
    const tplByTitle = {};
    Object.entries(out.templates).forEach(([k, t]) => { (tplByTitle[t.title] = tplByTitle[t.title] || []).push(k); });
    let broken = 0, invalid = 0;
    Object.entries(src.transactions || {}).forEach(([k, x]) => {
        const raw = String(x.mobile || '');
        if (raw.replace(/\D/g, '').startsWith('9620')) broken++;
        const p = normalizePhone(raw);
        if (!p.valid) invalid++;
        out.log[k] = {
            mobile: p.value || raw, mobileOriginal: raw !== p.value ? raw : null, title: x.title || '',
            templateId: (tplByTitle[x.title] || []).length === 1 ? tplByTitle[x.title][0] : null,
            sentAt: parseUsDateTime(x.date), by: 'Old app', migrated: true
        };
    });
    if (broken) issues.push({ level: 'warn', msg: `${broken} logged messages were sent to numbers written as 9620… (an extra 0). WhatsApp usually rejects that format, so those messages may not have arrived. Numbers are corrected in the log.` });
    if (invalid) issues.push({ level: 'warn', msg: `${invalid} logged numbers still do not look valid after correction (kept as they are).` });
    const counts = { templates: Object.keys(out.templates).length, log: Object.keys(out.log).length };
    return { data: out, counts, issues };
}
