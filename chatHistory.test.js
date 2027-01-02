/* chatHistory.test.js
 *
 * Unit tests for the past conversations of the AI chat. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    MAX_CHATS, chatRecord, chatTitle, completeHistory, parseChats, removeChat, saveChat,
    serializeChats,
} from './chatHistory.js';

const TOOL = { name: 'run_command', source: 'terminal', alwaysAsk: true, description: 'x', inputSchema: {} };

test('the title is how it began', () => {
    assert.equal(chatTitle([{ type: 'error', text: 'x' }, { type: 'user', text: ' open\n firefox ' }]), 'open firefox');
    assert.equal(chatTitle([]), '');
    let long = chatTitle([{ type: 'user', text: '😀'.repeat(200) }]);
    assert.equal([...long].length, 80);
    assert.ok(long.endsWith('…'));
});

test('nothing to keep without a message of the user', () => {
    assert.equal(chatRecord('a', [], [], 1), null);
    assert.equal(chatRecord('a', [{ type: 'error', text: 'x' }], [], 1), null);
});

test('a record has what is needed to show and to go on', () => {
    let items = [
        { type: 'user', text: 'list' },
        { type: 'tool', tool: TOOL, arguments: { command: 'ls' }, status: 'done', output: 'a', answer: null, expanded: true },
        { type: 'tool', tool: TOOL, arguments: {}, status: 'waiting', output: '', answer() {} },
        { type: 'tool', tool: TOOL, arguments: {}, status: 'running', output: 'x'.repeat(9000) },
        { type: 'assistant', text: 'Done' },
    ];
    let history = [{ role: 'user', content: 'list' }];
    let record = chatRecord('id1', items, history, 123);
    assert.equal(record.id, 'id1');
    assert.equal(record.title, 'list');
    assert.equal(record.updated, 123);
    assert.deepEqual(record.items[1], {
        type: 'tool', tool: { name: 'run_command', source: 'terminal', server: undefined, title: undefined },
        arguments: { command: 'ls' }, status: 'done', output: 'a',
    });
    assert.deepEqual(record.items.map(i => i.status), [undefined, 'done', 'stopped', 'stopped', undefined]);
    assert.ok(record.items[3].output.length < 4100);
    // Survives the file
    assert.deepEqual(parseChats(serializeChats([record]))[0].items[4], { type: 'assistant', text: 'Done' });
});

test('a call without all of its results is left out of the history', () => {
    let call = n => ({ role: 'assistant', content: '', toolCalls: Array.from({ length: n }, (_, i) => ({ id: `c${i}` })) });
    let result = { role: 'tool', id: 'c0', content: 'x' };
    let user = { role: 'user', content: 'hi' };
    let whole = [user, call(2), result, result, { role: 'assistant', content: 'ok' }];
    assert.equal(completeHistory(whole), whole);
    assert.deepEqual(completeHistory([user, call(2), result]), [user]);
    assert.deepEqual(completeHistory([user, call(1)]), [user]);
    assert.deepEqual(completeHistory([user, call(1), result, user, call(2), result, user]),
        [user, call(1), result, user]);
    assert.deepEqual(completeHistory([]), []);
});

test('the newest is first, each once, and not too many', () => {
    let chat = id => ({ id, title: id, updated: 1, items: [], history: [] });
    let chats = saveChat(saveChat([], chat('a')), chat('b'));
    assert.deepEqual(chats.map(c => c.id), ['b', 'a']);
    chats = saveChat(chats, { ...chat('a'), title: 'again' });
    assert.deepEqual(chats.map(c => c.title), ['again', 'b']);
    for (let i = 0; i < MAX_CHATS + 10; i++)
        chats = saveChat(chats, chat(`n${i}`));
    assert.equal(chats.length, MAX_CHATS);
    assert.equal(chats[0].id, `n${MAX_CHATS + 9}`);
    assert.deepEqual(removeChat(chats, chats[0].id).length, MAX_CHATS - 1);
    assert.equal(removeChat(chats, 'nope').length, MAX_CHATS);
});

test('a broken file gives an empty list', () => {
    for (let text of ['', 'not json', 'null', '[]', '{"chats": 3}'])
        assert.deepEqual(parseChats(text), [], text);
    let good = { id: 'a', title: 't', updated: 1, items: [{ type: 'user', text: 'x' }], history: [] };
    let text = JSON.stringify({ chats: [good, null, { id: 1 }, { ...good, items: 'x' },
        { ...good, id: 'b', items: [{ type: 'tool' }] }, { ...good, id: 'c', items: [null] }] });
    assert.deepEqual(parseChats(text), [good]);
});

test('images are kept with a message, and give it a title', async () => {
    const { chatRecord, chatTitle } = await import('./chatHistory.js');
    let items = [
        { type: 'user', text: '', images: ['/i/a.png', 'relative.png'] },
        { type: 'assistant', text: 'A cat.' },
    ];
    let record = chatRecord('c', items, [{ role: 'user', content: '', images: ['/i/a.png'] }], 1);
    assert.equal(record.title, 'Image');
    assert.deepEqual(record.items[0], { type: 'user', text: '', images: ['/i/a.png'] });
    assert.deepEqual(record.items[1], { type: 'assistant', text: 'A cat.' });
    assert.deepEqual(record.history[0].images, ['/i/a.png']);
    assert.equal(chatTitle([{ type: 'user', text: 'hi', images: ['/i/a.png'] }]), 'hi');
});

test('the last messages are shown first, older ones page by page', async () => {
    const { PAGE, firstShown, olderFrom } = await import('./chatHistory.js');
    assert.equal(firstShown(0), 0);
    assert.equal(firstShown(PAGE), 0);
    assert.equal(firstShown(PAGE + 7), 7);
    assert.equal(olderFrom(PAGE + 7), 7);
    assert.equal(olderFrom(7), 0);
    assert.equal(olderFrom(0), 0);
});

test('the chat to go on with is the one used last', async () => {
    const { chatToResume } = await import('./chatHistory.js');
    assert.equal(chatToResume([{ id: 'new' }, { id: 'old' }]).id, 'new');
    assert.equal(chatToResume([]), null);
    assert.equal(chatToResume(undefined), null);
});
