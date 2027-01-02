/* taskbar.js
 *
 * Taskbar component for Praya extension
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { BarMenu } from './barMenu.js';
import { connectClickHandler, enableTouchScroll } from './touch-helper.js';
import { hiddenWindows } from './monitorRows.js';
import { fitAroundNotch, mirrorNotch, placeAtNotch, splitAtNotch } from './notch.js';
import { _ } from './translations.js';

// Applications with more windows than this are collapsed into a single
// grouped taskbar button
const GROUP_THRESHOLD = 2;

// Tooltip
const TOOLTIP_DELAY = 400;
const TOOLTIP_GAP = 4;

// Pixels scrolled per mouse wheel click
const SCROLL_STEP = 60;

// Breathing room left between the taskbar and the other panel items
const WIDTH_SLACK = 24;

// The taskbar never shrinks below this, even on a crowded panel
const MIN_WIDTH = 120;

// Titles are shortened to fit more buttons before the notch, but a button
// stays at least this wide: its icon and the start of the title
const MIN_BUTTON_WIDTH = 80;

// How far an arrow button scrolls, as a fraction of the visible width
const ARROW_SCROLL_FRACTION = 0.8;

// Duration of the arrow button's scroll animation
const ARROW_SCROLL_DURATION = 200;

export const PrayaTaskbar = GObject.registerClass(
class PrayaTaskbar extends St.BoxLayout {
    // With @original, this is a copy of that taskbar for the windows of
    // @workspace. It is only to look at, and does not follow any changes.
    _init({ original = null, workspace = null } = {}) {
        super._init({
            style_class: 'praya-taskbar',
            reactive: true,
            track_hover: true,
            x_expand: false,
        });

        this._original = original;
        this._workspace = workspace;
        // How far the row of each workspace was scrolled
        this._scrolls = original?._scrolls ?? new WeakMap();
        this._focusedButton = null;
        this._settling = false;

        // With a notch in the display, the buttons are still one row that
        // scrolls, but the part of it past the notch is moved over it.
        this._notch = original?._notch ?? null;
        this._notchStart = original?._notchStart ?? null;
        this._notchLaterId = 0;
        // The start button before the taskbar can change its width
        this.connect('notify::allocation', () => this._queueNotchUpdate());

        // Scroll arrows, shown only when there is something to scroll to
        this._leftArrow = this._createArrow('pan-start-symbolic', -1);
        this.add_child(this._leftArrow);

        // Scrollable so a long list of windows never grows over the calendar
        // and quick settings on the right side of the panel. The buttons that
        // run past either edge fade out (-st-hfade-offset in the stylesheet).
        this._scrollView = new St.ScrollView({
            style_class: 'praya-taskbar-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            reactive: true,
            track_hover: true,
            x_expand: true,
            clip_to_allocation: true,
        });
        enableTouchScroll(this._scrollView, { horizontal: true });
        this.add_child(this._scrollView);

        this._rightArrow = this._createArrow('pan-end-symbolic', 1);
        this.add_child(this._rightArrow);

        this._box = new St.BoxLayout({
            style_class: 'praya-taskbar-box',
            reactive: true,
            track_hover: true,
            x_expand: true,
        });
        this._scrollView.set_child(this._box);

        // Makes the row longer by the notch, at its end. Holds the second
        // piece of the button that is scrolled halfway across the notch.
        this._notchGap = new St.Widget({ visible: false });
        this._box.add_child(this._notchGap);
        this._splitButton = null;
        this._splitClone = this._createSplitClone();
        this._notchGap.add_child(this._splitClone);

        this._maxWidth = -1;
        this._scrollLaterId = 0;

        // Keep the arrows in sync with the scroll position
        let adjustment = this._getHAdjustment();
        this._adjustmentSignals = [];
        if (adjustment) {
            for (let signal of ['changed', 'notify::value']) {
                this._adjustmentSignals.push({
                    object: adjustment,
                    id: adjustment.connect(signal, () => this._updateArrows()),
                });
            }
        }

        this._windowTracker = Shell.WindowTracker.get_default();
        this._appSystem = Shell.AppSystem.get_default();
        this._hoverActivate = !original && this._loadHoverActivate();

        // Track window signals
        this._windowSignals = [];
        this._workspaceSignals = [];
        this._titleSignals = [];
        this._clickCooldowns = new Map();

        // Taskbar Tooltip
        this._tooltip = null;
        this._tooltipTimeoutId = 0;
        this._tooltipButton = null;

        // Right-click context menu
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._contextMenu = null;
        this._notchStyle = false;
        this._updatePending = false;

        if (original) {
            this._maxWidth = original._maxWidth;
            this.style = original.style;
            return;
        }

        // Connect to window events
        this._windowAddedId = global.display.connect('window-created', () => {
            this._updateTaskbar();
        });

        this._windowRemovedId = global.window_manager.connect('destroy', () => {
            this._updateTaskbar();
        });

        this._minimizeId = global.window_manager.connect('minimize', () => {
            this._updateTaskbar();
        });

        this._unminimizeId = global.window_manager.connect('unminimize', () => {
            this._updateTaskbar();
        });

        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            this._updateTaskbar();
        });

        // Connect to workspace switch
        this._workspaceSwitchId = global.workspace_manager.connect('active-workspace-changed', () => {
            this._updateTaskbar();
        });

        // Recompute the available width when the panel or its contents change
        this._panelSignals = [];
        this._panelSignals.push({
            object: Main.panel,
            id: Main.panel.connect('notify::width', () => this._updateMaxWidth()),
        });
        for (let box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox]) {
            if (!box) {
                continue;
            }
            this._panelSignals.push({
                object: box,
                id: box.connect('child-added', () => this._updateMaxWidth()),
            });
            this._panelSignals.push({
                object: box,
                id: box.connect('child-removed', () => this._updateMaxWidth()),
            });
        }
        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            this._updateMaxWidth();
        });

        // Mouse wheel scrolls the taskbar horizontally
        this._scrollView.connect('scroll-event', (actor, event) => this._onScroll(event));

        // Safety net: never leave a tooltip behind when the pointer leaves
        this.connect('leave-event', () => {
            this._hideTooltip();
            return Clutter.EVENT_PROPAGATE;
        });

        // Initial update with delay to ensure windows are loaded
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._updateTaskbar();
            return GLib.SOURCE_REMOVE;
        });
    }

    _getHAdjustment() {
        let view = this._scrollView;
        if (view.get_hadjustment) {
            return view.get_hadjustment();
        }
        return view.hscroll ? view.hscroll.adjustment : null;
    }

    _createArrow(iconName, direction) {
        let arrow = new St.Button({
            style_class: 'praya-taskbar-arrow',
            child: new St.Icon({
                icon_name: iconName,
                icon_size: 12,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        arrow.connect('clicked', () => this._scrollBy(direction));
        return arrow;
    }

    // Scroll one screenful in the given direction (-1 left, 1 right)
    _scrollBy(direction) {
        let adjustment = this._getHAdjustment();
        if (!adjustment || adjustment.page_size <= 0) {
            return;
        }

        let max = Math.max(0, adjustment.upper - adjustment.page_size);
        let step = adjustment.page_size * ARROW_SCROLL_FRACTION;
        let target = Math.min(max, Math.max(0, adjustment.value + direction * step));
        adjustment.ease(target, {
            duration: ARROW_SCROLL_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // An arrow is shown only while there is hidden content on that side
    _updateArrows() {
        let adjustment = this._getHAdjustment();
        if (!adjustment || this._settling) {
            return;
        }

        let max = Math.max(0, adjustment.upper - adjustment.page_size);
        this._leftArrow.visible = adjustment.value > 1;
        this._rightArrow.visible = adjustment.value < max - 1;
        this._queueNotchUpdate();
    }

    _onScroll(event) {
        let adjustment = this._getHAdjustment();
        if (!adjustment) {
            return Clutter.EVENT_PROPAGATE;
        }

        let delta = 0;
        switch (event.get_scroll_direction()) {
            case Clutter.ScrollDirection.UP:
            case Clutter.ScrollDirection.LEFT:
                delta = -SCROLL_STEP;
                break;
            case Clutter.ScrollDirection.DOWN:
            case Clutter.ScrollDirection.RIGHT:
                delta = SCROLL_STEP;
                break;
            case Clutter.ScrollDirection.SMOOTH: {
                let [dx, dy] = event.get_scroll_delta();
                delta = (dx + dy) * SCROLL_STEP;
                break;
            }
        }

        if (delta === 0) {
            return Clutter.EVENT_PROPAGATE;
        }

        let max = Math.max(0, adjustment.upper - adjustment.page_size);
        adjustment.value = Math.min(max, Math.max(0, adjustment.value + delta));
        this._hideTooltip();
        return Clutter.EVENT_STOP;
    }

    // For panel items that change size by themselves
    updateMaxWidth() {
        this._updateMaxWidth();
    }

    // Cap the taskbar width at the space the other panel items leave free, so
    // that the buttons scroll instead of overlapping them
    _updateMaxWidth() {
        let panel = Main.panel;
        if (!panel || this._original) {
            return;
        }

        let panelWidth = panel.get_width();
        if (panelWidth <= 0) {
            let monitor = Main.layoutManager.primaryMonitor;
            panelWidth = monitor ? monitor.width : 0;
        }
        if (panelWidth <= 0) {
            return;
        }

        let used = 0;
        for (let box of [panel._leftBox, panel._centerBox, panel._rightBox]) {
            // The center box may have been removed from the panel
            if (!box || !box.get_parent()) {
                continue;
            }
            for (let child of box.get_children()) {
                if (child === this || !child.visible) {
                    continue;
                }
                used += child.get_preferred_width(-1)[1];
            }
        }

        let available = Math.max(MIN_WIDTH, panelWidth - used - WIDTH_SLACK);
        if (Math.abs(available - this._maxWidth) < 1) {
            return;
        }
        this._maxWidth = available;
        this.style = `max-width: ${Math.round(available)}px;`;
        this._queueNotchUpdate();
    }

    // Keep the buttons clear of @notch, as returned by findNotch(), or null.
    setNotch(notch) {
        this._notch = notch;
        this._updateMaxWidth();
        this._updateNotch();
    }

    // Children cannot be moved while they are being laid out
    _queueNotchUpdate() {
        if (!this._notch || this._notchLaterId) {
            return;
        }
        this._notchLaterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._notchLaterId = 0;
                this._updateNotch();
                return GLib.SOURCE_REMOVE;
            });
    }

    _removeNotchLater() {
        if (!this._notchLaterId) {
            return;
        }
        global.compositor.get_laters().remove(this._notchLaterId);
        this._notchLaterId = 0;
    }

    _getButtons() {
        return this._box.get_children().filter(child => child !== this._notchGap);
    }

    // Set the width of the buttons and move those past the notch over it
    _updateNotch() {
        let buttons = this._getButtons();
        let place = this._getNotchPlace();
        let split = place && splitAtNotch(place.start, place.notch);
        this._notchGap.visible = !!split;
        if (!split) {
            this._setSplitButton(null);
            for (let button of buttons) {
                this._setButtonWidth(button, -1);
                button.translation_x = 0;
                button.remove_clip();
            }
            return;
        }

        let { scaleFactor } = St.ThemeContext.get_for_stage(global.stage);
        let spacing = this._box.get_theme_node().get_length('spacing');
        // Measured once, as a button with a set width only reports that
        for (let button of buttons) {
            button._widthRange ??= button.get_preferred_width(-1).map(Math.ceil);
        }
        let { widths, count, pad } = fitAroundNotch({
            full: buttons.map(button => button._widthRange[1]),
            min: buttons.map(button => button._widthRange[0]),
            spacing,
            before: split.before,
            after: place.start + this._maxWidth - place.notch.right - 1,
            readable: MIN_BUTTON_WIDTH * scaleFactor,
        });
        let gapWidth = Math.max(0, split.gap + pad - spacing);
        this._notchGap.width = gapWidth;

        // The left arrow moves the visible part of the row when it appears
        let viewStart = place.start;
        if (this._leftArrow.visible) {
            viewStart += this._leftArrow.get_preferred_width(-1)[1] +
                this.get_theme_node().get_length('spacing');
        }
        let view = splitAtNotch(viewStart, place.notch) ?? { before: 0, gap: 0 };
        let scroll = Math.trunc(this._getHAdjustment()?.value ?? 0);
        let gapX = widths.reduce((sum, width) => sum + width + spacing, 0);

        let splitButton = null;
        let x = 0;
        buttons.forEach((button, i) => {
            let width = widths[i];
            let padding = i < count ? 0 : pad;
            let { main, rest } = placeAtNotch(x + padding - scroll, width, view);

            this._setButtonWidth(button, width);
            button.translation_x = place.rtl ? -(padding + main.shift) : padding + main.shift;
            if (rest) {
                splitButton = button;
                this._setSplitButton(button);
                this._showPiece(button, width, main, place.rtl);
                this._showPiece(this._splitClone, width, rest, place.rtl);
                // The clone is laid out at the left edge of the gap
                let offset = x + padding + rest.shift - gapX;
                this._splitClone.translation_x = place.rtl
                    ? gapWidth - width - offset : offset;
            } else {
                button.remove_clip();
            }
            x += width + spacing;
        });
        if (!splitButton) {
            this._setSplitButton(null);
        }
    }

    // -1 gives the button its own width back
    _setButtonWidth(button, width) {
        if (width !== (button._setWidth ?? -1)) {
            button._setWidth = width;
            button.set_width(width);
        }
    }

    _showPiece(actor, width, { from, to }, rtl) {
        actor.set_clip(rtl ? width - to : from, 0, to - from, Main.panel.height);
    }

    _createSplitClone() {
        let clone = new Clutter.Clone({ reactive: true, visible: false });
        this._splitConstraint = new Clutter.BindConstraint({
            coordinate: Clutter.BindCoordinate.ALL,
        });
        clone.add_constraint(this._splitConstraint);

        // It acts like the button it is a piece of
        clone.connect('enter-event', () => {
            this._splitButton?.set_hover(true);
            return Clutter.EVENT_PROPAGATE;
        });
        clone.connect('leave-event', () => {
            this._splitButton?.set_hover(false);
            return Clutter.EVENT_PROPAGATE;
        });
        connectClickHandler(clone, () => this._splitButton?._onClick(), {
            onMiddleClick: () => this._splitButton?._onMiddleClick?.(),
            onRightClick: () => this._splitButton?._onRightClick?.(),
        });
        return clone;
    }

    // The button to show a second piece of, or null
    _setSplitButton(button) {
        if (button === this._splitButton) {
            return;
        }
        let previous = this._splitButton;
        this._splitButton = button;
        // Not the button itself, as the clone would be clipped like it
        let content = button?.get_first_child() ?? null;
        this._splitConstraint.source = content;
        this._splitClone.source = content;
        this._splitClone.visible = !!button;
        previous?.sync_hover();
    }

    _connectButtonClick(button, onClick, options) {
        button._onClick = onClick;
        button._onMiddleClick = options.onMiddleClick;
        button._onRightClick = options.onRightClick;
        connectClickHandler(button, onClick, options);
    }

    // Where the first button goes, from the edge of the monitor that the
    // panel starts at. It is unknown until the taskbar has been laid out, and
    // again while a rebuild waits for the next layout. The buttons do not
    // move it, so keep the last known value: treating the notch as absent
    // would draw one frame with the buttons across it.
    _getNotchStart(monitor, theme, rtl) {
        // A copy may be somewhere else, but is made for the same place
        if (!this._original && this.has_allocation()) {
            let [x] = this.get_transformed_position();
            x -= monitor.x;
            this._notchStart = rtl
                ? monitor.width - (x + this.width - theme.get_padding(St.Side.RIGHT))
                : x + theme.get_padding(St.Side.LEFT);
        }
        return this._notchStart;
    }

    // The start of the row and the notch, both from the edge of the monitor
    // that the panel starts at. Null when there is no notch to avoid.
    _getNotchPlace() {
        let monitor = Main.layoutManager.primaryMonitor;
        if (!this._notch || !monitor) {
            return null;
        }

        let rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        let start = this._getNotchStart(monitor, this.get_theme_node(), rtl);
        if (start === null) {
            return null;
        }
        let notch = rtl ? mirrorNotch(this._notch, monitor.width) : this._notch;
        return { start, notch, rtl };
    }

    // Keep the focused window's button within the visible part of the taskbar.
    // Runs after the buttons have been laid out, so their allocation is known.
    _scrollToButton(button) {
        this._removeScrollLater();

        // Taskbar rebuilds destroy buttons while this later may still be
        // pending; touching a disposed St.Widget throws Gjs-CRITICAL.
        let buttonDisposed = false;
        button.connect('destroy', () => { buttonDisposed = true; });

        let laters = global.compositor.get_laters();
        this._scrollLaterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._scrollLaterId = 0;

            if (!buttonDisposed) {
                this._revealButton(button);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _revealButton(button) {
        let adjustment = this._getHAdjustment();
        if (!adjustment || adjustment.page_size <= 0) {
            return;
        }

        let box = button.get_allocation_box();
        let max = Math.max(0, adjustment.upper - adjustment.page_size);
        let { x1, x2 } = box;
        if (this._box.get_text_direction() === Clutter.TextDirection.RTL) {
            [x1, x2] = [adjustment.upper - x2, adjustment.upper - x1];
        }
        // The notch hides a part of the row
        let hidden = this._notchGap.visible ? this._notchGap.width : 0;
        let page = Math.max(0, adjustment.page_size - hidden);
        if (x1 < adjustment.value) {
            adjustment.value = Math.max(0, x1);
        } else if (x2 > adjustment.value + page) {
            adjustment.value = Math.min(max, x2 - page);
        }
        this._updateNotch();
    }

    // The room there is for the taskbar in the panel
    get maxWidth() {
        return this._maxWidth;
    }

    // A copy with the windows of @workspace, for TaskbarSlide. It has its
    // buttons after settle(), which it needs to be on the stage for.
    createRow(workspace) {
        return new PrayaTaskbar({ original: this, workspace });
    }

    /** Show the windows of the workspace that is the current one, now. */
    refresh() {
        this._updateTaskbar();
    }

    prepareSlide() {
        this._hideTooltip();
        this._rememberScroll();
    }

    _rememberScroll() {
        let adjustment = this._getHAdjustment();
        if (this._workspace && adjustment) {
            // The arrow takes room from the row, so that it is scrolled enough
            // to need the arrow only while that is there
            this._scrolls.set(this._workspace, {
                value: adjustment.value,
                arrow: this._leftArrow.visible,
            });
        }
    }

    // Lay the buttons out and scroll to where this workspace was left, now
    // instead of in the next frames. A copy and the taskbar itself end up the
    // same, so that one can take the place of the other.
    settle() {
        let adjustment = this._getHAdjustment();
        if (!this._workspace || !adjustment || !this.get_stage()) {
            return;
        }
        if (this._original) {
            this._updateTaskbar();
        }
        let { value, arrow } = this._scrolls.get(this._workspace) ?? { value: 0, arrow: false };
        // Asking for an allocation makes it up to date
        let layout = () => this._scrollView.get_allocation_box();

        // The arrow would go away again before the row has been scrolled
        this._settling = true;
        this._leftArrow.visible = arrow;
        layout();
        adjustment.value = value;
        this._settling = false;

        // The arrows take room when they appear, and depend on the scrolling
        this._updateArrows();
        layout();
        if (this._focusedButton) {
            this._revealButton(this._focusedButton);
            this._updateArrows();
            layout();
        }
        this._updateNotch();
    }

    _removeScrollLater() {
        if (!this._scrollLaterId) {
            return;
        }
        global.compositor.get_laters().remove(this._scrollLaterId);
        this._scrollLaterId = 0;
    }

    _scheduleTooltip(button, text) {
        this._removeTooltipTimeout();

        this._tooltipTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY, () => {
                this._tooltipTimeoutId = 0;
                this._showTooltip(button, text);
                return GLib.SOURCE_REMOVE;
            });
    }

    _removeTooltipTimeout() {
        if (!this._tooltipTimeoutId) return;

        GLib.source_remove(this._tooltipTimeoutId);
        this._tooltipTimeoutId = 0;
    }

    _hideTooltip() {
        this._removeTooltipTimeout();
        this._tooltipButton = null;
        if (this._tooltip) this._tooltip.hide();
    }

    // The taskbar is rebuilt when a hover-activated window gains focus, which
    // destroys the button the tooltip was scheduled for. In that case fall
    // back to whichever taskbar button is under the pointer now.
    _findButtonUnderPointer() {
        let [x, y] = global.get_pointer();
        let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);

        while (actor && actor !== this) {
            if (actor.style_class === 'praya-taskbar-button')
                return actor;
            actor = actor.get_parent();
        }
        return null;
    }

    _showTooltip(button, text) {
        if (!button.get_stage())
            button = this._findButtonUnderPointer();
        if (!button)
            return;

        this._tooltipButton = button;

        if (!this._tooltip) {
            this._tooltip = new St.Label({
                style_class: 'praya-taskbar-tooltip',
                reactive: false,
                track_hover: false,
            });

            Main.uiGroup.add_child(this._tooltip);
        }

        this._tooltip.text = text;
        this._tooltip.show();

        let [x, y] = button.get_transformed_position();
        let [, buttonWidth] = button.get_transformed_size();
        let [, buttonHeight] = button.get_transformed_size();
        let [, tooltipWidth] = this._tooltip.get_preferred_width(-1);
        let [, tooltipHeight] = this._tooltip.get_preferred_height(tooltipWidth);

        let monitor = Main.layoutManager.primaryMonitor;

        let tooltipX = Math.round(x + (buttonWidth - tooltipWidth) / 2);
        tooltipX = Math.max(monitor.x + 4,
            Math.min(tooltipX, monitor.x + monitor.width - tooltipWidth - 4)
        );

        // Panel orientation vs tooltip position
        let isPanelOnTop = y < monitor.y + monitor.height / 2;

        let tooltipY = isPanelOnTop ? Math.round(y + buttonHeight + TOOLTIP_GAP)
                              : Math.round(y - tooltipHeight - TOOLTIP_GAP);

        this._tooltip.set_position(tooltipX, tooltipY);
    }

    _updateTaskbar() {
        // Rebuilding would destroy the context menu's source button,
        // so defer until the menu closes
        if (this._contextMenu) {
            this._updatePending = true;
            return;
        }

        // Disconnect existing title signals
        for (let sig of this._titleSignals) {
            sig.window.disconnect(sig.id);
        }
        this._titleSignals = [];

        // A hover-activated window rebuilds the taskbar right after the
        // tooltip is scheduled. Keep it alive in that case; the tooltip
        // re-attaches to the new button under the pointer.
        if (!this._hoverActivate)
            this._hideTooltip();

        // Remove all existing children
        this._focusedButton = null;
        this._setSplitButton(null);
        this._getButtons().forEach(button => button.destroy());

        let switched = false;
        if (!this._original) {
            let workspace = global.workspace_manager.get_active_workspace();
            if (workspace !== this._workspace) {
                this._rememberScroll();
                this._workspace = workspace;
                switched = true;
            }
        }

        let windows = this._getWindowsOn(this._workspace);

        let focusedWindow = this._original
            ? this._getWindowToFocus(this._workspace) : global.display.focus_window;

        let focusedButton = null;

        for (let group of this._groupWindows(windows)) {
            if (group.windows.length > GROUP_THRESHOLD) {
                let button = this._createGroupButton(
                    group.app, group.windows, focusedWindow);
                this._box.insert_child_below(button, this._notchGap);
                if (group.windows.includes(focusedWindow)) {
                    focusedButton = button;
                }
            } else {
                for (let window of group.windows) {
                    let button = this._createWindowButton(
                        window, group.app, window === focusedWindow);
                    this._box.insert_child_below(button, this._notchGap);
                    if (window === focusedWindow) {
                        focusedButton = button;
                    }
                }
            }

            // Connect to title changes
            for (let window of this._original ? [] : group.windows) {
                let titleId = window.connect('notify::title', () => {
                    this._updateTaskbar();
                });
                this._titleSignals.push({ window: window, id: titleId });
            }
        }

        this._updateMaxWidth();
        this._updateNotch();
        this._updateArrows();

        this._focusedButton = focusedButton;
        if (switched) {
            this.settle();
        }
        if (focusedButton && !this._original) {
            this._scrollToButton(focusedButton);
        }
    }

    // Group windows by their application, preserving the order in which each
    // application's first window appears. Windows without an application are
    // kept as single-window groups.
    _groupWindows(windows) {
        let groups = new Map();

        for (let window of windows) {
            let app = this._windowTracker.get_window_app(window);
            let id = app ? app.get_id() : null;
            if (!id) {
                // Keyed by the window itself so it never merges with others
                groups.set(window, { app: app, windows: [window] });
                continue;
            }
            let group = groups.get(id);
            if (!group) {
                group = { app: app, windows: [] };
                groups.set(id, group);
            }
            group.windows.push(window);
        }

        return [...groups.values()];
    }

    _getWindowsOn(workspace) {
        return global.get_window_actors()
            .map(a => a.meta_window)
            .filter(w => {
                return w.located_on_workspace(workspace) &&
                       !w.is_skip_taskbar() &&
                       !hiddenWindows.has(w) &&
                       w.get_window_type() === Meta.WindowType.NORMAL;
            })
            .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
    }

    // The window that has the focus when @workspace is the current one: the
    // last used one
    _getWindowToFocus(workspace) {
        return global.display.get_tab_list(Meta.TabList.NORMAL, workspace)
            .find(w => !w.minimized && !hiddenWindows.has(w)) ?? null;
    }

    // Windows in taskbar order: grouped by application, so that the order
    // matches the buttons shown in the panel
    getWindows() {
        let windows = this._getWindowsOn(
            global.workspace_manager.get_active_workspace());

        let ordered = [];
        for (let group of this._groupWindows(windows)) {
            ordered.push(...group.windows);
        }
        return ordered;
    }

    _createWindowButton(window, app, isFocused) {
        // Outer container - black background, no margin, handles clicks
        let button = new St.BoxLayout({
            style_class: 'praya-taskbar-button',
            reactive: true,
            track_hover: true,
        });

        // Inner visual component - 4px border radius
        let innerBox = new St.BoxLayout({
            style_class: 'praya-taskbar-button-inner',
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });

        if (isFocused) {
            innerBox.add_style_class_name('praya-taskbar-button-inner-focused');
        }

        if (window.minimized) {
            button.add_style_class_name('praya-taskbar-button-minimized');
        }

        // App icon
        let icon;
        if (app) {
            icon = app.create_icon_texture(20);
        } else {
            icon = new St.Icon({
                icon_name: 'application-x-executable-symbolic',
                icon_size: 20,
            });
        }
        icon.style_class = 'praya-taskbar-icon';
        innerBox.add_child(icon);

        // Window title - show for all windows
        let fullTitle = window.get_title() || (app ? app.get_name() : _('Window'));

        // Truncate long titles
        let displayTitle = fullTitle;
        if (displayTitle.length > 20) {
            displayTitle = displayTitle.substring(0, 18) + '...';
        }
        let label = new St.Label({
            text: displayTitle,
            style_class: 'praya-taskbar-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        innerBox.add_child(label);

        button.add_child(innerBox);

        // Hover handler - activate window on hover (if enabled)
        button.connect('notify::hover', (actor) => {
            if (this._hoverActivate && actor.hover &&
                !this._hoverSuppressed &&
                window !== global.display.focus_window) {
                if (window.minimized) {
                    // Block clicks for 1 second after hover-unminimizing
                    let existing = this._clickCooldowns.get(window);
                    if (existing) {
                        GLib.source_remove(existing);
                    }
                    let timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                        this._clickCooldowns.delete(window);
                        return GLib.SOURCE_REMOVE;
                    });
                    this._clickCooldowns.set(window, timeoutId);
                    window.unminimize();
                }
                this._activateWithFade(window);
            }

            if (!actor.hover) {
                this._hoverSuppressed = false;
            }
        });

        // Hover tooltip - shows the full window title, which the button label
        // truncates to fit in the panel
        button.connect('notify::hover', (actor) => {
            if (actor.hover) {
                let text = app
                    ? app.get_name() === fullTitle 
                        ? app.get_name() 
                        : `${app.get_name()} - ${fullTitle}`
                    : fullTitle;

                this._tooltipButton = button;
                this._scheduleTooltip(button, text);
            } else if (this._tooltipButton === button) {
                this._hideTooltip();
            }
        });

        // Click/touch handler
        this._connectButtonClick(button, () => {
            this._hideTooltip();

            // Ignore clicks during cooldown after hover-unminimize
            if (this._clickCooldowns.has(window)) {
                return;
            }
            if (this._hoverActivate) {
                // Hover activate is on - click toggles minimize/restore
                if (window.minimized) {
                    window.unminimize();
                    this._activateWithFade(window);
                } else if (window === global.display.focus_window) {
                    window.minimize();
                }
                this._hoverSuppressed = true;
            } else {
                // Left click - focus or unminimize
                if (window.minimized) {
                    window.unminimize();
                    this._activateWithFade(window);
                } else if (window === global.display.focus_window) {
                    window.minimize();
                } else {
                    this._activateWithFade(window);
                }
            }
        }, {
            onMiddleClick: () => {
                window.delete(global.get_current_time());
            },
            onRightClick: () => {
                this._showContextMenu(button, window);
            },
        });

        return button;
    }

    _createGroupButton(app, windows, focusedWindow) {
        let button = new St.BoxLayout({
            style_class: 'praya-taskbar-button',
            reactive: true,
            track_hover: true,
        });

        let innerBox = new St.BoxLayout({
            style_class: 'praya-taskbar-button-inner',
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });

        if (windows.includes(focusedWindow)) {
            innerBox.add_style_class_name('praya-taskbar-button-inner-focused');
        }

        if (windows.every(w => w.minimized)) {
            button.add_style_class_name('praya-taskbar-button-minimized');
        }

        let icon;
        if (app) {
            icon = app.create_icon_texture(20);
        } else {
            icon = new St.Icon({
                icon_name: 'application-x-executable-symbolic',
                icon_size: 20,
            });
        }
        icon.style_class = 'praya-taskbar-icon';
        innerBox.add_child(icon);

        let appName = app ? app.get_name() : _('Window');
        let displayName = appName;
        if (displayName.length > 20) {
            displayName = displayName.substring(0, 18) + '...';
        }
        let label = new St.Label({
            text: displayName,
            style_class: 'praya-taskbar-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        innerBox.add_child(label);

        innerBox.add_child(new St.Label({
            text: `${windows.length}`,
            style_class: 'praya-taskbar-count',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        button.add_child(innerBox);

        // Both left and right click open the window list
        this._connectButtonClick(button, () => {
            this._hideTooltip();
            this._showGroupMenu(button, app, windows);
        }, {
            onRightClick: () => {
                this._hideTooltip();
                this._showGroupMenu(button, app, windows);
            },
        });

        button.connect('notify::hover', (actor) => {
            if (actor.hover) {
                this._tooltipButton = button;
                this._scheduleTooltip(button,
                    `${appName} (${windows.length})`);
            } else if (this._tooltipButton === button) {
                this._hideTooltip();
            }
        });

        return button;
    }

    _showGroupMenu(button, app, windows) {
        // Clicking the button while its menu is open closes it
        if (this._contextMenu && this._contextMenu.sourceActor === button) {
            this._destroyContextMenu();
            return;
        }

        let menu = this._createMenu(button);
        let focusedWindow = global.display.focus_window;

        for (let window of windows) {
            let title = window.get_title() || (app ? app.get_name() : 'Window');
            if (title.length > 40) {
                title = title.substring(0, 38) + '...';
            }
            let item = menu.addAction(title, (event) => {
                if (window.minimized) {
                    window.unminimize();
                }
                window.activate(event ? event.get_time() : global.get_current_time());
            });
            if (window === focusedWindow) {
                item.setOrnament(PopupMenu.Ornament.DOT);
            }
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        menu.addAction(_('Minimize All'), () => {
            for (let window of windows) {
                if (!window.minimized && window.can_minimize()) {
                    window.minimize();
                }
            }
        });

        menu.addAction(_('Close All'), (event) => {
            let time = event ? event.get_time() : global.get_current_time();
            for (let window of windows) {
                window.delete(time);
            }
        });

        menu.open();
    }

    // Create a popup menu anchored on a taskbar button, replacing any menu
    // that is currently open
    _createMenu(button) {
        this._hideTooltip();
        this._destroyContextMenu();

        let menu = new PopupMenu.PopupMenu(button, 0.5, St.Side.TOP);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._menuManager.addMenu(menu);
        this._contextMenu = menu;
        if (this._notchStyle) {
            let barMenu = new BarMenu(button, menu);
            menu.connect('destroy', () => barMenu.forget());
        }

        // In the notch style it shrinks back into the panel first
        let closed = this._notchStyle ? 'menu-closed' : 'open-state-changed';
        menu.connect(closed, (m, isOpen) => {
            if (!isOpen) {
                // Destroy after the activated item's callback has run
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    if (this._contextMenu === menu) {
                        this._destroyContextMenu();
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        });

        return menu;
    }

    _showContextMenu(button, window) {
        let menu = this._createMenu(button);

        let item;

        if (!window.minimized) {
            item = menu.addAction(_('Minimize'), () => {
                window.minimize();
            });
            if (!window.can_minimize()) {
                item.setSensitive(false);
            }
        }

        if (!window.is_maximized()) {
            item = menu.addAction(_('Maximize'), (event) => {
                if (window.minimized) {
                    window.unminimize();
                }
                window.maximize();
                window.activate(event.get_time());
            });
            if (!window.can_maximize()) {
                item.setSensitive(false);
            }
        }

        item = menu.addAction(_('Close'), (event) => {
            window.delete(event.get_time());
        });
        if (!window.can_close()) {
            item.setSensitive(false);
        }

        menu.addAction(_('Force Close'), () => {
            window.kill();
        });

        item = menu.addAction(_('Move'), (event) => {
            if (window.minimized) {
                window.unminimize();
            }
            window.activate(event.get_time());

            let backend = global.stage.get_context().get_backend();
            let sprite = backend.get_sprite(global.stage, event) ||
                backend.get_pointer_sprite(global.stage);
            window.begin_grab_op(
                Meta.GrabOp.KEYBOARD_MOVING,
                sprite,
                event.get_time(),
                null);
        });
        if (!window.allows_move()) {
            item.setSensitive(false);
        }

        menu.open();
    }

    // "Next Gen Praya Preview": the menus grow out of the panel
    setNotchStyle(enabled) {
        if (this._notchStyle === enabled) {
            return;
        }
        this._destroyContextMenu();
        this._notchStyle = enabled;
    }

    _destroyContextMenu() {
        if (!this._contextMenu) {
            return;
        }
        let menu = this._contextMenu;
        this._contextMenu = null;
        this._menuManager.removeMenu(menu);
        menu.destroy();

        if (this._updatePending) {
            this._updatePending = false;
            this._updateTaskbar();
        }
    }

    _activateWithFade(window) {
        window.activate(global.get_current_time());
        let actor = window.get_compositor_private();
        if (actor) {
            actor.set_opacity(128);
            actor.ease({
                opacity: 255,
                duration: 500,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _loadHoverActivate() {
        try {
            let configPath = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'praya', 'services.json']);
            let configFile = Gio.File.new_for_path(configPath);
            if (configFile.query_exists(null)) {
                let [success, contents] = configFile.load_contents(null);
                if (success) {
                    let config = JSON.parse(new TextDecoder('utf-8').decode(contents));
                    return config.taskbarHoverActivate || false;
                }
            }
        } catch (e) {
            log(`Praya: Error loading taskbar config: ${e.message}`);
        }
        return false;
    }

    setHoverActivate(enabled) {
        this._hoverActivate = enabled;
    }

    destroy() {
        this._updatePending = false;
        this._destroyContextMenu();

        this._removeTooltipTimeout();
        if (this._tooltip) {
            this._tooltip.destroy();
            this._tooltip = null;
        }

        this._removeScrollLater();
        this._notch = null;
        this._removeNotchLater();

        for (let sig of this._panelSignals || []) {
            sig.object.disconnect(sig.id);
        }
        this._panelSignals = [];

        for (let sig of this._adjustmentSignals || []) {
            sig.object.disconnect(sig.id);
        }
        this._adjustmentSignals = [];

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = null;
        }

        // Disconnect title signals
        for (let sig of this._titleSignals) {
            sig.window.disconnect(sig.id);
        }
        this._titleSignals = [];

        if (this._windowAddedId) {
            global.display.disconnect(this._windowAddedId);
            this._windowAddedId = null;
        }
        if (this._windowRemovedId) {
            global.window_manager.disconnect(this._windowRemovedId);
            this._windowRemovedId = null;
        }
        if (this._minimizeId) {
            global.window_manager.disconnect(this._minimizeId);
            this._minimizeId = null;
        }
        if (this._unminimizeId) {
            global.window_manager.disconnect(this._unminimizeId);
            this._unminimizeId = null;
        }
        if (this._focusWindowId) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = null;
        }
        if (this._workspaceSwitchId) {
            global.workspace_manager.disconnect(this._workspaceSwitchId);
            this._workspaceSwitchId = null;
        }
        for (let timeoutId of this._clickCooldowns.values()) {
            GLib.source_remove(timeoutId);
        }
        this._clickCooldowns.clear();
        super.destroy();
    }
});
