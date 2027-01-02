#!/usr/bin/python3 -IS
# SPDX-License-Identifier: GPL-2.0-or-later
"""Claude Code hook: tell the Praya panel what this session is doing.

Claude Code runs this on every event and passes the details as JSON on stdin.
It only reports: it prints nothing and always exits 0, so it can never change
what Claude does, with or without Praya running.

Commands are not sent, only Claude's own short description of them.
"""

import json
import os
import subprocess
import sys

BUS_NAME = 'id.blankonlinux.Praya.Agents'
OBJECT_PATH = '/id/blankonlinux/Praya/Agents'

SHELLS = ('sh', 'bash', 'dash', 'zsh', 'fish')

# tool: (activity, the input that says on what)
TOOLS = {
    'Edit': ('edit', 'file_path'),
    'MultiEdit': ('edit', 'file_path'),
    'Write': ('edit', 'file_path'),
    'NotebookEdit': ('edit', 'notebook_path'),
    'Read': ('read', 'file_path'),
    'Bash': ('run', 'description'),
    'Grep': ('search', None),
    'Glob': ('search', None),
    'WebSearch': ('web', None),
    'WebFetch': ('web', None),
    'Agent': ('delegate', 'description'),
    'Task': ('delegate', 'description'),
}


def text(value):
    return value if isinstance(value, str) else ''


def describe_tool(event):
    """(activity, detail) for the tool call in @event."""
    activity, key = TOOLS.get(event.get('tool_name'), ('work', None))
    tool_input = event.get('tool_input')
    detail = text(tool_input.get(key)) if key and isinstance(tool_input, dict) else ''
    if activity in ('edit', 'read'):
        detail = os.path.basename(detail)
    return activity, detail


def describe_question(event):
    """(activity, detail) when the tool call waits for the user, else None."""
    tool = event.get('tool_name')
    if tool == 'AskUserQuestion':
        tool_input = event.get('tool_input')
        questions = tool_input.get('questions') if isinstance(tool_input, dict) else None
        first = questions[0] if isinstance(questions, list) and questions else None
        return 'question', text(first.get('question')) if isinstance(first, dict) else ''
    if tool == 'ExitPlanMode':
        return 'plan', ''
    return None


# How Claude Code calls a task in the background that is over
ENDED = ('completed', 'complete', 'done', 'finished', 'failed', 'error', 'killed',
         'stopped', 'cancelled', 'canceled', 'exited', 'timeout')


def background(event):
    """What still runs in the background when a turn ends: its description,
    '' when it has none, or None when nothing runs."""
    tasks = event.get('background_tasks')
    for task in tasks if isinstance(tasks, list) else []:
        if isinstance(task, dict) and text(task.get('status')).lower() not in ENDED:
            return text(task.get('description')) or text(task.get('name')) or ''
    return None


def describe(event):
    """What to report for @event: properties, 'remove', or None for nothing."""
    name = event.get('hook_event_name')
    part = text(event.get('agent_id'))

    if name == 'SessionEnd':
        return 'remove'
    if name == 'SessionStart':
        # Also sent when a running session compacts its context
        return None if event.get('source') == 'compact' else {'state': 'idle'}
    if name == 'UserPromptSubmit':
        return {'state': 'running', 'prompt': True,
                'title': text(event.get('session_title')) or text(event.get('prompt'))}
    if name in ('PreToolUse', 'PermissionRequest'):
        question = describe_question(event)
        if question or name == 'PermissionRequest':
            activity, detail = question or ('permission', describe_tool(event)[1])
            return {'state': 'ask', 'part': part,
                    'activity': activity, 'detail': detail}
        activity, detail = describe_tool(event)
        return {'state': 'running', 'part': part,
                'activity': activity, 'detail': detail}
    if name in ('PostToolUse', 'PostToolUseFailure'):
        return {'state': 'running', 'part': part}
    if name == 'Notification':
        kind = event.get('notification_type')
        if kind in ('elicitation_dialog', 'elicitation_url_dialog'):
            return {'state': 'ask', 'activity': 'question',
                    'detail': text(event.get('message'))}
        if kind in ('elicitation_complete', 'elicitation_response'):
            return {'state': 'running'}
        return None
    if name == 'Interrupt':
        return {'state': 'idle'}
    if name == 'Stop':
        # The turn is over, but not the work: Claude Code goes on by itself
        # when what runs in the background ends, and then stops again
        running = background(event)
        if running is not None:
            return {'state': 'running', 'activity': 'background', 'detail': running}
        return {'state': 'done'}
    if name == 'StopFailure':
        return {'state': 'error', 'activity': 'error',
                'detail': text(event.get('last_assistant_message'))}
    return None


