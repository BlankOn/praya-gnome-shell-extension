/* splitPanel.js
 *
 * A floating panel in two pieces, one on each side of the display's notch,
 * with the round corners of the display. One actor cannot have a background
 * like that, so it is drawn here, behind the panel, which has none then.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { panelEndRadii, splitPanelPieces } from './notch.js';

const FADE_MS = 250;

// The one there is now
let current = null;

/** Inline CSS for a panel whose background of @color is drawn here. */
export function splitPanelCss(color) {
    return `background-color: transparent; -praya-background: ${color};`;
}

/** The colour the panel is seen in, also when it is drawn here. */
export function getPanelColor() {
    const node = Main.panel.get_theme_node();
    const [found, color] = node.lookup_color('-praya-background', false);
    return found ? color : node.get_background_color();
}

// Its width and height would include the margins while it waits for its layout
function getPanelSize() {
    const [width, height] = Main.panel.get_allocation_box().get_size();
    return { width, height };
}

function getEndRadii() {
    const node = Main.panel.get_theme_node();
    // All four are the same
    const radius = node.get_border_radius(St.Corner.BOTTOMLEFT);
    return current ? panelEndRadii({
        bar: { y: node.get_margin(St.Side.TOP), height: getPanelSize().height },
        notch: current.notch,
        radius,
    }) : { upper: radius, lower: radius };
}

/** Radius of the corners at the ends of the panel where menus come out. */
export function getPanelCorner() {
    return getEndRadii().lower;
}

/**
 * The ends of the panel, or of its piece that @x is in, on the stage, with the
 * radius of the corners there where menus come out.
 *
 * @returns {{left: number, right: number, leftCorner: number, rightCorner: number}}
 */
export function getPanelEnds(x) {
    const { width, height } = getPanelSize();
    const [left] = Main.panel.get_transformed_position();
    if (!current) {
        const corner = getPanelCorner();
        return { left, right: left + width, leftCorner: corner, rightCorner: corner };
    }
    const node = Main.panel.get_theme_node();
    const origin = Main.layoutManager.panelBox.x;
    const pieces = splitPanelPieces({
        bar: { x: left - origin, y: node.get_margin(St.Side.TOP), width, height },
        notch: current.notch,
        radius: node.get_border_radius(St.Corner.BOTTOMLEFT),
    });
    const piece = x < origin + pieces[1].x ? pieces[0] : pieces[1];
    return {
        left: origin + piece.x,
        right: origin + piece.x + piece.width,
        leftCorner: piece.radii[3],
        rightCorner: piece.radii[2],
    };
}

export class SplitPanel {
    /**
     * @param {object} notch - from findNotch()
     * @param {St.Widget} startButton - the first one in the panel: its highlight
     *   follows the round end of the panel
     */
    constructor(notch, startButton) {
        this.notch = notch;
        this._startButton = startButton;
        startButton.connectObject('destroy', () => {
            this._startButton = null;
        }, this);
        Main.panel.add_style_class_name('praya-split-panel');
        current = this;
        const { panelBox } = Main.layoutManager;
        this._area = new St.DrawingArea();
        this._area.connect('repaint', () => this._draw());
        this._area.add_constraint(new Clutter.BindConstraint({
            source: panelBox,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        // Hidden under fullscreen windows, and slides in at login
        for (const property of ['visible', 'translation-y'])
            panelBox.bind_property(property, this._area, property, GObject.BindingFlags.SYNC_CREATE);
        panelBox.get_parent().insert_child_below(this._area, panelBox);

        Main.panel.connectObject(
            'style-changed', () => this._queueUpdate(),
            'notify::allocation', () => this._queueUpdate(), this);
        this._queueUpdate();
    }

    destroy() {
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        Main.overview.disconnectObject(this);
        Main.panel.disconnectObject(this);
        Main.panel.remove_style_class_name('praya-split-panel');
        this._startButton?.disconnectObject(this);
        this._startButton?.set_style(null);
        this._area.destroy();
        if (current === this)
            current = null;
    }

    /** @param {boolean} keep - whether it is also there in the overview */
    setKeptInOverview(keep) {
        Main.overview.disconnectObject(this);
        if (!keep) {
            Main.overview.connectObject(
                'showing', () => this._fade(0),
                'hiding', () => this._fade(255), this);
        }
        this._area.remove_all_transitions();
        this._area.opacity = keep || !Main.overview.visible ? 255 : 0;
    }

    _fade(opacity) {
        this._area.ease({
            opacity,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // Everything is looked up here: asking the panel for it while drawing can
    // start another drawing within that one, which crashes the shell
    _queueUpdate() {
        this._laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            const box = Main.panel.get_allocation_box();
            this._color = getPanelColor();
            this._pieces = splitPanelPieces({
                bar: { x: box.x1, y: box.y1, width: box.get_width(), height: box.get_height() },
                notch: this.notch,
                radius: Main.panel.get_theme_node().get_border_radius(St.Corner.BOTTOMLEFT),
            });
            this._area.queue_repaint();
            // The same centre: the highlight is drawn within the button's border,
            // which is as wide as the space around it
            const { scale_factor: scale } = St.ThemeContext.get_for_stage(global.stage);
            const { upper, lower } = getEndRadii();
            const css = [upper, lower, lower, lower].map(r => `${r / scale}px`).join(' ');
            this._startButton?.set_style(`border-radius: ${css};`);
            return false;
        });
    }

    _draw() {
        const cr = this._area.get_context();
        for (const { x, y, width, height, radii: [tl, tr, br, bl] } of this._pieces ?? []) {
            cr.newSubPath();
            cr.arc(x + tl, y + tl, tl, Math.PI, 1.5 * Math.PI);
            cr.arc(x + width - tr, y + tr, tr, 1.5 * Math.PI, 2 * Math.PI);
            cr.arc(x + width - br, y + height - br, br, 0, Math.PI / 2);
            cr.arc(x + bl, y + height - bl, bl, Math.PI / 2, Math.PI);
            cr.closePath();
        }
        if (this._pieces) {
            const { red, green, blue, alpha } = this._color;
            cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
            cr.fill();
        }
        cr.$dispose();
    }
}
