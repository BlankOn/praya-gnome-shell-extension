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

import { clampPanelHeight, panelHeightCss, withPanelStyle } from './panelHeight.js';

test('clampPanelHeight keeps values between 100 and 200', () => {
    assert.equal(clampPanelHeight(100), 100);
    assert.equal(clampPanelHeight(150), 150);
    assert.equal(clampPanelHeight(20), 100);
    assert.equal(clampPanelHeight(500), 200);
});

test('clampPanelHeight falls back to the theme height', () => {
    for (let value of [undefined, null, 'tall', NaN, {}])
        assert.equal(clampPanelHeight(value), 100);
});

test('panelHeightCss leaves the theme height alone at the minimum', () => {
    assert.equal(panelHeightCss(32, 100), '');
    assert.equal(panelHeightCss(32, undefined), '');
});

test('panelHeightCss scales the theme height', () => {
    assert.equal(panelHeightCss(32, 150), 'height: 48px;');
    assert.equal(panelHeightCss(32, 200), 'height: 64px;');
    assert.equal(panelHeightCss(32, 900), 'height: 64px;');
});

test('panelHeightCss accounts for the display scale factor', () => {
    assert.equal(panelHeightCss(64, 200, 2), 'height: 64px;');
});

test('panelHeightCss covers the notch', () => {
    assert.equal(panelHeightCss(32, 100, 1, 48), 'height: 48px;');
    assert.equal(panelHeightCss(32, 140, 1, 48), 'height: 48px;');
    assert.equal(panelHeightCss(32, 200, 1, 48), 'height: 64px;');
    assert.equal(panelHeightCss(32, 100, 1, 20), '');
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
