/* overviewPanel.js
 *
 * Shows the Praya panel as part of GNOME's overview.
 *
 * GNOME drives the overview with one adjustment: 0 is the desktop, 1 the
 * window overview and 2 the app grid. The touchpad swipe, the opening and
 * closing animations and a swipe reversed half-way all move that value, so
 * the panel follows it too. While the panel is there, the overview has no
 * search bar and no app grid, and its workspaces make room for the panel.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';

import { clampProgress, workspacesBox } from './overviewLayout.js';

export class OverviewPanel {
    constructor(indicator) {
        this._indicator = indicator;
        // Whether the overview on screen is ours, that is, has the panel
        this._active = false;
        this._panelWidthId = 0;

        this._controls = Main.overview._overview.controls;
        this._layout = this._controls.layout_manager;
        this._adjustment = this._controls._stateAdjustment;

        this._injections = new InjectionManager();
        this._overrideControls();

        // Connected after GNOME's own handlers, so these run last.
        this._adjustmentId = this._adjustment.connect('notify::value',
            () => this._sync());
        this._overviewIds = [
            Main.overview.connect('showing', () => {
                try {
                    this._begin();
                } catch (e) {
                    logError(e, 'Praya: could not show the panel in the overview');
                    this._end(true);
                }
            }),
            Main.overview.connect('shown', () => this._sync()),
            Main.overview.connect('hidden', () => this._end()),
        ];
    }

    destroy() {
        for (let id of this._overviewIds)
            Main.overview.disconnect(id);
        this._adjustment.disconnect(this._adjustmentId);
        this._end();
        this._injections.clear();
        this._indicator = null;
    }

    _overrideControls() {
        let self = this;

        // Make room for the panel, in place of the search bar.
        this._injections.overrideMethod(this._layout, '_computeWorkspacesBoxForState',
            original => function (state, box, searchHeight, dashHeight, thumbnailsHeight, spacing) {
                if (!self._active || state !== ControlsState.WINDOW_PICKER) {
                    return original.call(this,
                        state, box, searchHeight, dashHeight, thumbnailsHeight, spacing);
                }
                return self._getWorkspacesBox(box, dashHeight, thumbnailsHeight, spacing);
            });

        // Swipe between the desktop and the overview only. The panel is
        // already the menu, so there is no second swipe to the app grid.
        this._injections.overrideMethod(this._controls, 'gestureBegin',
            original => function (tracker) {
                if (!self._active && Main.overview.visible) {
                    original.call(this, tracker);
                    return;
                }
                original.call(this, {
                    confirmSwipe: (distance, points, progress, cancelProgress) =>
                        tracker.confirmSwipe(distance,
                            [ControlsState.HIDDEN, ControlsState.WINDOW_PICKER],
                            clampProgress(progress),
                            clampProgress(cancelProgress)),
                });
            });

        // The other ways to the app grid: the keyboard shortcuts…
        this._injections.overrideMethod(this._controls, '_shiftState',
            original => function (direction) {
                let {finalState} = self._adjustment.getStateTransitionParams();
                if (self._active && direction === Meta.MotionDirection.UP &&
                    finalState >= ControlsState.WINDOW_PICKER)
                    return;
                original.call(this, direction);
            });
        this._injections.overrideMethod(Main.overview, 'show',
            original => function (state = ControlsState.WINDOW_PICKER) {
                if (state === ControlsState.APP_GRID && !Main.layoutManager._startingUp)
                    state = ControlsState.WINDOW_PICKER;
                original.call(this, state);
            });
        // …and the dash button, which Super+A toggles as well.
        this._injections.overrideMethod(this._controls, '_onShowAppsButtonToggled',
            original => function () {
                if (self._active) {
                    this.dash.showAppsButton.checked = false;
                    return;
                }
                original.call(this);
            });
    }

    _getWorkspacesBox(box, dashHeight, thumbnailsHeight, spacing) {
        let workArea = this._layout._workAreaBox;
        let [width, height] = box.get_size();
        let result = workspacesBox({
            width,
            top: workArea.y1,
            height,
            panelExtent: this._indicator.getOverviewPanelExtent(),
            dashHeight,
            thumbnailsHeight,
            spacing,
            aspect: workArea.get_width() / workArea.get_height(),
        });

        let workspaces = new Clutter.ActorBox();
        workspaces.set_origin(result.x, result.y);
        workspaces.set_size(result.width, result.height);
        return workspaces;
    }

    _begin() {
        // GNOME opens the overview at login, before Praya is ready. Leave
        // that one as it is.
        if (Main.layoutManager._startingUp)
            return;

        this._indicator.beginOverviewPanel();
        let panel = this._indicator._panel;
        if (!panel)
            return;

        // GNOME sends whatever is typed to its own search entry. It sets this
        // up every time the overview opens, so undo it every time.
        this._controls.searchEntry.hide();
        this._stopSearchOnType();

        if (!this._active) {
            this._active = true;
            // The panel is wider while chatting
            this._panelActor = panel;
            this._panelWidthId = panel.connect('notify::width',
                () => this._layout.layout_changed());
            this._panelDestroyId = panel.connect('destroy', () => {
                this._panelActor = null;
            });
            this._layout.layout_changed();
        }
        this._sync();
    }

    _stopSearchOnType() {
        let search = this._controls.searchController;
        if (search._text.set_input_interceptor) {
            search._text.set_input_interceptor(null);
        } else if (search._stageKeyPressId) {
            // GNOME 50 listens to the stage instead
            global.stage.disconnect(search._stageKeyPressId);
            search._stageKeyPressId = 0;
        }
    }

    // With @failed, also clean up a panel that was only shown in part: its
    // invisible areas would take the clicks meant for the top bar.
    _end(failed = false) {
        if (failed)
            this._indicator.abortOverviewPanel();
        else if (!this._active)
            return;
        this._active = false;

        if (this._panelActor) {
            this._panelActor.disconnect(this._panelWidthId);
            this._panelActor.disconnect(this._panelDestroyId);
            this._panelActor = null;
        }
        this._indicator.endOverviewPanel();

        this._controls._thumbnailsBox.translation_x = 0;
        this._controls.searchEntry.show();
        this._layout.layout_changed();
    }

    // Move everything of ours to where the overview is now.
    _sync() {
        if (!this._active)
            return;

        let progress = clampProgress(this._adjustment.value);
        this._indicator.setOverviewPanelProgress(progress);

        // Keep the workspace thumbnails centred over the workspaces
        this._controls._thumbnailsBox.translation_x =
            Math.round(this._indicator.getOverviewPanelExtent() * progress / 2);

        // GNOME has just focused the windows; typing belongs to the panel.
        if (progress === 1 && Main.overview.visibleTarget)
            this._indicator.focusOverviewPanel();
    }
}
