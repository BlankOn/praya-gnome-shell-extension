/* panelHeight.js
 *
 * Pure helpers for the panel height and side margin preferences. Both are in
 * pixels, added to the normal size: 0 changes nothing.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Keep in sync with praya-preferences.py (see test_praya_preferences.py).
export const PANEL_HEIGHT_ADJUST_MIN = -20;
export const PANEL_HEIGHT_ADJUST_MAX = 20;

// The height preference in services.json. It was a percentage (panelHeight, 100
// to 200) of GNOME's 32px before, which the preferences replace once they save.
export function getPanelHeightAdjust(config) {
    let value = Number(config?.panelHeightAdjust);
    if (config?.panelHeightAdjust === undefined)
        value = Math.round(32 * (Number(config?.panelHeight ?? 100) - 100) / 100);
    if (!Number.isFinite(value)) return 0;
    return Math.min(PANEL_HEIGHT_ADJUST_MAX, Math.max(PANEL_HEIGHT_ADJUST_MIN, value));
}

// Inline CSS for the panel, or '' to leave the theme's height alone.
// Its normal height is at least minHeight, for the display's notch.
// Both heights are in physical pixels, while St multiplies CSS px by
// scaleFactor, so divide it out.
export function panelHeightCss(themeHeight, adjust, scaleFactor = 1, minHeight = 0) {
    if (!(themeHeight > 0)) return '';
    let height = Math.max(themeHeight, minHeight) + adjust * scaleFactor;
    if (height === themeHeight) return '';
    return `height: ${Math.round(height / scaleFactor)}px;`;
}

// How much the user may change the space beside a floating panel, in pixels: from
// none to 14. Keep in sync with praya-preferences.py.
export const PANEL_MARGIN_ADJUST_MIN = -4;
export const PANEL_MARGIN_ADJUST_MAX = 10;

// Inline CSS for that, given the theme's own margin in physical pixels.
export function panelMarginCss(themeMargin, adjust, scaleFactor = 1) {
    let value = Number(adjust);
    if (!Number.isFinite(value) || value === 0) return '';
    value = Math.max(PANEL_MARGIN_ADJUST_MIN, Math.min(PANEL_MARGIN_ADJUST_MAX, value));
    let margin = Math.max(0, Math.round(themeMargin / scaleFactor + value));
    return `margin-left: ${margin}px; margin-right: ${margin}px;`;
}

// Return the panel's inline style with ours included, keeping what others
// (such as GNOME's overview) have set.
export function withPanelStyle(current, own) {
    current = current ?? '';
    if (!own || current.includes(own)) return current;
    let separator = !current || current.trimEnd().endsWith(';') ? '' : ';';
    return current + separator + own;
}
