/* agentService.js
 *
 * The D-Bus service coding agents report to:
 *
 *   id.blankonlinux.Praya.Agents  /id/blankonlinux/Praya/Agents
 *   Update(s id, a{sv} properties), Remove(s id)
 *
 * See agents/README.md for the properties. Praya only listens; it never
 * sends anything back to an agent.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { updateAgent, markSeen, dismiss, processStart, findAgentWindow } from './agentList.js';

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

function readProcessStart(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/stat`);
        return processStart(new TextDecoder().decode(bytes));
    } catch {
        return '';
    }
}

export class AgentService {
    constructor() {
        this.agents = new Map();
        this.onChanged = null;

        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(Gio.DBus.session, BUS_NAME,
            Gio.BusNameOwnerFlags.NONE, null, null);
    }

    destroy() {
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

        if (!this._aliveId) {
            this._aliveId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE,
                ALIVE_CHECK_SECONDS, () => this._checkAlive());
        }
        this.onChanged?.();
    }

    // D-Bus method
    Remove(id) {
        if (this.agents.delete(id))
            this.onChanged?.();
    }

    _rememberWindow(agent) {
        const window = global.display.focus_window;
        if (window && agent.pids.includes(window.get_pid()))
            agent.window = window;
    }

    _checkAlive() {
        let changed = false;
        for (const [id, agent] of this.agents) {
            if (agent.pid && readProcessStart(agent.pid) !== agent.processStart) {
                this.agents.delete(id);
                changed = true;
            }
        }
        if (changed)
            this.onChanged?.();
        if (this.agents.size)
            return GLib.SOURCE_CONTINUE;
        this._aliveId = 0;
        return GLib.SOURCE_REMOVE;
    }

    /** Take @agent, which has ended, off the list. */
    dismiss(agent) {
        if (dismiss(agent))
            this.onChanged?.();
    }

    /**
     * Bring the window of @agent to the front.
     *
     * @returns {boolean} false when it has no window
     */
    open(agent) {
        const windows = global.display.list_all_windows()
            .filter(w => !w.is_override_redirect() && !w.is_skip_taskbar())
            .sort((a, b) => b.get_user_time() - a.get_user_time());

        let window = windows.includes(agent.window) ? agent.window : null;
        window ??= findAgentWindow(agent,
            windows.map(w => ({ pid: w.get_pid(), window: w })))?.window;

        if (markSeen(agent))
            this.onChanged?.();
        if (!window)
            return false;
        Main.activateWindow(window);
        return true;
    }
}
