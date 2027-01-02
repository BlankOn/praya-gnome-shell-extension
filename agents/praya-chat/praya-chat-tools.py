#!/usr/bin/env python3
"""The tools of Praya's AI chat, for Claude Code.

The chat of Praya can ask the `claude` command of the user for its answers.
Claude Code only uses tools it has as functions, so the chat starts this MCP
server with it. It lists the tools of the chat, and runs none of them: a call
is written down, and the chat runs it once Claude Code is done, as it does for
any other provider (asking the user first where it has to).

PRAYA_CHAT_TOOLS names the file with the tools, PRAYA_CHAT_CALLS the file the
calls are added to, one JSON object on each line.

SPDX-License-Identifier: GPL-2.0-or-later
"""

import json
import os
import sys

PROTOCOL = '2024-11-05'

QUEUED = (
    'Queued. The desktop runs this after your turn, and you are then asked again '
    'with the result. Call what else you need now, then end your turn with a short '
    'text or none. Do not guess the result, and do not call this again.'
)


def load_tools(path):
    """The tools as MCP lists them. Nothing when the file is missing or broken."""
    try:
        with open(path, encoding='utf-8') as source:
            tools = json.load(source)
    except (OSError, ValueError, TypeError):
        return []
    listed = []
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, dict) or not isinstance(tool.get('name'), str):
            continue
        schema = tool.get('inputSchema')
        listed.append({
            'name': tool['name'],
            'description': str(tool.get('description') or ''),
            'inputSchema': {'properties': {}, **(schema if isinstance(schema, dict) else {}),
                            'type': 'object'},
        })
    return listed


def queue_call(path, name, arguments):
    """Add a call to the file the chat reads, which only the user can read."""
    line = json.dumps({'name': name, 'arguments': arguments if isinstance(arguments, dict) else {}})
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(fd, 'a', encoding='utf-8') as target:
        target.write(line + '\n')


def answer(message, tools_path, calls_path):
    """The reply to one message, or None for what needs none."""
    if not isinstance(message, dict):
        return None
    method = message.get('method')
    if 'id' not in message or not isinstance(method, str):
        return None

    def result(value):
        return {'jsonrpc': '2.0', 'id': message['id'], 'result': value}

    params = message.get('params') if isinstance(message.get('params'), dict) else {}
    if method == 'initialize':
        return result({
            'protocolVersion': params.get('protocolVersion') or PROTOCOL,
            'capabilities': {'tools': {}},
            'serverInfo': {'name': 'praya', 'version': '1'},
        })
    if method == 'ping':
        return result({})
    if method == 'tools/list':
        return result({'tools': load_tools(tools_path)})
    if method == 'tools/call':
        name = params.get('name')
        if name not in {tool['name'] for tool in load_tools(tools_path)}:
            return result({'content': [{'type': 'text', 'text': f'No tool named {name}'}],
                           'isError': True})
        try:
            queue_call(calls_path, name, params.get('arguments'))
        except OSError as error:
            return result({'content': [{'type': 'text', 'text': f'Could not queue: {error}'}],
                           'isError': True})
        return result({'content': [{'type': 'text', 'text': QUEUED}], 'isError': False})
    return {'jsonrpc': '2.0', 'id': message['id'],
            'error': {'code': -32601, 'message': f'Unknown method {method}'}}


def main():
    tools_path = os.environ.get('PRAYA_CHAT_TOOLS', '')
    calls_path = os.environ.get('PRAYA_CHAT_CALLS', '')
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            continue
        reply = answer(message, tools_path, calls_path)
        if reply is not None:
            sys.stdout.write(json.dumps(reply) + '\n')
            sys.stdout.flush()


if __name__ == '__main__':
    main()
