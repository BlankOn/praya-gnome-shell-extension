import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expansionRect, joinPanelEnds, withFlares } from './agentExpansionLayout.js';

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

test('is in line with a round end of the panel it would reach past', () => {
    const ends = { left: 1080, right: 1916, leftCorner: 15, rightCorner: 20 };
    const join = (x, width = 440) => joinPanelEnds({ x, width, flare: 12, ends });
    assert.deepEqual(join(1082), { x: 1080, corner: 15, rightCorner: 0 });
    assert.deepEqual(join(1000), { x: 1080, corner: 15, rightCorner: 0 });
    assert.deepEqual(join(1107), { x: 1107, corner: 0, rightCorner: 0 });
    assert.deepEqual(join(1470), { x: 1476, corner: 0, rightCorner: 20 });
    // Wider than that piece of the panel
    assert.deepEqual(join(1000, 900), { x: 1016, corner: 0, rightCorner: 20 });
    // Not floating
    assert.deepEqual(joinPanelEnds({ x: 12, width: 440, flare: 12,
        ends: { left: 0, right: 1920, leftCorner: 0, rightCorner: 0 } }),
    { x: 12, corner: 0, rightCorner: 0 });
});

test('grows along the end it is in line with', () => {
    const at = (sides, progress) => expansionRect({ ...base, width: undefined, progress,
        full: withFlares({ x: 500, width: 400, flare: 12, ...sides }) });
    for (const progress of [0, 0.4, 1]) {
        assert.equal(at({ corner: 15, rightCorner: 0 }, progress).x, 500);
        const r = at({ corner: 0, rightCorner: 20 }, progress);
        assert.equal(r.x + r.width, 900);
    }
    assert.deepEqual(withFlares({ x: 500, width: 400, flare: 12, corner: 0, rightCorner: 0 }),
        { x: 488, width: 424, anchor: null });
});
