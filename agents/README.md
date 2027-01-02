# AI agents in the Praya panel

Praya shows running AI agents as one pill in the panel: the agent that
needs you most, and a status icon for each. When none needs you, it shows each
in turn. The icon of one that is done stays until you remove it from the list.
Clicking the pill opens a list of all of them (with "Next Gen Praya Preview" on,
the top bar expands into it), and clicking an agent there opens the window it runs in. Agents that are done stay in
the list until you remove them with ×, or their session ends.

The list is still there after you log out and in again. Agents that were
running then show as stopped; clicking one opens the app it ran in, and it
goes back to normal once you resume that session. For this, Praya keeps what
it shows, the start of your prompts included, in
`~/.local/state/praya/agents.json`, which only you can read.

## Claude Code

"Run Command" beside Claude Code on the AI page of Praya Preferences adds the
plugin for you. By hand, from this folder, once:

```
claude plugin marketplace add <this folder>
claude plugin install praya-agents@praya
```

With the Debian package this folder is
`/usr/share/gnome-shell/extensions/praya@blankonlinux.id/agents`. Sessions
started from then on show up in the panel. To try it for one session from a
checkout: `claude --plugin-dir agents/claude-code`.

The plugin only reports. It never answers for you and never changes what
Claude does, and does nothing when Praya is not running. It sends the folder
name, the state, the current step (a file name, or Claude's short description
of a command, never the command itself), the text of a question, and the start
of your prompt, all over the session bus of your own computer.

## Claude Chat

Chats in the Claude desktop app have no hooks, so Claude itself has to tell
the panel when it starts and finishes a task, with an MCP server. "Claude
Chat" on the AI page of Praya Preferences adds it for you. By hand, add it to
`claude_desktop_config.json` in the app's folder (`~/.config/Claude`), next to
what is there, then quit the app fully and open it again:

```json
"mcpServers": {
  "praya": {
    "command": "/usr/bin/python3",
    "args": ["-I", "<this folder>/claude-chat/praya-agent-mcp.py"]
  }
}
```

Keep it together with the `claude-code` folder, which it uses. Then add this
to your personal instructions in Claude's settings, and let Claude always use
the two tools when it asks:

> In chats, for longer tasks only, call the praya tool task_started first and
> task_finished just before your final answer. In the same chat, always reuse
> the id from the first call. Load the tools first if needed. Do not use them
> in Claude Code.

Every call uses some of your Claude usage, as Claude goes through the chat
again for each, so short questions are better left out.

Claude may still forget it. A task that was not finished after 15 minutes is
taken off the list, and so are all tasks when the app quits. The server sends
a short title of the task, how it ended, and the question or error, over the
session bus of your own computer. Chats in a browser do not show up.

## Other agents

Any program can report itself on the session bus:

- name `id.blankonlinux.Praya.Agents`, interface of the same name, object
  `/id/blankonlinux/Praya/Agents`
- `Update(s id, a{sv} properties)`: what is left out stays as it was
- `Remove(s id)`

| Property | Type | |
|---|---|---|
| `name` | `s` | what to call it, usually the project folder |
| `title` | `s` | what the session is about, to tell two with the same name apart |
| `program` | `s` | the agent's own name |
| `state` | `s` | `idle` (not shown), `running`, `ask`, `error` or `done` |
| `activity` | `s` | running: `edit`, `read`, `run`, `search`, `web`, `delegate`, `work`; ask: `question`, `permission`, `plan` |
| `detail` | `s` | the file, the question, the error |
| `prompt` | `b` | true when the user has just given it something to do |
| `part` | `s` | which subagent this is about; only the part that asked can end an `ask` by going on |
| `time` | `x` | a number that only goes up, so late reports can be dropped |
| `pid` | `x` | its process; the agent is removed when it ends |
| `pids` | `ai` | processes that may own its window, nearest first |

```
busctl --user call id.blankonlinux.Praya.Agents /id/blankonlinux/Praya/Agents \
  id.blankonlinux.Praya.Agents Update 'sa{sv}' demo 3 \
  name s demo state s ask detail s 'Which colour?'
```
