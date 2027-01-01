# Coding agents in the Praya panel

Praya shows running coding agents as one pill in the panel: the agent that
needs you most, and a status icon for each. When none needs you, it shows each
in turn. The icon of one that is done stays until you remove it from the list. Clicking it opens the window the agent runs in, or with several agents
expands the top bar into a list of all of them. Agents that are done stay in
the list until you remove them with ×, or their session ends.

The list is still there after you log out and in again. Agents that were
running then show as stopped; clicking one opens the app it ran in, and it
goes back to normal once you resume that session. For this, Praya keeps what
it shows, the start of your prompts included, in
`~/.local/state/praya/agents.json`, which only you can read.

## Claude Code

Add the plugin from this folder, once:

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
