/* chatWindowLayout.js
 *
 * Pure geometry of the AI chat: a big notch in the middle of the panel (see
 * chatWindow.js). This module deliberately has no `gi://…` imports so it can be
 * unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Of the monitor, and of what is left of it beside the panel
const WIDTH = 0.58;
const HEIGHT = 0.64;
// Lines get too long to read on a very wide monitor, in logical pixels
// About that of the chat in other desktop apps: lines stay easy to read
const MAX_WIDTH = 820;
const MIN_WIDTH = 480;
const MIN_HEIGHT = 400;
const MARGIN = 24;

/**
 * Where the chat is.
 *
 * @param {object} o
 * @param {{x: number, y: number, width: number, height: number}} o.monitor
 * @param {{y: number, height: number}} o.panel
 * @param {boolean} o.up - whether the panel is below it
 * @param {number} o.scale
 * @param {number} [o.gap] - between it and the panel
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function chatRect({ monitor, panel, up, scale, gap = 0 }) {
    const edge = up ? panel.y - gap : panel.y + panel.height + gap;
    const room = {
        width: monitor.width - 2 * MARGIN * scale,
        height: (up ? edge - monitor.y : monitor.y + monitor.height - edge) - MARGIN * scale,
    };
    const fit = (wanted, min, max, most) =>
        Math.round(Math.min(Math.max(wanted, min * scale), max * scale, most));
    const width = fit(monitor.width * WIDTH, MIN_WIDTH, MAX_WIDTH, room.width);
    const height = fit((room.height + MARGIN * scale) * HEIGHT, MIN_HEIGHT, Infinity, room.height);
    return {
        x: Math.round(monitor.x + (monitor.width - width) / 2),
        y: Math.round(up ? edge - height : edge),
        width,
        height,
    };
}

/**
 * On the way from one rectangle to another, both touching the panel.
 *
 * @param {{x: number, width: number, height: number}} from
 * @param {{x: number, y: number, width: number, height: number}} to
 * @param {number} progress - 0 to 1
 * @param {boolean} up - whether the panel is below them
 */
export function morphRect(from, to, progress, up) {
    const between = key => Math.round(from[key] + (to[key] - from[key]) * progress);
    const height = Math.max(1, between('height'));
    return {
        x: between('x'),
        y: up ? to.y + to.height - height : to.y,
        width: Math.max(1, between('width')),
        height,
    };
}
