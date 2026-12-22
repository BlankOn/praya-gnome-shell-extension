import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isLeftoverUnit } from './leftoverUnit.js';

test('isLeftoverUnit: a portal from before this shell is left over', () => {
    const shell = 5_000_000;
    // Started at logout, before this shell; still starting or running.
    assert.equal(isLeftoverUnit({activeState: 'activating', startedAt: 4_000_000}, shell), true);
    assert.equal(isLeftoverUnit({activeState: 'active', startedAt: 4_000_000}, shell), true);
    // Started by this session.
    assert.equal(isLeftoverUnit({activeState: 'active', startedAt: 6_000_000}, shell), false);
    assert.equal(isLeftoverUnit({activeState: 'activating', startedAt: 6_000_000}, shell), false);
    // Not running: D-Bus starts it again when needed.
    assert.equal(isLeftoverUnit({activeState: 'inactive', startedAt: 4_000_000}, shell), false);
    assert.equal(isLeftoverUnit({activeState: 'failed', startedAt: 4_000_000}, shell), false);
    // Unknown times: leave it alone.
    assert.equal(isLeftoverUnit({activeState: 'active', startedAt: 0}, shell), false);
    assert.equal(isLeftoverUnit({activeState: 'active', startedAt: 4_000_000}, 0), false);
    assert.equal(isLeftoverUnit(null, shell), false);
});
