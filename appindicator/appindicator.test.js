/* appindicator.test.js
 *
 * Unit tests for trayGeometry.js and others.js. Run with `node --test` or
 * `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { trayWindowGeometry } from './trayGeometry.js';
import { OTHER_INDICATOR_UUIDS, otherIndicatorsOn } from './others.js';

const scaled = factor => (x, y) => [x * factor, y * factor];

test('the tray window follows the X11 scale', () => {
    // 1920x1248 desktop, Xwayland at 3840x2496.
    assert.deepEqual(trayWindowGeometry({ x: 1362, y: 16, size: 16 }, scaled(2)),
        { x: 2724, y: 32, size: 32 });
    assert.deepEqual(trayWindowGeometry({ x: 1361.6, y: 15.8, size: 16 }, scaled(1)),
        { x: 1362, y: 16, size: 16 });
});

test('no tray window geometry before the icon is placed', () => {
    assert.equal(trayWindowGeometry({ x: NaN, y: 0, size: 16 }, scaled(2)), null);
    assert.equal(trayWindowGeometry({ x: 0, y: 0, size: 0 }, scaled(2)), null);
});

test('otherIndicatorsOn', () => {
    const [uuid] = OTHER_INDICATOR_UUIDS;
    const state = value => u => u === uuid ? value : null;
    assert.equal(otherIndicatorsOn(() => null, [uuid]), false); // Not installed.
    assert.equal(otherIndicatorsOn(state('ACTIVE'), [uuid]), true);
    assert.equal(otherIndicatorsOn(state('INITIALIZED'), [uuid]), true); // At login.
    assert.equal(otherIndicatorsOn(state('INITIALIZED'), [uuid], [uuid]), false);
    assert.equal(otherIndicatorsOn(state('DEACTIVATING'), []), true); // Still stopping.
    assert.equal(otherIndicatorsOn(state('INACTIVE'), []), false);
    assert.equal(otherIndicatorsOn(state('OUT_OF_DATE'), [uuid]), false);
});
