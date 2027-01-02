/* bannerNotchLayout.js
 *
 * Where the notch of a notification banner is (bannerNotch.js). Pure, so that
 * it can be tested without GNOME Shell.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/**
 * GNOME slides the banner down from behind the top of the screen. The shape
 * is what of it is below the panel, with the curves into the panel at its
 * sides; the banner is clipped to that, so that it comes out of the panel.
 *
 * @param {object} o
 * @param {object} o.banner - {x, y, width, height} of the banner on the stage
 * @param {number} o.panelBottom - where the panel ends, on the stage
 * @param {number} o.flare - how far the sides curve into the panel
 * @returns {?object} null when nothing of it shows, else {x, y, width, height}
 *   of the shape, `clipTop`: how much of the banner's top is hidden, and
 *   `progress`: 0 to 1, how far it is out
 */
export function bannerNotchRect({ banner, panelBottom, flare }) {
    if (!(banner.width > 0) || !(banner.height > 0))
        return null;
    const height = Math.round(banner.y + banner.height - panelBottom);
    if (height <= 0)
        return null;
    return {
        x: Math.round(banner.x - flare),
        y: Math.round(panelBottom),
        width: Math.round(banner.width + 2 * flare),
        height,
        clipTop: Math.max(0, Math.round(panelBottom - banner.y)),
        progress: Math.min(1, height / banner.height),
    };
}
