/* barMenu.js
 *
 * Makes the menus in GNOME's panel (quick settings, the calendar, those of
 * app indicators and other extensions) grow out of the top bar instead of
 * popping up below it.
 *
 * The menu stays GNOME's own. Only its BoxPointer, which places, draws and
 * animates it, is changed: it touches the panel, has no background, and
 * opens and closes along with a shape drawn behind it (notchShape.js).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { expansionRect, joinPanelEnds, withFlares } from './agentExpansionLayout.js';
import {
    FLARE, animateClose, animateOpen, contentOpacity, createProgress, drawNotch, panelOverlap,
} from './notchShape.js';
import { getPanelEnds } from './splitPanel.js';

// At most; less when the menu's own corners are less round
const RADIUS = 30;

/** All menus in the panel, also those that are added later. */
export class BarMenus {
    /** @param {string[]} skip - roles in the panel's status area to leave alone */
    constructor(skip) {
        this._skip = skip;
        this._menus = new Map();
        for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox])
            box.connectObject('child-added', () => this._update(), this);
        this._update();
    }

    destroy() {
        for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox])
            box.disconnectObject(this);
        for (const [button, barMenu] of this._menus) {
            button.disconnectObject(this);
            barMenu?.destroy();
        }
        this._menus.clear();
    }

    _update() {
        for (const [role, button] of Object.entries(Main.panel.statusArea)) {
            if (!button || this._skip.includes(role) || this._menus.has(button))
                continue;
            button.connectObject(
                'menu-set', () => this._setUp(button),
                'destroy', () => {
                    this._menus.get(button)?.forget();
                    this._menus.delete(button);
                }, this);
            this._setUp(button);
        }
    }

    _setUp(button) {
        // The menu it had before is destroyed already
        this._menus.get(button)?.forget();
        // Some have no menu, or one of their own making
        this._menus.set(button, button.menu?._boxPointer && button.menu.box
            ? new BarMenu(button) : null);
    }
}

class BarMenu {
    /** @param {PanelMenu.Button} button - with the menu to change */
    constructor(button) {
        this._button = button;
        this._menu = button.menu;
        this._pointer = button.menu._boxPointer;
        // From joinPanelEnds()
        this._sides = { corner: 0, rightCorner: 0 };

        this._shape = new St.DrawingArea({ visible: false });
        this._shape.connect('repaint', () => drawNotch(this._shape,
            FLARE * this._scale, this._radius, this._up,
            this._sides));
        Main.uiGroup.add_child(this._shape);
        this._progress = createProgress(this._shape, () => this._place());

        this._menu.close({ animate: false });
        button.add_style_class_name('praya-bar-button');
        this._pointer.add_style_class_name('praya-bar-menu-pointer');
        this._menu.box.add_style_class_name('praya-bar-menu');
        this._override();

        // The content may grow or shrink while it is open
        this._pointer.connectObject('notify::allocation', () => this._queuePlace(), this);
    }

    /** The menu is gone: drop only what is ours. */
    forget() {
        this._progress.remove_transition('value');
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        this._shape.destroy();
    }

    /** Give the menu back to GNOME as it was. */
    destroy() {
        this._menu.close({ animate: false });
        this._pointer.disconnectObject(this);
        this._button.remove_style_class_name('praya-bar-button');
        for (const name of ['open', 'close', '_reposition'])
            delete this._pointer[name];
        this._pointer.remove_style_class_name('praya-bar-menu-pointer');
        this._menu.box.remove_style_class_name('praya-bar-menu');
        this.forget();
    }

