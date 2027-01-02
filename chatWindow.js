/* chatWindow.js
 *
 * The AI chat on screen: in the notch style one big notch that grows out of the
 * middle of the panel, or that the Praya menu turns into. Otherwise it is a window next to the
 * panel. What is in it is in chatView.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { contentInsets, growsUp } from './agentExpansionLayout.js';
import { ChatView } from './chatView.js';
import { chatRect, morphRect } from './chatWindowLayout.js';
import {
    FLARE, animateClose, animateOpen, contentOpacity, createProgress, drawNotch, panelOverlap,
} from './notchShape.js';
import { getPanelColor, getPanelEnds } from './splitPanel.js';
import { notchClosed, notchOpened } from './openNotches.js';

const RADIUS = 30;
// Between the window and the panel, when it is no notch
const GAP = 8;
const FADE_MS = 200;
// Of the notch when it starts to open
const START_WIDTH = 240;
// It touches the panel nowhere near its ends
const SIDES = { corner: 0, rightCorner: 0, atEdge: false, atRightEdge: false };

export class ChatWindow {
    /**
     * @param {object} o
     * @param {St.Widget} o.button - of the menu: a click on it is not for this
     * @param {ChatSession} o.session
     * @param {ChatbotSettings} o.settings
     * @param {boolean} o.notchStyle
     * @param {?object} o.from - {x, width, height} of the menu it was before
     * @param {Function} o.isKeyboard - whether an actor is the on-screen keyboard
     * @param {Function} o.onEnd - when the user ends the conversation
     */
    constructor({ button, session, settings, notchStyle, from, isKeyboard, onEnd, onNew, history, voice, images, pressesTold }) {
        this._button = button;
        this._isKeyboard = isKeyboard;
        this._notchStyle = notchStyle;
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.isOpen = true;

        const monitor = Main.layoutManager.primaryMonitor;
        const [, panelY] = Main.panel.get_transformed_position();
        const panel = { y: panelY, height: Main.panel.get_allocation_box().get_height() };
        this._up = growsUp(panel.y, panel.height, monitor);
        this._panel = panel;
        this._rect = this._to = chatRect({
            monitor, panel, up: this._up, scale: this._scale,
            gap: notchStyle ? 0 : GAP * this._scale,
        });

        this.actor = new St.Widget({
            style_class: notchStyle ? 'praya-chat-notch' : 'praya-chat-window',
            reactive: true,
            x: this._to.x,
            y: this._to.y,
            width: this._to.width,
            height: this._to.height,
        });
        this._viewOptions = {
            settings, width: this._to.width, height: this._to.height, onClose: onEnd, onNew, history,
            voice,
            images,
            pressesTold,
            onKeyTap: () => this.close(),
        };
        // One at a time: the list of agents closes, and a menu of the panel,
        // which would also keep the keyboard from the chat
        notchOpened(this, () => this.close());
        try {
            Main.panel.menuManager?.activeMenu?.close();
        } catch (e) {
            log(`Praya: could not close a menu for the chat: ${e.message}`);
        }
        this._view = new ChatView({ session, ...this._viewOptions });
        this.actor.add_child(this._view);
        Main.layoutManager.addTopChrome(this.actor);
        const { keyboardBox } = Main.layoutManager;
        if (keyboardBox?.get_parent() === this.actor.get_parent())
            this.actor.get_parent().set_child_below_sibling(this.actor, keyboardBox);

        if (notchStyle)
            this._openNotch(from);
        else
            this._openWindow();

        this._takeKeyboard();
        global.stage.connectObject('captured-event',
            (_stage, event) => this._onEvent(event), this);
        Main.layoutManager.connectObject(
            'system-modal-opened', () => this.close(),
            'monitors-changed', () => this.close({ immediate: true }), this);
        Main.overview.connectObject('showing', () => this.close({ immediate: true }), this);
        this._view.focusInput();
    }

    /** Another conversation in the place of the one shown. */
    setSession(session) {
        if (!this.actor || !this.isOpen)
            return;
        this._view.destroy();
        this._view = new ChatView({ session, ...this._viewOptions });
        this.actor.add_child(this._view);
        this._view.focusInput();
    }

    /** Close it. The conversation goes on. */
    close({ immediate = false } = {}) {
        if (!this.isOpen) {
            if (immediate)
                this._destroy();
            return;
        }
        this.isOpen = false;
        notchClosed(this);
        global.stage.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._releaseKeyboard();
        // Clicks are for what is below it from now on
        Shell.util_set_hidden_from_pick(this.actor, true);

        if (immediate) {
            this._destroy();
        } else if (this._notchStyle) {
            // From where it is now, also when that is halfway
            this._to = this._rect;
            this._from = this._startRect();
            this._morphs = false;
            this._opacity = this.actor.opacity;
            this._progress.remove_transition('value');
            this._progress.value = 1;
            animateClose(this._progress, () => this._destroy());
        } else {
            this.actor.ease({
                opacity: 0,
                duration: FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._destroy(),
            });
        }
    }

    _destroy() {
        if (!this.actor)
            return;
        const { actor } = this;
        this.actor = null;
        this._progress?.remove_transition('value');
        this._progress = null;
        this._shape?.destroy();
        this._filling?.destroy();
        Main.layoutManager.removeChrome(actor);
        actor.destroy();
    }

    _openWindow() {
        this.actor.opacity = 0;
        this.actor.translation_y = (this._up ? 1 : -1) * GAP * this._scale;
        this.actor.ease({
            opacity: 255,
            translation_y: 0,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _openNotch(from) {
        this._from = from ?? this._startRect();
        // The menu keeps its corners while it turns into this
        this._morphs = !!from;
        this._opacity = 255;
        this._shape = new St.DrawingArea();
        this._shape.connect('repaint', () => drawNotch(this._shape,
            FLARE * this._scale, RADIUS * this._scale, this._roundness(), this._up, SIDES));
        this.actor.get_parent().insert_child_below(this._shape, this.actor);
        this._fillGap();
        this._progress = createProgress(this._shape, () => {
            this._place();
            this._shape.queue_repaint();
        });
        this._place();
        animateOpen(this._progress);
    }

    // The two pieces of a split panel have a gap around the notch of the
    // display, which would look like a hole above this.
    _fillGap() {
        const left = getPanelEnds(this._to.x);
        const right = getPanelEnds(this._to.x + this._to.width);
        const color = getPanelColor();
        if (left.right >= right.left)
            return;
        // Over the round corners next to it, unless it would show twice there
        const over = color.alpha === 255
            ? Math.max(left.rightCorner, right.leftCorner, RADIUS * this._scale) : 0;
        this._filling = new St.Widget({
            style: `background-color: rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255});`,
            x: left.right - over,
            y: this._panel.y,
            width: right.left - left.right + 2 * over,
            height: this._panel.height,
        });
        // Below what is in the panel
        const { panelBox } = Main.layoutManager;
        panelBox.get_parent().insert_child_below(this._filling, panelBox);
    }

    _roundness() {
        return this._morphs ? 1 : this._progress?.value ?? 1;
    }

    // It grows out of the middle of the panel, and goes back there
    _startRect() {
        const width = Math.min(START_WIDTH * this._scale, this._to.width);
        return { x: Math.round(this._to.x + (this._to.width - width) / 2), width, height: 0 };
    }

    _place() {
        const value = this._progress?.value ?? 0;
        const flare = FLARE * this._scale;
        const rect = this._rect = morphRect(this._from, this._to, value, this._up);
        const over = panelOverlap(SIDES);
        this._shape.set_position(rect.x - flare, rect.y - (this._up ? 0 : over));
        this._shape.set_size(rect.width + 2 * flare, rect.height + over);
        if (this._filling)
            this._filling.opacity = Math.round(255 * value);

        // What is in it stays where it is, and the shape uncovers it
        this.actor.opacity = Math.round(contentOpacity(value) * this._opacity / 255);
        if (value === 1 && this.isOpen) {
            this.actor.remove_clip();
            return;
        }
        const inset = contentInsets({
            width: rect.width, height: rect.height, flare, radius: RADIUS * this._scale,
            scale: this._scale, progress: this._roundness(), sides: SIDES,
        });
        this.actor.set_clip(rect.x + inset.left - this.actor.x, rect.y - this.actor.y,
            Math.max(0, rect.width - inset.left - inset.right), rect.height);
    }

    redraw() {
        this._shape?.queue_repaint();
    }

    // ------------------------------------------------------------------
    // Input
    // ------------------------------------------------------------------
    // As the menu does: see _takeKeyboard() in indicator.js
    _takeKeyboard() {
        if (global.display.is_grabbed())
            return;
        try {
            this._grab = Main.pushModal(global.stage, { actionMode: Shell.ActionMode.NORMAL });
        } catch (e) {
            log(`Praya: could not take keyboard grab: ${e.message}`);
        }
    }

    /** The key of the chat went down. @closes: whether a tap of it closes. */
    keyPressed(closes) {
        this._view?.keyPressed(closes);
    }

    /** Whether the Super key was held just now, as for talking, not tapped. */
    wasKeyHeld() {
        return this._view?.wasKeyHeld() ?? false;
    }

    _releaseKeyboard() {
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
    }

    _onEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            // First what it is listening to
            if (!this._view?.cancelVoice())
                this.close();
            return Clutter.EVENT_STOP;
        }
        if (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
        // The button closes it by itself
        if (this.actor.contains(actor) || this._button.contains(actor) || this._isKeyboard(actor))
            return Clutter.EVENT_PROPAGATE;
        this.close();
        return Clutter.EVENT_STOP;
    }
}
