/* chatVoice.js
 *
 * The timing and the shape of the line of the voice input of the AI chat. This
 * module deliberately has no `gi://…` imports so it can be unit tested with
 * plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Holding the key this long shows the line, short
export const HOLD_SHOW_MS = 250;
// And this long makes it as wide as the input: it listens from then on
export const HOLD_RECORD_MS = 750;
// Of the width of the input
export const SHORT_LINE = 0.12;
// How many reports of the loudness are kept: more than the line can show
export const MAX_LEVELS = 400;

/**
 * How wide the line is after the key was held for @elapsed ms.
 *
 * @returns {number} from 0 (not there yet) to 1 (listening)
 */
export function holdWidth(elapsed) {
    if (!(elapsed >= HOLD_SHOW_MS))
        return 0;
    if (elapsed >= HOLD_RECORD_MS)
        return 1;
    const progress = (elapsed - HOLD_SHOW_MS) / (HOLD_RECORD_MS - HOLD_SHOW_MS);
    // Slow at first, as something that is about to start
    return SHORT_LINE + (1 - SHORT_LINE) * progress * progress;
}

/** @returns {boolean} whether the key was only tapped */
export function isTap(elapsed) {
    return elapsed < HOLD_SHOW_MS;
}

/** Add how loud it is now, from 0 to 1. Returns the same array. */
export function pushLevel(levels, level) {
    levels.push(Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0)));
    if (levels.length > MAX_LEVELS)
        levels.splice(0, levels.length - MAX_LEVELS);
    return levels;
}

/**
 * The bars of the line: the newest loudness at the right end.
 *
 * @param {number[]} levels
 * @param {number} count - how many bars fit
 * @returns {number[]} @count heights from 0 to 1
 */
export function bars(levels, count) {
    const out = [];
    for (let i = 0; i < count; i++)
        out.push(levels[levels.length - count + i] ?? 0);
    return out;
}
