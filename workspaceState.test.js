/* workspaceState.test.js
 *
 * Unit tests for the pure workspace pane helpers. Run with:
 *
 *     node --test
 *     make test
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    workspaceCounterText,
    canRemoveWorkspace,
} from './workspaceState.js';

test('workspaceCounterText converts a zero-based index to one-based text', () => {
    assert.equal(workspaceCounterText(0), '1');
    assert.equal(workspaceCounterText(1), '2');
    assert.equal(workspaceCounterText(11), '12');
});

test('workspaceCounterText tolerates invalid values', () => {
    assert.equal(workspaceCounterText(-3), '1');
    assert.equal(workspaceCounterText(undefined), '1');
    assert.equal(workspaceCounterText(NaN), '1');
});

test('only fixed layouts with more than one workspace are removable', () => {
    assert.equal(canRemoveWorkspace({
        dynamicWorkspaces: false, workspaceCount: 3, index: 1,
    }), true);
    assert.equal(canRemoveWorkspace({
        dynamicWorkspaces: true, workspaceCount: 3, index: 1,
    }), false);
    assert.equal(canRemoveWorkspace({
        dynamicWorkspaces: false, workspaceCount: 1, index: 0,
    }), false);
});

test('rejects out-of-range removal indexes', () => {
    assert.equal(canRemoveWorkspace({
        dynamicWorkspaces: false, workspaceCount: 2, index: -1,
    }), false);
    assert.equal(canRemoveWorkspace({
        dynamicWorkspaces: false, workspaceCount: 2, index: 2,
    }), false);
    assert.equal(canRemoveWorkspace({
        dynamicWorkspaces: false, workspaceCount: undefined, index: 0,
    }), false);
});
