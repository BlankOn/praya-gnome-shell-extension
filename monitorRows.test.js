/* monitorRows.test.js
 *
 * Unit tests for monitorRows.js. Run with `node --test` or `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { WorkspaceRow, divideWorkspaces, placeWithin } from './monitorRows.js';

const shape = row => row.workspaces.map(w => [...w.windows].join(''));

test('a row always ends with one empty workspace', () => {
    let row = new WorkspaceRow();
    assert.deepEqual(shape(row), ['']);
    row.add('a');
    assert.deepEqual(shape(row), ['a', '']);
    row.add('b', row.workspaces[1]);
    assert.deepEqual(shape(row), ['a', 'b', '']);
    assert.equal(row.activeIndex, 0);
});

test('an empty workspace goes away once it is not the current one', () => {
    let row = new WorkspaceRow([['a'], ['b'], ['c']], 1);
    row.remove('b');
    assert.deepEqual(shape(row), ['a', '', 'c', '']);
    row.active = row.workspaces[2];
    row.tidy();
    assert.deepEqual(shape(row), ['a', 'c', '']);
    assert.equal(row.activeIndex, 1);
});

test('a window is on one workspace only', () => {
    let row = new WorkspaceRow([['a', 'b']]);
    row.add('b', row.workspaces[1]);
    assert.deepEqual(shape(row), ['a', 'b', '']);
});

test('taking out the current workspace shows its neighbour', () => {
    let row = new WorkspaceRow([['a'], ['b'], ['c']], 1);
    row.take(row.active);
    assert.deepEqual(shape(row), ['a', 'c', '']);
    assert.equal(row.activeIndex, 1);
    row.take(row.active);
    assert.equal(row.activeIndex, 0);
    row.take(row.active);
    assert.deepEqual(shape(row), ['']);
    assert.equal(row.activeIndex, 0);
});

test('a workspace that is added comes last, and in front of nothing', () => {
    let row = new WorkspaceRow();
    row.append(['a']);
    assert.equal(row.activeIndex, 0);
    row.append(['b']);
    assert.deepEqual(shape(row), ['a', 'b', '']);
    assert.equal(row.activeIndex, 0);
});

const divide = (rows, monitors, primary, previousPrimary) =>
    Object.fromEntries([...divideWorkspaces({
        rows: new Map(Object.entries(rows).map(
            ([m, [groups, active]]) => [m, { groups: [...groups], active }])),
        monitors, primary, previousPrimary,
    })].map(([m, row]) => [m, [row.groups.join(''), row.active]]));

test('a new monitor gets the last half of the workspaces', () => {
    assert.deepEqual(divide({ A: ['1234', 0] }, ['A', 'B'], 'A', 'A'),
        { A: ['12', 0], B: ['34', 0] });
    assert.deepEqual(divide({ A: ['12345', 1] }, ['A', 'B'], 'A', 'A'),
        { A: ['123', 1], B: ['45', 0] });
    assert.deepEqual(divide({ A: ['1', 0] }, ['A', 'B'], 'A', 'A'),
        { A: ['1', 0], B: ['', -1] });
});

test('the current workspace stays in front on the monitor it goes to', () => {
    assert.deepEqual(divide({ A: ['1234', 3] }, ['A', 'B'], 'A', 'A'),
        { A: ['12', 1], B: ['34', 1] });
});

test('two new monitors get a third each, in order', () => {
    assert.deepEqual(divide({ A: ['123456', 0] }, ['A', 'B', 'C'], 'A', 'A'),
        { A: ['12', 0], B: ['34', 0], C: ['56', 0] });
});

test('only the primary monitor shares its workspaces', () => {
    assert.deepEqual(
        divide({ A: ['12', 0], B: ['345', 2] }, ['A', 'B', 'C'], 'A', 'A'),
        { A: ['1', 0], B: ['345', 2], C: ['2', 0] });
});

test('workspaces come back from a monitor that is gone', () => {
    assert.deepEqual(divide({ A: ['12', 0], B: ['34', 1] }, ['A'], 'A', 'A'),
        { A: ['1234', 0] });
    // The primary one is gone: a closed laptop
    assert.deepEqual(divide({ A: ['12', 0], B: ['34', 1] }, ['B'], 'B', 'A'),
        { B: ['3412', 1] });
});

test('opening the laptop again divides them again', () => {
    assert.deepEqual(divide({ B: ['3412', 1] }, ['A', 'B'], 'A', 'B'),
        { B: ['34', 1], A: ['12', 0] });
});

test('another primary monitor does not move any workspace', () => {
    assert.deepEqual(divide({ A: ['12', 0], B: ['34', 1] }, ['A', 'B'], 'B', 'A'),
        { A: ['12', 0], B: ['34', 1] });
});

test('a window keeps its place on another monitor', () => {
    assert.equal(placeWithin(250, 500, 1000, 2000), 750);
    assert.equal(placeWithin(500, 500, 1000, 800), 300);
    // Partly off the screen, or larger than either monitor
    assert.equal(placeWithin(-100, 500, 1000, 2000), 0);
    assert.equal(placeWithin(0, 1500, 1000, 1200), 0);
});
