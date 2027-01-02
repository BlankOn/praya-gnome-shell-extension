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
