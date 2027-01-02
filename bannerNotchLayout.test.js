import test from 'node:test';
import assert from 'node:assert/strict';

import { bannerNotchRect } from './bannerNotchLayout.js';

const panelBottom = 44;
const flare = 12;
const at = y => bannerNotchRect({ banner: { x: 700, y, width: 500, height: 100 }, panelBottom, flare });

test('the notch of a banner follows it out of the panel', () => {
    // All the way out: as tall as the banner, with the curves at its sides
    assert.deepEqual(at(44), { x: 688, y: 44, width: 524, height: 100, clipTop: 0, progress: 1 });
    // Halfway: what is above the end of the panel is hidden
    assert.deepEqual(at(-6), { x: 688, y: 44, width: 524, height: 50, clipTop: 50, progress: 0.5 });
    // GNOME lets it bounce a little past its place
    assert.deepEqual(at(50), { x: 688, y: 44, width: 524, height: 106, clipTop: 0, progress: 1 });
});

test('no notch while the banner is behind the panel, or has no size', () => {
    assert.equal(at(-56), null);
    assert.equal(at(-200), null);
    assert.equal(bannerNotchRect({ banner: { x: 0, y: 44, width: 0, height: 100 }, panelBottom, flare }), null);
    assert.equal(bannerNotchRect({ banner: { x: 0, y: 44, width: 500, height: 0 }, panelBottom, flare }), null);
});
