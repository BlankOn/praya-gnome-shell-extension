import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expansionRect } from './agentExpansionLayout.js';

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
