/* agentPill.js
 *
 * The pill in the panel that shows the coding agent that needs the user
 * most, and the list of all of them. Clicking an agent opens the app it runs
 * in; questions are answered there, never in the panel.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { _ } from './translations.js';
import { ASK, ERROR, DONE, RUNNING, visibleAgents, isAmbiguous } from './agentList.js';

const ICON_SIZE = 16;
const SPIN_MS = 1600;
// The list shows running times in minutes
const REFRESH_SECONDS = 20;

function activityText(agent) {
    const texts = {
        edit: [_('editing %s'), _('editing files')],
        read: [_('reading %s'), _('reading files')],
        run: ['%s', _('running a command')],
        search: [_('searching %s'), _('searching')],
        web: [_('browsing %s'), _('browsing the web')],
        delegate: [_('delegating: %s'), _('delegating')],
    };
    const [withDetail, without] = texts[agent.activity] ?? ['%s', _('working')];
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
    } else {
        return `${agent.name}: ${activityText({ ...agent, detail: agent.activity === 'run' ? '' : agent.detail })}`;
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
    return _('%d h').replace('%d', Math.floor(minutes / 60));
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

export const AgentPill = GObject.registerClass(
class PrayaAgentPill extends St.BoxLayout {
    /**
     * @param {AgentService} service - the agents to show
     * @param {string} iconsDir - folder with the agent-*.svg icons
     * @param {Function} onResized - called when the pill takes more or less room
     */
    _init(service, iconsDir, onResized) {
        super._init({
            style_class: 'praya-agent-pill',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._service = service;
        this._iconsDir = iconsDir;
        this._onResized = onResized;

        this._main = new St.Button({
            style_class: 'praya-agent-pill-main',
            reactive: true, can_focus: true, track_hover: true,
        });
        const content = new St.BoxLayout({ style_class: 'praya-agent-pill-content' });
        content.add_child(new St.Icon({
            gicon: agentIcon(iconsDir, 'robot'),
            icon_size: ICON_SIZE,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._stateIcon = new StateIcon(iconsDir);
        content.add_child(this._stateIcon);
        this._label = new St.Label({
            style_class: 'praya-agent-pill-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(this._label);
        this._main.set_child(content);
        this.add_child(this._main);

        this._more = new St.Button({
            style_class: 'praya-agent-pill-more',
            reactive: true, can_focus: true, track_hover: true,
            accessible_name: _('Show all agents'),
        });
        this.add_child(this._more);

        this._main.connect('clicked', () => this._openFirst());
        this._more.connect('clicked', () => this._toggleList());

        this._menu = new PopupMenu.PopupMenu(this._more, 0.5, St.Side.TOP);
        this._menu.box.add_style_class_name('praya-agent-list');
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._menuManager.addMenu(this._menu);
        this._menu.connect('open-state-changed', (_menu, open) => this._onMenuToggled(open));

        service.onChanged = () => this._update();
        this.connect('destroy', () => this._onDestroy());
        this._update();
    }

    _onDestroy() {
        this._service.onChanged = null;
        this._stopRefresh();
        this._menu.destroy();
    }

    _openFirst() {
        const [agent] = visibleAgents(this._service.agents);
        if (agent)
            this._open(agent);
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
        const [agent] = visible;
        if (!agent) {
            this._menu.close();
            this._shown = null;
            if (this.visible) {
                this.hide();
                this._onResized();
            }
            return;
        }

        this._stateIcon.setState(agent.state);
        if (agent.state === ASK)
            this.add_style_pseudo_class('ask');
        else
            this.remove_style_pseudo_class('ask');
        this._setText(agent);
        this._more.visible = visible.length > 1;
        this._more.label = `+${visible.length - 1}`;
        if (visible.length < 2)
            this._menu.close();
        else if (this._menu.isOpen)
            this._fillList(visible);

        this.show();
        this._onResized();
    }

    // The steps of a running agent change every few seconds. Let the label
    // only grow meanwhile, or the whole panel would keep jumping.
    _setText(agent) {
        const text = pillText(agent);
        const shown = `${agent.id} ${agent.state}`;
        if (this._shown !== shown) {
            this._shown = shown;
            this._label.min_width_set = false;
            this._label.natural_width_set = false;
        }
        const steady = agent.state === RUNNING && this._label.text && this._label.natural_width_set
            ? this._label.natural_width : 0;
        this._label.natural_width_set = false;
        this._label.text = text;
        if (agent.state === RUNNING && this._label.get_stage()) {
            const [, natural] = this._label.get_preferred_width(-1);
            this._label.natural_width = Math.max(steady, natural);
        }
        this._main.accessible_name = text;
    }

    _toggleList() {
        // Filled before opening: an empty menu does not open
        if (!this._menu.isOpen)
            this._fillList(visibleAgents(this._service.agents));
        this._menu.toggle();
    }

    _onMenuToggled(open) {
        this._stopRefresh();
        if (!open)
            return;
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
    }

    _createRow(id) {
        const row = new PopupMenu.PopupBaseMenuItem({ style_class: 'praya-agent-row' });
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
        row.nameLabel = new St.Label({ style_class: 'praya-agent-row-name' });
        row.detailLabel = new St.Label({ style_class: 'praya-agent-row-detail' });
        for (const label of [row.nameLabel, row.detailLabel]) {
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            texts.add_child(label);
        }
        // The question is what the list is opened for: show all of it
        row.detailLabel.clutter_text.line_wrap = true;
        row.detailLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        row.add_child(texts);

        row.timeLabel = new St.Label({
            style_class: 'praya-agent-row-detail',
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.add_child(row.timeLabel);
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
        row.nameLabel.text = agent.title && isAmbiguous(agent, visible)
            ? `${agent.name} · ${agent.title}` : agent.name;
        row.detailLabel.text = listText(agent);
        row.timeLabel.text = elapsedText(agent);
    }
});
