"""Tests for the MCP server that gives Claude Code the tools of the chat."""

import base64
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                      'agents', 'praya-chat', 'praya-chat-tools.py')
spec = importlib.util.spec_from_file_location('praya_chat_tools', SERVER)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)

TOOLS = [
    {'name': 'web_search', 'description': 'Search the internet.',
     'inputSchema': {'type': 'object', 'properties': {'query': {'type': 'string'}}}},
    {'name': 'lock_screen', 'description': 'Lock the screen.'},
    {'description': 'has no name'},
]


class ChatToolsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.tools = os.path.join(self.folder.name, 'tools.json')
        self.calls = os.path.join(self.folder.name, 'calls.jsonl')
        with open(self.tools, 'w', encoding='utf-8') as target:
            json.dump(TOOLS, target)

    def tearDown(self):
        self.folder.cleanup()

    def ask(self, method, params=None, **more):
        return server.answer({'jsonrpc': '2.0', 'id': 1, 'method': method,
                              'params': params or {}, **more}, self.tools, self.calls)

    def queued(self):
        with open(self.calls, encoding='utf-8') as source:
            return [json.loads(line) for line in source]

    def test_lists_the_tools_of_the_chat(self):
        tools = self.ask('tools/list')['result']['tools']
        self.assertEqual([tool['name'] for tool in tools], ['web_search', 'lock_screen'])
        self.assertEqual(tools[0]['inputSchema']['properties'], {'query': {'type': 'string'}})
        # A tool without arguments still has a schema
        self.assertEqual(tools[1]['inputSchema'], {'properties': {}, 'type': 'object'})

    def test_a_call_is_written_down_and_not_run(self):
        reply = self.ask('tools/call', {'name': 'web_search', 'arguments': {'query': 'spiders'}})
        self.assertFalse(reply['result']['isError'])
        self.assertIn('Queued', reply['result']['content'][0]['text'])
        self.ask('tools/call', {'name': 'lock_screen'})
        self.assertEqual(self.queued(), [
            {'name': 'web_search', 'arguments': {'query': 'spiders'}},
            {'name': 'lock_screen', 'arguments': {}},
        ])
        # Only the user reads what was asked for
        self.assertEqual(stat.S_IMODE(os.stat(self.calls).st_mode), 0o600)

    def test_an_unknown_tool_is_refused(self):
        reply = self.ask('tools/call', {'name': 'rm_everything', 'arguments': {}})
        self.assertTrue(reply['result']['isError'])
        self.assertFalse(os.path.exists(self.calls))

    def test_the_rest_of_the_protocol(self):
        hello = self.ask('initialize', {'protocolVersion': '2025-06-18'})['result']
        self.assertEqual(hello['protocolVersion'], '2025-06-18')
        self.assertIn('tools', hello['capabilities'])
        self.assertEqual(self.ask('ping')['result'], {})
        self.assertEqual(self.ask('resources/list')['error']['code'], -32601)
        # Notifications get no reply
        self.assertIsNone(server.answer({'jsonrpc': '2.0', 'method': 'notifications/initialized'},
                                        self.tools, self.calls))
        self.assertIsNone(server.answer('nonsense', self.tools, self.calls))

    def test_shows_an_image_of_the_chat(self):
        image = os.path.join(self.folder.name, 'a.png')
        with open(image, 'wb') as target:
            target.write(b'\x89PNG data')
        secret = os.path.join(self.folder.name, 'secret.txt')
        with open(secret, 'w', encoding='utf-8') as target:
            target.write('x')
        listed = os.path.join(self.folder.name, 'images.json')
        with open(listed, 'w', encoding='utf-8') as target:
            json.dump([image, secret, os.path.join(self.folder.name, 'gone.png')], target)

        def ask(method, **params):
            return server.answer({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params},
                                 self.tools, self.calls, listed)['result']

        names = [tool['name'] for tool in ask('tools/list')['tools']]
        self.assertEqual(names[-1], 'look_at_image')
        shown = ask('tools/call', name='look_at_image', arguments={'number': 1})
        self.assertEqual(shown, {'isError': False, 'content': [{
            'type': 'image', 'mimeType': 'image/png',
            'data': base64.b64encode(b'\x89PNG data').decode()}]})
        # Looking is not a call for the chat to run
        self.assertFalse(os.path.exists(self.calls))
        # Only images, only those listed, only by number
        for arguments in ({'number': 2}, {'number': 3}, {'number': 0}, {'number': 4},
                          {'number': True}, {'number': secret}, {'path': secret}, None):
            self.assertTrue(ask('tools/call', name='look_at_image', arguments=arguments)['isError'],
                            arguments)
        # Without images the function is not there
        self.assertNotIn('look_at_image', [tool['name'] for tool in self.ask('tools/list')['result']['tools']])
        self.assertTrue(self.ask('tools/call', {'name': 'look_at_image',
                                                'arguments': {'number': 1}})['result']['isError'])

    def test_broken_files_give_no_tools(self):
        with open(self.tools, 'w', encoding='utf-8') as target:
            target.write('{not json')
        self.assertEqual(self.ask('tools/list')['result']['tools'], [])
        self.assertEqual(server.load_tools('/nonexistent'), [])

    def test_as_a_program_over_stdio(self):
        lines = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call',
             'params': {'name': 'web_search', 'arguments': {'query': 'x'}}},
        ]
        done = subprocess.run(
            [sys.executable, SERVER], input='not json\n' + ''.join(json.dumps(l) + '\n' for l in lines),
            capture_output=True, text=True, timeout=20,
            env={**os.environ, 'PRAYA_CHAT_TOOLS': self.tools, 'PRAYA_CHAT_CALLS': self.calls})
        replies = [json.loads(line) for line in done.stdout.splitlines()]
        self.assertEqual([reply['id'] for reply in replies], [1, 2])
        self.assertEqual(self.queued(), [{'name': 'web_search', 'arguments': {'query': 'x'}}])


if __name__ == '__main__':
    unittest.main()
