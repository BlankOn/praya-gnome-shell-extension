/* agentExpansion.js
 *
 * The top bar growing into the list of AI agents, like the notch of a
 * MacBook: one shape with the panel, in its colour, without a gap or arrow.
 *
 * It opens in two ways. peek() only shows it, for while the pointer is there.
 * open() makes it a menu to GNOME, so that a PopupMenuManager gives it the input grab,
 * Escape, arrow keys and closing by a click elsewhere. GNOME's own PopupMenu
 * cannot be used: it draws a bubble.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { expansionRect, growsUp, joinPanelEnds, withFlares } from './agentExpansionLayout.js';
import {
    FLARE, animateClose, animateOpen, contentOpacity, createProgress, drawNotch, panelOverlap,
} from './notchShape.js';
import { getPanelEnds } from './splitPanel.js';

// In logical pixels
const WIDTH = 440;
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
        });
        // How PopupMenuManager of GNOME 50 finds the menu
        this.actor._delegate = this;

        // Also over the corner of the panel that it fills
        this._shape = new St.DrawingArea();
        this._sides = { corner: 0, rightCorner: 0 };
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

        this._progress = createProgress(this.actor, () => this._place());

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
        animateOpen(this._progress);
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
        animateClose(this._progress, () => {
            if (!this.isOpen)
                this.actor.hide();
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
        // Centred on the pill, or in line with a round end of the panel
        const flare = this._flare;
        const centre = this._pill.x + this._pill.width / 2;
        const width = this._width - 2 * flare;
        const x = Math.round(Math.max(monitor.x + flare,
            Math.min(centre - width / 2, monitor.x + monitor.width - flare - width)));
        this._sides = joinPanelEnds({ x, width, flare, ends: getPanelEnds(centre) });
        const { corner, rightCorner } = this._sides;
        const rect = expansionRect({
            pill: this._pill,
            panel: { y: panelY, height: Main.panel.height },
            monitor,
            full: withFlares({ x: Math.round(this._sides.x), width, flare, corner, rightCorner }),
            height: this._height,
            progress: this._progress.value,
        });
        this.actor.set_position(rect.x, rect.y);
        this.actor.set_size(rect.width, rect.height);
        const over = panelOverlap(this._sides);
        this._shape.set_position(0, rect.up ? 0 : -over);
        this._shape.set_size(rect.width, rect.height + over);
        const left = corner ? 0 : flare;
        const inner = Math.max(0, rect.width - left - (rightCorner ? 0 : flare));
        this._clip.set_position(left, 0);
        this._clip.set_size(inner, rect.height);
        // The list stays at its full size, and comes out from behind the panel
        this._scroll.set_position(
            Math.round((inner - this._scroll.width) / 2),
            rect.up ? 0 : rect.height - this._height);
        this._scroll.opacity = contentOpacity(this._progress.value);
    }

    _draw() {
        const [, panelY] = Main.panel.get_transformed_position();
        const monitor = Main.layoutManager.primaryMonitor;
        drawNotch(this._shape, this._flare, this._radius,
            !!monitor && growsUp(panelY, Main.panel.height, monitor), this._sides);
    }
}
