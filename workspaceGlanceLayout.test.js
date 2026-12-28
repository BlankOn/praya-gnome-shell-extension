/* workspaceGlanceLayout.test.js
 *
 * Unit tests for workspaceGlanceLayout.js. Run with `node --test` or
 * `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { STRIP_WIDTH_RATIO, markerX, stripLayout } from './workspaceGlanceLayout.js';

const workArea = { x: 0, y: 48, width: 1920, height: 1200 };
const layout = (count, more = {}) => stripLayout({
    workArea, count, padding: 12, spacing: 12, margin: 16, ...more,
});

test('the strip is centred at the top of the work area', () => {
    let strip = layout(3);
    assert.equal(strip.y, 64);
    assert.ok(Math.abs(strip.x * 2 + strip.width - 1920) <= 1);
    assert.deepEqual(strip.frames[0], { x: 12, y: 12, width: 153, height: 96 });
    assert.equal(strip.frames[2].x + strip.frames[2].width + 12, strip.width);
});

test('it follows a monitor that is not the first one', () => {
    let strip = layout(1, { workArea: { ...workArea, x: 2560, y: 100 } });
    assert.ok(strip.x > 2560);
    assert.equal(strip.y, 116);
});

test('many workspaces still fit', () => {
    for (let count of [1, 7, 12, 36]) {
        let strip = layout(count);
        assert.equal(strip.frames.length, count);
        assert.ok(strip.width <= Math.ceil(1920 * STRIP_WIDTH_RATIO));
        assert.ok(strip.x >= 0);
    }
});

test('right to left, the first workspace is on the right', () => {
    let { frames } = layout(3, { rtl: true });
    assert.ok(frames[0].x > frames[1].x && frames[1].x > frames[2].x);
});

test('the marker moves between the previews', () => {
    let { frames } = layout(3);
    assert.equal(markerX(frames, 0), frames[0].x);
    assert.equal(markerX(frames, 2), frames[2].x);
    assert.equal(markerX(frames, 0.5), Math.round((frames[0].x + frames[1].x) / 2));
    // Swiping past either end
    assert.equal(markerX(frames, -0.3), frames[0].x);
    assert.equal(markerX(frames, 2.4), frames[2].x);
});
