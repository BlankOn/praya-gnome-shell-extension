/* agentMenu.js
 *
 * The list of AI agents as a regular GNOME menu, for when the notch style
 * (agentExpansion.js) is off. Both open in the same two ways: peek() only
 * shows the list, for while the pointer is there, and open() also takes the
 * input grab.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { notchClosed, notchOpened } from './openNotches.js';

// The rest scrolls
const MAX_MONITOR_SHARE = 0.6;

export class AgentMenu extends PopupMenu.PopupMenu {
    /** @param {St.Widget} sourceActor - the pill it belongs to */
    constructor(sourceActor) {
        super(sourceActor, 0.5, St.Side.TOP);
        this.pinned = false;
        this.actor.add_style_class_name('praya-agent-menu');
        this.actor.track_hover = true;

        // The background is that of the scroll view, so that it stays in place
        this.box.style_class = 'praya-agent-list';
        this._boxPointer.bin.set_child(null);
        this._scroll = new St.ScrollView({
            style_class: 'popup-menu-content',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            child: this.box,
        });
        this._boxPointer.bin.set_child(this._scroll);

        this.actor.hide();
        Main.uiGroup.add_child(this.actor);
        Main.layoutManager.connectObject(
            'system-modal-opened', () => this.close(),
            'monitors-changed', () => this.close(), this);
    }

    // The pill is a button and handles its keys itself
    _onKeyPress() {
        return Clutter.EVENT_PROPAGATE;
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
        // One at a time: the chat and the like close
        notchOpened(this, () => this.close());
        this.relayout();
        this._boxPointer.setPosition(this.sourceActor, this._arrowAlignment);
        this._boxPointer.open(BoxPointer.PopupAnimation.FULL);
        Main.uiGroup.set_child_above_sibling(this.actor, null);
        this.emit('shown-changed', true);
        return true;
    }

    close(params) {
        if (this._activeMenuItem)
            this._activeMenuItem.active = false;
        if (this._boxPointer.visible) {
            const instant = params === 0 || params?.animate === false;
            this._boxPointer.close(
                instant ? BoxPointer.PopupAnimation.NONE : BoxPointer.PopupAnimation.FULL,
                () => this.emit('menu-closed'));
        }
        if (!this.isOpen)
            return false;

        this.isOpen = false;
        notchClosed(this);
        this.emit('shown-changed', false);
        if (this.pinned) {
            this.pinned = false;
            this.emit('open-state-changed', false);
        }
        return true;
    }

    destroy() {
        notchClosed(this);
        this.close({ animate: false });
        Main.layoutManager.disconnectObject(this);
        super.destroy();
    }

    /** Call when the content changed. It sizes itself, up to a limit. */
    relayout() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._scroll.style =
            `max-height: ${Math.round(monitor.height * MAX_MONITOR_SHARE / scale)}px;`;
    }
}
