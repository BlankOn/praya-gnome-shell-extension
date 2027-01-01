/* notchShape.js
 *
 * The looks of the top bar growing into something: one shape with the panel,
 * in its colour, like the notch of a MacBook. Used for the list of coding
 * agents (agentExpansion.js) and GNOME's own menus (barMenu.js).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OPEN_MS = 420;
const CLOSE_MS = 240;
// Fast out of the bar, then just past the full size and back
const OPEN_CURVE = [[0.22, 1.3], [0.36, 1.02]];

// How far the sides curve outwards into the panel, in logical pixels
export const FLARE = 12;

/** Goes from 0 (closed) to 1 (open), and a little over on the way. */
export function createProgress(actor, onChanged) {
    const progress = new St.Adjustment({ actor, lower: 0, upper: 1.2, value: 0 });
    progress.connect('notify::value', onChanged);
    return progress;
}

export function animateOpen(progress) {
    progress.remove_transition('value');
    progress.ease(1, {
        duration: OPEN_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUINT,
    });
    // There is no transition when animations are turned off
    progress.get_transition('value')?.set_cubic_bezier_progress(
        ...OPEN_CURVE.map(([x, y]) => new Graphene.Point({ x, y })));
}

export function animateClose(progress, onComplete) {
    progress.remove_transition('value');
    progress.ease(0, {
        duration: CLOSE_MS,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete,
    });
}

/** Opacity of what is inside: it shows once there is room for it. */
export function contentOpacity(value) {
    return Math.round(255 * Math.max(0, Math.min(1, (value - 0.3) / 0.7)));
}

/**
 * Draw the shape over all of @area, in its 'repaint' handler.
 *
 * @param {St.DrawingArea} area
 * @param {number} flare - in physical pixels, as @radius
 * @param {number} radius - of the corners away from the panel
 * @param {boolean} up - whether the panel is below it
 */
export function drawNotch(area, flare, radius, up) {
    const cr = area.get_context();
    const [width, height] = area.get_surface_size();
    flare = Math.min(flare, height / 2);
    radius = Math.min(radius, height - flare);
    if (up) {
        cr.translate(0, height);
        cr.scale(1, -1);
    }

    cr.moveTo(0, 0);
    cr.arc(0, flare, flare, -Math.PI / 2, 0);
    cr.lineTo(flare, height - radius);
    cr.arcNegative(flare + radius, height - radius, radius, Math.PI, Math.PI / 2);
    cr.lineTo(width - flare - radius, height);
    cr.arcNegative(width - flare - radius, height - radius, radius, Math.PI / 2, 0);
    cr.lineTo(width - flare, flare);
    cr.arc(width, flare, flare, Math.PI, 1.5 * Math.PI);
    cr.closePath();

    // The panel may be see-through by the user's choice (20% at least), or
    // fully so in GNOME's overview, where text would be unreadable
    const color = Main.panel.get_theme_node().get_background_color();
    if (color.alpha < 50)
        cr.setSourceRGBA(0, 0, 0, 1);
    else
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
    cr.fill();
    cr.$dispose();
}
