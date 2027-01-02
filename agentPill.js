/* agentPill.js
 *
 * The pill in the panel that shows the AI agent that needs the user
 * most, or each in turn when none does, and the list of all of them
 * (agentExpansion.js, or agentMenu.js without the notch style). Clicking an
 * agent in the list opens the app it runs in; questions are answered there,
 * never in the panel.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { _ } from './translations.js';
import { AgentExpansion } from './agentExpansion.js';
import { AgentMenu } from './agentMenu.js';
import { fitPill } from './agentPillLayout.js';
import { Marquee } from './marquee.js';
import {
    ASK, ERROR, DONE, RUNNING, STOPPED, visibleAgents, pillAgents, iconAgents, nextAgent, hasEnded,
    isAmbiguous,
} from './agentList.js';

const ICON_SIZE = 16;
const SPIN_MS = 1600;
// The list shows running times in minutes
const REFRESH_SECONDS = 20;
// How long the pill shows each agent when there are more
const ROTATE_MS = 5000;
const ROTATE_MAX_MS = 20000;
// Longer texts scroll
const MAX_CHARS = 30;
// One for each agent; +N stands for the rest
const MAX_ICONS = 8;
// Less text than this is not worth showing
const MIN_TEXT_WIDTH = 40;
// Not when the pointer only passes by
const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 300;
// The pointer is still there when the list was closed on purpose
const HOVER_AGAIN_MS = 400;
const FADE_MS = 150;

// Empty when there is nothing to say but that it runs: the icon shows that
function activityText(agent) {
    const texts = {
        edit: [_('editing %s'), _('editing files')],
        read: [_('reading %s'), _('reading files')],
        run: ['%s', _('running a command')],
        search: [_('searching %s'), _('searching')],
        web: [_('browsing %s'), _('browsing the web')],
        delegate: [_('delegating: %s'), _('delegating')],
        background: [_('in the background: %s'), _('working in the background')],
    };
    const [withDetail, without] = texts[agent.activity] ?? ['%s', ''];
    return agent.detail ? withDetail.replace('%s', () => agent.detail) : without;
}

// For the pill. It is always in view, also while sharing the screen, so it
// says that there is a question but not what it is.
function pillText(agent) {
    let text;
    if (agent.state === ASK) {
        text = {
            permission: _('%s needs your permission'),
            plan: _('%s has a plan for you'),
        }[agent.activity] ?? _('%s has a question');
    } else if (agent.state === ERROR) {
        text = _('%s stopped with an error');
    } else if (agent.state === DONE) {
        text = _('%s: done');
    } else if (agent.state === STOPPED) {
        text = _('%s: stopped');
    } else {
        const activity = activityText({ ...agent, detail: agent.activity === 'run' ? '' : agent.detail });
        return activity ? `${agent.name}: ${activity}` : agent.name;
    }
    return text.replace('%s', () => agent.name);
}

// For the second line in the list
function listText(agent) {
    let text;
    if (agent.state === ASK) {
        text = agent.detail || {
            permission: _('needs your permission'),
            plan: _('has a plan for you'),
        }[agent.activity] || _('has a question');
    } else if (agent.state === ERROR) {
        text = agent.detail || _('stopped with an error');
    } else if (agent.state === DONE) {
        text = _('done');
    } else if (agent.state === STOPPED) {
        text = _('stopped when you logged out');
    } else {
        text = activityText(agent);
    }
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function elapsedText(agent) {
    const minutes = Math.floor((Date.now() - agent.since) / 60000);
    if (minutes < 1)
        return '';
    if (minutes < 60)
        return _('%d min').replace('%d', minutes);
    if (minutes < 48 * 60)
        return _('%d h').replace('%d', Math.floor(minutes / 60));
    return _('%d d').replace('%d', Math.floor(minutes / 1440));
}

const StateIcon = GObject.registerClass(
class PrayaAgentStateIcon extends St.Icon {
    _init(iconsDir) {
        super._init({
            icon_size: ICON_SIZE,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.set_pivot_point(0.5, 0.5);
        this._iconsDir = iconsDir;
        this.connect('notify::mapped', () => this._updateSpin());
    }

    setState(state) {
        if (this._state === state)
            return;
        this._state = state;
        const name = {
            [ASK]: 'question', [ERROR]: 'error', [DONE]: 'done', [RUNNING]: 'running',
            [STOPPED]: 'stopped',
        }[state];
        this.gicon = agentIcon(this._iconsDir, name);
        this.style_class = `praya-agent-icon-${name}`;
        this._updateSpin();
    }

    // Spin only while it can be seen: each frame redraws the panel
    _updateSpin() {
        this.remove_all_transitions();
        this.rotation_angle_z = 0;
        if (this._state !== RUNNING || !this.mapped ||
            !St.Settings.get().enable_animations)
            return;
        const spin = new Clutter.PropertyTransition({
            property_name: 'rotation-angle-z',
            duration: SPIN_MS,
            repeat_count: -1,
            progress_mode: Clutter.AnimationMode.LINEAR,
        });
        spin.set_from(0);
        spin.set_to(360);
        this.add_transition('spin', spin);
    }
});

function agentIcon(iconsDir, name) {
    return Gio.icon_new_for_string(
        GLib.build_filenamev([iconsDir, `agent-${name}-symbolic.svg`]));
}

// Whether a click or touch is on @actor
function isOver(actor, event) {
    if (!actor.visible || !event || [Clutter.EventType.KEY_PRESS,
        Clutter.EventType.KEY_RELEASE].includes(event.type()))
        return false;
    const [x, y] = event.get_coords();
    const [left, top] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return x >= left && x < left + width && y >= top && y < top + height;
}

export const AgentPill = GObject.registerClass(
class PrayaAgentPill extends St.Button {
    /**
     * @param {AgentService} service - the agents to show
     * @param {string} iconsDir - folder with the agent-*.svg icons
     * @param {Function} onResized - called when the pill takes more or less room
     * @param {boolean} notchStyle - whether the top bar grows into the list
     */
    _init(service, iconsDir, onResized, notchStyle) {
        // As tall as the panel, so that the room around the pill can be
        // clicked too, up to the edge of the screen. Only the child is drawn.
        super._init({
            style_class: 'praya-agent-pill',
            y_align: Clutter.ActorAlign.FILL,
            reactive: true, can_focus: true, track_hover: true,
            visible: false,
        });
        this._service = service;
        this._iconsDir = iconsDir;
        this._onResized = onResized;
        /** Whether pointing at the pill opens the list, without a click. */
        this.hoverActivate = false;
        /** Width there is for all of the panel's box this is in, in pixels. */
        this.getRoom = () => Infinity;
        this._iconCount = MAX_ICONS;

        const content = new St.BoxLayout({
            style_class: 'praya-agent-pill-content',
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(new St.Icon({
            gicon: agentIcon(iconsDir, 'robot'),
            icon_size: ICON_SIZE,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._icons = new St.BoxLayout({ style_class: 'praya-agent-pill-icons' });
        content.add_child(this._icons);
        this._content = content;
        this._label = new Marquee({ y_align: Clutter.ActorAlign.CENTER }, MAX_CHARS);
        content.add_child(this._label);
        this._more = new St.Label({
            style_class: 'praya-agent-pill-more',
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(this._more);
        this.set_child(content);

        // Open when pressed, as the other buttons in the panel do, not when let
        // go. The gesture is St.Button's own, so only look for it.
        this.get_action('StButton click gesture')?.set_recognize_on_press?.(true);
        this.connect('clicked', () => this._onClicked());

        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this.setNotchStyle(notchStyle);
        this.connect('notify::hover', () => this._onHover());

        service.onChanged = () => this._update();
        this.connect('destroy', () => this._onDestroy());
        // The others in the same box of the panel may take more or less room
        this.connect('parent-set', () => this._watchBox());
        this._update();
    }

    _onDestroy() {
        this._service.onChanged = null;
        this._destroyed = true;
        this._box?.disconnectObject(this);
        if (this._fitLaterId)
            global.compositor.get_laters().remove(this._fitLaterId);
        this._stopRefresh();
        this._stopRotation();
        this._stopHover();
        this._menu.destroy();
    }

    _watchBox() {
        this._box?.disconnectObject(this);
        this._box = this.get_parent();
        this._box?.connectObject('notify::allocation', () => this._onBoxResized(), this);
        this.queueFit();
    }

    // It can only be fitted in the next frame. Until then it is moved out of the
    // notch, over its neighbour.
    _onBoxResized() {
        const over = Math.max(0, this._box.get_allocation_box().get_width() - this.getRoom());
        this.translation_x = this.get_text_direction() === Clutter.TextDirection.RTL
            ? -over : over;
        this.queueFit();
    }

    /** Call when there may be more or less room. */
    queueFit() {
        // Not while the panel is being laid out
        this._fitLaterId ||= global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._fitLaterId = 0;
                if (this.visible && this.fit())
                    this._onResized();
                return GLib.SOURCE_REMOVE;
            });
    }

    /**
     * Show as much as there is room for.
     *
     * @returns {boolean} whether that is more or less than before
     */
    fit() {
        // The sizes are only known on the stage
        if (!this._box || !this.get_stage())
            return false;
        const widthOf = actor => actor.get_preferred_width(-1)[1];
        const gap = this._content.get_theme_node().get_length('spacing');
        const iconGap = this._icons.get_theme_node().get_length('spacing');
        const own = widthOf(this);
        const more = widthOf(this._more) + gap;
        const count = visibleAgents(this._service.agents).length;
        const { icons, text } = fitPill({
            available: this.getRoom() - (widthOf(this._box) - own),
            base: own - widthOf(this._icons) -
                (this._label.visible ? widthOf(this._label) + gap : 0) -
                (this._more.visible ? more : 0),
            icon: ICON_SIZE * St.ThemeContext.get_for_stage(global.stage).scale_factor,
            iconGap, more, gap,
            text: this._label.wantedWidth,
            minText: MIN_TEXT_WIDTH,
            count,
            maxIcons: MAX_ICONS,
        });
        if (icons === this._iconCount && this._label.visible === text > 0 &&
            this._label.maxWidth === text)
            return false;
        this._label.maxWidth = text;
        this._label.visible = text > 0;
        if (icons !== this._iconCount) {
            this._iconCount = icons;
            this._updateIcons(visibleAgents(this._service.agents));
        }
        return true;
    }

    /** @param {boolean} notchStyle - or else the list is a regular menu */
    setNotchStyle(notchStyle) {
        if (this._menu && this._notchStyle === notchStyle)
            return;
        this._stopHover();
        this._menu?.destroy();
        this._notchStyle = notchStyle;
        this._menu = notchStyle ? new AgentExpansion(this) : new AgentMenu(this);
        this._menuManager.addMenu(this._menu);
        this._menu.connect('shown-changed', (_menu, open) => this._onMenuToggled(open));
        this._menu.actor.connect('notify::hover', () => this._onHover());
    }

    // Open the list while the pointer is on the pill or the list. Not as a
    // menu: that would take the keyboard from the app the user is typing in.
    _onHover() {
        this._stopHover();
        const inside = this.hover || this._menu.actor.hover;
        if (inside === this._menu.isOpen || this._menu.pinned)
            return;
        if (inside && (!this.hoverActivate || !this.hover || Main.modalCount > 0 ||
            GLib.get_monotonic_time() / 1000 - this._closedAt < HOVER_AGAIN_MS))
            return;
        this._hoverId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            inside ? HOVER_OPEN_MS : HOVER_CLOSE_MS, () => {
                this._hoverId = 0;
                if (this._menu.pinned)
                    return GLib.SOURCE_REMOVE;
                if (!inside) {
                    this._menu.close();
                } else if (Main.modalCount === 0) {
                    this._fillList(visibleAgents(this._service.agents));
                    this._menu.peek();
                }
                return GLib.SOURCE_REMOVE;
            });
    }

    _stopHover() {
        if (this._hoverId)
            GLib.source_remove(this._hoverId);
        this._hoverId = 0;
    }

    _onClicked() {
        this._stopHover();
        const visible = visibleAgents(this._service.agents);
        if (visible.length)
            this._toggleList(visible);
    }

    _open(agent) {
        this._menu.close();
        if (!this._service.open(agent)) {
            Main.notify(agent.name,
                _('Praya could not find the window this agent runs in.'));
        }
    }

    _update() {
        const visible = visibleAgents(this._service.agents);
        const turns = pillAgents(visible);
        if (!turns.length) {
            this._menu.close();
            this._stopRotation();
            this._shown = null;
            if (this.visible) {
                this.hide();
                this._onResized();
            }
            return;
        }

        const agent = turns.find(a => a.id === this._currentId) ?? turns[0];
        this._currentId = agent.id;
        this._updateIcons(visible);
        if (agent.state === ASK)
            this.add_style_pseudo_class('ask');
        else
            this.remove_style_pseudo_class('ask');
        this._setText(agent, turns);
        if (visible.length > 1)
            this.accessible_name += ` +${visible.length - 1}`;
        if (this._menu.isOpen)
            this._fillList(visible);

        // Not started again by each report, or it might never get to the end
        if (turns.length < 2)
            this._stopRotation();
        else if (!this._rotateId)
            this._startRotation();

        this.show();
        this.fit();
        this._onResized();
    }

    // An icon for each agent in the list, also those that ended, until they
    // are removed from it. Icons that stay are kept, or their spinning would start over.
    _updateIcons(agents) {
        const old = new Map(this._icons.get_children().map(icon => [icon.agentId, icon]));
        const shown = Math.min(this._iconCount, MAX_ICONS);
        iconAgents(agents, shown).forEach((agent, i) => {
            let icon = old.get(agent.id);
            old.delete(agent.id);
            if (icon) {
                this._icons.set_child_at_index(icon, i);
            } else {
                icon = new StateIcon(this._iconsDir);
                icon.agentId = agent.id;
                this._icons.insert_child_at_index(icon, i);
            }
            icon.setState(agent.state);
        });
        for (const icon of old.values())
            icon.destroy();
        this._more.visible = shown > 0 && agents.length > shown;
        this._more.text = `+${Math.max(1, agents.length - shown)}`;
    }

    _startRotation(ms = ROTATE_MS, waited = 0) {
        this._rotateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._rotateId = 0;
            // Let a long text come by in full, unless it keeps changing
            const rest = Math.ceil(this._label.remainingMs);
            if (rest && waited + ms + rest <= ROTATE_MAX_MS) {
                this._startRotation(rest, waited + ms);
                return GLib.SOURCE_REMOVE;
            }
            this._startRotation();
            // The list shows them all already
            if (!this._menu.isOpen)
                this._showNext();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopRotation() {
        if (this._rotateId)
            GLib.source_remove(this._rotateId);
        this._rotateId = 0;
    }

    _showNext() {
        this._label.ease({
            opacity: 0,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => {
                if (this._destroyed)
                    return;
                const turns = pillAgents(visibleAgents(this._service.agents));
                this._currentId = nextAgent(turns, this._currentId)?.id;
                this._update();
                this._label.ease({
                    opacity: 255,
                    duration: FADE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            },
        });
    }

    // The steps of running agents change every few seconds, and so does the
    // agent shown. Let the label only grow meanwhile, and make room for all of
    // them at once, or the whole panel would keep jumping.
    _setText(agent, turns) {
        const shown = turns.map(a => `${a.id} ${a.state}`).sort().join('\n');
        let width = this._shown === shown ? this._label.steadyWidth : 0;
        this._shown = shown;
        if (turns.length > 1 || agent.state === RUNNING)
            width = Math.max(width, ...turns.map(a => this._label.widthOf(pillText(a))));
        this._label.steadyWidth = width;
        this._label.text = pillText(agent);
        this.accessible_name = this._label.text;
    }

    _toggleList(visible) {
        // Filled before opening: an empty menu does not open
        if (!this._menu.isOpen)
            this._fillList(visible);
        // A click on what the pointer opened keeps it open
        if (this._menu.pinned)
            this._menu.close();
        else
            this._menu.open();
    }

    _onMenuToggled(open) {
        this._stopRefresh();
        // The pill melts into the expanded bar
        if (open && this._notchStyle)
            this.add_style_pseudo_class('expanded');
        else
            this.remove_style_pseudo_class('expanded');
        if (!open) {
            this._closedAt = GLib.get_monotonic_time() / 1000;
            return;
        }
        this._refreshId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, () => {
            this._fillList(visibleAgents(this._service.agents));
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopRefresh() {
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
    }

    // Keep the rows of agents that are still there: replacing one under the
    // pointer would lose the click on it
    _fillList(visible) {
        const rows = new Map(this._menu._getMenuItems()
            .map(row => [row.agentId, row]));
        visible.forEach((agent, i) => {
            let row = rows.get(agent.id);
            rows.delete(agent.id);
            if (!row) {
                row = this._createRow(agent.id);
                this._menu.addMenuItem(row, i);
            } else {
                this._menu.moveMenuItem(row, i);
            }
            this._fillRow(row, agent, visible);
        });
        for (const row of rows.values())
            row.destroy();
        this._menu.relayout();
        // Keep Escape and the arrow keys working when the row that had the
        // focus is gone
        if (this._menu.pinned && !global.stage.get_key_focus())
            this._menu.actor.grab_key_focus();
    }

    _createRow(id) {
        const row = new PopupMenu.PopupBaseMenuItem({
            style_class: 'praya-agent-row',
            // It would take the keyboard focus; :hover does for the looks
            hover: false,
        });
        row.agentId = id;
        row.add_child(new St.Icon({
            gicon: agentIcon(this._iconsDir, 'robot'),
            icon_size: ICON_SIZE,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        row.stateIcon = new StateIcon(this._iconsDir);
        row.add_child(row.stateIcon);

        const texts = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.nameLabel = new Marquee({ style_class: 'praya-agent-row-name', x_expand: true });
        row.detailLabel = new St.Label({ style_class: 'praya-agent-row-detail' });
        texts.add_child(row.nameLabel);
        texts.add_child(row.detailLabel);
        // The question is what the list is opened for: show all of it. With
        // an ellipsis it would shrink to one line when the list scrolls.
        row.detailLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        row.detailLabel.clutter_text.line_wrap = true;
        row.detailLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        row.add_child(texts);

        row.timeLabel = new St.Label({
            style_class: 'praya-agent-row-detail',
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.add_child(row.timeLabel);

        row.removeButton = new St.Button({
            style_class: 'praya-agent-row-remove',
            child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 12 }),
            can_focus: true, track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: _('Remove from the list'),
        });
        const remove = () => {
            const agent = this._service.agents.get(id);
            if (agent)
                this._service.dismiss(agent);
        };
        row.removeButton.connect('clicked', remove);
        row.add_child(row.removeButton);
        // The row takes clicks on its buttons too, and would open the window
        const activate = row.activate;
        row.activate = event => {
            if (isOver(row.removeButton, event))
                remove();
            else
                activate.call(row, event);
        };

        row.connect('activate', () => {
            const agent = this._service.agents.get(id);
            if (agent)
                this._open(agent);
        });
        return row;
    }

    _fillRow(row, agent, visible) {
        row.stateIcon.setState(agent.state);
        if (agent.state === ASK)
            row.add_style_class_name('praya-agent-row-ask');
        else
            row.remove_style_class_name('praya-agent-row-ask');
        // After a login the title is what tells which task it was
        row.nameLabel.text = agent.title && (agent.state === STOPPED || isAmbiguous(agent, visible))
            ? `${agent.name} · ${agent.title}` : agent.name;
        row.detailLabel.text = listText(agent);
        row.detailLabel.visible = row.detailLabel.text !== '';
        row.timeLabel.text = elapsedText(agent);
        row.removeButton.visible = hasEnded(agent);
    }
});
