/* chatVoice.test.js
 *
 * Unit tests for the voice input of the AI chat. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { HOLD_RECORD_MS, HOLD_SHOW_MS, MAX_LEVELS, SHORT_LINE, bars, holdWidth, isTap, pushLevel } from './chatVoice.js';

test('the line while the key is held', () => {
    assert.equal(holdWidth(0), 0);
    assert.equal(holdWidth(HOLD_SHOW_MS - 1), 0);
    assert.equal(holdWidth(HOLD_SHOW_MS), SHORT_LINE);
    assert.ok(holdWidth(500) > SHORT_LINE && holdWidth(500) < 1);
    assert.ok(holdWidth(700) > holdWidth(500));
    assert.equal(holdWidth(HOLD_RECORD_MS), 1);
    assert.equal(HOLD_RECORD_MS, 750);
    assert.equal(holdWidth(9000), 1);
    assert.equal(holdWidth(NaN), 0);
});

test('a tap is shorter than what shows the line', () => {
    assert.equal(isTap(120), true);
    assert.equal(isTap(HOLD_SHOW_MS), false);
});

test('the loudness that is kept', () => {
    let levels = [];
    pushLevel(levels, 0.5);
    pushLevel(levels, 7);
    pushLevel(levels, -1);
    pushLevel(levels, NaN);
    assert.deepEqual(levels, [0.5, 1, 0, 0]);
    for (let i = 0; i < MAX_LEVELS + 50; i++)
        pushLevel(levels, 0.1);
    assert.equal(levels.length, MAX_LEVELS);
});

test('the newest bar is the last one', () => {
    assert.deepEqual(bars([0.1, 0.2, 0.3], 2), [0.2, 0.3]);
    assert.deepEqual(bars([0.1], 3), [0, 0, 0.1]);
    assert.deepEqual(bars([], 0), []);
});

test('the key that opens the chat', async () => {
    const { CHAT_KEYS, chatKey, opensOnPress } = await import('./chatVoice.js');
    assert.equal(chatKey({}), 'Super_R');
    assert.equal(chatKey({ chatKey: 'Alt_R' }), 'Alt_R');
    assert.equal(chatKey({ chatKey: 'Control_R' }), 'Control_R');
    assert.equal(chatKey({ chatKey: 'F1' }), 'Super_R');
    assert.equal(chatKey(undefined), 'Super_R');
    assert.deepEqual(CHAT_KEYS.filter(opensOnPress), ['Super_R']);
});

test('the bars of the icon while a recording is made into text', async () => {
    const { waveBars } = await import('./chatVoice.js');
    const bars = waveBars(0);
    assert.equal(bars.length, 9);
    for (const ms of [0, 137, 550, 1099, 123456]) {
        for (const tall of waveBars(ms))
            assert.ok(tall > 0.05 && tall <= 1, `${tall}`);
    }
    // It moves, and comes round again
    assert.notDeepEqual(waveBars(0), waveBars(300));
    waveBars(1100).forEach((tall, i) => assert.ok(Math.abs(tall - bars[i]) < 1e-9));
    // The middle one is the tallest it can be
    assert.ok(Math.max(...[0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map(ms => waveBars(ms)[4])) > 0.9);
});

test('the key for a tap is given by its place, whatever the layout calls it', async () => {
    const { tapKey, isTapKey, CHAT_KEYS } = await import('./chatVoice.js');
    // KEY_RIGHTMETA 126, KEY_RIGHTALT 100, KEY_RIGHTCTRL 97 of Linux, plus 8
    assert.equal(parseInt(tapKey('Super_R'), 16), 126 + 8);
    assert.equal(parseInt(tapKey('Alt_R'), 16), 100 + 8);
    assert.equal(parseInt(tapKey('Control_R'), 16), 97 + 8);
    // What Mutter reads as a place: "0x" and at least two digits
    for (let key of CHAT_KEYS)
        assert.match(tapKey(key), /^0x[0-9a-f]{2,}$/);
    assert.equal(tapKey('nonsense'), tapKey('Super_R'));
    // Ours, also as an earlier version wrote it
    assert.ok(isTapKey('0x6c') && isTapKey('Alt_R'));
    assert.ok(!isTapKey('Control_L') && !isTapKey(''));
});

test('only the key the shell told of starts the voice input', async () => {
    const { countsAsHold } = await import('./chatVoice.js');
    // The right Super key: its press is told
    assert.equal(countsAsHold(true, true), true);
    // The left one looks the same when held, but nothing was told
    assert.equal(countsAsHold(false, true), false);
    // Where nothing is ever told (right Alt or Ctrl), a held key is all there is
    assert.equal(countsAsHold(false, false), true);
    assert.equal(countsAsHold(true, false), true);
});
