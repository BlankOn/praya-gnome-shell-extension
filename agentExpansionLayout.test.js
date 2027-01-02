import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expansionRect, contentInsets, joinPanelEnds, openingRadius, withFlares } from './agentExpansionLayout.js';

const base = {
    pill: { x: 600, width: 200 },
    panel: { y: 0, height: 40 },
    monitor: { x: 0, y: 0, width: 1280, height: 800 },
    width: 400, height: 300,
};

test('grows out of the pill, below the panel', () => {
    assert.deepEqual(expansionRect({ ...base, progress: 0 }),
        { x: 600, y: 40, width: 200, height: 1, up: false });
    assert.deepEqual(expansionRect({ ...base, progress: 1 }),
        { x: 500, y: 40, width: 400, height: 300, up: false });
});

test('stays on the monitor', () => {
    const right = expansionRect({ ...base, pill: { x: 1060, width: 200 }, progress: 1 });
    assert.equal(right.x + right.width, 1280);
    const monitor = { x: 1280, y: 0, width: 300, height: 800 };
    const narrow = expansionRect({ ...base, pill: { x: 1300, width: 200 }, monitor, progress: 1 });
    assert.equal(narrow.x, 1280);
    assert.equal(narrow.width, 300);
});

test('grows up from a panel at the bottom', () => {
    const r = expansionRect({ ...base, panel: { y: 760, height: 40 }, progress: 0.5 });
    assert.equal(r.up, true);
    assert.equal(r.y + r.height, 760);
});

test('ends where a menu is', () => {
    const full = { x: 700, width: 500 };
    const at = progress => expansionRect({ ...base, width: undefined, full, progress });
    assert.deepEqual(at(0), { x: 600, y: 40, width: 200, height: 1, up: false });
    assert.deepEqual(at(1), { x: 700, y: 40, width: 500, height: 300, up: false });
});

const NONE = { corner: 0, rightCorner: 0, atEdge: false, atRightEdge: false };
const monitor = { x: 0, width: 1920 };

test('is in line with a round end of the panel it would reach past', () => {
    const ends = { left: 1080, right: 1916, leftCorner: 15, rightCorner: 20 };
    const join = (x, width = 440) => joinPanelEnds({ x, width, flare: 12, ends, monitor });
    assert.deepEqual(join(1082), { ...NONE, x: 1080, corner: 15 });
    assert.deepEqual(join(1000), { ...NONE, x: 1080, corner: 15 });
    assert.deepEqual(join(1107), { ...NONE, x: 1107 });
    assert.deepEqual(join(1470), { ...NONE, x: 1476, rightCorner: 20 });
    // Wider than that piece of the panel
    assert.deepEqual(join(1000, 900), { ...NONE, x: 1016, rightCorner: 20 });
});

test('is at the edge of the monitor when the gap would be thin', () => {
    const ends = { left: 0, right: 1920, leftCorner: 0, rightCorner: 0 };
    const join = (x, other) => joinPanelEnds(
        { x, width: 440, flare: 12, ends: { ...ends, ...other }, monitor });
    assert.deepEqual(join(1468), { ...NONE, x: 1480, atRightEdge: true });
    assert.deepEqual(join(1457), { ...NONE, x: 1480, atRightEdge: true });
    assert.deepEqual(join(1456), { ...NONE, x: 1456 });
    assert.deepEqual(join(12), { ...NONE, x: 0, atEdge: true });
    assert.deepEqual(join(24), { ...NONE, x: 24 });
    // That end of the panel is not at the edge
    assert.deepEqual(join(1468, { right: 1910 }), { ...NONE, x: 1468 });
});

test('grows along the end it is in line with', () => {
    const at = (sides, progress) => expansionRect({ ...base, width: undefined, progress,
        full: withFlares({ x: 500, width: 400, flare: 12, sides: { ...NONE, ...sides } }) });
    for (const progress of [0, 0.4, 1]) {
        for (const sides of [{ corner: 15 }, { atEdge: true }])
            assert.equal(at(sides, progress).x, 500);
        for (const sides of [{ rightCorner: 20 }, { atRightEdge: true }]) {
            const r = at(sides, progress);
            assert.equal(r.x + r.width, 900);
        }
    }
    assert.deepEqual(withFlares({ x: 500, width: 400, flare: 12, sides: NONE }),
        { x: 488, width: 424, anchor: null });
});

test('has corners like a circle first, that become less round', () => {
    const at = progress => openingRadius({ radius: 30, max: 200, progress });
    assert.equal(at(0), 200);
    assert.equal(at(1), 30);
    for (let p = 0.05; p <= 1; p += 0.05)
        assert.ok(at(p) < at(p - 0.05));
    // The content shows by then
    assert.ok(at(0.8) < 60);
    // Never more than fits
    assert.equal(openingRadius({ radius: 30, max: 10, progress: 0.5 }), 10);
    assert.equal(openingRadius({ radius: 30, max: -2, progress: 0 }), 0);
});

test('keeps the content inside the rounder corners while it opens', () => {
    const at = (progress, sides = NONE) => contentInsets({
        width: 300, height: 200, flare: 12, radius: 30, scale: 1, progress, sides });
    assert.deepEqual(at(1), { left: 0, right: 0 });
    assert.ok(at(0.8).left > at(0.95).left && at(0.95).left > 0);
    assert.equal(at(0.8, { ...NONE, atRightEdge: true }).right, 0);
    assert.equal(at(0.8, { ...NONE, atEdge: true }).left, 0);
    // No room at all yet
    assert.deepEqual(contentInsets({ width: 0, height: 0, flare: 12, radius: 30, scale: 1,
        progress: 0, sides: NONE }), { left: 0, right: 0 });
});
