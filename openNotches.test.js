/* openNotches.test.js
 *
 * Unit tests for having one notch open at a time. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { notchClosed, notchOpened } from './openNotches.js';

test('the one that opens closes the others', () => {
    const log = [];
    const chat = {}, agents = {};
    notchOpened(chat, () => log.push('chat'));
    notchOpened(agents, () => log.push('agents'));
    assert.deepEqual(log, ['chat']);
    // Not itself, when it tells again
    notchOpened(agents, () => log.push('agents'));
    assert.deepEqual(log, ['chat']);
    notchOpened(chat, () => log.push('chat'));
    assert.deepEqual(log, ['chat', 'agents']);
    // What closed by itself is not closed again
    notchClosed(chat);
    notchOpened(agents, () => log.push('agents'));
    assert.deepEqual(log, ['chat', 'agents']);
    notchClosed(agents);
});

test('one that fails to close does not stop the next', () => {
    const a = {}, b = {}, c = {};
    let closed = 0;
    notchOpened(a, () => {
        throw new Error('gone');
    });
    notchOpened(b, () => closed++);
    notchOpened(c, () => {});
    assert.equal(closed, 1);
    notchClosed(c);
});

test('closing another while being closed does not loop', () => {
    const a = {}, b = {};
    let count = 0;
    notchOpened(a, () => {
        count++;
        notchClosed(a);
    });
    notchOpened(b, () => count++);
    assert.equal(count, 1);
    notchClosed(b);
});
