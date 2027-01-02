/* menuLayout.js
 *
 * Pure height calculation of the Praya menu in the notch style (see
 * menuNotch.js). This module deliberately has no `gi://…` imports so it can
 * be unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/**
 * As tall as the content needs, up to the height there is. The rest scrolls.
 *
 * @param {object} o
 * @param {number} o.max - room for the whole menu
 * @param {number} o.header
 * @param {number} o.content - what is between the header and the bottom
 * @param {number} o.bottom - user, lock, log out and power
 * @param {number} [o.atLeast] - height of the whole menu not to go below
 * @returns {{total: number, content: number}}
 */
export function menuHeights({ max, header, content, bottom, atLeast = 0 }) {
    const wanted = Math.ceil(header + content + bottom);
    const total = Math.min(max, Math.max(wanted, atLeast));
    return { total, content: Math.max(0, total - header - bottom) };
}
