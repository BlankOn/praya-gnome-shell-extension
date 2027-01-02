"""Tests for the Claude Code hook (agents/claude-code/praya-agent-hook.py)."""

import importlib.util
import json
import os
import subprocess
import sys
import unittest

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    'agents', 'claude-code', 'praya-agent-hook.py')
spec = importlib.util.spec_from_file_location('praya_agent_hook', HOOK)
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)


def describe(name, **fields):
    return hook.describe({'hook_event_name': name, **fields})


class DescribeTest(unittest.TestCase):
    def test_tools(self):
        self.assertEqual(
            describe('PreToolUse', tool_name='Edit', tool_input={'file_path': '/a/b.js'}),
            {'state': 'running', 'part': '', 'activity': 'edit', 'detail': 'b.js'})
        self.assertEqual(
            describe('PreToolUse', tool_name='mcp__x__y', tool_input={})['activity'], 'work')

    def test_command_is_not_sent(self):
        props = describe('PreToolUse', tool_name='Bash',
                         tool_input={'command': 'echo secret', 'description': 'Say hi'})
        self.assertEqual(props['detail'], 'Say hi')
        self.assertNotIn('secret', json.dumps(props))
        props = describe('PreToolUse', tool_name='Bash', tool_input={'command': 'echo secret'})
        self.assertEqual(props['detail'], '')

    def test_question(self):
        fields = {'tool_name': 'AskUserQuestion',
                  'tool_input': {'questions': [{'question': 'Which?'}]}}
        for event in ('PreToolUse', 'PermissionRequest'):
            self.assertEqual(describe(event, **fields),
                             {'state': 'ask', 'part': '', 'activity': 'question',
                              'detail': 'Which?'})
        self.assertEqual(describe('PostToolUse', **fields)['state'], 'running')

    def test_permission_of_a_subagent(self):
        props = describe('PermissionRequest', agent_id='sub', tool_name='Bash', tool_input={})
        self.assertEqual((props['state'], props['activity'], props['part']),
                         ('ask', 'permission', 'sub'))

    def test_ends(self):
        self.assertEqual(describe('Stop')['state'], 'done')
        self.assertEqual(describe('Stop', background_tasks=[])['state'], 'done')
        self.assertEqual(describe('Stop', background_tasks='nonsense')['state'], 'done')

    def test_a_turn_that_ends_with_work_in_the_background(self):
        # Claude Code goes on by itself when that ends: it is not done yet
        props = describe('Stop', background_tasks=[
            {'id': '1', 'type': 'shell', 'status': 'completed', 'description': 'old'},
            {'id': '2', 'type': 'shell', 'status': 'running', 'description': 'Build the stage',
             'command': 'make'}])
        self.assertEqual(props, {'state': 'running', 'activity': 'background',
                                 'detail': 'Build the stage'})
        # Whatever it calls what still runs, and without a description
        props = describe('Stop', background_tasks=[{'type': 'subagent', 'status': 'in_progress'}])
        self.assertEqual((props['state'], props['detail']), ('running', ''))
        # All of it over
        for status in ('completed', 'failed', 'killed', 'Cancelled'):
            self.assertEqual(describe('Stop', background_tasks=[
                {'type': 'shell', 'status': status}])['state'], 'done', status)
        self.assertEqual(describe('Interrupt')['state'], 'idle')
        self.assertEqual(describe('StopFailure')['state'], 'error')
        self.assertEqual(describe('SessionEnd'), 'remove')

    def test_nothing_to_report(self):
        self.assertIsNone(describe('SessionStart', source='compact'))
        self.assertIsNone(describe('Notification', notification_type='idle_prompt'))
        self.assertIsNone(describe('SomethingNew'))

    def test_odd_input(self):
        describe('PreToolUse', tool_name='AskUserQuestion', tool_input={'questions': 'x'})
        describe('PreToolUse', tool_name='Edit', tool_input=None)


class CommandTest(unittest.TestCase):
    def test_arguments(self):
        args = hook.busctl_args('Update', 'id', {'a': 'x\0y', 'b': True, 'c': 5, 'd': [1, 2]})
        self.assertEqual(args[args.index('Update') + 1:],
                         ['sa{sv}', 'id', '4', 'a', 's', 'xy', 'b', 'b', 'true',
                          'c', 'x', '5', 'd', 'ai', '2', '1', '2'])

    def test_ancestors(self):
        self.assertEqual(hook.ancestors(os.getpid())[:2], [os.getpid(), os.getppid()])

    def test_chat_of_praya_is_no_agent(self):
        from unittest import mock

        class Unread:
            def read(self, *_args):
                raise AssertionError('the event was read')

        with mock.patch.dict(os.environ, {'PRAYA_CHAT': '1'}), \
                mock.patch.object(sys, 'stdin', Unread()):
            self.assertIsNone(hook.main())

    def test_silent_and_successful_whatever_happens(self):
        env = {**os.environ, 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/nonexistent'}
        for text in ('', 'not json', '[]', '{"hook_event_name": "Stop"}'):
            done = subprocess.run([HOOK], input=text, capture_output=True,
                                  text=True, env=env, check=False)
            self.assertEqual((done.returncode, done.stdout, done.stderr), (0, '', ''))


if __name__ == '__main__':
    unittest.main()
