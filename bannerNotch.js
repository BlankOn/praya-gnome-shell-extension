/* bannerNotch.js
 *
 * The banner of a notification as one shape with the top bar, like the other
 * menus of the notch style (notchShape.js), with a bell at its top.
 *
 * GNOME shows and hides the banner itself. This only draws the shape behind
 * it, following where GNOME puts it. It relies on private parts of GNOME's
 * message tray (`_bannerBin`, `_banner`): check those for each GNOME version.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { growsUp } from './agentExpansionLayout.js';
import { bannerNotchRect } from './bannerNotchLayout.js';
import { FLARE, drawNotch, panelOverlap } from './notchShape.js';
import { notchClosed, notchOpened } from './openNotches.js';
import { getPanelColor, getPanelEnds } from './splitPanel.js';

const RADIUS = 24;
const STYLE = 'praya-notch-banner';
const SIDES = { corner: 0, rightCorner: 0, atEdge: false, atRightEdge: false };

export class BannerNotch {
    constructor() {
        this._tray = Main.messageTray;
        this._bin = this._tray?._bannerBin ?? null;
        // Another GNOME: its banner stays as it is
        if (!this._bin || !this._tray.get_parent())
            return;
        try {
            this._progress = 1;
            this._shape = new St.DrawingArea({ visible: false });
            this._shape.connect('repaint', () => drawNotch(this._shape,
                FLARE * this._scale(), RADIUS * this._scale(), this._progress, false, SIDES));
            this._tray.get_parent().insert_child_below(this._shape, this._tray);
            Shell.util_set_hidden_from_pick(this._shape, true);

            this._bell = new St.Icon({
                icon_name: 'preferences-system-notifications-symbolic',
                style_class: 'praya-notch-banner-bell',
                // Only what expands is put by its alignment
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.START,
                visible: false,
            });
            this._bin.add_child(this._bell);

            const queue = () => this._queuePlace();
            this._bin.connectObject('notify::y', queue, 'notify::allocation', queue,
                'child-added', queue, 'child-removed', queue, this);
            this._tray.connectObject('notify::visible', queue, this);
            Main.layoutManager.connectObject('monitors-changed', queue, this);
            this._queuePlace();
        } catch (e) {
            // Nothing of it may stay behind: an actor left over takes clicks
            this.destroy();
            throw e;
        }
    }

    destroy() {
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        this._bin?.disconnectObject(this);
        this._tray?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._hide();
        this._bell?.destroy();
        this._bell = null;
        this._shape?.destroy();
        this._shape = null;
        this._bin = null;
    }

    /** The colour of the panel changed. */
    redraw() {
        this._shape?.queue_repaint();
    }

    _scale() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    // Not while the stage is being laid out
    _queuePlace() {
        if (this._laterId || !this._shape)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            try {
                this._place();
            } catch (e) {
                console.error(`Praya: the notch of the banner failed: ${e.message}`);
                this._hide();
            }
            return false;
        });
    }

    // One at a time: what else grew out of the top bar closes for the banner
    _closeOthers() {
        // Another one that opens sends the banner away
        notchOpened(this, () => {
            try {
                // As GNOME does when its time is up (private: checked for 50 and 51)
                Main.messageTray._expireNotification?.();
            } catch (e) {
                // It goes by itself after a moment
            }
        });
        try {
            Main.panel.menuManager?.activeMenu?.close();
        } catch (e) {
            log(`Praya: could not close a menu for the banner: ${e.message}`);
        }
    }

    // The banner as GNOME has it
    _hide() {
        if (this._shown) {
            this._shown = null;
            notchClosed(this);
        }
        if (!this._bin)
            return;
        this._shape?.hide();
        this._filling?.destroy();
        this._filling = null;
        if (this._bell)
            this._bell.visible = false;
        this._bin.remove_style_class_name(STYLE);
        this._bin.remove_clip();
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        const banner = this._tray._banner;
        const [, panelY] = Main.panel.get_transformed_position();
        const panelHeight = Main.panel.height;
        // Only where the banner comes out of the panel: not while that is
        // hidden (a fullscreen window) or at the bottom
        if (!monitor || !banner || !this._tray.visible ||
            !Main.layoutManager.panelBox.visible || growsUp(panelY, panelHeight, monitor)) {
            this._hide();
            return;
        }
        if (!this._bin.has_style_class_name(STYLE))
            this._bin.add_style_class_name(STYLE);
        if (this._shown !== banner) {
            this._shown = banner;
            this._closeOthers();
        }
        this._bell.visible = true;

        const panelBottom = panelY + panelHeight;
        // While GNOME slides it, it is laid out anew for each frame, and where
        // it was put is not known: only its size, and how far down it is
        const [width, height] = this._bin.get_size();
        // The tray is as wide as the monitor, and starts where the panel ends
        const align = this._bin.get_x_align();
        const x = monitor.x + (align === Clutter.ActorAlign.START ? 0
            : align === Clutter.ActorAlign.END ? monitor.width - width
                : Math.round((monitor.width - width) / 2));
        const y = panelBottom + this._bin.y;
        const flare = FLARE * this._scale();
        const rect = bannerNotchRect({ banner: { x, y, width, height }, panelBottom, flare });
        if (!rect) {
            this._shape.hide();
            this._filling?.destroy();
            this._filling = null;
            // All of it is behind the panel
            this._bin.set_clip(0, 0, 0, 0);
            return;
        }
        const over = panelOverlap(SIDES);
        this._shape.set_position(rect.x, rect.y - over);
        this._shape.set_size(rect.width, rect.height + over);
        this._progress = rect.progress;
        this._shape.show();
        this._shape.queue_repaint();
        this._fillGap(x, width, panelY, panelHeight);
        if (rect.clipTop > 0)
            this._bin.set_clip(0, rect.clipTop, width, height - rect.clipTop);
        else
            this._bin.remove_clip();
    }

    // The two pieces of a split panel have a gap around the notch of the
    // display, which would look like a hole above the banner
    _fillGap(x, width, panelY, panelHeight) {
        if (this._filling)
            return;
        const left = getPanelEnds(x);
        const right = getPanelEnds(x + width);
        if (left.right >= right.left)
            return;
        const color = getPanelColor();
        const over = color.alpha === 255
            ? Math.max(left.rightCorner, right.leftCorner, RADIUS * this._scale()) : 0;
        this._filling = new St.Widget({
            style: `background-color: rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255});`,
            x: left.right - over,
            y: panelY,
            width: right.left - left.right + 2 * over,
            height: panelHeight,
        });
        Shell.util_set_hidden_from_pick(this._filling, true);
        // Below what is in the panel
        const { panelBox } = Main.layoutManager;
        panelBox.get_parent().insert_child_below(this._filling, panelBox);
    }
}
