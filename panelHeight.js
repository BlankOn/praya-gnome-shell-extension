/* panelHeight.js
 *
 * Pure helpers for the panel height preference.
 *
 * The preference is a percentage of the height the shell theme gives the
 * panel: 100 is the theme's own height, 200 is twice that.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Keep in sync with PANEL_HEIGHT_MIN / PANEL_HEIGHT_MAX in
// praya-preferences.py (see test_praya_preferences.py).
export const PANEL_HEIGHT_MIN = 100;
export const PANEL_HEIGHT_MAX = 200;

// Return a usable percentage for whatever services.json holds.
export function clampPanelHeight(value) {
    let percent = Number(value ?? PANEL_HEIGHT_MIN);
    if (!Number.isFinite(percent)) return PANEL_HEIGHT_MIN;
    return Math.min(PANEL_HEIGHT_MAX, Math.max(PANEL_HEIGHT_MIN, percent));
}

// Inline CSS for the panel, or '' to leave the theme's height alone.
// The panel is at least minHeight tall, for the display's notch.
// Both heights are in physical pixels, while St multiplies CSS px by
// scaleFactor, so divide it out.
export function panelHeightCss(themeHeight, percent, scaleFactor = 1, minHeight = 0) {
    if (!(themeHeight > 0)) return '';
    let height = Math.max(themeHeight * clampPanelHeight(percent) / 100, minHeight);
    if (height === themeHeight) return '';
    return `height: ${Math.round(height / scaleFactor)}px;`;
}

// Return the panel's inline style with ours included, keeping what others
// (such as GNOME's overview) have set.
export function withPanelStyle(current, own) {
    current = current ?? '';
    if (!own || current.includes(own)) return current;
    let separator = !current || current.trimEnd().endsWith(';') ? '' : ';';
    return current + separator + own;
}
