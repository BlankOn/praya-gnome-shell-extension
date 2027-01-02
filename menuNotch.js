/* menuNotch.js
 *
 * Makes the Praya menu grow out of the top bar, as one shape with it. The
 * menu itself (indicator.js) stays what it is: here it only loses its
 * background, and opens and closes along with a shape drawn behind it
 * (notchShape.js), as barMenu.js does for GNOME's menus.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { contentInsets, expansionRect, growsUp } from './agentExpansionLayout.js';
import {
    FLARE, animateClose, animateOpen, contentOpacity, createProgress, drawNotch, panelOverlap,
} from './notchShape.js';
import { getPanelCorner } from './splitPanel.js';

const RADIUS = 22;
// Between the menu at its full height and the edge of the monitor
const MARGIN = 24;

function getScale() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

function panelRect() {
    const [x, y] = Main.panel.get_transformed_position();
    return { x, y, height: Main.panel.height };
}

/**
 * Where the menu goes at its full height.
 *
 * @returns {{x: number, y: number, height: number, up: boolean,
 *   atEdge: boolean, corner: number, right: number}} atEdge when it is against
 *   the left edge of the monitor, corner is that of the floating panel it is in
 *   line with otherwise, right is the room its curve needs on the other side
 */
export function notchGeometry(monitor) {
    const scale = getScale();
    const panel = panelRect();
    const up = growsUp(panel.y, panel.height, monitor);
    // A floating panel has round corners, and is not at the edge
    const corner = getPanelCorner();
    const atEdge = corner === 0 && panel.x <= monitor.x;
    const right = FLARE * scale;
    const x = Math.round(Math.max(monitor.x, panel.x));
    const y = Math.round(up ? monitor.y + MARGIN * scale : panel.y + panel.height);
    const end = up ? panel.y : monitor.y + monitor.height - MARGIN * scale;
    return { x, y, height: Math.round(end - y), up, atEdge, corner, right };
}

export class MenuNotch {
    /**
     * @param {St.Widget} menu - already on the stage
     * @param {St.Widget} button - what it grows out of
     * @param {object} monitor
     * @param {object} geometry - from notchGeometry()
     */
    constructor(menu, button, monitor, geometry) {
        this._menu = menu;
        this._button = button;
        this._monitor = monitor;
        this._geometry = geometry;
        this._scale = getScale();

        this._shape = new St.DrawingArea({ visible: false });
        this._shape.connect('repaint', () => drawNotch(this._shape,
            FLARE * this._scale, RADIUS * this._scale, this._progress.value,
            geometry.up, geometry));
        menu.get_parent().insert_child_below(this._shape, menu);
        this._progress = createProgress(this._shape, () => {
            this._place();
            this._shape.queue_repaint();
        });

        // Its height follows the content, its width the chat with the AI
        menu.connectObject(
            'notify::width', () => this._queuePlace(),
            'notify::height', () => this._queuePlace(), this);
        this._place();
    }

    destroy() {
        this.stop();
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        this._menu.disconnectObject(this);
        this._shape.destroy();
    }

    open() {
        // What is hidden does not animate
        this._shape.show();
        animateOpen(this._progress);
    }

    close(onComplete) {
        animateClose(this._progress, onComplete);
    }

    stop() {
        this._progress.remove_transition('value');
    }

    /** For when something else opens it, as the swipe to the overview. */
    setProgress(value) {
        this.stop();
        this._progress.value = value;
    }

    redraw() {
        this._shape.queue_repaint();
    }

    // Not while the stage is being laid out
    _queuePlace() {
        this._laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._place();
            return false;
        });
    }

    _place() {
        const { value } = this._progress;
        const { x, height: fullHeight, up, atEdge, corner, right } = this._geometry;
        const { width, height } = this._menu;
        // The button is hidden while the overview has no panel
        if (this._button.mapped) {
            const buttonX = this._button.get_transformed_position()[0];
            // It only grows to the right
            this._pill = { x, width: Math.max(1, buttonX + this._button.width - x) };
        }
        this._pill ??= { x, width: 1 };
        // The panel may still be moving when the overview opens
        const panel = panelRect();
        const menuY = Math.round(up ? panel.y - fullHeight : panel.y + panel.height);
        if (this._menu.y !== menuY)
            this._menu.y = menuY;
        const rect = expansionRect({
            pill: this._pill,
            panel,
            monitor: this._monitor,
            full: { x, width: width + right },
            height,
            progress: value,
        });
        this._shape.visible = value > 0 || this._progress.get_transition('value') !== null;
        const curve = atEdge ? Math.min(right, rect.height) : 0;
        const over = panelOverlap({ corner });
        this._shape.set_position(rect.x, rect.y - (up ? curve : over));
        this._shape.set_size(rect.width, rect.height + curve + over);

        // The content comes out from behind the panel, inside the shape
        this._menu.opacity = contentOpacity(value);
        const offset = up ? height - rect.height : rect.height - height;
        // At the bottom it stays next to the panel when it is less tall
        this._menu.translation_y = offset + (up ? fullHeight - height : 0);
        if (value === 1) {
            this._menu.remove_clip();
        } else {
            const inner = Math.max(0, rect.width - right);
            const inset = contentInsets({
                width: inner, height: rect.height, flare: right, radius: RADIUS * this._scale,
                scale: this._scale, progress: value, sides: this._geometry,
            });
            this._menu.set_clip(inset.left, up ? 0 : -offset,
                Math.max(0, inner - inset.left - inset.right), rect.height);
        }
    }
}
