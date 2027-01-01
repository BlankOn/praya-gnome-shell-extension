import test from 'node:test';
import assert from 'node:assert/strict';

import { moveFavourite, moveItem, placeWhileDragging, slotAt } from './favouriteOrder.js';

const ids = ['a', 'b', 'c', 'd', 'e'];

test('moveItem moves both ways and leaves the list itself alone', () => {
    assert.deepEqual(moveItem(ids, 0, 3), ['b', 'c', 'd', 'a', 'e']);
    assert.deepEqual(moveItem(ids, 4, 1), ['a', 'e', 'b', 'c', 'd']);
    assert.deepEqual(ids, ['a', 'b', 'c', 'd', 'e']);
});

test('placeWhileDragging agrees with moveItem for every move', () => {
    for (let from = 0; from < ids.length; from++) {
        for (let to = 0; to < ids.length; to++) {
            let moved = moveItem(ids, from, to);
            ids.forEach((id, i) =>
                assert.equal(moved[placeWhileDragging(i, from, to)], id));
        }
    }
});

test('slotAt finds the nearest slot, and none when far away', () => {
    let slots = [0, 1, 2, 3].map(i =>
        ({ x: (i % 2) * 100, y: Math.floor(i / 2) * 80, width: 100, height: 80 }));
    assert.equal(slotAt(slots, 50, 40), 0);
    assert.equal(slotAt(slots, 140, 100), 3);
    assert.equal(slotAt(slots, 220, 40), 1);
    assert.equal(slotAt(slots, 600, 40), -1);
    assert.equal(slotAt([], 0, 0), -1);
});

test('moveFavourite moves among the apps that are shown', () => {
    assert.deepEqual(moveFavourite(ids, ids, 0, 4), ['b', 'c', 'd', 'e', 'a']);
    assert.deepEqual(moveFavourite(ids, ids, 3, 0), ['d', 'a', 'b', 'c', 'e']);
    assert.deepEqual(moveFavourite(ids, ids, 2, 2), ids);
});

test('moveFavourite keeps apps that are not installed', () => {
    let shown = ['a', 'c', 'e'];
    assert.deepEqual(moveFavourite(ids, shown, 0, 1), ['b', 'c', 'a', 'd', 'e']);
    assert.deepEqual(moveFavourite(ids, shown, 2, 0), ['e', 'a', 'b', 'c', 'd']);
    assert.deepEqual(moveFavourite(ids, ['x', 'a'], 0, 1), ids);
});
