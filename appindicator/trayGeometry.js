/* trayGeometry.js
 *
 * Where the X11 window of a legacy tray icon belongs (see
 * IndicatorStatusTrayIcon in indicatorStatusIcon.js).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/**
 * The X11 position and size for an icon shown at @icon ({x, y, size}, in the
 * shell's coordinates). @toX11 converts a point: (x, y) => [x, y]. The size
 * is converted as a point too, because Mutter's own size conversion depends
 * on what the window shows at the moment. Returns null when the icon has no
 * place on the screen yet.
 */
export function trayWindowGeometry({x, y, size}, toX11) {
    if (![x, y, size].every(Number.isFinite) || size < 1)
        return null;
    let [windowX, windowY] = toX11(Math.round(x), Math.round(y));
    let [windowSize] = toX11(Math.round(size), 0);
    return { x: windowX, y: windowY, size: Math.max(windowSize, 1) };
}
