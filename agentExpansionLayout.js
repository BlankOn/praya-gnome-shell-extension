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
 * Put a menu in line with the end of the panel when its side would curve into
 * the panel at a round end, which has no straight edge for that, or when it
 * would leave only a thin gap to the edge of the monitor.
 *
 * @param {object} o
 * @param {number} o.x - of the menu, without the curves at its sides
 * @param {number} o.width
 * @param {number} o.flare - width of such a curve
 * @param {object} o.ends - from getPanelEnds() in splitPanel.js
 * @param {{x: number, width: number}} o.monitor
 * @returns {{x: number, corner: number, rightCorner: number, atEdge: boolean,
 *   atRightEdge: boolean}} with the radius of the corner it is in line with at
 *   its left or right side, or 0, and whether it is at that edge of the monitor
 */
export function joinPanelEnds({ x, width, flare, ends, monitor }) {
    const { left, right, leftCorner, rightCorner } = ends;
    const sides = { x, corner: 0, rightCorner: 0, atEdge: false, atRightEdge: false };
    const thin = 2 * flare;
    if (rightCorner > 0 && x + width + flare > right - rightCorner &&
        (x + width / 2 > (left + right) / 2 || width > right - left))
        return { ...sides, x: right - width, rightCorner };
    if (leftCorner > 0 && x - flare < left + leftCorner)
        return { ...sides, x: left, corner: leftCorner };
    if (rightCorner === 0 && right >= monitor.x + monitor.width && x + width + thin > right)
        return { ...sides, x: right - width, atRightEdge: true };
    if (leftCorner === 0 && left <= monitor.x && x - thin < left)
        return { ...sides, x: left, atEdge: true };
    return sides;
}

/** Width of the curves at either side, given the result of joinPanelEnds(). */
export function flareWidths(flare, { corner, rightCorner, atEdge, atRightEdge }) {
    return {
        left: corner || atEdge ? 0 : flare,
        right: rightCorner || atRightEdge ? 0 : flare,
    };
}

/** The same menu with its curves, for expansionRect(). */
export function withFlares({ x, width, flare, sides }) {
    const { left, right } = flareWidths(flare, sides);
    return {
        x: x - left,
        width: width + left + right,
        anchor: !left ? 'left' : !right ? 'right' : null,
    };
}

/**
 * Radius of the corners away from the panel: almost a circle when it starts to
 * open, and gradually less round.
 *
 * @param {object} o
 * @param {number} o.radius - when it is open
 * @param {number} o.max - the largest that fits
 * @param {number} o.progress - 0 to 1
 */
export function openingRadius({ radius, max, progress }) {
    const settling = radius * (1 + 2 * Math.sqrt(Math.max(0, 1 - progress)));
    const circle = Math.max(0, 1 - progress / 0.6);
    return Math.max(0, Math.min(max, settling + Math.max(0, max - settling) * circle));
}

// Nothing in a menu is closer to its far side than this, in logical pixels
const CONTENT_MARGIN = 10;

/**
 * How much of the content to leave out at either side while it opens, or it
 * would stick out of the corners, which are rounder then.
 *
 * @param {object} o
 * @param {number} o.width - of the shape now, without the curves at its sides
 * @param {number} o.height
 * @param {number} o.flare
 * @param {number} o.radius - when it is open
 * @param {number} o.scale
 * @param {number} o.progress - 0 to 1
 * @param {object} o.sides - from joinPanelEnds()
 * @returns {{left: number, right: number}}
 */
export function contentInsets({ width, height, flare, radius, scale, progress, sides }) {
    // Of the curve, at the height where the content ends
    const inset = r => {
        const up = Math.max(0, r - CONTENT_MARGIN * scale);
        return r - Math.sqrt(r * r - up * up);
    };
    const now = openingRadius({ radius, max: Math.min(height - flare, width / 2), progress });
    const value = Math.max(0, inset(now) - inset(radius));
    return { left: sides.atEdge ? 0 : value, right: sides.atRightEdge ? 0 : value };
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
