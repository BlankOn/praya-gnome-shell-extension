/* dragReorder.js
 *
 * Rearrange items in a scroll view by dragging them. The others move aside
 * while an item is held over their place.
 *
 * With the mouse a drag starts when the pointer moves. On a touchscreen that
 * scrolls the view, so there the item has to be held for a moment first.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { placeWhileDragging, slotAt } from './favouriteOrder.js';
import { cancelTouchScroll, dragThreshold } from './touch-helper.js';

const HOLD_MS = 400;
const MOVE_ASIDE_MS = 150;
const DRAG_SCALE = 1.08;
const DRAG_OPACITY = 230;

// Scroll while the pointer is this close to the edge of the view
const EDGE = 32;
const EDGE_SCROLL_MS = 16;
const EDGE_SCROLL_STEP = 6;

export class DragReorder {
    /**
     * @param {Object} params
     * @param {St.ScrollView} params.scrollView - The view the items are in
     * @param {Function} params.onActivate - (item): clicked, not dragged
     * @param {Function} params.onMove - (from, to): put the items in the new
     *   order; the item at @from is dropped at @to
     */
    constructor({ scrollView, onActivate, onMove }) {
        this._scrollView = scrollView;
        this._onActivate = onActivate;
        this._onMove = onMove;
        this._items = [];
        this._pressed = null;
        this._drag = null;
        scrollView.connect('destroy', () => {
            this._scrollView = null;
            this._stop();
        });
    }

    get isDragging() {
        return this._drag !== null;
    }

    // In the order they are in on the screen
    setItems(items) {
        this._items = [...items];
    }

    // Before other handlers for clicks, which are left the other buttons and
    // the taps
    addItem(item) {
        this._items.push(item);
        item.connect('button-press-event', (_item, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._press(item, event, null);
            return Clutter.EVENT_STOP;
        });
        item.connect('touch-event', (_item, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                this._press(item, event, event.get_event_sequence().get_slot());
            return Clutter.EVENT_PROPAGATE;
        });
        item.connect('destroy', () => {
            if (this._pressed?.item === item || this._drag?.item === item)
                this._stop();
        });
    }

    // @finger is null for the mouse
    _press(item, event, finger) {
        if (this._pressed || this._drag)
            return;

        let [x, y] = event.get_coords();
        this._pressed = { item, x, y, finger, isTouch: finger !== null };
        // The stage, as the pointer does not stay on the item
        this._captureId = global.stage.connect('captured-event',
            (_stage, captured) => this._onEvent(captured));
        if (this._pressed.isTouch) {
            this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
                this._holdId = 0;
                cancelTouchScroll(this._scrollView);
                this._start();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _onEvent(event) {
        let { MOTION, BUTTON_PRESS, BUTTON_RELEASE, SCROLL,
            TOUCH_BEGIN, TOUCH_UPDATE, TOUCH_END, TOUCH_CANCEL } = Clutter.EventType;
        let type = event.type();
        let { isTouch, finger } = this._pressed;

        // Nothing else may happen to the menu while an item is held
        if (this._drag && [BUTTON_PRESS, SCROLL, TOUCH_BEGIN].includes(type))
            return Clutter.EVENT_STOP;

        if (isTouch) {
            if (![TOUCH_UPDATE, TOUCH_END, TOUCH_CANCEL].includes(type) ||
                event.get_event_sequence().get_slot() !== finger)
                return Clutter.EVENT_PROPAGATE;
        } else if (type !== MOTION &&
                   !(type === BUTTON_RELEASE && event.get_button() === 1)) {
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === MOTION || type === TOUCH_UPDATE) {
            let [x, y] = event.get_coords();
            if (!this._drag) {
                let moved = Math.max(
                    Math.abs(x - this._pressed.x), Math.abs(y - this._pressed.y));
                if (moved <= dragThreshold())
                    return Clutter.EVENT_PROPAGATE;
                if (isTouch) {
                    // Scrolling
                    this._release();
                    return Clutter.EVENT_PROPAGATE;
                }
                this._start();
            }
            this._moveTo(x, y);
            return Clutter.EVENT_STOP;
        }

        if (this._drag) {
            this._drop(type !== TOUCH_CANCEL);
            return Clutter.EVENT_STOP;
        }

        let { item } = this._pressed;
        this._release();
        // Taps are for the other handler
        if (isTouch)
            return Clutter.EVENT_PROPAGATE;
        this._onActivate(item);
        return Clutter.EVENT_STOP;
    }

    _start() {
        let { item, x, y } = this._pressed;
        let slots = this._items.map(actor => {
            let [slotX, slotY] = actor.get_transformed_position();
            return { x: slotX, y: slotY, width: actor.width, height: actor.height };
        });
        let from = this._items.indexOf(item);
        let slot = slots[from];

        // A copy, as the scroll view cuts off what sticks out
        let actor = new Clutter.Clone({
            source: item,
            x: slot.x,
            y: slot.y,
            // Its own size would be the smallest the item can have
            width: slot.width,
            height: slot.height,
            opacity: DRAG_OPACITY,
        });
        actor.set_pivot_point(0.5, 0.5);
        Shell.util_set_hidden_from_pick(actor, true);
        Main.uiGroup.add_child(actor);
        actor.ease({
            scale_x: DRAG_SCALE,
            scale_y: DRAG_SCALE,
            duration: MOVE_ASIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        item.opacity = 0;

        this._drag = {
            item, actor, slots, from, to: from, x, y,
            offsetX: slot.x - x,
            offsetY: slot.y - y,
            // The slots move along when the view scrolls
            scrolled: this._scrollView.vadjustment.value,
        };
    }

    get _scrollOffset() {
        return this._scrollView.vadjustment.value - this._drag.scrolled;
    }

    _moveTo(x, y) {
        let drag = this._drag;
        drag.x = x;
        drag.y = y;
        drag.actor.set_position(x + drag.offsetX, y + drag.offsetY);
        this._updateTarget();
        this._updateEdgeScroll();
    }

    _updateTarget() {
        let { actor, slots, from, to: oldTarget } = this._drag;
        // Held over the edge, it is for the last slot that can be seen
        let [, top] = this._scrollView.get_transformed_position();
        let y = Math.max(top, Math.min(
            actor.y + actor.height / 2, top + this._scrollView.height));
        let to = slotAt(slots, actor.x + actor.width / 2, y + this._scrollOffset);
        // Back to its own place when it is held away from the others
        this._drag.to = to < 0 ? from : to;
        if (this._drag.to !== oldTarget)
            this._moveAside();
    }

    _moveAside() {
        let { slots, from, to } = this._drag;
        this._items.forEach((item, i) => {
            if (i === from)
                return;
            let slot = slots[placeWhileDragging(i, from, to)];
            item.ease({
                translation_x: slot.x - slots[i].x,
                translation_y: slot.y - slots[i].y,
                duration: MOVE_ASIDE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
    }

    _updateEdgeScroll() {
        if (this._edgeId || !this._edgeStep())
            return;

        this._edgeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EDGE_SCROLL_MS, () => {
            let { vadjustment } = this._scrollView;
            let before = vadjustment.value;
            vadjustment.value += this._edgeStep();
            if (vadjustment.value === before) {
                this._edgeId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._updateTarget();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // How far to scroll now, but no further than the first and the last item
    _edgeStep() {
        let { y, slots } = this._drag;
        let [, top] = this._scrollView.get_transformed_position();
        let bottom = top + this._scrollView.height;
        let first = slots[0].y - this._scrollOffset;
        let last = slots.at(-1);
        let end = last.y + last.height - this._scrollOffset;
        if (y < top + EDGE && first < top)
            return -Math.min(EDGE_SCROLL_STEP, Math.ceil(top - first));
        if (y > bottom - EDGE && end > bottom)
            return Math.min(EDGE_SCROLL_STEP, Math.ceil(end - bottom));
        return 0;
    }

    _drop(accepted) {
        this._release();
        let drag = this._drag;
        if (!accepted && drag.to !== drag.from) {
            drag.to = drag.from;
            this._moveAside();
        }
        let slot = drag.slots[drag.to];
        drag.actor.ease({
            x: slot.x,
            y: slot.y - this._scrollOffset,
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: MOVE_ASIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._stop();
                if (drag.to !== drag.from)
                    this._onMove(drag.from, drag.to);
            },
        });
    }

    // The button or the finger is up
    _release() {
        this._pressed = null;
        if (this._captureId)
            global.stage.disconnect(this._captureId);
        this._captureId = 0;
        for (let id of [this._holdId, this._edgeId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._holdId = 0;
        this._edgeId = 0;
    }

    // Everything as it was before
    _stop() {
        this._release();
        let drag = this._drag;
        this._drag = null;
        if (!drag)
            return;
        drag.actor.remove_all_transitions();
        drag.actor.destroy();
        // The whole view may be going away
        if (!this._scrollView)
            return;
        drag.item.opacity = 255;
        for (let item of this._items) {
            item.remove_transition('translation-x');
            item.remove_transition('translation-y');
            item.set_translation(0, 0, 0);
        }
    }
}
