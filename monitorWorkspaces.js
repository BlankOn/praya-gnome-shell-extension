/* monitorWorkspaces.js
 *
 * Gives every monitor its own row of workspaces.
 *
 * GNOME has one row. With its "workspaces on primary display only" setting,
 * the windows on the other monitors are on all workspaces, so they stay when
 * switching. This keeps GNOME's row for the primary monitor, and adds one for
 * each of the others by minimizing the windows that are not on the current
 * workspace of their monitor. Should anything go wrong, no window is lost:
 * activating a minimized one brings it back.
 *
 * The rows themselves are in monitorRows.js, and what is seen of them in
 * monitorWorkspaceViews.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Workspace } from 'resource:///org/gnome/shell/ui/workspace.js';
import { WINDOW_ANIMATION_TIME } from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {
    WorkspaceRow, divideWorkspaces, hiddenWindows, placeWithin,
} from './monitorRows.js';
import {
    RowSlide, RowThumbnails, createRowPreview, makeThumbnailDraggable,
} from './monitorWorkspaceViews.js';

// How long a window may take to move to another monitor. Apps decide on their
// new size first.
const MOVE_TIMEOUT_MS = 2000;
// Windows that were just shown need a moment to be drawn
const SETTLE_MS = 60;
const SCROLL_INTERVAL_MS = 150;

const SHORTCUTS = ['left', 'right', 'up', 'down', 'last',
    ...Array.from({ length: 12 }, (_, i) => `${i + 1}`)];

const WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

// The rows as they were when Praya was turned off. GNOME does that at every
// screen lock, and whenever an extension that was turned on earlier goes off.
let saved = null;

// The window that @window is a dialog of, or itself
export function rootOf(window) {
    for (let parent; (parent = window.get_transient_for());)
        window = parent;
    return window;
}

function realWorkspaces() {
    let manager = global.workspace_manager;
    return Array.from({ length: manager.n_workspaces },
        (_, i) => manager.get_workspace_by_index(i));
}

// The monitors by connector, which stay the same when others come and go
function currentLayout() {
    let connectors = [];
    for (let logical of global.backend.get_monitor_manager().get_logical_monitors())
        connectors[logical.get_number()] = logical.get_monitors()[0].get_connector();
    return { connectors, primary: connectors[global.display.get_primary_monitor()] };
}

function sameLayout(a, b) {
    return a.primary === b.primary && a.connectors.join() === b.connectors.join();
}

export class MonitorWorkspaces {
    // @getGlance returns the previews shown while switching, or null
    constructor(getGlance) {
        this._getGlance = getGlance;
        this._running = false;
        this._settings = new Gio.Settings({ schema_id: 'org.gnome.mutter' });
        this._settingsId = this._settings.connect(
            'changed::workspaces-only-on-primary', () => this._update());
        this._update();
    }

    // @forget when it is this feature that is turned off, not all of Praya
    destroy(forget = false) {
        this._settings.disconnect(this._settingsId);
        if (this._running)
            this._stop(forget);
        if (forget)
            saved = null;
    }

    // Without that setting, GNOME already switches all monitors together
    _update() {
        let wanted = this._settings.get_boolean('workspaces-only-on-primary');
        if (wanted && !this._running)
            this._start();
        else if (!wanted && this._running)
            this._stop(true);
    }

    _start() {
        this._running = true;
        // Rows by connector, without the primary monitor
        this._rows = new Map();
        // Windows on their way to another monitor
        this._moving = new Map();
        // Windows that arrived, but are still transparent
        this._waking = new Set();
        this._windows = new Set();
        this._views = new Set();
        this._timeouts = new Set();
        this._primaryRow = { groups: [], active: -1 };
        this._layout = currentLayout();
        this._slide = null;
        // Where a swipe that is still sliding goes, see _commitSwipe()
        this._swipe = null;
        this._laterId = 0;
        this._canScroll = true;

        for (let actor of global.get_window_actors())
            this._track(actor.meta_window);
        this._restore();

        let queue = () => this._queueSync();
        global.display.connectObject(
            'window-created', (_display, window) => {
                this._track(window);
                queue();
            },
            'window-entered-monitor', queue,
            'window-left-monitor', queue, this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', queue,
            'notify::n-workspaces', queue,
            'workspaces-reordered', queue, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._dropSlide();
            queue();
        }, this);

        this._injections = new InjectionManager();
        this._overrideShortcuts();
        this._followSwipes();
        this._extendOverview();
        this._sync();
        // At login the overview is already open
        this._replaceAllThumbnails();
        if (this.hasSeveralMonitors)
            this._thumbnailsBox._thumbnails.forEach(t => this._makeRealDraggable(t));
    }

    _stop(forget) {
        this._running = false;
        this._dropSlide();
        this._injections.clear();
        this._restoreShortcuts();
        let tracker = Main.wm._workspaceAnimation._swipeTracker;
        this._swipeIds.forEach(id => tracker.disconnect(id));
        Main.overview.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        for (let window of this._windows)
            window.disconnectObject(this);
        for (let id of this._timeouts)
            GLib.source_remove(id);
        for (let { actor } of this._moving.values())
            actor?.set_opacity(255);
        for (let actor of this._waking)
            actor.set_opacity(255);
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        // The overview without our thumbnails, in case it is open
        if (this._views.size)
            this._workspacesDisplay._updateWorkspacesViews();
        this._thumbnailsBox._updateShouldShow();
        if (Main.uiGroup._delegate === this._dropTarget)
            delete Main.uiGroup._delegate;

        saved = forget ? null : {
            layout: this._layout,
            rows: this._rows,
            primaryRow: this._primaryRow,
        };
        // Behind the lock screen, leave the windows as they are
        if (forget || !Main.sessionMode.isLocked) {
            for (let window of [...hiddenWindows])
                this._reveal(window);
        }
    }

    _restore() {
        let known = window => this._windows.has(window);
        for (let window of [...hiddenWindows]) {
            if (!known(window) || !window.minimized)
                hiddenWindows.delete(window);
        }
        if (!saved)
            return;
        this._layout = saved.layout;
        this._rows = saved.rows;
        this._primaryRow = saved.primaryRow;
        this._primaryRow.groups = this._primaryRow.groups.map(g => g.filter(known));
        for (let row of this._rows.values()) {
            for (let workspace of row.workspaces)
                workspace.windows = new Set([...workspace.windows].filter(known));
            row.tidy();
        }
        saved = null;
    }

    _later(ms, callback) {
        let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }

    // ---- Windows ----

    _track(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        window.connectObject(
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                this._waking.delete(window.get_compositor_private());
                this._moving.delete(window);
                hiddenWindows.delete(window);
                this._queueSync();
            },
            'workspace-changed', () => this._queueSync(),
            'notify::minimized', () => this._onMinimized(window), this);
    }

    // Windows that have a workspace of their own: dialogs follow their parent
    _isManaged(window) {
        return !window.is_override_redirect() &&
            WINDOW_TYPES.includes(window.get_window_type()) &&
            !window.is_always_on_all_workspaces() &&
            !window.get_transient_for();
    }

    // Something else brought a hidden window back: Alt+Tab, the taskbar, a
    // notification. Go to its workspace.
    _onMinimized(window) {
        if (window.minimized || !hiddenWindows.delete(window)) {
            this._notifyViews();
            return;
        }
        for (let [connector, row] of this._rows) {
            let workspace = row.find(window);
            if (workspace)
                this.switchTo(connector, workspace, { focus: false });
        }
    }

    _hide(window) {
        if (window.minimized || !window.can_minimize())
            return;
        hiddenWindows.add(window);
        this._skipEffect(window);
        window.minimize();
    }

    _reveal(window) {
        if (!hiddenWindows.delete(window) || !window.minimized)
            return;
        this._skipEffect(window);
        window.unminimize();
    }

    _skipEffect(window) {
        let actor = window.get_compositor_private();
        if (actor)
            Main.wm.skipNextEffect(actor);
    }

    // The windows to draw for a workspace of a row, from back to front
    windowActorsOf(workspace) {
        return global.get_window_actors().filter(actor => {
            let window = actor.meta_window;
            if (window.is_override_redirect())
                return false;
            let root = rootOf(window);
            return workspace.windows.has(root) &&
                (!root.minimized || hiddenWindows.has(root)) &&
                (window === root || !window.minimized);
        });
    }

    // ---- Keeping the rows up to date ----

    _queueSync() {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
    }

    _sync() {
        let layout = currentLayout();
        if (!layout.primary)
            return;
        if (!sameLayout(layout, this._layout))
            this._changeLayout(layout);

        for (let connector of layout.connectors) {
            if (connector !== layout.primary && !this._rows.has(connector))
                this._rows.set(connector, new WorkspaceRow());
        }

        for (let window of this._windows) {
            let connector = layout.connectors[window.get_monitor()];
            if (!connector)
                continue;
            if (!this._isManaged(window)) {
                this._rows.forEach(row => row.find(window) && row.remove(window));
                this._reveal(window);
                continue;
            }

            let move = this._moving.get(window);
            if (move && move.connector !== connector)
                continue;
            if (move)
                this._finishMove(window, move);

            let target = this._rows.get(connector);
            for (let row of this._rows.values()) {
                if (row !== target && row.find(window))
                    row.remove(window);
            }
            if (target) {
                if (!target.find(window))
                    target.add(window);
                continue;
            }
            this._reveal(window);
        }

        for (let row of this._rows.values()) {
            for (let workspace of row.workspaces) {
                for (let window of [...workspace.windows]) {
                    if (!this._windows.has(window))
                        row.remove(window);
                }
            }
            this._showActive(row);
        }

        this._primaryRow = this._readPrimaryRow();
        this._thumbnailsBox?._updateShouldShow();
        this._notifyViews();
    }

    _showActive(row) {
        for (let window of row.active.windows)
            this._reveal(window);
        for (let workspace of row.workspaces) {
            if (workspace === row.active)
                continue;
            for (let window of workspace.windows) {
                // One that is still moving is hidden once it is there
                if (!this._moving.has(window))
                    this._hide(window);
            }
        }
    }

    _windowsOnReal(workspace) {
        let primary = global.display.get_primary_monitor();
        return [...this._windows].filter(window =>
            this._isManaged(window) &&
            window.get_monitor() === primary &&
            !window.is_on_all_workspaces() &&
            window.get_workspace() === workspace);
    }

    // The primary monitor's workspaces. Once a monitor is gone, GNOME has
    // already moved the windows, so this has to be known in advance.
    _readPrimaryRow() {
        let groups = [];
        let active = -1;
        for (let workspace of realWorkspaces()) {
            let windows = this._windowsOnReal(workspace);
            if (!windows.length)
                continue;
            if (workspace.active)
                active = groups.length;
            groups.push(windows);
        }
        return { groups, active };
    }

    _notifyViews() {
        for (let view of this._views)
            view.queueRebuild();
        this._syncOverview();
    }

    // Show the windows of the current workspaces only in an open overview
    _syncOverview() {
        this._workspacesDisplay?._workspacesViews.forEach((view, monitorIndex) => {
            let shown = this._rows.has(this._layout.connectors[monitorIndex])
                ? view._workspacesView?._workspace : null;
            for (let window of shown ? this._windows : []) {
                if (window.get_monitor() !== monitorIndex)
                    continue;
                if (!hiddenWindows.has(window))
                    shown._doAddWindow(window);
                else if (shown.containsMetaWindow(window))
                    shown._doRemoveWindow(window);
            }
        });
    }

    // ---- Monitors that come and go ----

    _changeLayout(layout) {
        let previous = this._layout;
        this._layout = layout;

        let known = window => this._windows.has(window);
        // Without the windows that were closed since
        let clean = (groups, active) => {
            let left = groups.map(g => g.filter(known));
            let kept = left.filter(g => g.length);
            return { groups: kept, active: kept.indexOf(left[active]) };
        };
        let rows = new Map([[previous.primary,
            clean(this._primaryRow.groups, this._primaryRow.active)]]);
        for (let [connector, row] of this._rows) {
            let active = row.active.windows.size
                ? row.groups.findIndex(g => row.active.windows.has(g[0])) : -1;
            rows.set(connector, clean(row.groups, active));
        }
        let wasPrimary = new Set(rows.get(previous.primary).groups);

        let result = divideWorkspaces({
            rows,
            monitors: layout.connectors,
            primary: layout.primary,
            previousPrimary: previous.primary,
        });

        for (let [window, move] of [...this._moving])
            this._finishMove(window, { ...move, workspace: null });
        this._rows.clear();
        // Mutter does not see that a window is on all workspaces, or no longer
        // is, when only the primary monitor is another one
        for (let window of [...result.values()].flatMap(r => r.groups.flat())) {
            let isOnPrimary = window.get_monitor() === global.display.get_primary_monitor();
            if (isOnPrimary === window.is_on_all_workspaces()) {
                window.stick();
                window.unstick();
            }
        }
        for (let [connector, { groups, active }] of result) {
            if (connector === layout.primary)
                continue;
            this._rows.set(connector, new WorkspaceRow(groups, Math.max(0, active)));
            for (let window of groups.flat())
                this._send(window, connector);
        }

        // Those that already are workspaces of GNOME stay where they are, with
        // the others after them. A monitor that is no longer the primary one,
        // but still there, has taken its windows off GNOME's workspaces.
        let { groups, active } = result.get(layout.primary);
        let front = groups[active];
        let isKept = previous.primary === layout.primary ||
            !layout.connectors.includes(previous.primary);
        let isStaying = group => isKept && wasPrimary.has(group);
        let used = -1;
        for (let group of groups.filter(isStaying)) {
            let workspace = group.map(w => w.get_workspace())
                .find((w, i) => w && !group[i].is_on_all_workspaces());
            used = Math.max(used, workspace?.index() ?? -1);
        }
        for (let group of groups.filter(g => !isStaying(g))) {
            used++;
            let workspace = this._realWorkspaceAt(used);
            for (let window of group)
                this._send(window, layout.primary, workspace);
            if (group === front)
                workspace.activate(global.get_current_time());
        }
        if (front && isStaying(front) && !front.some(w => w.get_workspace()?.active))
            front[0].get_workspace()?.activate(global.get_current_time());
    }

    // GNOME's workspace at @index, made when there is none yet
    _realWorkspaceAt(index) {
        let manager = global.workspace_manager;
        while (Meta.prefs_get_dynamic_workspaces() && manager.n_workspaces <= index)
            manager.append_new_workspace(false, global.get_current_time());
        let workspace = manager.get_workspace_by_index(
            Math.min(index, manager.n_workspaces - 1));
        // It is empty until the windows are there
        Main.wm.keepWorkspaceAlive(workspace, MOVE_TIMEOUT_MS);
        return workspace;
    }

    // Move a window and its dialogs, to @workspace of GNOME's if given
    _send(window, connector, workspace = null) {
        let monitor = this._layout.connectors.indexOf(connector);
        for (let other of this._windows) {
            if (other !== window && !other.is_override_redirect() &&
                rootOf(other) === window && other.get_monitor() !== monitor)
                other.move_to_monitor(monitor);
        }

        if (window.get_monitor() === monitor) {
            if (workspace)
                window.change_workspace(workspace);
            return;
        }
        let move = { connector, workspace, ...this._wake(window) };
        this._moving.set(window, move);
        let place = this._placeOn(window, monitor);
        window.move_to_monitor(monitor);
        if (place)
            window.move_frame(false, place.x, place.y);
        this._later(MOVE_TIMEOUT_MS, () => {
            // It did not go. Take it as being where it is.
            if (this._moving.get(window) === move) {
                this._finishMove(window, { ...move, workspace: move.origin });
                // Nor show the empty workspace that was meant for it
                let row = this._rows.get(connector);
                let meant = row?.find(window);
                if (meant?.windows.size === 1)
                    row.take(meant);
            }
            this._queueSync();
        });
        this._queueSync();
    }

    // Where a window goes to be at the same place on another monitor. Mutter
    // puts one that is not on the screen in the corner.
    _placeOn(window, monitor) {
        let frame = window.get_frame_rect();
        if (!frame.width || window.is_maximized() || window.is_fullscreen() ||
            window.get_monitor() < 0)
            return null;
        let from = window.get_work_area_for_monitor(window.get_monitor());
        let to = window.get_work_area_for_monitor(monitor);
        return {
            x: placeWithin(frame.x - from.x, frame.width, from.width, to.width) + to.x,
            y: placeWithin(frame.y - from.y, frame.height, from.height, to.height) + to.y,
        };
    }

    // Apps only take on another size, as a maximized window has on another
    // monitor, while they are on the screen. Put it there, but transparent.
    _wake(window) {
        let origin = window.is_on_all_workspaces() ? null : window.get_workspace();
        let wasMinimized = window.minimized && !hiddenWindows.has(window);
        let actor = window.get_compositor_private();
        // One that is still starting has nothing to draw yet
        let isDrawn = window.get_frame_rect().width > 0;
        if (!actor || !isDrawn || (!window.minimized && (!origin || origin.active)))
            return { origin, wasMinimized, actor: null };

        actor.opacity = 0;
        hiddenWindows.delete(window);
        if (window.minimized) {
            this._skipEffect(window);
            window.unminimize();
        }
        if (origin && !origin.active) {
            // It goes back there if it does not move
            Main.wm.keepWorkspaceAlive(origin, MOVE_TIMEOUT_MS * 2);
            window.change_workspace(global.workspace_manager.get_active_workspace());
        }
        return { origin, wasMinimized, actor };
    }

    _finishMove(window, { workspace, origin, wasMinimized, actor }) {
        this._moving.delete(window);
        if (actor && origin && origin !== workspace && realWorkspaces().includes(origin))
            Main.wm.keepWorkspaceAlive(origin, 1);
        if (workspace && !window.is_on_all_workspaces() &&
            realWorkspaces().includes(workspace))
            window.change_workspace(workspace);
        if (wasMinimized && !window.minimized) {
            this._skipEffect(window);
            window.minimize();
        }
        // Once it had the time to go where it is hidden
        if (actor) {
            this._waking.add(actor);
            this._later(SETTLE_MS, () => {
                if (this._waking.delete(actor))
                    actor.opacity = 255;
            });
        }
    }

    // ---- Used by the views ----

    rowOf(connector) {
        return this._rows.get(connector) ?? null;
    }

    get hasSeveralMonitors() {
        return this._layout.connectors.length > 1;
    }

    connectorAt(x, y) {
        let index = Main.layoutManager.monitors.findIndex(m =>
            x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
        return this._layout.connectors[index] ?? null;
    }

    addView(view) {
        this._views.add(view);
        view.connect('destroy', () => this._views.delete(view));
    }

    // Move a window to a workspace of a row
    placeWindow(window, connector, workspace) {
        let row = this._rows.get(connector);
        if (!row?.workspaces.includes(workspace))
            return false;
        window = rootOf(window);
        if (!this._isManaged(window) || workspace.windows.has(window))
            return false;
        for (let other of this._rows.values()) {
            if (other !== row && other.find(window))
                other.remove(window);
        }
        row.add(window, workspace);
        this._send(window, connector);
        this._queueSync();
        return true;
    }

    /**
     * Move a workspace to another monitor. @source has the `connector` it is
     * on, and the `workspace`: one of GNOME's for the primary monitor.
     */
    moveWorkspace({ connector, workspace }, target) {
        let { primary, connectors } = this._layout;
        if (connector === target || !connectors.includes(target))
            return false;
        let row = this._rows.get(connector);
        if (row ? !row.workspaces.includes(workspace) : !realWorkspaces().includes(workspace))
            return false;
        let windows = row ? [...workspace.windows] : this._windowsOnReal(workspace);
        if (!windows.length)
            return false;

        row?.take(workspace);
        if (target === primary) {
            let last = realWorkspaces().findLastIndex(w => this._windowsOnReal(w).length);
            let place = this._realWorkspaceAt(last + 1);
            windows.forEach(window => this._send(window, primary, place));
        } else {
            this._rows.get(target).append(windows);
            windows.forEach(window => this._send(window, target));
        }

        // Do not stay on the workspace that is empty now
        if (!row && workspace.active) {
            let others = realWorkspaces();
            let index = others.indexOf(workspace);
            let next = [others[index + 1], ...others.slice(0, index).reverse()]
                .find(w => w && this._windowsOnReal(w).length);
            next?.activate(global.get_current_time());
        }
        this._queueSync();
        return true;
    }

    // ---- Switching ----

    switchTo(connector, workspace, { focus = true, animate = true } = {}) {
        this._commitSwipe();
        let row = this._rows.get(connector);
        if (!row?.workspaces.includes(workspace))
            return;
        if (row.active === workspace) {
            this._showActive(row);
            return;
        }

        let from = row.activeIndex;
        let to = row.workspaces.indexOf(workspace);
        this._dropSlide();
        let slide = null;
        if (animate && !Main.overview.visible) {
            this._beginGlance(connector, from);
            slide = this._createSlide(connector, from);
        }

        row.active = workspace;
        for (let window of workspace.windows)
            this._reveal(window);
        if (focus && !Main.overview.visible)
            this._focus(workspace);
        this._showActive(row);
        this._queueSync();

        if (slide)
            this._getGlance()?.arrive(WINDOW_ANIMATION_TIME);
        slide?.slideTo(to, () => {
            this._getGlance()?.finish(to);
            this._dropSlide();
            row.tidy();
            this._queueSync();
        });
        if (!slide) {
            row.tidy();
            this._notifyViews();
        }
    }

    _focus(workspace) {
        let [window] = [...workspace.windows].filter(w => !w.minimized)
            .sort((a, b) => b.get_user_time() - a.get_user_time());
        window?.activate(global.get_current_time());
    }

    _createSlide(connector, position) {
        let monitor = Main.layoutManager.monitors[this._layout.connectors.indexOf(connector)];
        if (!monitor)
            return null;
        this._slide = new RowSlide(this, this._rows.get(connector), monitor, position,
            progress => this._getGlance()?.setPosition(progress));
        this._slide.connector = connector;
        return this._slide;
    }

    _dropSlide() {
        this._swipe = null;
        this._slide?.destroy();
        this._slide = null;
    }

    _beginGlance(connector, position, workspaces = this._rows.get(connector).workspaces) {
        workspaces = [...workspaces];
        this._getGlance()?.begin({
            id: connector,
            monitorIndex: this._layout.connectors.indexOf(connector),
            count: workspaces.length,
            createPreview: (index, workArea, frame) =>
                createRowPreview(this, workspaces[index], workArea, frame),
        }, position);
    }

    // The row the pointer is at, unless that is GNOME's
    _currentConnector() {
        let connector = this._layout.connectors[global.display.get_current_monitor()];
        return this._rows.has(connector) ? connector : null;
    }

    _followSwipes() {
        let connector = null;
        let tracker = Main.wm._workspaceAnimation._swipeTracker;
        this._swipeIds = [
            // GNOME's own handlers leave the other monitors alone
            tracker.connect('begin', (_tracker, monitor) => {
                connector = this._layout.connectors[monitor];
                let row = this._rows.get(connector);
                if (!row || Main.overview.visible) {
                    connector = null;
                    return;
                }
                let slide = this._slide;
                if (slide?.connector === connector && !slide.isDone) {
                    // Swiping again before the last one came to a stop: go on
                    // from where it is
                    this._swipe = null;
                    slide.remove_all_transitions();
                    this._beginGlance(connector, slide.progress, slide.workspaces);
                } else {
                    this._commitSwipe();
                    this._dropSlide();
                    row.tidy();
                    this._beginGlance(connector, row.activeIndex);
                    slide = this._createSlide(connector, row.activeIndex);
                }
                if (!slide) {
                    connector = null;
                    return;
                }
                let last = slide.workspaces.length - 1;
                tracker.confirmSwipe(slide.distance,
                    slide.workspaces.map((_, i) => i), slide.progress,
                    Math.min(last, Math.max(0, Math.round(slide.progress))));
            }),
            tracker.connect('update', (_tracker, progress) => {
                if (connector && this._slide)
                    this._slide.progress = progress;
            }),
            tracker.connect('end', (_tracker, duration, endProgress) => {
                if (!connector || !this._slide)
                    return;
                let slide = this._slide;
                this._swipe = {
                    connector,
                    workspace: slide.workspaces[Math.round(endProgress)],
                };
                connector = null;
                this._getGlance()?.arrive(duration);
                slide.slideTo(endProgress, () => {
                    // Drawn below the slide first, then the slide goes away
                    slide.isDone = true;
                    this._slide = null;
                    this._commitSwipe();
                    this._getGlance()?.finish(endProgress);
                    this._slide = slide;
                    this._later(SETTLE_MS, () => {
                        if (this._slide === slide)
                            this._dropSlide();
                    });
                }, duration);
            }),
        ];
    }

    // Switch to where the last swipe goes, also when it is not there yet
    _commitSwipe() {
        let swipe = this._swipe;
        this._swipe = null;
        if (!swipe)
            return;
        this.switchTo(swipe.connector, swipe.workspace, { animate: false });
        this._rows.get(swipe.connector)?.tidy();
    }

    // ---- Keyboard and mouse wheel ----

    _overrideShortcuts() {
        let handler = (...args) => {
            if (!this._onShortcut(args[1], args[3].get_name()))
                Main.wm._showWorkspaceSwitcher(...args);
        };
        this._setShortcutHandler(handler);

        let self = this;
        this._injections.overrideMethod(Main.wm, 'handleWorkspaceScroll',
            original => function (event) {
                return self._onScroll(event) ?? original.call(this, event);
            });
    }

    _restoreShortcuts() {
        this._setShortcutHandler(Main.wm._showWorkspaceSwitcher.bind(Main.wm));
    }

    _setShortcutHandler(handler) {
        for (let action of ['switch', 'move']) {
            for (let target of SHORTCUTS) {
                Meta.keybindings_set_custom_handler(
                    `${action}-to-workspace-${target}`, handler);
            }
        }
    }

    // Returns whether the shortcut was for one of our rows
    _onShortcut(window, name) {
        this._commitSwipe();
        let [action, , , target] = name.split('-');
        let connector;
        if (action === 'move') {
            window = window && rootOf(window);
            connector = window && this._layout.connectors[window.get_monitor()];
        } else {
            connector = this._currentConnector();
        }
        let row = this._rows.get(connector);
        if (!row)
            return false;

        let rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        let step = { left: rtl ? 1 : -1, right: rtl ? -1 : 1 }[target];
        let index = target === 'last' ? row.workspaces.length - 1
            : step ? row.activeIndex + step : Number(target) - 1;
        let workspace = row.workspaces[index];
        if (!workspace || workspace === row.active)
            return true;

        if (action === 'move') {
            if (!row.find(window))
                return true;
            // Not tidied before the switch, which would drop the target
            row.find(window).windows.delete(window);
            workspace.windows.add(window);
        }
        this.switchTo(connector, workspace);
        return true;
    }

    // Undefined when the pointer is not at one of our rows
    _onScroll(event) {
        let [x, y] = event.get_coords();
        let connector = this.connectorAt(x, y);
        let row = this._rows.get(connector);
        if (!row)
            return undefined;
        let step = {
            [Clutter.ScrollDirection.UP]: -1,
            [Clutter.ScrollDirection.LEFT]: -1,
            [Clutter.ScrollDirection.DOWN]: 1,
            [Clutter.ScrollDirection.RIGHT]: 1,
        }[event.get_scroll_direction()];
        if (!step || !this._canScroll)
            return Clutter.EVENT_PROPAGATE;

        this._commitSwipe();
        let workspace = row.workspaces[row.activeIndex + step];
        if (workspace)
            this.switchTo(connector, workspace);
        this._canScroll = false;
        this._later(SCROLL_INTERVAL_MS, () => (this._canScroll = true));
        return Clutter.EVENT_STOP;
    }

    // ---- The overview ----

    _extendOverview() {
        let self = this;
        let { controls } = Main.overview._overview;
        this._thumbnailsBox = controls._thumbnailsBox;
        this._workspacesDisplay = controls._workspacesDisplay;

        // The other monitors get a row of thumbnails like the primary one has
        this._injections.overrideMethod(this._workspacesDisplay, '_updateWorkspacesViews',
            original => function (...args) {
                original.call(this, ...args);
                self._replaceAllThumbnails();
            });

        // The overview shows minimized windows too
        this._injections.overrideMethod(Workspace.prototype, '_isMyWindow',
            original => function (window) {
                return !hiddenWindows.has(window) && original.call(this, window);
            });

        // GNOME hides its own when there is one workspace, but that one can be
        // moved as well
        this._injections.overrideMethod(this._thumbnailsBox, '_updateShouldShow',
            original => function () {
                // Gone already when the session ends
                if (!this._settings)
                    return;
                if (!self._running || !self.hasSeveralMonitors) {
                    original.call(this);
                } else if (!this._shouldShow) {
                    this._shouldShow = true;
                    this.notify('should-show');
                }
            });
        this._injections.overrideMethod(this._thumbnailsBox, 'addThumbnails',
            original => function (...args) {
                original.call(this, ...args);
                if (!self.hasSeveralMonitors)
                    return;
                for (let thumbnail of this._thumbnails)
                    self._makeRealDraggable(thumbnail);
            });

        Main.overview.connectObject('showing', () => {
            // The overview shows where a swipe goes, not where it is
            this._commitSwipe();
            this._dropSlide();
        }, 'scroll-event', (_overview, event) =>
            this._onScroll(event) ?? Clutter.EVENT_PROPAGATE, this);

        // A workspace may be dropped anywhere on another monitor. Everything
        // on the screen is in here, and is asked first.
        this._dropTarget = {
            handleDragOver: (source, _actor, x, y) => {
                let target = this.connectorAt(x, y);
                return source?.prayaWorkspace && target &&
                    target !== source.prayaWorkspace.connector
                    ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE;
            },
            acceptDrop: (source, _actor, x, y) => {
                let target = this.connectorAt(x, y);
                return !!source?.prayaWorkspace && !!target &&
                    this.moveWorkspace(source.prayaWorkspace, target);
            },
        };
        Main.uiGroup._delegate ??= this._dropTarget;
    }

    _makeRealDraggable(thumbnail) {
        if (thumbnail.prayaWorkspace)
            return;
        makeThumbnailDraggable(thumbnail, thumbnail, {
            connector: this._layout.primary,
            workspace: thumbnail.metaWorkspace,
        }, thumbnail._viewport);
    }

    _replaceAllThumbnails() {
        this._workspacesDisplay._workspacesViews.forEach((view, monitorIndex) => {
            let connector = this._layout.connectors[monitorIndex];
            if (this._rows.has(connector) && view._thumbnails)
                this._replaceThumbnails(view, connector, monitorIndex);
        });
    }

    _replaceThumbnails(view, connector, monitorIndex) {
        view._thumbnails.destroy();
        view._thumbnails = new RowThumbnails(this, connector, monitorIndex);
        view._updateThumbnailVisibility = () => {};
        view.add_child(view._thumbnails);
        view._updateThumbnailParams();
    }
}
