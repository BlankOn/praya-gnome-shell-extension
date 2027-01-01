/* hotCorner.test.js
 *
 * Unit tests for the hot corner helpers. Run with:
 *
 *     node --test
 *     make test
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    installHotCornerOverrides,
    restoreHotCornerOverrides,
} from './hotCorner.js';

// Stand-in for a GNOME HotCorner: only _toggleOverview matters here.
function fakeHotCorner() {
    return {
        toggled: 0,
        _toggleOverview() {
            this.toggled++;
        },
    };
}

// Stand-in for another extension's hot area (Dock!ng's DockNGHotArea).
function fakeForeignHotArea() {
    return { triggered: 0, _toggle() { this.triggered++; } };
}

test('null entries in hotCorners are skipped', () => {
    const corner = fakeHotCorner();

    assert.doesNotThrow(() => installHotCornerOverrides([null, corner], () => {}));
    assert.equal(typeof corner._toggleOverview, 'function');
});

test('a hot area without _toggleOverview is skipped, not crashed on', () => {
    const foreign = fakeForeignHotArea();
    const corner = fakeHotCorner();

    const originals = installHotCornerOverrides([foreign, corner], () => {});

    // The foreign area is left alone and not tracked for restore.
    assert.equal(originals.length, 1);
    assert.equal(originals[0].corner, corner);
    assert.equal(typeof foreign._toggleOverview, 'undefined');
});

test('only foreign hot areas does not throw', () => {
    const foreign = fakeForeignHotArea();

    assert.doesNotThrow(() => installHotCornerOverrides([foreign], () => {}));
});

test('an overridden corner calls the new handler instead of the original', () => {
    const corner = fakeHotCorner();
    let calls = 0;

    installHotCornerOverrides([corner], () => calls++);

    corner._toggleOverview();
    assert.equal(calls, 1);
    assert.equal(corner.toggled, 0);
});

test('restore puts the original _toggleOverview back', () => {
    const corner = fakeHotCorner();

    const originals = installHotCornerOverrides([corner], () => {});
    restoreHotCornerOverrides(originals);

    corner._toggleOverview();
    assert.equal(corner.toggled, 1);
});

test('restore tolerates null, like the old field did', () => {
    assert.doesNotThrow(() => restoreHotCornerOverrides(null));
    assert.doesNotThrow(() => restoreHotCornerOverrides([]));
});
