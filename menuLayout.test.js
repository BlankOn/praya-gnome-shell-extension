import test from 'node:test';
import assert from 'node:assert/strict';
import { menuHeights } from './menuLayout.js';

const around = { max: 1000, header: 50, bottom: 250 };

test('no blank space under short content', () => {
    assert.deepEqual(menuHeights({ ...around, content: 300 }), { total: 600, content: 300 });
});

test('long content gets the full height and scrolls', () => {
    assert.deepEqual(menuHeights({ ...around, content: 5000 }), { total: 1000, content: 700 });
});

test('can be kept from shrinking', () => {
    assert.deepEqual(menuHeights({ ...around, content: 100, atLeast: 600 }),
        { total: 600, content: 300 });
    assert.equal(menuHeights({ ...around, content: 100, atLeast: 2000 }).total, 1000);
});

test('never a negative height', () => {
    assert.deepEqual(menuHeights({ max: 200, header: 50, bottom: 250, content: 300 }),
        { total: 200, content: 0 });
});
