/* workspacePane.js
 *
 * Right-hand workspace switcher opened from the Show Desktop button.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WorkspaceThumbnail} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

import { _ } from './translations.js';
import { connectClickHandler, enableTouchScroll } from './touch-helper.js';
import { escapeCssUrl } from './startButton.js';
import {
    WORKSPACE_PANE_WIDTH,
    WORKSPACE_PANE_PADDING,
    MARGIN_RIGHT,
    MARGIN_TOP,
    MARGIN_BOTTOM,
    MARGIN_BOTTOM_BAR,
    ANIMATION_DURATION,
} from './constants.js';
import {
    canRemoveWorkspace,
} from './workspaceState.js';

const CARD_PADDING = 6;
const CARD_BORDER = 2;
const SCROLLBAR_ALLOWANCE = 10;

export const PrayaWorkspacePane = GObject.registerClass(
class PrayaWorkspacePane extends St.BoxLayout {
    _init() {
        super._init({
            style_class: 'praya-workspace-pane',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
            visible: false,
        });

        this._isOpen = false;
        this._panelPosition = 'top';
        this._ignoreActor = null;
        this._cards = [];
        this._animToken = 0;
        this._closeIdleId = null;
        this._scrollIdleId = null;

        this._managerSignals = [];
        this._captureEventId = null;
        this._keyPressId = null;
        this._monitorsChangedId = null;
        this._settings = new Gio.Settings({ schema_id: 'org.gnome.mutter' });
        this._backgroundSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.background',
        });
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });

        this._header = new St.BoxLayout({
            style_class: 'praya-workspace-header',
            x_expand: true,
            height: 50,
        });

        this._headerLabel = new St.Label({
            style_class: 'praya-workspace-header-label',
            text: _('Workspaces'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._header.add_child(this._headerLabel);
        this.add_child(this._header);

        this._scrollView = new St.ScrollView({
            style_class: 'praya-workspace-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            reactive: true,
            track_hover: true,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });
        enableTouchScroll(this._scrollView);
        this.add_child(this._scrollView);

        this._listBox = new St.BoxLayout({
            style_class: 'praya-workspace-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.set_child(this._listBox);

        this.connect('destroy', () => this._cleanup());
    }

    open(options = {}) {
        if (this._isOpen)
            return;

        let monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        this._isOpen = true;
        this._animToken++;
        this._panelPosition = options.panelPosition || 'top';
        this._ignoreActor = options.ignoreActor || null;
        if (this._closeIdleId) {
            GLib.source_remove(this._closeIdleId);
            this._closeIdleId = null;
        }

        this.remove_all_transitions();
        this._position();
        this._connectRuntimeSignals();
        this._rebuild();

        let targetX = this._targetX();
        this.opacity = 0;
        this.x = monitor.x + monitor.width;
        this.visible = true;
        this._stackBelowKeyboard();
        this.ease({
            opacity: 255,
            x: targetX,
            duration: ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    close(animate = true) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._animToken++;
        if (this._closeIdleId) {
            GLib.source_remove(this._closeIdleId);
            this._closeIdleId = null;
        }
        this._disconnectRuntimeSignals();
        this._destroyCards();

        if (!animate) {
            this.hide();
            return;
        }

        let monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) {
            this.hide();
            return;
        }

        let token = this._animToken;
        this.ease({
            opacity: 0,
            x: monitor.x + monitor.width,
            duration: ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (token === this._animToken && !this._isOpen)
                    this.hide();
            },
        });
    }

    get isOpen() {
        return this._isOpen;
    }

    // Recompute placement after a monitor or panel-position change.
    refresh() {
        if (!this._isOpen)
            return;

        this._position();
        this.remove_all_transitions();
        this.x = this._targetX();
        this.opacity = 255;
        this._rebuild();
    }

    _position() {
        let monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        let panelHeight = Main.panel.height;
        let isBottomBar = this._panelPosition === 'bottom';
        let bottomMargin = isBottomBar ? MARGIN_BOTTOM_BAR : MARGIN_BOTTOM;
        let availableHeight = monitor.height - panelHeight - MARGIN_TOP - bottomMargin;
        let y = isBottomBar
            ? monitor.y + MARGIN_TOP
            : monitor.y + panelHeight + MARGIN_TOP;

        this.set_size(WORKSPACE_PANE_WIDTH, availableHeight);
        this.y = y;
        this.x = this._targetX();
    }

    _targetX() {
        let monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return 0;
        return monitor.x + monitor.width - WORKSPACE_PANE_WIDTH - MARGIN_RIGHT;
    }

    _stackBelowKeyboard() {
        let keyboardBox = Main.layoutManager.keyboardBox;
        if (!keyboardBox || this.get_parent() !== keyboardBox.get_parent())
            return;

        this.get_parent().set_child_below_sibling(this, keyboardBox);
    }

    _connectRuntimeSignals() {
        let manager = global.workspace_manager;
        this._managerSignals = [
            [manager, manager.connect('notify::n-workspaces', () => this._rebuild())],
            [manager, manager.connect('workspaces-reordered', () => this._rebuild())],
            [manager, manager.connect('active-workspace-changed', () => {
                if (!this._isOpen)
                    return;
                this._updateActiveStates();
                this._closeSoon();
            })],
            [this._settings, this._settings.connect('changed::dynamic-workspaces', () => this._rebuild())],
            [this._backgroundSettings, this._backgroundSettings.connect('changed::picture-uri', () => this._updatePreviewBackgrounds())],
            [this._backgroundSettings, this._backgroundSettings.connect('changed::picture-uri-dark', () => this._updatePreviewBackgrounds())],
            [this._interfaceSettings, this._interfaceSettings.connect('changed::color-scheme', () => this._updatePreviewBackgrounds())],
        ];

        this._captureEventId = global.stage.connect('captured-event', (_actor, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;

            let type = event.type();
            if (type !== Clutter.EventType.BUTTON_PRESS &&
                type !== Clutter.EventType.TOUCH_BEGIN)
                return Clutter.EVENT_PROPAGATE;

            let [x, y] = event.get_coords();
            let clicked = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y);
            if (clicked && this.contains(clicked))
                return Clutter.EVENT_PROPAGATE;

            if (this._ignoreActor && clicked &&
                (this._ignoreActor === clicked || this._ignoreActor.contains(clicked)))
                return Clutter.EVENT_PROPAGATE;

            this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        this._keyPressId = global.stage.connect('key-press-event', (_actor, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;

            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            this.refresh();
        });
    }

    _disconnectRuntimeSignals() {
        for (let [object, id] of this._managerSignals) {
            try {
                object.disconnect(id);
            } catch (e) {
                // Object may already be gone during shutdown.
            }
        }
        this._managerSignals = [];

        if (this._captureEventId) {
            global.stage.disconnect(this._captureEventId);
            this._captureEventId = null;
        }
        if (this._keyPressId) {
            global.stage.disconnect(this._keyPressId);
            this._keyPressId = null;
        }
        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = null;
        }
    }

    _rebuild() {
        if (!this._isOpen)
            return;

        this._destroyCards();

        let manager = global.workspace_manager;
        let count = manager.n_workspaces;
        let active = manager.get_active_workspace_index();
        let dynamic = Meta.prefs_get_dynamic_workspaces();

        for (let index = 0; index < count; index++) {
            let workspace = manager.get_workspace_by_index(index);
            if (!workspace)
                continue;

            let card = this._createWorkspaceCard(workspace, index, active, dynamic, count);
            this._cards.push(card);
            this._listBox.add_child(card.actor);
        }

        if (this._scrollIdleId)
            GLib.source_remove(this._scrollIdleId);
        this._scrollIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._scrollIdleId = null;
            this._scrollToActiveCard();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scrollToActiveCard() {
        if (!this._isOpen)
            return;

        let active = global.workspace_manager.get_active_workspace_index();
        let card = this._cards.find(c => c.index === active);
        if (!card || !card.actor.get_parent())
            return;

        let adjustment = this._scrollView.vadjustment;
        if (!adjustment || adjustment.page_size <= 0)
            return;

        let box = card.actor.get_allocation_box();
        let top = adjustment.value;
        let bottom = top + adjustment.page_size;
        if (box.y1 < top)
            adjustment.value = box.y1;
        else if (box.y2 > bottom)
            adjustment.value = Math.max(0, box.y2 - adjustment.page_size);
    }

    _destroyCards() {
        for (let card of this._cards)
            card.actor.destroy();
        this._cards = [];
    }

    _updateActiveStates() {
        let active = global.workspace_manager.get_active_workspace_index();
        for (let card of this._cards) {
            if (card.index === active)
                card.actor.add_style_class_name('praya-workspace-card-active');
            else
                card.actor.remove_style_class_name('praya-workspace-card-active');
        }
    }

    _wallpaperPath() {
        let dark = this._interfaceSettings.get_string('color-scheme') === 'prefer-dark';
        let uri = (dark && this._backgroundSettings.get_string('picture-uri-dark')) ||
            this._backgroundSettings.get_string('picture-uri') ||
            this._backgroundSettings.get_string('picture-uri-dark');

        if (!uri)
            return null;

        try {
            return Gio.File.new_for_uri(uri).get_path();
        } catch (e) {
            return null;
        }
    }

    _applyPreviewBackground(preview) {
        let path = this._wallpaperPath();
        if (!path) {
            preview.set_style(null);
            return;
        }

        preview.set_style(
            `background-image: url("${escapeCssUrl(path)}"); ` +
            'background-size: cover; background-position: center;');
    }

    _updatePreviewBackgrounds() {
        for (let card of this._cards)
            this._applyPreviewBackground(card.preview);
    }

    _createWorkspaceCard(workspace, index, active, dynamic, count) {
        let card = new St.Button({
            style_class: 'praya-workspace-card',
            x_expand: true,
            can_focus: true,
        });
        card.set_accessible_name(_('Workspace %d').replace('%d', String(index + 1)));
        if (index === active)
            card.add_style_class_name('praya-workspace-card-active');

        let box = new St.BoxLayout({
            style_class: 'praya-workspace-card-box',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        card.set_child(box);

        let preview = this._createPreview(workspace);
        box.add_child(preview);

        let row = new St.BoxLayout({
            style_class: 'praya-workspace-card-row',
            x_expand: true,
        });
        let label = new St.Label({
            style_class: 'praya-workspace-label',
            text: _('Workspace %d').replace('%d', String(index + 1)),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.add_child(label);

        if (canRemoveWorkspace({
            dynamicWorkspaces: dynamic,
            workspaceCount: count,
            index,
        }))
            row.add_child(this._createRemoveButton(workspace));

        box.add_child(row);

        card.connect('clicked', () => this._activateWorkspace(index));
        return {actor: card, index, workspace, preview};
    }

    _createPreview(workspace) {
        let monitorIndex = Main.layoutManager.primaryIndex ?? 0;
        let monitor = Main.layoutManager.primaryMonitor;
        let workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
        if ((!workArea || workArea.width <= 0 || workArea.height <= 0) && monitor) {
            workArea = {
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
            };
        }

        let previewWidth = WORKSPACE_PANE_WIDTH -
            WORKSPACE_PANE_PADDING * 2 -
            (CARD_PADDING + CARD_BORDER) * 2 -
            SCROLLBAR_ALLOWANCE;
        let ratio = workArea && workArea.width > 0 && workArea.height > 0
            ? workArea.width / workArea.height
            : 16 / 9;
        let previewHeight = Math.round(previewWidth / ratio);

        let preview = new St.Widget({
            style_class: 'praya-workspace-preview',
            width: previewWidth,
            height: previewHeight,
            x_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
            layout_manager: new Clutter.BinLayout(),
        });
        this._applyPreviewBackground(preview);

        if (workArea && workArea.width > 0 && workArea.height > 0) {
            let thumbBin = new St.Bin({
                width: previewWidth,
                height: previewHeight,
                clip_to_allocation: true,
            });
            let thumbnail = new WorkspaceThumbnail(workspace, monitorIndex);
            thumbnail.setScale(previewWidth / workArea.width, previewHeight / workArea.height);
            thumbBin.set_child(thumbnail);
            preview.add_child(thumbBin);
        }

        // Transparent hit layer on top of the live clones, so clicks and
        // drags start on the card instead of inside a cloned window.
        let hitLayer = new St.Widget({
            reactive: true,
            x_expand: true,
            y_expand: true,
        });
        preview.add_child(hitLayer);

        return preview;
    }

    _createRemoveButton(workspace) {
        let button = new St.Bin({
            style_class: 'praya-workspace-remove',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 12,
            }),
        });
        button.set_accessible_name(_('Remove Workspace'));
        connectClickHandler(button, () => this._removeWorkspace(workspace));
        return button;
    }

    _activateWorkspace(index) {
        let manager = global.workspace_manager;
        let workspace = manager.get_workspace_by_index(index);
        if (!workspace)
            return;

        if (workspace.active) {
            this._closeSoon();
            return;
        }

        workspace.activate(Clutter.get_current_event_time());
    }

    _closeSoon() {
        if (!this._isOpen || this._closeIdleId)
            return;

        this._closeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._closeIdleId = null;
            this.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeWorkspace(workspace) {
        let manager = global.workspace_manager;
        let count = manager.n_workspaces;
        manager.remove_workspace(workspace, Clutter.get_current_event_time());

        // Fixed layouts are governed by the wm preferences count; keep it in
        // step so Mutter does not recreate the workspace we just removed.
        if (!Meta.prefs_get_dynamic_workspaces()) {
            let preferences = new Gio.Settings({
                schema_id: 'org.gnome.desktop.wm.preferences',
            });
            if (preferences.get_int('num-workspaces') >= count)
                preferences.set_int('num-workspaces', Math.max(1, count - 1));
        }
    }

    _cleanup() {
        this._disconnectRuntimeSignals();
        this._destroyCards();
        if (this._closeIdleId) {
            GLib.source_remove(this._closeIdleId);
            this._closeIdleId = null;
        }
        if (this._scrollIdleId) {
            GLib.source_remove(this._scrollIdleId);
            this._scrollIdleId = null;
        }
        this._settings?.run_dispose();
        this._settings = null;
        this._backgroundSettings?.run_dispose();
        this._backgroundSettings = null;
        this._interfaceSettings?.run_dispose();
        this._interfaceSettings = null;
    }
});
