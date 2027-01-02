import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanLimit, splitIndicators } from './limit.js';

const names = ({ shown, rest }) => [shown, rest].map(l => l.map(i => i.n).join(''));
const items = (text) => [...text].map(n => ({ n, active: n === n.toLowerCase() }));

test('cleanLimit: 1 to 3, anything else shows all', () => {
    assert.deepEqual([1, 2, 3].map(cleanLimit), [1, 2, 3]);
    for (const value of [0, 4, -1, 1.5, '2', null, undefined, NaN])
        assert.equal(cleanLimit(value), 0);
});

test('splitIndicators: the first ones stay', () => {
    assert.deepEqual(names(splitIndicators(items('abcd'), 2)), ['ab', 'dc']);
    assert.deepEqual(names(splitIndicators(items('abcd'), 1)), ['a', 'dcb']);
});

test('splitIndicators: nothing left over', () => {
    assert.deepEqual(names(splitIndicators(items('abcd'), 0)), ['abcd', '']);
    assert.deepEqual(names(splitIndicators(items('ab'), 2)), ['ab', '']);
    assert.deepEqual(names(splitIndicators([], 1)), ['', '']);
});

test('splitIndicators: those hidden by their app do not count', () => {
    assert.deepEqual(names(splitIndicators(items('AbCd'), 2)), ['AbCd', '']);
    assert.deepEqual(names(splitIndicators(items('Abcd'), 2)), ['Abc', 'd']);
});
