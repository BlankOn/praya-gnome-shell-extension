#!/usr/bin/python3 -I
# SPDX-License-Identifier: GPL-2.0-or-later
"""MCP server: lets Claude Chat show its tasks in the Praya panel.

Chats have no hooks as Claude Code has, so Claude itself has to say when it
starts and finishes, with the two tools here. The Claude desktop app starts
this and talks to it with a line of JSON for each message on stdin and stdout,
so nothing else may be printed.

It only reports to the panel, over the session bus of this computer.
"""

import importlib.util
import json
import os
import secrets
import subprocess
import sys
import threading
import time

PROTOCOL_VERSION = '2025-06-18'
# Claude may forget to finish a task, or the user may stop it
EXPIRE_SECONDS = 15 * 60
# The panel keeps up to 50 sessions, also those removed from its list
KEEP_ENDED = 10
MAX_TITLE = 60

# Each call makes Claude go through the whole chat again, so not for every message
INSTRUCTIONS = (
    'Shows the user in their desktop panel what you are working on. In chats, only for '
    'longer tasks (research, several tool calls, long writing), call task_started first '
    'and task_finished just before your final answer. Not for greetings or questions you '
    'can answer right away. Each chat has one entry: pass the id from the first '
    'task_started of the chat in all later calls. Do not mention it to the user. Never '
    'use it in Claude Code sessions: those show up in the panel by themselves.')

TOOLS = [
    {
        'name': 'task_started',
        'description':
            'Show in the desktop panel that you started on a longer task: research, '
            'several tool calls or long writing. Call it first. Not for greetings or '
            'questions you can answer right away, and not in Claude Code sessions. '
            'Returns an id. A chat has one entry in the panel: pass the id again for '
            'every later task in the same chat.',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'title': {
                    'type': 'string',
                    'description': 'What the task is, in 2 to 5 words, without private '
                                   'details: the panel is visible while sharing the screen.',
                },
                'id': {'type': 'string', 'description':
                       'Required if task_started was called before in this chat: the id it '
                       'returned. Leave it out only the first time in a chat.'},
            },
            'required': ['title'],
        },
        'annotations': {'title': 'Show a task in the panel', 'readOnlyHint': False,
                        'destructiveHint': False, 'openWorldHint': False},
    },
    {
        'name': 'task_finished',
        'description':
            'Show in the desktop panel that a task ended. Always call it for each '
            'task_started, just before your final answer.',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'id': {'type': 'string', 'description': 'The id from task_started.'},
                'state': {
                    'type': 'string',
                    'enum': ['done', 'needs_user', 'error'],
                    'description': 'needs_user: you cannot go on without an answer.',
                },
                'detail': {
                    'type': 'string',
                    'description': 'The question or the error, in one short sentence.',
                },
            },
            'required': ['id', 'state'],
        },
        'annotations': {'title': 'Show that a task ended', 'readOnlyHint': False,
                        'destructiveHint': False, 'openWorldHint': False},
    },
]


def load_hook():
    """The Claude Code hook: it knows how to reach the panel."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        os.pardir, 'claude-code', 'praya-agent-hook.py')
    spec = importlib.util.spec_from_file_location('praya_agent_hook', path)
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True  # it may be in /usr
    spec.loader.exec_module(module)
    return module


hook = load_hook()


def bus_environment(environ, uid):
    """The Claude app starts servers without the address of the session bus."""
    env = dict(environ)
    env.setdefault('XDG_RUNTIME_DIR', f'/run/user/{uid}')
    env.setdefault('DBUS_SESSION_BUS_ADDRESS', f'unix:path=/run/user/{uid}/bus')
    return env


def send_to_panel(method, session, props=None):
    """Praya may not be running; that is not Claude's problem."""
    try:
        subprocess.run(hook.busctl_args(method, session, props),
                       env=bus_environment(os.environ, os.getuid()),
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=2, check=False)
    except (OSError, subprocess.SubprocessError):
        pass


