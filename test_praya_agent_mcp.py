"""Tests for the Claude Chat server (agents/claude-chat/praya-agent-mcp.py)."""

import importlib.util
import json
import os
import re
import subprocess
import time
import unittest

SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                      'agents', 'claude-chat', 'praya-agent-mcp.py')
spec = importlib.util.spec_from_file_location('praya_agent_mcp', SERVER)
mcp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mcp)


class Panel:
    """Takes the reports instead of Praya."""

    def __init__(self, expire_seconds=60):
        self.sent = []
        self.server = mcp.Server(mcp.Tasks(
            lambda method, session, props=None: self.sent.append((method, session, props)),
            expire_seconds))

    def ask(self, method, **params):
        return self.server.handle({'jsonrpc': '2.0', 'id': 7, 'method': method, 'params': params})

    def call(self, name, **arguments):
        return self.ask('tools/call', name=name, arguments=arguments)['result']

    def states(self):
        return [props['state'] if props else method for method, _session, props in self.sent]


class ProtocolTest(unittest.TestCase):
    def test_initialize(self):
        reply = Panel().ask('initialize', protocolVersion='2024-11-05',
                            clientInfo={'name': 'claude-ai'})
        self.assertEqual(reply['id'], 7)
        self.assertEqual(reply['result']['protocolVersion'], '2024-11-05')
        self.assertIn('task_started', reply['result']['instructions'])

    def test_nothing_for_claude_code(self):
        panel = Panel()
        panel.ask('initialize', clientInfo={'name': 'claude-code'})
        self.assertEqual(panel.ask('tools/list')['result']['tools'], [])

    def test_tools(self):
        tools = Panel().ask('tools/list')['result']['tools']
        self.assertEqual([tool['name'] for tool in tools], ['task_started', 'task_finished'])

    def test_unknown_and_broken(self):
        panel = Panel()
        self.assertEqual(panel.ask('resources/list')['error']['code'], -32601)
        self.assertEqual(panel.ask('tools/call', name='x')['error']['code'], -32602)
        self.assertEqual(panel.server.handle([])['error']['code'], -32600)
        self.assertIsNone(panel.server.handle({'method': 'notifications/initialized'}))
        self.assertTrue(panel.call('task_finished', id='9', state='done')['isError'])
        self.assertTrue(panel.call('task_finished', id='9', state='bored')['isError'])
        self.assertEqual(panel.sent, [])

    def test_as_a_program(self):
        """Without the session bus, as on a computer without Praya."""
        messages = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
                    {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
                    {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {
                        'name': 'task_started', 'arguments': {'title': 'Test'}}}]
        text = '\n'.join(map(json.dumps, messages)) + '\nbroken\n'
        out = subprocess.run(
            [SERVER], input=text, capture_output=True, text=True, timeout=20, check=True,
            env={'PATH': os.environ['PATH'], 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/nonexistent'})
        replies = [json.loads(line) for line in out.stdout.splitlines()]
        self.assertEqual([reply['id'] for reply in replies], [1, 2, None])
        self.assertEqual(out.stderr, '')


class TasksTest(unittest.TestCase):
    def start(self, panel, **arguments):
        text = panel.call('task_started', **arguments)['content'][0]['text']
        return re.search(r'id is (\w+)', text)[1]

    def test_start_and_finish(self):
        panel = Panel()
        task = self.start(panel, title=' Plan\n a trip ')
        panel.call('task_finished', id=task, state='done')
        self.assertEqual(panel.states(), ['running', 'done'])
        props = panel.sent[0][2]
        self.assertEqual((props['name'], props['pid']), ('Plan a trip', os.getpid()))

    def test_one_entry_for_a_chat(self):
        panel = Panel()
        task = self.start(panel, title='Greeting')
        panel.call('task_finished', id=task, state='done')
        self.assertEqual(self.start(panel, title='Writing a poem', id=task), task)
        panel.call('task_finished', id=task, state='done')
        self.assertEqual(len({session for _method, session, _props in panel.sent}), 1)
        self.assertEqual(panel.sent[-1][2]['name'], 'Writing a poem')

    def test_question_and_going_on(self):
        panel = Panel()
        task = self.start(panel, title='A')
        panel.call('task_finished', id=task, state='needs_user', detail='Which one?')
        self.assertEqual(panel.sent[-1][2]['detail'], 'Which one?')
        self.assertEqual(self.start(panel, title='A', id=task), task)
        self.assertEqual(panel.states(), ['running', 'ask', 'running'])

    def test_two_chats(self):
        panel = Panel()
        # An id from before the app was restarted is not known any more
        self.assertNotEqual(self.start(panel, title='A'), self.start(panel, title='B', id='1'))
        self.assertEqual(len({session for _method, session, _props in panel.sent}), 2)

    def test_forgotten_task_goes_away_but_can_finish(self):
        panel = Panel(expire_seconds=0.05)
        task = self.start(panel, title='A')
        time.sleep(0.3)
        self.assertEqual(panel.states(), ['running', 'Remove'])
        panel.call('task_finished', id=task, state='done')
        time.sleep(0.3)
        self.assertEqual(panel.states(), ['running', 'Remove', 'done'])

    def test_old_tasks_make_room(self):
        panel = Panel()
        tasks = []
        for _ in range(mcp.KEEP_ENDED + 2):
            tasks.append(self.start(panel, title='A'))
            panel.call('task_finished', id=tasks[-1], state='done')
        removed = [session for method, session, _props in panel.sent if method == 'Remove']
        self.assertEqual([session.rsplit(':', 1)[1] for session in removed], tasks[:2])

    def test_bus_address(self):
        self.assertEqual(mcp.bus_environment({}, 5)['DBUS_SESSION_BUS_ADDRESS'],
                         'unix:path=/run/user/5/bus')
        self.assertEqual(mcp.bus_environment({'DBUS_SESSION_BUS_ADDRESS': 'x'}, 5)
                         ['DBUS_SESSION_BUS_ADDRESS'], 'x')


if __name__ == '__main__':
    unittest.main()
