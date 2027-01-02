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

/**
 * Whether a key that is seen held may start the voice input. The state of
 * the modifiers does not tell left from right. Where the shell tells when the
 * key of the chat goes down, a key held without that is another one: the
 * left Super key, which is for the menu.
 *
 * @param {boolean} told - whether the shell told that the key went down
 * @param {boolean} pressesTold - whether the shell tells that at all
 * @returns {boolean}
 */
export function countsAsHold(told, pressesTold) {
    return told || !pressesTold;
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

// The keys that can open the chat, as GNOME names them. The first is the default.
export const CHAT_KEYS = ['Super_R', 'Alt_R', 'Control_R'];

/**
 * @param {object} settings - of chatbot.json
 * @returns {string} the key that opens the chat
 */
export function chatKey(settings) {
    const key = settings?.chatKey;
    return CHAT_KEYS.includes(key) ? key : CHAT_KEYS[0];
}

// Where each key is on the keyboard, as Mutter writes a key by its place
// ("0x" and its number in the keymap, which is that of Linux plus 8). The name
// of a key is looked up in the layout, and many layouts have none of these
// names: the right Alt is AltGr there, or an option moved Ctrl. The place is
// the same whatever the layout.
const KEY_PLACES = {Super_R: '0x86', Alt_R: '0x6c', Control_R: '0x69'};

/**
 * @param {string} key - one of CHAT_KEYS
 * @returns {string} that key for Mutter's `locate-pointer-key`: the key at that place
 */
export function tapKey(key) {
    return KEY_PLACES[key] ?? KEY_PLACES[CHAT_KEYS[0]];
}

/**
 * @param {string} value - of Mutter's `locate-pointer-key`
 * @returns {boolean} whether Praya put it there, now or in an earlier version
 */
export function isTapKey(value) {
    return CHAT_KEYS.includes(value) || Object.values(KEY_PLACES).includes(value);
}

/**
 * Whether the chat opens the moment the key goes down. Not for Alt and Ctrl:
 * they are held for shortcuts all the time, so those open it when tapped
 * alone, which is known when they are let go.
 */
export function opensOnPress(key) {
    return key === 'Super_R';
}

// The icon shown while what was said is made into text: the tallest height of
// each of its bars, and how long one wave over them takes
const WAVE_SHAPE = [0.25, 0.45, 0.8, 0.6, 1, 0.6, 0.8, 0.45, 0.25];
const WAVE_MS = 1100;
const WAVE_LOW = 0.35;

/**
 * @param {number} ms - the time
 * @returns {number[]} the heights of the bars of the icon then, from 0 to 1
 */
export function waveBars(ms) {
    return WAVE_SHAPE.map((tall, i) => {
        // A wave going through them from left to right
        const phase = 2 * Math.PI * (ms / WAVE_MS - i / WAVE_SHAPE.length);
        return tall * (WAVE_LOW + (1 - WAVE_LOW) * (0.5 + 0.5 * Math.sin(phase)));
    });
}
