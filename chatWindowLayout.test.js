/* chatWindowLayout.test.js
 *
 * Unit tests for the geometry of the AI chat. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chatRect, morphRect } from './chatWindowLayout.js';

const monitor = { x: 0, y: 0, width: 1920, height: 1248 };

test('two thirds of the width, in the middle, below the panel', () => {
    let rect = chatRect({ monitor, panel: { y: 0, height: 40 }, up: false, scale: 1 });
    assert.equal(rect.width, 1286);
    assert.equal(rect.x, 317);
    assert.equal(rect.y, 40);
    assert.equal(rect.height, Math.round(1208 * 0.64));
});

test('above a panel at the bottom', () => {
    let rect = chatRect({ monitor, panel: { y: 1208, height: 40 }, up: true, scale: 1 });
    assert.equal(rect.y + rect.height, 1208);
    assert.equal(rect.height, Math.round(1208 * 0.64));
});

test('a gap to the panel when it is a window', () => {
    let rect = chatRect({ monitor, panel: { y: 0, height: 40 }, up: false, scale: 1, gap: 8 });
    assert.equal(rect.y, 48);
    let up = chatRect({ monitor, panel: { y: 1208, height: 40 }, up: true, scale: 1, gap: 8 });
    assert.equal(up.y + up.height, 1200);
});

test('on another monitor', () => {
    let rect = chatRect({
        monitor: { x: 1920, y: 100, width: 1280, height: 800 },
        panel: { y: 100, height: 32 }, up: false, scale: 1,
    });
    assert.equal(rect.x, 1920 + (1280 - rect.width) / 2);
    assert.equal(rect.y, 132);
});

test('not too wide on a wide monitor, not too small on a small one', () => {
    let wide = chatRect({
        monitor: { x: 0, y: 0, width: 5120, height: 1440 },
        panel: { y: 0, height: 32 }, up: false, scale: 1,
    });
    assert.equal(wide.width, 1400);
    let small = chatRect({
        monitor: { x: 0, y: 0, width: 640, height: 480 },
        panel: { y: 0, height: 32 }, up: false, scale: 1,
    });
    assert.equal(small.width, 480);
    assert.equal(small.height, 400);
    let tiny = chatRect({
        monitor: { x: 0, y: 0, width: 400, height: 300 },
        panel: { y: 0, height: 32 }, up: false, scale: 1,
    });
    assert.ok(tiny.x >= 0 && tiny.x + tiny.width <= 400);
    assert.ok(tiny.y + tiny.height <= 300);
});

test('scaled limits', () => {
    let rect = chatRect({
        monitor: { x: 0, y: 0, width: 6000, height: 3000 },
        panel: { y: 0, height: 64 }, up: false, scale: 2,
    });
    assert.equal(rect.width, 2800);
});

test('from the menu to the chat, always at the panel', () => {
    let from = { x: 0, width: 325, height: 500 };
    let to = { x: 317, y: 40, width: 1286, height: 773 };
    assert.deepEqual(morphRect(from, to, 0, false), { x: 0, y: 40, width: 325, height: 500 });
    assert.deepEqual(morphRect(from, to, 1, false), to);
    let half = morphRect(from, to, 0.5, false);
    assert.equal(half.y, 40);
    assert.ok(half.x > 0 && half.x < 317 && half.width > 325 && half.width < 1286);

    let up = { x: 317, y: 435, width: 1286, height: 773 };
    let start = morphRect(from, up, 0, true);
    assert.equal(start.y + start.height, 1208);
    assert.equal(morphRect({ x: 10, width: 40, height: 0 }, up, 0, true).height, 1);
});
