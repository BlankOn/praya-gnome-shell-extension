/* agentExpansionLayout.js
 *
 * Pure geometry of the top bar expanding into the list of coding agents (see
 * agentExpansion.js) or a menu (barMenu.js). This module deliberately has no `gi://…` imports so it
 * can be unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/** Whether a panel at @panelY is at the bottom of the monitor. */
export function growsUp(panelY, panelHeight, monitor) {
    return panelY + panelHeight / 2 > monitor.y + monitor.height / 2;
}

/**
 * Where the expansion is at @progress: from the width of the pill and no
 * height (0) to its full size (1), always touching the panel.
 *
 * @param {object} o
 * @param {{x: number, width: number}} o.pill - what it grows out of
 * @param {{y: number, height: number}} o.panel
 * @param {{x: number, y: number, width: number, height: number}} o.monitor
 * @param {number} [o.width] - full width, flares included, centred on the pill
 * @param {{x: number, width: number}} [o.full] - or where it has to be at the end
 * @param {number} o.height - full height
 * @param {number} o.progress - 0 to 1
 * @returns {{x: number, y: number, width: number, height: number, up: boolean}}
 */
export function expansionRect({ pill, panel, monitor, width, full: end, height, progress }) {
    const full = Math.min(end?.width ?? width, monitor.width);
    const clampX = (x, w) =>
        Math.max(monitor.x, Math.min(x, monitor.x + monitor.width - w));
    const centre = pill.x + pill.width / 2;
    const start = Math.min(pill.width, full);

    const w = Math.round(start + (full - start) * progress);
    const startX = clampX(centre - start / 2, start);
    const endX = end?.x ?? clampX(centre - full / 2, full);
    const x = Math.round(startX + (endX - startX) * progress);
    const h = Math.max(1, Math.round(height * progress));
    const up = growsUp(panel.y, panel.height, monitor);
    return { x, y: up ? panel.y - h : panel.y + panel.height, width: w, height: h, up };
}
