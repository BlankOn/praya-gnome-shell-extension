/* overviewLayout.test.js
 *
 * Unit tests for the overview geometry. Run with:
 *
 *     node --test
 *     make test
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    WORKSPACE_WIDTH_RATIO,
    panelStateForProgress,
    workspacesBox,
} from './overviewLayout.js';

const SCREEN = {
    width: 2000, top: 46, height: 1254, panelExtent: 361,
    dashHeight: 0, thumbnailsHeight: 0, spacing: 25, aspect: 2000 / 1254,
};

test('the panel follows the progress', () => {
    let hidden = panelStateForProgress(0, 8, 345);
    assert.equal(hidden.x, -337);
    assert.equal(hidden.opacity, 0);
    let half = panelStateForProgress(0.5, 8, 345);
    assert.equal(half.opacity, 128);
    let shown = panelStateForProgress(1, 8, 345);
    assert.equal(shown.x, 8);
    assert.equal(shown.opacity, 255);
});

test('the panel stays in place outside the 0 to 1 range', () => {
    assert.equal(panelStateForProgress(2, 8, 345).x, 8);
    assert.equal(panelStateForProgress(-1, 8, 345).x, -337);
});

test('the workspace sits beside the panel with room for its neighbours', () => {
    let box = workspacesBox(SCREEN);
    assert.equal(box.x, 361);
    assert.equal(box.x + box.width, 2000);
    let side = (box.width - box.height * SCREEN.aspect) / 2;
    assert.equal(side > 100, true);
});

test('the workspace is centred in the free height', () => {
    let box = workspacesBox(SCREEN);
    let above = box.y - SCREEN.top;
    let below = SCREEN.top + SCREEN.height - (box.y + box.height);
    assert.equal(Math.abs(above - below) <= 1, true);
});

test('the workspace stays clear of the dash and the thumbnails', () => {
    let box = workspacesBox({ ...SCREEN, height: 700, dashHeight: 100, thumbnailsHeight: 60 });
    assert.equal(box.y >= 46 + 60 + 25, true);
    assert.equal(box.y + box.height <= 46 + 700 - 100 - 24, true);
});

test('a wide screen is limited by its height', () => {
    let box = workspacesBox({ ...SCREEN, width: 5000 });
    assert.equal(box.height, 1254 - 50);
    assert.equal(box.height * SCREEN.aspect < box.width * WORKSPACE_WIDTH_RATIO, true);
});
