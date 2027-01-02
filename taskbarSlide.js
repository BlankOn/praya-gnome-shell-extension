/* taskbarSlide.js
 *
 * Moves the taskbar along with the desktop while switching workspaces.
 *
 * The taskbar only has the windows of the current workspace. During a switch
 * it is replaced by one row of buttons for each workspace, every one of them
 * as far from its place as GNOME has moved the desktop it belongs to.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Rows are made once their workspace is this close, in workspaces. More than
// one, so that they are ready before any of it can be seen.
const NEARBY = 1.5;
// How near a whole workspace the scrolling of the overview counts as done
const SETTLED = 0.001;
// How long the row that arrived stays, for its workspace to become the current one
const SWITCH_WAIT_MS = 500;

export class TaskbarSlide {
    /**
     * @taskbar needs to be in the panel already.
     */
    constructor(taskbar) {
        this._taskbar = taskbar;
        this._group = null;
        this._inOverview = false;
        this._rows = new Map();
        // Of each row: its workspace, and how far it is from its place
        this._places = new Map();

        // Takes no room itself: the rows are drawn outside of it, over the
        // taskbar. In the same box, to get the same style from the panel.
        this._layer = new St.Widget({
            width: 0,
            height: 0,
            x_expand: false,
            y_expand: false,
        });
        taskbar.get_parent().add_child(this._layer);

        // GNOME puts the desktops to slide here for every animated switch,
        // and destroys them at the end: for swipes, the keyboard, and apps on
        // other workspaces being opened.
        this._addedId = Main.uiGroup.connect('child-added', (_group, actor) => {
            if (actor._workspaceGroups && actor._container &&
                actor.index === Main.layoutManager.primaryIndex)
                this._guard(() => this._begin(actor));
        });

        // In the overview GNOME scrolls the workspaces instead: its place
        // between them is in this, as a number of workspaces
        this._scroll = Main.overview._overview?.controls?._workspaceAdjustment ?? null;
        if (this._scroll) {
            this._scrollId = this._scroll.connect('notify::value',
                () => this._guard(() => this._onOverviewScroll()));
            this._hidingId = Main.overview.connect('hiding', () => {
                if (this._inOverview)
                    this._guard(() => this._finish());
            });
        }
    }

    destroy() {
        Main.uiGroup.disconnect(this._addedId);
        if (this._scroll) {
            this._scroll.disconnect(this._scrollId);
            Main.overview.disconnect(this._hidingId);
            this._scroll = null;
        }
        this._end();
        this._layer.destroy();
    }

    // An error here must not leave GNOME in the middle of a switch, or the
    // panel without its taskbar
    _guard(callback) {
        try {
            callback();
        } catch (e) {
            logError(e, 'Praya: could not slide the taskbar');
            this._end();
        }
    }

    _begin(group) {
        this._end();
        if (!this._taskbar.mapped)
            return;

        this._group = group;
        this._groupIds = [
            group.connect('notify::progress', () => this._guard(() => this._move())),
            group.connect('destroy', () => {
                this._groupIds = [];
                this._guard(() => this._finish());
            }),
        ];

        this._taskbar.prepareSlide();
        this._move();
        this._taskbar.opacity = 0;
    }

    _move() {
        let { _container: container, _workspaceGroups: desktops, baseDistance } = this._group;
        let bar = this._placeLayer();
        let rtl = this._taskbar.get_text_direction() === Clutter.TextDirection.RTL;
        for (let desktop of desktops) {
            let x = container.x + desktop.x;
            let y = container.y + desktop.y;
            let row = this._rows.get(desktop);
            if (!row && Math.hypot(x, y) < baseDistance * NEARBY) {
                row = this._taskbar.createRow(desktop.workspace);
                this._rows.set(desktop, row);
                row.height = bar.get_height();
                this._layer.add_child(row);
                row.settle();
            }
            // Rows start at the same edge as the taskbar
            row?.set({
                translation_x: x + (rtl ? bar.get_width() - row.width : 0),
                translation_y: y,
            });
            if (row)
                this._places.set(row, { workspace: desktop.workspace, distance: Math.hypot(x, y) });
        }
    }

    // The workspaces of the overview are scrolled: between two of them the
    // rows of both are shown, as far along as the workspaces are
    _onOverviewScroll() {
        // Outside of the overview GNOME slides the desktops, see _begin()
        if (!Main.overview.visible || this._group)
            return;
        let { value } = this._scroll;
        // GNOME slows the scrolling down towards its end: it is this near
        // for several frames, and only then is the workspace the current one
        let settled = Math.abs(value - Math.round(value)) < SETTLED;
        if (settled) {
            if (!this._inOverview)
                return;
            value = Math.round(value);
        } else {
            // Scrolled on before the workspace became the current one
            this._stopWaiting();
        }
        if (!this._inOverview) {
            this._end();
            if (!this._taskbar.mapped)
                return;
            this._inOverview = true;
            this._taskbar.prepareSlide();
            this._taskbar.opacity = 0;
        }

        let bar = this._placeLayer();
        let rtl = this._taskbar.get_text_direction() === Clutter.TextDirection.RTL;
        // As far as a desktop goes outside of the overview: the monitor
        let distance = Main.layoutManager.primaryMonitor?.width ?? bar.get_width();
        let manager = global.workspace_manager;
        for (let i = 0; i < manager.n_workspaces; i++) {
            let workspace = manager.get_workspace_by_index(i);
            let row = this._rows.get(workspace);
            if (!row && Math.abs(i - value) < NEARBY) {
                row = this._taskbar.createRow(workspace);
                this._rows.set(workspace, row);
                row.height = bar.get_height();
                this._layer.add_child(row);
                row.settle();
            }
            row?.set({
                translation_x: (i - value) * distance * (rtl ? -1 : 1) +
                    (rtl ? bar.get_width() - row.width : 0),
                translation_y: 0,
            });
            if (row)
                this._places.set(row, { workspace, distance: Math.abs(i - value) * distance });
        }
        if (settled)
            this._finish();
    }

    // Keep the layer over the taskbar, and within its part of the panel. Not
    // done when they get another place, as nothing can be moved by then.
    _placeLayer() {
        let bar = this._taskbar.get_allocation_box();
        let layer = this._layer.get_allocation_box();
        this._layer.translation_x = bar.x1 - layer.x1;
        this._layer.translation_y = bar.y1 - layer.y1;

        let width = bar.get_width();
        let room = Math.max(width, this._taskbar.maxWidth);
        let rtl = this._taskbar.get_text_direction() === Clutter.TextDirection.RTL;
        this._layer.set_clip(rtl ? width - room : 0, 0, room, bar.get_height());
        return bar;
    }

    // The workspace of the row that is nearest to its place
    _arrived() {
        let nearest = null;
        for (let place of this._places.values()) {
            if (!nearest || place.distance < nearest.distance)
                nearest = place;
        }
        return nearest?.workspace ?? null;
    }

    // The taskbar takes over from the row that arrived. It must have the
    // windows of that workspace by then, or those of the old one show for a
    // frame: so it is made anew here, and where the workspace is not the
    // current one yet, the row stays until it is.
    _finish(waited = false) {
        let manager = global.workspace_manager;
        let arrived = this._arrived();
        if (!waited && arrived && arrived !== manager.get_active_workspace()) {
            // Called again for each frame the scrolling is near its end
            if (this._waitId)
                return;
            // The desktops are gone: only the rows are left, where they are
            this._groupIds?.forEach(id => this._group.disconnect(id));
            this._groupIds = null;
            this._group = null;
            let done = () => this._guard(() => this._finish(true));
            this._switchedId = manager.connect('active-workspace-changed', done);
            this._waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SWITCH_WAIT_MS, () => {
                this._waitId = 0;
                done();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        this._taskbar.refresh();
        this._taskbar.settle();
        this._end();
    }

    _stopWaiting() {
        if (this._switchedId)
            global.workspace_manager.disconnect(this._switchedId);
        this._switchedId = 0;
        if (this._waitId)
            GLib.source_remove(this._waitId);
        this._waitId = 0;
    }

    _end() {
        this._groupIds?.forEach(id => this._group.disconnect(id));
        this._groupIds = null;
        this._group = null;
        this._inOverview = false;
        this._stopWaiting();

        this._rows.forEach(row => row.destroy());
        this._rows.clear();
        this._places.clear();
        this._taskbar.opacity = 255;
    }
}
