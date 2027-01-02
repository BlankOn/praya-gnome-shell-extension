/* notchShape.js
 *
 * The looks of the top bar growing into something: one shape with the panel,
 * in its colour, like the notch of a MacBook. Used for the list of AI
 * agents (agentExpansion.js), GNOME's own menus (barMenu.js) and the Praya
 * menu (menuNotch.js).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import { flareWidths, openingRadius } from './agentExpansionLayout.js';
import { getPanelColor } from './splitPanel.js';

const OPEN_MS = 420;
const CLOSE_MS = 240;

// How far the sides curve outwards into the panel, in logical pixels
export const FLARE = 12;

/** Goes from 0 (closed) to 1 (open). */
export function createProgress(actor, onChanged) {
    const progress = new St.Adjustment({ actor, lower: 0, upper: 1, value: 0 });
    progress.connect('notify::value', onChanged);
    return progress;
}

export function animateOpen(progress) {
    progress.remove_transition('value');
    progress.ease(1, {
        duration: OPEN_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUINT,
    });
}

export function animateClose(progress, onComplete) {
    progress.remove_transition('value');
    progress.ease(0, {
        duration: CLOSE_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete,
    });
}

/**
 * How far the shape reaches over the panel: to fill the corners next to it, and
 * to hide the line between them where the edge of the panel is smoothed, at a
 * fractional scale. The latter not on a see-through panel, or it shows twice.
 */
export function panelOverlap({ corner = 0, rightCorner = 0 } = {}) {
    return Math.max(corner, rightCorner, getPanelColor().alpha === 255 ? 1 : 0);
}

/** Opacity of what is inside: it shows once there is room for it. */
export function contentOpacity(value) {
    return Math.round(255 * Math.max(0, Math.min(1, (value - 0.5) / 0.5)));
}

/**
 * Draw the shape over all of @area, in its 'repaint' handler. @area also has
 * panelOverlap() of height over the panel.
 *
 * @param {St.DrawingArea} area
 * @param {number} flare - in physical pixels, as @radius
 * @param {number} radius - of the corners away from the panel, when it is open
 * @param {number} progress - 0 to 1: the corners are rounder while it opens
 * @param {boolean} up - whether the panel is below it
 * @param {object} [sides] - when one of them does not curve into the panel
 * @param {boolean} [sides.atEdge] - the left one is at the edge of the monitor.
 *   The far side then curves into that edge, for which @area has to be taller by
 *   @flare
 * @param {boolean} [sides.atRightEdge] - the same for the right one
 * @param {number} [sides.corner] - the left one is in line with the left end of
 *   the panel, which has round corners of this radius. The one next to it is
 *   filled, for which @area has to be taller by this, over the panel
 * @param {number} [sides.rightCorner] - the same for the right one
 */
export function drawNotch(area, flare, radius, progress, up,
    { atEdge = false, atRightEdge = false, corner = 0, rightCorner = 0 } = {}) {
    const cr = area.get_context();
    const [width, areaHeight] = area.get_surface_size();
    const over = panelOverlap({ corner, rightCorner });
    const height = areaHeight - over;
    flare = Math.min(flare, height / 2);
    const end = atEdge || atRightEdge ? height - flare : height;
    const sides = flareWidths(flare, { corner, rightCorner, atEdge, atRightEdge });
    radius = openingRadius({
        radius,
        max: Math.min(end - flare, (width - sides.left - sides.right) / 2),
        progress,
    });
    if (up) {
        cr.translate(0, areaHeight);
        cr.scale(1, -1);
    }
    cr.translate(0, over);

    // The panel may be see-through by the user's choice
    const color = getPanelColor();
    // A little over the smooth edge of the panel, or a line shows there
    const overlap = color.alpha === 255 ? 1 : 0.2;

    cr.moveTo(0, 0);
    if (atEdge) {
        cr.lineTo(0, height);
        cr.arc(flare, height, flare, Math.PI, 1.5 * Math.PI);
    } else if (corner > 0) {
        cr.lineTo(0, end - radius);
        cr.arcNegative(radius, end - radius, radius, Math.PI, Math.PI / 2);
    } else {
        cr.arc(0, flare, flare, -Math.PI / 2, 0);
        cr.lineTo(flare, end - radius);
        cr.arcNegative(flare + radius, end - radius, radius, Math.PI, Math.PI / 2);
    }
    const right = rightCorner > 0 ? width : width - flare;
    if (atRightEdge) {
        cr.lineTo(width - flare, end);
        cr.arc(width - flare, height, flare, 1.5 * Math.PI, 2 * Math.PI);
    } else {
        cr.lineTo(right - radius, end);
        cr.arcNegative(right - radius, end - radius, radius, Math.PI / 2, 0);
    }
    if (atRightEdge) {
        cr.lineTo(width, 0);
    } else if (rightCorner > 0) {
        cr.lineTo(width, -rightCorner);
        cr.arc(width - rightCorner, -rightCorner, rightCorner - overlap, 0, Math.PI / 2);
        cr.lineTo(width - rightCorner, 0);
    } else {
        cr.lineTo(right, flare);
        cr.arc(width, flare, flare, Math.PI, 1.5 * Math.PI);
    }
    if (corner > 0) {
        cr.lineTo(corner, 0);
        cr.arc(corner, -corner, corner - overlap, Math.PI / 2, Math.PI);
        cr.lineTo(0, -corner);
    }
    cr.closePath();

    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
    cr.fill();
    if (color.alpha === 255) {
        const left = corner > 0 ? corner : atEdge ? 0 : flare;
        cr.rectangle(left, -1, width - left -
            (rightCorner > 0 ? rightCorner : atRightEdge ? 0 : flare), 2);
        cr.fill();
    }
    cr.$dispose();
}
