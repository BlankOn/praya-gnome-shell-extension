import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    updateAgent, visibleAgents, pillAgents, iconAgents, nextAgent, markSeen, dismiss,
    saveAgents, restoreAgents,
    isAmbiguous, processStart, findAgentWindow,
} from './agentList.js';

test('updateAgent: a session goes from started to done', () => {
    const agents = new Map();
    updateAgent(agents, 'a', { state: 'idle', name: 'praya', pid: 10, pids: [9, 8], time: 1 }, 0);
    assert.deepEqual(visibleAgents(agents), []);

    updateAgent(agents, 'a', { state: 'running', prompt: true, time: 2 }, 1000);
    updateAgent(agents, 'a', { state: 'running', activity: 'edit', detail: 'x.js', time: 3 }, 5000);
    const agent = agents.get('a');
    assert.equal(agent.activity, 'edit');
    assert.equal(agent.detail, 'x.js');
    assert.equal(agent.since, 1000);
    assert.deepEqual(agent.pids, [9, 8]);

    // Says only that it goes on: keep showing the last step
    updateAgent(agents, 'a', { state: 'running', time: 4 }, 6000);
    assert.equal(agent.activity, 'edit');

    updateAgent(agents, 'a', { state: 'done', time: 5 }, 9000);
    assert.equal(agent.activity, '');
    assert.equal(agent.since, 9000);
});

test('updateAgent: late reports are ignored', () => {
    const agents = new Map();
    updateAgent(agents, 'a', { state: 'done', time: 20 }, 0);
    assert.equal(updateAgent(agents, 'a', { state: 'running', time: 19 }, 1), null);
    assert.equal(agents.get('a').state, 'done');
});

test('updateAgent: only the one who asked ends a question', () => {
    const agents = new Map();
    updateAgent(agents, 'a', { state: 'running', prompt: true, time: 1 }, 100);
    updateAgent(agents, 'a', { state: 'ask', activity: 'question', detail: 'Which?', time: 2 }, 200);
    assert.equal(updateAgent(agents, 'a', { state: 'running', part: 'sub', time: 3 }, 300), null);
    assert.equal(agents.get('a').state, 'ask');
    updateAgent(agents, 'a', { state: 'running', time: 4 }, 400);
    assert.equal(agents.get('a').state, 'running');
    // Time spent waiting for the answer is part of the task
    assert.equal(agents.get('a').since, 100);

    // A new prompt ends it whoever asked
    updateAgent(agents, 'a', { state: 'ask', part: 'sub', time: 5 }, 500);
    updateAgent(agents, 'a', { state: 'running', prompt: true, time: 6 }, 600);
    assert.equal(agents.get('a').state, 'running');
    assert.equal(agents.get('a').since, 600);
});

test('updateAgent: refuses nonsense', () => {
    const agents = new Map();
    assert.equal(updateAgent(agents, '', { state: 'done' }, 0), null);
    assert.equal(updateAgent(agents, 'a', { state: 'flying' }, 0), null);
    updateAgent(agents, 'a', { state: 'done', name: 'a\n\nb', pids: [1, -3, 'x', 7], title: 'y'.repeat(999) }, 0);
    assert.equal(agents.get('a').name, 'a b');
    assert.deepEqual(agents.get('a').pids, [7]);
    assert.equal(agents.get('a').title.length, 200);
    for (let i = 0; i < 100; i++)
        updateAgent(agents, `n${i}`, { state: 'done' }, 0);
    assert.equal(agents.size, 50);
});

test('visibleAgents: who waits for the user first, then what runs, longest first', () => {
    const agents = new Map();
    updateAgent(agents, 'run', { state: 'running' }, 1);
    updateAgent(agents, 'done', { state: 'done' }, 2);
    updateAgent(agents, 'late', { state: 'ask' }, 4);
    updateAgent(agents, 'early', { state: 'ask' }, 3);
    updateAgent(agents, 'bad', { state: 'error' }, 5);
    updateAgent(agents, 'idle', { state: 'idle' }, 6);
    assert.deepEqual(visibleAgents(agents).map(a => a.id),
        ['early', 'late', 'run', 'bad', 'done']);
});

test('markSeen: only what has ended can be seen', () => {
    assert.equal(markSeen({ state: 'ask' }), false);
    assert.equal(markSeen({ state: 'running' }), false);
    const agent = { state: 'done' };
    assert.equal(markSeen(agent), true);
    assert.equal(agent.state, 'done');
    assert.equal(markSeen(agent), false);
});

test('dismiss: what has ended stays until removed, and comes back when it goes on', () => {
    const agents = new Map();
    const ids = list => list(visibleAgents(agents)).map(a => a.id);
    const all = visible => visible;
    updateAgent(agents, 'a', { state: 'done' }, 1);
    updateAgent(agents, 'b', { state: 'running' }, 2);
    assert.equal(dismiss(agents.get('b')), false);

    markSeen(agents.get('a'));
    assert.deepEqual(ids(all), ['b', 'a']);
    assert.deepEqual(ids(pillAgents), ['b']);
    updateAgent(agents, 'b', { state: 'done' }, 3);
    markSeen(agents.get('b'));
    assert.deepEqual(ids(pillAgents), ['a']);

    assert.equal(dismiss(agents.get('a')), true);
    assert.deepEqual(ids(all), ['b']);
    updateAgent(agents, 'a', { state: 'running', prompt: true }, 4);
    assert.deepEqual(ids(pillAgents), ['a']);
    assert.equal(agents.get('a').seen, false);
});

