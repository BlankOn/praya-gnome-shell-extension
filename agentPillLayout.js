/* agentPillLayout.js
 *
 * How much the pill with the AI agents shows in the room there is, such as
 * beside the display's notch. This module deliberately has no `gi://…` imports
 * so it can be unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/**
 * The text gets shorter first, then goes, and only then there are fewer icons,
 * down to none but the one that is always there.
 *
 * @param {object} o - all widths in the same unit
 * @param {number} o.available - room for the whole pill
 * @param {number} o.base - of all that is always there
 * @param {number} o.icon - of one icon
 * @param {number} o.iconGap - between two icons
 * @param {number} o.more - of the +N, with the space before it
 * @param {number} o.gap - before the text
 * @param {number} o.text - that the text would like to have
 * @param {number} o.minText - less is not worth showing
 * @param {number} o.count - how many agents there are
 * @param {number} o.maxIcons - how many icons at most
 * @returns {{icons: number, text: number}} 0 for no text
 */
export function fitPill({
    available, base, icon, iconGap, more, gap, text, minText, count, maxIcons,
}) {
    const without = icons => base + icons * icon + Math.max(0, icons - 1) * iconGap +
        (icons > 0 && icons < count ? more : 0);
    let icons = Math.min(count, maxIcons);
    while (icons > 0 && without(icons) > available)
        icons--;
    const left = Math.floor(available - without(icons) - gap);
    return { icons, text: left >= Math.min(text, minText) ? Math.min(text, left) : 0 };
}