    // On this one BoxPointer only. Its own functions still do the showing and
    // hiding, without their animation.
    _override() {
        const pointer = this._pointer;
        const { open, close, _reposition } = Object.getPrototypeOf(pointer);
        const { NONE, FULL } = BoxPointer.PopupAnimation;
        // GNOME 50 passes on what open() and close() were called with
        const isInstant = animate => animate !== undefined && !(animate & FULL);

        pointer.open = (animate, onComplete) => {
            open.call(pointer, NONE, onComplete);
            Shell.util_set_hidden_from_pick(pointer, false);
            pointer.opacity = 0;
            this._shape.show();
            if (isInstant(animate)) {
                this._progress.remove_transition('value');
                this._progress.value = 1;
            } else {
                animateOpen(this._progress);
            }
            this._queuePlace();
        };

        pointer.close = (animate, onComplete) => {
            if (!pointer.visible)
                return;
            const done = () => {
                this._shape.hide();
                close.call(pointer, NONE, onComplete);
                pointer.remove_clip();
            };
            if (isInstant(animate)) {
                this._progress.remove_transition('value');
                this._progress.value = 0;
                done();
                return;
            }
            // Clicks are for what is below it from now on
            Shell.util_set_hidden_from_pick(pointer, true);
            animateClose(this._progress, done);
        };

        pointer._reposition = box => {
            _reposition.call(pointer, box);
            const panel = this._panelRect();
            const monitor = Main.layoutManager.primaryMonitor;
            if (!monitor)
                return;
            const flare = FLARE * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const width = box.get_width();
            const x = Math.max(monitor.x + flare,
                Math.min(box.x1, monitor.x + monitor.width - flare - width));
            const button = this._buttonRect();
            this._sides = joinPanelEnds({
                x, width, flare, ends: getPanelEnds(button.x + button.width / 2),
            });
            const up = pointer.arrowSide === St.Side.BOTTOM;
            box.set_origin(Math.round(this._sides.x),
                up ? panel.y - box.get_height() : panel.y + panel.height);
        };
    }

    _panelRect() {
        const [, y] = Main.panel.get_transformed_position();
        return { y, height: Main.panel.height };
    }

    _buttonRect() {
        return { x: this._button.get_transformed_position()[0], width: this._button.width };
    }

    // Not while the stage is being laid out
    _queuePlace() {
        if (this._laterId || !this._shape.visible)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._place();
            return false;
        });
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        const pointer = this._pointer;
        if (!this._shape.visible || !monitor)
            return;
        // Not laid out yet when it has just been opened. Without animations
        // nothing else would call this again.
        if (!pointer.has_allocation()) {
            this._queuePlace();
            return;
        }
        // Opening a menu raises it, but not the shape that belongs to it
        if (this._shape.get_next_sibling() !== this._menu.actor)
            Main.uiGroup.set_child_below_sibling(this._shape, this._menu.actor);

        const { value } = this._progress;
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._radius = Math.min(RADIUS * this._scale,
            this._menu.box.get_theme_node().get_border_radius(St.Corner.BOTTOMLEFT));
        const flare = FLARE * this._scale;
        const box = pointer.get_allocation_box();
        const [width, height] = box.get_size();
        const { corner, rightCorner } = this._sides;
        const rect = expansionRect({
            pill: this._buttonRect(),
            panel: this._panelRect(),
            monitor,
            full: withFlares({ x: box.x1, width, flare, corner, rightCorner }),
            height,
            progress: value,
        });
        if (this._up !== rect.up) {
            this._up = rect.up;
            this._shape.queue_repaint();
        }
        const over = panelOverlap(this._sides);
        this._shape.set_position(rect.x, rect.y - (rect.up ? 0 : over));
        this._shape.set_size(rect.width, rect.height + over);

        // The content comes out from behind the panel, inside the shape
        pointer.opacity = contentOpacity(value);
        const offset = rect.up ? height - rect.height : rect.height - height;
        pointer.translation_y = offset;
        if (value === 1) {
            pointer.remove_clip();
        } else {
            const left = corner ? 0 : flare;
            const right = rightCorner ? 0 : flare;
            pointer.set_clip(rect.x + left - box.x1, rect.up ? 0 : -offset,
                Math.max(0, rect.width - left - right), rect.height);
        }
    }
}
