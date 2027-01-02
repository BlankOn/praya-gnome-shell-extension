/* overflow.js
 *
 * Limits how many app indicators the panel shows. The rest is behind an
 * arrow, left of those that are shown. Clicking it expands them to the left,
 * with the arrow moving along so that it stays the leftmost. They collapse
 * again once the user leaves them alone.
 *
 * They stay the same buttons in the panel, so clicking them, scrolling on
 * them and their menus work as always. Hidden is the container of a button,
 * as the button itself is shown and hidden by its app.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { _ } from '../translations.js';
import { BaseStatusIcon } from './indicatorStatusIcon.js';
import { cleanLimit, splitIndicators } from './limit.js';

const SLIDE_MS = 250;
// Collapse when left alone for this long
const IDLE_SECONDS = 5;

// The ids of the indicators in the order they came. Kept while Praya is off,
// as when the screen is locked: they all come back in any order after that,
// and others would be shown each time.
const order = [];
const MAX_ORDER = 200;

function placeOf(button) {
    const id = button.uniqueId;
    if (!order.includes(id)) {
        order.push(id);
        if (order.length > MAX_ORDER)
            order.shift();
    }
    return order.indexOf(id);
}

export class IndicatorOverflow {
    /**
     * @param {number} limit - how many to show, 0 for all
     * @param {Function} onResized - called when they take more or less room
     */
    constructor(limit, onResized) {
        this._limit = cleanLimit(limit);
        this._onResized = onResized;
        this._box = Main.panel._rightBox;
        // The indicators in the order they came
        this._buttons = [];
        this._places = new WeakMap();
        this._rest = [];
        this._expanded = false;

        this._arrow = new St.Button({
            style_class: 'panel-button praya-indicator-arrow',
            y_align: Clutter.ActorAlign.FILL,
            reactive: true, can_focus: true, track_hover: true,
            visible: false,
            child: new St.Icon({ y_align: Clutter.ActorAlign.CENTER }),
        });
        // Act when pressed, as the other buttons in the panel. The gesture is
        // St.Button's own, so only look for it.
        this._arrow.get_action('StButton click gesture')?.set_recognize_on_press?.(true);
        this._arrow.connect('clicked', () => this._setExpanded(!this._expanded));
        this._box.add_child(this._arrow);
        this._updateArrow();

        this._box.connectObject(
            'child-added', () => this._update(),
            'child-removed', () => this._update(), this);
        this._update();
    }

    setLimit(limit) {
        this._limit = cleanLimit(limit);
        this._update();
    }

    destroy() {
        this._box.disconnectObject(this);
        this._stopIdle();
        for (const button of this._buttons) {
            button.disconnectObject(this);
            this._setShown(button, true, false);
        }
        this._arrow.destroy();
    }

    _update() {
        // A container without its button is about to go
        const now = this._box.get_children()
            .map(container => container.get_first_child())
            .filter(child => child instanceof BaseStatusIcon);
        this._buttons = this._buttons.filter(button => now.includes(button));
        for (const button of now) {
            if (this._buttons.includes(button))
                continue;
            this._buttons.push(button);
            this._places.set(button, placeOf(button));
            button.connectObject('notify::visible', () => this._update(), this);
        }

        this._buttons.sort((a, b) => this._places.get(a) - this._places.get(b));

        const { shown, rest } = splitIndicators(
            this._buttons.map(button => ({ button, active: button.visible })), this._limit);
        this._rest = rest.map(item => item.button);
        this._arrow.visible = this._rest.length > 0;
        if (!this._rest.length && this._expanded) {
            this._expanded = false;
            this._stopIdle();
            this._updateArrow();
        }

        const visible = shown.map(item => item.button);
        this._arrange([this._arrow, ...this._rest.map(b => b.container),
            ...visible.map(b => b.container)]);
        for (const button of visible)
            this._setShown(button, true, false);
        for (const button of this._rest)
            this._setShown(button, this._expanded, false);
        this._onResized();
    }

    // Left of the quick settings, in this order
    _arrange(actors) {
        const end = Main.panel.statusArea.quickSettings?.container;
        if (end?.get_parent() !== this._box)
            return;
        let next = end;
        for (const actor of actors.reverse()) {
            if (next.get_previous_sibling() !== actor)
                this._box.set_child_below_sibling(actor, next);
            next = actor;
        }
    }

    _setExpanded(expanded) {
        if (expanded === this._expanded)
            return;
        this._expanded = expanded;
        this._updateArrow();
        if (expanded)
            this._makeRoom();
        for (const button of this._rest)
            this._setShown(button, expanded, true);
        this._stopIdle();
        if (expanded)
            this._startIdle();
    }

    // Once for all of them, before they slide in
    _makeRoom() {
        const hidden = this._rest.map(b => b.container).filter(c => !c.visible);
        hidden.forEach(container => container.show());
        this._onResized();
        hidden.forEach(container => container.hide());
    }

    _updateArrow() {
        this._arrow.child.icon_name = this._expanded ? 'pan-end-symbolic' : 'pan-start-symbolic';
        this._arrow.accessible_name = this._expanded
            ? _('Show fewer app indicators') : _('Show more app indicators');
    }

    _setShown(button, shown, animate) {
        const { container } = button;
        // On its way there already
        if (!animate && container.prayaShown === shown)
            return;
        container.prayaShown = shown;

        const from = container.visible ? container.width : 0;
        container.remove_all_transitions();
        const done = () => {
            container.visible = shown;
            container.width = -1;
            container.opacity = 255;
            container.clip_to_allocation = false;
        };
        if (!animate) {
            done();
            return;
        }
        container.show();
        container.width = -1;
        const [, natural] = container.get_preferred_width(-1);
        container.width = from;
        container.opacity = from ? container.opacity : 0;
        container.clip_to_allocation = true;
        container.ease({
            width: shown ? natural : 0,
            opacity: shown ? 255 : 0,
            duration: SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                done();
                this._onResized();
            },
        });
    }

    // Look at it rather than follow every event: apps replace their menus
    _startIdle() {
        let idle = 0;
        this._idleId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            const inUse = this._arrow.hover || this._arrow.has_key_focus() ||
                this._buttons.some(b => b.hover || b.has_key_focus() || b.menu?.isOpen);
            idle = inUse ? 0 : idle + 1;
            if (idle < IDLE_SECONDS)
                return GLib.SOURCE_CONTINUE;
            this._idleId = 0;
            this._setExpanded(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopIdle() {
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
    }
}
