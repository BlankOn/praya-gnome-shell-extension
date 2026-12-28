/* workspaceGlance.js
 *
 * Small previews of all workspaces, floating at the top of the screen while
 * switching to another one, to show how many there are and which one is
 * current. The marker follows the fingers during a touchpad swipe.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WINDOW_ANIMATION_TIME, WorkspaceBackground } from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import { WorkspaceSwitcherPopup } from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';
import { WorkspaceThumbnail } from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

import { markerX, stripLayout } from './workspaceGlanceLayout.js';

// Half transparent, out of 255
const SHOWN_OPACITY = 128;
const FADE_IN_MS = 180;
const FADE_OUT_MS = 180;
// They fade out while the workspace slides to its place. It is nearly there
// at this part of the time, as it slows down.
const ARRIVED_AT = 0.5;
// But they are there for this long, also when that is a moment
const MIN_SHOWN_MS = 220;
// How long they stay when there is no animation to go along with
const LINGER_MS = 600;

// In logical pixels
const PADDING = 12;
const SPACING = 12;
const MARGIN = 16;
const MARKER_OFFSET = 4;

export class WorkspaceGlance {
    constructor() {
        this._strip = null;
        this._marker = null;
        this._frames = [];
        this._lingerId = 0;
        // Whether they are fading out, or about to
        this._leaving = false;
        this._shownAt = 0;
        // The switch being followed, as GNOME's animation keeps it
        this._switchData = null;
        // The row of workspaces that is shown, see begin()
        this._row = null;

        this._injections = new InjectionManager();
        this._overrideSwitching();

        this._workspacesId = global.workspace_manager.connect('notify::n-workspaces',
            () => this._row?.id === null && this._rebuild());
        this._monitorsId = Main.layoutManager.connect('monitors-changed',
            () => this._remove());
        // The overview has its own previews
        this._overviewId = Main.overview.connect('showing', () => this._remove());
    }

    destroy() {
        this._injections.clear();
        let tracker = Main.wm._workspaceAnimation._swipeTracker;
        this._swipeIds.forEach(id => tracker.disconnect(id));
        global.workspace_manager.disconnect(this._workspacesId);
        Main.layoutManager.disconnect(this._monitorsId);
        Main.overview.disconnect(this._overviewId);
        this._switchData = null;
        this._remove();
    }

    _overrideSwitching() {
        let self = this;
        let animation = Main.wm._workspaceAnimation;

        // Every animated switch goes through these two: swipes, the keyboard,
        // and apps on other workspaces being opened.
        this._injections.overrideMethod(animation, '_prepareWorkspaceSwitch',
            original => function (...args) {
                original.call(this, ...args);
                self._guard(() => self._begin(this._switchData));
            });
        this._injections.overrideMethod(animation, '_finishWorkspaceSwitch',
            original => function (...args) {
                original.call(this, ...args);
                self._guard(() => self._finish());
            });

        this._injections.overrideMethod(animation, 'animateSwitch',
            original => function (...args) {
                original.call(this, ...args);
                if (self._switchData)
                    self.arrive(WINDOW_ANIMATION_TIME);
            });
        // Connected after GNOME's own handlers, so these run last
        let tracker = animation._swipeTracker;
        this._swipeIds = [
            tracker.connect('begin', (_tracker, monitor) => {
                // Swiping on, before the last switch came to a stop
                if (this._switchData && (monitor === Main.layoutManager.primaryIndex ||
                    !Meta.prefs_get_workspaces_only_on_primary()))
                    this._guard(() => this._follow());
            }),
            tracker.connect('end', (_tracker, duration) => {
                if (this._switchData && this._row?.id === null)
                    this.arrive(duration);
            }),
        ];

        // The keyboard shortcuts also show GNOME's own dots. Show the previews
        // in place of them, also when there is nothing to animate. Only hidden,
        // as GNOME holds back changes to the workspaces until they go away.
        this._injections.overrideMethod(WorkspaceSwitcherPopup.prototype, 'display',
            original => function (index) {
                original.call(this, index);
                self._guard(() => {
                    if (!self._switchData)
                        self._showAt(index);
                    for (let dots of this.get_children())
                        dots.opacity = 0;
                });
            });
    }

    // An error here must not leave GNOME in the middle of a switch
    _guard(callback) {
        try {
            callback();
        } catch (e) {
            logError(e, 'Praya: could not show the workspace previews');
        }
    }

    _begin(switchData) {
        if (!switchData || switchData === this._switchData)
            return;
        let group = switchData.monitors.find(
            m => m.index === Main.layoutManager.primaryIndex);
        if (!group)
            return;

        this._switchData = switchData;
        let move = () => {
            // The index of the workspace, with a fraction in between two
            let position = group._workspacesAdjustment?.value;
            if (Number.isFinite(position))
                this.setPosition(position);
        };
        this._follow = () => {
            this._stopLinger();
            this._show(this._primaryRow());
            move();
        };
        this._follow();
        // Goes away with the group, at the end of the switch
        group.connect('notify::progress', move);
    }

    _finish() {
        if (!this._switchData)
            return;
        this._switchData = null;
        this.finish(global.workspace_manager.get_active_workspace_index());
    }

    /**
     * Show the previews of another row of workspaces than GNOME's, with the
     * marker at @position. @row has an `id`, the `monitorIndex`, the `count`
     * and createPreview(index, workArea, frame) for the windows of one.
     */
    begin(row, position) {
        this._guard(() => {
            this._stopLinger();
            // Its workspaces may have changed since the last switch, which
            // may have been a moment ago
            let opacity = this._row?.id === row.id ? this._strip.opacity : 0;
            this._remove();
            this._show(row, opacity);
            this.setPosition(position);
        });
    }

    // The workspace is let go, and slides to its place in @duration
    arrive(duration) {
        if (!this._strip)
            return;
        let shown = (GLib.get_monotonic_time() - this._shownAt) / 1000;
        this._leaving = true;
        this._startLinger(Math.max(duration * ARRIVED_AT, MIN_SHOWN_MS - shown));
    }

    finish(position) {
        this.setPosition(position);
        if (this._leaving)
            return;
        this._stopLinger();
        this._fadeOut();
    }

    _primaryRow() {
        let manager = global.workspace_manager;
        let monitorIndex = Main.layoutManager.primaryIndex;
        return {
            id: null,
            monitorIndex,
            count: manager.n_workspaces,
            createPreview: (index, workArea, frame) => {
                let windows = new WorkspaceThumbnail(
                    manager.get_workspace_by_index(index), monitorIndex);
                // Without the theme's background, which would cover the wallpaper
                windows.style_class = null;
                windows.set_size(frame.width, frame.height);
                windows.setScale(frame.width / workArea.width, frame.height / workArea.height);
                return windows;
            },
        };
    }

    _showAt(index) {
        this._show(this._primaryRow());
        this.setPosition(index);
        this._startLinger();
    }

    _show(row, opacity = 0) {
        if (Main.overview.visible)
            return;
        if (this._strip && this._row.id !== row.id)
            this._remove();
        if (!this._strip) {
            this._build(row);
            this._strip.opacity = opacity;
        }
        this._leaving = false;
        if (this._strip.opacity === 0)
            this._shownAt = GLib.get_monotonic_time();
        this._strip.remove_all_transitions();
        this._strip.ease({
            opacity: SHOWN_OPACITY,
            duration: FADE_IN_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
        });
    }

    _build(row) {
        this._row = row;
        let workArea = Main.layoutManager.getWorkAreaForMonitor(row.monitorIndex);
        let { scaleFactor } = St.ThemeContext.get_for_stage(global.stage);
        let layout = stripLayout({
            workArea,
            count: row.count,
            padding: PADDING * scaleFactor,
            spacing: SPACING * scaleFactor,
            margin: MARGIN * scaleFactor,
            rtl: Clutter.get_default_text_direction() === Clutter.TextDirection.RTL,
        });
        this._frames = layout.frames;

        this._strip = new St.Widget({
            style_class: 'praya-workspace-glance',
            x: layout.x,
            y: layout.y,
            width: layout.width,
            height: layout.height,
        });
        // Only to look at: clicks go to whatever is below
        Shell.util_set_hidden_from_pick(this._strip, true);

        layout.frames.forEach((frame, i) => {
            this._strip.add_child(this._createPreview(row, i, workArea, frame));
        });

        let offset = MARKER_OFFSET * scaleFactor;
        let [first] = layout.frames;
        this._marker = new St.Widget({
            style_class: 'praya-workspace-glance-marker',
            y: first.y - offset,
            width: first.width + offset * 2,
            height: first.height + offset * 2,
        });
        this._markerOffset = offset;
        this._strip.add_child(this._marker);

        Main.uiGroup.add_child(this._strip);
        // Otherwise a fullscreen window may be drawn without anything on top
        global.compositor.disable_unredirect();
    }

    _createPreview(row, index, workArea, frame) {
        let scaleX = frame.width / workArea.width;
        let scaleY = frame.height / workArea.height;

        let preview = new St.Widget({ clip_to_allocation: true, ...frame });
        // A clone of the wallpaper on the screen would lack the parts that are
        // behind windows, which are not drawn
        let monitor = Main.layoutManager.monitors[row.monitorIndex];
        let background = new WorkspaceBackground(null, monitor);
        background.set({
            x: (monitor.x - workArea.x) * scaleX,
            y: (monitor.y - workArea.y) * scaleY,
            scale_x: scaleX,
            scale_y: scaleY,
        });
        preview.add_child(background);
        preview.add_child(row.createPreview(index, workArea, frame));
        return preview;
    }

    setPosition(position) {
        if (this._marker)
            this._marker.x = markerX(this._frames, position) - this._markerOffset;
    }

    // An empty workspace goes away, or a new one appears, while on screen
    _rebuild() {
        if (!this._strip)
            return;
        let { opacity } = this._strip;
        let lingering = this._lingerId !== 0;
        this._remove();
        this._guard(() => {
            this._build(this._primaryRow());
            this._strip.opacity = opacity;
            this.setPosition(global.workspace_manager.get_active_workspace_index());
            if (lingering && !this._leaving)
                this._startLinger();
            else if (this._leaving || !this._switchData)
                this._fadeOut();
        });
    }

    _startLinger(ms = LINGER_MS) {
        this._stopLinger();
        if (!this._strip)
            return;
        this._lingerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._lingerId = 0;
            this._fadeOut();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopLinger() {
        if (this._lingerId)
            GLib.source_remove(this._lingerId);
        this._lingerId = 0;
    }

    _fadeOut() {
        this._strip?.ease({
            opacity: 0,
            duration: FADE_OUT_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => this._remove(),
        });
    }

    _remove() {
        this._stopLinger();
        if (!this._strip)
            return;
        let strip = this._strip;
        this._strip = null;
        this._marker = null;
        this._row = null;
        strip.destroy();
        global.compositor.enable_unredirect();
    }
}
