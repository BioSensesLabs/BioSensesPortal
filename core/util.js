// Small shared helpers used by every module.

export const CURRENCY = 'JOD';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

export const num = (v) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(String(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
};

export function fmtMoney(n, withCurrency = true) {
    if (n === null || n === undefined || n === '') return '–';
    const s = (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
    return withCurrency ? `${s} ${CURRENCY}` : s;
}

export const fmtInt = (n) => (Number(n) || 0).toLocaleString('en-US');

// Local date as YYYY-MM-DD (not UTC, so late-evening entries in Amman keep today's date).
export function todayStr(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addMonths(dateStr, months) {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(y, m - 1 + months, 1);
    const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    t.setDate(Math.min(d, last));
    return todayStr(t);
}

export function daysBetween(fromStr, toStr) {
    const a = new Date(fromStr + 'T00:00:00'), b = new Date(toStr + 'T00:00:00');
    return Math.round((b - a) / 86400000);
}

// Age in full years on a given day (the old app only compared years).
export function ageOn(dobStr, onStr = todayStr()) {
    if (!dobStr) return null;
    const [y, m, d] = dobStr.split('-').map(Number);
    const [ty, tm, td] = onStr.split('-').map(Number);
    let age = ty - y;
    if (tm < m || (tm === m && td < d)) age--;
    return age;
}

export function fmtDateTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${todayStr(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// Excel serial numbers, ISO strings, d/m/y strings -> YYYY-MM-DD.
export function parseDate(val) {
    if (val === null || val === undefined || val === '') return '';
    if (val instanceof Date && !isNaN(val)) return todayStr(val);
    if (typeof val === 'number') {
        const ms = Date.UTC(1899, 11, 30) + Math.round(val) * 86400000;
        const d = new Date(ms);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    }
    const s = String(val).trim();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; // day/month/year (Jordan)
    const d = new Date(s);
    return isNaN(d) ? '' : todayStr(d);
}

/**
 * Normalise a phone number to international digits for WhatsApp (e.g. 962791234567).
 * Handles 07..., 7..., +962..., 00962..., and the broken 9620... form found in the old data.
 * Returns { value, valid, local } where local is true for Jordanian mobiles.
 */
export function normalizePhone(raw) {
    let d = String(raw ?? '').replace(/\D/g, '');
    if (!d) return { value: '', valid: false, local: false };
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('9620')) d = '962' + d.slice(4);
    if (d.startsWith('07') && d.length === 10) d = '962' + d.slice(1);
    else if (d.startsWith('7') && d.length === 9) d = '962' + d;
    const local = d.startsWith('962');
    const valid = local ? /^9627[789]\d{7}$/.test(d) : d.length >= 8 && d.length <= 15;
    return { value: d, valid, local };
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function debounce(fn, ms = 200) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });

export const normName = (s) => String(s ?? '').toLowerCase().replace(/[ةه]/g, 'ه').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();

export function objToList(obj) {
    if (!obj || typeof obj !== 'object') return [];
    return Object.keys(obj).filter(k => obj[k] && typeof obj[k] === 'object').map(k => ({ id: k, ...obj[k] }));
}

export function downloadBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

export function safeFileName(s) {
    return String(s).replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_').slice(0, 80) || 'export';
}
