// This file is part of the AppIndicator/KStatusNotifierItem GNOME Shell extension
//
// This program is free software; you can redistribute it and/or
// modify it under the terms of the GNU General Public License
// as published by the Free Software Foundation; either version 2
// of the License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with this program; if not, write to the Free Software
// Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import * as Interfaces from './interfaces.js';
import * as StatusNotifierWatcher from './statusNotifierWatcher.js';
import * as Util from './util.js';
import {Logger} from './logger.js';
import {otherIndicatorsOn} from './others.js';
import {TrayIconsManager} from './trayIconsManager.js';

/**
 * Shows app indicators and legacy tray icons in the panel, unless a separate
 * extension already does. Based on the extension.js of the original.
 *
 * Keep one instance for as long as the shell runs: see
 * _maybeStartWatcher().
 */
export class AppIndicators {
    constructor(extension) {
        this._extension = extension;
        this._enabled = false;
        this._running = false;
        this._statusNotifierWatcher = null;

        Logger.init(extension);
        Interfaces.initialize(extension);

        this._watchDog = new Util.NameWatcher(StatusNotifierWatcher.WATCHER_BUS_NAME);
        this._watchDog.connect('vanished', () => this._maybeStartWatcher());
    }

    enable() {
        if (this._enabled)
            return;
        this._enabled = true;

        this._settingsIds = ['enabled-extensions', 'disabled-extensions'].map(key =>
            global.settings.connect(`changed::${key}`, () => this._update()));
        this._stateChangedId = Main.extensionManager.connect('extension-state-changed',
            () => this._update());
        this._update();
    }

    disable() {
        if (!this._enabled)
            return;
        this._enabled = false;

        this._settingsIds.forEach(id => global.settings.disconnect(id));
        this._settingsIds = [];
        Main.extensionManager.disconnect(this._stateChangedId);
        this._stateChangedId = 0;
        this._update();
    }

    _update() {
        const run = this._enabled && !this._othersOn();
        if (run === this._running)
            return;
        this._running = run;

        if (run) {
            this._maybeStartWatcher();
            TrayIconsManager.initialize();
        } else {
            TrayIconsManager.destroy();
            this._statusNotifierWatcher?.destroy();
            this._statusNotifierWatcher = null;
        }
    }

    _othersOn() {
        const stateOf = uuid => {
            const state = Main.extensionManager.lookup(uuid)?.state;
            return Object.keys(ExtensionState).find(k => ExtensionState[k] === state) ?? null;
        };
        return otherIndicatorsOn(stateOf,
            global.settings.get_strv('enabled-extensions'),
            global.settings.get_strv('disabled-extensions'));
    }

    // Giving up the bus name is not immediate and there is no callback for
    // it, so when turned off and on quickly (or when another extension just
    // stopped) wait until the name is gone before asking for it again. That
    // is why the watchdog stays when disabled.
    _maybeStartWatcher() {
        if (!this._running || this._statusNotifierWatcher)
            return;

        if (this._watchDog.nameOnBus)
            return;

        this._statusNotifierWatcher = new StatusNotifierWatcher.StatusNotifierWatcher(
            this._extension, this._watchDog);
    }
}
