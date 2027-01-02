/* panelHeight.test.js
 *
 * Unit tests for the pure panel height helpers. Run with:
 *
 *     node --test
 *     make test
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getPanelHeightAdjust, panelHeightCss, panelMarginCss, withPanelStyle } from './panelHeight.js';

test('getPanelHeightAdjust keeps values between -20 and 20', () => {
    for (let [value, wanted] of [[0, 0], [7, 7], [-20, -20], [-99, -20], [99, 20], ['tall', 0]])
        assert.equal(getPanelHeightAdjust({ panelHeightAdjust: value }), wanted);
    assert.equal(getPanelHeightAdjust({}), 0);
    assert.equal(getPanelHeightAdjust(null), 0);
});

test('getPanelHeightAdjust understands the percentage from before', () => {
    assert.equal(getPanelHeightAdjust({ panelHeight: 100 }), 0);
    assert.equal(getPanelHeightAdjust({ panelHeight: 150 }), 16);
    assert.equal(getPanelHeightAdjust({ panelHeight: 200 }), 20);
    assert.equal(getPanelHeightAdjust({ panelHeight: 200, panelHeightAdjust: 0 }), 0);
});

test('panelHeightCss adds to the theme height', () => {
    assert.equal(panelHeightCss(32, 0), '');
    assert.equal(panelHeightCss(32, 8), 'height: 40px;');
    assert.equal(panelHeightCss(32, -8), 'height: 24px;');
    assert.equal(panelHeightCss(64, 8, 2), 'height: 40px;');
});

test('panelHeightCss starts from the height of the notch', () => {
    assert.equal(panelHeightCss(32, 0, 1, 48), 'height: 48px;');
    assert.equal(panelHeightCss(32, 5, 1, 48), 'height: 53px;');
    assert.equal(panelHeightCss(32, -5, 1, 48), 'height: 43px;');
    assert.equal(panelHeightCss(32, 0, 1, 20), '');
});

test('panelHeightCss ignores an unknown theme height', () => {
    assert.equal(panelHeightCss(0, 200), '');
    assert.equal(panelHeightCss(NaN, 200), '');
});

test('withPanelStyle restores a style that was cleared', () => {
    assert.equal(withPanelStyle(null, 'height: 45px;'), 'height: 45px;');
    assert.equal(withPanelStyle('', 'height: 45px;'), 'height: 45px;');
});

test('withPanelStyle keeps the style set by others', () => {
    assert.equal(withPanelStyle('transition-duration: 0ms;', 'height: 45px;'),
        'transition-duration: 0ms;height: 45px;');
    assert.equal(withPanelStyle('color: red', 'height: 45px;'),
        'color: red;height: 45px;');
});

test('withPanelStyle changes nothing when there is nothing to add', () => {
    assert.equal(withPanelStyle('height: 45px;', 'height: 45px;'), 'height: 45px;');
    assert.equal(withPanelStyle('color: red;', ''), 'color: red;');
    assert.equal(withPanelStyle(null, ''), '');
});

test('panelMarginCss changes the space beside the panel', () => {
    assert.equal(panelMarginCss(4, 0), '');
    assert.equal(panelMarginCss(4, undefined), '');
    assert.equal(panelMarginCss(4, 'wide'), '');
    assert.equal(panelMarginCss(4, 6), 'margin-left: 10px; margin-right: 10px;');
    assert.equal(panelMarginCss(8, 6, 2), 'margin-left: 10px; margin-right: 10px;');
    assert.equal(panelMarginCss(4, -99), 'margin-left: 0px; margin-right: 0px;');
    assert.equal(panelMarginCss(4, 99), 'margin-left: 14px; margin-right: 14px;');
});