class Tasks:
    """The tasks Claude told about, and what the panel has to know of them."""

    def __init__(self, send=send_to_panel, expire_seconds=EXPIRE_SECONDS):
        self._send = send
        self._expire_seconds = expire_seconds
        self._lock = threading.Lock()
        self._titles = {}
        self._timers = {}
        self._ended = []

    def start(self, title, task=''):
        """Returns the id of the task."""
        title = ' '.join(title.split())[:MAX_TITLE] or 'Claude Chat'
        with self._lock:
            if task not in self._titles:
                # Not a number: an old chat may still use one from before the
                # app was restarted, which would be another chat's by now
                task = secrets.token_hex(4)
            self._titles[task] = title
            if task in self._ended:
                self._ended.remove(task)
            self._report(task, {'state': 'running', 'prompt': True})
            self._watch(task)
        return task

    def finish(self, task, state, detail=''):
        """Returns whether the task is known."""
        with self._lock:
            if task not in self._titles:
                return False
            self._stop_watching(task)
            if state == 'needs_user':
                self._report(task, {'state': 'ask', 'activity': 'question', 'detail': detail})
                # Nothing tells when the user has answered
                self._watch(task)
                return True
            if state == 'error':
                self._report(task, {'state': 'error', 'activity': 'error', 'detail': detail})
            else:
                self._report(task, {'state': 'done'})
            if task in self._ended:
                self._ended.remove(task)
            self._ended.append(task)
            while len(self._ended) > KEEP_ENDED:
                old = self._ended.pop(0)
                del self._titles[old]
                self._send('Remove', self._session(old))
        return True

    def _report(self, task, props):
        self._send('Update', self._session(task), {
            'name': self._titles[task],
            'title': 'Claude Chat',
            'program': 'Claude Chat',
            'time': time.monotonic_ns() // 1_000_000,
            # This server ends with the app, and its tasks with it
            'pid': os.getpid(),
            'pids': hook.ancestors(os.getppid()),
            **props,
        })

    @staticmethod
    def _session(task):
        return f'claude-chat:{os.getpid()}:{task}'

    def _watch(self, task):
        self._stop_watching(task)
        timer = threading.Timer(self._expire_seconds, self._expire, [task])
        timer.args.append(timer)
        timer.daemon = True
        self._timers[task] = timer
        timer.start()

    def _stop_watching(self, task):
        timer = self._timers.pop(task, None)
        if timer:
            timer.cancel()

    # Its title is kept: a long task may still finish, and is shown again then
    def _expire(self, task, timer):
        with self._lock:
            if self._timers.get(task) is not timer:
                return
            del self._timers[task]
            self._send('Remove', self._session(task))


class Server:
    """Answers the messages of the app."""

    def __init__(self, tasks):
        self._tasks = tasks
        self._tools = TOOLS

    def handle(self, message):
        """The answer to @message, or None when it needs none."""
        if not isinstance(message, dict):
            return error(None, -32600, 'Invalid request')
        if 'id' not in message or 'method' not in message:
            return None  # a notification, or an answer to nothing we asked
        method, number = message['method'], message['id']
        params = message.get('params')
        params = params if isinstance(params, dict) else {}
        if method == 'initialize':
            return result(number, self._initialize(params))
        if method == 'ping':
            return result(number, {})
        if method == 'tools/list':
            return result(number, {'tools': self._tools})
        if method == 'tools/call':
            return self._call(number, params)
        return error(number, -32601, 'Method not found')

    def _initialize(self, params):
        client = params.get('clientInfo')
        name = hook.text(client.get('name')) if isinstance(client, dict) else ''
        # It reports by itself, with the hook
        if 'claude-code' in name.lower():
            self._tools = []
        return {
            'protocolVersion': hook.text(params.get('protocolVersion')) or PROTOCOL_VERSION,
            'capabilities': {'tools': {}},
            'serverInfo': {'name': 'praya', 'title': 'Praya panel', 'version': '1.0.0'},
            **({'instructions': INSTRUCTIONS} if self._tools else {}),
        }

    def _call(self, number, params):
        arguments = params.get('arguments')
        arguments = arguments if isinstance(arguments, dict) else {}

        def argument(key):
            return hook.text(arguments.get(key))

        if params.get('name') == 'task_started':
            task = self._tasks.start(argument('title'), argument('id'))
            return answer(number, f'Shown. The id is {task}. Call task_finished with it '
                                  'just before your final answer, and pass it to '
                                  'task_started for the next longer task in this chat.')
        if params.get('name') == 'task_finished':
            if argument('state') not in ('done', 'needs_user', 'error'):
                return answer(number, 'state must be done, needs_user or error.', True)
            if not self._tasks.finish(argument('id'), argument('state'), argument('detail')):
                return answer(number, 'There is no task with that id.', True)
            return answer(number, 'Shown.')
        return error(number, -32602, 'Unknown tool')


def result(number, value):
    return {'jsonrpc': '2.0', 'id': number, 'result': value}


def error(number, code, text):
    return {'jsonrpc': '2.0', 'id': number, 'error': {'code': code, 'message': text}}


def answer(number, text, failed=False):
    return result(number, {'content': [{'type': 'text', 'text': text}], 'isError': failed})


def main():
    server = Server(Tasks())
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        try:
            reply = server.handle(json.loads(line))
        except ValueError:
            reply = error(None, -32700, 'Parse error')
        if reply:
            sys.stdout.write(json.dumps(reply) + '\n')
            sys.stdout.flush()


if __name__ == '__main__':
    try:
        main()
    except (KeyboardInterrupt, BrokenPipeError):
        pass
