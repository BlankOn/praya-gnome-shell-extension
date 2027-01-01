/* agentService.js
 *
 * The D-Bus service coding agents report to:
 *
 *   id.blankonlinux.Praya.Agents  /id/blankonlinux/Praya/Agents
 *   Update(s id, a{sv} properties), Remove(s id)
 *
 * The list is kept in ~/.local/state/praya/agents.json, so that it is still
 * there after logging out.
 *
 * See agents/README.md for the properties. Praya only listens; it never
 * sends anything back to an agent.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    GONE_MS, IDLE, updateAgent, markSeen, dismiss, processStart, findAgentWindow,
    saveAgents, restoreAgents,
} from './agentList.js';

const BUS_NAME = 'id.blankonlinux.Praya.Agents';
const OBJECT_PATH = '/id/blankonlinux/Praya/Agents';
const INTERFACE = `
<node>
  <interface name="id.blankonlinux.Praya.Agents">
    <method name="Update">
      <arg type="s" direction="in" name="id"/>
      <arg type="a{sv}" direction="in" name="properties"/>
    </method>
    <method name="Remove">
      <arg type="s" direction="in" name="id"/>
    </method>
  </interface>
</node>`;

// A session that crashed never says goodbye: look whether it still runs.
const ALIVE_CHECK_SECONDS = 10;
// Agents report many times a minute
const SAVE_SECONDS = 3;

function readProcessStart(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/stat`);
        return processStart(new TextDecoder().decode(bytes));
    } catch {
        return '';
    }
}

// Also right after a reboot, when another process may have its number
function isAlive(agent) {
    return !!agent.pid && !!agent.processStart &&
        readProcessStart(agent.pid) === agent.processStart;
}

export class AgentService {
    constructor() {
        this._file = Gio.File.new_for_path(GLib.build_filenamev(
            [GLib.get_user_state_dir(), 'praya', 'agents.json']));
        this.agents = this._load();
        // Sessions that have just ended, by id: {agent, at}
        this._gone = new Map();
        this.onChanged = null;
        if ([...this.agents.values()].some(agent => agent.pid))
            this._watchAlive();

        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(Gio.DBus.session, BUS_NAME,
            Gio.BusNameOwnerFlags.NONE, null, null);
    }

    destroy() {
        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = 0;
        if (this._goneId)
            GLib.source_remove(this._goneId);
        this._goneId = 0;
        this._save(false);
        this._destroyed = true;
        if (this._aliveId)
            GLib.source_remove(this._aliveId);
        this._aliveId = 0;
        Gio.bus_unown_name(this._nameId);
        this._dbus.unexport();
        this.onChanged = null;
        this.agents.clear();
    }

    // D-Bus method
    Update(id, properties) {
        const props = {};
        for (const key in properties)
            props[key] = properties[key].recursiveUnpack();

        // A late report from a session that is already gone
        const start = props.pid ? readProcessStart(props.pid) : '';
        if (props.pid && !start)
            return;

        const agent = updateAgent(this.agents, id, props, Date.now());
        if (!agent)
            return;
        if (props.pid !== undefined)
            agent.processStart = start;
        // One process may have many windows (terminals do). The user sends a
        // prompt from the one in front, so remember that one.
        if (props.prompt)
            this._rememberWindow(agent);
        this._rememberApp(agent);
        this._gone.delete(id);

        this._watchAlive();
        this._changed();
    }

    // D-Bus method
    Remove(id) {
        if (this._drop(id))
            this._changed();
    }

    _changed() {
        this._queueSave();
        this.onChanged?.();
    }

    // Keep it a while for the file: this may be the user logging out
    _drop(id) {
        const agent = this.agents.get(id);
        if (!agent)
            return false;
        this.agents.delete(id);
        if (agent.state !== IDLE) {
            this._gone.set(id, { agent, at: Date.now() });
            this._watchGone();
        }
        return true;
    }

    _watchGone() {
        if (this._goneId)
            GLib.source_remove(this._goneId);
        this._goneId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, GONE_MS + 1000, () => {
            this._goneId = 0;
            this._gone.clear();
            this._queueSave();
            return GLib.SOURCE_REMOVE;
        });
    }

    _load() {
        try {
            const [, bytes] = this._file.load_contents(null);
            return restoreAgents(JSON.parse(new TextDecoder().decode(bytes)), isAlive);
        } catch (e) {
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)))
                console.warn(`Praya: could not read the list of agents: ${e.message}`);
            return new Map();
        }
    }

    _queueSave() {
        if (this._saveId || this._destroyed)
            return;
        this._saveId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, SAVE_SECONDS, () => {
            this._saveId = 0;
            if (this._saving)
                this._queueSave();
            else
                this._save(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    // It holds the start of prompts: for the user's eyes only (PRIVATE)
    _save(later) {
        const data = saveAgents(this.agents, this._gone, Date.now());
        const key = JSON.stringify(data.agents);
        if (key === this._savedKey)
            return;
        const flags = Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION;
        const bytes = new TextEncoder().encode(JSON.stringify(data));
        const failed = e => {
            this._savedKey = null;
            console.warn(`Praya: could not save the list of agents: ${e.message}`);
        };
        try {
            GLib.mkdir_with_parents(this._file.get_parent().get_path(), 0o700);
            this._savedKey = key;
            if (!later) {
                this._file.replace_contents(bytes, null, false, flags, null);
                return;
            }
            // Not in the way of drawing
            this._saving = true;
            this._file.replace_contents_bytes_async(new GLib.Bytes(bytes), null, false,
                flags, null, (file, result) => {
                    this._saving = false;
                    try {
                        file.replace_contents_finish(result);
                    } catch (e) {
                        failed(e);
                    }
                });
        } catch (e) {
            this._saving = false;
            failed(e);
        }
    }

    _watchAlive() {
        if (this._aliveId)
            return;
        this._aliveId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE,
            ALIVE_CHECK_SECONDS, () => this._checkAlive());
    }

    _rememberWindow(agent) {
        const window = global.display.focus_window;
        if (window && agent.pids.includes(window.get_pid()))
            agent.window = window;
    }

    // To have something to open after the next login
    _rememberApp(agent) {
        if (agent.app)
            return;
        const window = this._findWindow(agent);
        const app = window && Shell.WindowTracker.get_default().get_window_app(window);
        // Without a .desktop file it cannot be found again
        if (app && !app.is_window_backed())
            agent.app = app.get_id();
    }

    _checkAlive() {
        let changed = false;
        for (const [id, agent] of this.agents) {
            if (agent.pid && !isAlive(agent))
                changed = this._drop(id) || changed;
        }
        if (changed)
            this._changed();
        if ([...this.agents.values()].some(agent => agent.pid))
            return GLib.SOURCE_CONTINUE;
        this._aliveId = 0;
        return GLib.SOURCE_REMOVE;
    }

    /** Take @agent, which has ended, off the list. */
    dismiss(agent) {
        if (dismiss(agent))
            this._changed();
    }

    _findWindow(agent) {
        const windows = global.display.list_all_windows()
            .filter(w => !w.is_override_redirect() && !w.is_skip_taskbar())
            .sort((a, b) => b.get_user_time() - a.get_user_time());

        if (windows.includes(agent.window))
            return agent.window;
        return findAgentWindow(agent,
            windows.map(w => ({ pid: w.get_pid(), window: w })))?.window ?? null;
    }

    /**
     * Bring the window of @agent to the front, or the app it ran in when it
     * is from before the last login.
     *
     * @returns {boolean} false when it has no window
     */
    open(agent) {
        const window = this._findWindow(agent);
        if (markSeen(agent))
            this._changed();
        if (!window) {
            const app = !agent.pid && agent.app &&
                Shell.AppSystem.get_default().lookup_app(agent.app);
            if (!app)
                return false;
            Main.overview.hide();
            app.activate();
            return true;
        }
        Main.activateWindow(window);
        return true;
    }
}
