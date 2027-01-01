/* agentExpansion.js
 *
 * The top bar growing into the list of coding agents, like the notch of a
 * MacBook: one shape with the panel, in its colour, without a gap or arrow.
 *
 * It opens in two ways. peek() only shows it, for while the pointer is there.
 * open() makes it a menu to GNOME, so that a PopupMenuManager gives it the input grab,
 * Escape, arrow keys and closing by a click elsewhere. GNOME's own PopupMenu
 * cannot be used: it draws a bubble.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { expansionRect, growsUp } from './agentExpansionLayout.js';

const OPEN_MS = 420;
const CLOSE_MS = 240;
// Fast out of the pill, then just past the full size and back
const OPEN_CURVE = [[0.22, 1.3], [0.36, 1.02]];
// In logical pixels
const WIDTH = 440;
const FLARE = 12;
const RADIUS = 22;
// The rest scrolls
const MAX_MONITOR_SHARE = 0.6;

export class AgentExpansion extends PopupMenu.PopupMenuBase {
    /** @param {St.Widget} sourceActor - the pill it grows out of */
    constructor(sourceActor) {
        super(sourceActor, 'praya-agent-list');
        this.pinned = false;

        this.actor = new St.Widget({
            style_class: 'praya-agent-expansion',
            reactive: true,
            track_hover: true,
            visible: false,
            clip_to_allocation: true,
        });
        // How PopupMenuManager of GNOME 50 finds the menu
        this.actor._delegate = this;

        this._shape = new St.DrawingArea();
        this._shape.connect('repaint', () => this._draw());
        this.actor.add_child(this._shape);

        this._scroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            child: this.box,
        });
        // Keeps the list inside the sides of the shape while that is narrower
        this._clip = new St.Widget({ clip_to_allocation: true });
        this._clip.add_child(this._scroll);
        this.actor.add_child(this._clip);

        this._progress = new St.Adjustment({
            actor: this.actor, lower: 0, upper: 1.2, value: 0,
        });
        this._progress.connect('notify::value', () => this._place());

        global.focus_manager.add_group(this.actor);
        Main.uiGroup.add_child(this.actor);

        sourceActor.connectObject('notify::mapped', () => {
            if (!sourceActor.mapped)
                this.close();
        }, this);
        Main.layoutManager.connectObject(
            'system-modal-opened', () => this.close(),
            'monitors-changed', () => this.close(), this);
    }

    // GNOME 50 and 51 pass different arguments to open() and close(). Only
    // whether to animate matters here.
    open() {
        if (this.pinned || (!this.isOpen && !this.peek()))
            return false;

        this.pinned = true;
        this.emit('open-state-changed', true);
        this.actor.grab_key_focus();
        return true;
    }

    /** Show it without taking the keyboard. */
    peek() {
        if (this.isOpen || this.isEmpty() || !this.sourceActor.mapped)
            return false;

        this.isOpen = true;
        Main.uiGroup.set_child_above_sibling(this.actor, null);
        this.actor.show();
        this.relayout();
        this.emit('shown-changed', true);
        this._progress.remove_transition('value');
        this._progress.ease(1, {
            duration: OPEN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });
        // There is no transition when animations are turned off
        this._progress.get_transition('value')?.set_cubic_bezier_progress(
            ...OPEN_CURVE.map(([x, y]) => new Graphene.Point({ x, y })));
        return true;
    }

    close(params) {
        if (!this.isOpen)
            return false;

        this.isOpen = false;
        if (this._activeMenuItem)
            this._activeMenuItem.active = false;
        this.emit('shown-changed', false);
        if (this.pinned) {
            this.pinned = false;
            this.emit('open-state-changed', false);
        }

        this._progress.remove_transition('value');
        if (params === 0 || params?.animate === false) {
            this._progress.value = 0;
            this.actor.hide();
            return true;
        }
        this._progress.ease(0, {
            duration: CLOSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this.isOpen)
                    this.actor.hide();
            },
        });
        return true;
    }

    destroy() {
        this.close({ animate: false });
        this._progress.remove_transition('value');
        this.sourceActor.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        super.destroy();
    }

    /** Call when the content changed: work out the full size again. */
    relayout() {
        if (!this.actor.visible)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._flare = FLARE * scale;
        this._radius = RADIUS * scale;
        this._width = Math.min((WIDTH + 2 * FLARE) * scale, monitor.width);
        const inner = this._width - 2 * this._flare;
        const [, natural] = this.box.get_preferred_height(inner);
        this._height = Math.min(Math.ceil(natural),
            Math.round(monitor.height * MAX_MONITOR_SHARE));
        this._scroll.set_size(inner, this._height);
        this._place();
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!this.actor.visible || !this._width || !monitor)
            return;
        // The pill is gone when the last agent is: shrink to where it was
        if (this.sourceActor.mapped) {
            this._pill = {
                x: this.sourceActor.get_transformed_position()[0],
                width: this.sourceActor.get_transformed_size()[0],
            };
        }
        const [, panelY] = Main.panel.get_transformed_position();
        const rect = expansionRect({
            pill: this._pill,
            panel: { y: panelY, height: Main.panel.height },
            monitor,
            width: this._width,
            height: this._height,
            progress: this._progress.value,
        });
        this.actor.set_position(rect.x, rect.y);
        this.actor.set_size(rect.width, rect.height);
        this._shape.set_size(rect.width, rect.height);
        const inner = Math.max(0, rect.width - 2 * this._flare);
        this._clip.set_position(this._flare, 0);
        this._clip.set_size(inner, rect.height);
        // The list stays at its full size, and comes out from behind the panel
        this._scroll.set_position(
            Math.round((inner - this._scroll.width) / 2),
            rect.up ? 0 : rect.height - this._height);
        // and shows once there is room for it
        const shown = (this._progress.value - 0.3) / 0.7;
        this._scroll.opacity = Math.round(255 * Math.max(0, Math.min(1, shown)));
    }

    // The sides curve outwards into the panel, and the far corners are round
    _draw() {
        const cr = this._shape.get_context();
        const [width, height] = this._shape.get_surface_size();
        const flare = Math.min(this._flare, height / 2);
        const radius = Math.min(this._radius, height - flare);
        const [, panelY] = Main.panel.get_transformed_position();
        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor && growsUp(panelY, Main.panel.height, monitor)) {
            cr.translate(0, height);
            cr.scale(1, -1);
        }

        cr.moveTo(0, 0);
        cr.arc(0, flare, flare, -Math.PI / 2, 0);
        cr.lineTo(flare, height - radius);
        cr.arcNegative(flare + radius, height - radius, radius, Math.PI, Math.PI / 2);
        cr.lineTo(width - flare - radius, height);
        cr.arcNegative(width - flare - radius, height - radius, radius, Math.PI / 2, 0);
        cr.lineTo(width - flare, flare);
        cr.arc(width, flare, flare, Math.PI, 1.5 * Math.PI);
        cr.closePath();

        // The panel may be see-through by the user's choice (20% at least), or
        // fully so in GNOME's overview, where text would be unreadable
        const color = Main.panel.get_theme_node().get_background_color();
        if (color.alpha < 50)
            cr.setSourceRGBA(0, 0, 0, 1);
        else
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        cr.fill();
        cr.$dispose();
    }
}