test('isAmbiguous: same name twice', () => {
    const a = { name: 'praya' }, b = { name: 'praya' }, c = { name: 'nonton' };
    assert.equal(isAmbiguous(a, [a, b, c]), true);
    assert.equal(isAmbiguous(c, [a, b, c]), false);
});

test('processStart: reads past a name with brackets', () => {
    const rest = Array.from({ length: 30 }, (_, i) => `f${i}`).join(' ');
    assert.equal(processStart(`12 (we) ird)) ${rest}`), 'f19');
    assert.equal(processStart(''), '');
});

test('findAgentWindow: nearest ancestor, then last used', () => {
    const first = { pid: 5 }, second = { pid: 5 }, far = { pid: 9 };
    assert.equal(findAgentWindow({ pids: [3, 5, 9] }, [far, first, second]), first);
    assert.equal(findAgentWindow({ pids: [3] }, [far]), null);
});

test('pillAgents: what runs takes turns, unless one waits for the user', () => {
    const agents = new Map();
    updateAgent(agents, 'a', { state: 'running' }, 1);
    updateAgent(agents, 'b', { state: 'running' }, 2);
    updateAgent(agents, 'c', { state: 'done' }, 3);
    const ids = () => pillAgents(visibleAgents(agents)).map(a => a.id);
    // Not the one that is done, while others go on
    assert.deepEqual(ids(), ['a', 'b']);
    updateAgent(agents, 'c', { state: 'error' }, 4);
    assert.deepEqual(ids(), ['c']);
    updateAgent(agents, 'b', { state: 'ask' }, 5);
    assert.deepEqual(ids(), ['b']);
});

test('nextAgent: goes around, and starts over when the last one is gone', () => {
    const turns = [{ id: 'a' }, { id: 'b' }];
    assert.equal(nextAgent(turns, 'a').id, 'b');
    assert.equal(nextAgent(turns, 'b').id, 'a');
    assert.equal(nextAgent(turns, 'gone').id, 'a');
    assert.equal(nextAgent([], 'a'), undefined);
});

test('saveAgents, restoreAgents: the list after logging out', () => {
    const agents = new Map();
    updateAgent(agents, 'run', { state: 'running', title: 'Fix it', pid: 10, pids: [10, 9] }, 1);
    updateAgent(agents, 'live', { state: 'running', pid: 11, pids: [11] }, 2);
    updateAgent(agents, 'done', { state: 'done' }, 3);
    updateAgent(agents, 'idle', { state: 'idle' }, 4);
    markSeen(agents.get('done'));
    const gone = new Map([
        ['quit', { agent: { id: 'quit', name: 'q', state: 'ask', pid: 11 }, at: 90000 }],
        ['old', { agent: { id: 'old', name: 'o', state: 'done' }, at: 10000 }],
    ]);
    const data = JSON.parse(JSON.stringify(saveAgents(agents, gone, 100000)));
    const restored = restoreAgents(data, agent => agent.pid === 11);

    assert.deepEqual(Object.fromEntries([...restored].map(([id, a]) => [id, a.state])),
        { run: 'stopped', live: 'running', done: 'done', quit: 'stopped' });
    assert.equal(restored.get('run').title, 'Fix it');
    assert.equal(restored.get('run').since, 100000);
    assert.equal(restored.get('run').pid, 0);
    assert.equal(restored.get('quit').since, 90000);
    assert.deepEqual(restored.get('live').pids, [11]);
    assert.equal(restored.get('done').seen, true);

    // Resuming the session takes it from there; agents cannot say 'stopped'
    assert.equal(updateAgent(restored, 'run', { state: 'stopped' }, 1), null);
    updateAgent(restored, 'run', { state: 'running', prompt: true, time: 1 }, 200000);
    assert.equal(restored.get('run').state, 'running');
    assert.equal(dismiss(restored.get('quit')), true);
});

test('restoreAgents: a damaged file', () => {
    for (const data of [null, 5, {}, { agents: 'x' }, { agents: [null, {}, { id: 3 }, { id: 'a', state: 'odd' }] }])
        assert.equal(restoreAgents(data, () => false).size, 0);
});

test('iconAgents: the first of the list is the rightmost icon', () => {
    const agents = new Map();
    updateAgent(agents, 'done', { state: 'done' }, 1);
    updateAgent(agents, 'old', { state: 'done' }, 2);
    updateAgent(agents, 'run', { state: 'running' }, 3);
    const visible = visibleAgents(agents);
    assert.deepEqual(visible.map(a => a.id), ['run', 'done', 'old']);
    assert.deepEqual(iconAgents(visible, 5).map(a => a.id), ['old', 'done', 'run']);
    // With no room for all, the last of the list go
    assert.deepEqual(iconAgents(visible, 2).map(a => a.id), ['done', 'run']);
    assert.deepEqual(iconAgents(visible, 0), []);
});
