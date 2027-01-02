/* agentExpansionLayout.js
 *
 * Pure geometry of the top bar expanding into the list of AI agents (see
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
 * Put a menu in line with a round end of the panel when its side would curve
 * into the panel there: it has no straight edge for that.
 *
 * @param {object} o
 * @param {number} o.x - of the menu, without the curves at its sides
 * @param {number} o.width
 * @param {number} o.flare - width of such a curve
 * @param {object} o.ends - from getPanelEnds() in splitPanel.js
 * @returns {{x: number, corner: number, rightCorner: number}} with the radius
 *   of the corner it is in line with at its left or right side, or 0
 */
export function joinPanelEnds({ x, width, flare, ends }) {
    const { left, right, leftCorner, rightCorner } = ends;
    if (rightCorner > 0 && x + width + flare > right - rightCorner &&
        (x + width / 2 > (left + right) / 2 || width > right - left))
        return { x: right - width, corner: 0, rightCorner };
    if (leftCorner > 0 && x - flare < left + leftCorner)
        return { x: left, corner: leftCorner, rightCorner: 0 };
    return { x, corner: 0, rightCorner: 0 };
}

/** The same menu with its curves, for expansionRect(). */
export function withFlares({ x, width, flare, corner, rightCorner }) {
    const left = corner ? 0 : flare;
    return {
        x: x - left,
        width: width + left + (rightCorner ? 0 : flare),
        anchor: corner ? 'left' : rightCorner ? 'right' : null,
    };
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
 * @param {{x: number, width: number, anchor: ?string}} [o.full] - or where it
 *   has to be at the end, and the side that is there all the time, if any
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
    let x = Math.round(startX + (endX - startX) * progress);
    if (end?.anchor === 'left')
        x = end.x;
    else if (end?.anchor === 'right')
        x = end.x + full - w;
    const h = Math.max(1, Math.round(height * progress));
    const up = growsUp(panel.y, panel.height, monitor);
    return { x, y: up ? panel.y - h : panel.y + panel.height, width: w, height: h, up };
}
