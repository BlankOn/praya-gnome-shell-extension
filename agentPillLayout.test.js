import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitPill } from './agentPillLayout.js';

const base = {
    base: 54, icon: 16, iconGap: 4, more: 26, gap: 6, text: 200, minText: 40, count: 3, maxIcons: 8,
};
const fit = (available, other) => fitPill({ ...base, ...other, available });

test('shows all when there is room', () => {
    assert.deepEqual(fit(Infinity), { icons: 3, text: 200 });
    assert.deepEqual(fit(316), { icons: 3, text: 200 });
    assert.deepEqual(fit(Infinity, { count: 12 }), { icons: 8, text: 200 });
});

test('makes the text shorter, then drops it, then icons', () => {
    assert.deepEqual(fit(300), { icons: 3, text: 184 });
    assert.deepEqual(fit(156), { icons: 3, text: 40 });
    assert.deepEqual(fit(155), { icons: 3, text: 0 });
    assert.deepEqual(fit(110), { icons: 3, text: 0 });
    // The +2 needs room as well
    assert.deepEqual(fit(109), { icons: 1, text: 0 });
    assert.deepEqual(fit(95), { icons: 0, text: 0 });
    // Short enough to show in full
    assert.deepEqual(fit(140, { text: 20 }), { icons: 3, text: 20 });
});

test('never takes more than there is', () => {
    for (let available = 54; available < 420; available++) {
        for (const count of [1, 3, 12]) {
            const { icons, text } = fit(available, { count });
            const width = 54 + icons * 16 + Math.max(0, icons - 1) * 4 +
                (icons > 0 && icons < count ? 26 : 0) +
                (text ? 6 + text : 0);
            assert.ok(width <= available, `${width} in ${available} with ${count}`);
        }
    }
});