def process(pid):
    """(name, parent pid, start time) of a process, or None."""
    try:
        with open(f'/proc/{pid}/stat', encoding='utf-8', errors='replace') as stat:
            line = stat.read()
    except OSError:
        return None
    fields = line[line.rindex(')') + 2:].split()
    return line[line.index('(') + 1:line.rindex(')')], int(fields[1]), int(fields[19])


def ancestors(pid):
    """The pids from @pid up, without init."""
    pids = []
    while pid > 1 and pid not in pids:
        info = process(pid)
        if not info:
            break
        pids.append(pid)
        pid = info[1]
    return pids


def tmux_clients():
    """The terminals showing this tmux session: they are not our ancestors."""
    if not os.environ.get('TMUX'):
        return []
    try:
        out = subprocess.run(
            ['tmux', 'list-clients', '-t', os.environ.get('TMUX_PANE', ''),
             '-F', '#{client_pid}'],
            capture_output=True, text=True, timeout=1, check=False).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [pid for line in out.split() if line.isdigit() for pid in ancestors(int(line))]


def where():
    """The agent's own process and where to look for its window."""
    pids = ancestors(os.getppid())
    names = [(process(pid) or ('',))[0] for pid in pids]
    # Claude Code may run hooks through a shell, which is gone right after
    own = names.index('claude') if 'claude' in names else next(
        (i for i, name in enumerate(names) if name and name not in SHELLS), 0)
    pids = pids[own:]
    return {'pid': pids[0] if pids else 0, 'pids': pids + tmux_clients()}


def busctl_args(method, session, props=None):
    args = ['busctl', '--user', '--quiet', '--auto-start=no', '--expect-reply=no',
            '--timeout=1', '--', 'call', BUS_NAME, OBJECT_PATH, BUS_NAME, method]
    if props is None:
        return [*args, 's', session]
    args += ['sa{sv}', session, str(len(props))]
    for key, value in props.items():
        if isinstance(value, bool):
            args += [key, 'b', 'true' if value else 'false']
        elif isinstance(value, int):
            args += [key, 'x', str(value)]
        elif isinstance(value, list):
            args += [key, 'ai', str(len(value)), *map(str, value)]
        else:
            # Arguments cannot hold a NUL, and the panel cuts at 200 anyway
            args += [key, 's', value.replace('\0', '')[:400]]
    return args


def main():
    # The AI chat of Praya asking Claude Code: that is no agent
    if os.environ.get('PRAYA_CHAT'):
        return
    event = json.load(sys.stdin)
    session = 'claude-code:' + text(event.get('session_id'))
    props = describe(event)
    if props is None:
        return
    if props == 'remove':
        args = busctl_args('Remove', session)
    else:
        cwd = os.environ.get('CLAUDE_PROJECT_DIR') or text(event.get('cwd'))
        props |= {
            'name': os.path.basename(cwd.rstrip('/')) or 'Claude',
            'program': 'Claude Code',
            # Reports overtake each other; this tells the panel the order
            'time': process(os.getpid())[2],
            **where(),
        }
        args = busctl_args('Update', session, props)
    subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=2, check=False)


if __name__ == '__main__':
    try:
        main()
    except Exception:  # pylint: disable=broad-except
        pass  # Never get in the way of the agent
