// Dropdown lists managed in Administration → Dropdown lists (Super Admin).
// Stored at apps/dropdowns/<key> = { items: [...], updatedAt, updatedBy }; until a list is edited its starting values below are used,
// so nothing changes for anyone until the Super Admin edits a list.
// Values marked "locked" are used by the app's own logic (badges, open / late orders, …): they can be moved but not removed or renamed.
// Records keep the value they were saved with: a value taken off a list is still shown, and kept, on the records that use it.
import { r, onValue, appPath } from './firebase.js';

export const DROPDOWNS = [
    { key: 'inv_uom', module: 'Lab Inventory', name: 'UOM (unit of measure)', where: 'Kits and Disposables', items: ['Cartilage', 'Bottle %', 'WELL', 'STRIP', 'Slide', 'Bottle 8 ML', 'Bottle 15 ML', 'Bottle 25 ML', 'Bottle 30 ML', 'Bottle 40 ML', 'Bottle 60 ML', 'Bottle 80 ML', 'Bottle 100 ML', 'Box', 'Tube', 'Kit', 'Piece', 'Pack'] },
    { key: 'inv_orderStatus', module: 'Lab Inventory', name: 'Order status', where: 'Orders', items: ['Pending Submission', 'Submitted', 'Delayed', 'Completed', 'Cancelled'], locked: ['Pending Submission', 'Submitted', 'Delayed', 'Completed', 'Cancelled'] },
    { key: 'inv_payMethod', module: 'Lab Inventory', name: 'Payment method', where: 'Invoice payments', items: ['Bank Transfer', 'CliQ', 'Cheque', 'Cash', 'Credit Card', 'Other'] },
    { key: 'inv_receipt', module: 'Lab Inventory', name: 'Receipt status', where: 'Invoices', items: ['Pending', 'Received'], locked: ['Pending', 'Received'] },
    { key: 'loy_gender', module: 'Loyalty (Athar)', name: 'Gender', where: 'B2C profiles', items: ['Male', 'Female'] },
    { key: 'loy_nationality', module: 'Loyalty (Athar)', name: 'Nationality', where: 'B2C profiles', items: ['Jordan', 'Palestine', 'Iraq', 'Syria', 'Lebanon', 'Egypt', 'Saudi Arabia', 'Kuwait', 'United Arab Emirates', 'Qatar', 'Bahrain', 'Oman', 'Yemen', 'Libya', 'Sudan', 'Tunisia', 'Algeria', 'Morocco', 'Turkey', 'Iran', 'United States', 'United Kingdom', 'Canada', 'Germany', 'France', 'Italy', 'Spain', 'Sweden', 'Netherlands', 'Russia', 'Ukraine', 'India', 'Pakistan', 'Bangladesh', 'Philippines', 'Indonesia', 'Sri Lanka', 'China', 'Australia', 'Other'] },
    { key: 'loy_b2c_reasons', module: 'Loyalty (Athar)', name: 'B2C point reasons', where: 'B2C earned points', items: ['Spending', 'Referrals', 'Healthy Lifestyle', 'Occasions', 'Health Achievement', 'Customer Experience', 'Corporate', 'Community', 'Experience'], locked: ['Occasions'] },
    { key: 'loy_b2b_reasons', module: 'Loyalty (Athar)', name: 'B2B point reasons', where: 'B2B earned points', items: ['Spending', 'Occasions'], locked: ['Occasions'] },
    { key: 'loy_class', module: 'Loyalty (Athar)', name: 'Classification', where: 'B2C profiles', items: ['Adult', 'Child', 'Animal'] },
    { key: 'bud_sourceKind', module: 'Budget', name: 'Payment source type', where: 'Budget → Settings → Payment sources', items: ['Bank account', 'Personal wallet', 'Cash box', 'Card', 'E-wallet', 'Other'] }
];
// Lists that are already edited inside their own module (shown in Administration as links).
export const OTHER_LISTS = [
    { module: 'Leaves & Overtime', name: 'Leave types, which count as annual / sick', where: 'Leaves & Overtime → Balances & settings → Edit rules', route: 'hr' },
    { module: 'Budget', name: 'Categories, projects, cost centres, customers & vendors, payment sources, payment methods, tax rates, currencies, asset categories, ledger accounts', where: 'Budget → Settings', route: 'budget' },
    { module: 'Referral Manager', name: 'Labs, tests and categories', where: 'Referral Manager', route: 'referral' },
    { module: 'Lab Inventory', name: 'Suppliers, kits and disposables', where: 'Lab Inventory', route: 'inventory' }
];
// Fixed: these choices drive calculations or rules, so they are not editable.
export const FIXED_LISTS = [
    'Loyalty subscription (Basic / Premium — Premium points last 18 months)', 'Loyalty redemption options (each one is tied to a number of points)', 'Message template category (B2C / B2B — the two Loyalty groups)',
    'Leave and overtime status, payment status and full / partial day', 'Budget: category type, depreciation method, tax basis, plan status and report options'
];

let cache = {}, unsub = null;
const listeners = new Set();
/** Start listening once signed in (called by the app shell). */
export function startDropdowns() {
    if (unsub) return;
    unsub = onValue(r(appPath('dropdowns')), s => { cache = s.val() || {}; listeners.forEach(f => { try { f(); } catch (e) { console.warn(e); } }); }, e => console.warn('Dropdown lists could not load, the starting values are used:', e.message));
}
export function stopDropdowns() { if (unsub) { unsub(); unsub = null; } cache = {}; }
export const onDropdownsChange = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const ddDef = (key) => DROPDOWNS.find(d => d.key === key);
/** The current values of a list (edited list, or its starting values). Locked values are always there. */
export function ddItems(key) {
    const def = ddDef(key); if (!def) return [];
    const st = cache[key] && cache[key].items;
    const items = (Array.isArray(st) ? st : st && typeof st === 'object' ? Object.values(st) : def.items).map(x => String(x ?? '').trim()).filter(Boolean);
    (def.locked || []).forEach(l => { if (!items.includes(l)) items.push(l); });
    return [...new Set(items)];
}
/** Options for a select: the list, plus the record's own value if it is no longer on the list (so editing never loses it). */
export function ddOptions(key, current) {
    const items = ddItems(key);
    const c = String(current ?? '').trim();
    return c && !items.includes(c) ? [...items, c] : items;
}
export const ddEdited = (key) => !!(cache[key] && cache[key].items);
export const ddMeta = (key) => cache[key] || null;
