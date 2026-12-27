/* notch.test.js
 *
 * Unit tests for the notch geometry. Run with:
 *
 *     node --test
 *     make test
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    fitAroundNotch,
    mirrorNotch,
    parseCutoutGeometry,
    parseDeviceTreeCutout,
    placeAtNotch,
    projectNotch,
    splitAtNotch,
} from './notch.js';

// MacBook Air (13-inch, M4)
const AIR = '2560 1664 1125 0 310 58 0 20 64\n';
const AIR_CUTOUT = { panelWidth: 2560, panelHeight: 1664, x: 1125, width: 310, rows: 64 };

function bigEndian(...values) {
    let view = new DataView(new ArrayBuffer(values.length * 4));
    values.forEach((value, i) => view.setUint32(i * 4, value, false));
    return new Uint8Array(view.buffer);
}

test('reads the notch from the kernel', () => {
    assert.deepEqual(parseCutoutGeometry(AIR), AIR_CUTOUT);
});

test('reads the notch from the device tree', () => {
    assert.deepEqual(parseDeviceTreeCutout(
        bigEndian(2560, 1664, 1125, 0, 310, 58, 0, 20), bigEndian(64)), AIR_CUTOUT);
    assert.equal(parseDeviceTreeCutout(null, bigEndian(64)), null);
    assert.equal(parseDeviceTreeCutout(bigEndian(1, 2), bigEndian(64)), null);
});

test('ignores a notch that makes no sense', () => {
    for (let text of ['', null, 'none', '1 2 3', '0 0 0 0 0 0 0 0 0',
        '2560 1664 2500 0 310 58 0 20 64', '2560 1664 1125 0 310 58 0 20 -4'])
        assert.equal(parseCutoutGeometry(text), null);
});

test('scales the notch to the monitor and adds the clearance', () => {
    // 133% display scale
    assert.deepEqual(projectNotch(AIR_CUTOUT, 1920, 1248),
        { left: 835, right: 1085, height: 48 });
    assert.deepEqual(projectNotch(AIR_CUTOUT, 2560, 1664),
        { left: 1117, right: 1443, height: 64 });
});

test('there is no notch when the display hides it', () => {
    assert.equal(projectNotch(AIR_CUTOUT, 1920, 1200), null);
    assert.equal(projectNotch(null, 1920, 1248), null);
    // Turned on its side
    assert.equal(projectNotch(AIR_CUTOUT, 1248, 1920), null);
});

test('splits the taskbar at the notch', () => {
    let notch = { left: 835, right: 1085, height: 48 };
    assert.deepEqual(splitAtNotch(100, notch), { before: 735, gap: 250 });
    // Starts under the notch
    assert.deepEqual(splitAtNotch(900, notch), { before: 0, gap: 185 });
    assert.equal(splitAtNotch(1085, notch), null);
});

test('mirrors the notch for right-to-left layouts', () => {
    let notch = mirrorNotch({ left: 800, right: 1000, height: 48 }, 1920);
    assert.deepEqual(notch, { left: 920, right: 1120, height: 48 });
});

const fit = (full, before, after, min = full.map(() => 40)) =>
    fitAroundNotch({ full, min, spacing: 4, before, after, readable: 70 });

test('buttons that fit keep their width', () => {
    assert.deepEqual(fit([100, 100, 100], 308, 500),
        { widths: [100, 100, 100], count: 3, pad: 0 });
    assert.deepEqual(fit([], 300, 500), { widths: [], count: 0, pad: 0 });
    // Too long to squeeze in: the third one starts after the notch
    assert.deepEqual(fit([100, 100, 160], 208, 500),
        { widths: [100, 100, 160], count: 2, pad: 0 });
    assert.deepEqual(fit([100, 100], 120, 500), { widths: [100, 100], count: 1, pad: 16 });
    assert.deepEqual(fit([100, 100], 0, 500), { widths: [100, 100], count: 0, pad: 0 });
});

test('buttons are squeezed to fill the space before the notch', () => {
    let { widths, count } = fit([100, 100, 160, 160], 308, 500);
    assert.deepEqual(widths, [100, 100, 100, 160]);
    assert.equal(count, 3);
});

test('both sides are narrowed alike when there are too many buttons', () => {
    let { widths, count } = fit(new Array(10).fill(160), 500, 500);
    assert.equal(count, 5);
    assert.deepEqual(widths, new Array(10).fill(96));
});

test('buttons stop at their minimum width, and the row is scrolled', () => {
    let { widths, count } = fit(new Array(30).fill(160), 436, 300);
    assert.equal(count, 10);
    assert.deepEqual(widths, new Array(30).fill(40));
});

test('at the start of the row no button is across the notch', () => {
    let full = [170, 95, 160, 42, 170, 130, 90, 150, 160, 170];
    let min = [40, 40, 40, 40, 72, 40, 40, 40, 40, 40];
    for (let before = 0; before < 1500; before += 7) {
        let split = { before, gap: 250 };
        let { widths, count, pad } = fit(full, before, 400, min);
        let x = 0;
        widths.forEach((width, i) => {
            assert.ok(width >= min[i] && width <= full[i]);
            if (i === count)
                x += pad;
            let { main, rest } = placeAtNotch(x, width, split);
            assert.equal(rest, null);
            assert.equal(main.shift, i < count ? 0 : 250);
            x += width + 4;
        });
    }
});

test('a button scrolled across the notch continues on the other side', () => {
    let split = { before: 500, gap: 250 };
    assert.deepEqual(placeAtNotch(430, 100, split), {
        main: { shift: 0, from: 0, to: 70 },
        rest: { shift: 250, from: 70, to: 100 },
    });
    assert.deepEqual(placeAtNotch(470, 100, split), {
        main: { shift: 250, from: 30, to: 100 },
        rest: { shift: 0, from: 0, to: 30 },
    });
    assert.deepEqual(placeAtNotch(400, 100, split).rest, null);
    assert.deepEqual(placeAtNotch(500, 100, split).main, { shift: 250, from: 0, to: 100 });
});
