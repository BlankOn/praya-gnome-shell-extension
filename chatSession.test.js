/* chatSession.test.js
 *
 * Unit tests for the conversation of the AI chat. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChatSession, MAX_STEPS, MAX_TOOLS, StopSignal } from './chatSession.js';

const TERMINAL = { name: 'run_command', source: 'terminal', alwaysAsk: true };
const READ = { name: 'gnome_list', source: 'gnome', readOnly: true };
const MCP = { name: 'files__read', source: 'mcp', server: 'files', title: 'read' };

const reply = content => ({ content, error: null });
const calls = (...toolCalls) => ({
    content: '', error: null, native: { n: 1 },
    toolCalls: toolCalls.map(([name, args], i) => ({ id: `c${i}`, name, arguments: args })),
});
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// @replies: what the model says, in order; a function gets the request
function create({ replies, tools = [TERMINAL, READ, MCP], errors = [], run, onWaiting, onIdle, saved, isAutonomous, getStamp } = {}) {
    let log = { asked: [], called: [] };
    let session = new ChatSession({
        ask: async (request, signal) => {
            log.asked.push(structuredClone(request));
            let next = replies.shift();
            return typeof next === 'function' ? next(request, signal) : next;
        },
        listTools: async () => ({ tools, errors }),
        callTool: async (id, name, args, signal) => {
            log.called.push([name, args]);
            return run ? run(name, args, signal) : { content: `ran ${name}`, isError: false };
        },
        getSystem: () => 'SYSTEM',
        getStamp,
        onWaiting,
        onIdle,
        saved,
        isAutonomous,
    });
    return { session, log };
}
const types = session => session.items.map(i => (i.type === 'tool' ? `tool:${i.status}` : i.type));
const waiting = session => session.items.find(i => i.status === 'waiting');

test('a question and its answer', async () => {
    let { session, log } = create({ replies: [reply('Hello')] });
    await session.send('Hi');
    assert.deepEqual(types(session), ['user', 'assistant']);
    assert.equal(session.busy, false);
    assert.equal(log.asked[0].system, 'SYSTEM');
    assert.deepEqual(log.asked[0].messages, [{ role: 'user', content: 'Hi' }]);
});

test('the time goes with each message, as it was when that was sent', async () => {
    let times = ['Monday 09:00', 'Monday 09:05'];
    let { session, log } = create({
        replies: [{ content: 'One', error: null }, { content: 'Two', error: null }],
        getStamp: () => times.shift(),
    });
    await session.send('First');
    await session.send('Second');
    // What the model gets: the first message keeps its own time
    assert.deepEqual(log.asked[1].messages.filter(m => m.role === 'user').map(m => m.content),
        ['[Monday 09:00]\nFirst', '[Monday 09:05]\nSecond']);
    // What the user sees is what they wrote
    assert.deepEqual(session.items.filter(i => i.type === 'user').map(i => i.text), ['First', 'Second']);
});

test('no instructions when there are no tools', async () => {
    let { session, log } = create({ replies: [reply('Hello')], tools: [] });
    await session.send('Hi');
    assert.equal(log.asked[0].system, '');
});

test('the history goes along with the next message', async () => {
    let { session, log } = create({ replies: [reply('One'), reply('Two')] });
    await session.send('a');
    await session.send('b');
    assert.deepEqual(log.asked[1].messages.map(m => m.content), ['a', 'One', 'b']);
});

test('a read-only tool runs without asking', async () => {
    let { session, log } = create({ replies: [calls(['gnome_list', {}]), reply('Done')] });
    await session.send('list');
    assert.deepEqual(types(session), ['user', 'tool:done', 'assistant']);
    assert.deepEqual(log.called, [['gnome_list', {}]]);
    let history = log.asked[1].messages;
    assert.deepEqual(history[1].toolCalls[0].name, 'gnome_list');
    assert.deepEqual(history[1].native, { n: 1 });
    assert.deepEqual(history[2], { role: 'tool', id: 'c0', content: 'ran gnome_list', isError: false });
});

test('a command waits for the user, and runs when allowed', async () => {
    let asked = 0;
    let { session, log } = create({
        replies: [calls(['run_command', { command: 'ls' }]), reply('Done')],
        onWaiting: () => asked++,
    });
    let done = session.send('list files');
    await tick();
    assert.deepEqual(types(session), ['user', 'tool:waiting']);
    assert.deepEqual(log.called, []);
    assert.equal(asked, 1);
    waiting(session).answer('once');
    await done;
    assert.deepEqual(types(session), ['user', 'tool:done', 'assistant']);
    assert.deepEqual(log.called, [['run_command', { command: 'ls' }]]);
});

test('a denied command does not run, and the model is told', async () => {
    let { session, log } = create({
        replies: [calls(['run_command', { command: 'rm -rf /' }]), reply('OK')],
    });
    let done = session.send('clean up');
    await tick();
    waiting(session).answer('deny');
    await done;
    assert.deepEqual(types(session), ['user', 'tool:denied', 'assistant']);
    assert.deepEqual(log.called, []);
    let result = log.asked[1].messages[2];
    assert.equal(result.isError, true);
    assert.match(result.content, /did not allow/);
});

test('an unknown answer is a no', async () => {
    let { session, log } = create({ replies: [calls(['run_command', {}]), reply('OK')] });
    let done = session.send('x');
    await tick();
    waiting(session).answer(undefined);
    await done;
    assert.deepEqual(log.called, []);
});

test('allowed for the chat: not asked again', async () => {
    let { session, log } = create({
        replies: [calls(['files__read', { path: 'a' }]), calls(['files__read', { path: 'b' }]), reply('Done')],
    });
    let done = session.send('read');
    await tick();
    waiting(session).answer('always');
    await done;
    assert.deepEqual(types(session), ['user', 'tool:done', 'tool:done', 'assistant']);
    assert.equal(log.called.length, 2);
});

test('the terminal asks each time, whatever the answer was', async () => {
    let { session, log } = create({
        replies: [calls(['run_command', { command: 'a' }]), calls(['run_command', { command: 'b' }]), reply('Done')],
    });
    let done = session.send('run');
    await tick();
    waiting(session).answer('always');
    await tick();
    await tick();
    assert.equal(waiting(session).arguments.command, 'b');
    assert.equal(log.called.length, 1);
    waiting(session).answer('once');
    await done;
    assert.equal(log.called.length, 2);
});

test('several calls in one reply each get a result, in order', async () => {
    let { session, log } = create({
        replies: [calls(['gnome_list', {}], ['run_command', { command: 'x' }], ['gnome_list', { a: 1 }]), reply('Done')],
    });
    let done = session.send('go');
    await tick();
    waiting(session).answer('deny');
    await done;
    let results = log.asked[1].messages.slice(2);
    assert.deepEqual(results.map(m => [m.id, m.isError]), [['c0', false], ['c1', true], ['c2', false]]);
});

test('a tool that does not exist, and arguments that are no JSON', async () => {
    let { session, log } = create({
        replies: [calls(['nope', {}], ['run_command', null]), reply('Sorry')],
    });
    await session.send('go');
    assert.deepEqual(types(session), ['user', 'tool:failed', 'tool:failed', 'assistant']);
    assert.deepEqual(log.called, []);
    assert.deepEqual(log.asked[1].messages.slice(2).map(m => m.isError), [true, true]);
});

test('a tool that fails or throws', async () => {
    let { session, log } = create({
        replies: [calls(['gnome_list', {}], ['gnome_list', { boom: true }]), reply('Hm')],
        run: (name, args) => {
            if (args.boom)
                throw new Error('no bus');
            return { content: 'exit 3', isError: true };
        },
    });
    await session.send('go');
    assert.deepEqual(types(session), ['user', 'tool:failed', 'tool:failed', 'assistant']);
    assert.equal(session.items[2].output, 'no bus');
    assert.equal(log.asked[1].messages[3].content, 'no bus');
});

test('an error of the provider is shown, not sent back', async () => {
    let { session, log } = create({
        replies: [{ content: null, error: 'HTTP 500' }, reply('Now it works')],
    });
    await session.send('a');
    assert.deepEqual(types(session), ['user', 'error']);
    assert.equal(session.busy, false);
    await session.send('b');
    assert.deepEqual(log.asked[1].messages, [
        { role: 'user', content: 'a' }, { role: 'user', content: 'b' },
    ]);
});

test('asking that throws', async () => {
    let { session } = create({ replies: [() => { throw new Error('offline'); }] });
    await session.send('a');
    assert.deepEqual(types(session), ['user', 'error']);
    assert.equal(session.items[1].text, 'offline');
    assert.equal(session.busy, false);
});

test('errors of MCP servers are shown once', async () => {
    let { session } = create({
        replies: [reply('1'), reply('2')],
        errors: [{ server: 'files', message: 'not found' }],
    });
    await session.send('a');
    await session.send('b');
    assert.equal(session.items.filter(i => i.type === 'error').length, 1);
    assert.equal(session.items.find(i => i.type === 'error').text, 'files: not found');
});

test('no more tools than the provider takes', async () => {
    let tools = Array.from({ length: MAX_TOOLS + 5 }, (_, i) => ({ name: `t${i}`, source: 'mcp' }));
    let { session, log } = create({ replies: [reply('ok')], tools });
    await session.send('a');
    assert.equal(log.asked[0].tools.length, MAX_TOOLS);
    assert.equal(session.items.filter(i => i.type === 'error').length, 1);
});

test('stopping while the model thinks', async () => {
    let { session } = create({
        replies: [(_request, signal) => new Promise(resolve =>
            signal.onStop(() => resolve({ content: null, error: 'cancelled' })))],
    });
    let done = session.send('a');
    await tick();
    assert.equal(session.busy, true);
    session.stop();
    await done;
    assert.deepEqual(types(session), ['user']);
    assert.equal(session.busy, false);
});

test('stopping while it waits for the user keeps the history valid', async () => {
    let { session, log } = create({
        replies: [calls(['run_command', { command: 'a' }], ['gnome_list', {}]), reply('Again')],
    });
    let done = session.send('a');
    await tick();
    session.stop();
    await done;
    assert.deepEqual(types(session), ['user', 'tool:stopped']);
    assert.deepEqual(log.called, []);
    assert.equal(session.busy, false);

    await session.send('b');
    let history = log.asked[1].messages;
    assert.deepEqual(history.map(m => m.role), ['user', 'assistant', 'tool', 'tool', 'user']);
    assert.deepEqual(history.slice(2, 4).map(m => m.id), ['c0', 'c1']);
});

test('stopping a running tool', async () => {
    let { session, log } = create({
        replies: [calls(['gnome_list', {}]), reply('never')],
        run: (_name, _args, signal) => new Promise(resolve =>
            signal.onStop(() => resolve({ content: 'Stopped by the user.', isError: true }))),
    });
    let done = session.send('a');
    await tick();
    assert.deepEqual(types(session), ['user', 'tool:running']);
    session.stop();
    await done;
    assert.deepEqual(types(session), ['user', 'tool:stopped']);
    assert.equal(log.asked.length, 1);
});

test('a second message while busy is ignored', async () => {
    let { session, log } = create({ replies: [calls(['run_command', {}]), reply('Done')] });
    let done = session.send('a');
    await tick();
    await session.send('b');
    assert.equal(session.items.filter(i => i.type === 'user').length, 1);
    waiting(session).answer('once');
    await done;
    assert.equal(log.asked.length, 2);
});

test('a model that never stops is stopped', async () => {
    let replies = Array.from({ length: MAX_STEPS + 5 }, () => calls(['gnome_list', {}]));
    let { session, log } = create({ replies });
    await session.send('a');
    assert.equal(log.asked.length, MAX_STEPS);
    assert.equal(session.items.at(-1).type, 'error');
    assert.equal(session.busy, false);
});

test('the view hears of everything', async () => {
    let { session } = create({ replies: [calls(['run_command', {}]), reply('Done')] });
    let events = [];
    session.view = {
        onAdded: item => events.push(`+${item.type}`),
        onChanged: item => events.push(`~${item.status}`),
        onBusy: busy => events.push(`busy:${busy}`),
    };
    let done = session.send('a');
    await tick();
    waiting(session).answer('once');
    await done;
    assert.deepEqual(events, ['+user', 'busy:true', '+tool', '~running', '~done', '+assistant', 'busy:false']);
});

test('destroying it stops it and tells nobody', async () => {
    let asked = 0;
    let { session, log } = create({
        replies: [calls(['run_command', {}]), reply('Done')], onWaiting: () => asked++,
    });
    let done = session.send('a');
    await tick();
    session.view = { onAdded() { throw new Error('gone'); }, onChanged() { throw new Error('gone'); }, onBusy() { throw new Error('gone'); } };
    session.destroy();
    await done;
    assert.deepEqual(log.called, []);
    assert.equal(asked, 1);
});

test('going on with a conversation that was kept', async () => {
    let idle = 0;
    let first = create({ replies: [calls(['gnome_list', {}]), reply('Done')], onIdle: () => idle++ });
    await first.session.send('list');
    assert.equal(idle, 1);
    let saved = JSON.parse(JSON.stringify({ items: first.session.items, history: first.session.history }));

    let { session, log } = create({ replies: [reply('More')], saved });
    assert.deepEqual(types(session), ['user', 'tool:done', 'assistant']);
    await session.send('and then?');
    assert.deepEqual(log.asked[0].messages.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'user']);
    assert.deepEqual(types(session), ['user', 'tool:done', 'assistant', 'user', 'assistant']);
});

test('not told that it is idle once destroyed', async () => {
    let idle = 0;
    let { session } = create({ replies: [calls(['run_command', {}])], onIdle: () => idle++ });
    let done = session.send('a');
    await tick();
    session.destroy();
    await done;
    assert.equal(idle, 0);
});

test('autonomous: nothing is asked, not even for the terminal', async () => {
    let waiting = 0, autonomous = true;
    let { session, log } = create({
        replies: [calls(['run_command', { command: 'ls' }], ['files__read', {}]), reply('Done'),
            calls(['run_command', { command: 'ls' }])],
        onWaiting: () => waiting++,
        isAutonomous: () => autonomous,
    });
    await session.send('go');
    assert.deepEqual(types(session), ['user', 'tool:done', 'tool:done', 'assistant']);
    assert.equal(waiting, 0);
    assert.equal(log.called.length, 2);
    // Turned off again: it asks, as nothing was allowed meanwhile
    autonomous = false;
    session.send('again');
    await tick();
    assert.equal(session.items.at(-1).status, 'waiting');
    assert.equal(waiting, 1);
    session.destroy();
});

test('StopSignal', () => {
    let signal = new StopSignal();
    let count = 0;
    let forget = signal.onStop(() => count++);
    signal.onStop(() => count++);
    forget();
    signal.stop();
    signal.stop();
    assert.equal(count, 1);
    assert.equal(signal.stopped, true);
});

test('images go with the message, as shown and as sent', async () => {
    let asked = [];
    let session = new ChatSession({
        ask: async request => {
            asked.push(JSON.parse(JSON.stringify(request.messages)));
            return { content: 'ok' };
        },
        listTools: async () => ({ tools: [], errors: [] }),
        callTool: async () => ({ content: '', isError: false }),
        getSystem: () => '',
    });
    await session.send('look', ['/i/a.png']);
    await session.send('again');
    assert.deepEqual(session.items[0], { type: 'user', text: 'look', images: ['/i/a.png'] });
    assert.deepEqual(asked[0], [{ role: 'user', content: 'look', images: ['/i/a.png'] }]);
    assert.deepEqual(session.items[2], { type: 'user', text: 'again' });
    assert.equal(asked[1].at(-1).images, undefined);
});

test('what a tool made to look at follows the results, as an image', async () => {
    let { session, log } = create({
        replies: [calls(['gnome_list', {}], ['gnome_list', {}]), reply('I see it')],
        run: (name, args) => ({ content: 'taken', isError: false, images: ['/tmp/shot.png'] }),
    });
    await session.send('what is on my screen?');
    let history = log.asked[1].messages;
    // After both results, or no provider takes the history
    assert.deepEqual(history.map(m => m.role), ['user', 'assistant', 'tool', 'tool', 'user']);
    assert.deepEqual(history[4].images, ['/tmp/shot.png', '/tmp/shot.png']);
    assert.match(history[4].content, /not a message of the user/);
    // The user sees no message they did not write
    assert.deepEqual(types(session), ['user', 'tool:done', 'tool:done', 'assistant']);

    // Not of a tool that failed
    let failed = create({
        replies: [calls(['gnome_list', {}]), reply('No')],
        run: () => ({ content: 'no', isError: true, images: ['/tmp/x.png'] }),
    });
    await failed.session.send('look');
    assert.deepEqual(failed.log.asked[1].messages.map(m => m.role), ['user', 'assistant', 'tool']);
});

const SEND = { name: 'mail_send', source: 'mail', readOnly: false, alwaysAsk: true, mustAsk: true, alternative: 'mail_draft' };
const DRAFT = { name: 'mail_draft', source: 'mail', readOnly: false, alwaysAsk: false };
const MAIL = { to: 'a@example.com', subject: 's', body: 'b' };

test('a mail waits for the user, also in autonomous mode', async () => {
    let { session, log } = create({
        replies: [calls(['run_command', {}], ['mail_send', MAIL]), reply('Done')],
        tools: [TERMINAL, SEND, DRAFT], isAutonomous: () => true,
    });
    let sent = session.send('mail them');
    await tick();
    // The command ran by itself; the mail did not
    assert.deepEqual(log.called, [['run_command', {}]]);
    assert.equal(waiting(session).tool.name, 'mail_send');
    waiting(session).answer('once');
    await sent;
    assert.deepEqual(log.called[1], ['mail_send', MAIL]);
});

test('a mail is never allowed for a whole chat', async () => {
    let { session, log } = create({
        replies: [calls(['mail_send', MAIL]), calls(['mail_send', MAIL]), reply('Done')],
        tools: [SEND, DRAFT],
    });
    let sent = session.send('mail them twice');
    await tick();
    waiting(session).answer('always');
    await tick();
    await tick();
    // It asks again
    assert.equal(waiting(session)?.tool.name, 'mail_send');
    waiting(session).answer('deny');
    await sent;
    assert.equal(log.called.length, 1);
});

test('the user opens a mail as a draft instead of sending it', async () => {
    let { session, log } = create({
        replies: [calls(['mail_send', MAIL]), reply('It is open')],
        tools: [SEND, DRAFT], isAutonomous: () => true,
    });
    let sent = session.send('mail them');
    await tick();
    assert.equal(waiting(session).alternative.name, 'mail_draft');
    waiting(session).answer('alternative');
    await sent;
    // The same mail, to the other tool: nothing was sent
    assert.deepEqual(log.called, [['mail_draft', MAIL]]);
    let result = log.asked[1].messages[2];
    assert.match(result.content, /chose mail_draft instead[\s\S]*ran mail_draft/);
    assert.equal(result.isError, false);

    // Without that tool the choice is not there, and means no
    let without = create({ replies: [calls(['mail_send', MAIL]), reply('No')], tools: [SEND] });
    let asked = without.session.send('mail them');
    await tick();
    assert.equal(waiting(without.session).alternative, undefined);
    waiting(without.session).answer('alternative');
    await asked;
    assert.deepEqual(without.log.called, []);
});
