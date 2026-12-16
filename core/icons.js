// The portal's own line icons (one style for the menu, Home cards and page titles).
// Each icon has a soft filled part and a line drawing, and takes the colour of the text around it.
const P = {
    home: '<path class="f" d="M5 10.5 12 5l7 5.5V20H5z"/><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-5.5h4V20"/>',
    referral: '<path class="f" d="M7.6 12.5h4.8v4.4a2.4 2.4 0 0 1-4.8 0z"/><path d="M6.5 3.5h7"/><path d="M7.5 3.5v13.5a2.5 2.5 0 0 0 5 0V3.5"/><path d="M7.5 9.5h5"/><path d="M15.5 8h5.5m-2-2 2 2-2 2"/><path d="M21 15.5h-5.5m2-2-2 2 2 2"/>',
    loyalty: '<circle class="f" cx="12" cy="9" r="6"/><circle cx="12" cy="9" r="6"/><path d="m12 6 1.1 2.2 2.4.3-1.8 1.7.5 2.4-2.2-1.2-2.2 1.2.5-2.4-1.8-1.7 2.4-.3z"/><path d="M8.4 13.8 7 21l5-2.4 5 2.4-1.4-7.2"/>',
    inventory: '<path class="f" d="M12 3 20 7.3v9.4L12 21l-8-4.3V7.3z"/><path d="M12 3 20 7.3v9.4L12 21l-8-4.3V7.3z"/><path d="m4 7.3 8 4.3 8-4.3M12 11.6V21"/><path d="m8 5.1 8 4.4"/>',
    communication: '<path class="f" d="M4 4.5h10.5a2 2 0 0 1 2 2V12a2 2 0 0 1-2 2H9l-4 3.2V14H4a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z"/><path d="M4 4.5h10.5a2 2 0 0 1 2 2V12a2 2 0 0 1-2 2H9l-4 3.2V14H4a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z"/><path d="M19 8.5h1a2 2 0 0 1 2 2V16a2 2 0 0 1-2 2h-1v2.8L15.8 18H12a2 2 0 0 1-1.8-1.1"/><path d="M6 9.3h.01M9.2 9.3h.01M12.4 9.3h.01"/>',
    rnd: '<path class="f" d="M7.1 15h9.8l2.3 4a1.6 1.6 0 0 1-1.4 2.5H6.2a1.6 1.6 0 0 1-1.4-2.5z"/><path d="M9 3h6"/><path d="M10 3v6.2L4.8 18.6A1.9 1.9 0 0 0 6.5 21.5h11a1.9 1.9 0 0 0 1.7-2.9L14 9.2V3"/><path d="M7.2 15h9.6"/><path d="M10.5 18h.01M13.5 17.5h.01"/>',
    admin: '<path class="f" d="M12 2.8 19.5 5.6v5.6c0 4.7-3.2 8.3-7.5 9.9-4.3-1.6-7.5-5.2-7.5-9.9V5.6z"/><path d="M12 2.8 19.5 5.6v5.6c0 4.7-3.2 8.3-7.5 9.9-4.3-1.6-7.5-5.2-7.5-9.9V5.6z"/><circle cx="12" cy="9.6" r="2.4"/><path d="M8.1 16c.8-1.8 2.2-2.8 3.9-2.8s3.1 1 3.9 2.8"/>'
};
export function icon(name, size = 20) {
    return `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.home}</svg>`;
}
// Page titles still pass their old emoji; these are swapped for the matching icon.
export const EMOJI_ICON = { '🏠': 'home', '🧪': 'referral', '⭐': 'loyalty', '📦': 'inventory', '💬': 'communication', '🔬': 'rnd', '🛡️': 'admin' };
