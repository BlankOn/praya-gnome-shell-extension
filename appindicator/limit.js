/* limit.js
 *
 * Which app indicators the panel shows when there are more than the user
 * wants to see (see overflow.js). Pure, tested by limit.test.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

export const MAX_LIMIT = 3;

/** The setting as a number from 1 to MAX_LIMIT, or 0 to show all of them. */
export function cleanLimit(value) {
    return Number.isInteger(value) && value >= 1 && value <= MAX_LIMIT ? value : 0;
}

/**
 * Those that were there first stay, so that an app that starts later does not
 * take the place of one the user is used to.
 *
 * @param {object[]} items - in the order they came, each with `active`: false
 *   when the app itself hides its indicator
 * @param {number} limit - from cleanLimit()
 * @returns {{shown: object[], rest: object[]}} @rest in the order of the
 *   panel: what came last is furthest to the left. Inactive ones are in
 *   @shown, as they take no room.
 */
export function splitIndicators(items, limit) {
    const shown = [];
    const rest = [];
    let count = 0;
    for (const item of items) {
        if (limit && item.active && ++count > limit)
            rest.unshift(item);
        else
            shown.push(item);
    }
    return { shown, rest };
}
